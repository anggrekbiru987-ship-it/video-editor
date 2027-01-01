import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftToLine,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  Lock,
  Magnet,
  Maximize2,
  Merge,
  Minus,
  Plus,
  Redo2,
  Scissors,
  Trash2,
  Undo2,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { LanguageCode, ProjectState, TimelineClip, Track } from '../editor/types';
import { LANGUAGES, TRANSITION_OPTIONS } from '../editor/presets';
import { formatShortTime } from '../editor/utils';

interface TimelineProps {
  project: ProjectState;
  currentTime: number;
  totalDuration: number;
  selectedClipId: string | null;
  zoom: number; // pixels per second
  snapEnabled: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onSelectClip: (clipId: string | null) => void;
  onSeek: (time: number) => void;
  onZoomChange: (zoom: number) => void;
  onToggleSnap: () => void;
  onSplit: () => void;
  onSplitClip: (clipId: string) => void;
  onMerge: () => void;
  onDuplicate: () => void;
  onDuplicateClip: (clipId: string) => void;
  onDelete: () => void;
  onDeleteClip: (clipId: string) => void;
  onRippleDeleteClip: (clipId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onUpdateTrack: (trackId: string, patch: Partial<Track>) => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, recordHistory?: boolean) => void;
  onLanguageChange: (lang: LanguageCode) => void;
  onCommitHistory: () => void;
  onDropAsset: (assetId: string, trackId: string, startTime: number) => void;
  onToggleRemoveBg: (clipId: string) => void;
}

const HEADER_W = 208;

export const Timeline: React.FC<TimelineProps> = ({
  project,
  currentTime,
  totalDuration,
  selectedClipId,
  zoom,
  snapEnabled,
  canUndo,
  canRedo,
  onSelectClip,
  onSeek,
  onZoomChange,
  onToggleSnap,
  onSplit,
  onSplitClip,
  onMerge,
  onDuplicate,
  onDuplicateClip,
  onDelete,
  onDeleteClip,
  onRippleDeleteClip,
  onUndo,
  onRedo,
  onUpdateTrack,
  onUpdateClip,
  onLanguageChange,
  onCommitHistory,
  onDropAsset,
  onToggleRemoveBg,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const timelineInnerRef = useRef<HTMLDivElement>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [dropTarget, setDropTarget] = useState<{
    trackId: string;
    time: number;
    compatible: boolean;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    clipId: string;
    x: number;
    y: number;
  } | null>(null);
  const [dragState, setDragState] = useState<{
    clipId: string;
    mode: 'move' | 'trim-left' | 'trim-right';
    startX: number;
    origStart: number;
    origDuration: number;
    origOffset: number;
  } | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [contextMenu]);

  const assetMap = useMemo(
    () => new Map(project.assets.map((a) => [a.id, a])),
    [project.assets]
  );

  const timelineWidth = Math.max(960, Math.ceil((totalDuration + 6) * zoom));

  const rulerStep = zoom >= 90 ? 1 : zoom >= 45 ? 2 : 5;
  const ticks = useMemo(() => {
    const arr: number[] = [];
    const maxSec = Math.ceil(totalDuration + 6);
    for (let s = 0; s <= maxSec; s += rulerStep) arr.push(s);
    return arr;
  }, [totalDuration, rulerStep]);

  const clientXToTime = (clientX: number, allowPastEnd = false): number => {
    const el = timelineInnerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left;
    const raw = Math.max(0, x / zoom);
    return allowPastEnd ? raw : Math.min(totalDuration, raw);
  };

  const isTrackCompatibleWithDrag = (track: Track, types: readonly string[]): boolean => {
    const isAudioDrag = types.includes('application/x-kinemara-kind-audio');
    const isVisualDrag =
      types.includes('application/x-kinemara-kind-image') ||
      types.includes('application/x-kinemara-kind-video');
    const isAudioTrack =
      track.type === 'audio' || track.type === 'multilingual' || track.type === 'voiceover';
    const isVisualTrack = track.type === 'video' || track.type === 'overlay';
    if (isAudioDrag) return isAudioTrack;
    if (isVisualDrag) return isVisualTrack;
    return isAudioTrack || isVisualTrack;
  };

  const startPlayheadScrub = (e: React.PointerEvent, clearSelection = false) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setContextMenu(null);
    if (clearSelection) {
      onSelectClip(null);
    }
    setIsScrubbing(true);
    onSeek(clientXToTime(e.clientX));

    const onMove = (ev: PointerEvent) => {
      onSeek(clientXToTime(ev.clientX));
    };
    const onUp = () => {
      setIsScrubbing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleTimelineHover = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = timelineInnerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const maxX = Math.max(0, totalDuration * zoom);
    setHoverX(Math.max(0, Math.min(maxX, x)));
  };

  const snapTime = (candidate: number, excludeId: string): number => {
    if (!snapEnabled) return candidate;
    const threshold = 8 / zoom;
    const targets = [0, currentTime];
    for (const c of project.clips) {
      if (c.id === excludeId) continue;
      targets.push(c.startTime, c.startTime + c.duration);
    }
    for (const t of targets) {
      if (Math.abs(candidate - t) <= threshold) return t;
    }
    return candidate;
  };

  const startClipDrag = (
    e: React.PointerEvent,
    clip: TimelineClip,
    mode: 'move' | 'trim-left' | 'trim-right'
  ) => {
    if (e.button !== 0) return;
    const track = project.tracks.find((t) => t.id === clip.trackId);
    if (track?.locked) return;
    e.stopPropagation();
    setContextMenu(null);
    onSelectClip(clip.id);
    onCommitHistory();

    const asset = clip.assetId ? assetMap.get(clip.assetId) : undefined;
    const safeSpeed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
    const safeOrigOffset = Number.isFinite(clip.sourceOffset) && clip.sourceOffset >= 0 ? clip.sourceOffset : 0;
    const hasMediaDuration =
      Boolean(asset && (asset.kind === 'audio' || asset.kind === 'video') && Number.isFinite(asset.duration) && asset.duration > 0);
    const maxSourceDuration = hasMediaDuration ? asset!.duration : Infinity;

    const state = {
      clipId: clip.id,
      mode,
      startX: e.clientX,
      origStart: clip.startTime,
      origDuration: clip.duration,
      origOffset: safeOrigOffset,
    };
    setDragState(state);

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - state.startX) / zoom;
      if (state.mode === 'move') {
        const nextStart = Math.max(0, snapTime(state.origStart + deltaSec, state.clipId));
        onUpdateClip(state.clipId, { startTime: Number(nextStart.toFixed(2)) }, false);
      } else if (state.mode === 'trim-left') {
        // Never allow trimming earlier than timeline 0 or earlier than sourceOffset 0 (keeps audio in exact sync!)
        const minDeltaByStart = -state.origStart;
        const minDeltaBySource = hasMediaDuration ? -state.origOffset / safeSpeed : -Infinity;
        const minDelta = Math.max(minDeltaByStart, minDeltaBySource);
        const maxDelta = state.origDuration - 0.25;
        const clampedDelta = Math.max(minDelta, Math.min(maxDelta, deltaSec));

        const snappedStart = Math.max(
          state.origStart + minDelta,
          Math.min(state.origStart + maxDelta, snapTime(state.origStart + clampedDelta, state.clipId))
        );
        const appliedDelta = snappedStart - state.origStart;
        const nextDur = Math.max(0.25, state.origDuration - appliedDelta);
        const nextOffset = Math.max(0, state.origOffset + appliedDelta * safeSpeed);
        onUpdateClip(
          state.clipId,
          {
            startTime: Number(snappedStart.toFixed(2)),
            duration: Number(nextDur.toFixed(2)),
            sourceOffset: Number(nextOffset.toFixed(2)),
          },
          false
        );
      } else if (state.mode === 'trim-right') {
        const maxDurBySource = hasMediaDuration
          ? Math.max(0.25, (maxSourceDuration - state.origOffset) / safeSpeed)
          : Infinity;
        const rawEnd = state.origStart + Math.max(0.25, Math.min(maxDurBySource, state.origDuration + deltaSec));
        const snappedEnd = Math.min(
          state.origStart + maxDurBySource,
          Math.max(state.origStart + 0.25, snapTime(rawEnd, state.clipId))
        );
        const nextDur = Math.max(0.25, snappedEnd - state.origStart);
        onUpdateClip(state.clipId, { duration: Number(nextDur.toFixed(2)) }, false);
      }
    };

    const onUp = () => {
      setDragState(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const selectedClipObj = useMemo(
    () => (selectedClipId ? project.clips.find((c) => c.id === selectedClipId) ?? null : null),
    [project.clips, selectedClipId]
  );

  const canRemoveBgSelected = Boolean(
    selectedClipObj && (selectedClipObj.kind === 'image' || selectedClipObj.kind === 'video')
  );
  const canAdjustVolumeSelected = Boolean(
    selectedClipObj && (selectedClipObj.kind === 'audio' || selectedClipObj.kind === 'video')
  );

  const canMerge = useMemo(() => {
    if (!selectedClipObj) return false;
    const sameTrack = project.clips
      .filter((c) => c.trackId === selectedClipObj.trackId)
      .sort((a, b) => a.startTime - b.startTime);
    const idx = sameTrack.findIndex((c) => c.id === selectedClipObj.id);
    return idx >= 0 && idx < sameTrack.length - 1;
  }, [project.clips, selectedClipObj]);

  const handleFitZoom = () => {
    const viewW = scrollRef.current?.clientWidth ?? 900;
    const target = Math.max(24, Math.min(140, (viewW - 40) / Math.max(6, totalDuration + 1)));
    onZoomChange(Math.round(target));
  };

  const transitionLabelMap = useMemo(
    () => new Map(TRANSITION_OPTIONS.map((t) => [t.id, t.label])),
    []
  );

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#101217] border-t border-[#232732] select-none">
      {/* Timeline Action Toolbar */}
      <div className="shrink-0 h-10 px-3 bg-[#14161B] border-b border-[#232732] flex items-center justify-between gap-3">
        <div className="flex items-center gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={onSplit}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#D8DCE6] hover:text-white hover:bg-[#222632] rounded transition-colors whitespace-nowrap shrink-0"
            title="Potong klip di posisi playhead (S)"
          >
            <Scissors className="w-3.5 h-3.5 text-[#E59F24]" />
            <span>Potong</span>
          </button>

          <button
            type="button"
            onClick={onMerge}
            disabled={!canMerge}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#D8DCE6] hover:text-white hover:bg-[#222632] rounded transition-colors disabled:opacity-35 disabled:pointer-events-none whitespace-nowrap shrink-0"
            title="Gabung klip terpilih dengan klip berikutnya"
          >
            <Merge className="w-3.5 h-3.5" />
            <span>Gabung</span>
          </button>

          <button
            type="button"
            onClick={onDuplicate}
            disabled={!selectedClipId}
            className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-[#B8C0D0] hover:text-white hover:bg-[#222632] rounded transition-colors disabled:opacity-35 disabled:pointer-events-none whitespace-nowrap shrink-0"
            title="Duplikat klip terpilih"
          >
            <Copy className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Duplikat</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (selectedClipObj) onToggleRemoveBg(selectedClipObj.id);
            }}
            disabled={!canRemoveBgSelected}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors disabled:opacity-35 disabled:pointer-events-none whitespace-nowrap shrink-0 ${
              selectedClipObj?.chromaKey.enabled
                ? 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                : 'text-[#D8DCE6] hover:text-white hover:bg-[#222632]'
            }`}
            title={
              selectedClipObj?.chromaKey.enabled
                ? 'Kembalikan background klip terpilih'
                : 'Hapus background klip video/gambar terpilih'
            }
          >
            <Eraser className="w-3.5 h-3.5 text-emerald-400" />
            <span>{selectedClipObj?.chromaKey.enabled ? 'Kembalikan BG' : 'Hapus BG'}</span>
          </button>

          <button
            type="button"
            onClick={onDelete}
            disabled={!selectedClipId}
            className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-[#B8C0D0] hover:text-red-400 hover:bg-red-500/10 rounded transition-colors disabled:opacity-35 disabled:pointer-events-none whitespace-nowrap shrink-0"
            title="Hapus klip terpilih (Delete)"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Hapus</span>
          </button>

          {canAdjustVolumeSelected && selectedClipObj && (
            <div className="flex items-center gap-1.5 ml-1 pl-2 border-l border-[#272B36] shrink-0">
              <button
                type="button"
                onClick={() => onUpdateClip(selectedClipObj.id, { muted: !selectedClipObj.muted }, true)}
                className={`p-1 rounded transition-colors ${
                  selectedClipObj.muted || selectedClipObj.volume <= 0.001
                    ? 'text-red-400 hover:bg-red-500/15'
                    : 'text-[#9BA3B4] hover:text-white hover:bg-[#222632]'
                }`}
                title={selectedClipObj.muted ? 'Nyalakan audio klip' : 'Bisukan audio klip'}
                aria-label={selectedClipObj.muted ? 'Nyalakan audio klip' : 'Bisukan audio klip'}
              >
                {selectedClipObj.muted || selectedClipObj.volume <= 0.001 ? (
                  <VolumeX className="w-3.5 h-3.5" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={200}
                step={1}
                value={selectedClipObj.muted ? 0 : Math.round(selectedClipObj.volume * 100)}
                onPointerDown={onCommitHistory}
                onChange={(e) => {
                  const pct = Number(e.target.value);
                  onUpdateClip(
                    selectedClipObj.id,
                    { volume: pct / 100, muted: pct <= 0 },
                    false
                  );
                }}
                className="studio-slider w-16"
                aria-label="Volume klip terpilih"
                title={`Volume Klip: ${selectedClipObj.muted ? 0 : Math.round(selectedClipObj.volume * 100)}%`}
              />
              <span className="w-8 font-mono tabular-nums text-[10px] text-[#B8C0D0]">
                {selectedClipObj.muted ? 0 : Math.round(selectedClipObj.volume * 100)}%
              </span>
            </div>
          )}

          <span className="w-px h-4 bg-[#272B36] mx-1.5 shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            className="p-1.5 text-[#9BA3B4] hover:text-white hover:bg-[#222632] rounded transition-colors disabled:opacity-30 disabled:pointer-events-none shrink-0"
            title="Urungkan (Ctrl+Z)"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            className="p-1.5 text-[#9BA3B4] hover:text-white hover:bg-[#222632] rounded transition-colors disabled:opacity-30 disabled:pointer-events-none shrink-0"
            title="Ulangi (Ctrl+Y)"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleSnap}
            className={`inline-flex items-center gap-1 px-2 py-1 text-xs rounded transition-colors whitespace-nowrap ${
              snapEnabled ? 'bg-[#E59F24]/18 text-[#E59F24]' : 'text-[#8A92A3] hover:text-white hover:bg-[#222632]'
            }`}
            title="Snap otomatis ke tepi klip dan playhead"
          >
            <Magnet className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Snap</span>
          </button>

          <div className="flex items-center gap-1 border-l border-[#272B36] pl-2">
            <button
              type="button"
              onClick={() => onZoomChange(Math.max(20, zoom - 15))}
              className="p-1 text-[#9BA3B4] hover:text-white rounded hover:bg-[#222632]"
              title="Perkecil timeline"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <input
              type="range"
              min={20}
              max={150}
              value={zoom}
              onChange={(e) => onZoomChange(Number(e.target.value))}
              className="studio-slider w-20 hidden sm:block"
              aria-label="Zoom timeline"
            />
            <button
              type="button"
              onClick={() => onZoomChange(Math.min(150, zoom + 15))}
              className="p-1 text-[#9BA3B4] hover:text-white rounded hover:bg-[#222632]"
              title="Perbesar timeline"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleFitZoom}
              className="p-1 text-[#9BA3B4] hover:text-white rounded hover:bg-[#222632]"
              title="Pas dengan layar"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Tracks Grid */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Sticky Left Track Headers */}
        <div
          className="shrink-0 bg-[#13151A] border-r border-[#232732] overflow-hidden flex flex-col"
          style={{ width: HEADER_W }}
        >
          {/* Ruler corner */}
          <div className="h-7 shrink-0 border-b border-[#232732] px-3 flex items-center text-[11px] font-mono tabular-nums text-[#7C8496]">
            {formatShortTime(currentTime)}
          </div>

          <div className="flex-1 overflow-y-auto overflow-x-hidden">
            {project.tracks.map((track) => {
              const isAudio = track.type === 'audio' || track.type === 'multilingual' || track.type === 'voiceover';
              const hasTrackAudio = isAudio || track.type === 'video' || track.type === 'overlay';
              return (
                <div
                  key={track.id}
                  style={{ height: track.height }}
                  className="px-2.5 border-b border-[#1E222B] flex items-center justify-between gap-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="text-[10px] font-mono font-semibold tracking-tight shrink-0"
                        style={{ color: track.color }}
                      >
                        {track.shortLabel}
                      </span>
                      <span className="text-[11px] text-[#C8CFDE] truncate">
                        {track.label}
                      </span>
                    </div>
                    {hasTrackAudio && track.type !== 'multilingual' && (
                      <div className="mt-1 flex items-center gap-1.5">
                        <input
                          type="range"
                          min={0}
                          max={200}
                          step={5}
                          value={track.muted ? 0 : Math.round(track.volume * 100)}
                          onChange={(e) => {
                            const pct = Number(e.target.value);
                            onUpdateTrack(track.id, { volume: pct / 100, muted: pct <= 0 });
                          }}
                          aria-label={`Volume trek ${track.label}`}
                          title={`Volume ${track.label}: ${track.muted ? 0 : Math.round(track.volume * 100)}%`}
                          className="studio-slider flex-1 min-w-0 h-1"
                        />
                        <span className="font-mono tabular-nums text-[9px] text-[#8A92A3] w-7 text-right shrink-0">
                          {track.muted ? 0 : Math.round(track.volume * 100)}%
                        </span>
                      </div>
                    )}
                    {track.type === 'multilingual' && (
                      <select
                        value={project.activeLanguage}
                        onChange={(e) => onLanguageChange(e.target.value as LanguageCode)}
                        aria-label="Bahasa aktif trek multibahasa"
                        className="mt-0.5 bg-[#1B1E26] border border-[#2C3140] text-[10px] text-[#D8DCE6] px-1 py-0.5 rounded outline-none w-full"
                      >
                        {LANGUAGES.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.code.toUpperCase()} · {l.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {hasTrackAudio && (
                      <button
                        type="button"
                        onClick={() => onUpdateTrack(track.id, { muted: !track.muted })}
                        className={`p-1 rounded hover:bg-[#222632] ${
                          track.muted ? 'text-red-400' : 'text-[#7C8496] hover:text-white'
                        }`}
                        title={track.muted ? `Nyalakan suara ${track.label}` : `Bisukan suara ${track.label}`}
                        aria-label={track.muted ? `Nyalakan suara ${track.label}` : `Bisukan suara ${track.label}`}
                      >
                        {track.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                      </button>
                    )}
                    {!isAudio && (
                      <button
                        type="button"
                        onClick={() => onUpdateTrack(track.id, { visible: !track.visible })}
                        className={`p-1 rounded hover:bg-[#222632] ${
                          !track.visible ? 'text-amber-400' : 'text-[#7C8496] hover:text-white'
                        }`}
                        title={track.visible ? 'Sembunyikan layer' : 'Tampilkan layer'}
                      >
                        {track.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onUpdateTrack(track.id, { locked: !track.locked })}
                      className={`p-1 rounded hover:bg-[#222632] ${
                        track.locked ? 'text-[#E59F24]' : 'text-[#687082] hover:text-white'
                      }`}
                      title={track.locked ? 'Buka kunci trek' : 'Kunci trek'}
                    >
                      {track.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Scrollable Lanes & Ruler */}
        <div
          ref={scrollRef}
          onScroll={() => {
            if (contextMenu) setContextMenu(null);
          }}
          className="flex-1 min-w-0 overflow-auto relative bg-[#0D0F13]"
        >
          <div
            ref={timelineInnerRef}
            style={{ width: timelineWidth }}
            onPointerMove={handleTimelineHover}
            onPointerLeave={() => setHoverX(null)}
            className="relative min-h-full flex flex-col"
          >
            {/* Time Ruler */}
            <div
              onPointerDown={(e) => startPlayheadScrub(e, false)}
              className="sticky top-0 z-20 h-7 bg-[#121419] border-b border-[#232732] cursor-ew-resize"
              title="Klik atau seret di mana saja untuk memindahkan playhead"
            >
              {ticks.map((sec) => (
                <div
                  key={sec}
                  style={{ left: sec * zoom }}
                  className="absolute top-0 bottom-0 flex flex-col justify-between pointer-events-none"
                >
                  <span className="pl-1 text-[10px] font-mono tabular-nums text-[#7C8496] leading-tight mt-0.5">
                    {formatShortTime(sec).replace('.0', '')}
                  </span>
                  <div className="w-px h-2 bg-[#343A4A]" />
                </div>
              ))}
            </div>

            {/* Track Lanes — clicking/dragging anywhere outside a clip moves the yellow playhead without deselecting the clip you plan to cut */}
            <div
              className={`relative flex-1 ${isScrubbing ? 'cursor-ew-resize' : 'cursor-pointer'}`}
              onPointerDown={(e) => startPlayheadScrub(e, false)}
            >
              {project.tracks.map((track) => {
                const trackClips = project.clips.filter((c) => c.trackId === track.id);
                const isDropHere = dropTarget?.trackId === track.id;
                return (
                  <div
                    key={track.id}
                    style={{ height: track.height }}
                    onDragOver={(e) => {
                      const types = e.dataTransfer.types;
                      if (
                        !types.includes('application/x-kinemara-asset') &&
                        !types.includes('text/plain')
                      ) {
                        return;
                      }
                      e.preventDefault();
                      const compatible = !track.locked && isTrackCompatibleWithDrag(track, types);
                      e.dataTransfer.dropEffect = compatible ? 'copy' : 'none';
                      const rawTime = clientXToTime(e.clientX, true);
                      const snapped = snapTime(rawTime, '');
                      setDropTarget({
                        trackId: track.id,
                        time: Number(Math.max(0, snapped).toFixed(2)),
                        compatible,
                      });
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setDropTarget((prev) => (prev?.trackId === track.id ? null : prev));
                      }
                    }}
                    onDrop={(e) => {
                      const assetId =
                        e.dataTransfer.getData('application/x-kinemara-asset') ||
                        e.dataTransfer.getData('text/plain');
                      setDropTarget(null);
                      if (!assetId) return;
                      e.preventDefault();
                      const rawTime = clientXToTime(e.clientX, true);
                      const snapped = snapTime(rawTime, '');
                      onDropAsset(assetId, track.id, Number(Math.max(0, snapped).toFixed(2)));
                    }}
                    className={`relative border-b transition-colors ${
                      isDropHere
                        ? dropTarget.compatible
                          ? 'border-[#E59F24] bg-[#E59F24]/12 ring-1 ring-inset ring-[#E59F24]/60'
                          : 'border-red-500/60 bg-red-500/10'
                        : 'border-[#191C24]'
                    } ${track.locked ? 'opacity-70' : ''}`}
                  >
                    {isDropHere && dropTarget.compatible && (
                      <div
                        style={{ left: dropTarget.time * zoom }}
                        className="absolute top-0 bottom-0 w-0.5 bg-[#E59F24] z-20 pointer-events-none"
                      >
                        <div className="absolute -top-0.5 left-1 px-1 py-0.5 bg-[#E59F24] text-[#0C0D10] text-[9px] font-mono font-semibold whitespace-nowrap">
                          {dropTarget.time.toFixed(1)}s
                        </div>
                      </div>
                    )}
                    {trackClips.map((clip) => {
                      const isSelected = clip.id === selectedClipId;
                      const asset = clip.assetId ? assetMap.get(clip.assetId) : undefined;
                      const left = clip.startTime * zoom;
                      const width = Math.max(24, clip.duration * zoom);
                      const isInactiveLang =
                        track.type === 'multilingual' &&
                        clip.language &&
                        clip.language !== project.activeLanguage;

                      const transLabel =
                        clip.transitionIn !== 'none'
                          ? transitionLabelMap.get(clip.transitionIn) ?? clip.transitionIn
                          : null;

                      return (
                        <div
                          key={clip.id}
                          style={{
                            left,
                            width,
                            top: 4,
                            bottom: 4,
                            borderColor: isSelected ? '#E59F24' : `${track.color}88`,
                            backgroundColor: isSelected
                              ? `${track.color}38`
                              : `${track.color}22`,
                          }}
                          onPointerDown={(e) => startClipDrag(e, clip, 'move')}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onSelectClip(clip.id);
                            const menuW = 224;
                            const menuH = 220;
                            const x = Math.min(window.innerWidth - menuW - 8, e.clientX);
                            const y = Math.min(window.innerHeight - menuH - 8, e.clientY);
                            setContextMenu({ clipId: clip.id, x: Math.max(8, x), y: Math.max(8, y) });
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setContextMenu(null);
                            onSelectClip(clip.id);
                          }}
                          className={`group absolute border rounded-[4px] overflow-hidden cursor-grab active:cursor-grabbing transition-shadow ${
                            isSelected ? 'ring-1 ring-[#E59F24] z-10 shadow-md' : 'hover:brightness-110'
                          } ${isInactiveLang ? 'opacity-40' : ''} ${
                            dragState?.clipId === clip.id ? 'z-20' : ''
                          }`}
                        >
                          {/* Subtle background thumbnail strip for image clips */}
                          {asset?.thumbnail && (clip.kind === 'image' || clip.kind === 'video') && (
                            <div
                              className="absolute inset-0 bg-repeat-x bg-cover opacity-35 pointer-events-none"
                              style={{
                                backgroundImage: `url(${asset.thumbnail})`,
                                backgroundSize: 'auto 100%',
                              }}
                            />
                          )}

                          {/* Waveform bars computed accurately from sourceOffset & duration */}
                          {(clip.kind === 'audio' || (clip.waveform && clip.waveform.length > 0)) && (() => {
                            const fullWave = asset?.waveform && asset.waveform.length >= 2 ? asset.waveform : null;
                            let displayWave: number[];
                            if (fullWave && asset && asset.duration > 0.05) {
                              const safeSpeed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
                              const safeOffset = Number.isFinite(clip.sourceOffset) && clip.sourceOffset >= 0 ? clip.sourceOffset : 0;
                              const startRatio = Math.max(0, Math.min(0.98, safeOffset / asset.duration));
                              const endRatio = Math.max(startRatio + 0.02, Math.min(1, (safeOffset + clip.duration * safeSpeed) / asset.duration));
                              const sIdx = Math.floor(startRatio * fullWave.length);
                              const eIdx = Math.max(sIdx + 1, Math.ceil(endRatio * fullWave.length));
                              displayWave = fullWave.slice(sIdx, eIdx);
                            } else if (clip.waveform && clip.waveform.length > 0) {
                              displayWave = clip.waveform;
                            } else {
                              displayWave = Array.from({ length: 40 }, (_, i) => 0.3 + 0.4 * Math.abs(Math.sin(i * 0.7)));
                            }
                            return (
                              <div className="absolute inset-x-1 inset-y-1 flex items-end gap-[2px] opacity-55 pointer-events-none overflow-hidden">
                                {displayWave.map((amp, i) => (
                                  <div
                                    key={i}
                                    className="flex-1 rounded-t-xs"
                                    style={{
                                      height: `${Math.max(4, Math.round(amp * 100))}%`,
                                      backgroundColor: track.color,
                                      minWidth: 2,
                                    }}
                                  />
                                ))}
                              </div>
                            );
                          })()}

                          {/* Clip label & quiet metadata */}
                          <div className="relative z-10 h-full px-2 flex flex-col justify-between py-0.5 pointer-events-none">
                            <div className="flex items-center justify-between gap-2 min-w-0">
                              <span className="flex items-center gap-1 text-[11px] font-medium text-white truncate drop-shadow min-w-0">
                                {(clip.kind === 'video' || clip.kind === 'audio') && (clip.muted || track.muted) && (
                                  <VolumeX className="w-3 h-3 text-red-400 shrink-0" />
                                )}
                                <span className="truncate">
                                  {clip.language ? `${clip.language.toUpperCase()} · ` : ''}
                                  {clip.name}
                                </span>
                              </span>
                              <span className="text-[10px] font-mono tabular-nums text-white/75 shrink-0">
                                {clip.duration.toFixed(1)}s
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 text-[10px] text-white/75 truncate">
                              {transLabel && (clip.kind === 'image' || clip.kind === 'video') && (
                                <span className="truncate">{transLabel}</span>
                              )}
                              {clip.chromaKey.enabled && (
                                <span className="text-emerald-300 shrink-0">· Tanpa BG</span>
                              )}
                              {clip.stabilization.enabled && (
                                <span className="text-sky-300 shrink-0">· Stabil</span>
                              )}
                            </div>
                          </div>

                          {/* Left Trim Handle */}
                          <div
                            onPointerDown={(e) => startClipDrag(e, clip, 'trim-left')}
                            className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-white/0 group-hover:bg-white/25 transition-colors z-20"
                            title="Seret untuk memangkas awal klip"
                          />

                          {/* Right Trim Handle */}
                          <div
                            onPointerDown={(e) => startClipDrag(e, clip, 'trim-right')}
                            className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-white/0 group-hover:bg-white/25 transition-colors z-20"
                            title="Seret untuk memangkas akhir klip"
                          />
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              {project.clips.length === 0 && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-6">
                  <p className="text-xs text-[#6B7385] text-center">
                    Timeline kosong — seret gambar/video/audio dari Media atau klik tombol + untuk menambahkan klip.
                  </p>
                </div>
              )}

              {/* Subtle hover cursor guide showing where playhead will jump */}
              {hoverX !== null && !dragState && !isScrubbing && totalDuration > 0 && (
                <div
                  style={{ left: hoverX }}
                  className="absolute -top-7 bottom-0 w-px bg-[#E59F24]/30 z-10 pointer-events-none"
                />
              )}
            </div>

            {/* Full-height draggable Yellow Playhead (needle + top handle) */}
            <div
              style={{ left: currentTime * zoom }}
              onPointerDown={(e) => startPlayheadScrub(e, false)}
              className="group/playhead absolute top-0 bottom-0 w-4 -translate-x-1/2 z-30 cursor-ew-resize touch-none"
              title="Seret pemilih waktu (playhead) kuning ke posisi mana saja"
            >
              {/* Yellow vertical line */}
              <div
                className={`absolute top-0 bottom-0 left-1/2 -translate-x-1/2 bg-[#E59F24] transition-all pointer-events-none ${
                  isScrubbing
                    ? 'w-[2.5px] shadow-[0_0_8px_rgba(229,159,36,0.75)]'
                    : 'w-[1.5px] group-hover/playhead:w-[2.5px] group-hover/playhead:shadow-[0_0_8px_rgba(229,159,36,0.6)]'
                }`}
              />
              {/* Sticky top handle cap */}
              <div className="sticky top-0 flex justify-center pointer-events-none">
                <div
                  className={`w-3.5 h-4 bg-[#E59F24] [clip-path:polygon(0%_0%,100%_0%,100%_60%,50%_100%,0%_60%)] transition-transform ${
                    isScrubbing ? 'scale-110' : 'group-hover/playhead:scale-110'
                  }`}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
      {/* Right-click Clip Context Menu */}
      {contextMenu && (() => {
        const clip = project.clips.find((c) => c.id === contextMenu.clipId);
        if (!clip) return null;
        const track = project.tracks.find((t) => t.id === clip.trackId);
        const locked = Boolean(track?.locked);
        const canSplitHere =
          currentTime > clip.startTime + 0.12 && currentTime < clip.startTime + clip.duration - 0.12;
        const hasAudio = clip.kind === 'video' || clip.kind === 'audio';

        return (
          <div
            role="menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            className="fixed z-50 w-56 bg-[#181B22] border border-[#303646] shadow-2xl py-1.5 text-xs text-[#E6E8EE]"
          >
            <div className="px-3 py-1.5 border-b border-[#252A36] mb-1">
              <div className="font-medium text-white truncate">{clip.name}</div>
              <div className="text-[10px] text-[#8A92A3] truncate">
                {track?.shortLabel ?? ''} · {clip.duration.toFixed(1)}s
              </div>
            </div>

            {locked ? (
              <div className="px-3 py-2 text-[11px] text-amber-300">
                Trek terkunci. Buka kunci trek untuk mengedit atau menghapus klip.
              </div>
            ) : (
              <>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canSplitHere}
                  onClick={() => {
                    onSplitClip(clip.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[#242936] disabled:opacity-35 disabled:pointer-events-none transition-colors"
                >
                  <Scissors className="w-3.5 h-3.5 text-[#E59F24]" />
                  <span>Potong di Playhead</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onDuplicateClip(clip.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[#242936] transition-colors"
                >
                  <Copy className="w-3.5 h-3.5 text-[#9BA3B4]" />
                  <span>Duplikat Klip</span>
                </button>

                {(clip.kind === 'image' || clip.kind === 'video') && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onToggleRemoveBg(clip.id);
                      setContextMenu(null);
                    }}
                    className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[#242936] transition-colors"
                  >
                    <Eraser className="w-3.5 h-3.5 text-emerald-400" />
                    <span>
                      {clip.chromaKey.enabled ? 'Kembalikan Background' : 'Hapus Background'}
                    </span>
                  </button>
                )}

                {hasAudio && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onUpdateClip(clip.id, { muted: !clip.muted }, true);
                        setContextMenu(null);
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[#242936] transition-colors"
                    >
                      {clip.muted ? (
                        <>
                          <Volume2 className="w-3.5 h-3.5 text-[#9BA3B4]" />
                          <span>Nyalakan Audio Klip</span>
                        </>
                      ) : (
                        <>
                          <VolumeX className="w-3.5 h-3.5 text-[#9BA3B4]" />
                          <span>Bisukan Audio Klip</span>
                        </>
                      )}
                    </button>
                    <div
                      className="px-3 py-1.5 flex items-center gap-2"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <span className="text-[11px] text-[#9BA3B4] shrink-0">Vol</span>
                      <input
                        type="range"
                        min={0}
                        max={200}
                        step={5}
                        value={clip.muted ? 0 : Math.round(clip.volume * 100)}
                        onPointerDown={onCommitHistory}
                        onChange={(e) => {
                          const pct = Number(e.target.value);
                          onUpdateClip(clip.id, { volume: pct / 100, muted: pct <= 0 }, false);
                        }}
                        className="studio-slider flex-1 min-w-0"
                        aria-label="Atur volume klip"
                      />
                      <span className="w-8 text-right font-mono tabular-nums text-[10px] text-[#E6E8EE]">
                        {clip.muted ? 0 : Math.round(clip.volume * 100)}%
                      </span>
                    </div>
                  </>
                )}

                <div className="my-1 border-t border-[#252A36]" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onRippleDeleteClip(clip.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left hover:bg-[#242936] text-[#E6E8EE] transition-colors"
                >
                  <ArrowLeftToLine className="w-3.5 h-3.5 text-[#E59F24]" />
                  <span>Hapus & Tutup Celah</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onDeleteClip(clip.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left text-red-400 hover:bg-red-500/15 hover:text-red-300 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Hapus Klip</span>
                </button>
              </>
            )}
          </div>
        );
      })()}
    </div>
  );
};
