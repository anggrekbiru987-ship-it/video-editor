import {
  ArrayBufferTarget as Mp4ArrayBufferTarget,
  Muxer as Mp4Muxer,
} from 'mp4-muxer';
import {
  ArrayBufferTarget as WebmArrayBufferTarget,
  Muxer as WebmMuxer,
} from 'webm-muxer';
import type { ExportFormatKey, MediaAsset, ProjectState, TimelineClip, Track } from './types';
import {
  createMediaCache,
  type MediaCache,
  pauseAllCachedVideos,
  renderFrame,
} from './renderer';
import { StudioAudioEngine } from './audioEngine';

export interface RunExportParams {
  project: ProjectState;
  totalDuration: number;
  width: number;
  height: number;
  fps: number;
  bitrateMbps: number;
  format: ExportFormatKey;
  audioLanguage: ProjectState['activeLanguage'] | 'all' | 'mute';
  previewCanvas?: HTMLCanvasElement | null;
  getPreviewCanvas?: () => HTMLCanvasElement | null;
  isCancelled: () => boolean;
  onStatus?: (status: 'preparing' | 'rendering') => void;
  onProgress?: (progressPct: number, elapsedSec: number, frameInfo?: string) => void;
  onCodecSelected?: (ext: string, mime: string) => void;
}

export interface RunExportResult {
  blob: Blob;
  ext: string;
  mime: string;
}

function getSafeDimensions(w: number, h: number): { width: number; height: number } {
  const width = Math.max(2, Math.floor(w / 2) * 2);
  const height = Math.max(2, Math.floor(h / 2) * 2);
  return { width, height };
}

function getSafeDuration(video: HTMLVideoElement, asset: MediaAsset): number {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  if (Number.isFinite(asset.duration) && asset.duration > 0) return asset.duration;
  return 0;
}

function createExportDomHost(): HTMLDivElement {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.position = 'fixed';
  host.style.right = '0';
  host.style.bottom = '0';
  host.style.width = '160px';
  host.style.height = '90px';
  host.style.opacity = '0.01';
  host.style.overflow = 'hidden';
  host.style.pointerEvents = 'none';
  host.style.zIndex = '0';
  document.body.appendChild(host);
  return host;
}

function saveClipPrevFrame(cache: MediaCache, key: string, video: HTMLVideoElement) {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
  let frame = cache.lastFrames.get(key);
  if (!frame) {
    frame = document.createElement('canvas');
    cache.lastFrames.set(key, frame);
  }
  const maxW = 1280;
  const scale = Math.min(1, maxW / video.videoWidth);
  const fw = Math.max(1, Math.round(video.videoWidth * scale));
  const fh = Math.max(1, Math.round(video.videoHeight * scale));
  if (frame.width !== fw || frame.height !== fh) {
    frame.width = fw;
    frame.height = fh;
  }
  const fctx = frame.getContext('2d');
  if (fctx) {
    try {
      fctx.drawImage(video, 0, 0, fw, fh);
    } catch {
      // ignore transient decode error
    }
  }
}

function createLoadedVideo(asset: MediaAsset, host: HTMLDivElement): Promise<HTMLVideoElement> {
  return new Promise<HTMLVideoElement>((resolve) => {
    const video = document.createElement('video');
    if (!asset.src.startsWith('blob:') && !asset.src.startsWith('data:')) {
      video.crossOrigin = 'anonymous';
    }
    video.playsInline = true;
    video.muted = true;
    video.preload = 'auto';
    video.style.width = '160px';
    video.style.height = '90px';
    video.style.display = 'block';
    host.appendChild(video);

    let doneCalled = false;
    const finish = () => {
      if (doneCalled) return;
      doneCalled = true;
      video.removeEventListener('loadeddata', finish);
      video.removeEventListener('canplay', finish);
      video.removeEventListener('error', finish);
      window.clearTimeout(timer);
      resolve(video);
    };
    video.addEventListener('loadeddata', finish);
    video.addEventListener('canplay', finish);
    video.addEventListener('error', finish);
    const timer = window.setTimeout(finish, 6000);
    video.src = asset.src;
    video.load();
  });
}

async function prepareExportCache(
  assets: MediaAsset[],
  clips: TimelineClip[],
  host: HTMLDivElement
): Promise<MediaCache> {
  const cache = createMediaCache();
  cache.clipVideos = new Map();
  const assetMap = new Map(assets.map((a) => [a.id, a]));

  const imageTasks = assets
    .filter((a) => a.kind === 'image')
    .map(
      (asset) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          if (!asset.src.startsWith('blob:') && !asset.src.startsWith('data:')) {
            img.crossOrigin = 'anonymous';
          }
          const done = () => {
            img.onload = null;
            img.onerror = null;
            resolve();
          };
          img.onload = done;
          img.onerror = done;
          img.src = asset.src;
          cache.images.set(asset.id, img);
          setTimeout(done, 5000);
        })
    );

  // Reuse one <video> decoder across non-overlapping cuts of the same asset, and allocate
  // an extra decoder whenever clips overlap (e.g. V1 + V2 overlay or transitions).
  // This cuts prepare time & GPU memory dramatically while keeping zero seek collisions!
  const videoClips = clips
    .filter((c) => c.kind === 'video' && c.assetId)
    .sort((a, b) => a.startTime - b.startTime);

  interface DecoderLane {
    assetId: string;
    clipIds: string[];
    video: HTMLVideoElement | null;
    endTime: number;
  }
  const lanes: DecoderLane[] = [];
  const laneInitTasks: Promise<void>[] = [];

  for (const clip of videoClips) {
    const asset = assetMap.get(clip.assetId!);
    if (!asset || asset.kind !== 'video') continue;
    const pad = clip.transitionIn !== 'none' ? Math.max(0.1, clip.transitionDuration || 0.8) : 0.02;
    const reusable = lanes.find(
      (l) => l.assetId === clip.assetId && l.endTime <= clip.startTime - pad
    );
    if (reusable) {
      reusable.endTime = Math.max(reusable.endTime, clip.startTime + clip.duration);
      reusable.clipIds.push(clip.id);
    } else {
      const lane: DecoderLane = {
        assetId: clip.assetId!,
        clipIds: [clip.id],
        video: null,
        endTime: clip.startTime + clip.duration,
      };
      lanes.push(lane);
      const task = createLoadedVideo(asset, host).then((video) => {
        lane.video = video;
        for (const cid of lane.clipIds) {
          cache.clipVideos!.set(cid, video);
        }
        if (!cache.videos.has(asset.id)) {
          cache.videos.set(asset.id, video);
        }
      });
      laneInitTasks.push(task);
    }
  }

  // Wait for unique decoder elements to load, then ensure every clip ID points to a valid non-null video
  await Promise.all([...imageTasks, ...laneInitTasks]);
  for (const lane of lanes) {
    if (!lane.video) continue;
    for (const cid of lane.clipIds) {
      if (!cache.clipVideos!.has(cid)) {
        cache.clipVideos!.set(cid, lane.video);
      }
    }
  }

  // Prime unique video decoders briefly so seek operations deliver decoded pixels cleanly
  const validVideos = Array.from(
    new Set([...cache.videos.values(), ...cache.clipVideos.values()])
  ).filter((v): v is HTMLVideoElement => Boolean(v));

  await Promise.all(
    validVideos.map(async (video) => {
      if (video.readyState < 2) return;
      try {
        await video.play();
        await new Promise((r) => window.setTimeout(r, 30));
        video.pause();
      } catch {
        // Autoplay restriction is fine — deterministic seek still works
      }
    })
  );

  return cache;
}

function waitVideoFramePresented(video: HTMLVideoElement, timeoutMs = 110): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    const rvfc = (
      video as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
      }
    ).requestVideoFrameCallback;
    if (typeof rvfc === 'function') {
      try {
        rvfc.call(video, () => {
          window.clearTimeout(timer);
          finish();
        });
      } catch {
        window.clearTimeout(timer);
        finish();
      }
    } else {
      requestAnimationFrame(() => {
        window.clearTimeout(timer);
        finish();
      });
    }
  });
}

async function waitForPendingSeek(video: HTMLVideoElement, timeoutMs = 500): Promise<void> {
  if (!video.seeking) return;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', finish);
      video.removeEventListener('error', finish);
      window.clearTimeout(timer);
      resolve();
    };
    video.addEventListener('seeked', finish);
    video.addEventListener('error', finish);
    const timer = window.setTimeout(finish, timeoutMs);
  });
}

async function seekVideoToExactFrame(
  video: HTMLVideoElement,
  targetTime: number,
  timeoutMs = 1000,
  toleranceSec = 0.015,
  waitPresented = false
): Promise<void> {
  const safeTarget = Math.max(0, targetTime);
  if (!video.paused) {
    try {
      video.pause();
    } catch {
      // ignore
    }
  }

  // Never interrupt an in-flight seek — interrupting causes stale/out-of-order frames!
  if (video.seeking) {
    await waitForPendingSeek(video, 600);
  }

  if (Math.abs(video.currentTime - safeTarget) <= toleranceSec && video.readyState >= 2) {
    return;
  }

  await new Promise<void>((resolve) => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', done);
      window.clearTimeout(timer);
      resolve();
    };
    video.addEventListener('seeked', done);
    video.addEventListener('error', done);
    const timer = window.setTimeout(done, timeoutMs);
    try {
      video.currentTime = safeTarget;
    } catch {
      done();
    }
  });

  // If seeked fired before decoded pixel data is ready (HAVE_METADATA only), wait so export never draws blank
  if (video.readyState < 2) {
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        video.removeEventListener('loadeddata', finish);
        video.removeEventListener('canplay', finish);
        video.removeEventListener('error', finish);
        window.clearTimeout(timer);
        resolve();
      };
      video.addEventListener('loadeddata', finish);
      video.addEventListener('canplay', finish);
      video.addEventListener('error', finish);
      const timer = window.setTimeout(finish, 400);
    });
  }

  // Only wait for compositor frame presentation on the very first frame (saves up to 90ms/frame!)
  if (waitPresented && video.readyState >= 2) {
    await waitVideoFramePresented(video, 60);
  }
}

function getEligibleAudioClips(
  project: ProjectState,
  totalDuration: number,
  audioLanguage: ProjectState['activeLanguage'] | 'all' | 'mute'
): { clips: TimelineClip[]; trackMap: Map<string, Track>; assetMap: Map<string, MediaAsset> } {
  const trackMap = new Map(project.tracks.map((t) => [t.id, t]));
  const assetMap = new Map(project.assets.map((a) => [a.id, a]));

  if (audioLanguage === 'mute') {
    return { clips: [], trackMap, assetMap };
  }

  const clips = project.clips.filter((clip) => {
    const track = trackMap.get(clip.trackId);
    if (!track || track.muted || clip.muted || clip.volume <= 0.001) return false;
    if (clip.kind === 'text' || clip.kind === 'image') return false;
    if (track.type === 'multilingual' && audioLanguage !== 'all') {
      if (clip.language && clip.language !== audioLanguage) return false;
    } else if (track.type === 'multilingual' && audioLanguage === 'all') {
      // Allow all active multilingual clips when 'all' is selected
    }
    return clip.startTime < totalDuration && clip.startTime + clip.duration > 0 && clip.duration > 0.02;
  });

  return { clips, trackMap, assetMap };
}

async function renderOfflineAudioBuffer(
  project: ProjectState,
  totalDuration: number,
  audioLanguage: ProjectState['activeLanguage'] | 'all' | 'mute',
  sampleRate = 48000
): Promise<AudioBuffer | null> {
  const { clips, trackMap, assetMap } = getEligibleAudioClips(project, totalDuration, audioLanguage);
  if (clips.length === 0) return null;

  const totalSamples = Math.max(1, Math.ceil(totalDuration * sampleRate));
  const OfflineCtx =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  if (!OfflineCtx) return null;

  const offlineCtx = new OfflineCtx(2, totalSamples, sampleRate);

  // Decode each unique audio/video source once
  const uniqueSrcs = Array.from(
    new Set(
      clips
        .filter((c) => !c.ambientTone && c.assetId)
        .map((c) => assetMap.get(c.assetId!))
        .filter((a): a is MediaAsset => Boolean(a && (a.kind === 'audio' || a.kind === 'video')))
        .map((a) => a.src)
    )
  );

  const decodedMap = new Map<string, AudioBuffer>();
  await Promise.all(
    uniqueSrcs.map(async (src) => {
      try {
        const resp = await fetch(src);
        if (!resp.ok) return;
        const ab = await resp.arrayBuffer();
        const buf = await offlineCtx.decodeAudioData(ab.slice(0));
        decodedMap.set(src, buf);
      } catch {
        // Source may have no audio track (e.g. silent video) — skip cleanly
      }
    })
  );

  let scheduledCount = 0;

  for (const clip of clips) {
    const track = trackMap.get(clip.trackId);
    if (!track) continue;

    const startAt = Math.max(0, clip.startTime);
    const remaining = Math.min(clip.duration, totalDuration - startAt);
    if (remaining <= 0.02) continue;

    const gainVal = Math.max(0.001, Math.min(2, clip.volume * track.volume));

    if (clip.ambientTone) {
      const gain = offlineCtx.createGain();
      const peak = Math.max(0.001, gainVal * 0.09);
      const endAt = startAt + remaining;
      const fadeInEnd = Math.min(endAt - 0.01, startAt + Math.min(0.25, remaining * 0.25));
      const fadeOutStart = Math.max(fadeInEnd, endAt - Math.min(0.4, remaining * 0.25));

      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.linearRampToValueAtTime(peak, fadeInEnd);
      gain.gain.setValueAtTime(peak, fadeOutStart);
      gain.gain.linearRampToValueAtTime(0.0001, endAt);

      const filter = offlineCtx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 520;
      filter.connect(gain);
      gain.connect(offlineCtx.destination);

      const freqs = [146.83, 220.0, 261.63, 329.63];
      freqs.forEach((f, idx) => {
        const osc = offlineCtx.createOscillator();
        osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
        osc.frequency.value = f;
        osc.detune.value = (idx - 1.5) * 4;
        osc.connect(filter);
        osc.start(startAt);
        osc.stop(endAt + 0.02);
      });
      scheduledCount += 1;
      continue;
    }

    const asset = clip.assetId ? assetMap.get(clip.assetId) : undefined;
    if (!asset) continue;
    const buffer = decodedMap.get(asset.src);
    if (!buffer || buffer.duration <= 0.02) continue;

    const speed = Math.max(0.25, Math.min(4, clip.speed || 1));
    const baseOffset = Math.max(0, clip.sourceOffset || 0);
    if (baseOffset >= buffer.duration - 0.01) continue;

    const playSourceDur = Math.min(remaining * speed, buffer.duration - baseOffset);
    if (playSourceDur <= 0.02) continue;

    const playTimelineDur = playSourceDur / speed;
    const endAt = startAt + playTimelineDur;

    const srcNode = offlineCtx.createBufferSource();
    srcNode.buffer = buffer;
    srcNode.playbackRate.value = speed;

    const gain = offlineCtx.createGain();
    const fade = Math.min(0.006, playTimelineDur * 0.25);
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(gainVal, startAt + fade);
    if (endAt - fade > startAt + fade) {
      gain.gain.setValueAtTime(gainVal, endAt - fade);
    }
    gain.gain.linearRampToValueAtTime(0.0001, endAt);

    srcNode.connect(gain);
    gain.connect(offlineCtx.destination);
    srcNode.start(startAt, baseOffset, playSourceDur);
    scheduledCount += 1;
  }

  if (scheduledCount === 0) return null;

  try {
    return await offlineCtx.startRendering();
  } catch {
    return null;
  }
}

interface SelectedWebCodecsVideo {
  container: 'mp4' | 'webm';
  mime: string;
  encoderConfig: VideoEncoderConfig;
  muxerCodec: 'avc' | 'V_VP9' | 'V_VP8';
}

type Mp4AudioEncoderConfig = AudioEncoderConfig & {
  aac?: { format: 'aac' | 'adts' };
};

function toUint8Array(buf: AllowSharedBufferSource): Uint8Array {
  if (buf instanceof Uint8Array) return buf;
  if (ArrayBuffer.isView(buf)) {
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Uint8Array(buf);
}

function isAnnexBStartCode(data: Uint8Array): boolean {
  return (
    data.byteLength >= 4 &&
    data[0] === 0 &&
    data[1] === 0 &&
    ((data[2] === 0 && data[3] === 1) || data[2] === 1)
  );
}

function isValidAvcDecoderConfig(desc: Uint8Array): boolean {
  // AVCDecoderConfigurationRecord starts with configurationVersion === 0x01 and is >= 7 bytes
  if (desc.byteLength < 7) return false;
  if (isAnnexBStartCode(desc)) return false;
  if (desc[0] !== 1) return false;
  return true;
}

function isAdtsHeader(data: Uint8Array): boolean {
  // ADTS syncword: 12 bits of 1s (0xFFF) with MPEG-2/4 layer 00
  return data.byteLength >= 2 && data[0] === 0xff && (data[1] & 0xf6) === 0xf0;
}

function getPreferredH264Codecs(width: number, height: number, fps: number): string[] {
  const maxDim = Math.max(width, height);
  const minDim = Math.min(width, height);
  const pixels = width * height;
  const highFps = fps > 35;

  // Pick the exact H.264 Constrained Baseline (42E0xx) level for the target resolution/fps
  // so Windows Media Player, Photos, QuickTime, and mobile decoders always accept the file.
  let levelCandidates: string[];
  if (pixels <= 1280 * 720 && maxDim <= 1280 && !highFps) {
    levelCandidates = ['1F', '28', '2A'];
  } else if (pixels <= 1920 * 1088 && maxDim <= 1920 && minDim <= 1088 && !highFps) {
    levelCandidates = ['28', '2A', '33'];
  } else if (pixels <= 1920 * 1088 && maxDim <= 1920 && minDim <= 1088) {
    levelCandidates = ['2A', '33', '28'];
  } else if (pixels <= 4096 * 2160 && !highFps) {
    levelCandidates = ['33', '34'];
  } else {
    levelCandidates = ['34', '33'];
  }

  const constrained = levelCandidates.map((lvl) => `avc1.42E0${lvl}`);
  const baseline = levelCandidates.map((lvl) => `avc1.4200${lvl}`);
  return [...constrained, ...baseline];
}

async function selectWebCodecsVideoConfigForAttempt(
  container: 'mp4' | 'webm',
  hwMode: HardwareAcceleration,
  width: number,
  height: number,
  fps: number,
  bitrateMbps: number
): Promise<SelectedWebCodecsVideo | null> {
  if (typeof VideoEncoder !== 'function' || typeof VideoFrame !== 'function') {
    return null;
  }

  const targetBitrate = Math.round(Math.max(2, bitrateMbps) * 1_000_000);

  if (container === 'mp4') {
    const codecs = getPreferredH264Codecs(width, height, fps);
    for (const codec of codecs) {
      const cfg: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate: targetBitrate,
        framerate: fps,
        hardwareAcceleration: hwMode,
        avc: { format: 'avc' },
      };
      try {
        const support = await VideoEncoder.isConfigSupported(cfg);
        if (support.supported) {
          const resolved: VideoEncoderConfig = {
            ...(support.config ?? cfg),
            codec: support.config?.codec ?? codec,
            width,
            height,
            bitrate: targetBitrate,
            framerate: fps,
            hardwareAcceleration: hwMode,
            avc: { format: 'avc' },
          };
          // Reject if the browser explicitly switched away from AVCC format
          if (resolved.avc && resolved.avc.format && resolved.avc.format !== 'avc') {
            continue;
          }
          return {
            container: 'mp4',
            mime: 'video/mp4',
            encoderConfig: resolved,
            muxerCodec: 'avc',
          };
        }
      } catch {
        // try next codec
      }
    }
    return null;
  }

  const webmConfigs: { codec: string; muxerCodec: 'V_VP9' | 'V_VP8' }[] = [
    { codec: 'vp8', muxerCodec: 'V_VP8' },
    { codec: 'vp09.00.31.08', muxerCodec: 'V_VP9' },
    { codec: 'vp09.00.41.08', muxerCodec: 'V_VP9' },
    { codec: 'vp09.00.10.08', muxerCodec: 'V_VP9' },
  ];

  for (const c of webmConfigs) {
    const cfg: VideoEncoderConfig = {
      codec: c.codec,
      width,
      height,
      bitrate: targetBitrate,
      framerate: fps,
      hardwareAcceleration: hwMode,
    };
    try {
      const support = await VideoEncoder.isConfigSupported(cfg);
      if (support.supported) {
        return {
          container: 'webm',
          mime: 'video/webm',
          encoderConfig: {
            ...(support.config ?? cfg),
            hardwareAcceleration: hwMode,
          },
          muxerCodec: c.muxerCodec,
        };
      }
    } catch {
      // try next codec
    }
  }
  return null;
}

async function selectWebCodecsAudioConfig(
  container: 'mp4' | 'webm',
  sampleRate: number,
  channels: number
): Promise<{ codec: 'aac' | 'opus'; muxerCodec: 'A_OPUS' | 'aac'; config: AudioEncoderConfig } | null> {
  if (typeof AudioEncoder !== 'function' || typeof AudioData !== 'function') {
    return null;
  }

  if (container === 'mp4') {
    const cfg: Mp4AudioEncoderConfig = {
      codec: 'mp4a.40.2',
      sampleRate,
      numberOfChannels: channels,
      bitrate: 192_000,
      aac: { format: 'aac' },
    };
    try {
      const res = await AudioEncoder.isConfigSupported(cfg);
      if (!res.supported) return null;
      const resolved = (res.config ?? cfg) as Mp4AudioEncoderConfig;
      // Refuse ADTS output because mp4-muxer writes raw AAC frames into mdat
      if (resolved.aac?.format === 'adts') return null;
      return {
        codec: 'aac',
        muxerCodec: 'aac',
        config: {
          ...resolved,
          aac: { format: 'aac' },
        } as AudioEncoderConfig,
      };
    } catch {
      return null;
    }
  }

  const cfg: AudioEncoderConfig = {
    codec: 'opus',
    sampleRate,
    numberOfChannels: channels,
    bitrate: 128_000,
  };
  try {
    const res = await AudioEncoder.isConfigSupported(cfg);
    if (!res.supported) return null;
    return { codec: 'opus', muxerCodec: 'A_OPUS', config: res.config ?? cfg };
  } catch {
    return null;
  }
}

async function isPlayableVideoBlob(
  blob: Blob,
  container: 'mp4' | 'webm',
  requireFiniteDuration = true
): Promise<boolean> {
  if (!blob || blob.size < 2048) return false;

  try {
    const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    if (header.byteLength < 8) return false;
    if (container === 'mp4') {
      // ISO BMFF MP4 must contain 'ftyp' box type at bytes 4..7
      if (
        header[4] !== 0x66 || // 'f'
        header[5] !== 0x74 || // 't'
        header[6] !== 0x79 || // 'y'
        header[7] !== 0x70 // 'p'
      ) {
        return false;
      }
    } else {
      // Matroska / WebM EBML header magic bytes
      if (
        header[0] !== 0x1a ||
        header[1] !== 0x45 ||
        header[2] !== 0xdf ||
        header[3] !== 0xa3
      ) {
        return false;
      }
    }
  } catch {
    return false;
  }

  const url = URL.createObjectURL(blob);
  const probe = document.createElement('video');
  probe.muted = true;
  probe.playsInline = true;
  probe.preload = 'auto';

  try {
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        probe.removeEventListener('loadeddata', onReady);
        probe.removeEventListener('canplay', onReady);
        probe.removeEventListener('error', onErr);
        resolve(ok);
      };
      const onReady = () => {
        if (probe.error) {
          done(false);
          return;
        }
        const hasDims = probe.videoWidth > 0 && probe.videoHeight > 0;
        const hasDuration = requireFiniteDuration
          ? Number.isFinite(probe.duration) && probe.duration > 0.05
          : probe.duration === Infinity || (Number.isFinite(probe.duration) && probe.duration > 0.05);
        done(hasDims && hasDuration);
      };
      const onErr = () => done(false);
      probe.addEventListener('loadeddata', onReady);
      probe.addEventListener('canplay', onReady);
      probe.addEventListener('error', onErr);
      const timer = window.setTimeout(() => done(false), 3000);
      probe.src = url;
      probe.load();
    });
  } finally {
    probe.removeAttribute('src');
    probe.load();
    URL.revokeObjectURL(url);
  }
}

function drawPreviewCopy(src: HTMLCanvasElement, dst?: HTMLCanvasElement | null) {
  if (!dst || dst.width <= 0 || dst.height <= 0 || src.width <= 0 || src.height <= 0) return;
  const pctx = dst.getContext('2d');
  if (!pctx) return;
  pctx.clearRect(0, 0, dst.width, dst.height);
  pctx.drawImage(src, 0, 0, dst.width, dst.height);
}

async function encodeAudioBufferWithWebCodecs(
  audioBuffer: AudioBuffer,
  audioEncoder: AudioEncoder,
  maxDurationSec: number,
  isCancelled: () => boolean
) {
  const numberOfChannels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = audioBuffer.sampleRate;
  const maxSamples = Math.max(0, Math.floor(maxDurationSec * sampleRate));
  const totalFrames = Math.min(audioBuffer.length, maxSamples);
  const chunkFrames = 2048;

  const channelData: Float32Array[] = [];
  for (let ch = 0; ch < numberOfChannels; ch++) {
    channelData.push(audioBuffer.getChannelData(ch));
  }

  for (let offset = 0; offset < totalFrames; offset += chunkFrames) {
    if (isCancelled()) return;
    const frames = Math.min(chunkFrames, totalFrames - offset);
    const planar = new Float32Array(frames * numberOfChannels);
    for (let ch = 0; ch < numberOfChannels; ch++) {
      planar.set(channelData[ch].subarray(offset, offset + frames), ch * frames);
    }
    const timestamp = Math.round((offset / sampleRate) * 1_000_000);
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: frames,
      numberOfChannels,
      timestamp,
      data: planar,
    });
    audioEncoder.encode(audioData);
    audioData.close();

    if (audioEncoder.encodeQueueSize > 16) {
      await waitEncoderQueue(audioEncoder, 8);
    }
  }
}

function waitEncoderQueue(encoder: VideoEncoder | AudioEncoder, targetSize: number): Promise<void> {
  if (encoder.encodeQueueSize <= targetSize) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      encoder.removeEventListener('dequeue', onDequeue);
      window.clearTimeout(timer);
      resolve();
    };
    const onDequeue = () => {
      if (encoder.encodeQueueSize <= targetSize) {
        finish();
      }
    };
    encoder.addEventListener('dequeue', onDequeue);
    const timer = window.setTimeout(finish, 250);
  });
}

async function runWebCodecsExport(
  params: RunExportParams,
  container: 'mp4' | 'webm',
  hwMode: HardwareAcceleration,
  allowAudio: boolean,
  audioBuffer: AudioBuffer | null,
  width: number,
  height: number,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  exportCache: MediaCache
): Promise<RunExportResult | null> {
  const {
    project,
    totalDuration,
    fps,
    bitrateMbps,
    previewCanvas,
    getPreviewCanvas,
    isCancelled,
    onStatus,
    onProgress,
    onCodecSelected,
  } = params;
  const resolvePreviewCanvas = () => getPreviewCanvas?.() ?? previewCanvas ?? null;

  const selectedVideo = await selectWebCodecsVideoConfigForAttempt(
    container,
    hwMode,
    width,
    height,
    fps,
    bitrateMbps
  );
  if (!selectedVideo) return null;

  const selectedAudio =
    allowAudio && audioBuffer
      ? await selectWebCodecsAudioConfig(
          selectedVideo.container,
          audioBuffer.sampleRate,
          Math.min(2, audioBuffer.numberOfChannels)
        )
      : null;

  // If the project has real audio and we asked for audio, don't silently drop audio on MP4
  // when raw AAC encoding isn't supported; let the orchestrator try WebM+Opus instead.
  if (allowAudio && audioBuffer && !selectedAudio) {
    return null;
  }

  onCodecSelected?.(selectedVideo.container, selectedVideo.mime);
  onStatus?.('rendering');

  const isMp4 = selectedVideo.container === 'mp4';
  const mp4Target = isMp4 ? new Mp4ArrayBufferTarget() : null;
  const webmTarget = !isMp4 ? new WebmArrayBufferTarget() : null;

  const mp4Muxer = isMp4
    ? new Mp4Muxer({
        target: mp4Target!,
        video: {
          codec: 'avc',
          width,
          height,
          frameRate: fps,
        },
        audio:
          selectedAudio && audioBuffer
            ? {
                codec: 'aac',
                numberOfChannels: Math.min(2, audioBuffer.numberOfChannels),
                sampleRate: audioBuffer.sampleRate,
              }
            : undefined,
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset',
      })
    : null;

  const webmMuxer = !isMp4
    ? new WebmMuxer({
        target: webmTarget!,
        video: {
          codec: selectedVideo.muxerCodec,
          width,
          height,
          frameRate: fps,
        },
        audio:
          selectedAudio && audioBuffer
            ? {
                codec: 'A_OPUS',
                numberOfChannels: Math.min(2, audioBuffer.numberOfChannels),
                sampleRate: audioBuffer.sampleRate,
              }
            : undefined,
        firstTimestampBehavior: 'offset',
      })
    : null;

  const durationUs = Math.round(1_000_000 / fps);
  const fallbackAudioDurationUs = audioBuffer
    ? Math.round((1024 / audioBuffer.sampleRate) * 1_000_000)
    : 21333;

  let encoderError: Error | null = null;
  let videoChunkCount = 0;
  let audioChunkCount = 0;
  let totalVideoBytes = 0;
  let sawDecoderDesc = false;
  let avccLengthSize = 4;
  let lastVideoChunkTimestampUs: number | null = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      try {
        // Reject out-of-order (B-frame) chunks so frames NEVER jump backwards during playback
        if (lastVideoChunkTimestampUs !== null && chunk.timestamp <= lastVideoChunkTimestampUs) {
          throw new Error('Urutan frame encoder tidak berurutan (B-frame).');
        }
        lastVideoChunkTimestampUs = chunk.timestamp;
        videoChunkCount += 1;
        totalVideoBytes += chunk.byteLength;

        if (meta?.decoderConfig?.description) {
          const desc = toUint8Array(meta.decoderConfig.description);
          if (isMp4) {
            if (!isValidAvcDecoderConfig(desc)) {
              throw new Error('Metadata avcC video MP4 tidak valid.');
            }
            avccLengthSize = (desc[4] & 0x03) + 1;
          }
          sawDecoderDesc = true;
        }

        if (mp4Muxer) {
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          // Reject Annex-B start codes so unreadable MP4 files fail fast on frame 0
          if (isAnnexBStartCode(data)) {
            throw new Error('Encoder menghasilkan stream Annex-B yang tidak kompatibel dengan MP4.');
          }
          if (chunk.type === 'key' && avccLengthSize === 4 && data.byteLength >= 4) {
            const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
            const firstNaluLen = view.getUint32(0, false);
            if (firstNaluLen <= 0 || firstNaluLen > data.byteLength - 4) {
              throw new Error('Struktur NALU keyframe MP4 tidak valid.');
            }
          }
          const safeDurationUs =
            Number.isFinite(chunk.duration) && (chunk.duration ?? 0) > 0
              ? chunk.duration!
              : durationUs;
          mp4Muxer.addVideoChunkRaw(data, chunk.type, chunk.timestamp, safeDurationUs, meta);
        } else {
          webmMuxer?.addVideoChunk(chunk, meta);
        }
      } catch (err) {
        encoderError = err instanceof Error ? err : new Error(String(err));
      }
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  videoEncoder.configure(selectedVideo.encoderConfig);

  let audioEncoder: AudioEncoder | null = null;
  if (selectedAudio && audioBuffer) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        try {
          audioChunkCount += 1;
          if (mp4Muxer) {
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            // Reject ADTS-wrapped AAC frames so mp4-muxer never writes corrupt audio samples
            if (isAdtsHeader(data)) {
              throw new Error('Encoder audio mengeluarkan ADTS yang tidak kompatibel dengan MP4.');
            }
            const safeAudioDur =
              Number.isFinite(chunk.duration) && (chunk.duration ?? 0) > 0
                ? chunk.duration!
                : fallbackAudioDurationUs;
            mp4Muxer.addAudioChunkRaw(data, chunk.type, chunk.timestamp, safeAudioDur, meta);
          } else {
            webmMuxer?.addAudioChunk(chunk, meta);
          }
        } catch (err) {
          encoderError = err instanceof Error ? err : new Error(String(err));
        }
      },
      error: (err) => {
        encoderError = err instanceof Error ? err : new Error(String(err));
      },
    });
    audioEncoder.configure(selectedAudio.config);
  }

  try {
    // Hoist all loop-invariant lookups outside the hot per-frame loop
    const assetMap = new Map(project.assets.map((a) => [a.id, a]));
    const trackMap = new Map(project.tracks.map((t) => [t.id, t]));
    const visibleVideoClips = project.clips.filter((c) => {
      if (c.kind !== 'video' || !c.assetId) return false;
      const tr = trackMap.get(c.trackId);
      return Boolean(tr && tr.visible && (tr.type === 'video' || tr.type === 'overlay'));
    });
    const v1Track = project.tracks.find((tr) => tr.type === 'video' && tr.visible);
    const v1Clips = v1Track
      ? project.clips
          .filter((c) => c.trackId === v1Track.id)
          .sort((a, b) => a.startTime - b.startTime)
      : [];

    const totalFrames = Math.max(2, Math.round(totalDuration * fps));
    const actualVideoDurationSec = totalFrames / fps;
    const keyFrameInterval = Math.max(1, fps * 2); // keyframe every 2s: faster encode & crisp seeking
    const seekTolerance = Math.min(0.025, 0.45 / Math.max(1, fps));
    const primedClipIds = new Set<string>();
    const renderStartPerf = performance.now();
    let lastUiUpdateAt = 0;
    let lastYieldAt = renderStartPerf;

    for (let i = 0; i < totalFrames; i++) {
      if (isCancelled()) return null;
      if (encoderError) throw encoderError;

      // Stay strictly inside [0, totalDuration - 0.002] so the final frame never lands past clip end
      const t = Math.min(Math.max(0, totalDuration - 0.002), i / fps);

      // Collect active video clips at timestamp t
      const activeVideoClips: TimelineClip[] = [];
      for (let k = 0; k < visibleVideoClips.length; k++) {
        const c = visibleVideoClips[k];
        if (t >= c.startTime && t < c.startTime + c.duration) {
          activeVideoClips.push(c);
        }
      }

      // Also include previous V1 clip if inside a transition window
      if (v1Clips.length > 1) {
        let activeIdx = -1;
        for (let k = 0; k < v1Clips.length; k++) {
          const c = v1Clips[k];
          if (t >= c.startTime && t < c.startTime + c.duration) {
            activeIdx = k;
            break;
          }
        }
        if (activeIdx > 0) {
          const activeV1 = v1Clips[activeIdx];
          if (activeV1.transitionIn !== 'none') {
            const localT = t - activeV1.startTime;
            const transDur = Math.min(activeV1.transitionDuration, activeV1.duration * 0.8);
            if (localT < transDur && transDur > 0.01) {
              const prev = v1Clips[activeIdx - 1];
              if (prev.kind === 'video' && prev.assetId && !activeVideoClips.some((c) => c.id === prev.id)) {
                activeVideoClips.push(prev);
              }
            }
          }
        }
      }

      if (activeVideoClips.length > 0) {
        await Promise.all(
          activeVideoClips.map(async (clip) => {
            const asset = assetMap.get(clip.assetId!);
            const video = exportCache.clipVideos?.get(clip.id) ?? exportCache.videos.get(clip.assetId!);
            if (!asset || !video) return;
            const cacheKey = exportCache.clipVideos?.has(clip.id) ? clip.id : asset.id;
            // Save backup frame only periodically (every ~15 frames) to avoid wasting GPU blits on every frame
            if ((i % 15 === 0 || !exportCache.lastFrames.has(cacheKey)) && video.readyState >= 2 && video.videoWidth > 0) {
              saveClipPrevFrame(exportCache, cacheKey, video);
            }
            const maxDur = getSafeDuration(video, asset);
            const speed = Math.max(0.25, Math.min(4, clip.speed || 1));
            const clipTime =
              t >= clip.startTime + clip.duration
                ? Math.max(0, clip.duration - 0.02)
                : Math.max(0, t - clip.startTime);
            const rawTarget = Math.max(0, (clip.sourceOffset || 0) + clipTime * speed);
            const clamped = maxDur > 0 ? Math.min(Math.max(0, maxDur - 0.02), rawTarget) : rawTarget;
            const isFirst = !primedClipIds.has(clip.id);
            primedClipIds.add(clip.id);
            await seekVideoToExactFrame(video, clamped, isFirst ? 1200 : 800, seekTolerance, isFirst);
          })
        );
      }

      renderFrame(ctx, project, t, exportCache, {
        isExport: true,
        isPlaying: false,
        skipVideoSync: true,
      });

      const timestampUs = Math.round((i * 1_000_000) / fps);
      const frame = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: durationUs,
      });

      videoEncoder.encode(frame, { keyFrame: i % keyFrameInterval === 0 });
      frame.close();

      if (videoEncoder.encodeQueueSize >= 24) {
        await waitEncoderQueue(videoEncoder, 12);
      }

      // Throttle preview canvas draw & React state updates (~8 Hz) with live fps & ETA
      const now = performance.now();
      if (i === 0 || i === totalFrames - 1 || now - lastUiUpdateAt >= 120) {
        lastUiUpdateAt = now;
        drawPreviewCopy(canvas, resolvePreviewCanvas());
        const elapsedWallSec = Math.max(0.05, (now - renderStartPerf) / 1000);
        const curFps = (i + 1) / elapsedWallSec;
        const remainSec = Math.max(0, Math.round((totalFrames - (i + 1)) / Math.max(0.5, curFps)));
        const etaLabel = i > 5 && remainSec > 0 ? ` · ~${remainSec} dtk lagi` : '';
        onProgress?.(
          Math.min(96, ((i + 1) / totalFrames) * 96),
          t,
          `Frame ${i + 1}/${totalFrames} · ${Math.round(curFps)} fps${etaLabel}`
        );
      }

      // Yield to browser event loop every ~100ms to keep UI responsive without timer-clamp slowdown
      if (now - lastYieldAt >= 100 || i === totalFrames - 1) {
        lastYieldAt = now;
        await new Promise<void>((r) => window.setTimeout(r, 0));
      }
    }

    if (audioEncoder && audioBuffer) {
      await encodeAudioBufferWithWebCodecs(audioBuffer, audioEncoder, actualVideoDurationSec, isCancelled);
      if (isCancelled()) return null;
      await audioEncoder.flush();
      if (audioChunkCount === 0) {
        throw new Error('Encoder audio tidak menghasilkan sampel.');
      }
    }

    await videoEncoder.flush();
    if (encoderError) throw encoderError;

    // Guarantee the encoded output genuinely contains valid video frames & MP4 decoder config
    if (videoChunkCount < Math.max(1, Math.floor(totalFrames * 0.5)) || totalVideoBytes < 1024) {
      throw new Error('Video encoder menghasilkan frame kosong atau tidak lengkap.');
    }
    if (isMp4 && !sawDecoderDesc) {
      throw new Error('Metadata avcC video MP4 tidak tersedia.');
    }

    if (mp4Muxer && mp4Target) {
      mp4Muxer.finalize();
      const blob = new Blob([mp4Target.buffer], { type: 'video/mp4' });
      const playable = await isPlayableVideoBlob(blob, 'mp4', true);
      if (!playable) {
        throw new Error('Verifikasi file MP4 gagal: file tidak dapat diputar.');
      }
      onProgress?.(100, totalDuration, `Selesai · ${videoChunkCount} frame`);
      return {
        blob,
        ext: 'mp4',
        mime: 'video/mp4',
      };
    }

    if (webmMuxer && webmTarget) {
      webmMuxer.finalize();
      const blob = new Blob([webmTarget.buffer], { type: 'video/webm' });
      const playable = await isPlayableVideoBlob(blob, 'webm', true);
      if (!playable) {
        throw new Error('Verifikasi file WebM gagal: file tidak dapat diputar.');
      }
      onProgress?.(100, totalDuration, `Selesai · ${videoChunkCount} frame`);
      return {
        blob,
        ext: 'webm',
        mime: 'video/webm',
      };
    }

    return null;
  } finally {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // ignore
    }
    try {
      if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // ignore
    }
  }
}

function pickMediaRecorderMime(): { mime: string; ext: 'webm' } {
  // Always use WebM for MediaRecorder fallback because Chrome's MediaRecorder MP4
  // lacks a reliable finalized moov atom across desktop media players.
  const webmCandidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm;codecs=vp9,opus',
    'video/webm',
  ];

  for (const mime of webmCandidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
      return { mime, ext: 'webm' };
    }
  }
  return { mime: 'video/webm', ext: 'webm' };
}

async function runMediaRecorderFallback(
  params: RunExportParams,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  exportCache: MediaCache
): Promise<RunExportResult | null> {
  const {
    project,
    totalDuration,
    fps,
    bitrateMbps,
    audioLanguage,
    previewCanvas,
    getPreviewCanvas,
    isCancelled,
    onStatus,
    onProgress,
    onCodecSelected,
  } = params;
  const resolvePreviewCanvas = () => getPreviewCanvas?.() ?? previewCanvas ?? null;

  const { clips: eligibleAudio } = getEligibleAudioClips(project, totalDuration, audioLanguage);
  const hasRealAudio = eligibleAudio.length > 0;

  const assetMap = new Map(project.assets.map((a) => [a.id, a]));
  const trackMap = new Map(project.tracks.map((t) => [t.id, t]));

  // Align initial t=0 video frames
  const initialVideos = project.clips.filter(
    (c) => c.kind === 'video' && c.assetId && c.startTime <= 0.05 && c.startTime + c.duration > 0
  );
  await Promise.all(
    initialVideos.map(async (clip) => {
      const asset = assetMap.get(clip.assetId!);
      const video = exportCache.clipVideos?.get(clip.id) ?? exportCache.videos.get(clip.assetId!);
      if (!asset || !video) return;
      const maxDur = getSafeDuration(video, asset);
      const target = Math.max(0, clip.sourceOffset || 0);
      await seekVideoToExactFrame(
        video,
        maxDur > 0 ? Math.min(Math.max(0, maxDur - 0.02), target) : target,
        1200
      );
    })
  );

  renderFrame(ctx, project, 0, exportCache, {
    isExport: true,
    isPlaying: false,
    skipVideoSync: true,
  });
  drawPreviewCopy(canvas, resolvePreviewCanvas());

  const videoStream = canvas.captureStream(fps);
  const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];

  const audioEngine = hasRealAudio ? new StudioAudioEngine() : null;
  if (audioEngine) {
    try {
      const audioStream = audioEngine.getExportStream();
      tracks.push(...audioStream.getAudioTracks());
    } catch {
      // Video-only fallback if Web Audio stream is unavailable
    }
  }

  const combined = new MediaStream(tracks);
  const { mime, ext } = pickMediaRecorderMime();
  onCodecSelected?.(ext, mime);

  // Cap huge software bitrates so MediaRecorder never drops frames after keyframe 0
  const safeBitrate = Math.min(bitrateMbps, 24) * 1_000_000;
  const recorder = new MediaRecorder(combined, {
    mimeType: mime,
    videoBitsPerSecond: Math.round(safeBitrate),
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const completion = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
    recorder.onerror = (ev) => reject(ev);
  });

  try {
    onStatus?.('rendering');
    recorder.start(250);

    if (audioEngine) {
      await audioEngine.startPlayback(project, 0, {
        exportLanguage: audioLanguage,
        forExport: true,
      });
    }

    const startPerf = performance.now();
    const frameMs = 1000 / Math.max(15, Math.min(30, fps));
    let frameIndex = 0;

    while (!isCancelled()) {
      const t = Math.max(0, (performance.now() - startPerf) / 1000);
      if (t >= totalDuration) break;

      const activeVideoClips = project.clips.filter((c) => {
        if (c.kind !== 'video' || !c.assetId) return false;
        const tr = trackMap.get(c.trackId);
        if (!tr || !tr.visible) return false;
        if (tr.type !== 'video' && tr.type !== 'overlay') return false;
        return t >= c.startTime && t < c.startTime + c.duration;
      });

      if (activeVideoClips.length > 0) {
        await Promise.all(
          activeVideoClips.map(async (clip) => {
            const asset = assetMap.get(clip.assetId!);
            const video = exportCache.clipVideos?.get(clip.id) ?? exportCache.videos.get(clip.assetId!);
            if (!asset || !video) return;
            const maxDur = getSafeDuration(video, asset);
            const speed = Math.max(0.25, Math.min(4, clip.speed || 1));
            const rawTarget = Math.max(0, (clip.sourceOffset || 0) + (t - clip.startTime) * speed);
            const clamped = maxDur > 0 ? Math.min(Math.max(0, maxDur - 0.02), rawTarget) : rawTarget;
            await seekVideoToExactFrame(video, clamped, 600);
          })
        );
      }

      renderFrame(ctx, project, t, exportCache, {
        isExport: true,
        isPlaying: false,
        skipVideoSync: true,
      });
      drawPreviewCopy(canvas, resolvePreviewCanvas());
      frameIndex += 1;
      onProgress?.(Math.min(98, (t / totalDuration) * 98), t, `Frame ${frameIndex}`);

      await new Promise<void>((r) => window.setTimeout(r, frameMs));
    }

    if (isCancelled()) {
      if (recorder.state !== 'inactive') recorder.stop();
      return null;
    }

    renderFrame(ctx, project, Math.max(0, totalDuration - 0.02), exportCache, {
      isExport: true,
      isPlaying: false,
      skipVideoSync: true,
    });
    drawPreviewCopy(canvas, resolvePreviewCanvas());

    audioEngine?.stopAll();
    if (recorder.state === 'recording' && typeof recorder.requestData === 'function') {
      try {
        recorder.requestData();
      } catch {
        // ignore
      }
    }
    await new Promise<void>((r) => window.setTimeout(r, 120));
    if (recorder.state !== 'inactive') recorder.stop();

    const blob = await completion;
    const playable = await isPlayableVideoBlob(blob, 'webm', false);
    if (!playable) {
      throw new Error('Hasil export tidak dapat dibaca oleh pemutar video.');
    }
    onProgress?.(100, totalDuration, `Selesai · ${frameIndex} frame`);
    return { blob, ext, mime };
  } finally {
    audioEngine?.dispose();
    videoStream.getTracks().forEach((tr) => tr.stop());
  }
}

interface ExportAttempt {
  container: 'mp4' | 'webm';
  hwMode: HardwareAcceleration;
  allowAudio: boolean;
}

export async function runReliableVideoExport(
  params: RunExportParams
): Promise<RunExportResult | null> {
  const { project, totalDuration, audioLanguage, isCancelled, onStatus } = params;

  if (totalDuration <= 0.05) {
    throw new Error('Timeline masih kosong. Tambahkan video, gambar, atau audio sebelum export.');
  }

  const { width, height } = getSafeDimensions(params.width, params.height);
  onStatus?.('preparing');

  const host = createExportDomHost();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false }) ?? canvas.getContext('2d');
  if (!ctx) {
    host.remove();
    throw new Error('Browser tidak mendukung rendering kanvas untuk export.');
  }

  let exportCache: MediaCache | null = null;
  try {
    const [cache, audioBuffer] = await Promise.all([
      prepareExportCache(project.assets, project.clips, host),
      renderOfflineAudioBuffer(project, totalDuration, audioLanguage, 48000),
    ]);
    exportCache = cache;
    if (isCancelled()) return null;

    // Ordered fallback tiers guarantee the returned file is actually readable & playable.
    // Every returned blob is validated by container magic bytes + real <video> decoding.
    const attempts: ExportAttempt[] =
      params.format === 'mp4'
        ? [
            { container: 'mp4', hwMode: 'prefer-hardware', allowAudio: true },
            { container: 'mp4', hwMode: 'no-preference', allowAudio: true },
            { container: 'mp4', hwMode: 'prefer-software', allowAudio: true },
            { container: 'webm', hwMode: 'no-preference', allowAudio: true },
            { container: 'webm', hwMode: 'prefer-software', allowAudio: true },
            { container: 'mp4', hwMode: 'prefer-software', allowAudio: false },
          ]
        : [
            { container: 'webm', hwMode: 'prefer-hardware', allowAudio: true },
            { container: 'webm', hwMode: 'no-preference', allowAudio: true },
            { container: 'webm', hwMode: 'prefer-software', allowAudio: true },
            { container: 'mp4', hwMode: 'no-preference', allowAudio: true },
            { container: 'mp4', hwMode: 'prefer-software', allowAudio: true },
            { container: 'mp4', hwMode: 'prefer-software', allowAudio: false },
          ];

    for (const attempt of attempts) {
      if (!attempt.allowAudio && !audioBuffer) {
        // Already tried software MP4 with audioBuffer=null above
        continue;
      }
      try {
        const encoded = await runWebCodecsExport(
          params,
          attempt.container,
          attempt.hwMode,
          attempt.allowAudio,
          audioBuffer,
          width,
          height,
          canvas,
          ctx,
          exportCache
        );
        if (isCancelled()) return null;
        if (encoded && encoded.blob.size > 0) {
          return encoded;
        }
      } catch {
        if (isCancelled()) return null;
        // Continue to next compatible encoder/container tier
      }
    }

    // Last-resort fallback: WebM-only MediaRecorder verified with <video> decoder
    return await runMediaRecorderFallback(params, canvas, ctx, exportCache);
  } finally {
    if (exportCache) {
      pauseAllCachedVideos(exportCache);
      const uniqueVideos = new Set<HTMLVideoElement>([
        ...exportCache.videos.values(),
        ...(exportCache.clipVideos ? exportCache.clipVideos.values() : []),
      ]);
      uniqueVideos.forEach((v) => {
        v.removeAttribute('src');
        v.load();
      });
    }
    host.remove();
  }
}
