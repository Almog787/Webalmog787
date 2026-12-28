import * as THREE from 'three';
import { SUN_DIRECTION } from '../shaders/atmosphere';

const VOLUME_SIZE = 32;

function fract(x: number): number {
  return x - Math.floor(x);
}

function hash3(x: number, y: number, z: number): [number, number, number] {
  const n1 = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  const n2 = Math.sin(x * 269.5 + y * 183.3 + z * 246.1) * 43758.5453;
  const n3 = Math.sin(x * 113.5 + y * 271.9 + z * 124.6) * 43758.5453;
  return [fract(n1), fract(n2), fract(n3)];
}

function tileableWorley(u: number, v: number, w: number, period: number): number {
  const px = u * period;
  const py = v * period;
  const pz = w * period;
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const iz = Math.floor(pz);
  let minDistSq = 9.0;

  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = ((ix + dx) % period + period) % period;
        const cy = ((iy + dy) % period + period) % period;
        const cz = ((iz + dz) % period + period) % period;
        const [ox, oy, oz] = hash3(cx, cy, cz);
        const fx = ix + dx + ox - px;
        const fy = iy + dy + oy - py;
        const fz = iz + dz + oz - pz;
        const d2 = fx * fx + fy * fy + fz * fz;
        if (d2 < minDistSq) minDistSq = d2;
      }
    }
  }
  return Math.max(0, 1 - Math.sqrt(minDistSq));
}

function buildCloudVolumeTexture(): THREE.Data3DTexture {
  const data = new Uint8Array(VOLUME_SIZE * VOLUME_SIZE * VOLUME_SIZE * 4);
  let ptr = 0;

  for (let z = 0; z < VOLUME_SIZE; z++) {
    const w = z / VOLUME_SIZE;
    for (let y = 0; y < VOLUME_SIZE; y++) {
      const v = y / VOLUME_SIZE;
      for (let x = 0; x < VOLUME_SIZE; x++) {
        const u = x / VOLUME_SIZE;

        // Multi-octave tileable Worley-Perlin puff spectrum
        const w1 = tileableWorley(u, v, w, 4);
        const w2 = tileableWorley(u, v, w, 8);
        const w3 = tileableWorley(u, v, w, 14);
        const base = w1 * 0.62 + w2 * 0.28 + w3 * 0.1;
        const detail = w2 * 0.6 + w3 * 0.4;

        const r = Math.max(0, Math.min(255, Math.round(base * 255)));
        const g = Math.max(0, Math.min(255, Math.round(detail * 255)));
        data[ptr++] = r;
        data[ptr++] = g;
        data[ptr++] = r;
        data[ptr++] = 255;
      }
    }
  }

  const tex = new THREE.Data3DTexture(data, VOLUME_SIZE, VOLUME_SIZE, VOLUME_SIZE);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

export class VolumetricClouds {
  private readonly volumeTexture: THREE.Data3DTexture;
  private renderTarget: THREE.WebGLRenderTarget;
  private readonly cloudScene: THREE.Scene;
  private readonly cloudCamera: THREE.OrthographicCamera;
  private readonly material: THREE.ShaderMaterial;
  private readonly quadMesh: THREE.Mesh;

  private resolutionScale = 0.5;
  private steps = 32;
  private enabled = true;
  private targetWidth = 480;
  private targetHeight = 270;

  constructor(initialWidth: number, initialHeight: number) {
    this.volumeTexture = buildCloudVolumeTexture();

    this.targetWidth = Math.max(160, Math.floor(initialWidth * this.resolutionScale));
    this.targetHeight = Math.max(90, Math.floor(initialHeight * this.resolutionScale));

    this.renderTarget = new THREE.WebGLRenderTarget(this.targetWidth, this.targetHeight, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      depthBuffer: false,
      stencilBuffer: false,
    });

    this.cloudScene = new THREE.Scene();
    this.cloudCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uVolumeTex: { value: this.volumeTexture },
        uTime: { value: 0 },
        uSteps: { value: 32 },
        uCamPos: { value: new THREE.Vector3() },
        uWorldOriginOffset: { value: new THREE.Vector2() },
        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uSunDir: { value: SUN_DIRECTION.clone() },
      },
      depthTest: false,
      depthWrite: false,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler3D;

        uniform sampler3D uVolumeTex;
        uniform float uTime;
        uniform int uSteps;
        uniform vec3 uCamPos;
        uniform vec2 uWorldOriginOffset;
        uniform mat4 uInvProj;
        uniform mat4 uCamWorld;
        uniform vec3 uSunDir;

        varying vec2 vUv;

        const float CLOUD_BOTTOM = 310.0;
        const float CLOUD_TOP = 610.0;
        const float MAX_CLOUD_DIST = 6200.0;

        float interleavedGradientNoise(vec2 p) {
          return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
        }

        float hgPhase(float cosTheta, float g) {
          float g2 = g * g;
          return 0.079577 * ((1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.001), 1.5));
        }

        float sampleCloudDensity(vec3 truePos) {
          if (truePos.y <= CLOUD_BOTTOM || truePos.y >= CLOUD_TOP) return 0.0;
          float hNorm = (truePos.y - CLOUD_BOTTOM) / (CLOUD_TOP - CLOUD_BOTTOM);
          // Cumulus flat base + rounded fluffy crown profile
          float heightGrad = smoothstep(0.0, 0.18, hNorm) * (1.0 - smoothstep(0.55, 1.0, hNorm));

          vec3 windPos = truePos + vec3(uTime * 11.0, 0.0, uTime * 5.0);
          vec4 shape = texture(uVolumeTex, windPos * vec3(0.00052, 0.0018, 0.00052));
          float coverage = smoothstep(0.41, 0.78, shape.r * heightGrad * 1.32);
          if (coverage <= 0.001) return 0.0;

          float erode = shape.g * 0.28;
          return max(0.0, coverage - erode * (1.0 - heightGrad * 0.45)) * 0.015;
        }

        void main() {
          vec4 ndc = vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
          vec4 viewPos = uInvProj * ndc;
          viewPos /= viewPos.w;
          vec3 rayDir = normalize((uCamWorld * vec4(viewPos.xyz, 0.0)).xyz);

          // Ray slab intersection [CLOUD_BOTTOM .. CLOUD_TOP]
          float camY = uCamPos.y;
          float tStart = 0.0;
          float tEnd = MAX_CLOUD_DIST;

          if (abs(rayDir.y) > 0.0005) {
            float tB = (CLOUD_BOTTOM - camY) / rayDir.y;
            float tT = (CLOUD_TOP - camY) / rayDir.y;
            float tMinSlab = min(tB, tT);
            float tMaxSlab = max(tB, tT);
            tStart = max(0.0, tMinSlab);
            tEnd = min(MAX_CLOUD_DIST, tMaxSlab);
          } else if (camY < CLOUD_BOTTOM || camY > CLOUD_TOP) {
            gl_FragColor = vec4(0.0);
            return;
          }

          if (tEnd <= tStart) {
            gl_FragColor = vec4(0.0);
            return;
          }

          // Cap ray distance to avoid marching infinite horizontal slabs
          float marchLen = min(tEnd - tStart, 3600.0);
          int steps = clamp(uSteps, 12, 36);
          float stepSize = marchLen / float(steps);
          float jitter = interleavedGradientNoise(gl_FragCoord.xy + fract(uTime * 10.0) * 37.0);

          vec3 sunDir = normalize(uSunDir);
          float cosTheta = dot(rayDir, sunDir);
          float phase = mix(hgPhase(cosTheta, -0.25), hgPhase(cosTheta, 0.68), 0.72);
          float silverLining = 0.7 + phase * 3.1;

          vec3 lightEnergy = vec3(0.0);
          float transmittance = 1.0;

          vec3 trueCamPos = uCamPos + vec3(uWorldOriginOffset.x, 0.0, uWorldOriginOffset.y);
          vec3 sunCol = vec3(1.52, 1.12, 0.76) * silverLining;
          vec3 ambientCol = vec3(0.36, 0.45, 0.60);

          for (int i = 0; i < 36; i++) {
            if (i >= steps || transmittance < 0.02) break;
            float t = tStart + (float(i) + jitter) * stepSize;
            vec3 pos = trueCamPos + rayDir * t;

            float d = sampleCloudDensity(pos);
            if (d > 0.0001) {
              // 2-tap directional sun shadow sample inside cloud volume
              float dSun1 = sampleCloudDensity(pos + sunDir * 55.0);
              float dSun2 = sampleCloudDensity(pos + sunDir * 145.0);
              float lightTrans = exp(-(dSun1 * 55.0 + dSun2 * 90.0) * 1.15);
              float powder = 1.0 - exp(-d * stepSize * 2.2);

              float hFactor = clamp((pos.y - CLOUD_BOTTOM) / (CLOUD_TOP - CLOUD_BOTTOM), 0.0, 1.0);
              vec3 sampleLight = mix(ambientCol, sunCol, lightTrans * (0.45 + 0.55 * hFactor) + powder * 0.25);

              float stepTrans = exp(-d * stepSize);
              vec3 integ = (sampleLight - sampleLight * stepTrans) / max(d, 0.0001) * d;
              lightEnergy += transmittance * integ;
              transmittance *= stepTrans;
            }
          }

          // Smooth distance fade into atmospheric horizon haze
          float avgDist = tStart + marchLen * 0.45;
          float horizonFade = 1.0 - smoothstep(2600.0, 5600.0, avgDist);
          float alpha = clamp((1.0 - transmittance) * horizonFade, 0.0, 0.96);

          gl_FragColor = vec4(lightEnergy * horizonFade, alpha);
        }
      `,
    });

    this.quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quadMesh.frustumCulled = false;
    this.cloudScene.add(this.quadMesh);
  }

  public configure(enabled: boolean, steps: number, resolutionScale: number, width: number, height: number): void {
    this.enabled = enabled && steps > 0 && resolutionScale > 0;
    this.steps = steps;
    this.resolutionScale = resolutionScale;
    this.material.uniforms.uSteps.value = steps;
    this.resize(width, height);
  }

  public resize(width: number, height: number): void {
    if (!this.enabled) return;
    const nw = Math.max(120, Math.floor(width * this.resolutionScale));
    const nh = Math.max(68, Math.floor(height * this.resolutionScale));
    if (nw !== this.targetWidth || nh !== this.targetHeight) {
      this.targetWidth = nw;
      this.targetHeight = nh;
      this.renderTarget.setSize(nw, nh);
    }
  }

  public render(
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    elapsedSec: number,
    worldOriginOffset: THREE.Vector3,
  ): THREE.Texture | null {
    if (!this.enabled) return null;

    const u = this.material.uniforms;
    u.uTime.value = elapsedSec;
    u.uCamPos.value.copy(camera.position);
    u.uWorldOriginOffset.value.set(worldOriginOffset.x, worldOriginOffset.z);
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(camera.matrixWorld);

    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(this.renderTarget);
    renderer.clearColor();
    renderer.render(this.cloudScene, this.cloudCamera);
    renderer.setRenderTarget(prevTarget);

    return this.renderTarget.texture;
  }

  public isInsideCloud(worldY: number): boolean {
    return worldY >= 315 && worldY <= 605;
  }

  public dispose(): void {
    this.renderTarget.dispose();
    this.volumeTexture.dispose();
    this.quadMesh.geometry.dispose();
    this.material.dispose();
  }
}
