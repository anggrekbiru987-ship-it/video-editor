import type {
  ChromaKeySettings,
  ColorGrade,
  MediaAsset,
  ProjectState,
  TimelineClip,
  Track,
} from './types';
import { hexToRgb } from './utils';

export interface MediaCache {
  images: Map<string, HTMLImageElement>;
  videos: Map<string, HTMLVideoElement>;
  clipVideos?: Map<string, HTMLVideoElement>;
  lastFrames: Map<string, HTMLCanvasElement>;
}

export function createMediaCache(): MediaCache {
  return {
    images: new Map(),
    videos: new Map(),
    lastFrames: new Map(),
  };
}

export function pauseAllCachedVideos(cache: MediaCache): void {
  const pauseOne = (video: HTMLVideoElement) => {
    if (!video.paused) {
      try {
        video.pause();
      } catch {
        // ignore
      }
    }
  };
  cache.videos.forEach(pauseOne);
  cache.clipVideos?.forEach(pauseOne);
}

export function ensureAssetLoaded(
  asset: MediaAsset,
  cache: MediaCache,
  onMediaReady?: () => void
): HTMLImageElement | HTMLVideoElement | null {
  if (asset.kind === 'image') {
    let img = cache.images.get(asset.id);
    if (!img) {
      img = new Image();
      if (!asset.src.startsWith('blob:') && !asset.src.startsWith('data:')) {
        img.crossOrigin = 'anonymous';
      }
      if (onMediaReady) {
        img.onload = () => onMediaReady();
      }
      img.src = asset.src;
      cache.images.set(asset.id, img);
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }
  if (asset.kind === 'video') {
    let video = cache.videos.get(asset.id);
    if (!video) {
      video = document.createElement('video');
      if (!asset.src.startsWith('blob:') && !asset.src.startsWith('data:')) {
        video.crossOrigin = 'anonymous';
      }
      video.playsInline = true;
      video.muted = true;
      video.preload = 'auto';
      if (onMediaReady) {
        video.addEventListener('loadeddata', onMediaReady);
        video.addEventListener('seeked', onMediaReady);
      }
      video.src = asset.src;
      video.load();
      cache.videos.set(asset.id, video);
    }
    return video;
  }
  return null;
}

function saveLastFrame(cache: MediaCache, key: string, source: HTMLVideoElement) {
  if (source.readyState < 2 || !source.videoWidth || !source.videoHeight) return;
  let frame = cache.lastFrames.get(key);
  if (!frame) {
    frame = document.createElement('canvas');
    cache.lastFrames.set(key, frame);
  }
  // Keep reasonable resolution for cached fallback frame without hurting performance
  const maxW = 1280;
  const scale = Math.min(1, maxW / source.videoWidth);
  const fw = Math.max(1, Math.round(source.videoWidth * scale));
  const fh = Math.max(1, Math.round(source.videoHeight * scale));
  if (frame.width !== fw || frame.height !== fh) {
    frame.width = fw;
    frame.height = fh;
  }
  const fctx = frame.getContext('2d');
  if (fctx) {
    try {
      fctx.drawImage(source, 0, 0, fw, fh);
    } catch {
      // ignore transient decode error
    }
  }
}

function syncVideoElement(
  video: HTMLVideoElement,
  targetTime: number,
  speed: number,
  isPlaying: boolean,
  isExport: boolean
) {
  const hasFiniteDuration = Number.isFinite(video.duration) && video.duration > 0;
  if (!hasFiniteDuration && video.readyState < 1) return;
  const clampedTarget = hasFiniteDuration
    ? Math.min(Math.max(0, video.duration - 0.04), Math.max(0, targetTime))
    : Math.max(0, targetTime);
  const safeSpeed = Math.max(0.25, Math.min(4, speed));

  if (isPlaying) {
    if (Math.abs(video.playbackRate - safeSpeed) > 0.01) {
      video.playbackRate = safeSpeed;
    }
    const delta = clampedTarget - video.currentTime;
    const forwardLimit = isExport ? 0.35 : 0.45;
    const backwardLimit = isExport ? 0.35 : 0.65;
    // Never micro-seek backward during forward playback — prevents flickering/reversing frames
    if (hasFiniteDuration && !video.seeking && (delta > forwardLimit || delta < -backwardLimit)) {
      try {
        video.currentTime = clampedTarget;
      } catch {
        // ignore seek lock
      }
    }
    if (video.paused && (!hasFiniteDuration || clampedTarget < video.duration - 0.06)) {
      void video.play().catch(() => {
        // ignore autoplay interruption
      });
    }
  } else {
    if (!video.paused) {
      try {
        video.pause();
      } catch {
        // ignore
      }
    }
    const tolerance = isExport ? 0.03 : 0.05;
    if (hasFiniteDuration && !video.seeking && Math.abs(video.currentTime - clampedTarget) > tolerance) {
      try {
        video.currentTime = clampedTarget;
      } catch {
        // ignore seek lock
      }
    }
  }
}

export async function preloadAllVisualAssets(assets: MediaAsset[], cache: MediaCache): Promise<void> {
  await Promise.all(
    assets
      .filter((a) => a.kind === 'image' || a.kind === 'video')
      .map(
        (asset) =>
          new Promise<void>((resolve) => {
            if (asset.kind === 'image') {
              const existing = cache.images.get(asset.id);
              if (existing?.complete && existing.naturalWidth > 0) {
                resolve();
                return;
              }
              const img = existing ?? new Image();
              if (!asset.src.startsWith('blob:') && !asset.src.startsWith('data:')) {
                img.crossOrigin = 'anonymous';
              }
              img.onload = () => resolve();
              img.onerror = () => resolve();
              if (!existing) {
                img.src = asset.src;
                cache.images.set(asset.id, img);
              }
            } else {
              const existing = cache.videos.get(asset.id);
              if (existing && existing.readyState >= 2) {
                resolve();
                return;
              }
              const video = existing ?? document.createElement('video');
              if (!asset.src.startsWith('blob:') && !asset.src.startsWith('data:')) {
                video.crossOrigin = 'anonymous';
              }
              video.playsInline = true;
              video.muted = true;
              video.preload = 'auto';
              const done = () => {
                video.removeEventListener('loadeddata', done);
                video.removeEventListener('error', done);
                resolve();
              };
              video.addEventListener('loadeddata', done);
              video.addEventListener('error', done);
              if (!existing) {
                video.src = asset.src;
                video.load();
                cache.videos.set(asset.id, video);
              }
              setTimeout(done, 2500);
            }
          })
      )
  );
}

// Reusable scratch canvases to avoid per-frame allocations
let chromaScratch: HTMLCanvasElement | null = null;
let layerScratchA: HTMLCanvasElement | null = null;
let layerScratchB: HTMLCanvasElement | null = null;
let grainTile: HTMLCanvasElement | null = null;

function getScratch(kind: 'chroma' | 'a' | 'b', w: number, h: number): HTMLCanvasElement {
  let c = kind === 'chroma' ? chromaScratch : kind === 'a' ? layerScratchA : layerScratchB;
  if (!c) {
    c = document.createElement('canvas');
    if (kind === 'chroma') chromaScratch = c;
    else if (kind === 'a') layerScratchA = c;
    else layerScratchB = c;
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

function getGrainTile(): HTMLCanvasElement {
  if (!grainTile) {
    grainTile = document.createElement('canvas');
    grainTile.width = 160;
    grainTile.height = 160;
    const gctx = grainTile.getContext('2d');
    if (gctx) {
      const img = gctx.createImageData(160, 160);
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        const v = Math.floor(Math.random() * 255);
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
        d[i + 3] = 28;
      }
      gctx.putImageData(img, 0, 0);
    }
  }
  return grainTile;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  extraScale = 1,
  offsetX = 0,
  offsetY = 0
) {
  const sw =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
      ? source.naturalWidth
      : source.width;
  const sh =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
      ? source.naturalHeight
      : source.height;
  if (!sw || !sh) return;

  const sRatio = sw / sh;
  const dRatio = dw / dh;
  let drawW = dw;
  let drawH = dh;
  if (sRatio > dRatio) {
    drawH = dh;
    drawW = dh * sRatio;
  } else {
    drawW = dw;
    drawH = dw / sRatio;
  }
  drawW *= extraScale;
  drawH *= extraScale;

  const x = dx + (dw - drawW) / 2 + offsetX;
  const y = dy + (dh - drawH) / 2 + offsetY;
  ctx.drawImage(source, x, y, drawW, drawH);
}

function drawContain(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  w: number,
  h: number,
  chroma: ChromaKeySettings
) {
  const sw =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
      ? source.naturalWidth
      : source.width;
  const sh =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
      ? source.naturalHeight
      : source.height;
  if (!sw || !sh) return;

  const fitScale = Math.min(w / sw, h / sh) * chroma.scale;
  const dw = sw * fitScale;
  const dh = sh * fitScale;
  const x = (w - dw) / 2 + (chroma.posX / 100) * (w * 0.5);
  const y = (h - dh) / 2 + (chroma.posY / 100) * (h * 0.5);

  ctx.drawImage(source, x, y, dw, dh);
}

function toHexByte(v: number): string {
  return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
}

export function detectBorderBackgroundColor(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement
): string {
  const sw = 64;
  const sh = 64;
  const sample = document.createElement('canvas');
  sample.width = sw;
  sample.height = sh;
  const ctx = sample.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '#0B7B34';

  try {
    ctx.drawImage(source, 0, 0, sw, sh);
    const data = ctx.getImageData(0, 0, sw, sh).data;
    const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();

    const addPixel = (x: number, y: number, weight = 1) => {
      const idx = (y * sw + x) * 4;
      if (data[idx + 3] < 40) return;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      // Quantize into 16-level buckets to cluster slightly noisy/lit studio backdrops
      const key = `${r >> 4}-${g >> 4}-${b >> 4}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.count += weight;
        existing.r += r * weight;
        existing.g += g * weight;
        existing.b += b * weight;
      } else {
        buckets.set(key, { count: weight, r: r * weight, g: g * weight, b: b * weight });
      }
    };

    // Sample top, left, and right borders (weight corners more heavily)
    for (let x = 0; x < sw; x++) {
      const cornerWeight = x < 8 || x >= sw - 8 ? 3 : 1;
      addPixel(x, 0, cornerWeight);
      addPixel(x, 2, cornerWeight);
    }
    for (let y = 0; y < sh; y++) {
      const sideWeight = y < sh * 0.65 ? 2 : 1;
      addPixel(0, y, sideWeight);
      addPixel(sw - 1, y, sideWeight);
    }

    let best: { count: number; r: number; g: number; b: number } | null = null;
    buckets.forEach((entry) => {
      if (!best || entry.count > best.count) best = entry;
    });

    if (!best) return '#0B7B34';
    const picked = best as { count: number; r: number; g: number; b: number };
    return `#${toHexByte(picked.r / picked.count)}${toHexByte(picked.g / picked.count)}${toHexByte(
      picked.b / picked.count
    )}`.toUpperCase();
  } catch {
    return '#0B7B34';
  }
}

function drawCheckerboard(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const size = Math.max(12, Math.round(Math.min(w, h) / 28));
  ctx.fillStyle = '#15181F';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#20242E';
  for (let y = 0; y < h; y += size) {
    for (let x = ((y / size) % 2) * size; x < w; x += size * 2) {
      ctx.fillRect(x, y, size, size);
    }
  }
}

function applyChromaKeyToCanvas(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  chroma: ChromaKeySettings
): HTMLCanvasElement {
  const sw =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
      ? source.naturalWidth
      : source.width;
  const sh =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
      ? source.naturalHeight
      : source.height;
  // Cap chroma pixel-processing buffer for silky 60fps preview while remaining crisp in 4K
  const maxDim = 960;
  const scale = Math.min(1, maxDim / Math.max(sw || 1, sh || 1));
  const cw = Math.max(1, Math.round((sw || 640) * scale));
  const ch = Math.max(1, Math.round((sh || 360) * scale));

  const scratch = getScratch('chroma', cw, ch);
  const sctx = scratch.getContext('2d', { willReadFrequently: true });
  if (!sctx) return scratch;

  sctx.clearRect(0, 0, cw, ch);
  sctx.drawImage(source, 0, 0, cw, ch);

  if (!chroma.enabled) return scratch;

  const imgData = sctx.getImageData(0, 0, cw, ch);
  const d = imgData.data;
  const [kr, kg, kb] = hexToRgb(chroma.keyColor);

  // Convert key color to YCbCr-inspired chroma coordinates
  const kLuma = 0.299 * kr + 0.587 * kg + 0.114 * kb;
  const kCb = -0.168736 * kr - 0.331264 * kg + 0.5 * kb;
  const kCr = 0.5 * kr - 0.418688 * kg - 0.081312 * kb;
  const isChromaticKey = Math.hypot(kCb, kCr) > 18;

  const sim = isChromaticKey
    ? (chroma.similarity / 100) * 115 + 12
    : (chroma.similarity / 100) * 165 + 10;
  const smooth = Math.max(1, (chroma.smoothness / 100) * (isChromaticKey ? 75 : 65));
  const spillFactor = isChromaticKey ? chroma.spill / 100 : 0;
  const isGreenKey = isChromaticKey && kg > kr && kg > kb;
  const isBlueKey = isChromaticKey && kb > kr && kb > kg;

  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];

    let dist: number;
    if (isChromaticKey) {
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
      const chromaDist = Math.hypot(cb - kCb, cr - kCr);
      const rgbDist = Math.hypot(r - kr, g - kg, b - kb) * 0.35;
      dist = chromaDist * 0.8 + rgbDist * 0.2;
    } else {
      // Neutral/achromatic backdrop (white, black, gray studio background)
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const rgbDist = Math.hypot(r - kr, g - kg, b - kb);
      dist = rgbDist * 0.72 + Math.abs(luma - kLuma) * 0.28;
    }

    if (dist < sim) {
      d[i + 3] = 0;
    } else if (dist < sim + smooth) {
      const alpha = (dist - sim) / smooth;
      d[i + 3] = Math.round(alpha * 255);
      // Spill suppression on edge pixels
      if (spillFactor > 0) {
        if (isGreenKey) {
          const avg = (r + b) * 0.5;
          if (g > avg) d[i + 1] = Math.round(g - (g - avg) * spillFactor * 0.9);
        } else if (isBlueKey) {
          const avg = (r + g) * 0.5;
          if (b > avg) d[i + 2] = Math.round(b - (b - avg) * spillFactor * 0.9);
        }
      }
    } else if (spillFactor > 0.2) {
      if (isGreenKey) {
        const limit = Math.max(r, b);
        if (g > limit * 1.04) {
          d[i + 1] = Math.round(g - (g - limit) * spillFactor * 0.65);
        }
      } else if (isBlueKey) {
        const limit = Math.max(r, g);
        if (b > limit * 1.04) {
          d[i + 2] = Math.round(b - (b - limit) * spillFactor * 0.65);
        }
      }
    }
  }

  sctx.putImageData(imgData, 0, 0);
  return scratch;
}

export function buildCssFilter(grade: ColorGrade): string {
  const brightness = Math.max(0.4, 1 + grade.exposure * 0.012 + grade.highlights * 0.002 + grade.shadows * 0.0025);
  const contrast = Math.max(0.5, 1 + grade.contrast * 0.012);
  const sat = Math.max(0, 1 + (grade.saturation + grade.vibrance * 0.45) * 0.01);
  const sepia = grade.temperature > 0 ? Math.min(0.45, grade.temperature * 0.0065) : 0;
  const hueRotate = grade.temperature < 0 ? grade.temperature * 0.42 : 0;
  return `brightness(${brightness.toFixed(3)}) contrast(${contrast.toFixed(3)}) saturate(${sat.toFixed(3)}) sepia(${sepia.toFixed(3)}) hue-rotate(${hueRotate.toFixed(1)}deg)`;
}

function applyPostGradeOverlays(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  grade: ColorGrade,
  time: number
) {
  // Subtle temperature/tint wash
  if (Math.abs(grade.temperature) > 1 || Math.abs(grade.tint) > 1) {
    ctx.save();
    ctx.globalCompositeOperation = 'soft-light';
    if (grade.temperature > 0) {
      ctx.fillStyle = `rgba(255, 175, 95, ${Math.min(0.35, grade.temperature * 0.006)})`;
      ctx.fillRect(0, 0, w, h);
    } else if (grade.temperature < 0) {
      ctx.fillStyle = `rgba(90, 165, 255, ${Math.min(0.35, Math.abs(grade.temperature) * 0.006)})`;
      ctx.fillRect(0, 0, w, h);
    }
    if (grade.tint > 0) {
      ctx.fillStyle = `rgba(255, 100, 210, ${Math.min(0.24, grade.tint * 0.005)})`;
      ctx.fillRect(0, 0, w, h);
    } else if (grade.tint < 0) {
      ctx.fillStyle = `rgba(90, 220, 130, ${Math.min(0.24, Math.abs(grade.tint) * 0.005)})`;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }

  // Lift / Gain split toning approximation (real-time GPU-friendly)
  const hasLift = Math.abs(grade.liftR) + Math.abs(grade.liftG) + Math.abs(grade.liftB) > 1;
  if (hasLift) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const r = Math.max(0, Math.min(255, 16 + grade.liftR * 2.2));
    const g = Math.max(0, Math.min(255, 18 + grade.liftG * 2.2));
    const b = Math.max(0, Math.min(255, 22 + grade.liftB * 2.2));
    const mag = Math.min(0.26, (Math.abs(grade.liftR) + Math.abs(grade.liftG) + Math.abs(grade.liftB)) * 0.008);
    ctx.fillStyle = `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${mag.toFixed(3)})`;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  const hasGain = Math.abs(grade.gainR) + Math.abs(grade.gainG) + Math.abs(grade.gainB) > 1;
  if (hasGain) {
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    const r = Math.max(0, Math.min(255, 128 + grade.gainR * 4.5));
    const g = Math.max(0, Math.min(255, 128 + grade.gainG * 4.5));
    const b = Math.max(0, Math.min(255, 128 + grade.gainB * 4.5));
    const mag = Math.min(0.25, (Math.abs(grade.gainR) + Math.abs(grade.gainG) + Math.abs(grade.gainB)) * 0.008);
    ctx.fillStyle = `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${mag.toFixed(3)})`;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  // Shadows / Highlights tonal sculpting
  if (Math.abs(grade.shadows) > 2) {
    ctx.save();
    ctx.globalCompositeOperation = grade.shadows > 0 ? 'screen' : 'multiply';
    ctx.fillStyle = `rgba(${grade.shadows > 0 ? '40,42,48' : '22,22,26'}, ${Math.min(0.32, Math.abs(grade.shadows) * 0.005)})`;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  // Film Fade (lifted blacks)
  if (grade.fade > 0) {
    ctx.save();
    ctx.fillStyle = `rgba(22, 24, 28, ${Math.min(0.32, grade.fade * 0.0075)})`;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  // Sharpness subtle contrast micro-boost
  if (grade.sharpness > 2) {
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = `rgba(128, 128, 128, ${Math.min(0.18, grade.sharpness * 0.003)})`;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  // Vignette
  if (grade.vignette > 0) {
    ctx.save();
    const grad = ctx.createRadialGradient(
      w / 2,
      h / 2,
      Math.min(w, h) * 0.28,
      w / 2,
      h / 2,
      Math.hypot(w, h) * 0.56
    );
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, `rgba(0,0,0,${Math.min(0.85, grade.vignette * 0.011)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  // Film Grain
  if (grade.grain > 0) {
    ctx.save();
    ctx.globalAlpha = Math.min(0.55, grade.grain * 0.014);
    ctx.globalCompositeOperation = 'overlay';
    const tile = getGrainTile();
    const ox = Math.floor((time * 137) % 160);
    const oy = Math.floor((time * 93) % 160);
    const pat = ctx.createPattern(tile, 'repeat');
    if (pat) {
      ctx.translate(-ox, -oy);
      ctx.fillStyle = pat;
      ctx.fillRect(ox, oy, w, h);
    }
    ctx.restore();
  }
}

function getStabilizationTransform(clip: TimelineClip, localTime: number, w: number, h: number) {
  const stab = clip.stabilization;
  // Base subtle cinema drift on still images so playback feels alive
  const isDemoShake = stab.simulatedShakeDemo;
  const rawShakeX = isDemoShake
    ? (Math.sin(localTime * 15.3) * 0.018 + Math.sin(localTime * 27.1) * 0.009) * w
    : 0;
  const rawShakeY = isDemoShake
    ? (Math.cos(localTime * 12.7) * 0.014 + Math.cos(localTime * 23.4) * 0.008) * h
    : 0;

  if (!stab.enabled) {
    return { scale: 1, offsetX: rawShakeX, offsetY: rawShakeY };
  }

  const damp = 1 - Math.min(0.96, (stab.strength / 100) * 0.65 + (stab.smoothness / 100) * 0.31);
  const cropZoom = stab.autoCrop ? 1 + (stab.strength / 100) * 0.09 : 1;
  return {
    scale: cropZoom,
    offsetX: rawShakeX * damp,
    offsetY: rawShakeY * damp,
  };
}

function renderSingleClipToCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  clip: TimelineClip,
  asset: MediaAsset | undefined,
  cache: MediaCache,
  timelineTime: number,
  applyGrade: boolean,
  forceUnstabilized = false,
  options: RenderOptions = {},
  skipVideoSync = false
) {
  ctx.clearRect(0, 0, w, h);
  if (clip.chromaKey.enabled && !options.isExport) {
    drawCheckerboard(ctx, w, h);
  } else {
    ctx.fillStyle = clip.chromaKey.enabled ? '#000000' : '#07080A';
    ctx.fillRect(0, 0, w, h);
  }

  if (!asset) return;
  const dedicatedVideo = asset.kind === 'video' ? cache.clipVideos?.get(clip.id) : undefined;
  const source = dedicatedVideo ?? ensureAssetLoaded(asset, cache, options.onMediaReady);
  if (!source) return;
  const frameKey = dedicatedVideo ? clip.id : asset.id;

  const localTime = Math.max(0, timelineTime - clip.startTime);
  const progress = Math.min(1, Math.max(0, localTime / Math.max(0.01, clip.duration)));

  let drawable: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | null = source;

  if (source instanceof HTMLVideoElement) {
    if (!skipVideoSync && !options.skipVideoSync) {
      const target = clip.sourceOffset + localTime * clip.speed;
      syncVideoElement(
        source,
        target,
        clip.speed,
        Boolean(options.isPlaying),
        Boolean(options.isExport)
      );
    }
    if (options.isExport) {
      // During export, always read directly from live decoded <video> whenever available
      if (source.readyState >= 2 && source.videoWidth > 0) {
        if (!options.skipVideoSync) {
          saveLastFrame(cache, frameKey, source);
        }
        drawable = source;
      } else {
        drawable = cache.lastFrames.get(frameKey) ?? null;
      }
    } else if (source.readyState >= 2 && !source.seeking && source.videoWidth > 0) {
      saveLastFrame(cache, frameKey, source);
      drawable = source;
    } else {
      // Hold previous decoded frame while seeking/buffering so preview NEVER flashes black
      drawable = cache.lastFrames.get(frameKey) ?? (source.readyState >= 2 ? source : null);
    }
  }

  if (!drawable) return;

  const processed = clip.chromaKey.enabled
    ? applyChromaKeyToCanvas(drawable, clip.chromaKey)
    : drawable;

  // Subtle Ken Burns camera motion on image clips for cinematic video feel
  const kbScale = asset.kind === 'image' ? 1.02 + progress * 0.075 : 1;
  const kbPanX = asset.kind === 'image' ? (progress - 0.5) * w * 0.02 : 0;

  const stab = forceUnstabilized
    ? { scale: 1, offsetX: clip.stabilization.simulatedShakeDemo ? (Math.sin(localTime * 15.3) * 0.018 + Math.sin(localTime * 27.1) * 0.009) * w : 0, offsetY: clip.stabilization.simulatedShakeDemo ? (Math.cos(localTime * 12.7) * 0.014) * h : 0 }
    : getStabilizationTransform(clip, localTime, w, h);

  ctx.save();
  if (applyGrade) {
    ctx.filter = buildCssFilter(clip.colorGrade);
  }
  ctx.globalAlpha = clip.opacity * (clip.chromaKey.enabled ? clip.chromaKey.opacity : 1);
  if (clip.chromaKey.enabled && (clip.chromaKey.scale !== 1 || clip.chromaKey.posX !== 0 || clip.chromaKey.posY !== 0)) {
    drawContain(ctx, processed, w, h, clip.chromaKey);
  } else {
    drawCover(ctx, processed, 0, 0, w, h, kbScale * stab.scale, kbPanX + stab.offsetX, stab.offsetY);
  }
  ctx.restore();

  if (applyGrade && !clip.chromaKey.enabled) {
    applyPostGradeOverlays(ctx, w, h, clip.colorGrade, timelineTime);
  }
}

function renderTransition(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  fromCanvas: HTMLCanvasElement | null,
  toCanvas: HTMLCanvasElement,
  type: TimelineClip['transitionIn'],
  rawProgress: number
) {
  const p = easeInOutCubic(Math.max(0, Math.min(1, rawProgress)));
  ctx.save();
  ctx.fillStyle = '#050608';
  ctx.fillRect(0, 0, w, h);

  if (type === 'none' || p >= 1) {
    ctx.drawImage(toCanvas, 0, 0, w, h);
    ctx.restore();
    return;
  }

  switch (type) {
    case 'fade_black': {
      if (fromCanvas && rawProgress < 0.5) {
        ctx.globalAlpha = 1 - rawProgress * 2;
        ctx.drawImage(fromCanvas, 0, 0, w, h);
      } else if (!fromCanvas) {
        ctx.globalAlpha = p;
        ctx.drawImage(toCanvas, 0, 0, w, h);
      } else {
        ctx.globalAlpha = (rawProgress - 0.5) * 2;
        ctx.drawImage(toCanvas, 0, 0, w, h);
      }
      break;
    }

    case 'dissolve': {
      if (fromCanvas) {
        ctx.globalAlpha = 1;
        ctx.drawImage(fromCanvas, 0, 0, w, h);
      }
      ctx.globalAlpha = p;
      ctx.drawImage(toCanvas, 0, 0, w, h);
      break;
    }

    case 'wipe_left': {
      if (fromCanvas) ctx.drawImage(fromCanvas, 0, 0, w, h);
      ctx.beginPath();
      ctx.rect(w * (1 - p), 0, w * p, h);
      ctx.clip();
      ctx.drawImage(toCanvas, 0, 0, w, h);
      break;
    }

    case 'wipe_right': {
      if (fromCanvas) ctx.drawImage(fromCanvas, 0, 0, w, h);
      ctx.beginPath();
      ctx.rect(0, 0, w * p, h);
      ctx.clip();
      ctx.drawImage(toCanvas, 0, 0, w, h);
      break;
    }

    case 'zoom_in': {
      if (fromCanvas) {
        const sOut = 1 + p * 0.45;
        ctx.globalAlpha = 1 - p;
        ctx.drawImage(fromCanvas, -(w * (sOut - 1)) / 2, -(h * (sOut - 1)) / 2, w * sOut, h * sOut);
      }
      const sIn = 0.72 + p * 0.28;
      ctx.globalAlpha = p;
      ctx.drawImage(toCanvas, -(w * (sIn - 1)) / 2, -(h * (sIn - 1)) / 2, w * sIn, h * sIn);
      break;
    }

    case 'iris_circle': {
      if (fromCanvas) ctx.drawImage(fromCanvas, 0, 0, w, h);
      const maxR = Math.hypot(w, h) * 0.55;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, maxR * p, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(toCanvas, 0, 0, w, h);
      break;
    }

    case 'glitch': {
      const base = p < 0.5 && fromCanvas ? fromCanvas : toCanvas;
      const intensity = Math.sin(rawProgress * Math.PI);
      const slices = 10;
      const sh = h / slices;
      for (let i = 0; i < slices; i++) {
        const jx = (Math.sin(i * 19.7 + rawProgress * 50) * 0.5) * w * 0.08 * intensity;
        ctx.drawImage(base, 0, i * sh, w, sh, jx, i * sh, w, sh);
      }
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = 0.35 * intensity;
      ctx.drawImage(toCanvas, 18 * intensity, 0, w, h);
      ctx.drawImage(fromCanvas ?? toCanvas, -18 * intensity, 0, w, h);
      break;
    }

    case 'cube_3d': {
      // Simulated perspective 3D cube face rotation along Y axis
      const depth = Math.sin(p * Math.PI) * 0.16;
      if (fromCanvas) {
        const fw = w * (1 - p);
        const fh = h * (1 - depth * p);
        const fy = (h - fh) / 2;
        ctx.save();
        ctx.drawImage(fromCanvas, 0, 0, w, h, 0, fy, fw, fh);
        ctx.fillStyle = `rgba(0,0,0,${p * 0.65})`;
        ctx.fillRect(0, fy, fw, fh);
        ctx.restore();
      }
      const tw = w * p;
      const th = h * (1 - depth * (1 - p));
      const tx = w - tw;
      const ty = (h - th) / 2;
      ctx.save();
      ctx.drawImage(toCanvas, 0, 0, w, h, tx, ty, tw, th);
      ctx.fillStyle = `rgba(0,0,0,${(1 - p) * 0.65})`;
      ctx.fillRect(tx, ty, tw, th);
      ctx.restore();
      break;
    }

    case 'flip_3d': {
      // 180-degree Y-axis 3D card flip
      const scaleX = Math.abs(Math.cos(p * Math.PI));
      const showingTo = p >= 0.5;
      const src = showingTo ? toCanvas : fromCanvas ?? toCanvas;
      const persp = 1 - Math.sin(p * Math.PI) * 0.14;
      const dw = Math.max(1, w * scaleX);
      const dh = h * persp;
      const dx = (w - dw) / 2;
      const dy = (h - dh) / 2;
      ctx.drawImage(src, dx, dy, dw, dh);
      ctx.fillStyle = `rgba(0,0,0,${(1 - scaleX) * 0.55})`;
      ctx.fillRect(dx, dy, dw, dh);
      break;
    }

    case 'door_3d': {
      // Two swinging 3D doors revealing the incoming shot behind
      ctx.drawImage(toCanvas, 0, 0, w, h);
      if (fromCanvas) {
        const doorW = (w / 2) * (1 - p);
        const persp = Math.sin(p * Math.PI) * 0.1;
        const dh = h * (1 - persp);
        const dy = (h - dh) / 2;
        if (doorW > 1) {
          // Left door
          ctx.drawImage(fromCanvas, 0, 0, w / 2, h, 0, dy, doorW, dh);
          ctx.fillStyle = `rgba(0,0,0,${p * 0.5})`;
          ctx.fillRect(0, dy, doorW, dh);
          // Right door
          ctx.drawImage(fromCanvas, w / 2, 0, w / 2, h, w - doorW, dy, doorW, dh);
          ctx.fillStyle = `rgba(0,0,0,${p * 0.5})`;
          ctx.fillRect(w - doorW, dy, doorW, dh);
        }
      }
      break;
    }

    case 'perspective_zoom_3d': {
      // Incoming shot flies forward from deep Z-plane with subtle 3D tilt
      if (fromCanvas) {
        const outScale = 1 + p * 0.55;
        ctx.save();
        ctx.globalAlpha = 1 - p * 0.85;
        ctx.translate(w / 2, h / 2);
        ctx.rotate(-p * 0.06);
        ctx.drawImage(fromCanvas, (-w * outScale) / 2, (-h * outScale) / 2, w * outScale, h * outScale);
        ctx.restore();
      }
      const inScale = 0.45 + p * 0.55;
      ctx.save();
      ctx.globalAlpha = Math.min(1, p * 1.15);
      ctx.translate(w / 2, h / 2);
      ctx.rotate((1 - p) * 0.09);
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = 40 * (1 - p);
      ctx.drawImage(toCanvas, (-w * inScale) / 2, (-h * inScale) / 2, w * inScale, h * inScale);
      ctx.restore();
      break;
    }

    case 'tilt_slide_3d': {
      const slide = (1 - p) * w;
      if (fromCanvas) {
        ctx.save();
        ctx.translate(-p * w * 0.85, 0);
        ctx.transform(1, p * 0.08, 0, 1 - p * 0.08, 0, p * h * 0.04);
        ctx.globalAlpha = 1 - p * 0.4;
        ctx.drawImage(fromCanvas, 0, 0, w, h);
        ctx.restore();
      }
      ctx.save();
      ctx.translate(slide, 0);
      ctx.transform(1, -(1 - p) * 0.08, 0, 1 - (1 - p) * 0.08, 0, (1 - p) * h * 0.04);
      ctx.drawImage(toCanvas, 0, 0, w, h);
      ctx.restore();
      break;
    }
  }

  ctx.restore();
}

function renderTextOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  clip: TimelineClip,
  time: number
) {
  const txt = clip.textOverlay;
  if (!txt || !txt.content) return;

  const localT = time - clip.startTime;
  const scaleFactor = w / 1280;
  const fontSize = Math.round(txt.fontSize * scaleFactor);
  const subSize = Math.round(fontSize * 0.34);

  let alpha = clip.opacity;
  let offsetY = 0;
  let scale = 1;

  const animDur = 0.45;
  const outDur = 0.35;
  const inP = Math.min(1, Math.max(0, localT / animDur));
  const outP = Math.min(1, Math.max(0, (clip.duration - localT) / outDur));
  const fade = Math.min(inP, outP);

  if (txt.animation === 'fade') {
    alpha *= easeInOutCubic(fade);
  } else if (txt.animation === 'slide_up') {
    alpha *= easeInOutCubic(fade);
    offsetY = (1 - easeInOutCubic(inP)) * 36 * scaleFactor;
  } else if (txt.animation === 'zoom') {
    alpha *= easeInOutCubic(fade);
    scale = 0.9 + easeInOutCubic(inP) * 0.1;
  }

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  const centerY = (txt.posY / 100) * h + offsetY;
  const anchorX =
    txt.align === 'left' ? w * 0.06 : txt.align === 'right' ? w * 0.94 : w * 0.5;

  ctx.translate(anchorX, centerY);
  ctx.scale(scale, scale);
  ctx.textAlign = txt.align;
  ctx.textBaseline = 'middle';

  // Subtle backdrop scrim behind text for crisp 4.5:1+ contrast across frames
  ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
  const mainMetrics = ctx.measureText(txt.content);
  ctx.font = `500 ${subSize}px "Plus Jakarta Sans", sans-serif`;
  const subMetrics = txt.subtitle ? ctx.measureText(txt.subtitle) : { width: 0 };
  const boxW = Math.max(mainMetrics.width, subMetrics.width) + 40 * scaleFactor;
  const boxH = (fontSize + (txt.subtitle ? subSize + 14 * scaleFactor : 0)) + 26 * scaleFactor;
  const boxX =
    txt.align === 'left' ? -20 * scaleFactor : txt.align === 'right' ? -boxW + 20 * scaleFactor : -boxW / 2;

  if (txt.bgOpacity > 0.01) {
    ctx.fillStyle = `rgba(10, 12, 16, ${txt.bgOpacity})`;
    ctx.fillRect(boxX, -boxH / 2, boxW, boxH);
  }

  // Thin crisp accent bar only underneath title typography
  ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 12 * scaleFactor;
  ctx.shadowOffsetY = 2 * scaleFactor;
  ctx.fillStyle = txt.color;
  const titleY = txt.subtitle ? -subSize * 0.65 : 0;
  ctx.fillText(txt.content, 0, titleY);

  if (txt.subtitle) {
    ctx.font = `500 ${subSize}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillStyle = txt.accentColor;
    ctx.shadowBlur = 6 * scaleFactor;
    ctx.fillText(txt.subtitle, 0, fontSize * 0.52);
  }

  ctx.restore();
}

export interface RenderOptions {
  compareSplit?: number | null; // 0..1 when Before/After color comparison is enabled
  showGuides?: boolean;
  isExport?: boolean;
  isPlaying?: boolean;
  skipVideoSync?: boolean;
  onMediaReady?: () => void;
}

export function renderFrame(
  ctx: CanvasRenderingContext2D,
  project: ProjectState,
  time: number,
  cache: MediaCache,
  options: RenderOptions = {}
) {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;

  ctx.save();
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#07080A';
  ctx.fillRect(0, 0, w, h);

  const assetMap = new Map(project.assets.map((a) => [a.id, a]));
  const trackMap = new Map<string, Track>(project.tracks.map((t) => [t.id, t]));

  // 1. Render V1 (Main Video Track)
  const v1Track = project.tracks.find((t) => t.type === 'video');
  const v1Visible = v1Track?.visible !== false;
  const v1Clips = v1Visible
    ? project.clips
        .filter((c) => c.trackId === v1Track?.id)
        .sort((a, b) => a.startTime - b.startTime)
    : [];

  const activeV1 = v1Clips.find((c) => time >= c.startTime && time < c.startTime + c.duration);

  const activeAssetIds = new Set<string>();

  if (activeV1) {
    if (activeV1.assetId) activeAssetIds.add(activeV1.assetId);
    const asset = activeV1.assetId ? assetMap.get(activeV1.assetId) : undefined;
    const localT = time - activeV1.startTime;
    const transDur = Math.min(activeV1.transitionDuration, activeV1.duration * 0.8);
    const inTransition = activeV1.transitionIn !== 'none' && localT < transDur && transDur > 0.01;

    if (inTransition) {
      const toCanvas = getScratch('a', w, h);
      const toCtx = toCanvas.getContext('2d');
      if (toCtx) {
        renderSingleClipToCanvas(toCtx, w, h, activeV1, asset, cache, time, true, false, options, false);
      }
      // Find immediately preceding clip on V1 for seamless transitions
      const idx = v1Clips.indexOf(activeV1);
      const prevClip = idx > 0 ? v1Clips[idx - 1] : undefined;
      let fromCanvas: HTMLCanvasElement | null = null;
      if (prevClip && prevClip.assetId) {
        const prevAsset = assetMap.get(prevClip.assetId);
        fromCanvas = getScratch('b', w, h);
        const fromCtx = fromCanvas.getContext('2d');
        if (fromCtx) {
          // Use cached last frame of previous clip only if both clips share the exact same <video> element
          const shareVideoEl = !cache.clipVideos && prevClip.assetId === activeV1.assetId;
          renderSingleClipToCanvas(
            fromCtx,
            w,
            h,
            prevClip,
            prevAsset,
            cache,
            prevClip.startTime + prevClip.duration - 0.01,
            true,
            false,
            options,
            shareVideoEl
          );
        }
      }
      renderTransition(ctx, w, h, fromCanvas, toCanvas, activeV1.transitionIn, localT / transDur);
    } else {
      // Fast path: draw directly onto target canvas (skips redundant full-frame 1080p/4K blit!)
      renderSingleClipToCanvas(ctx, w, h, activeV1, asset, cache, time, true, false, options, false);
    }

    // Optional Color Grading Before/After Split Comparison (preview only)
    if (!options.isExport && typeof options.compareSplit === 'number' && options.compareSplit > 0.01) {
      const splitX = Math.round(w * options.compareSplit);
      const origCanvas = getScratch('b', w, h);
      const origCtx = origCanvas.getContext('2d');
      if (origCtx) {
        renderSingleClipToCanvas(origCtx, w, h, activeV1, asset, cache, time, false, false, options, true);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitX, h);
        ctx.clip();
        ctx.drawImage(origCanvas, 0, 0, w, h);
        ctx.restore();
      }
      ctx.save();
      ctx.strokeStyle = '#E59F24';
      ctx.lineWidth = Math.max(2, Math.round(w / 640));
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, h);
      ctx.stroke();

      // Subtle labels on preview comparison
      const fontSize = Math.max(12, Math.round(w / 85));
      ctx.font = `600 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = 'rgba(12,13,16,0.72)';
      ctx.fillRect(14, 14, fontSize * 5.2, fontSize * 1.9);
      ctx.fillRect(w - fontSize * 5.8 - 14, 14, fontSize * 5.8, fontSize * 1.9);
      ctx.fillStyle = '#E6E8EE';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText('Sebelum', 24, 14 + fontSize * 0.95);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#E59F24';
      ctx.fillText('Sesudah', w - 24, 14 + fontSize * 0.95);
      ctx.restore();
    }

    // Optional Stabilization Split Comparison (preview only)
    if (!options.isExport && activeV1.stabilization.compareSplit && activeV1.stabilization.enabled) {
      const splitX = Math.round(w * 0.5);
      const rawCanvas = getScratch('b', w, h);
      const rawCtx = rawCanvas.getContext('2d');
      if (rawCtx) {
        renderSingleClipToCanvas(rawCtx, w, h, activeV1, asset, cache, time, true, true, options, true);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitX, h);
        ctx.clip();
        ctx.drawImage(rawCanvas, 0, 0, w, h);
        ctx.restore();
      }
      ctx.save();
      ctx.strokeStyle = '#3B82F6';
      ctx.lineWidth = Math.max(2, Math.round(w / 640));
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, h);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2. Render V2 Overlay / Chroma Key Track
  const v2Clips = project.clips.filter((c) => {
    const t = trackMap.get(c.trackId);
    return t?.type === 'overlay' && t.visible && time >= c.startTime && time < c.startTime + c.duration;
  });

  for (const ov of v2Clips) {
    if (ov.assetId) activeAssetIds.add(ov.assetId);
    const asset = ov.assetId ? assetMap.get(ov.assetId) : undefined;
    if (!asset) continue;
    const dedicatedVideo = asset.kind === 'video' ? cache.clipVideos?.get(ov.id) : undefined;
    const source = dedicatedVideo ?? ensureAssetLoaded(asset, cache, options.onMediaReady);
    if (!source) continue;
    const ovFrameKey = dedicatedVideo ? ov.id : asset.id;

    let ovDrawable: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | null = source;
    if (source instanceof HTMLVideoElement) {
      if (!options.skipVideoSync) {
        const target = ov.sourceOffset + (time - ov.startTime) * ov.speed;
        syncVideoElement(source, target, ov.speed, Boolean(options.isPlaying), Boolean(options.isExport));
      }
      if (options.isExport) {
        if (source.readyState >= 2 && source.videoWidth > 0) {
          if (!options.skipVideoSync) {
            saveLastFrame(cache, ovFrameKey, source);
          }
          ovDrawable = source;
        } else {
          ovDrawable = cache.lastFrames.get(ovFrameKey) ?? null;
        }
      } else if (source.readyState >= 2 && !source.seeking && source.videoWidth > 0) {
        saveLastFrame(cache, ovFrameKey, source);
        ovDrawable = source;
      } else {
        ovDrawable = cache.lastFrames.get(ovFrameKey) ?? (source.readyState >= 2 ? source : null);
      }
    }
    if (!ovDrawable) continue;

    const keyed = ov.chromaKey.enabled ? applyChromaKeyToCanvas(ovDrawable, ov.chromaKey) : ovDrawable;
    ctx.save();
    const localT = time - ov.startTime;
    const fadeIn = Math.min(1, localT / Math.max(0.01, ov.transitionDuration));
    const fadeOut = Math.min(1, (ov.duration - localT) / Math.max(0.01, ov.transitionDuration * 0.8));
    ctx.globalAlpha = ov.opacity * ov.chromaKey.opacity * Math.min(fadeIn, fadeOut);
    ctx.filter = buildCssFilter(ov.colorGrade);
    drawContain(ctx, keyed, w, h, ov.chromaKey);
    ctx.restore();
  }

  // Pause any cached videos that are no longer active on this frame
  if (options.isPlaying && !options.skipVideoSync) {
    cache.videos.forEach((vid, id) => {
      if (!activeAssetIds.has(id) && !vid.paused) {
        try {
          vid.pause();
        } catch {
          // ignore
        }
      }
    });
  }

  // 3. Render T1 Text Overlay Track
  const textClips = project.clips.filter((c) => {
    const t = trackMap.get(c.trackId);
    return t?.type === 'text' && t.visible && time >= c.startTime && time < c.startTime + c.duration;
  });

  for (const tc of textClips) {
    renderTextOverlay(ctx, w, h, tc, time);
  }

  // 4. Optional Rule-of-Thirds guides (preview only, NEVER exported)
  if (!options.isExport && options.showGuides) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w / 3, 0); ctx.lineTo(w / 3, h);
    ctx.moveTo((w * 2) / 3, 0); ctx.lineTo((w * 2) / 3, h);
    ctx.moveTo(0, h / 3); ctx.lineTo(w, h / 3);
    ctx.moveTo(0, (h * 2) / 3); ctx.lineTo(w, (h * 2) / 3);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

export interface HistogramData {
  r: number[];
  g: number[];
  b: number[];
  luma: number[];
}

export function computeHistogram(canvas: HTMLCanvasElement): HistogramData {
  const bins = 32;
  const r = new Array(bins).fill(0);
  const g = new Array(bins).fill(0);
  const b = new Array(bins).fill(0);
  const luma = new Array(bins).fill(0);

  const sampleW = 128;
  const sampleH = 72;
  const temp = document.createElement('canvas');
  temp.width = sampleW;
  temp.height = sampleH;
  const tctx = temp.getContext('2d', { willReadFrequently: true });
  if (!tctx) return { r, g, b, luma };

  try {
    tctx.drawImage(canvas, 0, 0, sampleW, sampleH);
    const data = tctx.getImageData(0, 0, sampleW, sampleH).data;
    for (let i = 0; i < data.length; i += 4) {
      const rv = data[i];
      const gv = data[i + 1];
      const bv = data[i + 2];
      const lv = Math.round(0.299 * rv + 0.587 * gv + 0.114 * bv);
      r[Math.min(bins - 1, Math.floor(rv / 8))]++;
      g[Math.min(bins - 1, Math.floor(gv / 8))]++;
      b[Math.min(bins - 1, Math.floor(bv / 8))]++;
      luma[Math.min(bins - 1, Math.floor(lv / 8))]++;
    }
    const maxVal = Math.max(1, ...luma);
    for (let i = 0; i < bins; i++) {
      r[i] = Math.min(1, r[i] / maxVal);
      g[i] = Math.min(1, g[i] / maxVal);
      b[i] = Math.min(1, b[i] / maxVal);
      luma[i] = Math.min(1, luma[i] / maxVal);
    }
  } catch {
    // Ignore CORS errors if any
  }
  return { r, g, b, luma };
}
