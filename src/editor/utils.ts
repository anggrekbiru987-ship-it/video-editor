import type { AspectRatioKey, ResolutionKey, TimelineClip } from './types';
import { ASPECT_RATIOS, RESOLUTION_MAP } from './presets';

export function uid(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function formatTimecode(seconds: number, fps = 60): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalFrames = Math.floor(safe * fps);
  const frames = totalFrames % fps;
  const totalSeconds = Math.floor(safe);
  const secs = totalSeconds % 60;
  const mins = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const p = (n: number) => n.toString().padStart(2, '0');
  return `${p(hours)}:${p(mins)}:${p(secs)}:${p(frames)}`;
}

export function formatShortTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${mins}:${secs.toString().padStart(2, '0')}.${tenths}`;
}

export function getProjectDuration(clips: TimelineClip[]): number {
  if (clips.length === 0) return 10;
  return Math.max(5, ...clips.map((c) => c.startTime + c.duration));
}

export function getOutputDimensions(
  resolution: ResolutionKey,
  aspectRatio: AspectRatioKey
): { width: number; height: number } {
  const longSide = RESOLUTION_MAP[resolution].longSide;
  const ratio = ASPECT_RATIOS[aspectRatio].ratio;
  if (ratio >= 1) {
    const height = Math.round(longSide / ratio);
    return { width: longSide, height: height % 2 === 0 ? height : height + 1 };
  }
  const width = Math.round(longSide * ratio);
  return { width: width % 2 === 0 ? width : width + 1, height: longSide };
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return [10, 126, 53];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

export async function extractAudioWaveform(src: string, samples = 80): Promise<number[]> {
  let ctx: AudioContext | null = null;
  try {
    const resp = await fetch(src);
    const buf = await resp.arrayBuffer();
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    const data = decoded.getChannelData(0);
    const blockSize = Math.max(1, Math.floor(data.length / samples));
    const wave: number[] = [];
    for (let i = 0; i < samples; i++) {
      let sum = 0;
      const start = i * blockSize;
      for (let j = 0; j < blockSize && start + j < data.length; j++) {
        sum += Math.abs(data[start + j]);
      }
      wave.push(Math.min(1, Math.max(0.08, (sum / blockSize) * 3.2)));
    }
    return wave;
  } catch {
    return Array.from({ length: samples }, (_, i) => 0.25 + 0.4 * Math.abs(Math.sin(i * 0.6)));
  } finally {
    if (ctx) {
      await ctx.close().catch(() => undefined);
    }
  }
}

export function probeMediaFile(file: File): Promise<{
  duration: number;
  width?: number;
  height?: number;
  url: string;
}> {
  const url = URL.createObjectURL(file);
  if (file.type.startsWith('image/')) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ duration: 5, width: img.naturalWidth, height: img.naturalHeight, url });
      img.onerror = () => resolve({ duration: 5, url });
      img.src = url;
    });
  }
  if (file.type.startsWith('video/')) {
    return new Promise((resolve) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.onloadedmetadata = () => {
        resolve({
          duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 5,
          width: video.videoWidth || undefined,
          height: video.videoHeight || undefined,
          url,
        });
      };
      video.onerror = () => resolve({ duration: 5, url });
      video.src = url;
    });
  }
  if (file.type.startsWith('audio/')) {
    return new Promise((resolve) => {
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      audio.onloadedmetadata = () => {
        resolve({
          duration: Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 5,
          url,
        });
      };
      audio.onerror = () => resolve({ duration: 5, url });
      audio.src = url;
    });
  }
  return Promise.resolve({ duration: 5, url });
}
