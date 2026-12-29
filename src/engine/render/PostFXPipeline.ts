import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  Effect,
  EffectComposer,
  EffectPass,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';

class AftershockGradeEffect extends Effect {
  constructor() {
    super(
      'AftershockGradeEffect',
      /* glsl */ `
      uniform float uExposureFlash;
      uniform float uTrauma;

      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 col = inputColor.rgb;

        // Subtle radial shockwave chromatic/motion kick during massive blasts
        if (uTrauma > 0.05) {
          vec2 dir = uv - vec2(0.5);
          float dist = length(dir);
          float offset = dist * uTrauma * 0.0085;
          vec3 blurCol = (
            col +
            texture2D(inputBuffer, uv - dir * offset).rgb +
            texture2D(inputBuffer, uv + dir * offset).rgb
          ) / 3.0;
          col = mix(col, blurCol, smoothstep(0.15, 0.7, dist) * 0.65);
        }

        // Warm golden-sun highlights & cool slate shadows split-tone grade
        float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
        vec3 shadowTint = vec3(0.94, 0.98, 1.06);
        vec3 highlightTint = vec3(1.05, 1.01, 0.95);
        col *= mix(shadowTint, highlightTint, smoothstep(0.08, 0.85, luma));
        col *= (1.0 + uExposureFlash * 0.7);

        outputColor = vec4(col, inputColor.a);
      }
      `,
      {
        blendFunction: BlendFunction.SRC,
        uniforms: new Map<string, THREE.Uniform<unknown>>([
          ['uExposureFlash', new THREE.Uniform(0)],
          ['uTrauma', new THREE.Uniform(0)],
        ]),
      },
    );
  }
}

export class PostFXPipeline {
  private readonly composer: EffectComposer;
  private readonly renderPass: RenderPass;
  private readonly gradeEffect: AftershockGradeEffect;
  private readonly bloomEffect: BloomEffect;
  private readonly toneMappingEffect: ToneMappingEffect;
  private readonly vignetteEffect: VignetteEffect;
  private readonly effectPass: EffectPass;

  private enabled = true;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    isSoftwareGl: boolean,
  ) {
    THREE.ColorManagement.enabled = true;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;

    this.composer = new EffectComposer(renderer, {
      frameBufferType: THREE.HalfFloatType,
    });

    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);

    this.gradeEffect = new AftershockGradeEffect();

    this.bloomEffect = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.05,
      intensity: 0.78,
      radius: 0.65,
    });

    this.toneMappingEffect = new ToneMappingEffect({
      mode: ToneMappingMode.ACES_FILMIC,
    });

    this.vignetteEffect = new VignetteEffect({
      eskil: false,
      offset: 0.25,
      darkness: 0.38,
    });

    this.effectPass = new EffectPass(
      camera,
      this.gradeEffect,
      this.bloomEffect,
      this.toneMappingEffect,
      this.vignetteEffect,
    );
    this.composer.addPass(this.effectPass);

    if (isSoftwareGl) {
      this.setEnabled(false, renderer);
    }
  }

  public setEnabled(enable: boolean, renderer: THREE.WebGLRenderer): void {
    this.enabled = enable;
    if (enable) {
      renderer.toneMapping = THREE.NoToneMapping;
    } else {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.06;
    }
  }

  public setSize(width: number, height: number): void {
    this.composer.setSize(width, height);
  }

  public render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    exposureFlash: number,
    trauma: number,
  ): void {
    if (!this.enabled) {
      renderer.render(scene, camera);
      return;
    }

    const uniforms = this.gradeEffect.uniforms;
    uniforms.get('uExposureFlash')!.value = exposureFlash;
    uniforms.get('uTrauma')!.value = trauma;

    this.composer.render();
  }

  public dispose(): void {
    this.composer.dispose();
  }
}
