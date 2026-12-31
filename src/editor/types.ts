export type MediaKind = 'video' | 'image' | 'audio';

export type TrackType = 'video' | 'overlay' | 'text' | 'audio' | 'multilingual' | 'voiceover';

export type TransitionType =
  | 'none'
  | 'fade_black'
  | 'dissolve'
  | 'wipe_left'
  | 'wipe_right'
  | 'zoom_in'
  | 'iris_circle'
  | 'glitch'
  | 'cube_3d'
  | 'flip_3d'
  | 'door_3d'
  | 'perspective_zoom_3d'
  | 'tilt_slide_3d';

export type LanguageCode = 'id' | 'en' | 'ja' | 'ko' | 'es' | 'fr' | 'zh' | 'ar';

export type AspectRatioKey = '16:9' | '9:16' | '1:1' | '21:9';

export type ResolutionKey = '720p' | '1080p' | '1440p' | '4k';

export type FrameRateKey = 24 | 30 | 60;

export type ExportFormatKey = 'webm' | 'mp4';

export type InspectorTab =
  | 'media'
  | 'color'
  | 'transitions'
  | 'chroma'
  | 'stabilize'
  | 'audio'
  | 'text';

export interface ColorGrade {
  exposure: number; // -45 to 45
  contrast: number; // -45 to 55
  highlights: number; // -60 to 60
  shadows: number; // -60 to 60
  saturation: number; // -100 to 65
  vibrance: number; // -45 to 55
  temperature: number; // -50 to 50
  tint: number; // -40 to 40
  fade: number; // 0 to 40
  vignette: number; // 0 to 75
  grain: number; // 0 to 40
  sharpness: number; // 0 to 60
  liftR: number; // -25 to 25
  liftG: number;
  liftB: number;
  gainR: number; // -25 to 25
  gainG: number;
  gainB: number;
  presetId: string;
}

export interface ChromaKeySettings {
  enabled: boolean;
  keyColor: string; // hex color e.g. #097D36
  similarity: number; // 0 to 100
  smoothness: number; // 0 to 100
  spill: number; // 0 to 100
  scale: number; // 0.25 to 2
  posX: number; // -100 to 100 (percent offset)
  posY: number; // -100 to 100
  opacity: number; // 0 to 1
}

export interface StabilizationSettings {
  enabled: boolean;
  strength: number; // 0 to 100
  smoothness: number; // 0 to 100
  autoCrop: boolean;
  simulatedShakeDemo: boolean; // Allows previewing shake vs stabilized on still/smooth clips
  compareSplit: boolean;
}

export interface TextOverlaySettings {
  content: string;
  subtitle?: string;
  fontSize: number;
  color: string;
  accentColor: string;
  bgOpacity: number;
  align: 'left' | 'center' | 'right';
  posY: number; // 10 to 90 (%)
  animation: 'none' | 'fade' | 'slide_up' | 'zoom';
}

export interface MediaAsset {
  id: string;
  name: string;
  kind: MediaKind;
  src: string;
  duration: number; // seconds
  width?: number;
  height?: number;
  thumbnail?: string;
  isChromaSample?: boolean;
  language?: LanguageCode;
  waveform?: number[];
}

export interface TimelineClip {
  id: string;
  trackId: string;
  assetId?: string;
  name: string;
  kind: MediaKind | 'text';
  startTime: number; // seconds on timeline
  duration: number; // visible duration on timeline
  sourceOffset: number; // trim in-point inside source asset
  speed: number; // 0.25 to 4
  volume: number; // 0 to 2
  muted?: boolean;
  opacity: number; // 0 to 1
  language?: LanguageCode;
  transitionIn: TransitionType;
  transitionDuration: number; // seconds
  colorGrade: ColorGrade;
  chromaKey: ChromaKeySettings;
  stabilization: StabilizationSettings;
  textOverlay?: TextOverlaySettings;
  waveform?: number[];
  ambientTone?: boolean; // Optional subtle synth music bed for default project
}

export interface Track {
  id: string;
  label: string;
  shortLabel: string;
  type: TrackType;
  color: string;
  muted: boolean;
  visible: boolean;
  locked: boolean;
  volume: number;
  height: number;
}

export interface ProjectState {
  name: string;
  aspectRatio: AspectRatioKey;
  fps: FrameRateKey;
  activeLanguage: LanguageCode;
  tracks: Track[];
  clips: TimelineClip[];
  assets: MediaAsset[];
}

export interface ExportSettings {
  resolution: ResolutionKey;
  aspectRatio: AspectRatioKey;
  fps: FrameRateKey;
  bitrateMbps: number;
  format: ExportFormatKey;
  audioLanguage: LanguageCode | 'all' | 'mute';
  fileName: string;
}

export interface AiColorResponse {
  grade: Omit<ColorGrade, 'presetId'>;
  presetName: string;
  analysis: string;
}
