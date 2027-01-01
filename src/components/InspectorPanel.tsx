import React, { useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  Film,
  FolderPlus,
  Globe,
  Layers,
  Loader2,
  Mic,
  Music2,
  Plus,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Square,
  Trash2,
  Type,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AiColorResponse,
  ColorGrade,
  InspectorTab,
  LanguageCode,
  MediaAsset,
  ProjectState,
  TimelineClip,
  Track,
  TransitionType,
} from '../editor/types';
import {
  COLOR_PRESETS,
  DEFAULT_GRADE,
  LANGUAGES,
  TRANSITION_OPTIONS,
} from '../editor/presets';
import { extractAudioWaveform, formatShortTime, probeMediaFile, uid } from '../editor/utils';

interface InspectorPanelProps {
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  project: ProjectState;
  selectedClip: TimelineClip | null;
  currentTime: number;
  previewCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  compareMode: boolean;
  onToggleCompare: () => void;
  onAddAsset: (
    asset: MediaAsset,
    addToTimeline?: boolean,
    targetTrackType?: 'video' | 'overlay' | 'audio' | 'multilingual' | 'voiceover'
  ) => void;
  onDeleteAsset: (assetId: string) => void;
  onAddClipFromAsset: (asset: MediaAsset, trackType?: 'video' | 'overlay' | 'audio') => void;
  onAddTextClip: () => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, recordHistory?: boolean) => void;
  onUpdateTrack: (trackId: string, patch: Partial<Track>) => void;
  onApplyTransitionToAll: (transition: TransitionType, duration: number) => void;
  onInsertRecordedAudio: (asset: MediaAsset, trackType: 'voiceover' | 'multilingual', language?: LanguageCode) => void;
  onLanguageChange: (lang: LanguageCode) => void;
  onToast: (msg: string) => void;
}

const TABS: { id: InspectorTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'media', label: 'Media', icon: FolderPlus },
  { id: 'color', label: 'Warna AI', icon: SlidersHorizontal },
  { id: 'transitions', label: 'Transisi', icon: Layers },
  { id: 'chroma', label: 'Chroma', icon: Wand2 },
  { id: 'stabilize', label: 'Stabil', icon: Shield },
  { id: 'audio', label: 'Audio', icon: Mic },
  { id: 'text', label: 'Teks', icon: Type },
];

const AI_MOODS = [
  { id: 'auto', label: 'Otomatis Optimal' },
  { id: 'teal_orange', label: 'Sinematik Teal & Orange' },
  { id: 'kodak_warm', label: 'Film Kodak Hangat' },
  { id: 'noir_dramatic', label: 'Noir Dramatis' },
  { id: 'documentary', label: 'Dokumenter Natural' },
  { id: 'night_neon', label: 'Malam Modern' },
];

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (val: number) => void;
}

const SliderRow: React.FC<SliderRowProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  onChange,
}) => (
  <div className="space-y-1">
    <div className="flex items-center justify-between text-[11px]">
      <span className="text-[#B6BECE]">{label}</span>
      <span className="font-mono tabular-nums text-[#E6E8EE]">
        {value > 0 && min < 0 ? `+${value}` : value}
        {unit}
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="studio-slider w-full"
    />
  </div>
);

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  activeTab,
  onTabChange,
  project,
  selectedClip,
  previewCanvasRef,
  compareMode,
  onToggleCompare,
  onAddAsset,
  onDeleteAsset,
  onAddClipFromAsset,
  onAddTextClip,
  onUpdateClip,
  onUpdateTrack,
  onApplyTransitionToAll,
  onInsertRecordedAudio,
  onLanguageChange,
  onToast,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioFileInputRef = useRef<HTMLInputElement>(null);

  // Small Upload Audio Popup state
  const [audioPopupOpen, setAudioPopupOpen] = useState(false);
  const [pendingAudioFile, setPendingAudioFile] = useState<File | null>(null);
  const [audioNameInput, setAudioNameInput] = useState('');
  const [audioTargetTrack, setAudioTargetTrack] = useState<'audio' | 'multilingual' | 'voiceover'>('audio');
  const [audioLang, setAudioLang] = useState<LanguageCode>(project.activeLanguage);
  const [audioAddToTimeline, setAudioAddToTimeline] = useState(true);
  const [audioUploading, setAudioUploading] = useState(false);
  const [audioUploadError, setAudioUploadError] = useState('');

  // AI Color Grade state
  const [aiMood, setAiMood] = useState('auto');
  const [aiNotes, setAiNotes] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<{ presetName: string; analysis: string } | null>(null);
  const [aiError, setAiError] = useState('');

  // Voiceover mic recorder state
  const [isRecording, setIsRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState('');
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const recTimerRef = useRef<number | null>(null);
  const levelRafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  // Multilingual AI Voiceover / Dubbing TTS state
  const [ttsLang, setTtsLang] = useState<LanguageCode>(project.activeLanguage);
  const [ttsVoice, setTtsVoice] = useState('Kore');
  const [ttsText, setTtsText] = useState(LANGUAGES[0].sampleText);
  const [ttsLoading, setTtsLoading] = useState(false);
  const [ttsError, setTtsError] = useState('');

  useEffect(() => {
    setTtsLang(project.activeLanguage);
    setAudioLang(project.activeLanguage);
  }, [project.activeLanguage]);

  useEffect(() => {
    if (!audioPopupOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAudioPopupOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [audioPopupOpen]);

  const handleOpenAudioPopup = () => {
    setPendingAudioFile(null);
    setAudioNameInput('');
    setAudioUploadError('');
    setAudioTargetTrack('audio');
    setAudioAddToTimeline(true);
    setAudioPopupOpen(true);
  };

  const handlePickAudioFile = (file: File | null) => {
    if (!file) return;
    if (!file.type.startsWith('audio/')) {
      setAudioUploadError('Pilih file audio yang valid (MP3, WAV, M4A, OGG, FLAC).');
      return;
    }
    setAudioUploadError('');
    setPendingAudioFile(file);
    setAudioNameInput(file.name.replace(/\.[^.]+$/, ''));
  };

  const handleConfirmAudioUpload = async () => {
    if (!pendingAudioFile) {
      setAudioUploadError('Silakan pilih file audio terlebih dahulu.');
      return;
    }
    setAudioUploadError('');
    setAudioUploading(true);
    try {
      const probed = await probeMediaFile(pendingAudioFile);
      const waveform = await extractAudioWaveform(probed.url, 80);
      const cleanName = audioNameInput.trim() || pendingAudioFile.name.replace(/\.[^.]+$/, '');
      const asset: MediaAsset = {
        id: uid('audio'),
        name: cleanName,
        kind: 'audio',
        src: probed.url,
        duration: Math.max(0.5, probed.duration),
        language: audioTargetTrack === 'multilingual' ? audioLang : undefined,
        waveform,
      };
      onAddAsset(asset, audioAddToTimeline, audioTargetTrack);
      if (audioTargetTrack === 'multilingual') {
        onLanguageChange(audioLang);
      }
      if (!audioAddToTimeline) {
        onToast(`Audio "${cleanName}" ditambahkan ke pustaka media`);
      }
      setAudioPopupOpen(false);
      setPendingAudioFile(null);
      setAudioNameInput('');
    } catch {
      setAudioUploadError('Gagal membaca file audio. Coba format MP3 atau WAV.');
    } finally {
      setAudioUploading(false);
    }
  };

  useEffect(() => {
    return () => {
      if (recTimerRef.current) window.clearInterval(recTimerRef.current);
      if (levelRafRef.current) cancelAnimationFrame(levelRafRef.current);
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      void audioCtxRef.current?.close();
    };
  }, []);

  // Fallback target clip for visual controls if user hasn't clicked a clip yet
  const activeVisualClip =
    selectedClip && (selectedClip.kind === 'image' || selectedClip.kind === 'video')
      ? selectedClip
      : project.clips.find((c) => c.kind === 'image' || c.kind === 'video') ?? null;

  const activeChromaClip =
    selectedClip && project.tracks.find((t) => t.id === selectedClip.trackId)?.type === 'overlay'
      ? selectedClip
      : project.clips.find((c) => project.tracks.find((t) => t.id === c.trackId)?.type === 'overlay') ??
        activeVisualClip;

  const activeTextClip =
    selectedClip?.kind === 'text'
      ? selectedClip
      : project.clips.find((c) => c.kind === 'text') ?? null;

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;

    for (const file of files) {
      const kind = file.type.startsWith('video/')
        ? 'video'
        : file.type.startsWith('audio/')
        ? 'audio'
        : 'image';
      const probed = await probeMediaFile(file);
      const waveform = kind === 'audio' ? await extractAudioWaveform(probed.url, 80) : undefined;
      const asset: MediaAsset = {
        id: uid('asset'),
        name: file.name,
        kind,
        src: probed.url,
        duration: Math.max(0.5, probed.duration),
        width: probed.width,
        height: probed.height,
        thumbnail: kind === 'image' ? probed.url : undefined,
        waveform,
      };
      onAddAsset(asset, true, kind === 'audio' ? 'audio' : 'video');
    }
    e.target.value = '';
  };

  const updateGrade = (patch: Partial<ColorGrade>) => {
    if (!activeVisualClip) return;
    onUpdateClip(
      activeVisualClip.id,
      { colorGrade: { ...activeVisualClip.colorGrade, ...patch } },
      false
    );
  };

  const handleRunAiColorGrade = async () => {
    if (!activeVisualClip) {
      setAiError('Pilih klip video atau gambar terlebih dahulu.');
      return;
    }
    const canvas = previewCanvasRef.current;
    if (!canvas) {
      setAiError('Kanvas preview belum siap.');
      return;
    }

    setAiError('');
    setAiLoading(true);
    try {
      // Scale frame down for fast vision upload
      const snap = document.createElement('canvas');
      const maxW = 768;
      const ratio = canvas.height / Math.max(1, canvas.width);
      snap.width = Math.min(maxW, canvas.width);
      snap.height = Math.round(snap.width * ratio);
      const sctx = snap.getContext('2d');
      sctx?.drawImage(canvas, 0, 0, snap.width, snap.height);
      const dataUrl = snap.toDataURL('image/jpeg', 0.82);

      const resp = await fetch('/api/ai-color-grade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: dataUrl,
          mimeType: 'image/jpeg',
          mood: aiMood,
          notes: aiNotes,
        }),
      });
      const data = (await resp.json()) as AiColorResponse & { error?: string };
      if (!resp.ok || data.error) {
        throw new Error(data.error || 'Gagal menjalankan AI Color Grading.');
      }

      onUpdateClip(
        activeVisualClip.id,
        {
          colorGrade: {
            ...DEFAULT_GRADE,
            ...data.grade,
            presetId: 'ai_custom',
          },
        },
        true
      );
      setAiResult({ presetName: data.presetName, analysis: data.analysis });
      onToast(`AI Color Grade diterapkan: ${data.presetName}`);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Gagal menghubungi layanan AI.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleStartRecording = async () => {
    setMicError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;

      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AC();
      audioCtxRef.current = ctx;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const src = ctx.createMediaStreamSource(stream);
      src.connect(analyser);
      const freqData = new Uint8Array(analyser.frequencyBinCount);

      const tickLevel = () => {
        analyser.getByteFrequencyData(freqData);
        let sum = 0;
        for (let i = 0; i < freqData.length; i++) sum += freqData[i];
        setMicLevel(Math.min(100, Math.round((sum / freqData.length / 180) * 100)));
        levelRafRef.current = requestAnimationFrame(tickLevel);
      };
      tickLevel();

      const recorder = new MediaRecorder(stream);
      mediaRecRef.current = recorder;
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      const startedAt = Date.now();
      recorder.onstop = async () => {
        if (levelRafRef.current) cancelAnimationFrame(levelRafRef.current);
        if (recTimerRef.current) window.clearInterval(recTimerRef.current);
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close();
        setMicLevel(0);
        setIsRecording(false);

        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const url = URL.createObjectURL(blob);
        const dur = Math.max(0.8, (Date.now() - startedAt) / 1000);
        const waveform = await extractAudioWaveform(url, 64);

        const asset: MediaAsset = {
          id: uid('vo'),
          name: `Voiceover ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`,
          kind: 'audio',
          src: url,
          duration: dur,
          waveform,
        };
        onInsertRecordedAudio(asset, 'voiceover');
        onToast('Rekaman voiceover ditambahkan ke trek A3');
      };

      recorder.start();
      setRecSeconds(0);
      setIsRecording(true);
      recTimerRef.current = window.setInterval(() => {
        setRecSeconds((s) => s + 1);
      }, 1000);
    } catch {
      setMicError('Izin mikrofon diperlukan untuk merekam voiceover langsung.');
    }
  };

  const handleStopRecording = () => {
    try {
      if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
        mediaRecRef.current.stop();
      }
    } catch {
      setIsRecording(false);
    }
  };

  const handleGenerateTts = async () => {
    if (!ttsText.trim()) {
      setTtsError('Masukkan naskah narasi terlebih dahulu.');
      return;
    }
    setTtsError('');
    setTtsLoading(true);
    try {
      const resp = await fetch('/api/generate-voiceover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: ttsText.trim(),
          language: ttsLang,
          voice: ttsVoice,
          style: 'Clear, natural cinema documentary narrator',
        }),
      });
      const data = (await resp.json()) as {
        audioBase64?: string;
        mimeType?: string;
        languageLabel?: string;
        error?: string;
      };
      if (!resp.ok || data.error || !data.audioBase64) {
        throw new Error(data.error || 'Gagal membuat audio multibahasa.');
      }

      const byteStr = atob(data.audioBase64);
      const bytes = new Uint8Array(byteStr.length);
      for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
      const blob = new Blob([bytes], { type: data.mimeType || 'audio/wav' });
      const url = URL.createObjectURL(blob);

      const audio = new Audio();
      const duration = await new Promise<number>((resolve) => {
        audio.onloadedmetadata = () => resolve(Number.isFinite(audio.duration) ? audio.duration : 4);
        audio.onerror = () => resolve(4);
        audio.src = url;
      });
      const waveform = await extractAudioWaveform(url, 72);

      const asset: MediaAsset = {
        id: uid('tts'),
        name: `Narasi ${ttsLang.toUpperCase()}`,
        kind: 'audio',
        src: url,
        duration: Math.max(0.8, duration),
        language: ttsLang,
        waveform,
      };
      onInsertRecordedAudio(asset, 'multilingual', ttsLang);
      onLanguageChange(ttsLang);
      onToast(`Audio ${data.languageLabel ?? ttsLang.toUpperCase()} ditambahkan ke trek A2`);
    } catch (err) {
      setTtsError(err instanceof Error ? err.message : 'Gagal membuat dubbing multibahasa.');
    } finally {
      setTtsLoading(false);
    }
  };

  return (
    <aside className="flex h-full min-h-0 bg-[#14161B] border-r border-[#232732] w-full">
      {/* Slim Vertical Tool Rail */}
      <nav className="shrink-0 w-[68px] bg-[#101216] border-r border-[#232732] flex flex-col py-2 gap-0.5 overflow-y-auto">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`flex flex-col items-center justify-center gap-1 py-2.5 px-1 text-[10px] font-medium transition-colors ${
                active
                  ? 'text-[#E59F24] bg-[#E59F24]/10'
                  : 'text-[#8C95A8] hover:text-[#E6E8EE] hover:bg-[#191C24]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="whitespace-nowrap">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Active Inspector Pane */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* MEDIA TAB */}
          {activeTab === 'media' && (
            <>
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-white">Pustaka Media</h3>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/*,image/*,audio/*"
                  multiple
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2.5 px-2.5 bg-[#1D212A] hover:bg-[#262B38] border border-dashed border-[#3B4254] text-xs font-medium text-white transition-colors whitespace-nowrap"
                  >
                    <Upload className="w-3.5 h-3.5 text-[#E59F24] shrink-0" />
                    Impor Media
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenAudioPopup}
                    className="flex items-center justify-center gap-1.5 py-2.5 px-3 bg-[#1A1D26] hover:bg-[#252A38] border border-[#32384A] text-xs font-medium text-[#D8DCE6] hover:text-white transition-colors whitespace-nowrap shrink-0"
                    title="Buka popup upload audio"
                  >
                    <Music2 className="w-3.5 h-3.5 text-[#A78BFA] shrink-0" />
                    Upload Audio
                  </button>
                </div>
                <p className="text-[11px] text-[#7D8597]">
                  Mendukung MP4, WebM, MOV, JPG, PNG, MP3, WAV.
                </p>
              </div>

              {project.assets.length === 0 ? (
                <div className="py-10 px-4 border border-dashed border-[#272B36] bg-[#0F1115] flex flex-col items-center justify-center text-center gap-2">
                  <FolderPlus className="w-6 h-6 text-[#5E6678]" />
                  <p className="text-xs font-medium text-[#B8C0D0]">Pustaka media kosong</p>
                  <p className="text-[11px] text-[#767E91] leading-relaxed">
                    Klik Impor Media atau Upload Audio untuk menambahkan video, gambar, atau audio Anda.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  {project.assets.map((asset) => {
                    const targetTrack = asset.isChromaSample
                      ? 'overlay'
                      : asset.kind === 'audio'
                      ? 'audio'
                      : 'video';
                    const handleAdd = () => onAddClipFromAsset(asset, targetTrack);

                    return (
                      <div
                        key={asset.id}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData('application/x-kinemara-asset', asset.id);
                          e.dataTransfer.setData(`application/x-kinemara-kind-${asset.kind}`, asset.kind);
                          e.dataTransfer.setData('text/plain', asset.id);
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        title={`Seret "${asset.name}" ke timeline atau klik tombol +`}
                        className="group bg-[#0F1115] border border-[#252A36] hover:border-[#E59F24]/70 overflow-hidden flex flex-col transition-colors cursor-grab active:cursor-grabbing"
                      >
                        <div className="relative aspect-video bg-[#181B22] overflow-hidden">
                          {asset.thumbnail ? (
                            <img
                              src={asset.thumbnail}
                              alt={asset.name}
                              draggable={false}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover pointer-events-none select-none"
                            />
                          ) : asset.kind === 'video' ? (
                            <video
                              src={asset.src}
                              muted
                              playsInline
                              draggable={false}
                              preload="metadata"
                              className="w-full h-full object-cover pointer-events-none select-none"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-[#6E7688] pointer-events-none">
                              <AudioLines className="w-5 h-5" />
                            </div>
                          )}

                          {/* Hover quick-add overlay */}
                          <button
                            type="button"
                            onClick={handleAdd}
                            className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-1 text-[11px] font-medium text-white transition-opacity cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5 text-[#E59F24]" />
                            Seret / Tambah
                          </button>

                          {/* Always-visible Delete button on top-right corner */}
                          <button
                            type="button"
                            draggable={false}
                            onMouseDown={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              onDeleteAsset(asset.id);
                            }}
                            aria-label={`Hapus ${asset.name} dari media`}
                            title="Hapus file dari media"
                            className="absolute top-1.5 right-1.5 z-20 w-6 h-6 rounded-md bg-[#0C0D10]/85 hover:bg-red-600 border border-[#32384A] hover:border-red-400 text-[#C9D0DE] hover:text-white flex items-center justify-center shadow-md opacity-85 hover:opacity-100 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>

                          {/* Always-visible + button on bottom-right corner */}
                          <button
                            type="button"
                            draggable={false}
                            onMouseDown={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAdd();
                            }}
                            aria-label={`Tambahkan ${asset.name} ke timeline`}
                            title="Tambahkan ke timeline"
                            className="absolute bottom-1.5 right-1.5 z-10 w-6 h-6 rounded-md bg-[#E59F24] hover:bg-[#F0B03C] text-[#0C0D10] flex items-center justify-center shadow-md transition-colors cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5 stroke-[2.75]" />
                          </button>
                        </div>

                        <div className="p-1.5 flex items-center justify-between gap-1.5 text-[10px]">
                          <div className="flex items-center gap-1 min-w-0">
                            {asset.kind === 'video' && (
                              <Film className="w-3 h-3 text-[#60A5FA] shrink-0" />
                            )}
                            <span className="truncate text-[#C9D0DE]">{asset.name}</span>
                          </div>
                          <span className="font-mono tabular-nums text-[#7C8496] shrink-0">
                            {asset.duration.toFixed(1)}s
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* AI COLOR & PRO GRADING TAB */}
          {activeTab === 'color' && (
            <>
              {!activeVisualClip ? (
                <p className="text-xs text-[#8A92A3]">
                  Tambahkan atau pilih klip video/gambar di timeline untuk mengatur warna.
                </p>
              ) : (
                <>
                  {/* AI Auto Color Grading */}
                  <div className="space-y-3 pb-4 border-b border-[#252A36]">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-white">AI Color Grading Otomatis</h3>
                      <button
                        type="button"
                        onClick={onToggleCompare}
                        className={`text-[11px] font-medium transition-colors ${
                          compareMode ? 'text-[#E59F24]' : 'text-[#8A92A3] hover:text-white'
                        }`}
                      >
                        {compareMode ? 'Tutup Split' : 'Bandingkan'}
                      </button>
                    </div>
                    <p className="text-[11px] text-[#8E96A8] leading-relaxed">
                      Menganalisis pencahayaan dan keseimbangan warna frame aktif untuk meningkatkan kualitas visual secara otomatis.
                    </p>

                    <select
                      value={aiMood}
                      onChange={(e) => setAiMood(e.target.value)}
                      aria-label="Target gaya warna AI"
                      className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2.5 py-2 outline-none focus:border-[#E59F24]"
                    >
                      {AI_MOODS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>

                    <input
                      type="text"
                      value={aiNotes}
                      onChange={(e) => setAiNotes(e.target.value)}
                      placeholder="Catatan opsional (mis. pertahankan warna kulit)"
                      className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2.5 py-2 outline-none focus:border-[#E59F24] placeholder:text-[#636B7C]"
                    />

                    <button
                      type="button"
                      disabled={aiLoading}
                      onClick={handleRunAiColorGrade}
                      className="w-full flex items-center justify-center gap-2 py-2 px-3 bg-[#E59F24] hover:bg-[#F0B03C] disabled:opacity-60 text-[#0C0D10] text-xs font-semibold transition-colors"
                    >
                      {aiLoading ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Menganalisis Frame...
                        </>
                      ) : (
                        'Optimalkan Warna dengan AI'
                      )}
                    </button>

                    {aiError && <p className="text-[11px] text-red-400">{aiError}</p>}
                    {aiResult && (
                      <div className="bg-[#1B1E26] border border-[#2E3443] p-2.5 space-y-1">
                        <div className="text-[11px] font-semibold text-[#E59F24]">
                          {aiResult.presetName}
                        </div>
                        <p className="text-[11px] text-[#B9C1D1] leading-relaxed">
                          {aiResult.analysis}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Modern Cinematic Filter Presets */}
                  <div className="space-y-2.5 pb-4 border-b border-[#252A36]">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-white">Filter Sinematik Modern</h3>
                      <button
                        type="button"
                        onClick={() => updateGrade({ ...DEFAULT_GRADE })}
                        className="inline-flex items-center gap-1 text-[11px] text-[#8A92A3] hover:text-white"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Reset
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {COLOR_PRESETS.map((preset) => {
                        const active = activeVisualClip.colorGrade.presetId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() =>
                              onUpdateClip(
                                activeVisualClip.id,
                                {
                                  colorGrade: {
                                    ...DEFAULT_GRADE,
                                    ...preset.grade,
                                    presetId: preset.id,
                                  },
                                },
                                true
                              )
                            }
                            className={`flex items-center gap-2 p-1.5 border text-left transition-colors ${
                              active
                                ? 'bg-[#E59F24]/15 border-[#E59F24] text-white'
                                : 'bg-[#0F1115] border-[#252A36] text-[#B8C0D0] hover:border-[#3D4456]'
                            }`}
                          >
                            <span
                              className="w-6 h-6 shrink-0 border border-white/10"
                              style={{ background: preset.swatch }}
                            />
                            <div className="min-w-0">
                              <div className="text-[11px] font-medium truncate">{preset.name}</div>
                              <div className="text-[10px] text-[#7A8294] truncate">{preset.category}</div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Detailed Pro Color Grading Controls */}
                  <div className="space-y-3 pb-4 border-b border-[#252A36]">
                    <h3 className="text-xs font-semibold text-white">Tone & Eksposur Detail</h3>
                    <SliderRow
                      label="Eksposur"
                      value={activeVisualClip.colorGrade.exposure}
                      min={-45}
                      max={45}
                      onChange={(v) => updateGrade({ exposure: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Kontras"
                      value={activeVisualClip.colorGrade.contrast}
                      min={-45}
                      max={55}
                      onChange={(v) => updateGrade({ contrast: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Highlight"
                      value={activeVisualClip.colorGrade.highlights}
                      min={-60}
                      max={60}
                      onChange={(v) => updateGrade({ highlights: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Bayangan (Shadows)"
                      value={activeVisualClip.colorGrade.shadows}
                      min={-60}
                      max={60}
                      onChange={(v) => updateGrade({ shadows: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Saturasi"
                      value={activeVisualClip.colorGrade.saturation}
                      min={-100}
                      max={65}
                      onChange={(v) => updateGrade({ saturation: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Vibrance"
                      value={activeVisualClip.colorGrade.vibrance}
                      min={-45}
                      max={55}
                      onChange={(v) => updateGrade({ vibrance: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Temperatur"
                      value={activeVisualClip.colorGrade.temperature}
                      min={-50}
                      max={50}
                      onChange={(v) => updateGrade({ temperature: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Tint (Hijau / Magenta)"
                      value={activeVisualClip.colorGrade.tint}
                      min={-40}
                      max={40}
                      onChange={(v) => updateGrade({ tint: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Film Fade"
                      value={activeVisualClip.colorGrade.fade}
                      min={0}
                      max={40}
                      onChange={(v) => updateGrade({ fade: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Vignette"
                      value={activeVisualClip.colorGrade.vignette}
                      min={0}
                      max={75}
                      onChange={(v) => updateGrade({ vignette: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Film Grain"
                      value={activeVisualClip.colorGrade.grain}
                      min={0}
                      max={40}
                      onChange={(v) => updateGrade({ grain: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Ketajaman (Clarity)"
                      value={activeVisualClip.colorGrade.sharpness}
                      min={0}
                      max={60}
                      onChange={(v) => updateGrade({ sharpness: v, presetId: 'custom' })}
                    />
                  </div>

                  {/* RGB Lift / Gain Split Toning */}
                  <div className="space-y-3">
                    <h3 className="text-xs font-semibold text-white">Keseimbangan RGB Lift / Gain</h3>
                    <div className="text-[11px] text-[#8A92A3]">Bayangan (Lift)</div>
                    <SliderRow
                      label="Merah (R)"
                      value={activeVisualClip.colorGrade.liftR}
                      min={-25}
                      max={25}
                      onChange={(v) => updateGrade({ liftR: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Hijau (G)"
                      value={activeVisualClip.colorGrade.liftG}
                      min={-25}
                      max={25}
                      onChange={(v) => updateGrade({ liftG: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Biru (B)"
                      value={activeVisualClip.colorGrade.liftB}
                      min={-25}
                      max={25}
                      onChange={(v) => updateGrade({ liftB: v, presetId: 'custom' })}
                    />

                    <div className="text-[11px] text-[#8A92A3] pt-2">Sorotan (Gain)</div>
                    <SliderRow
                      label="Merah (R)"
                      value={activeVisualClip.colorGrade.gainR}
                      min={-25}
                      max={25}
                      onChange={(v) => updateGrade({ gainR: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Hijau (G)"
                      value={activeVisualClip.colorGrade.gainG}
                      min={-25}
                      max={25}
                      onChange={(v) => updateGrade({ gainG: v, presetId: 'custom' })}
                    />
                    <SliderRow
                      label="Biru (B)"
                      value={activeVisualClip.colorGrade.gainB}
                      min={-25}
                      max={25}
                      onChange={(v) => updateGrade({ gainB: v, presetId: 'custom' })}
                    />
                  </div>
                </>
              )}
            </>
          )}

          {/* TRANSITIONS & 3D TAB */}
          {activeTab === 'transitions' && (
            <>
              {!activeVisualClip ? (
                <p className="text-xs text-[#8A92A3]">Pilih klip di timeline untuk menerapkan transisi.</p>
              ) : (
                <div className="space-y-4">
                  <div>
                    <h3 className="text-xs font-semibold text-white">Transisi Masuk Klip</h3>
                    <p className="text-[11px] text-[#8A92A3] mt-0.5 truncate">
                      Aktif: {activeVisualClip.name}
                    </p>
                  </div>

                  <SliderRow
                    label="Durasi Transisi"
                    value={activeVisualClip.transitionDuration}
                    min={0.2}
                    max={2.5}
                    step={0.1}
                    unit="s"
                    onChange={(v) => onUpdateClip(activeVisualClip.id, { transitionDuration: v }, false)}
                  />

                  {(['3D Dinamis', 'Sinematik', 'Dasar'] as const).map((group) => (
                    <div key={group} className="space-y-2">
                      <h4 className="text-[11px] font-medium text-[#9BA3B4]">{group}</h4>
                      <div className="space-y-1.5">
                        {TRANSITION_OPTIONS.filter((t) => t.group === group).map((opt) => {
                          const active = activeVisualClip.transitionIn === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() =>
                                onUpdateClip(activeVisualClip.id, { transitionIn: opt.id }, true)
                              }
                              className={`w-full text-left px-3 py-2 border transition-colors ${
                                active
                                  ? 'bg-[#E59F24]/15 border-[#E59F24] text-white'
                                  : 'bg-[#0F1115] border-[#252A36] text-[#C8CFDE] hover:border-[#3D4456]'
                              }`}
                            >
                              <div className="text-xs font-medium">{opt.label}</div>
                              <div className="text-[10px] text-[#7D8597] mt-0.5">{opt.description}</div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}

                  <button
                    type="button"
                    onClick={() =>
                      onApplyTransitionToAll(
                        activeVisualClip.transitionIn,
                        activeVisualClip.transitionDuration
                      )
                    }
                    className="w-full py-2 px-3 bg-[#1E222B] hover:bg-[#272C38] border border-[#343A4A] text-xs font-medium text-white transition-colors"
                  >
                    Terapkan ke Semua Klip Video Utama
                  </button>
                </div>
              )}
            </>
          )}

          {/* CHROMA KEY TAB */}
          {activeTab === 'chroma' && (
            <>
              {!activeChromaClip ? (
                <p className="text-xs text-[#8A92A3]">
                  Tambahkan klip green screen ke layer V2 Overlay untuk mengaktifkan Chroma Key.
                </p>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-xs font-semibold text-white">Chroma Key (Green Screen)</h3>
                      <p className="text-[11px] text-[#8A92A3] truncate">{activeChromaClip.name}</p>
                    </div>
                    <input
                      type="checkbox"
                      checked={activeChromaClip.chromaKey.enabled}
                      onChange={(e) =>
                        onUpdateClip(
                          activeChromaClip.id,
                          { chromaKey: { ...activeChromaClip.chromaKey, enabled: e.target.checked } },
                          true
                        )
                      }
                      aria-label="Aktifkan Chroma Key"
                      className="w-4 h-4 accent-[#E59F24] cursor-pointer"
                    />
                  </div>

                  {/* Quick Key Color Presets */}
                  <div className="space-y-2">
                    <label className="text-[11px] text-[#B6BECE]">Warna Kunci (Key Color)</label>
                    <div className="flex items-center gap-2">
                      {[
                        { label: 'Hijau Studio', hex: '#0B7B34' },
                        { label: 'Hijau Cerah', hex: '#00B140' },
                        { label: 'Biru Layar', hex: '#0047AB' },
                      ].map((c) => (
                        <button
                          key={c.hex}
                          type="button"
                          onClick={() =>
                            onUpdateClip(
                              activeChromaClip.id,
                              { chromaKey: { ...activeChromaClip.chromaKey, keyColor: c.hex, enabled: true } },
                              true
                            )
                          }
                          className="flex items-center gap-1.5 px-2 py-1 text-[10px] bg-[#0F1115] border border-[#2A2F3C] hover:border-[#495166] text-[#C8CFDE]"
                          title={c.label}
                        >
                          <span className="w-3 h-3 rounded-xs border border-white/20" style={{ backgroundColor: c.hex }} />
                          <span>{c.label.split(' ')[0]}</span>
                        </button>
                      ))}
                      <input
                        type="color"
                        value={activeChromaClip.chromaKey.keyColor}
                        onChange={(e) =>
                          onUpdateClip(
                            activeChromaClip.id,
                            { chromaKey: { ...activeChromaClip.chromaKey, keyColor: e.target.value, enabled: true } },
                            false
                          )
                        }
                        aria-label="Pilih warna chroma custom"
                        className="w-7 h-7 bg-transparent border border-[#2A2F3C] cursor-pointer"
                      />
                    </div>
                  </div>

                  <div className="space-y-3 pt-1">
                    <SliderRow
                      label="Sensitivitas (Similarity)"
                      value={activeChromaClip.chromaKey.similarity}
                      min={0}
                      max={100}
                      onChange={(v) =>
                        onUpdateClip(activeChromaClip.id, {
                          chromaKey: { ...activeChromaClip.chromaKey, similarity: v },
                        }, false)
                      }
                    />
                    <SliderRow
                      label="Kehalusan Tepi (Smoothness)"
                      value={activeChromaClip.chromaKey.smoothness}
                      min={0}
                      max={100}
                      onChange={(v) =>
                        onUpdateClip(activeChromaClip.id, {
                          chromaKey: { ...activeChromaClip.chromaKey, smoothness: v },
                        }, false)
                      }
                    />
                    <SliderRow
                      label="Reduksi Tumpahan (Spill)"
                      value={activeChromaClip.chromaKey.spill}
                      min={0}
                      max={100}
                      onChange={(v) =>
                        onUpdateClip(activeChromaClip.id, {
                          chromaKey: { ...activeChromaClip.chromaKey, spill: v },
                        }, false)
                      }
                    />
                  </div>

                  <div className="pt-3 border-t border-[#252A36] space-y-3">
                    <h4 className="text-[11px] font-medium text-[#9BA3B4]">Posisi & Skala Overlay</h4>
                    <SliderRow
                      label="Skala"
                      value={Math.round(activeChromaClip.chromaKey.scale * 100)}
                      min={25}
                      max={180}
                      unit="%"
                      onChange={(v) =>
                        onUpdateClip(activeChromaClip.id, {
                          chromaKey: { ...activeChromaClip.chromaKey, scale: v / 100 },
                        }, false)
                      }
                    />
                    <SliderRow
                      label="Posisi X"
                      value={activeChromaClip.chromaKey.posX}
                      min={-100}
                      max={100}
                      unit="%"
                      onChange={(v) =>
                        onUpdateClip(activeChromaClip.id, {
                          chromaKey: { ...activeChromaClip.chromaKey, posX: v },
                        }, false)
                      }
                    />
                    <SliderRow
                      label="Posisi Y"
                      value={activeChromaClip.chromaKey.posY}
                      min={-100}
                      max={100}
                      unit="%"
                      onChange={(v) =>
                        onUpdateClip(activeChromaClip.id, {
                          chromaKey: { ...activeChromaClip.chromaKey, posY: v },
                        }, false)
                      }
                    />
                    <SliderRow
                      label="Opasitas"
                      value={Math.round(activeChromaClip.chromaKey.opacity * 100)}
                      min={0}
                      max={100}
                      unit="%"
                      onChange={(v) =>
                        onUpdateClip(activeChromaClip.id, {
                          chromaKey: { ...activeChromaClip.chromaKey, opacity: v / 100 },
                        }, false)
                      }
                    />
                  </div>
                </div>
              )}
            </>
          )}

          {/* STABILIZATION TAB */}
          {activeTab === 'stabilize' && (
            <>
              {!activeVisualClip ? (
                <p className="text-xs text-[#8A92A3]">Pilih klip video atau gambar terlebih dahulu.</p>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-xs font-semibold text-white">Stabilisasi Video Otomatis</h3>
                      <p className="text-[11px] text-[#8A92A3] truncate">{activeVisualClip.name}</p>
                    </div>
                    <input
                      type="checkbox"
                      checked={activeVisualClip.stabilization.enabled}
                      onChange={(e) =>
                        onUpdateClip(
                          activeVisualClip.id,
                          {
                            stabilization: {
                              ...activeVisualClip.stabilization,
                              enabled: e.target.checked,
                            },
                          },
                          true
                        )
                      }
                      aria-label="Aktifkan stabilisasi video"
                      className="w-4 h-4 accent-[#E59F24] cursor-pointer"
                    />
                  </div>

                  <p className="text-[11px] text-[#8E96A8] leading-relaxed">
                    Meredam getaran kamera handheld dengan kompensasi gerak adaptif dan auto-crop tepi agar tidak muncul bingkai hitam.
                  </p>

                  <SliderRow
                    label="Kekuatan Stabilisasi"
                    value={activeVisualClip.stabilization.strength}
                    min={0}
                    max={100}
                    unit="%"
                    onChange={(v) =>
                      onUpdateClip(activeVisualClip.id, {
                        stabilization: { ...activeVisualClip.stabilization, strength: v },
                      }, false)
                    }
                  />
                  <SliderRow
                    label="Kehalusan Gerak"
                    value={activeVisualClip.stabilization.smoothness}
                    min={0}
                    max={100}
                    unit="%"
                    onChange={(v) =>
                      onUpdateClip(activeVisualClip.id, {
                        stabilization: { ...activeVisualClip.stabilization, smoothness: v },
                      }, false)
                    }
                  />

                  <div className="space-y-2.5 pt-2 border-t border-[#252A36]">
                    <label className="flex items-center justify-between text-xs text-[#C8CFDE] cursor-pointer">
                      <span>Auto-Crop Bebas Bingkai Hitam</span>
                      <input
                        type="checkbox"
                        checked={activeVisualClip.stabilization.autoCrop}
                        onChange={(e) =>
                          onUpdateClip(activeVisualClip.id, {
                            stabilization: { ...activeVisualClip.stabilization, autoCrop: e.target.checked },
                          }, true)
                        }
                        className="accent-[#E59F24]"
                      />
                    </label>
                    <label className="flex items-center justify-between text-xs text-[#C8CFDE] cursor-pointer">
                      <span>Simulasi Getaran Uji (Preview)</span>
                      <input
                        type="checkbox"
                        checked={activeVisualClip.stabilization.simulatedShakeDemo}
                        onChange={(e) =>
                          onUpdateClip(activeVisualClip.id, {
                            stabilization: {
                              ...activeVisualClip.stabilization,
                              simulatedShakeDemo: e.target.checked,
                            },
                          }, true)
                        }
                        className="accent-[#E59F24]"
                      />
                    </label>
                    <label className="flex items-center justify-between text-xs text-[#C8CFDE] cursor-pointer">
                      <span>Split Sebelum / Sesudah</span>
                      <input
                        type="checkbox"
                        checked={activeVisualClip.stabilization.compareSplit}
                        onChange={(e) =>
                          onUpdateClip(activeVisualClip.id, {
                            stabilization: {
                              ...activeVisualClip.stabilization,
                              compareSplit: e.target.checked,
                            },
                          }, true)
                        }
                        className="accent-[#E59F24]"
                      />
                    </label>
                  </div>
                </div>
              )}
            </>
          )}

          {/* AUDIO MULTIBAHASA & VOICEOVER TAB */}
          {activeTab === 'audio' && (
            <div className="space-y-5">
              {/* Selected Clip Volume & Speed Controls */}
              {selectedClip && (selectedClip.kind === 'audio' || selectedClip.kind === 'video') && (
                <div className="space-y-3 pb-4 border-b border-[#252A36]">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-white truncate">
                      Volume Klip: {selectedClip.name}
                    </h3>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onUpdateClip(selectedClip.id, { muted: !selectedClip.muted }, true)}
                        className={`px-1.5 py-1 text-[10px] border rounded transition-colors flex items-center gap-1 ${
                          selectedClip.muted
                            ? 'border-red-500/50 bg-red-500/15 text-red-300'
                            : 'border-[#2C3140] bg-[#191C24] text-[#C9D0DE] hover:text-white'
                        }`}
                        title={selectedClip.muted ? 'Nyalakan audio klip' : 'Bisukan klip'}
                      >
                        {selectedClip.muted ? (
                          <>
                            <VolumeX className="w-3 h-3" />
                            Bisu
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-3 h-3" />
                            Aktif
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateClip(selectedClip.id, { volume: 1, muted: false }, true)}
                        className="p-1 text-[#8A92A3] hover:text-white hover:bg-[#222632] rounded transition-colors"
                        title="Reset volume klip ke 100%"
                        aria-label="Reset volume klip ke 100%"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <SliderRow
                    label="Volume Klip"
                    value={selectedClip.muted ? 0 : Math.round(selectedClip.volume * 100)}
                    min={0}
                    max={200}
                    unit="%"
                    onChange={(v) => onUpdateClip(selectedClip.id, { volume: v / 100, muted: v <= 0 }, false)}
                  />
                  <SliderRow
                    label="Kecepatan"
                    value={selectedClip.speed}
                    min={0.5}
                    max={2.0}
                    step={0.1}
                    unit="x"
                    onChange={(v) => onUpdateClip(selectedClip.id, { speed: v }, false)}
                  />
                </div>
              )}

              {/* Track Volume Mixer */}
              <div className="space-y-2.5 pb-4 border-b border-[#252A36]">
                <h3 className="text-xs font-semibold text-white">Mixer Volume per Trek</h3>
                <div className="space-y-2">
                  {project.tracks
                    .filter((t) => t.type !== 'text')
                    .map((track) => {
                      const pct = track.muted ? 0 : Math.round(track.volume * 100);
                      return (
                        <div key={track.id} className="space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <button
                              type="button"
                              onClick={() => onUpdateTrack(track.id, { muted: !track.muted })}
                              className="flex items-center gap-1.5 text-left min-w-0 hover:text-white transition-colors"
                              title={track.muted ? `Nyalakan ${track.label}` : `Bisukan ${track.label}`}
                            >
                              {track.muted ? (
                                <VolumeX className="w-3 h-3 text-red-400 shrink-0" />
                              ) : (
                                <Volume2 className="w-3 h-3 shrink-0" style={{ color: track.color }} />
                              )}
                              <span
                                className="font-mono font-semibold text-[10px] shrink-0"
                                style={{ color: track.color }}
                              >
                                {track.shortLabel}
                              </span>
                              <span className="truncate text-[#C8CFDE]">{track.label}</span>
                            </button>
                            <span className="font-mono tabular-nums text-[10px] text-[#9BA3B4] shrink-0">
                              {pct}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={200}
                            step={5}
                            value={pct}
                            onChange={(e) => {
                              const next = Number(e.target.value);
                              onUpdateTrack(track.id, { volume: next / 100, muted: next <= 0 });
                            }}
                            className="studio-slider w-full"
                            aria-label={`Volume trek ${track.label}`}
                          />
                        </div>
                      );
                    })}
                </div>
              </div>

              {/* Live Microphone Voiceover Recorder */}
              <div className="space-y-3 pb-4 border-b border-[#252A36]">
                <h3 className="text-xs font-semibold text-white">Voiceover Langsung (Mikrofon)</h3>
                <p className="text-[11px] text-[#8E96A8]">
                  Rekam narasi langsung di dalam aplikasi. Hasil rekaman otomatis masuk ke trek A3 pada posisi playhead.
                </p>

                {/* Live level meter */}
                <div className="h-2 bg-[#0E1014] border border-[#252A36] overflow-hidden">
                  <div
                    className={`h-full transition-all duration-75 ${
                      micLevel > 80 ? 'bg-red-500' : isRecording ? 'bg-[#E59F24]' : 'bg-[#383F50]'
                    }`}
                    style={{ width: `${micLevel}%` }}
                  />
                </div>

                {!isRecording ? (
                  <button
                    type="button"
                    onClick={handleStartRecording}
                    className="w-full flex items-center justify-center gap-2 py-2.5 bg-[#E59F24] hover:bg-[#F0B03C] text-[#0C0D10] text-xs font-semibold transition-colors"
                  >
                    <Mic className="w-3.5 h-3.5" />
                    Mulai Rekam Voiceover
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStopRecording}
                    className="w-full flex items-center justify-center gap-2 py-2.5 bg-red-500 hover:bg-red-600 text-white text-xs font-semibold transition-colors"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    Hentikan · {formatShortTime(recSeconds)}
                  </button>
                )}

                {micError && <p className="text-[11px] text-red-400">{micError}</p>}
              </div>

              {/* Multilingual Audio Track & AI Dubbing */}
              <div className="space-y-3 pb-4 border-b border-[#252A36]">
                <div className="flex items-center gap-2">
                  <Globe className="w-3.5 h-3.5 text-[#A78BFA]" />
                  <h3 className="text-xs font-semibold text-white">Audio Multibahasa & Dubbing</h3>
                </div>

                <div>
                  <label className="block text-[11px] text-[#9BA3B4] mb-1">Pilih Bahasa Trek</label>
                  <select
                    value={ttsLang}
                    onChange={(e) => {
                      const code = e.target.value as LanguageCode;
                      setTtsLang(code);
                      const found = LANGUAGES.find((l) => l.code === code);
                      if (found) setTtsText(found.sampleText);
                    }}
                    className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2.5 py-2 outline-none focus:border-[#E59F24]"
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name} ({l.native})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-[#9BA3B4] mb-1">Karakter Suara</label>
                  <select
                    value={ttsVoice}
                    onChange={(e) => setTtsVoice(e.target.value)}
                    className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2.5 py-2 outline-none focus:border-[#E59F24]"
                  >
                    <option value="Kore">Kore — Hangat & Jelas</option>
                    <option value="Zephyr">Zephyr — Dokumenter Modern</option>
                    <option value="Puck">Puck — Energik</option>
                    <option value="Charon">Charon — Dalam & Sinematik</option>
                    <option value="Fenrir">Fenrir — Tegas</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-[#9BA3B4] mb-1">Naskah Narasi</label>
                  <textarea
                    rows={3}
                    value={ttsText}
                    onChange={(e) => setTtsText(e.target.value)}
                    className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white p-2.5 outline-none focus:border-[#E59F24] resize-none"
                    placeholder="Tulis narasi dalam bahasa pilihan..."
                  />
                </div>

                <button
                  type="button"
                  disabled={ttsLoading}
                  onClick={handleGenerateTts}
                  className="w-full flex items-center justify-center gap-2 py-2 bg-[#232735] hover:bg-[#2E3345] border border-[#3B4258] text-white text-xs font-medium transition-colors disabled:opacity-60"
                >
                  {ttsLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Membuat Audio {ttsLang.toUpperCase()}...
                    </>
                  ) : (
                    `Buat Dubbing (${ttsLang.toUpperCase()}) ke Trek A2`
                  )}
                </button>
                {ttsError && <p className="text-[11px] text-red-400">{ttsError}</p>}
              </div>
            </div>
          )}

          {/* TEXT OVERLAY TAB */}
          {activeTab === 'text' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-white">Teks & Judul Sinematik</h3>
                <button
                  type="button"
                  onClick={onAddTextClip}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#E59F24] text-[#0C0D10] hover:bg-[#F0B03C]"
                >
                  <Plus className="w-3 h-3" />
                  Tambah Judul
                </button>
              </div>

              {!activeTextClip?.textOverlay ? (
                <p className="text-xs text-[#8A92A3]">
                  Klik &quot;Tambah Judul&quot; untuk menambahkan lapisan teks pada trek T1.
                </p>
              ) : (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] text-[#9BA3B4] mb-1">Judul Utama</label>
                    <input
                      type="text"
                      value={activeTextClip.textOverlay.content}
                      onChange={(e) =>
                        onUpdateClip(activeTextClip.id, {
                          name: e.target.value || 'Judul',
                          textOverlay: { ...activeTextClip.textOverlay!, content: e.target.value },
                        }, false)
                      }
                      className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2.5 py-2 outline-none focus:border-[#E59F24]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#9BA3B4] mb-1">Subjudul</label>
                    <input
                      type="text"
                      value={activeTextClip.textOverlay.subtitle ?? ''}
                      onChange={(e) =>
                        onUpdateClip(activeTextClip.id, {
                          textOverlay: { ...activeTextClip.textOverlay!, subtitle: e.target.value },
                        }, false)
                      }
                      className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2.5 py-2 outline-none focus:border-[#E59F24]"
                    />
                  </div>
                  <SliderRow
                    label="Ukuran Font"
                    value={activeTextClip.textOverlay.fontSize}
                    min={20}
                    max={96}
                    unit="px"
                    onChange={(v) =>
                      onUpdateClip(activeTextClip.id, {
                        textOverlay: { ...activeTextClip.textOverlay!, fontSize: v },
                      }, false)
                    }
                  />
                  <SliderRow
                    label="Posisi Vertikal"
                    value={activeTextClip.textOverlay.posY}
                    min={12}
                    max={88}
                    unit="%"
                    onChange={(v) =>
                      onUpdateClip(activeTextClip.id, {
                        textOverlay: { ...activeTextClip.textOverlay!, posY: v },
                      }, false)
                    }
                  />
                  <SliderRow
                    label="Latar Scrim"
                    value={Math.round(activeTextClip.textOverlay.bgOpacity * 100)}
                    min={0}
                    max={85}
                    unit="%"
                    onChange={(v) =>
                      onUpdateClip(activeTextClip.id, {
                        textOverlay: { ...activeTextClip.textOverlay!, bgOpacity: v / 100 },
                      }, false)
                    }
                  />

                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div>
                      <label className="block text-[11px] text-[#9BA3B4] mb-1">Perataan</label>
                      <select
                        value={activeTextClip.textOverlay.align}
                        onChange={(e) =>
                          onUpdateClip(activeTextClip.id, {
                            textOverlay: {
                              ...activeTextClip.textOverlay!,
                              align: e.target.value as 'left' | 'center' | 'right',
                            },
                          }, true)
                        }
                        className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2 py-1.5"
                      >
                        <option value="left">Kiri</option>
                        <option value="center">Tengah</option>
                        <option value="right">Kanan</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#9BA3B4] mb-1">Animasi</label>
                      <select
                        value={activeTextClip.textOverlay.animation}
                        onChange={(e) =>
                          onUpdateClip(activeTextClip.id, {
                            textOverlay: {
                              ...activeTextClip.textOverlay!,
                              animation: e.target.value as 'none' | 'fade' | 'slide_up' | 'zoom',
                            },
                          }, true)
                        }
                        className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2 py-1.5"
                      >
                        <option value="none">Tanpa Animasi</option>
                        <option value="fade">Fade Halus</option>
                        <option value="slide_up">Slide Naik</option>
                        <option value="zoom">Zoom Masuk</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {/* Compact Upload Audio Popup */}
      {audioPopupOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
          onPointerDown={() => setAudioPopupOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="upload-audio-title"
            onPointerDown={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-[#14161B] border border-[#2C3140] shadow-2xl overflow-hidden"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#232732]">
              <div className="flex items-center gap-2">
                <Music2 className="w-4 h-4 text-[#A78BFA]" />
                <h2 id="upload-audio-title" className="text-sm font-semibold text-white">
                  Upload Audio
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setAudioPopupOpen(false)}
                aria-label="Tutup popup upload audio"
                className="p-1 text-[#8A92A3] hover:text-white hover:bg-[#222630] rounded transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-4 space-y-3.5">
              <input
                ref={audioFileInputRef}
                type="file"
                accept="audio/*"
                className="hidden"
                onChange={(e) => {
                  handlePickAudioFile(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                onClick={() => audioFileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  handlePickAudioFile(e.dataTransfer.files?.[0] ?? null);
                }}
                className="w-full py-4 px-3 bg-[#0E1014] hover:bg-[#191C24] border border-dashed border-[#383F52] flex flex-col items-center justify-center gap-1.5 text-center transition-colors"
              >
                <AudioLines className="w-5 h-5 text-[#A78BFA]" />
                {pendingAudioFile ? (
                  <>
                    <span className="text-xs font-medium text-white truncate max-w-full px-2">
                      {pendingAudioFile.name}
                    </span>
                    <span className="text-[10px] font-mono tabular-nums text-[#8A92A3]">
                      {(pendingAudioFile.size / (1024 * 1024)).toFixed(2)} MB · Klik untuk ganti
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-xs font-medium text-[#D8DCE6]">
                      Pilih atau seret file audio ke sini
                    </span>
                    <span className="text-[10px] text-[#7D8597]">
                      MP3, WAV, M4A, OGG, AAC, FLAC
                    </span>
                  </>
                )}
              </button>

              <div>
                <label className="block text-[11px] text-[#9BA3B4] mb-1">Nama Audio</label>
                <input
                  type="text"
                  value={audioNameInput}
                  onChange={(e) => setAudioNameInput(e.target.value)}
                  placeholder="Contoh: Backsound Sinematik"
                  className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2.5 py-2 outline-none focus:border-[#E59F24] placeholder:text-[#5F6677]"
                />
              </div>

              <div>
                <label className="block text-[11px] text-[#9BA3B4] mb-1">Trek Tujuan</label>
                <select
                  value={audioTargetTrack}
                  onChange={(e) =>
                    setAudioTargetTrack(e.target.value as 'audio' | 'multilingual' | 'voiceover')
                  }
                  className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2.5 py-2 outline-none focus:border-[#E59F24]"
                >
                  <option value="audio">A1 · Musik Sinematik</option>
                  <option value="multilingual">A2 · Audio Multibahasa</option>
                  <option value="voiceover">A3 · Voiceover Langsung</option>
                </select>
              </div>

              {audioTargetTrack === 'multilingual' && (
                <div>
                  <label className="block text-[11px] text-[#9BA3B4] mb-1">Bahasa Trek</label>
                  <select
                    value={audioLang}
                    onChange={(e) => setAudioLang(e.target.value as LanguageCode)}
                    className="w-full bg-[#0E1014] border border-[#2B303E] text-xs text-white px-2.5 py-2 outline-none focus:border-[#E59F24]"
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name} ({l.native})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <label className="flex items-center justify-between text-xs text-[#C8CFDE] cursor-pointer pt-0.5">
                <span>Langsung masukkan ke timeline</span>
                <input
                  type="checkbox"
                  checked={audioAddToTimeline}
                  onChange={(e) => setAudioAddToTimeline(e.target.checked)}
                  className="accent-[#E59F24]"
                />
              </label>

              {audioUploadError && (
                <p className="text-[11px] text-red-400">{audioUploadError}</p>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 px-4 py-3 bg-[#101216] border-t border-[#232732]">
              <button
                type="button"
                onClick={() => setAudioPopupOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-[#A2AAB8] hover:text-white hover:bg-[#1E222B] transition-colors"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={audioUploading || !pendingAudioFile}
                onClick={handleConfirmAudioUpload}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold bg-[#E59F24] hover:bg-[#F0B03C] disabled:opacity-45 text-[#0C0D10] transition-colors"
              >
                {audioUploading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Memproses...
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" />
                    Tambahkan Audio
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
