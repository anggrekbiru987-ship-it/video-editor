import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Grid3x3,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Activity,
} from 'lucide-react';
import type { AspectRatioKey, ProjectState } from '../editor/types';
import { ASPECT_RATIOS } from '../editor/presets';
import { formatTimecode } from '../editor/utils';
import {
  computeHistogram,
  type HistogramData,
  type MediaCache,
  pauseAllCachedVideos,
  renderFrame,
} from '../editor/renderer';

interface PreviewMonitorProps {
  project: ProjectState;
  currentTime: number;
  totalDuration: number;
  isPlaying: boolean;
  isMuted: boolean;
  masterVolume: number;
  isLooping: boolean;
  mediaCache: MediaCache;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  compareMode: boolean;
  onToggleCompare: () => void;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onToggleMute: () => void;
  onMasterVolumeChange: (vol: number) => void;
  onToggleLoop: () => void;
  onAspectChange: (ratio: AspectRatioKey) => void;
}

function getPreviewDimensions(ratioKey: AspectRatioKey): { width: number; height: number } {
  const ratio = ASPECT_RATIOS[ratioKey].ratio;
  if (ratio >= 1) {
    const width = 1280;
    const height = Math.round(width / ratio);
    return { width, height: height % 2 === 0 ? height : height + 1 };
  }
  const height = 1080;
  const width = Math.round(height * ratio);
  return { width: width % 2 === 0 ? width : width + 1, height };
}

export const PreviewMonitor: React.FC<PreviewMonitorProps> = ({
  project,
  currentTime,
  totalDuration,
  isPlaying,
  isMuted,
  masterVolume,
  isLooping,
  mediaCache,
  canvasRef,
  compareMode,
  onToggleCompare,
  onTogglePlay,
  onSeek,
  onToggleMute,
  onMasterVolumeChange,
  onToggleLoop,
  onAspectChange,
}) => {
  const [showGuides, setShowGuides] = useState(false);
  const [showScope, setShowScope] = useState(false);
  const [splitPos, setSplitPos] = useState(0.5);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [histogram, setHistogram] = useState<HistogramData | null>(null);
  const [mediaTick, setMediaTick] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const lastScopeAt = useRef(0);
  const isPlayingRef = useRef(isPlaying);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
    if (!isPlaying) {
      pauseAllCachedVideos(mediaCache);
    }
  }, [isPlaying, mediaCache]);

  const handleMediaReady = useCallback(() => {
    if (!isPlayingRef.current) {
      setMediaTick((t) => (t + 1) % 10000);
    }
  }, []);

  const dims = getPreviewDimensions(project.aspectRatio);

  // Render active frame whenever state/time changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== dims.width || canvas.height !== dims.height) {
      canvas.width = dims.width;
      canvas.height = dims.height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    renderFrame(ctx, project, currentTime, mediaCache, {
      compareSplit: compareMode ? splitPos : null,
      showGuides,
      isExport: false,
      isPlaying,
      onMediaReady: handleMediaReady,
    });

    if (showScope) {
      const now = performance.now();
      if (!isPlaying || now - lastScopeAt.current > 120) {
        lastScopeAt.current = now;
        setHistogram(computeHistogram(canvas));
      }
    }
  }, [project, currentTime, dims.width, dims.height, mediaCache, compareMode, splitPos, showGuides, showScope, isPlaying, canvasRef, mediaTick, handleMediaReady]);

  // Handle dragging the before/after split line
  useEffect(() => {
    if (!isDraggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const pct = (e.clientX - rect.left) / Math.max(1, rect.width);
      setSplitPos(Math.max(0.05, Math.min(0.95, pct)));
    };
    const onUp = () => setIsDraggingSplit(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [isDraggingSplit, canvasRef]);

  const stepFrame = (dir: number) => {
    const step = 1 / project.fps;
    onSeek(Math.max(0, Math.min(totalDuration, currentTime + dir * step)));
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0A0B0E]">
      {/* Canvas Stage */}
      <div
        ref={containerRef}
        className="relative flex-1 min-h-0 flex items-center justify-center p-4 overflow-hidden select-none"
      >
        <div
          className="relative max-w-full max-h-full flex items-center justify-center bg-[#050608] border border-[#222630] shadow-2xl"
          style={{ aspectRatio: `${dims.width} / ${dims.height}` }}
        >
          <canvas
            ref={canvasRef}
            width={dims.width}
            height={dims.height}
            onClick={compareMode ? undefined : onTogglePlay}
            className="block max-w-full max-h-full w-auto h-auto cursor-pointer"
          />

          {/* Interactive Before/After Handle */}
          {compareMode && (
            <div
              onPointerDown={() => setIsDraggingSplit(true)}
              style={{ left: `${splitPos * 100}%` }}
              className="absolute inset-y-0 -translate-x-1/2 w-6 cursor-ew-resize flex items-center justify-center z-10"
              title="Geser untuk membandingkan Sebelum & Sesudah Color Grading"
            >
              <div className="w-6 h-6 rounded-full bg-[#E59F24] text-[#0C0D10] flex items-center justify-center shadow-lg border border-black/40">
                <Columns2 className="w-3.5 h-3.5" />
              </div>
            </div>
          )}

          {/* Optional Live RGB Histogram Scope */}
          {showScope && histogram && (
            <div className="absolute top-3 right-3 w-48 bg-[#0C0D10]/88 border border-[#2A2F3C] p-2.5 backdrop-blur-sm z-10 pointer-events-none">
              <div className="flex items-center justify-between mb-1.5 text-[11px] text-[#A2AAB8]">
                <span className="font-medium">RGB Scope</span>
                <span className="font-mono tabular-nums text-[10px]">0–255</span>
              </div>
              <svg viewBox="0 0 128 48" className="w-full h-12 overflow-visible">
                {(['r', 'g', 'b'] as const).map((ch) => {
                  const vals = histogram[ch];
                  const color =
                    ch === 'r' ? 'rgba(239,68,68,0.68)' : ch === 'g' ? 'rgba(34,197,94,0.62)' : 'rgba(59,130,246,0.7)';
                  const pts = vals
                    .map((v, i) => `${(i / (vals.length - 1)) * 128},${48 - v * 44}`)
                    .join(' ');
                  return (
                    <polyline
                      key={ch}
                      fill="none"
                      stroke={color}
                      strokeWidth="1.5"
                      points={pts}
                    />
                  );
                })}
                <polyline
                  fill="none"
                  stroke="rgba(230,232,238,0.45)"
                  strokeWidth="1"
                  points={histogram.luma
                    .map((v, i) => `${(i / (histogram.luma.length - 1)) * 128},${48 - v * 44}`)
                    .join(' ')}
                />
              </svg>
            </div>
          )}
        </div>
      </div>

      {/* Transport & Scope Control Bar */}
      <div className="shrink-0 h-12 px-4 bg-[#121419] border-t border-[#232732] flex items-center justify-between gap-4">
        {/* Timecode */}
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="font-mono tabular-nums text-[13px] font-medium text-[#E59F24] tracking-tight whitespace-nowrap">
            {formatTimecode(currentTime, project.fps)}
          </span>
          <span className="text-[#4B5262] text-xs" aria-hidden="true">/</span>
          <span className="font-mono tabular-nums text-[12px] text-[#8A92A3] whitespace-nowrap">
            {formatTimecode(totalDuration, project.fps)}
          </span>
          <span className="hidden xl:inline text-[11px] text-[#687082] whitespace-nowrap">
            · {project.fps} fps
          </span>
        </div>

        {/* Center Playback Controls */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onSeek(0)}
            className="p-2 text-[#A2AAB8] hover:text-white hover:bg-[#1E222B] rounded-md transition-colors"
            title="Ke Awal (Home)"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => stepFrame(-1)}
            className="p-2 text-[#A2AAB8] hover:text-white hover:bg-[#1E222B] rounded-md transition-colors"
            title="Frame Sebelumnya"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            className="mx-1 w-9 h-9 rounded-full bg-[#E59F24] hover:bg-[#F0B03C] text-[#0C0D10] flex items-center justify-center transition-colors shadow-sm"
            title="Putar / Jeda (Spasi)"
          >
            {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={() => stepFrame(1)}
            className="p-2 text-[#A2AAB8] hover:text-white hover:bg-[#1E222B] rounded-md transition-colors"
            title="Frame Berikutnya"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSeek(totalDuration)}
            className="p-2 text-[#A2AAB8] hover:text-white hover:bg-[#1E222B] rounded-md transition-colors"
            title="Ke Akhir"
          >
            <SkipForward className="w-4 h-4" />
          </button>
        </div>

        {/* Right Monitor Utilities */}
        <div className="flex items-center gap-1.5">
          <select
            value={project.aspectRatio}
            onChange={(e) => onAspectChange(e.target.value as AspectRatioKey)}
            aria-label="Rasio aspek kanvas"
            className="bg-[#1B1E26] border border-[#2B303D] text-[#D8DCE6] text-xs font-mono px-2 py-1 rounded-md outline-none focus:border-[#E59F24] cursor-pointer"
          >
            {(Object.keys(ASPECT_RATIOS) as AspectRatioKey[]).map((key) => (
              <option key={key} value={key}>
                {ASPECT_RATIOS[key].label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onToggleCompare}
            className={`p-1.5 rounded-md transition-colors ${
              compareMode ? 'bg-[#E59F24]/20 text-[#E59F24]' : 'text-[#9BA3B4] hover:text-white hover:bg-[#1E222B]'
            }`}
            title="Bandingkan Sebelum / Sesudah Color Grade"
          >
            <Columns2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setShowScope((s) => !s)}
            className={`p-1.5 rounded-md transition-colors ${
              showScope ? 'bg-[#E59F24]/20 text-[#E59F24]' : 'text-[#9BA3B4] hover:text-white hover:bg-[#1E222B]'
            }`}
            title="Tampilkan RGB Histogram Scope"
          >
            <Activity className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setShowGuides((g) => !g)}
            className={`p-1.5 rounded-md transition-colors ${
              showGuides ? 'bg-[#E59F24]/20 text-[#E59F24]' : 'text-[#9BA3B4] hover:text-white hover:bg-[#1E222B]'
            }`}
            title="Garis Bantu Rule of Thirds (tidak ikut di-export)"
          >
            <Grid3x3 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onToggleLoop}
            className={`p-1.5 rounded-md transition-colors ${
              isLooping ? 'bg-[#E59F24]/20 text-[#E59F24]' : 'text-[#9BA3B4] hover:text-white hover:bg-[#1E222B]'
            }`}
            title="Ulang Otomatis"
          >
            <Repeat className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-1.5 pl-1.5 border-l border-[#272B36]">
            <button
              type="button"
              onClick={onToggleMute}
              className={`p-1.5 rounded-md transition-colors ${
                isMuted || masterVolume <= 0.001
                  ? 'text-red-400 bg-red-500/10'
                  : 'text-[#9BA3B4] hover:text-white hover:bg-[#1E222B]'
              }`}
              title={isMuted ? 'Aktifkan Suara' : 'Bisukan Preview'}
              aria-label={isMuted ? 'Aktifkan Suara' : 'Bisukan Preview'}
            >
              {isMuted || masterVolume <= 0.001 ? (
                <VolumeX className="w-4 h-4" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={150}
              step={1}
              value={isMuted ? 0 : Math.round(masterVolume * 100)}
              onChange={(e) => onMasterVolumeChange(Number(e.target.value) / 100)}
              className="studio-slider w-16 hidden sm:block"
              aria-label="Volume utama preview"
              title={`Volume Utama: ${isMuted ? 0 : Math.round(masterVolume * 100)}%`}
            />
            <span className="hidden lg:inline w-8 text-right font-mono tabular-nums text-[10px] text-[#9BA3B4]">
              {isMuted ? 0 : Math.round(masterVolume * 100)}%
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
