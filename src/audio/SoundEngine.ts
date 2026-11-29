import { Howl, Howler } from 'howler';
import { zzfx } from 'zzfx';
import type { MaterialType } from '../types/game';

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

  // Voice limiting: max 4 collision voices per 50ms window
  private windowStartMs = 0;
  private windowVoices = 0;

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
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private computePan(worldX: number): number {
    const raw = (worldX - this.cameraCenterX) / this.halfWidth;
    return Math.max(-0.85, Math.min(0.85, raw));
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

  public playLaunch(worldX: number): void {
    if (this.muted) return;
    if (!this.playSprite('launch', worldX, 0.65)) {
      this.safeZzfx([0.6, , 220, 0.02, 0.08, 0.16, 1, 1.4, -7, , , , , 0.2]);
    }
  }

  public playExplosion(worldX: number, intensity = 1): void {
    if (this.muted) return;
    if (!this.playSprite('explosion', worldX, Math.min(1, 0.55 + intensity * 0.35))) {
      this.safeZzfx([0.85, , 85, 0.03, 0.18, 0.35, 4, 2.2, -3, , , , , 0.8]);
    }
  }

  public playLaser(worldX: number): void {
    if (this.muted) return;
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

  public playImpact(material: MaterialType, worldX: number, impactMagnitude: number): void {
    if (this.muted) return;
    const now = performance.now();
    if (now - this.windowStartMs > 50) {
      this.windowStartMs = now;
      this.windowVoices = 0;
    }
    if (this.windowVoices >= 4) return;
    this.windowVoices++;

    const vol = Math.min(0.85, Math.max(0.15, impactMagnitude));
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
    const freq = Math.min(1180, 420 + comboCount * 85);
    this.safeZzfx([0.32, , freq, 0.01, 0.05, 0.12, 0, 1.2, 6]);
  }
}
