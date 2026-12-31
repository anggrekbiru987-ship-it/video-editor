import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  Loader2,
  LogOut,
  ShieldCheck,
  Upload,
  X,
  Youtube,
} from 'lucide-react';
import type { User } from 'firebase/auth';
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
  pauseAllCachedVideos,
  preloadAllVisualAssets,
  renderFrame,
} from '../editor/renderer';
import { StudioAudioEngine } from '../editor/audioEngine';
import {
  clearAccessToken,
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from '../lib/googleAuth';
import {
  uploadVideoToYouTube,
  YouTubeUploadError,
  type YouTubePrivacyStatus,
  type YouTubeUploadResult,
} from '../lib/youtubeUpload';
import { GoogleSignInButton } from './GoogleSignInButton';

interface DirectoryHandleLike {
  name: string;
  getFileHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
}

interface SaveFileHandleLike {
  name: string;
  createWritable: () => Promise<{
    write: (data: Blob) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

interface WindowWithFsApi extends Window {
  showDirectoryPicker?: (options?: { mode?: 'readwrite' | 'read' }) => Promise<DirectoryHandleLike>;
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<SaveFileHandleLike>;
}

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  project: ProjectState;
  totalDuration: number;
  mediaCache: MediaCache;
  onRenameProject: (name: string) => void;
  onToast?: (msg: string) => void;
}

function slugifyTitle(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'kinemara-export'
  );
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
  const list =
    format === 'mp4'
      ? [...mp4Candidates, ...webmCandidates]
      : [...webmCandidates, ...mp4Candidates];
  for (const mime of list) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
      return { mime, ext: mime.startsWith('video/mp4') ? 'mp4' : 'webm' };
    }
  }
  return { mime: 'video/webm', ext: 'webm' };
}

const PRIVACY_OPTIONS: { value: YouTubePrivacyStatus; label: string; note: string }[] = [
  { value: 'unlisted', label: 'Tidak Publik', note: 'Hanya pemilik link yang bisa menonton' },
  { value: 'private', label: 'Pribadi', note: 'Hanya akun Anda yang bisa menonton' },
  { value: 'public', label: 'Publik', note: 'Semua orang di YouTube dapat menemukan' },
];

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  onClose,
  project,
  totalDuration,
  mediaCache,
  onRenameProject,
  onToast,
}) => {
  const [settings, setSettings] = useState<ExportSettings>({
    resolution: '4k',
    aspectRatio: project.aspectRatio,
    fps: 60,
    bitrateMbps: 55,
    format: 'webm',
    audioLanguage: project.activeLanguage,
    fileName: slugifyTitle(project.name),
  });
  const [fileNameEdited, setFileNameEdited] = useState(false);

  // Save location state
  const [dirHandle, setDirHandle] = useState<DirectoryHandleLike | null>(null);
  const [savedLocationNote, setSavedLocationNote] = useState<string | null>(null);
  const [savePickerNotice, setSavePickerNotice] = useState<string | null>(null);
  const [isSavingFile, setIsSavingFile] = useState(false);

  // Render state
  const [status, setStatus] = useState<'idle' | 'preparing' | 'rendering' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [renderedBlob, setRenderedBlob] = useState<Blob | null>(null);
  const [actualExt, setActualExt] = useState('webm');
  const [fileSizeMb, setFileSizeMb] = useState<number | null>(null);

  // Google Auth & YouTube upload state
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [ytTitle, setYtTitle] = useState(project.name);
  const [ytDescription, setYtDescription] = useState('');
  const [ytPrivacy, setYtPrivacy] = useState<YouTubePrivacyStatus>('unlisted');
  const [confirmUploadOpen, setConfirmUploadOpen] = useState(false);
  const [ytStatus, setYtStatus] = useState<'idle' | 'uploading' | 'done' | 'error'>('idle');
  const [ytProgress, setYtProgress] = useState(0);
  const [ytError, setYtError] = useState('');
  const [ytResult, setYtResult] = useState<YouTubeUploadResult | null>(null);

  const cancelRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioRef = useRef<StudioAudioEngine | null>(null);
  const ytAbortRef = useRef<AbortController | null>(null);

  // Subscribe to Firebase Google Auth state (token kept strictly in memory)
  useEffect(() => {
    const unsubscribe = initAuth(
      (user, token) => {
        setGoogleUser(user);
        setAccessToken(token);
      },
      () => {
        setGoogleUser(null);
        setAccessToken(null);
      }
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (open) {
      setSettings((s) => ({
        ...s,
        aspectRatio: project.aspectRatio,
        audioLanguage: project.activeLanguage,
        fileName: fileNameEdited ? s.fileName : slugifyTitle(project.name),
      }));
      setYtTitle(project.name);
      setAuthNotice(null);
      setSavePickerNotice(null);
    }
  }, [open, project.aspectRatio, project.activeLanguage, project.name, fileNameEdited]);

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

  const outputFileName = `${(settings.fileName || slugifyTitle(ytTitle || project.name)).trim()}.${actualExt}`;
  const displayExt = status === 'done' ? actualExt : settings.format;
  const previewSavePath = dirHandle
    ? `${dirHandle.name}/${settings.fileName || slugifyTitle(project.name)}.${displayExt}`
    : `Folder Unduhan (Downloads)/${settings.fileName || slugifyTitle(project.name)}.${displayExt}`;

  const handleTitleChange = (val: string) => {
    setYtTitle(val);
    onRenameProject(val);
    if (!fileNameEdited) {
      setSettings((s) => ({ ...s, fileName: slugifyTitle(val) }));
    }
  };

  const handleResolutionSelect = (res: ResolutionKey) => {
    setSettings((s) => ({
      ...s,
      resolution: res,
      bitrateMbps: RESOLUTION_MAP[res].defaultBitrate,
    }));
  };

  const handleChooseFolder = async () => {
    setSavePickerNotice(null);
    const fsWindow = window as WindowWithFsApi;
    if (typeof fsWindow.showDirectoryPicker !== 'function') {
      setSavePickerNotice(
        'Browser ini belum mendukung pemilihan folder langsung. Saat mengunduh, file akan disimpan di folder Unduhan (Downloads) browser.'
      );
      return;
    }
    try {
      const picked = await fsWindow.showDirectoryPicker({ mode: 'readwrite' });
      setDirHandle(picked);
      setSavedLocationNote(null);
      onToast?.(`Folder tujuan export dipilih: ${picked.name}`);
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError') return;
      setSavePickerNotice(
        'Pemilihan folder dibatasi oleh lingkungan preview ini. File tetap bisa disimpan melalui tombol Unduh ke folder Unduhan (Downloads).'
      );
    }
  };

  const triggerFallbackDownload = (url: string, fileName: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setSavedLocationNote(`Folder Unduhan (Downloads) browser · ${fileName}`);
    onToast?.(`File disimpan ke Unduhan: ${fileName}`);
  };

  const handleSaveExportedFile = async () => {
    if (!renderedBlob || !downloadUrl) return;
    setIsSavingFile(true);
    setSavePickerNotice(null);
    try {
      if (dirHandle) {
        const fileHandle = await dirHandle.getFileHandle(outputFileName, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(renderedBlob);
        await writable.close();
        setSavedLocationNote(`${dirHandle.name}/${outputFileName}`);
        onToast?.(`Video tersimpan di ${dirHandle.name}/${outputFileName}`);
        return;
      }

      const fsWindow = window as WindowWithFsApi;
      if (typeof fsWindow.showSaveFilePicker === 'function') {
        try {
          const mimeBase = renderedBlob.type.split(';')[0] || (actualExt === 'mp4' ? 'video/mp4' : 'video/webm');
          const fileHandle = await fsWindow.showSaveFilePicker({
            suggestedName: outputFileName,
            types: [
              {
                description: `Video ${actualExt.toUpperCase()}`,
                accept: { [mimeBase]: [`.${actualExt}`] },
              },
            ],
          });
          const writable = await fileHandle.createWritable();
          await writable.write(renderedBlob);
          await writable.close();
          setSavedLocationNote(`Lokasi pilihan Anda · ${fileHandle.name}`);
          onToast?.(`Video tersimpan sebagai ${fileHandle.name}`);
          return;
        } catch (err) {
          const name = err instanceof Error ? err.name : '';
          if (name === 'AbortError') return;
          // Fall through to standard browser download when iframe blocks showSaveFilePicker
        }
      }

      triggerFallbackDownload(downloadUrl, outputFileName);
    } catch {
      triggerFallbackDownload(downloadUrl, outputFileName);
    } finally {
      setIsSavingFile(false);
    }
  };

  const handleGoogleLogin = async () => {
    setIsSigningIn(true);
    setAuthNotice(null);
    setYtError('');
    try {
      const res = await googleSignIn();
      setGoogleUser(res.user);
      setAccessToken(res.accessToken);
      onToast?.(`Terhubung ke akun Google: ${res.user.email || res.user.displayName}`);
    } catch {
      setAuthNotice('Login dibatalkan atau pop-up diblokir. Izinkan pop-up pada browser lalu coba lagi.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleGoogleLogout = async () => {
    await logout();
    setGoogleUser(null);
    setAccessToken(null);
    setConfirmUploadOpen(false);
    setYtStatus('idle');
    setYtResult(null);
  };

  const handleRequestYouTubeUpload = () => {
    setYtError('');
    if (!ytTitle.trim()) {
      setYtError('Judul video wajib diisi sebelum diunggah ke YouTube.');
      return;
    }
    if (!googleUser || !(accessToken || getAccessToken())) {
      setAuthNotice('Masuk dengan akun Google terlebih dahulu untuk mengunggah video ke YouTube.');
      return;
    }
    if (!renderedBlob) {
      setYtError('Video hasil export belum tersedia.');
      return;
    }
    setConfirmUploadOpen(true);
  };

  const handleConfirmYouTubeUpload = async () => {
    setConfirmUploadOpen(false);
    if (!renderedBlob) return;
    const token = accessToken || getAccessToken();
    if (!token) {
      setAuthNotice('Sesi akun Google berakhir. Silakan masuk kembali.');
      return;
    }

    ytAbortRef.current?.abort();
    const controller = new AbortController();
    ytAbortRef.current = controller;

    setYtStatus('uploading');
    setYtProgress(0);
    setYtError('');
    setYtResult(null);

    try {
      const res = await uploadVideoToYouTube({
        accessToken: token,
        blob: renderedBlob,
        metadata: {
          title: ytTitle.trim(),
          description: ytDescription.trim(),
          privacyStatus: ytPrivacy,
        },
        onProgress: (p) => setYtProgress(p),
        signal: controller.signal,
      });
      setYtResult(res);
      setYtStatus('done');
      onToast?.('Video berhasil diunggah ke YouTube!');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setYtStatus('idle');
        setYtProgress(0);
        return;
      }
      if (err instanceof YouTubeUploadError && err.status === 401) {
        clearAccessToken();
        setAccessToken(null);
        setAuthNotice('Sesi login Google sudah berakhir. Silakan masuk kembali dengan Google.');
      }
      setYtStatus('error');
      setYtError(
        err instanceof Error ? err.message : 'Terjadi kesalahan saat mengunggah video ke YouTube.'
      );
    }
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
    pauseAllCachedVideos(mediaCache);
    audioRef.current?.stopAll();
    setStatus('idle');
    setProgress(0);
  };

  const handleStartExport = async () => {
    if (downloadUrl) {
      URL.revokeObjectURL(downloadUrl);
      setDownloadUrl(null);
    }
    setRenderedBlob(null);
    setSavedLocationNote(null);
    setYtStatus('idle');
    setYtResult(null);
    setYtError('');
    setConfirmUploadOpen(false);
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

      // Align any video clips active at t=0 to their exact sourceOffset before starting recording
      const initialVideoTargets = project.clips
        .filter((c) => c.kind === 'video' && c.assetId && c.startTime <= 0.05 && c.startTime + c.duration > 0)
        .map((c) => ({ assetId: c.assetId!, offset: Math.max(0, c.sourceOffset || 0) }));

      await Promise.all(
        initialVideoTargets.map(
          ({ assetId, offset }) =>
            new Promise<void>((resolve) => {
              const video = mediaCache.videos.get(assetId);
              if (!video || !Number.isFinite(video.duration) || video.duration <= 0) {
                resolve();
                return;
              }
              const clamped = Math.min(Math.max(0, video.duration - 0.04), offset);
              if (Math.abs(video.currentTime - clamped) <= 0.05 && !video.seeking) {
                resolve();
                return;
              }
              const done = () => {
                video.removeEventListener('seeked', done);
                resolve();
              };
              video.addEventListener('seeked', done);
              try {
                video.pause();
                video.currentTime = clamped;
              } catch {
                done();
              }
              setTimeout(done, 1200);
            })
        )
      );

      renderFrame(ctx, project, 0, mediaCache, { isExport: true, isPlaying: false });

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

      // Start native video playback together with audio so video and audio stay tightly synced
      const startPerf = performance.now();
      renderFrame(ctx, project, 0, mediaCache, { isExport: true, isPlaying: true });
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
            renderFrame(ctx, project, Math.max(0, totalDuration - 0.01), mediaCache, {
              isExport: true,
              isPlaying: true,
            });
            setProgress(100);
            setElapsed(totalDuration);
            resolve();
            return;
          }
          if (now >= nextFrameAt) {
            renderFrame(ctx, project, t, mediaCache, { isExport: true, isPlaying: true });
            nextFrameAt = now + frameInterval * 0.85;
            setProgress(Math.min(99, (t / totalDuration) * 100));
            setElapsed(t);
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      pauseAllCachedVideos(mediaCache);
      audioEngine.stopAll();
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }

      if (cancelRef.current) {
        videoStream.getTracks().forEach((tr) => tr.stop());
        return;
      }

      const blob = await completion;
      videoStream.getTracks().forEach((tr) => tr.stop());
      const url = URL.createObjectURL(blob);
      setRenderedBlob(blob);
      setDownloadUrl(url);
      setFileSizeMb(blob.size / (1024 * 1024));

      // If user pre-selected a save directory, automatically save the file right there
      if (dirHandle) {
        const finalName = `${(settings.fileName || slugifyTitle(ytTitle || project.name)).trim()}.${ext}`;
        try {
          const fh = await dirHandle.getFileHandle(finalName, { create: true });
          const w = await fh.createWritable();
          await w.write(blob);
          await w.close();
          setSavedLocationNote(`${dirHandle.name}/${finalName}`);
          onToast?.(`Video otomatis disimpan di ${dirHandle.name}/${finalName}`);
        } catch {
          setSavedLocationNote(null);
        }
      }

      setStatus('done');
    } catch (err) {
      pauseAllCachedVideos(mediaCache);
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

  const privacyLabel =
    PRIVACY_OPTIONS.find((p) => p.value === ytPrivacy)?.label ?? 'Tidak Publik';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl bg-[#14161B] border border-[#2A2F3C] shadow-2xl overflow-hidden relative">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#232732]">
          <div className="flex items-center gap-2.5">
            <Film className="w-4 h-4 text-[#E59F24]" />
            <h2 className="text-base font-semibold text-white">Export Video Master & YouTube</h2>
          </div>
          <button
            type="button"
            onClick={() => {
              if (status === 'rendering') handleCancel();
              ytAbortRef.current?.abort();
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
                <span>
                  Output bersih <strong>tanpa tanda air</strong> (full-frame native canvas render).
                </span>
              </div>

              {/* Video Title */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="export-video-title" className="text-xs font-medium text-[#A2AAB8]">
                    Judul Video
                  </label>
                  <span className="text-[11px] font-mono tabular-nums text-[#6E7688]">
                    {ytTitle.length}/100
                  </span>
                </div>
                <input
                  id="export-video-title"
                  type="text"
                  maxLength={100}
                  value={ytTitle}
                  onChange={(e) => handleTitleChange(e.target.value)}
                  className="w-full bg-[#0C0D10] border border-[#2A2F3C] focus:border-[#E59F24] px-3 py-2 text-sm text-white outline-none"
                  placeholder="Contoh: Vlog Liburan di Bali 4K 60fps"
                />
              </div>

              {/* File Name & Save Location */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="export-file-name" className="block text-xs font-medium text-[#A2AAB8] mb-1.5">
                    Nama File
                  </label>
                  <div className="flex items-center bg-[#0C0D10] border border-[#2A2F3C] focus-within:border-[#E59F24]">
                    <input
                      id="export-file-name"
                      type="text"
                      value={settings.fileName}
                      onChange={(e) => {
                        setFileNameEdited(true);
                        setSettings((s) => ({ ...s, fileName: e.target.value }));
                      }}
                      className="flex-1 min-w-0 bg-transparent px-3 py-2 text-sm text-white outline-none"
                      placeholder="nama-video-anda"
                    />
                    <span className="px-2.5 text-xs font-mono text-[#7C8496] shrink-0">
                      .{settings.format}
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#A2AAB8] mb-1.5">
                    Lokasi Penyimpanan
                  </label>
                  <div className="flex items-center gap-1.5">
                    <div
                      className="flex-1 min-w-0 bg-[#0C0D10] border border-[#2A2F3C] px-2.5 py-2 text-xs text-[#C7D0DF] truncate font-mono"
                      title={previewSavePath}
                    >
                      {dirHandle ? `${dirHandle.name}/` : 'Unduhan (Downloads)/'}
                    </div>
                    <button
                      type="button"
                      onClick={handleChooseFolder}
                      className="inline-flex items-center gap-1.5 px-2.5 py-2 bg-[#1B1E26] hover:bg-[#262B36] border border-[#2A2F3C] text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors"
                      title="Pilih folder penyimpanan di komputer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-[#E59F24]" />
                      Pilih Folder
                    </button>
                  </div>
                  {savePickerNotice && (
                    <p className="mt-1 text-[11px] text-[#9BA3B4] leading-snug">{savePickerNotice}</p>
                  )}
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
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, aspectRatio: e.target.value as AspectRatioKey }))
                    }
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
                  <label className="block text-xs font-medium text-[#A2AAB8] mb-1.5">
                    Trek Audio Multibahasa
                  </label>
                  <select
                    value={settings.audioLanguage}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        audioLanguage: e.target.value as LanguageCode | 'all' | 'mute',
                      }))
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

              {/* Compact Google / YouTube account strip */}
              <div className="pt-3 border-t border-[#232732] flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Youtube className="w-4 h-4 text-red-500 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-white truncate">
                      {googleUser
                        ? `Terhubung: ${googleUser.displayName || googleUser.email}`
                        : 'Export langsung ke YouTube'}
                    </div>
                    <div className="text-[11px] text-[#7C8496] truncate">
                      {googleUser
                        ? googleUser.email || 'Siap unggah setelah render selesai'
                        : 'Masuk dengan akun Google untuk unggah otomatis setelah render'}
                    </div>
                  </div>
                </div>
                {googleUser ? (
                  <button
                    type="button"
                    onClick={handleGoogleLogout}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-[#9BA3B4] hover:text-white border border-[#2A2F3C] hover:bg-[#1E222B] transition-colors shrink-0"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Keluar
                  </button>
                ) : (
                  <GoogleSignInButton onClick={handleGoogleLogin} loading={isSigningIn} />
                )}
              </div>
              {authNotice && <p className="text-xs text-amber-300">{authNotice}</p>}
            </>
          )}

          {(status === 'preparing' || status === 'rendering') && (
            <div className="py-8 space-y-5">
              <div className="flex items-center justify-center gap-3 text-white">
                <Loader2 className="w-5 h-5 text-[#E59F24] animate-spin" />
                <span className="text-sm font-medium">
                  {status === 'preparing'
                    ? 'Menyiapkan aset media dan kanvas...'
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
            <div className="space-y-5">
              {/* Render summary & exact saved path */}
              <div className="space-y-2">
                <div className="flex items-center gap-2.5 text-sm text-emerald-400">
                  <Check className="w-5 h-5 shrink-0" />
                  <span>
                    Video selesai dirender ({dims.width}×{dims.height}, {settings.fps} fps, tanpa tanda air
                    {fileSizeMb !== null ? ` · ${fileSizeMb.toFixed(2)} MB` : ''}).
                  </span>
                </div>
                <div className="flex items-center gap-2 px-3 py-2 bg-[#0C0D10] border border-[#252A36] text-xs">
                  <FolderOpen className="w-3.5 h-3.5 text-[#E59F24] shrink-0" />
                  <span className="text-[#9BA3B4] shrink-0">Lokasi file:</span>
                  <span className="font-mono text-[#E6E8EE] truncate">
                    {savedLocationNote ?? previewSavePath}
                  </span>
                </div>
                {savePickerNotice && (
                  <p className="text-[11px] text-[#9BA3B4] leading-snug">{savePickerNotice}</p>
                )}
              </div>

              <video
                src={downloadUrl}
                controls
                playsInline
                className="w-full max-h-52 bg-black border border-[#2A2F3C]"
              />

              {/* Publish directly to YouTube */}
              <div className="pt-4 border-t border-[#232732] space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Youtube className="w-4 h-4 text-red-500" />
                    <h3 className="text-sm font-semibold text-white">Upload ke YouTube</h3>
                  </div>
                  {googleUser ? (
                    <div className="flex items-center gap-2 text-xs text-[#C7D0DF]">
                      {googleUser.photoURL && (
                        <img
                          src={googleUser.photoURL}
                          alt={googleUser.displayName || 'Akun Google'}
                          className="w-5 h-5 rounded-full object-cover"
                        />
                      )}
                      <span className="truncate max-w-[180px]">
                        {googleUser.email || googleUser.displayName}
                      </span>
                      <button
                        type="button"
                        onClick={handleGoogleLogout}
                        className="text-[#8A92A3] hover:text-white underline text-[11px]"
                      >
                        Keluar
                      </button>
                    </div>
                  ) : (
                    <GoogleSignInButton onClick={handleGoogleLogin} loading={isSigningIn} />
                  )}
                </div>

                {authNotice && <p className="text-xs text-amber-300">{authNotice}</p>}

                {ytStatus !== 'done' && (
                  <div className="space-y-3">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label htmlFor="yt-title-input" className="text-xs font-medium text-[#A2AAB8]">
                          Judul Video YouTube
                        </label>
                        <span className="text-[10px] font-mono tabular-nums text-[#6E7688]">
                          {ytTitle.length}/100
                        </span>
                      </div>
                      <input
                        id="yt-title-input"
                        type="text"
                        maxLength={100}
                        value={ytTitle}
                        onChange={(e) => handleTitleChange(e.target.value)}
                        className="w-full bg-[#0C0D10] border border-[#2A2F3C] focus:border-[#E59F24] px-3 py-2 text-sm text-white outline-none"
                        placeholder="Masukkan judul video untuk YouTube"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="sm:col-span-2">
                        <label htmlFor="yt-desc-input" className="block text-xs font-medium text-[#A2AAB8] mb-1">
                          Deskripsi (opsional)
                        </label>
                        <textarea
                          id="yt-desc-input"
                          rows={2}
                          maxLength={5000}
                          value={ytDescription}
                          onChange={(e) => setYtDescription(e.target.value)}
                          className="w-full bg-[#0C0D10] border border-[#2A2F3C] focus:border-[#E59F24] px-3 py-1.5 text-xs text-white outline-none resize-none"
                          placeholder="Tambahkan deskripsi video Anda..."
                        />
                      </div>

                      <div>
                        <label htmlFor="yt-privacy-select" className="block text-xs font-medium text-[#A2AAB8] mb-1">
                          Privasi
                        </label>
                        <select
                          id="yt-privacy-select"
                          value={ytPrivacy}
                          onChange={(e) => setYtPrivacy(e.target.value as YouTubePrivacyStatus)}
                          className="w-full bg-[#1B1E26] border border-[#2A2F3C] focus:border-[#E59F24] text-xs text-white px-2.5 py-2 outline-none"
                        >
                          {PRIVACY_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <p className="mt-1 text-[10px] text-[#7C8496]">
                          {PRIVACY_OPTIONS.find((p) => p.value === ytPrivacy)?.note}
                        </p>
                      </div>
                    </div>

                    {ytStatus === 'uploading' && (
                      <div className="space-y-1.5 pt-1">
                        <div className="flex items-center justify-between text-xs text-[#C7D0DF]">
                          <span className="inline-flex items-center gap-1.5">
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-red-400" />
                            Mengunggah ke YouTube...
                          </span>
                          <span className="font-mono tabular-nums">{ytProgress}%</span>
                        </div>
                        <div className="h-1.5 w-full bg-[#222630] overflow-hidden">
                          <div
                            className="h-full bg-red-500 transition-all duration-150"
                            style={{ width: `${Math.max(2, ytProgress)}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {ytStatus === 'error' && ytError && (
                      <div className="text-xs text-red-400 bg-red-500/10 border border-red-500/30 px-3 py-2">
                        {ytError}
                      </div>
                    )}

                    <div className="flex justify-end gap-2">
                      {ytStatus === 'uploading' ? (
                        <button
                          type="button"
                          onClick={() => ytAbortRef.current?.abort()}
                          className="px-3.5 py-2 text-xs font-medium text-red-400 border border-red-500/40 hover:bg-red-500/10 transition-colors"
                        >
                          Batalkan Upload
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleRequestYouTubeUpload}
                          disabled={!googleUser}
                          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-500 text-white disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          Upload ke YouTube
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {ytStatus === 'done' && ytResult && (
                  <div className="bg-emerald-500/10 border border-emerald-500/30 p-3.5 space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-medium text-emerald-400">
                      <Check className="w-4 h-4 shrink-0" />
                      <span>Video "{ytResult.title}" berhasil diunggah ke YouTube ({privacyLabel})!</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={ytResult.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-600 hover:bg-red-500 text-white text-xs font-medium transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Buka di YouTube
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(ytResult.url);
                          onToast?.('Link YouTube disalin ke clipboard');
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1B1E26] hover:bg-[#262B36] border border-[#2A2F3C] text-xs text-white transition-colors"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        Salin Link
                      </button>
                    </div>
                  </div>
                )}
              </div>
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
              <button
                type="button"
                onClick={handleChooseFolder}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#1B1E26] hover:bg-[#262B36] border border-[#2A2F3C] text-white transition-colors whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#E59F24]" />
                {dirHandle ? 'Ganti Folder' : 'Pilih Folder'}
              </button>
              <button
                type="button"
                onClick={handleSaveExportedFile}
                disabled={isSavingFile}
                className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold bg-[#E59F24] hover:bg-[#F0B03C] text-[#0C0D10] disabled:opacity-60 transition-colors whitespace-nowrap"
              >
                {isSavingFile ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {dirHandle ? `Simpan ke ${dirHandle.name}` : `Simpan / Unduh (.${actualExt})`}
              </button>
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

        {/* Explicit Confirmation Dialog before uploading to YouTube */}
        {confirmUploadOpen && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/75 p-4">
            <div className="w-full max-w-md bg-[#181B22] border border-[#323848] shadow-2xl p-5 space-y-4">
              <div className="flex items-center gap-2.5">
                <Youtube className="w-5 h-5 text-red-500 shrink-0" />
                <h3 className="text-sm font-semibold text-white">Konfirmasi Upload ke YouTube</h3>
              </div>
              <p className="text-xs text-[#C7D0DF] leading-relaxed">
                Video hasil export akan langsung diunggah ke channel YouTube akun Google yang terhubung:
              </p>
              <div className="bg-[#0C0D10] border border-[#252A36] p-3 space-y-1.5 text-xs">
                <div className="flex justify-between gap-3">
                  <span className="text-[#8A92A3] shrink-0">Judul:</span>
                  <span className="text-white font-medium text-right truncate">{ytTitle.trim()}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#8A92A3] shrink-0">Privasi:</span>
                  <span className="text-[#E59F24] font-medium">{privacyLabel}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#8A92A3] shrink-0">Akun Google:</span>
                  <span className="text-[#D8DCE6] truncate">
                    {googleUser?.email || googleUser?.displayName}
                  </span>
                </div>
                {fileSizeMb !== null && (
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8A92A3] shrink-0">Ukuran File:</span>
                    <span className="text-[#D8DCE6] font-mono tabular-nums">
                      {fileSizeMb.toFixed(2)} MB (.{actualExt})
                    </span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setConfirmUploadOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-[#B8C0D0] hover:text-white hover:bg-[#232733] transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleConfirmYouTubeUpload}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Konfirmasi & Upload
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
