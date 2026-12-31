import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, Film, Loader2, ShieldCheck, X } from 'lucide-react';
import type {
  AspectRatioKey,
  ExportFormatKey,
  ExportSettings,
  FrameRateKey,
  LanguageCode,
  ProjectState,
  ResolutionKey,
} from '../editor/types';
import { ASPECT_RATIOS, LANGUAGES, RESOLUTION_MAP } from '../editor/presets';
import { formatShortTime, getOutputDimensions } from '../editor/utils';
import {
  type MediaCache,
  preloadAllVisualAssets,
  renderFrame,
} from '../editor/renderer';
import { StudioAudioEngine } from '../editor/audioEngine';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  project: ProjectState;
  totalDuration: number;
  mediaCache: MediaCache;
}

function pickSupportedMime(format: ExportFormatKey): { mime: string; ext: string } {
  const mp4Candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1.640028,mp4a.40.2',
    'video/mp4',
  ];
  const webmCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const list = format === 'mp4' ? [...mp4Candidates, ...webmCandidates] : [...webmCandidates, ...mp4Candidates];
  for (const mime of list) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
      return { mime, ext: mime.startsWith('video/mp4') ? 'mp4' : 'webm' };
    }
  }
  return { mime: 'video/webm', ext: 'webm' };
}

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  onClose,
  project,
  totalDuration,
  mediaCache,
}) => {
  const [settings, setSettings] = useState<ExportSettings>({
    resolution: '4k',
    aspectRatio: project.aspectRatio,
    fps: 60,
    bitrateMbps: 55,
    format: 'webm',
    audioLanguage: project.activeLanguage,
    fileName: project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'kinemara-export',
  });

  const [status, setStatus] = useState<'idle' | 'preparing' | 'rendering' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [actualExt, setActualExt] = useState('webm');
  const [fileSizeMb, setFileSizeMb] = useState<number | null>(null);
  const cancelRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioRef = useRef<StudioAudioEngine | null>(null);

  useEffect(() => {
    if (open) {
      setSettings((s) => ({
        ...s,
        aspectRatio: project.aspectRatio,
        audioLanguage: project.activeLanguage,
      }));
    }
  }, [open, project.aspectRatio, project.activeLanguage]);

  useEffect(() => {
    return () => {
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      audioRef.current?.dispose();
    };
  }, [downloadUrl]);

  const dims = useMemo(
    () => getOutputDimensions(settings.resolution, settings.aspectRatio),
    [settings.resolution, settings.aspectRatio]
  );

  const estimatedMb = useMemo(() => {
    return ((settings.bitrateMbps * totalDuration) / 8).toFixed(1);
  }, [settings.bitrateMbps, totalDuration]);

  const mp4Supported = useMemo(
    () =>
      typeof MediaRecorder !== 'undefined' &&
      (MediaRecorder.isTypeSupported('video/mp4') ||
        MediaRecorder.isTypeSupported('video/mp4;codecs=avc1.42E01E,mp4a.40.2')),
    []
  );

  const handleResolutionSelect = (res: ResolutionKey) => {
    setSettings((s) => ({
      ...s,
      resolution: res,
      bitrateMbps: RESOLUTION_MAP[res].defaultBitrate,
    }));
  };

  const handleCancel = () => {
    cancelRef.current = true;
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
    } catch {
      // ignore
    }
    audioRef.current?.stopAll();
    setStatus('idle');
    setProgress(0);
  };

  const handleStartExport = async () => {
    if (downloadUrl) {
      URL.revokeObjectURL(downloadUrl);
      setDownloadUrl(null);
    }
    setErrorMsg('');
    setFileSizeMb(null);
    setProgress(0);
    setElapsed(0);
    cancelRef.current = false;
    setStatus('preparing');

    try {
      await preloadAllVisualAssets(project.assets, mediaCache);

      const offscreen = document.createElement('canvas');
      offscreen.width = dims.width;
      offscreen.height = dims.height;
      const ctx = offscreen.getContext('2d');
      if (!ctx) {
        throw new Error('Browser tidak mendukung rendering kanvas untuk export.');
      }

      // Draw initial frame before starting MediaRecorder
      renderFrame(ctx, project, 0, mediaCache, { isExport: true });

      const videoStream = offscreen.captureStream(settings.fps);
      const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];

      const audioEngine = new StudioAudioEngine();
      audioRef.current = audioEngine;
      if (settings.audioLanguage !== 'mute') {
        try {
          const audioStream = audioEngine.getExportStream();
          tracks.push(...audioStream.getAudioTracks());
        } catch {
          // Continue video-only if audio capture isn't available
        }
      }

      const combinedStream = new MediaStream(tracks);
      const { mime, ext } = pickSupportedMime(settings.format);
      setActualExt(ext);

      const recorder = new MediaRecorder(combinedStream, {
        mimeType: mime,
        videoBitsPerSecond: Math.round(settings.bitrateMbps * 1_000_000),
      });
      recorderRef.current = recorder;

      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      const completion = new Promise<Blob>((resolve, reject) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
        recorder.onerror = (ev) => reject(ev);
      });

      setStatus('rendering');
      recorder.start(250);

      if (settings.audioLanguage !== 'mute') {
        await audioEngine.startPlayback(project, 0, {
          exportLanguage: settings.audioLanguage,
          forExport: true,
        });
      }

      const startPerf = performance.now();
      const frameInterval = 1000 / settings.fps;
      let nextFrameAt = startPerf;

      await new Promise<void>((resolve) => {
        const tick = (now: number) => {
          if (cancelRef.current) {
            resolve();
            return;
          }
          const t = (now - startPerf) / 1000;
          if (t >= totalDuration) {
            renderFrame(ctx, project, Math.max(0, totalDuration - 0.01), mediaCache, { isExport: true });
            setProgress(100);
            setElapsed(totalDuration);
            resolve();
            return;
          }
          if (now >= nextFrameAt) {
            renderFrame(ctx, project, t, mediaCache, { isExport: true });
            nextFrameAt = now + frameInterval * 0.85;
            setProgress(Math.min(99, (t / totalDuration) * 100));
            setElapsed(t);
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      audioEngine.stopAll();
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      videoStream.getTracks().forEach((tr) => tr.stop());

      if (cancelRef.current) return;

      const blob = await completion;
      const url = URL.createObjectURL(blob);
      setDownloadUrl(url);
      setFileSizeMb(blob.size / (1024 * 1024));
      setStatus('done');
    } catch (err) {
      audioRef.current?.stopAll();
      setStatus('error');
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Gagal mengekspor video. Coba turunkan resolusi ke 1080p atau gunakan browser Chrome/Edge.'
      );
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-xl bg-[#14161B] border border-[#2A2F3C] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#232732]">
          <div className="flex items-center gap-2.5">
            <Film className="w-4 h-4 text-[#E59F24]" />
            <h2 className="text-base font-semibold text-white">Export Video Master</h2>
          </div>
          <button
            type="button"
            onClick={() => {
              if (status === 'rendering') handleCancel();
              onClose();
            }}
            className="p-1.5 text-[#8A92A3] hover:text-white rounded-md hover:bg-[#222630] transition-colors"
            aria-label="Tutup dialog export"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 max-h-[78vh] overflow-y-auto">
          {status === 'idle' && (
            <>
              {/* Zero-watermark guarantee notice */}
              <div className="flex items-center gap-2.5 text-xs text-[#C7D0DF] bg-[#1B1E26] border border-[#2A303E] px-3.5 py-2.5">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Output bersih <strong>tanpa tanda air</strong> (full-frame native canvas render).</span>
              </div>

              {/* File Name */}
              <div>
                <label className="block text-xs font-medium text-[#A2AAB8] mb-1.5">Nama File</label>
                <div className="flex items-center bg-[#0C0D10] border border-[#2A2F3C] focus-within:border-[#E59F24]">
                  <input
                    type="text"
                    value={settings.fileName}
                    onChange={(e) => setSettings((s) => ({ ...s, fileName: e.target.value }))}
                    className="flex-1 bg-transparent px-3 py-2 text-sm text-white outline-none"
                    placeholder="nama-video-anda"
                  />
                  <span className="px-3 text-xs font-mono text-[#7C8496]">.{settings.format}</span>
                </div>
              </div>

              {/* Resolution */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-[#A2AAB8]">Resolusi</label>
                  <span className="text-xs font-mono tabular-nums text-[#E59F24]">
                    {dims.width} × {dims.height} px
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {(Object.keys(RESOLUTION_MAP) as ResolutionKey[]).map((key) => {
                    const active = settings.resolution === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleResolutionSelect(key)}
                        className={`py-2 px-2 text-xs font-medium border transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-[#E59F24]/15 border-[#E59F24] text-[#F5C563]'
                            : 'bg-[#1B1E26] border-[#2A2F3C] text-[#B8C0D0] hover:border-[#41485A]'
                        }`}
                      >
                        {RESOLUTION_MAP[key].label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* FPS & Format */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#A2AAB8] mb-1.5">Frame Rate</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {([24, 30, 60] as FrameRateKey[]).map((fps) => (
                      <button
                        key={fps}
                        type="button"
                        onClick={() => setSettings((s) => ({ ...s, fps }))}
                        className={`py-2 text-xs font-mono tabular-nums border transition-colors ${
                          settings.fps === fps
                            ? 'bg-[#E59F24]/15 border-[#E59F24] text-[#F5C563]'
                            : 'bg-[#1B1E26] border-[#2A2F3C] text-[#B8C0D0] hover:border-[#41485A]'
                        }`}
                      >
                        {fps} fps
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#A2AAB8] mb-1.5">Format Video</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['webm', 'mp4'] as ExportFormatKey[]).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setSettings((s) => ({ ...s, format: fmt }))}
                        className={`py-2 text-xs font-medium border transition-colors uppercase ${
                          settings.format === fmt
                            ? 'bg-[#E59F24]/15 border-[#E59F24] text-[#F5C563]'
                            : 'bg-[#1B1E26] border-[#2A2F3C] text-[#B8C0D0] hover:border-[#41485A]'
                        }`}
                      >
                        {fmt} {fmt === 'mp4' && !mp4Supported ? '(auto)' : ''}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Aspect Ratio & Audio Language */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#A2AAB8] mb-1.5">Rasio Aspek</label>
                  <select
                    value={settings.aspectRatio}
                    onChange={(e) => setSettings((s) => ({ ...s, aspectRatio: e.target.value as AspectRatioKey }))}
                    className="w-full bg-[#1B1E26] border border-[#2A2F3C] text-sm text-white px-3 py-2 outline-none focus:border-[#E59F24]"
                  >
                    {(Object.keys(ASPECT_RATIOS) as AspectRatioKey[]).map((key) => (
                      <option key={key} value={key}>
                        {ASPECT_RATIOS[key].label} — {ASPECT_RATIOS[key].note}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#A2AAB8] mb-1.5">Trek Audio Multibahasa</label>
                  <select
                    value={settings.audioLanguage}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, audioLanguage: e.target.value as LanguageCode | 'all' | 'mute' }))
                    }
                    className="w-full bg-[#1B1E26] border border-[#2A2F3C] text-sm text-white px-3 py-2 outline-none focus:border-[#E59F24]"
                  >
                    <option value="all">Semua Trek Aktif</option>
                    {LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name} ({l.native})
                      </option>
                    ))}
                    <option value="mute">Tanpa Audio (Bisu)</option>
                  </select>
                </div>
              </div>

              {/* Bitrate Slider */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-[#A2AAB8]">Bitrate Kualitas</label>
                  <span className="text-xs font-mono tabular-nums text-[#D8DCE6]">
                    {settings.bitrateMbps} Mbps · Perkiraan ~{estimatedMb} MB
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={65}
                  step={1}
                  value={settings.bitrateMbps}
                  onChange={(e) => setSettings((s) => ({ ...s, bitrateMbps: Number(e.target.value) }))}
                  className="studio-slider w-full"
                />
                <div className="flex justify-between text-[11px] text-[#6E7688] mt-1 font-mono tabular-nums">
                  <span>10 Mbps (Ringan)</span>
                  <span>Durasi {formatShortTime(totalDuration)}</span>
                  <span>65 Mbps (Master)</span>
                </div>
              </div>

              {settings.resolution === '4k' && (
                <p className="text-xs text-[#9BA3B4] leading-relaxed">
                  Export 4K 60fps dirender langsung di browser secara real-time. Untuk hasil terbaik tanpa frame drop pada perangkat dengan RAM terbatas, tutup tab berat lain selama proses render.
                </p>
              )}
            </>
          )}

          {(status === 'preparing' || status === 'rendering') && (
            <div className="py-8 space-y-5">
              <div className="flex items-center justify-center gap-3 text-white">
                <Loader2 className="w-5 h-5 text-[#E59F24] animate-spin" />
                <span className="text-sm font-medium">
                  {status === 'preparing'
                    ? 'Menyiapkan aset media dan kanvas 4K...'
                    : `Merender ${RESOLUTION_MAP[settings.resolution].label} · ${settings.fps} fps tanpa tanda air`}
                </span>
              </div>

              <div className="space-y-2">
                <div className="h-2 w-full bg-[#222630] overflow-hidden">
                  <div
                    className="h-full bg-[#E59F24] transition-all duration-150"
                    style={{ width: `${Math.max(2, progress)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs font-mono tabular-nums text-[#9BA3B4]">
                  <span>{Math.round(progress)}% selesai</span>
                  <span>
                    {formatShortTime(elapsed)} / {formatShortTime(totalDuration)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {status === 'done' && downloadUrl && (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-sm text-emerald-400">
                <Check className="w-5 h-5 shrink-0" />
                <span>
                  Video selesai dirender ({dims.width}×{dims.height}, {settings.fps} fps, tanpa tanda air
                  {fileSizeMb !== null ? ` · ${fileSizeMb.toFixed(2)} MB` : ''}).
                </span>
              </div>
              <video
                src={downloadUrl}
                controls
                playsInline
                className="w-full max-h-60 bg-black border border-[#2A2F3C]"
              />
            </div>
          )}

          {status === 'error' && (
            <div className="py-4 space-y-2 text-sm text-red-400">
              <p className="font-medium">Proses export tidak dapat diselesaikan</p>
              <p className="text-xs text-[#B8C0D0]">{errorMsg}</p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 px-6 py-4 bg-[#101216] border-t border-[#232732]">
          {status === 'idle' && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-[#B8C0D0] hover:text-white hover:bg-[#1E222B] transition-colors"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleStartExport}
                className="px-5 py-2 text-xs font-semibold bg-[#E59F24] hover:bg-[#F0B03C] text-[#0C0D10] transition-colors whitespace-nowrap"
              >
                Mulai Export {RESOLUTION_MAP[settings.resolution].short}
              </button>
            </>
          )}

          {(status === 'preparing' || status === 'rendering') && (
            <button
              type="button"
              onClick={handleCancel}
              className="px-4 py-2 text-xs font-medium text-red-400 border border-red-500/40 hover:bg-red-500/10 transition-colors"
            >
              Batalkan Render
            </button>
          )}

          {status === 'done' && downloadUrl && (
            <>
              <button
                type="button"
                onClick={() => setStatus('idle')}
                className="px-4 py-2 text-xs font-medium text-[#B8C0D0] hover:text-white hover:bg-[#1E222B] transition-colors"
              >
                Export Ulang
              </button>
              <a
                href={downloadUrl}
                download={`${settings.fileName || 'kinemara-video'}.${actualExt}`}
                className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold bg-[#E59F24] hover:bg-[#F0B03C] text-[#0C0D10] transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Unduh Video (.{actualExt})
              </a>
            </>
          )}

          {status === 'error' && (
            <button
              type="button"
              onClick={() => setStatus('idle')}
              className="px-4 py-2 text-xs font-medium bg-[#1E222B] text-white hover:bg-[#2A2F3D] transition-colors"
            >
              Kembali ke Pengaturan
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
