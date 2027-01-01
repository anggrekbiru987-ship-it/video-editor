import type { LanguageCode, ProjectState } from './types';

interface ActiveSource {
  stop: () => void;
}

/**
 * Web Audio playback & export mixer.
 * Plays real audio/video clips, recorded voiceover blobs, generated multilingual TTS clips,
 * and an optional subtle warm ambient pad for the default project soundtrack.
 */
export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private activeNodes: ActiveSource[] = [];
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private playbackToken = 0;
  private currentMasterVolume = 1;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.currentMasterVolume;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public getExportStream(): MediaStream {
    const ctx = this.ensureContext();
    if (!this.streamDest) {
      this.streamDest = ctx.createMediaStreamDestination();
      this.masterGain?.connect(this.streamDest);
    }
    return this.streamDest.stream;
  }

  public setMasterVolume(vol: number) {
    const safe = Math.max(0, Math.min(1.5, vol));
    this.currentMasterVolume = safe;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(safe, this.ctx.currentTime);
    }
  }

  private async loadBuffer(src: string): Promise<AudioBuffer | null> {
    const cached = this.bufferCache.get(src);
    if (cached) return cached;
    try {
      const ctx = this.ensureContext();
      const resp = await fetch(src);
      if (!resp.ok) return null;
      const ab = await resp.arrayBuffer();
      const decoded = await ctx.decodeAudioData(ab.slice(0));
      this.bufferCache.set(src, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  public stopAll() {
    this.playbackToken += 1;
    for (const node of this.activeNodes) {
      try {
        node.stop();
      } catch {
        // ignore already stopped
      }
    }
    this.activeNodes = [];
  }

  public async startPlayback(
    project: ProjectState,
    fromTime: number,
    options?: { exportLanguage?: LanguageCode | 'all' | 'mute'; forExport?: boolean }
  ) {
    this.stopAll();
    if (options?.exportLanguage === 'mute') return;

    const token = this.playbackToken;
    const ctx = this.ensureContext();
    const outNode: AudioNode = options?.forExport
      ? (() => {
          this.getExportStream();
          return this.streamDest!;
        })()
      : this.masterGain!;

    const safeFrom = Math.max(0, Number.isFinite(fromTime) ? fromTime : 0);
    const assetMap = new Map(project.assets.map((a) => [a.id, a]));
    const trackMap = new Map(project.tracks.map((t) => [t.id, t]));

    // Collect eligible clips first
    const eligible = project.clips.filter((clip) => {
      const track = trackMap.get(clip.trackId);
      if (!track || track.muted || clip.muted || clip.volume <= 0.001) return false;
      if (clip.kind === 'text' || clip.kind === 'image') return false;
      if (track.type === 'multilingual') {
        const targetLang =
          options?.exportLanguage && options.exportLanguage !== 'all'
            ? options.exportLanguage
            : project.activeLanguage;
        if (clip.language && clip.language !== targetLang) return false;
      }
      const clipEnd = clip.startTime + clip.duration;
      return clipEnd > safeFrom && clip.duration > 0.02;
    });

    // Preload any uncached AudioBuffers only when needed — if already cached, schedule SYNCHRONOUSLY with zero await delay!
    const uniqueSrcs = Array.from(
      new Set(
        eligible
          .filter((c) => !c.ambientTone && c.assetId)
          .map((c) => assetMap.get(c.assetId!))
          .filter((a): a is NonNullable<typeof a> => Boolean(a && (a.kind === 'audio' || a.kind === 'video')))
          .map((a) => a.src)
      )
    );

    const missingSrcs = uniqueSrcs.filter((src) => !this.bufferCache.has(src));
    if (missingSrcs.length > 0) {
      await Promise.all(missingSrcs.map((src) => this.loadBuffer(src)));
      // Abort if another seek, stop, split, or play happened while decoding
      if (token !== this.playbackToken) return;
    }

    const loadedBuffers = new Map<string, AudioBuffer>();
    for (const src of uniqueSrcs) {
      const buf = this.bufferCache.get(src);
      if (buf) loadedBuffers.set(src, buf);
    }

    const now = ctx.currentTime + 0.005;

    for (const clip of eligible) {
      const track = trackMap.get(clip.trackId)!;
      const delay = Math.max(0, clip.startTime - safeFrom);
      const offsetIntoClip = Math.max(0, safeFrom - clip.startTime);
      const remaining = clip.duration - offsetIntoClip;
      if (remaining <= 0.02) continue;

      const gainVal = Math.max(0.001, Math.min(2, clip.volume * track.volume));

      // Subtle warm ambient cinema chord bed for default demo clip
      if (clip.ambientTone) {
        const gain = ctx.createGain();
        const peak = Math.max(0.001, gainVal * 0.09);
        const startAt = Math.max(ctx.currentTime + 0.005, now + delay);
        const endAt = startAt + Math.max(0.05, remaining);
        const fadeInEnd = Math.min(endAt - 0.01, startAt + Math.min(0.25, remaining * 0.25));
        const fadeOutStart = Math.max(fadeInEnd, endAt - Math.min(0.4, remaining * 0.25));

        try {
          gain.gain.setValueAtTime(0.0001, startAt);
          gain.gain.linearRampToValueAtTime(peak, fadeInEnd);
          gain.gain.setValueAtTime(peak, fadeOutStart);
          gain.gain.linearRampToValueAtTime(0.0001, endAt);
        } catch {
          gain.gain.value = peak;
        }

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 520;
        filter.connect(gain);
        gain.connect(outNode);

        const freqs = [146.83, 220.0, 261.63, 329.63];
        const oscs = freqs.map((f, idx) => {
          const osc = ctx.createOscillator();
          osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
          osc.frequency.value = f;
          osc.detune.value = (idx - 1.5) * 4;
          osc.connect(filter);
          osc.start(startAt);
          osc.stop(endAt + 0.05);
          return osc;
        });

        this.activeNodes.push({
          stop: () => {
            oscs.forEach((o) => {
              try {
                o.stop();
                o.disconnect();
              } catch {
                // ignore
              }
            });
            try {
              filter.disconnect();
              gain.disconnect();
            } catch {
              // ignore
            }
          },
        });
        continue;
      }

      const asset = clip.assetId ? assetMap.get(clip.assetId) : undefined;
      if (!asset) continue;
      const buffer = loadedBuffers.get(asset.src);
      if (!buffer || buffer.duration <= 0.02) continue;

      const speed = Math.max(0.25, Math.min(4, Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1));
      const baseOffset = Number.isFinite(clip.sourceOffset) && clip.sourceOffset >= 0 ? clip.sourceOffset : 0;
      const rawOffset = baseOffset + offsetIntoClip * speed;
      // If the split segment points past the actual audio file length, skip cleanly instead of erroring
      if (rawOffset >= buffer.duration - 0.01) continue;

      const maxSourceDur = buffer.duration - rawOffset;
      const playSourceDur = Math.min(remaining * speed, maxSourceDur);
      if (!Number.isFinite(playSourceDur) || playSourceDur <= 0.02) continue;

      const playTimelineDur = playSourceDur / speed;
      const startAt = Math.max(ctx.currentTime + 0.005, now + delay);
      const endAt = startAt + playTimelineDur;

      const srcNode = ctx.createBufferSource();
      srcNode.buffer = buffer;
      srcNode.playbackRate.value = speed;

      // Tiny anti-click envelope so split cuts sound seamless
      const gain = ctx.createGain();
      try {
        const fade = Math.min(0.006, playTimelineDur * 0.25);
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.linearRampToValueAtTime(gainVal, startAt + fade);
        if (endAt - fade > startAt + fade) {
          gain.gain.setValueAtTime(gainVal, endAt - fade);
        }
        gain.gain.linearRampToValueAtTime(0.0001, endAt);
      } catch {
        gain.gain.value = gainVal;
      }

      srcNode.connect(gain);
      gain.connect(outNode);

      try {
        srcNode.start(startAt, rawOffset, playSourceDur);
        this.activeNodes.push({
          stop: () => {
            try {
              srcNode.stop();
              srcNode.disconnect();
              gain.disconnect();
            } catch {
              // ignore
            }
          },
        });
      } catch {
        try {
          srcNode.disconnect();
          gain.disconnect();
        } catch {
          // ignore
        }
      }
    }
  }

  public dispose() {
    this.stopAll();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
