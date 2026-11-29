import { Container, Graphics } from 'pixi.js';
import { BloomFilter, ShockwaveFilter } from 'pixi-filters';
import { FixedLoop } from '../core/FixedLoop';

interface ActiveShockwave {
  filter: ShockwaveFilter;
  ring: Graphics;
  elapsed: number;
  duration: number;
}

export class CameraEffects {
  public readonly backgroundLayer: Container;
  public readonly sceneContainer: Container;
  public readonly worldLayer: Container;
  public readonly vfxLayer: Container;
  public readonly hudWorldLayer: Container;

  private readonly bloomFilter: BloomFilter;
  private readonly shockwaves: ActiveShockwave[] = [];
  private readonly loop: FixedLoop;

  private trauma = 0;
  private timeAccum = 0;
  private baseWorldX = 0;
  private baseWorldY = 0;
  private baseScale = 1;

  constructor(stage: Container, loop: FixedLoop) {
    this.loop = loop;
    this.backgroundLayer = new Container();
    this.sceneContainer = new Container();
    this.worldLayer = new Container();
    this.vfxLayer = new Container();
    this.hudWorldLayer = new Container();

    this.sceneContainer.addChild(this.worldLayer);
    this.sceneContainer.addChild(this.vfxLayer);
    this.sceneContainer.addChild(this.hudWorldLayer);

    stage.addChild(this.backgroundLayer);
    stage.addChild(this.sceneContainer);

    // Isolate Bloom strictly to VFX particles/beams while Shockwave ripples the whole sceneContainer on blasts
    this.bloomFilter = new BloomFilter({ strength: 1.55, quality: 3 });
    this.vfxLayer.filters = [this.bloomFilter];
  }

  public setBaseTransform(x: number, y: number, scale: number): void {
    this.baseWorldX = x;
    this.baseWorldY = y;
    this.baseScale = scale;
    this.applyWorldTransform(0, 0, 0);
  }

  public addTrauma(amount: number): void {
    this.trauma = Math.min(1.0, this.trauma + amount);
  }

  public triggerHitstop(ms: number): void {
    this.loop.triggerHitstop(ms);
  }

  public triggerShockwave(
    worldX: number,
    worldY: number,
    options?: { speed?: number; amplitude?: number; wavelength?: number; radius?: number; duration?: number },
  ): void {
    const screenX = this.baseWorldX + worldX * this.baseScale;
    const screenY = this.baseWorldY + worldY * this.baseScale;

    const filter = new ShockwaveFilter({
      center: { x: screenX, y: screenY },
      speed: options?.speed ?? 540,
      amplitude: options?.amplitude ?? 28,
      wavelength: options?.wavelength ?? 135,
      brightness: 1.16,
      radius: options?.radius ?? 340,
      time: 0,
    });

    const ring = new Graphics();
    ring.circle(0, 0, 20).stroke({ width: 3.2, color: 0xfde68a, alpha: 0.78 });
    ring.x = worldX;
    ring.y = worldY;
    this.vfxLayer.addChild(ring);

    this.shockwaves.push({
      filter,
      ring,
      elapsed: 0,
      duration: options?.duration ?? 0.55,
    });
    this.syncSceneFilters();
  }

  public update(dt: number): void {
    this.timeAccum += dt;

    if (this.trauma > 0) {
      this.trauma = Math.max(0, this.trauma - dt * 1.85);
      const shake = this.trauma * this.trauma;
      const noiseX = Math.sin(this.timeAccum * 57.3) * 0.65 + Math.cos(this.timeAccum * 91.7) * 0.35;
      const noiseY = Math.cos(this.timeAccum * 63.1) * 0.65 + Math.sin(this.timeAccum * 83.9) * 0.35;
      const noiseR = Math.sin(this.timeAccum * 47.9);
      const maxShake = 22;
      const maxAngle = 0.014;
      this.applyWorldTransform(maxShake * shake * noiseX, maxShake * shake * noiseY, maxAngle * shake * noiseR);
    } else {
      this.applyWorldTransform(0, 0, 0);
    }

    let filtersChanged = false;
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      if (!sw) continue;
      sw.elapsed += dt;
      sw.filter.time = sw.elapsed;
      const progress = Math.min(1, sw.elapsed / sw.duration);
      sw.ring.scale.set(1 + progress * 9.5);
      sw.ring.alpha = (1 - progress) * 0.65;

      if (sw.elapsed >= sw.duration) {
        this.vfxLayer.removeChild(sw.ring);
        sw.ring.destroy();
        this.shockwaves.splice(i, 1);
        filtersChanged = true;
      }
    }
    if (filtersChanged) {
      this.syncSceneFilters();
    }
  }

  private syncSceneFilters(): void {
    // Attach ShockwaveFilter to sceneContainer ONLY while blasts are active so idle frames run at max FPS
    this.sceneContainer.filters =
      this.shockwaves.length > 0 ? this.shockwaves.map((s) => s.filter) : [];
  }

  private applyWorldTransform(offsetX: number, offsetY: number, angle: number): void {
    this.sceneContainer.x = this.baseWorldX + offsetX;
    this.sceneContainer.y = this.baseWorldY + offsetY;
    this.sceneContainer.scale.set(this.baseScale);
    this.sceneContainer.rotation = angle;
  }

  public reset(): void {
    this.trauma = 0;
    for (const sw of this.shockwaves) {
      this.vfxLayer.removeChild(sw.ring);
      sw.ring.destroy();
    }
    this.shockwaves.length = 0;
    this.syncSceneFilters();
    this.applyWorldTransform(0, 0, 0);
  }
}
