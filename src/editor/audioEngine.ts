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

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1;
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
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(Math.max(0, Math.min(1.5, vol)), this.ctx.currentTime);
    }
  }

  private async loadBuffer(src: string): Promise<AudioBuffer | null> {
    if (this.bufferCache.has(src)) return this.bufferCache.get(src)!;
    try {
      const ctx = this.ensureContext();
      const resp = await fetch(src);
      const ab = await resp.arrayBuffer();
      const decoded = await ctx.decodeAudioData(ab);
      this.bufferCache.set(src, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  public stopAll() {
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

    const ctx = this.ensureContext();
    const outNode: AudioNode = options?.forExport
      ? (() => {
          this.getExportStream();
          return this.streamDest!;
        })()
      : this.masterGain!;

    const now = ctx.currentTime;
    const assetMap = new Map(project.assets.map((a) => [a.id, a]));
    const trackMap = new Map(project.tracks.map((t) => [t.id, t]));

    for (const clip of project.clips) {
      const track = trackMap.get(clip.trackId);
      if (!track || track.muted || clip.muted || clip.volume <= 0.001) continue;
      if (clip.kind === 'text' || clip.kind === 'image') continue;

      // Filter multilingual audio track by active/export language
      if (track.type === 'multilingual') {
        const targetLang = options?.exportLanguage && options.exportLanguage !== 'all'
          ? options.exportLanguage
          : project.activeLanguage;
        if (clip.language && clip.language !== targetLang) continue;
      }

      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= fromTime) continue;

      const delay = Math.max(0, clip.startTime - fromTime);
      const offsetIntoClip = Math.max(0, fromTime - clip.startTime);
      const remaining = clip.duration - offsetIntoClip;
      if (remaining <= 0.02) continue;

      const gainVal = Math.max(0, Math.min(2, clip.volume * track.volume));

      // Subtle warm ambient cinema chord bed for default demo clip
      if (clip.ambientTone) {
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, now + delay);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.001, gainVal * 0.09), now + delay + 0.8);
        gain.gain.setValueAtTime(Math.max(0.001, gainVal * 0.09), now + delay + Math.max(0.9, remaining - 1.2));
        gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + remaining);

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 520;
        filter.connect(gain);
        gain.connect(outNode);

        // Warm D minor 9 / cinematic drone
        const freqs = [146.83, 220.0, 261.63, 329.63];
        const oscs = freqs.map((f, idx) => {
          const osc = ctx.createOscillator();
          osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
          osc.frequency.value = f;
          osc.detune.value = (idx - 1.5) * 4;
          osc.connect(filter);
          osc.start(now + delay);
          osc.stop(now + delay + remaining + 0.1);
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
            gain.disconnect();
          },
        });
        continue;
      }

      const asset = clip.assetId ? assetMap.get(clip.assetId) : undefined;
      if (!asset) continue;
      if (asset.kind !== 'audio' && asset.kind !== 'video') continue;

      const buffer = await this.loadBuffer(asset.src);
      if (!buffer) continue;

      const srcNode = ctx.createBufferSource();
      srcNode.buffer = buffer;
      srcNode.playbackRate.value = Math.max(0.25, Math.min(4, clip.speed));

      const gain = ctx.createGain();
      gain.gain.value = gainVal;
      srcNode.connect(gain);
      gain.connect(outNode);

      const startOffset = Math.min(
        Math.max(0, buffer.duration - 0.05),
        clip.sourceOffset + offsetIntoClip * clip.speed
      );
      try {
        srcNode.start(now + delay, startOffset, remaining * clip.speed);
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
        // ignore out of range buffer offset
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
