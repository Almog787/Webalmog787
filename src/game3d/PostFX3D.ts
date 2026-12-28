import {
  BloomEffect,
  BrightnessContrastEffect,
  Effect,
  EffectComposer,
  EffectPass,
  HueSaturationEffect,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import * as THREE from 'three';
import type { WorldMood } from './terrainMath';

const SPEED_BLUR_FRAGMENT = `
  uniform float uStrength;
  void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
    if (uStrength < 0.002) {
      outputColor = inputColor;
      return;
    }
    vec2 dir = uv - vec2(0.5);
    float dist = length(dir);
    vec2 stepUv = dir * uStrength * dist * 0.045;
    vec4 acc = inputColor * 0.34;
    acc += texture2D(inputBuffer, uv - stepUv * 1.0) * 0.24;
    acc += texture2D(inputBuffer, uv - stepUv * 2.0) * 0.18;
    acc += texture2D(inputBuffer, uv - stepUv * 3.0) * 0.14;
    acc += texture2D(inputBuffer, uv - stepUv * 4.0) * 0.10;
    outputColor = acc;
  }
`;

/**
 * Lightweight radial velocity motion blur pass powered by pmndrs/postprocessing
 * that scales dynamically with jet speed and afterburner boost.
 */
class SpeedMotionBlurEffect extends Effect {
  constructor() {
    super('SpeedMotionBlurEffect', SPEED_BLUR_FRAGMENT, {
      uniforms: new Map<string, THREE.Uniform<number>>([['uStrength', new THREE.Uniform(0)]]),
    });
  }

  public setStrength(value: number): void {
    const u = this.uniforms.get('uStrength');
    if (u) u.value = Math.max(0, Math.min(1, value));
  }
}

export class PostFX3D {
  private readonly composer: EffectComposer | null = null;
  private readonly motionBlur: SpeedMotionBlurEffect | null = null;
  private readonly gradeBC: BrightnessContrastEffect | null = null;
  private readonly gradeHS: HueSaturationEffect | null = null;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly isSoftwareGl: boolean;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    isSoftwareGl: boolean,
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.isSoftwareGl = isSoftwareGl;

    // On software WebGL (SwiftShader), keep direct render to prevent multi-pass stalls while preserving exact scene geometry & mood lighting
    if (!isSoftwareGl) {
      this.composer = new EffectComposer(renderer, {
        frameBufferType: THREE.HalfFloatType,
      });
      this.composer.addPass(new RenderPass(scene, camera));

      const bloom = new BloomEffect({
        mipmapBlur: true,
        luminanceThreshold: 0.92,
        intensity: 0.42,
      });
      this.motionBlur = new SpeedMotionBlurEffect();
      this.gradeBC = new BrightnessContrastEffect({ brightness: 0.0, contrast: 0.09 });
      this.gradeHS = new HueSaturationEffect({ hue: 0.0, saturation: 0.14 });
      const vignette = new VignetteEffect({ offset: 0.34, darkness: 0.36 });
      const toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });

      const effectPass = new EffectPass(
        camera,
        bloom,
        this.motionBlur,
        this.gradeBC,
        this.gradeHS,
        vignette,
        toneMapping,
      );
      this.composer.addPass(effectPass);
    }
  }

  public applyMood(mood: WorldMood): void {
    this.renderer.toneMappingExposure = mood.exposure;
    if (this.gradeBC) this.gradeBC.contrast = mood.contrast;
    if (this.gradeHS) this.gradeHS.saturation = mood.saturation;
  }

  public render(speedNorm: number, boosting: boolean): void {
    if (this.composer && !this.isSoftwareGl) {
      const targetBlur = boosting ? 0.85 : Math.max(0, (speedNorm - 0.82) * 1.4);
      this.motionBlur?.setStrength(targetBlur);
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  public setSize(width: number, height: number): void {
    this.composer?.setSize(width, height);
  }

  public dispose(): void {
    this.composer?.dispose();
  }
}
