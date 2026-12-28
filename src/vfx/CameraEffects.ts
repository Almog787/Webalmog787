import { Container, type Filter, Graphics } from 'pixi.js';
import { BloomFilter, RGBSplitFilter, ShockwaveFilter, ZoomBlurFilter } from 'pixi-filters';
import { FixedLoop } from '../core/FixedLoop';
import { CinematicPostProcess } from './CinematicPostProcess';

interface ActiveShockwave {
  filter: ShockwaveFilter;
  ring: Graphics;
  elapsed: number;
  duration: number;
}

export class CameraEffects {
  public readonly rootComposite: Container;
  public readonly backgroundLayer: Container;
  public readonly sceneContainer: Container;
  public readonly worldLayer: Container;
  public readonly vfxLayer: Container;
  public readonly hudWorldLayer: Container;

  private readonly bloomFilter: BloomFilter;
  private readonly rgbSplitFilter: RGBSplitFilter;
  private readonly zoomBlurFilter: ZoomBlurFilter;
  private readonly postProcess: CinematicPostProcess;
  private readonly flashOverlay: Graphics;
  private readonly shockwaves: ActiveShockwave[] = [];
  private readonly loop: FixedLoop;
  private onBlastEnv?: (worldX: number, worldY: number, intensity: number) => void;

  private trauma = 0;
  private timeAccum = 0;
  private baseWorldX = 0;
  private baseWorldY = 0;
  private baseScale = 1;
  private flashAlpha = 0;
  private flashColor = 0xfff7ed;
  private rgbSplitAmount = 0;
  private zoomBlurStrength = 0;

  constructor(stage: Container, loop: FixedLoop) {
    this.loop = loop;
    this.rootComposite = new Container();
    this.backgroundLayer = new Container();
    this.sceneContainer = new Container();
    this.worldLayer = new Container();
    this.vfxLayer = new Container();
    this.hudWorldLayer = new Container();

    this.sceneContainer.addChild(this.worldLayer);
    this.sceneContainer.addChild(this.vfxLayer);
    this.sceneContainer.addChild(this.hudWorldLayer);

    this.flashOverlay = new Graphics();
    this.flashOverlay.rect(0, 0, 4096, 4096).fill({ color: 0xffffff });
    this.flashOverlay.alpha = 0;
    this.flashOverlay.visible = false;

    this.rootComposite.addChild(this.backgroundLayer);
    this.rootComposite.addChild(this.sceneContainer);
    this.rootComposite.addChild(this.flashOverlay);
    stage.addChild(this.rootComposite);

    // ACES filmic tone mapping, warm/cool split-toning color grading, vignette & subtle grain
    this.postProcess = new CinematicPostProcess();
    this.rootComposite.filters = [this.postProcess.filter];

    // Isolate Bloom strictly to VFX particles/beams while Shockwave, RGBSplit, and ZoomBlur ripple sceneContainer on blasts
    this.bloomFilter = new BloomFilter({ strength: 1.75, quality: 3 });
    this.vfxLayer.filters = [this.bloomFilter];

    this.rgbSplitFilter = new RGBSplitFilter({
      red: [0, 0],
      green: [0, 0],
      blue: [0, 0],
    });
    this.zoomBlurFilter = new ZoomBlurFilter({
      strength: 0,
      innerRadius: 120,
      radius: -1,
      maxKernelSize: 12,
    });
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

  public setBlastEnvCallback(cb: (worldX: number, worldY: number, intensity: number) => void): void {
    this.onBlastEnv = cb;
  }

  public triggerBlastFlash(intensity: number, color = 0xfff7ed): void {
    this.flashAlpha = Math.max(this.flashAlpha, Math.min(0.42, intensity));
    this.flashColor = color;
    this.flashOverlay.tint = color;
    this.flashOverlay.visible = this.flashAlpha > 0.01;
    this.postProcess.addExposurePunch(intensity * 0.85);
  }

  public triggerImpactPulse(worldX: number, worldY: number, chromaticPx: number, zoomStrength = 0): void {
    const screenX = this.baseWorldX + worldX * this.baseScale;
    const screenY = this.baseWorldY + worldY * this.baseScale;
    this.rgbSplitAmount = Math.max(this.rgbSplitAmount, Math.min(14, chromaticPx));
    if (zoomStrength > 0) {
      this.zoomBlurStrength = Math.max(this.zoomBlurStrength, Math.min(0.18, zoomStrength));
      this.zoomBlurFilter.center = { x: screenX, y: screenY };
    }
    this.onBlastEnv?.(worldX, worldY, Math.min(1.25, chromaticPx / 8 + zoomStrength * 3));
    this.syncSceneFilters();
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
      brightness: 1.18,
      radius: options?.radius ?? 340,
      time: 0,
    });

    const ring = new Graphics();
    ring.circle(0, 0, 20).stroke({ width: 3.4, color: 0xfde68a, alpha: 0.82 });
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
    this.postProcess.update(dt);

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

    if (this.flashAlpha > 0) {
      this.flashAlpha = Math.max(0, this.flashAlpha - dt * 2.4);
      this.flashOverlay.alpha = this.flashAlpha;
      this.flashOverlay.tint = this.flashColor;
      if (this.flashAlpha <= 0.005) {
        this.flashAlpha = 0;
        this.flashOverlay.visible = false;
      }
    }

    let filtersChanged = false;

    if (this.rgbSplitAmount > 0) {
      this.rgbSplitAmount = Math.max(0, this.rgbSplitAmount - dt * 36);
      this.rgbSplitFilter.red = [-this.rgbSplitAmount, 0];
      this.rgbSplitFilter.green = [0, this.rgbSplitAmount * 0.35];
      this.rgbSplitFilter.blue = [this.rgbSplitAmount, 0];
      if (this.rgbSplitAmount <= 0.05) {
        this.rgbSplitAmount = 0;
        filtersChanged = true;
      }
    }

    if (this.zoomBlurStrength > 0) {
      this.zoomBlurStrength = Math.max(0, this.zoomBlurStrength - dt * 0.55);
      this.zoomBlurFilter.strength = this.zoomBlurStrength;
      if (this.zoomBlurStrength <= 0.002) {
        this.zoomBlurStrength = 0;
        filtersChanged = true;
      }
    }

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
    // Attach filters to sceneContainer ONLY while active blasts/impacts run so idle frames render at max FPS
    const active: Filter[] = [];
    for (const s of this.shockwaves) active.push(s.filter);
    if (this.rgbSplitAmount > 0) active.push(this.rgbSplitFilter);
    if (this.zoomBlurStrength > 0) active.push(this.zoomBlurFilter);
    this.sceneContainer.filters = active;
  }

  private applyWorldTransform(offsetX: number, offsetY: number, angle: number): void {
    this.sceneContainer.x = this.baseWorldX + offsetX;
    this.sceneContainer.y = this.baseWorldY + offsetY;
    this.sceneContainer.scale.set(this.baseScale);
    this.sceneContainer.rotation = angle;
  }

  public reset(): void {
    this.trauma = 0;
    this.flashAlpha = 0;
    this.flashOverlay.alpha = 0;
    this.flashOverlay.visible = false;
    this.rgbSplitAmount = 0;
    this.zoomBlurStrength = 0;
    for (const sw of this.shockwaves) {
      this.vfxLayer.removeChild(sw.ring);
      sw.ring.destroy();
    }
    this.shockwaves.length = 0;
    this.syncSceneFilters();
    this.applyWorldTransform(0, 0, 0);
  }
}
