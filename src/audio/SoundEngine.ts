import { Howl, Howler } from 'howler';
import { zzfx } from 'zzfx';
import type { MaterialType, WeaponType } from '../types/game';

type SpriteKey = 'launch' | 'explosion' | 'glass' | 'wood' | 'stone' | 'laser' | 'ui';

const SPRITE_MAP: Record<SpriteKey, [number, number]> = {
  launch: [0, 300],
  explosion: [350, 500],
  glass: [900, 250],
  wood: [1200, 250],
  stone: [1500, 250],
  laser: [1800, 450],
  ui: [2300, 150],
};

export class SoundEngine {
  private howl: Howl | null = null;
  private howlLoaded = false;
  private muted = false;
  private unlocked = false;
  private cameraCenterX = 640;
  private halfWidth = 640;

  // Voice limiting: max 5 collision/shatter voices per 50ms window
  private windowStartMs = 0;
  private windowVoices = 0;
  private lastCreakMs = 0;

  // Shared procedural Web Audio noise buffer for layered booms, crunches, and shatters
  private noiseBuffer: AudioBuffer | null = null;
  private jetGain: GainNode | null = null;
  private jetFilter: BiquadFilterNode | null = null;
  private jetSource: AudioBufferSourceNode | null = null;

  public init(audioUrls?: string[]): void {
    if (audioUrls && audioUrls.length > 0 && !this.howl) {
      this.howl = new Howl({
        src: audioUrls,
        sprite: SPRITE_MAP,
        volume: 0.65,
        onload: () => {
          this.howlLoaded = true;
        },
        onloaderror: () => {
          this.howlLoaded = false;
        },
      });
    }
  }

  public unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    try {
      if (Howler.ctx && Howler.ctx.state === 'suspended') {
        void Howler.ctx.resume();
      }
    } catch {
      // Ignore if AudioContext unavailable
    }
  }

  public setCameraBounds(centerX: number, halfWidth: number): void {
    this.cameraCenterX = centerX;
    this.halfWidth = Math.max(1, halfWidth);
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    Howler.mute(muted);
    if (muted && this.jetGain) {
      try {
        this.jetGain.gain.value = 0;
      } catch {
        // ignore closed context
      }
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private getCtx(): AudioContext | null {
    if (this.muted || !this.unlocked) return null;
    try {
      const ctx = Howler.ctx;
      if (!ctx || ctx.state === 'closed') return null;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      return ctx;
    } catch {
      return null;
    }
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const len = Math.floor(ctx.sampleRate * 1.2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      // Slight pink-brown weighting for warmer rumble
      data[i] = (lastOut + 0.08 * white) / 1.08;
      lastOut = data[i]!;
      data[i]! *= 2.4;
    }
    this.noiseBuffer = buf;
    return buf;
  }

  private computePan(worldX: number): number {
    const raw = (worldX - this.cameraCenterX) / this.halfWidth;
    return Math.max(-0.85, Math.min(0.85, raw));
  }

  private connectPanned(ctx: AudioContext, node: AudioNode, worldX?: number): void {
    if (typeof worldX === 'number' && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = this.computePan(worldX);
      node.connect(panner);
      panner.connect(ctx.destination);
    } else {
      node.connect(ctx.destination);
    }
  }

  private playToneSweep(
    ctx: AudioContext,
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    durationSec: number,
    gainLevel: number,
    worldX?: number,
    delaySec = 0,
  ): void {
    const t0 = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(18, endFreq), t0 + durationSec);

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(gainLevel, t0 + Math.min(0.015, durationSec * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durationSec);

    osc.connect(gain);
    this.connectPanned(ctx, gain, worldX);
    osc.start(t0);
    osc.stop(t0 + durationSec + 0.02);
  }

  private playFilteredNoise(
    ctx: AudioContext,
    filterType: BiquadFilterType,
    startFreq: number,
    endFreq: number,
    durationSec: number,
    gainLevel: number,
    worldX?: number,
    q = 1.0,
    delaySec = 0,
  ): void {
    const t0 = ctx.currentTime + delaySec;
    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(ctx);
    src.playbackRate.value = 0.85 + Math.random() * 0.35;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(Math.max(30, startFreq), t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(25, endFreq), t0 + durationSec);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(gainLevel, t0 + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durationSec);

    src.connect(filter);
    filter.connect(gain);
    this.connectPanned(ctx, gain, worldX);
    src.start(t0);
    src.stop(t0 + Math.min(1.15, durationSec + 0.03));
  }

  private playSprite(key: SpriteKey, worldX?: number, volume = 0.7): boolean {
    if (this.muted) return false;
    if (this.howl && this.howlLoaded) {
      const id = this.howl.play(key);
      this.howl.rate(0.85 + Math.random() * 0.3, id);
      this.howl.volume(Math.max(0.05, Math.min(1, volume)), id);
      if (typeof worldX === 'number') {
        this.howl.stereo(this.computePan(worldX), id);
      }
      return true;
    }
    return false;
  }

  private safeZzfx(params: (number | undefined)[]): void {
    if (this.muted || !this.unlocked) return;
    try {
      zzfx(...params);
    } catch {
      // Headless or suspended AudioContext
    }
  }

  public playLaunch(worldX: number, weaponType?: WeaponType): void {
    if (this.muted) return;
    const ctx = this.getCtx();
    if (ctx) {
      if (weaponType === 'ap_shell') {
        this.playToneSweep(ctx, 'sawtooth', 420, 95, 0.14, 0.22, worldX);
        this.playFilteredNoise(ctx, 'highpass', 1400, 600, 0.12, 0.18, worldX);
      } else if (weaponType === 'shockwave_pulse') {
        this.playToneSweep(ctx, 'sine', 210, 620, 0.16, 0.24, worldX);
        this.playToneSweep(ctx, 'triangle', 120, 55, 0.18, 0.18, worldX);
      } else if (weaponType === 'bunker_buster') {
        this.playToneSweep(ctx, 'triangle', 155, 48, 0.22, 0.28, worldX);
        this.playFilteredNoise(ctx, 'bandpass', 650, 240, 0.2, 0.22, worldX, 1.4);
      } else {
        this.playToneSweep(ctx, 'sine', 135, 42, 0.2, 0.28, worldX);
        this.playFilteredNoise(ctx, 'lowpass', 950, 220, 0.18, 0.2, worldX);
      }
      return;
    }
    if (!this.playSprite('launch', worldX, 0.65)) {
      this.safeZzfx([0.6, , 220, 0.02, 0.08, 0.16, 1, 1.4, -7, , , , , 0.2]);
    }
  }

  public playExplosion(
    worldX: number,
    intensity = 1,
    options?: { subterranean?: boolean },
  ): void {
    if (this.muted) return;
    const clamped = Math.max(0.3, Math.min(1.25, intensity));
    const sub = Boolean(options?.subterranean);
    const ctx = this.getCtx();

    if (ctx) {
      // Layer 1: Sub-bass chest punch
      this.playToneSweep(
        ctx,
        'sine',
        sub ? 56 : 82,
        sub ? 20 : 25,
        sub ? 0.58 : 0.42 * clamped,
        0.38 * clamped,
        worldX,
      );
      // Layer 2: Filtered blast roar & rubble tail
      this.playFilteredNoise(
        ctx,
        'lowpass',
        sub ? 360 : 1450 * clamped,
        sub ? 85 : 140,
        (sub ? 0.85 : 0.62) * clamped,
        0.34 * clamped,
        worldX,
        0.8,
      );
      // Layer 3: Sharp transient crack on surface blasts
      if (!sub && clamped > 0.65) {
        this.playFilteredNoise(ctx, 'bandpass', 2200, 620, 0.14, 0.16 * clamped, worldX, 1.2);
      }
      return;
    }

    if (!this.playSprite('explosion', worldX, Math.min(1, 0.55 + clamped * 0.35))) {
      this.safeZzfx([0.85, , 85, 0.03, 0.18, 0.35, 4, 2.2, -3, , , , , 0.8]);
    }
  }

  public playShockwavePulse(worldX: number): void {
    if (this.muted) return;
    const ctx = this.getCtx();
    if (ctx) {
      this.playToneSweep(ctx, 'sine', 340, 34, 0.55, 0.42, worldX);
      this.playToneSweep(ctx, 'triangle', 170, 52, 0.45, 0.24, worldX, 0.04);
      this.playFilteredNoise(ctx, 'bandpass', 900, 110, 0.6, 0.28, worldX, 2.2);
      return;
    }
    this.playExplosion(worldX, 1.1);
  }

  public playDrillBurrow(worldX: number): void {
    if (this.muted) return;
    const ctx = this.getCtx();
    if (ctx) {
      this.playToneSweep(ctx, 'sawtooth', 115, 72, 0.32, 0.18, worldX);
      this.playFilteredNoise(ctx, 'bandpass', 480, 260, 0.35, 0.22, worldX, 2.0);
      return;
    }
    this.playImpact('concrete', worldX, 0.85);
  }

  public playLaser(worldX: number): void {
    if (this.muted) return;
    const ctx = this.getCtx();
    if (ctx) {
      this.playToneSweep(ctx, 'sawtooth', 520, 240, 0.36, 0.22, worldX);
      this.playToneSweep(ctx, 'sine', 1040, 620, 0.32, 0.12, worldX);
      this.playFilteredNoise(ctx, 'bandpass', 1800, 950, 0.3, 0.14, worldX, 1.6);
      return;
    }
    if (!this.playSprite('laser', worldX, 0.55)) {
      this.safeZzfx([0.45, , 340, 0.04, 0.2, 0.15, 2, 0.8, , , , , , 0.3]);
    }
  }

  public playUiClick(): void {
    if (this.muted) return;
    if (!this.playSprite('ui', undefined, 0.45)) {
      this.safeZzfx([0.3, , 760, 0.005, 0.02, 0.04, 0, 1.0]);
    }
  }

  public playStressCreak(worldX: number, intensity = 0.6): void {
    if (this.muted) return;
    const now = performance.now();
    if (now - this.lastCreakMs < 450) return;
    this.lastCreakMs = now;

    const ctx = this.getCtx();
    if (!ctx) return;
    const vol = Math.min(0.18, Math.max(0.05, intensity * 0.15));
    const base = 135 + Math.random() * 55;
    this.playToneSweep(ctx, 'sawtooth', base, base * 0.72, 0.24, vol, worldX);
    this.playFilteredNoise(ctx, 'bandpass', 420, 260, 0.2, vol * 0.8, worldX, 3.5);
  }

  public playShatter(material: MaterialType, worldX: number, sizeFactor = 1): void {
    if (this.muted) return;
    const now = performance.now();
    if (now - this.windowStartMs > 50) {
      this.windowStartMs = now;
      this.windowVoices = 0;
    }
    if (this.windowVoices >= 5) return;
    this.windowVoices++;

    const vol = Math.min(0.32, Math.max(0.12, 0.2 * sizeFactor));
    const ctx = this.getCtx();
    if (!ctx) {
      this.playImpact(material, worldX, sizeFactor);
      return;
    }

    if (material === 'glass') {
      // Multi-stage crystalline shatter pings + high shimmer noise
      for (let i = 0; i < 3; i++) {
        const f = 1950 + Math.random() * 1650;
        this.playToneSweep(ctx, 'sine', f, f * 0.78, 0.09 + Math.random() * 0.07, vol * 0.6, worldX, i * 0.022);
      }
      this.playFilteredNoise(ctx, 'highpass', 3200, 1800, 0.18, vol * 0.7, worldX);
    } else if (material === 'metal') {
      // Dual-harmonic steel clang + spark hiss
      this.playToneSweep(ctx, 'triangle', 560, 490, 0.28, vol * 0.75, worldX);
      this.playToneSweep(ctx, 'sine', 1320, 1180, 0.22, vol * 0.45, worldX);
      this.playFilteredNoise(ctx, 'bandpass', 2400, 900, 0.1, vol * 0.4, worldX, 2.0);
    } else if (material === 'wood') {
      // Fibrous timber snap + hollow knock
      this.playToneSweep(ctx, 'triangle', 240, 88, 0.14, vol * 0.85, worldX);
      this.playFilteredNoise(ctx, 'bandpass', 1100, 380, 0.16, vol * 0.75, worldX, 1.5);
    } else {
      // Brick/concrete crunch & falling rubble
      this.playToneSweep(ctx, 'sine', 120, 42, 0.18, vol * 0.9, worldX);
      this.playFilteredNoise(ctx, 'lowpass', 950, 220, 0.24, vol * 0.85, worldX);
    }
  }

  public playImpact(material: MaterialType, worldX: number, impactMagnitude: number): void {
    if (this.muted) return;
    const now = performance.now();
    if (now - this.windowStartMs > 50) {
      this.windowStartMs = now;
      this.windowVoices = 0;
    }
    if (this.windowVoices >= 5) return;
    this.windowVoices++;

    const vol = Math.min(0.85, Math.max(0.15, impactMagnitude));
    const ctx = this.getCtx();
    if (ctx) {
      if (material === 'glass') {
        this.playToneSweep(ctx, 'sine', 2100 + Math.random() * 500, 1500, 0.08, vol * 0.18, worldX);
      } else if (material === 'metal') {
        this.playToneSweep(ctx, 'triangle', 680 + Math.random() * 140, 580, 0.16, vol * 0.2, worldX);
      } else if (material === 'wood') {
        this.playToneSweep(ctx, 'triangle', 260, 110, 0.1, vol * 0.22, worldX);
      } else {
        this.playToneSweep(ctx, 'sine', 125, 52, 0.12, vol * 0.22, worldX);
        this.playFilteredNoise(ctx, 'lowpass', 600, 180, 0.12, vol * 0.14, worldX);
      }
      return;
    }

    if (material === 'glass') {
      if (!this.playSprite('glass', worldX, vol)) {
        this.safeZzfx([vol * 0.5, , 1800, 0.005, 0.04, 0.12, 4, 1.5, , , , , , 0.6]);
      }
    } else if (material === 'metal') {
      this.safeZzfx([vol * 0.45, , 920 + Math.random() * 140, 0.005, 0.08, 0.22, 1, 2.6, -2, , 220, 0.05]);
    } else if (material === 'wood') {
      if (!this.playSprite('wood', worldX, vol)) {
        this.safeZzfx([vol * 0.5, , 320, 0.01, 0.04, 0.09, 3, 1.2, -4]);
      }
    } else {
      if (!this.playSprite('stone', worldX, vol)) {
        this.safeZzfx([vol * 0.55, , 120, 0.01, 0.05, 0.12, 4, 1.8, -2]);
      }
    }
  }

  public playCombo(comboCount: number): void {
    if (this.muted || comboCount < 2) return;
    const ctx = this.getCtx();
    if (ctx) {
      const root = Math.min(740, 330 + comboCount * 45);
      this.playToneSweep(ctx, 'triangle', root, root * 1.02, 0.14, 0.14, undefined, 0);
      this.playToneSweep(ctx, 'sine', root * 1.25, root * 1.28, 0.16, 0.12, undefined, 0.045);
      return;
    }
    const freq = Math.min(1180, 420 + comboCount * 85);
    this.safeZzfx([0.32, , freq, 0.01, 0.05, 0.12, 0, 1.2, 6]);
  }

  public updateJetEngine(throttle01: number, speed01: number, active: boolean): void {
    if (this.muted || !this.unlocked || !active) {
      if (this.jetGain) {
        try {
          this.jetGain.gain.value = 0;
        } catch {
          // ignore
        }
      }
      return;
    }
    const ctx = this.getCtx();
    if (!ctx) return;

    if (!this.jetSource) {
      try {
        const src = ctx.createBufferSource();
        src.buffer = this.getNoiseBuffer(ctx);
        src.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = 340;
        filter.Q.value = 0.9;
        const gain = ctx.createGain();
        gain.gain.value = 0.001;
        src.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        src.start();
        this.jetSource = src;
        this.jetFilter = filter;
        this.jetGain = gain;
      } catch {
        return;
      }
    }

    const t = Math.max(0.15, Math.min(1.4, throttle01));
    const s = Math.max(0.2, Math.min(1.3, speed01));
    const targetFreq = 210 + t * 420 + s * 180;
    const targetVol = 0.025 + t * 0.045;
    try {
      this.jetFilter!.frequency.setTargetAtTime(targetFreq, ctx.currentTime, 0.08);
      this.jetGain!.gain.setTargetAtTime(targetVol, ctx.currentTime, 0.08);
    } catch {
      // ignore
    }
  }
}
