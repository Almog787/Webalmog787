import * as THREE from 'three';
import { ATMOSPHERE_GLSL, SUN_DIRECTION } from '../shaders/atmosphere';
import { DEFAULT_WORLD_SEED, sampleTerrainHeight } from './terrainMath';

const HEIGHT_GRID_SIZE = 96;
const HEIGHT_WINDOW_SPAN = 3600; // meters covered around center

export class Ocean {
  public readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly heightData: Uint8Array;
  private readonly heightTexture: THREE.DataTexture;
  private readonly worldOriginOffset: THREE.Vector3;

  private lastSampleCenterX = Number.NaN;
  private lastSampleCenterZ = Number.NaN;
  private mapWorldOriginX = 0;
  private mapWorldOriginZ = 0;
  private seed = DEFAULT_WORLD_SEED;

  constructor(worldOriginOffset: THREE.Vector3) {
    this.worldOriginOffset = worldOriginOffset;

    this.heightData = new Uint8Array(HEIGHT_GRID_SIZE * HEIGHT_GRID_SIZE * 4);
    this.heightTexture = new THREE.DataTexture(
      this.heightData,
      HEIGHT_GRID_SIZE,
      HEIGHT_GRID_SIZE,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    this.heightTexture.magFilter = THREE.LinearFilter;
    this.heightTexture.minFilter = THREE.LinearFilter;
    this.heightTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.heightTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.heightTexture.needsUpdate = true;

    const geometry = new THREE.PlaneGeometry(7600, 7600, 128, 128);
    geometry.rotateX(-Math.PI / 2);

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uWorldOriginOffset: { value: new THREE.Vector2(worldOriginOffset.x, worldOriginOffset.z) },
        uSunDir: { value: SUN_DIRECTION.clone() },
        uSunIntensity: { value: 1.0 },
        uHeightTex: { value: this.heightTexture },
        uHeightMapBounds: { value: new THREE.Vector3(0, 0, HEIGHT_WINDOW_SPAN) },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform vec2 uWorldOriginOffset;
        uniform sampler2D uHeightTex;
        uniform vec3 uHeightMapBounds;

        varying vec3 vWorldPos;
        varying vec3 vTrueWorldPos;
        varying vec3 vWaveNormal;
        varying float vCrestFoam;
        varying float vWaterDepth;

        float sampleDepth(vec2 trueXZ) {
          vec2 uv = (trueXZ - uHeightMapBounds.xy) / uHeightMapBounds.z + 0.5;
          float edgeDist = max(abs(uv.x - 0.5), abs(uv.y - 0.5));
          float edgeFade = smoothstep(0.42, 0.5, edgeDist);
          vec2 clampedUv = clamp(uv, 0.01, 0.99);
          float enc = texture2D(uHeightTex, clampedUv).r;
          float terrainH = enc * 120.0 - 60.0;
          return mix(-terrainH, 40.0, edgeFade);
        }

        void addGerstnerWave(
          vec2 p,
          vec2 dir,
          float steepness,
          float wavelength,
          float speedScale,
          float atten,
          inout vec3 disp,
          inout vec3 tangent,
          inout vec3 binormal
        ) {
          float k = 6.2831853 / wavelength;
          float c = sqrt(9.81 / k) * speedScale;
          vec2 d = normalize(dir);
          float f = k * (dot(d, p) - c * uTime);
          float a = (steepness / k) * atten;

          float cosf = cos(f);
          float sinf = sin(f);

          disp.x += d.x * (a * cosf);
          disp.y += a * sinf;
          disp.z += d.y * (a * cosf);

          tangent += vec3(
            -d.x * d.x * (steepness * atten * sinf),
             d.x * (steepness * atten * cosf),
            -d.x * d.y * (steepness * atten * sinf)
          );
          binormal += vec3(
            -d.x * d.y * (steepness * atten * sinf),
             d.y * (steepness * atten * cosf),
            -d.y * d.y * (steepness * atten * sinf)
          );
        }

        void main() {
          vec4 localWorld = modelMatrix * vec4(position, 1.0);
          vec2 trueXZ = localWorld.xz + uWorldOriginOffset;
          float depth = sampleDepth(trueXZ);
          float shallowAtten = mix(0.18, 1.0, smoothstep(-1.0, 14.0, depth));

          vec3 disp = vec3(0.0);
          vec3 tangent = vec3(1.0, 0.0, 0.0);
          vec3 binormal = vec3(0.0, 0.0, 1.0);

          // 5 non-collinear Gerstner wave trains
          addGerstnerWave(trueXZ, vec2(0.88, 0.47), 0.16, 78.0, 1.00, shallowAtten, disp, tangent, binormal);
          addGerstnerWave(trueXZ, vec2(0.42, -0.91), 0.13, 46.0, 1.06, shallowAtten, disp, tangent, binormal);
          addGerstnerWave(trueXZ, vec2(-0.74, 0.67), 0.10, 29.0, 1.12, shallowAtten, disp, tangent, binormal);
          addGerstnerWave(trueXZ, vec2(0.95, -0.31), 0.07, 17.5, 1.18, shallowAtten, disp, tangent, binormal);
          addGerstnerWave(trueXZ, vec2(-0.22, -0.97), 0.05, 10.5, 1.24, shallowAtten, disp, tangent, binormal);

          vec3 displacedLocal = localWorld.xyz + disp;
          vWorldPos = displacedLocal;
          vTrueWorldPos = vec3(trueXZ.x + disp.x, displacedLocal.y, trueXZ.y + disp.z);
          vWaveNormal = normalize(cross(binormal, tangent));
          vCrestFoam = clamp((disp.y - 0.65) * 0.72, 0.0, 1.0);
          vWaterDepth = depth;

          gl_Position = projectionMatrix * viewMatrix * vec4(displacedLocal, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform sampler2D uHeightTex;
        uniform vec3 uHeightMapBounds;

        varying vec3 vWorldPos;
        varying vec3 vTrueWorldPos;
        varying vec3 vWaveNormal;
        varying float vCrestFoam;
        varying float vWaterDepth;

        ${ATMOSPHERE_GLSL}

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float valueNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
            mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }

        void main() {
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          // Fine animated capillary ripple detail on normal
          float r1 = valueNoise(vTrueWorldPos.xz * 0.22 + vec2(uTime * 0.35, uTime * 0.18));
          float r2 = valueNoise(vTrueWorldPos.xz * 0.55 - vec2(uTime * 0.26, uTime * 0.42));
          vec3 microPerturb = vec3((r1 - 0.5) * 0.12, 0.0, (r2 - 0.5) * 0.12);
          vec3 N = normalize(vWaveNormal + microPerturb);

          float NdotV = max(dot(N, V), 0.001);
          // Schlick Fresnel for water (IOR ~ 1.333 => F0 ~ 0.02)
          float fresnel = 0.02 + 0.98 * pow(1.0 - NdotV, 5.0);

          // Water body absorption: translucent turquoise shallows -> deep oceanic navy
          float depthBlend = smoothstep(0.5, 22.0, max(vWaterDepth, 0.0));
          vec3 shallowWater = vec3(0.07, 0.43, 0.46);
          vec3 deepWater = vec3(0.015, 0.08, 0.19);
          vec3 bodyColor = mix(shallowWater, deepWater, depthBlend);

          // Subsurface wave-crest scatter when looking toward golden sun
          float sunAlign = pow(max(dot(-V, L), 0.0), 3.0);
          bodyColor += vec3(0.04, 0.26, 0.25) * sunAlign * (0.4 + 0.6 * (1.0 - depthBlend));

          vec3 reflDir = reflect(-V, N);
          reflDir.y = max(reflDir.y, 0.01);
          vec3 skyRefl = computeSkyRadiance(reflDir, L);

          vec3 waterCol = mix(bodyColor, skyRefl, clamp(fresnel * 1.05, 0.04, 0.94));

          // Tight solar glint specular highlight
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), 420.0);
          float broadSpec = pow(max(dot(N, H), 0.0), 48.0);
          waterCol += vec3(3.2, 2.35, 1.45) * spec + vec3(0.65, 0.42, 0.22) * broadSpec * 0.22;

          // Shoreline surf band + whitecap wave crest foam (restricted cleanly to coastal shallows)
          float foamNoise = valueNoise(vTrueWorldPos.xz * 0.16 + vec2(uTime * 0.25, -uTime * 0.2));
          float shoreWave = sin(vWaterDepth * 1.4 - uTime * 2.2) * 0.5 + 0.5;
          float shoreBand = smoothstep(-0.4, 0.35, vWaterDepth) * (1.0 - smoothstep(0.6, 3.8, vWaterDepth));
          float shoreFoam = shoreBand * smoothstep(0.32, 0.78, shoreWave * 0.65 + foamNoise * 0.55);
          float crestFoam = smoothstep(0.35, 0.85, vCrestFoam * (0.65 + 0.5 * foamNoise)) * smoothstep(1.5, 8.0, vWaterDepth);
          float totalFoam = clamp(shoreFoam + crestFoam * 0.72, 0.0, 0.9);
          waterCol = mix(waterCol, vec3(0.88, 0.92, 0.96), totalFoam);

          vec3 viewToFrag = vWorldPos - cameraPosition;
          float distToFrag = length(viewToFrag);
          vec3 viewDirNorm = viewToFrag / max(distToFrag, 0.0001);
          waterCol = applyAerialPerspective(waterCol, distToFrag, 0.0, viewDirNorm, L);

          gl_FragColor = vec4(waterCol, 1.0);
        }
      `,
    });

    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'OceanSurface';
    this.mesh.position.y = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }

  public setSeed(seed: number): void {
    this.seed = seed;
    this.lastSampleCenterX = Number.NaN;
    this.lastSampleCenterZ = Number.NaN;
  }

  public update(elapsedSec: number, jetWorldX: number, jetWorldZ: number): void {
    const mat = this.mesh.material;
    mat.uniforms.uTime.value = elapsedSec;
    mat.uniforms.uWorldOriginOffset.value.set(this.worldOriginOffset.x, this.worldOriginOffset.z);

    // Keep ocean mesh centered smoothly under aircraft in scene space (grid-snapped to prevent vertex swimming)
    const snap = 7600 / 128;
    const localCenterX = Math.round((jetWorldX - this.worldOriginOffset.x) / snap) * snap;
    const localCenterZ = Math.round((jetWorldZ - this.worldOriginOffset.z) / snap) * snap;
    this.mesh.position.set(localCenterX, 0, localCenterZ);

    // Refresh local shoreline depth lookup texture only when jet travels > 160m
    if (
      Number.isNaN(this.lastSampleCenterX) ||
      Math.hypot(jetWorldX - this.lastSampleCenterX, jetWorldZ - this.lastSampleCenterZ) > 160
    ) {
      this.refreshHeightTexture(jetWorldX, jetWorldZ);
    }
  }

  private refreshHeightTexture(centerX: number, centerZ: number): void {
    this.lastSampleCenterX = centerX;
    this.lastSampleCenterZ = centerZ;
    this.mapWorldOriginX = centerX;
    this.mapWorldOriginZ = centerZ;
    this.mesh.material.uniforms.uHeightMapBounds.value.set(
      this.mapWorldOriginX,
      this.mapWorldOriginZ,
      HEIGHT_WINDOW_SPAN,
    );

    const half = HEIGHT_WINDOW_SPAN * 0.5;
    let ptr = 0;
    for (let j = 0; j < HEIGHT_GRID_SIZE; j++) {
      const wz = centerZ - half + (j / (HEIGHT_GRID_SIZE - 1)) * HEIGHT_WINDOW_SPAN;
      for (let i = 0; i < HEIGHT_GRID_SIZE; i++) {
        const wx = centerX - half + (i / (HEIGHT_GRID_SIZE - 1)) * HEIGHT_WINDOW_SPAN;
        const h = sampleTerrainHeight(wx, wz, this.seed);
        // Encode terrain height [-60..+60] -> [0..255]
        const norm = Math.max(0, Math.min(255, Math.round(((h + 60) / 120) * 255)));
        this.heightData[ptr++] = norm;
        this.heightData[ptr++] = norm;
        this.heightData[ptr++] = norm;
        this.heightData[ptr++] = 255;
      }
    }
    this.heightTexture.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.heightTexture.dispose();
  }
}
