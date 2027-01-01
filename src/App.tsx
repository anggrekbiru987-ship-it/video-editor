import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import type {
  AspectRatioKey,
  InspectorTab,
  LanguageCode,
  MediaAsset,
  ProjectState,
  TimelineClip,
  Track,
  TransitionType,
} from './editor/types';
import {
  DEFAULT_CHROMA,
  DEFAULT_GRADE,
  DEFAULT_STABILIZATION,
  INITIAL_PROJECT,
} from './editor/presets';
import { getProjectDuration, hexToRgb, uid } from './editor/utils';
import {
  createMediaCache,
  detectBorderBackgroundColor,
  preloadAllVisualAssets,
} from './editor/renderer';
import { StudioAudioEngine } from './editor/audioEngine';
import { PreviewMonitor } from './components/PreviewMonitor';
import { InspectorPanel } from './components/InspectorPanel';
import { Timeline } from './components/Timeline';
import { ExportModal } from './components/ExportModal';

const TOP_NAV: { tab: InspectorTab; label: string }[] = [
  { tab: 'media', label: 'Media' },
  { tab: 'color', label: 'Warna AI' },
  { tab: 'transitions', label: 'Transisi 3D' },
  { tab: 'chroma', label: 'Chroma Key' },
  { tab: 'audio', label: 'Audio' },
];

export default function App() {
  const [project, setProject] = useState<ProjectState>(INITIAL_PROJECT);
  const [historyPast, setHistoryPast] = useState<ProjectState[]>([]);
  const [historyFuture, setHistoryFuture] = useState<ProjectState[]>([]);

  const [activeTab, setActiveTab] = useState<InspectorTab>('media');
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [masterVolume, setMasterVolume] = useState(1);
  const [isLooping, setIsLooping] = useState(true);
  const [compareMode, setCompareMode] = useState(false);
  const [zoom, setZoom] = useState(56);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [timelineHeight, setTimelineHeight] = useState(318);
  const [exportOpen, setExportOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const mediaCacheRef = useRef(createMediaCache());
  const audioEngineRef = useRef<StudioAudioEngine | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const playStartPerfRef = useRef<number>(0);
  const playStartTimeRef = useRef<number>(0);
  const timeRef = useRef<number>(0);
  const projectRef = useRef<ProjectState>(project);
  const totalDurationRef = useRef<number>(0);
  const isLoopingRef = useRef<boolean>(isLooping);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const seekAudioTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const totalDuration = useMemo(() => getProjectDuration(project.clips), [project.clips]);

  // Keep latest values in refs without tearing down the playback clock
  projectRef.current = project;
  totalDurationRef.current = totalDuration;
  isLoopingRef.current = isLooping;
  isPlayingRef.current = isPlaying;

  const selectedClip = useMemo(
    () => project.clips.find((c) => c.id === selectedClipId) ?? null,
    [project.clips, selectedClipId]
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Preload initial images immediately so canvas renders frame 0 crisply
  useEffect(() => {
    let alive = true;
    preloadAllVisualAssets(project.assets, mediaCacheRef.current).then(() => {
      if (alive && !isPlayingRef.current && timeRef.current === 0) {
        timeRef.current = 0.0001;
        setCurrentTime(0.0001);
      }
    });
    return () => {
      alive = false;
    };
  }, [project.assets]);

  // Initialize audio engine once
  useEffect(() => {
    audioEngineRef.current = new StudioAudioEngine();
    return () => {
      audioEngineRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    audioEngineRef.current?.setMasterVolume(isMuted ? 0 : masterVolume);
  }, [isMuted, masterVolume]);

  const commitHistory = useCallback(() => {
    setHistoryPast((prev) => [...prev.slice(-24), project]);
    setHistoryFuture([]);
  }, [project]);

  const handleUndo = useCallback(() => {
    if (historyPast.length === 0) return;
    const prev = historyPast[historyPast.length - 1];
    setHistoryPast((p) => p.slice(0, -1));
    setHistoryFuture((f) => [project, ...f.slice(0, 24)]);
    setProject(prev);
    showToast('Perubahan diurungkan');
  }, [historyPast, project, showToast]);

  const handleRedo = useCallback(() => {
    if (historyFuture.length === 0) return;
    const next = historyFuture[0];
    setHistoryFuture((f) => f.slice(1));
    setHistoryPast((p) => [...p.slice(-24), project]);
    setProject(next);
    showToast('Perubahan diulangi');
  }, [historyFuture, project, showToast]);

  // Monotonic playback loop — never fights React state or jumps backward
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (seekAudioTimerRef.current) {
        window.clearTimeout(seekAudioTimerRef.current);
        seekAudioTimerRef.current = null;
      }
      audioEngineRef.current?.stopAll();
      return;
    }

    playStartTimeRef.current = timeRef.current;
    playStartPerfRef.current = performance.now();
    void audioEngineRef.current?.startPlayback(projectRef.current, timeRef.current);

    const step = (now: number) => {
      const dur = totalDurationRef.current;
      const elapsed = Math.max(0, (now - playStartPerfRef.current) / 1000);
      const next = playStartTimeRef.current + elapsed;

      if (next >= dur) {
        if (isLoopingRef.current) {
          playStartTimeRef.current = 0;
          playStartPerfRef.current = now;
          timeRef.current = 0;
          setCurrentTime(0);
          void audioEngineRef.current?.startPlayback(projectRef.current, 0);
        } else {
          timeRef.current = dur;
          setCurrentTime(dur);
          setIsPlaying(false);
          return;
        }
      } else {
        timeRef.current = next;
        setCurrentTime(next);
      }

      rafRef.current = requestAnimationFrame(step);
    };

    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isPlaying]);

  // Resync live audio cleanly when clips/tracks/language change during playback
  // without restarting or bouncing the visual playhead clock
  useEffect(() => {
    if (!isPlayingRef.current) return;
    if (seekAudioTimerRef.current) window.clearTimeout(seekAudioTimerRef.current);
    seekAudioTimerRef.current = window.setTimeout(() => {
      if (isPlayingRef.current) {
        void audioEngineRef.current?.startPlayback(projectRef.current, timeRef.current);
      }
    }, 100);
  }, [project.clips, project.tracks, project.activeLanguage]);

  const handleSeek = useCallback((time: number) => {
    const clamped = Math.max(0, Math.min(totalDurationRef.current, Number.isFinite(time) ? time : 0));
    timeRef.current = clamped;
    playStartTimeRef.current = clamped;
    playStartPerfRef.current = performance.now();
    setCurrentTime(clamped);

    if (isPlayingRef.current) {
      if (seekAudioTimerRef.current) window.clearTimeout(seekAudioTimerRef.current);
      seekAudioTimerRef.current = window.setTimeout(() => {
        if (isPlayingRef.current) {
          void audioEngineRef.current?.startPlayback(projectRef.current, timeRef.current);
        }
      }, 90);
    }
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (!isPlayingRef.current && timeRef.current >= totalDurationRef.current - 0.05) {
      timeRef.current = 0;
      playStartTimeRef.current = 0;
      playStartPerfRef.current = performance.now();
      setCurrentTime(0);
    }
    setIsPlaying((p) => !p);
  }, []);

  const handleUpdateClip = useCallback(
    (clipId: string, patch: Partial<TimelineClip>, recordHistory = false) => {
      if (recordHistory) {
        setHistoryPast((prev) => [...prev.slice(-24), project]);
        setHistoryFuture([]);
      }
      setProject((prev) => ({
        ...prev,
        clips: prev.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
      }));
    },
    [project]
  );

  const handleUpdateTrack = useCallback((trackId: string, patch: Partial<Track>) => {
    setProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)),
    }));
  }, []);

  const handleAddClipFromAsset = useCallback(
    (asset: MediaAsset, targetTrackType: 'video' | 'overlay' | 'audio' = 'video') => {
      commitHistory();
      const track =
        project.tracks.find((t) => t.type === targetTrackType) ??
        project.tracks.find((t) => t.type === 'video')!;

      const existing = project.clips.filter((c) => c.trackId === track.id);
      const endTime =
        targetTrackType === 'video'
          ? existing.reduce((max, c) => Math.max(max, c.startTime + c.duration), 0)
          : currentTime;

      const clip: TimelineClip = {
        id: uid('clip'),
        trackId: track.id,
        assetId: asset.id,
        name: asset.name.replace(/\.[^.]+$/, ''),
        kind: asset.kind,
        startTime: Number(endTime.toFixed(2)),
        duration: Math.max(0.8, asset.duration),
        sourceOffset: 0,
        speed: 1,
        volume: asset.kind === 'audio' ? 0.9 : 1,
        opacity: 1,
        language: asset.language,
        transitionIn: targetTrackType === 'video' ? 'dissolve' : 'none',
        transitionDuration: 0.6,
        colorGrade: { ...DEFAULT_GRADE },
        chromaKey: asset.isChromaSample
          ? { ...DEFAULT_CHROMA, enabled: true, keyColor: '#0B7B34', similarity: 44, smoothness: 26, spill: 65 }
          : { ...DEFAULT_CHROMA },
        stabilization: { ...DEFAULT_STABILIZATION },
        waveform: asset.waveform,
      };

      setProject((prev) => ({ ...prev, clips: [...prev.clips, clip] }));
      setSelectedClipId(clip.id);
      showToast(`"${clip.name}" ditambahkan ke trek ${track.shortLabel}`);
    },
    [project.tracks, project.clips, currentTime, commitHistory, showToast]
  );

  const handleDropAsset = useCallback(
    (assetId: string, trackId: string, startTime: number) => {
      const asset = projectRef.current.assets.find((a) => a.id === assetId);
      if (!asset) return;

      let targetTrack = projectRef.current.tracks.find((t) => t.id === trackId);
      const isAudioTrack = (t?: Track) =>
        Boolean(t && (t.type === 'audio' || t.type === 'multilingual' || t.type === 'voiceover'));
      const isVisualTrack = (t?: Track) =>
        Boolean(t && (t.type === 'video' || t.type === 'overlay'));

      // Smart route if dropped on an incompatible track
      if (asset.kind === 'audio' && !isAudioTrack(targetTrack)) {
        targetTrack = projectRef.current.tracks.find((t) => t.type === 'audio');
      } else if ((asset.kind === 'image' || asset.kind === 'video') && !isVisualTrack(targetTrack)) {
        targetTrack = projectRef.current.tracks.find((t) => t.type === 'video');
      }

      if (!targetTrack) return;
      if (targetTrack.locked) {
        showToast('Trek terkunci — buka kunci terlebih dahulu');
        return;
      }

      commitHistory();
      const safeStart = Math.max(0, Number(startTime.toFixed(2)));
      const clip: TimelineClip = {
        id: uid('clip'),
        trackId: targetTrack.id,
        assetId: asset.id,
        name: asset.name.replace(/\.[^.]+$/, ''),
        kind: asset.kind,
        startTime: safeStart,
        duration: Math.max(0.8, asset.duration),
        sourceOffset: 0,
        speed: 1,
        volume: asset.kind === 'audio' ? 0.9 : 1,
        opacity: 1,
        language: asset.language,
        transitionIn: targetTrack.type === 'video' ? 'dissolve' : 'none',
        transitionDuration: 0.6,
        colorGrade: { ...DEFAULT_GRADE },
        chromaKey: asset.isChromaSample
          ? { ...DEFAULT_CHROMA, enabled: true, keyColor: '#0B7B34', similarity: 44, smoothness: 26, spill: 65 }
          : { ...DEFAULT_CHROMA },
        stabilization: { ...DEFAULT_STABILIZATION },
        waveform: asset.waveform,
      };

      setProject((prev) => ({ ...prev, clips: [...prev.clips, clip] }));
      setSelectedClipId(clip.id);
      showToast(`"${clip.name}" dijatuhkan ke ${targetTrack.shortLabel} (${safeStart.toFixed(1)}s)`);
    },
    [commitHistory, showToast]
  );

  const handleDeleteAsset = useCallback(
    (assetId: string) => {
      const target = projectRef.current.assets.find((a) => a.id === assetId);
      if (!target) return;

      const linkedClips = projectRef.current.clips.filter((c) => c.assetId === assetId);
      const removedClipIds = new Set(linkedClips.map((c) => c.id));

      commitHistory();
      setProject((prev) => ({
        ...prev,
        assets: prev.assets.filter((a) => a.id !== assetId),
        clips: prev.clips.filter((c) => c.assetId !== assetId),
      }));

      if (selectedClipId && removedClipIds.has(selectedClipId)) {
        setSelectedClipId(null);
      }

      // Clean up preview media cache entries cleanly (keep blob URL alive so Undo still works)
      const cache = mediaCacheRef.current;
      cache.images.delete(assetId);
      const cachedVid = cache.videos.get(assetId);
      if (cachedVid) {
        try {
          cachedVid.pause();
        } catch {
          // ignore
        }
        cache.videos.delete(assetId);
      }
      cache.lastFrames.delete(assetId);

      showToast(
        linkedClips.length > 0
          ? `"${target.name}" dihapus (${linkedClips.length} klip di timeline ikut dihapus)`
          : `"${target.name}" dihapus dari media`
      );
    },
    [commitHistory, selectedClipId, showToast]
  );

  const handleToggleRemoveBg = useCallback(
    (clipId: string) => {
      const currentProject = projectRef.current;
      const clip = currentProject.clips.find((c) => c.id === clipId);
      if (!clip || (clip.kind !== 'image' && clip.kind !== 'video')) return;

      const track = currentProject.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked) {
        showToast('Trek terkunci — buka kunci terlebih dahulu');
        return;
      }

      commitHistory();
      setSelectedClipId(clip.id);

      if (clip.chromaKey.enabled) {
        setProject((prev) => ({
          ...prev,
          clips: prev.clips.map((c) =>
            c.id === clip.id ? { ...c, chromaKey: { ...c.chromaKey, enabled: false } } : c
          ),
        }));
        showToast(`Background "${clip.name}" dikembalikan`);
        return;
      }

      const applyDetected = (detectedHex: string) => {
        const [kr, kg, kb] = hexToRgb(detectedHex);
        const kCb = -0.168736 * kr - 0.331264 * kg + 0.5 * kb;
        const kCr = 0.5 * kr - 0.418688 * kg - 0.081312 * kb;
        const isChromatic = Math.hypot(kCb, kCr) > 18;
        const isOverlayTrack = track?.type === 'overlay';

        setProject((prev) => ({
          ...prev,
          clips: prev.clips.map((c) =>
            c.id === clip.id
              ? {
                  ...c,
                  chromaKey: {
                    ...c.chromaKey,
                    enabled: true,
                    keyColor: detectedHex,
                    similarity: isChromatic ? 42 : 30,
                    smoothness: isChromatic ? 24 : 18,
                    spill: isChromatic ? 60 : 0,
                    scale: isOverlayTrack ? c.chromaKey.scale : 1,
                    posX: isOverlayTrack ? c.chromaKey.posX : 0,
                    posY: isOverlayTrack ? c.chromaKey.posY : 0,
                  },
                }
              : c
          ),
        }));
        showToast(`Background dihapus otomatis (${detectedHex})`);
      };

      const asset = clip.assetId
        ? currentProject.assets.find((a) => a.id === clip.assetId)
        : undefined;
      if (!asset) {
        applyDetected('#0B7B34');
        return;
      }

      if (asset.kind === 'image') {
        const cachedImg = mediaCacheRef.current.images.get(asset.id);
        if (cachedImg && cachedImg.complete && cachedImg.naturalWidth > 0) {
          applyDetected(detectBorderBackgroundColor(cachedImg));
          return;
        }
        const img = new Image();
        if (!asset.src.startsWith('blob:') && !asset.src.startsWith('data:')) {
          img.crossOrigin = 'anonymous';
        }
        img.onload = () => applyDetected(detectBorderBackgroundColor(img));
        img.onerror = () => applyDetected('#0B7B34');
        img.src = asset.src;
        return;
      }

      const cachedVid = mediaCacheRef.current.videos.get(asset.id);
      if (cachedVid && cachedVid.readyState >= 2 && cachedVid.videoWidth > 0) {
        applyDetected(detectBorderBackgroundColor(cachedVid));
        return;
      }
      const fallbackFrame = mediaCacheRef.current.lastFrames.get(asset.id);
      if (fallbackFrame) {
        applyDetected(detectBorderBackgroundColor(fallbackFrame));
        return;
      }
      applyDetected(asset.isChromaSample ? '#0B7B34' : '#101218');
    },
    [commitHistory, showToast]
  );

  const handleAddAsset = useCallback(
    (
      asset: MediaAsset,
      addToTimeline = false,
      targetTrackType: 'video' | 'overlay' | 'audio' | 'multilingual' | 'voiceover' = 'video'
    ) => {
      setProject((prev) => ({ ...prev, assets: [asset, ...prev.assets] }));
      if (addToTimeline) {
        const track =
          project.tracks.find((t) => t.type === targetTrackType) ??
          project.tracks.find((t) => t.type === 'video')!;
        const existing = project.clips.filter((c) => c.trackId === track.id);
        const start =
          targetTrackType === 'video'
            ? existing.reduce((max, c) => Math.max(max, c.startTime + c.duration), 0)
            : currentTime;
        const clip: TimelineClip = {
          id: uid('clip'),
          trackId: track.id,
          assetId: asset.id,
          name: asset.name.replace(/\.[^.]+$/, ''),
          kind: asset.kind,
          startTime: Number(start.toFixed(2)),
          duration: Math.max(0.8, asset.duration),
          sourceOffset: 0,
          speed: 1,
          volume: asset.kind === 'audio' ? 0.9 : 1,
          opacity: 1,
          language: asset.language,
          transitionIn: targetTrackType === 'video' ? 'dissolve' : 'none',
          transitionDuration: 0.6,
          colorGrade: { ...DEFAULT_GRADE },
          chromaKey: { ...DEFAULT_CHROMA },
          stabilization: { ...DEFAULT_STABILIZATION },
          waveform: asset.waveform,
        };
        setProject((prev) => ({ ...prev, clips: [...prev.clips, clip] }));
        setSelectedClipId(clip.id);
        showToast(`"${clip.name}" ditambahkan ke trek ${track.shortLabel}`);
      }
    },
    [project.tracks, project.clips, currentTime, showToast]
  );

  const handleInsertRecordedAudio = useCallback(
    (asset: MediaAsset, trackType: 'voiceover' | 'multilingual', language?: LanguageCode) => {
      commitHistory();
      const track = project.tracks.find((t) => t.type === trackType);
      if (!track) return;
      const clip: TimelineClip = {
        id: uid('audio-clip'),
        trackId: track.id,
        assetId: asset.id,
        name: asset.name,
        kind: 'audio',
        startTime: Number(currentTime.toFixed(2)),
        duration: asset.duration,
        sourceOffset: 0,
        speed: 1,
        volume: 1,
        opacity: 1,
        language,
        transitionIn: 'none',
        transitionDuration: 0,
        colorGrade: { ...DEFAULT_GRADE },
        chromaKey: { ...DEFAULT_CHROMA },
        stabilization: { ...DEFAULT_STABILIZATION },
        waveform: asset.waveform,
      };
      setProject((prev) => ({
        ...prev,
        assets: [asset, ...prev.assets],
        clips: [...prev.clips, clip],
      }));
      setSelectedClipId(clip.id);
    },
    [commitHistory, project.tracks, currentTime]
  );

  const handleAddTextClip = useCallback(() => {
    commitHistory();
    const track = project.tracks.find((t) => t.type === 'text');
    if (!track) return;
    const clip: TimelineClip = {
      id: uid('text'),
      trackId: track.id,
      name: 'Judul Baru',
      kind: 'text',
      startTime: Number(currentTime.toFixed(2)),
      duration: 4,
      sourceOffset: 0,
      speed: 1,
      volume: 0,
      opacity: 1,
      transitionIn: 'dissolve',
      transitionDuration: 0.4,
      colorGrade: { ...DEFAULT_GRADE },
      chromaKey: { ...DEFAULT_CHROMA },
      stabilization: { ...DEFAULT_STABILIZATION },
      textOverlay: {
        content: 'Babak Baru',
        subtitle: 'Teks overlay sinematik',
        fontSize: 48,
        color: '#FFFFFF',
        accentColor: '#E59F24',
        bgOpacity: 0.35,
        align: 'center',
        posY: 78,
        animation: 'slide_up',
      },
    };
    setProject((prev) => ({ ...prev, clips: [...prev.clips, clip] }));
    setSelectedClipId(clip.id);
    showToast('Judul baru ditambahkan ke trek T1');
  }, [commitHistory, project.tracks, currentTime, showToast]);

  // Split clip at playhead (uses live timeRef.current so cuts are always accurate)
  const handleSplit = useCallback(
    (targetClipId?: string) => {
      const playTime = timeRef.current;
      const preferredId = targetClipId ?? selectedClipId;
      const currentProject = projectRef.current;
      const target =
        currentProject.clips.find(
          (c) =>
            c.id === preferredId &&
            playTime > c.startTime + 0.12 &&
            playTime < c.startTime + c.duration - 0.12
        ) ??
        currentProject.clips.find(
          (c) =>
            playTime > c.startTime + 0.12 &&
            playTime < c.startTime + c.duration - 0.12
        );

      if (!target) {
        showToast('Pindahkan playhead ke tengah klip untuk memotong');
        return;
      }

      const track = currentProject.tracks.find((t) => t.id === target.trackId);
      if (track?.locked) {
        showToast('Trek terkunci — buka kunci terlebih dahulu');
        return;
      }

      const splitAt = Number(playTime.toFixed(2));
      const clipEnd = target.startTime + target.duration;
      const firstDur = Number((splitAt - target.startTime).toFixed(2));
      const secondDur = Number((clipEnd - splitAt).toFixed(2));
      if (!Number.isFinite(firstDur) || !Number.isFinite(secondDur) || firstDur < 0.08 || secondDur < 0.08) {
        showToast('Posisi potong terlalu dekat dengan tepi klip');
        return;
      }

      const safeSpeed = Number.isFinite(target.speed) && target.speed > 0 ? target.speed : 1;
      const safeOffset = Number.isFinite(target.sourceOffset) && target.sourceOffset >= 0 ? target.sourceOffset : 0;

      commitHistory();

      // Slice audio waveform proportionally so both halves display accurate peaks
      let firstWaveform = target.waveform;
      let secondWaveform = target.waveform;
      if (Array.isArray(target.waveform) && target.waveform.length >= 2) {
        const ratio = Math.max(0.01, Math.min(0.99, firstDur / Math.max(0.01, target.duration)));
        const splitIdx = Math.max(1, Math.min(target.waveform.length - 1, Math.round(target.waveform.length * ratio)));
        firstWaveform = target.waveform.slice(0, splitIdx);
        secondWaveform = target.waveform.slice(splitIdx);
      }

      const second: TimelineClip = {
        ...target,
        id: uid('clip'),
        name: `${target.name} (2)`,
        startTime: splitAt,
        duration: secondDur,
        sourceOffset: Number((safeOffset + firstDur * safeSpeed).toFixed(2)),
        transitionIn: 'none',
        waveform: secondWaveform,
      };

      setProject((prev) => ({
        ...prev,
        clips: prev.clips.flatMap((c) =>
          c.id === target.id ? [{ ...c, duration: firstDur, waveform: firstWaveform }, second] : [c]
        ),
      }));
      setSelectedClipId(second.id);
      showToast(`Klip "${target.name}" dipotong pada ${splitAt.toFixed(1)}s`);
    },
    [selectedClipId, commitHistory, showToast]
  );

  // Merge selected clip with next clip on same track
  const handleMerge = useCallback(() => {
    if (!selectedClipId) return;
    const clip = project.clips.find((c) => c.id === selectedClipId);
    if (!clip) return;
    const track = project.tracks.find((t) => t.id === clip.trackId);
    if (track?.locked) {
      showToast('Trek terkunci — buka kunci terlebih dahulu');
      return;
    }
    const sameTrack = project.clips
      .filter((c) => c.trackId === clip.trackId)
      .sort((a, b) => a.startTime - b.startTime);
    const idx = sameTrack.findIndex((c) => c.id === clip.id);
    const nextClip = idx >= 0 ? sameTrack[idx + 1] : undefined;
    if (!nextClip) return;

    commitHistory();
    const mergedEnd = Math.max(clip.startTime + clip.duration, nextClip.startTime + nextClip.duration);
    const mergedDur = Number((mergedEnd - clip.startTime).toFixed(2));
    const mergedWaveform =
      clip.waveform && nextClip.waveform && clip.assetId === nextClip.assetId
        ? [...clip.waveform, ...nextClip.waveform]
        : clip.waveform;

    setProject((prev) => ({
      ...prev,
      clips: prev.clips
        .filter((c) => c.id !== nextClip.id)
        .map((c) => (c.id === clip.id ? { ...c, duration: mergedDur, waveform: mergedWaveform } : c)),
    }));
    showToast(`Klip digabung menjadi ${mergedDur.toFixed(1)}s`);
  }, [project.clips, project.tracks, selectedClipId, commitHistory, showToast]);

  const handleDuplicate = useCallback(
    (targetClipId?: string) => {
      const id = targetClipId ?? selectedClipId;
      const source = project.clips.find((c) => c.id === id);
      if (!source) return;
      commitHistory();
      const copy: TimelineClip = {
        ...source,
        id: uid('clip'),
        name: `${source.name} (Salinan)`,
        startTime: Number((source.startTime + source.duration + 0.1).toFixed(2)),
      };
      setProject((prev) => ({ ...prev, clips: [...prev.clips, copy] }));
      setSelectedClipId(copy.id);
      showToast('Klip diduplikat');
    },
    [project.clips, selectedClipId, commitHistory, showToast]
  );

  const handleDelete = useCallback(
    (targetClipId?: string) => {
      const id = targetClipId ?? selectedClipId;
      if (!id) return;
      const clip = project.clips.find((c) => c.id === id);
      if (!clip) return;
      const track = project.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked) {
        showToast('Trek terkunci — buka kunci terlebih dahulu');
        return;
      }
      commitHistory();
      setProject((prev) => ({
        ...prev,
        clips: prev.clips.filter((c) => c.id !== id),
      }));
      if (selectedClipId === id) setSelectedClipId(null);
      showToast(`"${clip.name}" dihapus dari timeline`);
    },
    [project.clips, project.tracks, selectedClipId, commitHistory, showToast]
  );

  const handleRippleDelete = useCallback(
    (targetClipId: string) => {
      const clip = project.clips.find((c) => c.id === targetClipId);
      if (!clip) return;
      const track = project.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked) {
        showToast('Trek terkunci — buka kunci terlebih dahulu');
        return;
      }
      commitHistory();
      const removedStart = clip.startTime;
      const removedDuration = clip.duration;
      setProject((prev) => ({
        ...prev,
        clips: prev.clips
          .filter((c) => c.id !== targetClipId)
          .map((c) => {
            if (c.trackId === clip.trackId && c.startTime > removedStart) {
              return {
                ...c,
                startTime: Math.max(0, Number((c.startTime - removedDuration).toFixed(2))),
              };
            }
            return c;
          }),
      }));
      if (selectedClipId === targetClipId) setSelectedClipId(null);
      showToast(`"${clip.name}" dihapus & celah ditutup`);
    },
    [project.clips, project.tracks, selectedClipId, commitHistory, showToast]
  );

  const handleApplyTransitionToAll = useCallback(
    (transition: TransitionType, duration: number) => {
      commitHistory();
      const v1Track = project.tracks.find((t) => t.type === 'video');
      if (!v1Track) return;
      setProject((prev) => ({
        ...prev,
        clips: prev.clips.map((c) =>
          c.trackId === v1Track.id ? { ...c, transitionIn: transition, transitionDuration: duration } : c
        ),
      }));
      showToast('Transisi diterapkan ke semua klip Video Utama');
    },
    [commitHistory, project.tracks, showToast]
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if ((e.key === 's' || e.key === 'S') && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        handleSplit();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedClipId) {
          e.preventDefault();
          handleDelete();
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if (e.key === 'Home') {
        e.preventDefault();
        handleSeek(0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleTogglePlay, handleSplit, handleDelete, handleUndo, handleRedo, handleSeek, selectedClipId]);

  // Resizable splitter between Preview and Timeline
  const startTimelineResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = timelineHeight;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(210, Math.min(window.innerHeight * 0.56, startH + (startY - ev.clientY)));
      setTimelineHeight(Math.round(next));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0C0D10] text-[#E6E8EE] overflow-hidden">
      {/* Top Bar — Strict 3-zone contract */}
      <header className="shrink-0 h-14 px-6 bg-[#111318] border-b border-[#232732] flex items-center justify-between gap-8">
        {/* Zone 1: Brand Logo, Wordmark & Editable Video Title */}
        <div className="flex items-center gap-3 min-w-0 shrink">
          <div className="flex items-center gap-2.5 shrink-0">
            <img
              src="/app-icon.png"
              alt="Logo Video Editor 2"
              className="w-8 h-8 rounded-md object-cover border border-[#E59F24]/50 shrink-0"
            />
            <span className="text-[16px] font-bold tracking-tight text-white whitespace-nowrap">
              Video Editor 2
            </span>
          </div>
          <span className="hidden sm:block w-px h-5 bg-[#272B36] shrink-0" aria-hidden="true" />
          <input
            type="text"
            value={project.name}
            maxLength={100}
            onChange={(e) => setProject((prev) => ({ ...prev, name: e.target.value }))}
            aria-label="Judul proyek atau video"
            title="Judul proyek / video (otomatis digunakan saat export & upload YouTube)"
            placeholder="Judul video..."
            className="hidden sm:block w-36 lg:w-52 px-2 py-1 text-[13px] font-medium text-[#E6E8EE] placeholder-[#6B7385] bg-transparent hover:bg-[#191C24] focus:bg-[#0C0D10] border border-transparent hover:border-[#2C3140] focus:border-[#E59F24] rounded outline-none truncate transition-colors"
          />
        </div>

        {/* Zone 2: Clean single-line navigation links */}
        <nav className="hidden md:flex items-center gap-6 text-[13px] font-medium">
          {TOP_NAV.map((item) => {
            const active = activeTab === item.tab;
            return (
              <button
                key={item.tab}
                type="button"
                onClick={() => setActiveTab(item.tab)}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                  active
                    ? 'text-white border-[#E59F24]'
                    : 'text-[#9BA3B4] border-transparent hover:text-white'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <button
          type="button"
          onClick={() => {
            setIsPlaying(false);
            setExportOpen(true);
          }}
          className="inline-flex items-center gap-2 px-4 py-2 bg-[#E59F24] hover:bg-[#F0B03C] text-[#0C0D10] text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          Export 4K 60fps
        </button>
      </header>

      {/* Main Split Area: Inspector + Preview Monitor */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div className="w-[336px] lg:w-[364px] shrink-0 h-full min-h-0">
          <InspectorPanel
            activeTab={activeTab}
            onTabChange={setActiveTab}
            project={project}
            selectedClip={selectedClip}
            currentTime={currentTime}
            previewCanvasRef={previewCanvasRef}
            compareMode={compareMode}
            onToggleCompare={() => setCompareMode((c) => !c)}
            onAddAsset={handleAddAsset}
            onDeleteAsset={handleDeleteAsset}
            onAddClipFromAsset={handleAddClipFromAsset}
            onAddTextClip={handleAddTextClip}
            onUpdateClip={handleUpdateClip}
            onUpdateTrack={handleUpdateTrack}
            onApplyTransitionToAll={handleApplyTransitionToAll}
            onInsertRecordedAudio={handleInsertRecordedAudio}
            onLanguageChange={(lang) => {
              setProject((prev) => ({ ...prev, activeLanguage: lang }));
              showToast(`Bahasa audio aktif: ${lang.toUpperCase()}`);
            }}
            onToast={showToast}
          />
        </div>

        <main className="flex-1 min-w-0 h-full min-h-0">
          <PreviewMonitor
            project={project}
            currentTime={currentTime}
            totalDuration={totalDuration}
            isPlaying={isPlaying}
            isMuted={isMuted}
            masterVolume={masterVolume}
            isLooping={isLooping}
            mediaCache={mediaCacheRef.current}
            canvasRef={previewCanvasRef}
            compareMode={compareMode}
            onToggleCompare={() => setCompareMode((c) => !c)}
            onTogglePlay={handleTogglePlay}
            onSeek={handleSeek}
            onToggleMute={() => setIsMuted((m) => !m)}
            onMasterVolumeChange={(vol) => {
              const clamped = Math.max(0, Math.min(1.5, vol));
              setMasterVolume(clamped);
              if (clamped <= 0.001) setIsMuted(true);
              else if (isMuted) setIsMuted(false);
            }}
            onToggleLoop={() => setIsLooping((l) => !l)}
            onAspectChange={(ratio: AspectRatioKey) => {
              setProject((prev) => ({ ...prev, aspectRatio: ratio }));
              showToast(`Rasio kanvas diubah ke ${ratio}`);
            }}
          />
        </main>
      </div>

      {/* Horizontal Resize Handle */}
      <div
        onPointerDown={startTimelineResize}
        className="shrink-0 h-1.5 bg-[#121419] hover:bg-[#E59F24]/50 cursor-row-resize transition-colors border-t border-[#1D212A]"
        title="Seret untuk mengubah tinggi timeline"
      />

      {/* Bottom Multi-Layer Timeline */}
      <div style={{ height: timelineHeight }} className="shrink-0 min-h-0">
        <Timeline
          project={project}
          currentTime={currentTime}
          totalDuration={totalDuration}
          selectedClipId={selectedClipId}
          zoom={zoom}
          snapEnabled={snapEnabled}
          canUndo={historyPast.length > 0}
          canRedo={historyFuture.length > 0}
          onSelectClip={setSelectedClipId}
          onSeek={handleSeek}
          onZoomChange={setZoom}
          onToggleSnap={() => setSnapEnabled((s) => !s)}
          onSplit={() => handleSplit()}
          onSplitClip={(id) => handleSplit(id)}
          onMerge={handleMerge}
          onDuplicate={() => handleDuplicate()}
          onDuplicateClip={(id) => handleDuplicate(id)}
          onDelete={() => handleDelete()}
          onDeleteClip={(id) => handleDelete(id)}
          onRippleDeleteClip={handleRippleDelete}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onUpdateTrack={handleUpdateTrack}
          onUpdateClip={handleUpdateClip}
          onLanguageChange={(lang: LanguageCode) => {
            setProject((prev) => ({ ...prev, activeLanguage: lang }));
            showToast(`Trek audio multibahasa aktif: ${lang.toUpperCase()}`);
          }}
          onCommitHistory={commitHistory}
          onDropAsset={handleDropAsset}
          onToggleRemoveBg={handleToggleRemoveBg}
        />
      </div>

      {/* Export 4K Modal */}
      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        project={project}
        totalDuration={totalDuration}
        mediaCache={mediaCacheRef.current}
        onRenameProject={(name) => setProject((prev) => ({ ...prev, name }))}
        onToast={showToast}
      />

      {/* Subtle Action Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 px-4 py-2.5 bg-[#1B1E26] border border-[#383F50] text-xs font-medium text-white shadow-xl pointer-events-none"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
