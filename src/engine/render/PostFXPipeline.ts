import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  Effect,
  EffectAttribute,
  EffectComposer,
  EffectPass,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';

class CloudCompositeAndSpeedEffect extends Effect {
  constructor() {
    super(
      'CloudCompositeAndSpeedEffect',
      /* glsl */ `
      uniform sampler2D uCloudMap;
      uniform float uCloudEnabled;
      uniform float uSpeedFactor;
      uniform float uExposureFlash;
      uniform float uCameraNear;
      uniform float uCameraFar;

      float linearizeViewDepth(float fragCoordZ) {
        float z = fragCoordZ * 2.0 - 1.0;
        return (2.0 * uCameraNear * uCameraFar) / max(uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear), 0.0001);
      }

      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        vec3 col = inputColor.rgb;

        // Subtle radial motion speed blur near screen edges at high speed / afterburner
        if (uSpeedFactor > 0.02) {
          vec2 dir = uv - vec2(0.5);
          float distFromCenter = length(dir);
          float edgeWeight = smoothstep(0.18, 0.72, distFromCenter) * uSpeedFactor * 0.018;
          vec3 blurAccum = col;
          blurAccum += texture2D(inputBuffer, uv - dir * edgeWeight).rgb;
          blurAccum += texture2D(inputBuffer, uv - dir * edgeWeight * 2.0).rgb;
          col = mix(col, blurAccum / 3.0, smoothstep(0.2, 0.65, distFromCenter) * 0.72);
        }

        // Composite half/quarter-res HDR volumetric clouds before bloom + ACES tone mapping,
        // fading smoothly when terrain/aircraft geometry sits in front of cloud slab.
        if (uCloudEnabled > 0.5) {
          vec4 cloud = texture2D(uCloudMap, uv);
          float viewDist = linearizeViewDepth(depth);
          float sceneDepthFade = smoothstep(260.0, 1400.0, viewDist);
          // Sky background has depth ~ 1.0 -> full clouds
          float isSky = step(0.9999, depth);
          float vis = max(sceneDepthFade, isSky);
          cloud *= vis;
          col = col * (1.0 - cloud.a) + cloud.rgb;
        }

        // Warm-golden / cool-teal cinematic split-tone grading + crisp micro-contrast + impact flash
        float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
        vec3 shadowTint = vec3(0.92, 0.98, 1.08);
        vec3 highlightTint = vec3(1.06, 1.01, 0.94);
        col *= mix(shadowTint, highlightTint, smoothstep(0.08, 0.85, luma));
        col *= (1.0 + uExposureFlash * 0.75);

        outputColor = vec4(col, inputColor.a);
      }
      `,
      {
        attributes: EffectAttribute.DEPTH,
        blendFunction: BlendFunction.SRC,
        uniforms: new Map<string, THREE.Uniform<unknown>>([
          ['uCloudMap', new THREE.Uniform(null)],
          ['uCloudEnabled', new THREE.Uniform(0)],
          ['uSpeedFactor', new THREE.Uniform(0)],
          ['uExposureFlash', new THREE.Uniform(0)],
          ['uCameraNear', new THREE.Uniform(1.0)],
          ['uCameraFar', new THREE.Uniform(12000.0)],
        ]),
      },
    );
  }
}

export class PostFXPipeline {
  private readonly composer: EffectComposer;
  private readonly renderPass: RenderPass;
  private readonly cloudSpeedEffect: CloudCompositeAndSpeedEffect;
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
    // WebGL2 strict pipeline: NoToneMapping on renderer + HalfFloat composer + ACES_FILMIC Effect
    THREE.ColorManagement.enabled = true;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;

    this.composer = new EffectComposer(renderer, {
      frameBufferType: THREE.HalfFloatType,
    });

    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);

    this.cloudSpeedEffect = new CloudCompositeAndSpeedEffect();
    this.cloudSpeedEffect.uniforms.get('uCameraNear')!.value = camera.near;
    this.cloudSpeedEffect.uniforms.get('uCameraFar')!.value = camera.far;

    this.bloomEffect = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.05,
      intensity: 0.72,
      radius: 0.62,
    });

    this.toneMappingEffect = new ToneMappingEffect({
      mode: ToneMappingMode.ACES_FILMIC,
    });

    this.vignetteEffect = new VignetteEffect({
      eskil: false,
      offset: 0.24,
      darkness: 0.44,
    });

    this.effectPass = new EffectPass(
      camera,
      this.cloudSpeedEffect,
      this.bloomEffect,
      this.toneMappingEffect,
      this.vignetteEffect,
    );
    this.composer.addPass(this.effectPass);

    // On software WebGL (headless SwiftShader), bypass multi-pass composer & use direct renderer ACES fallback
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
      renderer.toneMappingExposure = 1.08;
    }
  }

  public setSize(width: number, height: number): void {
    this.composer.setSize(width, height);
  }

  public render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    cloudTexture: THREE.Texture | null,
    speedFactor: number,
    exposureFlash: number,
  ): void {
    if (!this.enabled) {
      renderer.render(scene, camera);
      return;
    }

    const uniforms = this.cloudSpeedEffect.uniforms;
    uniforms.get('uCloudMap')!.value = cloudTexture;
    uniforms.get('uCloudEnabled')!.value = cloudTexture ? 1.0 : 0.0;
    uniforms.get('uSpeedFactor')!.value = speedFactor;
    uniforms.get('uExposureFlash')!.value = exposureFlash;

    this.composer.render();
  }

  public dispose(): void {
    this.composer.dispose();
  }
}
