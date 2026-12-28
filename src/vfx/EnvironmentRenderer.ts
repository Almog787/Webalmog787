import { Container, Filter, GlProgram, Graphics, Sprite, Texture } from 'pixi.js';
import {
  classifyAlpineMaterial,
  clamp01,
  erodedMountainHeight,
  fbm2D,
  lerp,
  lerpRGB,
  sampleCloudDensity,
  smoothstep,
} from './proceduralEnv';

const PIXI_FILTER_VERT = `
in vec2 aPosition;
out vec2 vTextureCoord;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;

vec4 filterVertexPosition( void )
{
    vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
    position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
    position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
    return vec4(position, 0.0, 1.0);
}

vec2 filterTextureCoord( void )
{
    return aPosition * (uOutputFrame.zw * uInputSize.zw);
}

void main(void)
{
    gl_Position = filterVertexPosition();
    vTextureCoord = filterTextureCoord();
}
`;

const SKY_VOLUMETRIC_FRAG = `
precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform float uTime;
uniform vec2 uSunPos;
uniform float uBlastGlow;
uniform vec2 uBlastPos;

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
        v += a * vnoise(p);
        p = rot * p * 2.03 + vec2(11.3, 4.7);
        a *= 0.5;
    }
    return v;
}

void main(void) {
    vec2 uv = (vTextureCoord * uInputSize.xy) / max(uOutputFrame.zw, vec2(1.0));
    float aspect = uOutputFrame.z / max(uOutputFrame.w, 1.0);
    vec2 p = vec2((uv.x - uSunPos.x) * aspect, uv.y - uSunPos.y);

    // 1. Rayleigh + Mie Atmospheric Scattering sunset sky
    float elev = clamp(1.0 - uv.y / 0.74, 0.0, 1.0);
    vec3 zenith = vec3(0.055, 0.115, 0.245);
    vec3 upperMid = vec3(0.14, 0.24, 0.42);
    vec3 lowerMid = vec3(0.46, 0.34, 0.42);
    vec3 horizon = vec3(0.95, 0.54, 0.30);
    vec3 sunTint = vec3(1.0, 0.86, 0.62);

    vec3 sky = mix(horizon, lowerMid, smoothstep(0.0, 0.26, elev));
    sky = mix(sky, upperMid, smoothstep(0.20, 0.60, elev));
    sky = mix(sky, zenith, smoothstep(0.50, 1.0, elev));

    // Mie forward-scattering golden glow + sun disc
    float sunDist = length(p);
    float mieWide = exp(-sunDist * 2.2) * (0.45 + 0.35 * (1.0 - elev));
    float mieTight = exp(-sunDist * 10.5) * 0.85;
    float sunDisc = smoothstep(0.042, 0.024, sunDist) * 1.35;
    sky += vec3(1.0, 0.56, 0.24) * mieWide * 0.58;
    sky += sunTint * (mieTight * 0.65 + sunDisc);

    // Crisp sub-pixel pinpoint stars near deep zenith
    if (elev > 0.62) {
        vec2 starUv = uv * vec2(170.0, 96.0);
        vec2 starCell = floor(starUv);
        vec2 starLocal = fract(starUv) - 0.5;
        float starRnd = hash21(starCell);
        if (starRnd > 0.985) {
            vec2 offset = vec2(hash21(starCell + 3.7) - 0.5, hash21(starCell + 9.2) - 0.5) * 0.55;
            float d = length(starLocal - offset);
            float point = smoothstep(0.14, 0.02, d);
            float twinkle = 0.65 + 0.35 * sin(uTime * 2.4 + starRnd * 80.0);
            sky += vec3(0.88, 0.93, 1.0) * smoothstep(0.62, 0.96, elev) * point * twinkle * 0.65;
        }
    }

    // 2. Volumetric Multi-Layer Clouds (billowing domain-warped fBM + directional sunset silver lining)
    if (uv.y < 0.72) {
        float horizonFade = smoothstep(0.72, 0.36, uv.y);
        float topFade = smoothstep(0.0, 0.14, uv.y);
        vec2 sunDir = normalize(vec2(uSunPos.x - uv.x, uSunPos.y - uv.y) + 1e-4);

        // Far cirrus wispy streaks stretched horizontally
        vec2 cFar = vec2(uv.x * aspect * 2.6 + uTime * 0.006, uv.y * 8.5);
        float cirrusWarp = fbm(cFar * 1.3 + vec2(0.0, 2.4));
        float cirrus = smoothstep(0.50, 0.80, fbm(cFar + vec2(cirrusWarp * 0.55, cirrusWarp * 0.15)));
        vec3 cirrusCol = mix(vec3(0.72, 0.64, 0.74), sunTint * 1.15, clamp(exp(-sunDist * 2.2) * 1.1, 0.0, 1.0));
        sky = mix(sky, cirrusCol, cirrus * 0.36 * horizonFade * topFade);

        // Mid volumetric cumulus billows with tighter silhouette detail & warm sunset rim
        vec2 cMid = vec2(uv.x * aspect * 2.35 + uTime * 0.011, (uv.y - 0.12) * 4.8);
        float warp = fbm(cMid * 1.65 + vec2(uTime * 0.004, 1.7));
        float detail = fbm(cMid * 3.1 + vec2(warp * 0.9, -warp * 0.5));
        float dCenter = fbm(cMid + vec2(warp * 0.75, -warp * 0.4)) * 0.74 + detail * 0.26;
        float coverageMask = smoothstep(0.08, 0.28, uv.y) * smoothstep(0.68, 0.24, uv.y);
        float density = smoothstep(0.46, 0.74, dCenter) * coverageMask * topFade;

        if (density > 0.002) {
            float dLight = fbm(cMid + sunDir * 0.11 + vec2(warp * 0.75, -warp * 0.4));
            float occ = clamp((dLight - dCenter) * 3.2 + 0.48, 0.0, 1.0);
            float underside = smoothstep(0.14, 0.50, uv.y);
            float rimLight = smoothstep(0.04, 0.28, density) * smoothstep(0.62, 0.18, density);
            float silverLining = rimLight * (0.35 + exp(-sunDist * 1.8) * 1.35);

            vec3 cloudDark = mix(vec3(0.24, 0.25, 0.38), vec3(0.46, 0.31, 0.35), exp(-sunDist * 1.7));
            vec3 cloudLit = mix(vec3(0.95, 0.80, 0.72), vec3(1.08, 0.86, 0.58), exp(-sunDist * 2.0));
            vec3 cloudCol = mix(cloudLit, cloudDark, clamp(occ * 0.72 + underside * 0.28, 0.0, 1.0));
            cloudCol += vec3(1.0, 0.72, 0.42) * silverLining * 0.55;

            // Reactive upward blast illumination on cloud bellies
            if (uBlastGlow > 0.005) {
                float bDist = length(vec2((uv.x - uBlastPos.x) * aspect, uv.y - uBlastPos.y));
                cloudCol += vec3(1.0, 0.58, 0.20) * exp(-bDist * 3.4) * uBlastGlow * (0.4 + density * 0.9);
            }

            float alpha = 1.0 - exp(-density * 2.5);
            sky = mix(sky, cloudCol, alpha * 0.86);
        }
    }

    // 3. Warm Valley Atmospheric Haze near horizon
    float valleyHaze = smoothstep(0.42, 0.78, uv.y);
    vec3 hazeCol = mix(vec3(0.68, 0.50, 0.46), vec3(0.98, 0.68, 0.42), exp(-abs(uv.x - uSunPos.x) * 2.1));
    sky = mix(sky, hazeCol, valleyHaze * 0.34);

    // Subtle water-horizon bounce below ground level in case viewport is taller than world
    if (uv.y >= 0.73) {
        float deep = smoothstep(0.73, 1.0, uv.y);
        sky = mix(vec3(0.11, 0.16, 0.22), vec3(0.03, 0.05, 0.09), deep);
    }

    finalColor = vec4(sky, 1.0);
}
`;

const WAVE_WATER_FRAG = `
precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform float uTime;
uniform float uSunX;
uniform float uBlastX;
uniform float uBlastAge;
uniform float uBlastAmp;

float wHash(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.12);
    return fract(p.x * p.y);
}

float wNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(wHash(i), wHash(i + vec2(1.0, 0.0)), f.x),
        mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), f.x),
        f.y
    );
}

float waveHeight(vec2 p, float t) {
    // Organic horizontal ocean swells + warped noise ripples (no diamond interference grid)
    float h = 0.0;
    h += (wNoise(vec2(p.x * 0.014 + t * 0.28, p.y * 0.085 - t * 0.35)) - 0.5) * 0.85;
    h += (wNoise(vec2(p.x * 0.031 - t * 0.42, p.y * 0.190 + t * 0.48)) - 0.5) * 0.48;
    h += sin(p.y * 0.12 + p.x * 0.008 + t * 1.4) * 0.18;
    h += (wNoise(vec2(p.x * 0.082 + t * 0.65, p.y * 0.420 - t * 0.82)) - 0.5) * 0.22;

    if (uBlastAmp > 0.001 && uBlastAge >= 0.0 && uBlastAge < 4.5) {
        float dist = abs(p.x - uBlastX * 1408.0);
        float front = uBlastAge * 230.0;
        float env = exp(-pow((dist - front) / 68.0, 2.0)) * exp(-uBlastAge * 0.85);
        h += sin((dist - front) * 0.16) * env * uBlastAmp;
    }
    return h;
}

void main(void) {
    vec2 uv = (vTextureCoord * uInputSize.xy) / max(uOutputFrame.zw, vec2(1.0));
    vec2 wp = vec2(uv.x * 1408.0, uv.y * 84.0);
    // Perspective compress distant ripples smoothly toward the horizon
    float zDepth = mix(0.28, 1.0, pow(max(uv.y, 0.001), 0.72));
    vec2 persp = vec2(wp.x / zDepth * 0.45, log(max(uv.y, 0.025) * 28.0) * 62.0);

    float eps = 2.2;
    float hC = waveHeight(persp, uTime);
    float hX = waveHeight(persp + vec2(eps, 0.0), uTime);
    float hY = waveHeight(persp + vec2(0.0, eps * 0.7), uTime);
    vec3 N = normalize(vec3((hC - hX) * 1.45, 1.0, (hC - hY) * 2.15));

    vec3 V = normalize(vec3((0.5 - uv.x) * 0.25, 0.30 + uv.y * 0.42, 1.0));
    vec3 L = normalize(vec3((uSunX - uv.x) * 1.25, 0.19, 0.78));
    vec3 H = normalize(L + V);

    float fresnel = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 3.6);
    fresnel = clamp(fresnel * 0.82 + 0.12, 0.0, 1.0);

    // Rich fjord ocean blues with subtle sunlit trough translucency
    vec3 waterDeep = vec3(0.028, 0.088, 0.155);
    vec3 waterShallow = vec3(0.075, 0.205, 0.268);
    vec3 baseCol = mix(waterDeep, waterShallow, clamp(uv.y * 0.52 + hC * 0.32 + 0.22, 0.0, 1.0));

    // Warm sunset reflection sheen stretched gently across the bay
    vec3 skyRefl = mix(vec3(0.92, 0.54, 0.32), vec3(0.28, 0.34, 0.52), smoothstep(0.0, 0.92, uv.y));
    float sunAlign = exp(-pow((uv.x - uSunX) * (3.1 + uv.y * 2.6), 2.0));
    skyRefl += vec3(1.0, 0.76, 0.42) * sunAlign * 0.58;

    // Shimmering broken sun glitter path along ripple crests
    float spec = pow(max(dot(N, H), 0.0), 72.0) * (0.45 + sunAlign * 1.45);
    float crestFoam = smoothstep(0.32, 0.62, hC) * mix(0.10, 0.32, uv.y);

    // Gentle mist feathering along distant shoreline
    float farMist = smoothstep(0.22, 0.0, uv.y);

    vec3 col = mix(baseCol, skyRefl, fresnel * 0.72);
    col += vec3(1.0, 0.86, 0.62) * spec * 1.25;
    col = mix(col, vec3(0.86, 0.88, 0.92), clamp(crestFoam, 0.0, 0.45));
    col = mix(col, vec3(0.76, 0.56, 0.48), farMist * 0.62);

    float alpha = smoothstep(0.0, 0.09, uv.y);
    finalColor = vec4(col * alpha, alpha);
}
`;

interface ForegroundCloudPuff {
  sprite: Sprite;
  speed: number;
  baseAlpha: number;
  baseTint: number;
  glowAmount: number;
}

interface MountainRangeSpec {
  seed: number;
  baseYRatio: number; // bottom Y relative to world height
  ampRatio: number; // peak height relative to world height
  freq: number;
  snowLine: number;
  hazeColor: { r: number; g: number; b: number };
  hazeMix: number;
  sunDirX: number;
  sunDirY: number;
}

export class EnvironmentRenderer {
  public readonly backgroundContainer = new Container();
  public readonly foregroundCloudLayer = new Container();

  private readonly skyGraphic = new Graphics();
  private readonly skyFilter: Filter;
  private readonly mountainsContainer = new Container();
  private readonly valleyMistLayer = new Container();
  private readonly waterGraphic = new Graphics();
  private readonly waterFilter: Filter;
  private readonly foregroundClouds: ForegroundCloudPuff[] = [];
  private readonly mistSprites: Array<{ sprite: Sprite; speed: number }> = [];

  private worldWidth = 1408;
  private worldHeight = 768;
  private screenW = 1440;
  private screenH = 900;
  private worldOffsetX = 0;
  private worldOffsetY = 0;
  private worldScale = 1;

  private elapsedSec = 0;
  private sunXNorm = 0.24;
  private sunYNorm = 0.34;
  private blastGlow = 0;
  private blastXNorm = 0.5;
  private blastYNorm = 0.6;
  private blastAgeSec = 999;
  private blastAmp = 0;
  private lastStageSeed = -1;

  constructor() {
    this.skyFilter = new Filter({
      glProgram: GlProgram.from({
        vertex: PIXI_FILTER_VERT,
        fragment: SKY_VOLUMETRIC_FRAG,
        name: 'breachline-sky-volumetric',
      }),
      resolution: 0.75,
      resources: {
        skyUniforms: {
          uTime: { value: 0, type: 'f32' },
          uSunPos: { value: { x: this.sunXNorm, y: this.sunYNorm }, type: 'vec2<f32>' },
          uBlastGlow: { value: 0, type: 'f32' },
          uBlastPos: { value: { x: 0.5, y: 0.6 }, type: 'vec2<f32>' },
        },
      },
    });
    this.skyGraphic.filters = [this.skyFilter];

    this.waterFilter = new Filter({
      glProgram: GlProgram.from({
        vertex: PIXI_FILTER_VERT,
        fragment: WAVE_WATER_FRAG,
        name: 'breachline-wave-water',
      }),
      resolution: 1,
      resources: {
        waterUniforms: {
          uTime: { value: 0, type: 'f32' },
          uSunX: { value: this.sunXNorm, type: 'f32' },
          uBlastX: { value: 0.5, type: 'f32' },
          uBlastAge: { value: 999, type: 'f32' },
          uBlastAmp: { value: 0, type: 'f32' },
        },
      },
    });
    this.waterGraphic.filters = [this.waterFilter];

    this.backgroundContainer.addChild(this.skyGraphic);
    this.backgroundContainer.addChild(this.mountainsContainer);
    this.backgroundContainer.addChild(this.valleyMistLayer);
    this.backgroundContainer.addChild(this.waterGraphic);

    this.buildValleyMist();
    this.buildForegroundClouds();
  }

  private createSoftCloudTexture(width: number, height: number, seed: number, warmTint: boolean): Texture {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y++) {
      const ny = y / Math.max(1, height - 1);
      const edgeY = Math.sin(ny * Math.PI);
      const verticalShape = Math.pow(edgeY, 1.35);
      for (let x = 0; x < width; x++) {
        const nx = x / Math.max(1, width - 1);
        const edgeX = Math.sin(nx * Math.PI);
        const mask = Math.pow(edgeX, 1.15) * verticalShape;
        const d = sampleCloudDensity(nx * 1.15 + seed * 0.37, ny * 0.95 + seed * 0.19, seed * 3.1);
        const alpha = clamp01((d - 0.08) * 1.25 * mask);
        const idx = (y * width + x) * 4;

        // Top sunlit warm edge, cool slate-blue underside
        const lit = clamp01(1 - ny * 0.95);
        const r = warmTint ? lerp(175, 255, lit) : lerp(138, 240, lit);
        const g = warmTint ? lerp(150, 224, lit) : lerp(142, 225, lit);
        const b = warmTint ? lerp(155, 198, lit) : lerp(164, 218, lit);

        data[idx] = Math.round(r);
        data[idx + 1] = Math.round(g);
        data[idx + 2] = Math.round(b);
        data[idx + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    return Texture.from(canvas);
  }

  private buildValleyMist(): void {
    this.valleyMistLayer.removeChildren();
    this.mistSprites.length = 0;
    const tex = this.createSoftCloudTexture(256, 64, 5.2, true);
    for (let i = 0; i < 4; i++) {
      const sp = new Sprite(tex);
      sp.anchor.set(0.5, 0.5);
      sp.alpha = 0.22 + (i % 2) * 0.08;
      this.valleyMistLayer.addChild(sp);
      this.mistSprites.push({ sprite: sp, speed: 9 + i * 4 });
    }
  }

  private buildForegroundClouds(): void {
    this.foregroundCloudLayer.removeChildren();
    this.foregroundClouds.length = 0;
    const cloudConfigs = [
      { w: 230, h: 78, x: 260, y: 120, speed: 12, alpha: 0.24, seed: 1.7, warm: true },
      { w: 270, h: 92, x: 640, y: 195, speed: 8.5, alpha: 0.2, seed: 3.9, warm: false },
      { w: 210, h: 74, x: 1090, y: 138, speed: 10.5, alpha: 0.22, seed: 6.4, warm: true },
      { w: 290, h: 86, x: 890, y: 268, speed: 6.5, alpha: 0.14, seed: 8.2, warm: true },
    ];
    for (const cfg of cloudConfigs) {
      const tex = this.createSoftCloudTexture(192, 68, cfg.seed, cfg.warm);
      const sp = new Sprite(tex);
      sp.anchor.set(0.5, 0.5);
      sp.width = cfg.w;
      sp.height = cfg.h;
      sp.x = cfg.x;
      sp.y = cfg.y;
      sp.alpha = cfg.alpha;
      this.foregroundCloudLayer.addChild(sp);
      this.foregroundClouds.push({
        sprite: sp,
        speed: cfg.speed,
        baseAlpha: cfg.alpha,
        baseTint: 0xffffff,
        glowAmount: 0,
      });
    }
  }

  private renderMountainRangeCanvas(w: number, h: number, spec: MountainRangeSpec): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    const data = img.data;

    // 1. Compute hydraulic-erosion skyline silhouette
    const ridgeY = new Float32Array(w);
    const normH = new Float32Array(w);
    const basePixelY = h * spec.baseYRatio;
    const maxAmpPx = h * spec.ampRatio;

    for (let x = 0; x < w; x++) {
      const u = (x / Math.max(1, w - 1)) * spec.freq;
      const e = erodedMountainHeight(u, spec.seed, 6);
      normH[x] = e;
      ridgeY[x] = basePixelY - e * maxAmpPx;
    }

    // Light vector from low sunset sun on upper-left
    const lLen = Math.hypot(spec.sunDirX, spec.sunDirY, 0.52);
    const lx = spec.sunDirX / lLen;
    const ly = spec.sunDirY / lLen;
    const lz = 0.52 / lLen;
    const sunColor = { r: 255, g: 186, b: 122 };
    const skyAmbient = { r: 86, g: 108, b: 152 };

    // 2. Shade every mountain pixel with 2.5D PBR heightfield normals, erosion gullies, strata & snow
    for (let x = 0; x < w; x++) {
      const topY = Math.max(0, Math.floor(ridgeY[x] ?? h));
      const rL = normH[Math.max(0, x - 2)] ?? 0;
      const rR = normH[Math.min(w - 1, x + 2)] ?? 0;
      const ridgeSlopeX = (rR - rL) * 4.8;

      for (let y = topY; y < h; y++) {
        const depthPx = y - topY;
        const depth01 = clamp01(depthPx / Math.max(24, maxAmpPx * 0.95));
        const elev01 = clamp01((basePixelY - y) / Math.max(1, maxAmpPx));

        // Carved interior ridge spurs + vertical hydraulic erosion gullies
        const gx = x / 54;
        const gy = y / 44;
        const gully = fbm2D(gx + ridgeSlopeX * 0.14, gy * 0.65, spec.seed + 19, 4);
        const gullyR = fbm2D(gx + 0.06 + ridgeSlopeX * 0.14, gy * 0.65, spec.seed + 19, 4);
        const gullyD = fbm2D(gx + ridgeSlopeX * 0.14, gy * 0.65 + 0.06, spec.seed + 19, 4);
        const strata = fbm2D(x / 120, y / 16 + gully * 1.1, spec.seed + 41, 3);

        // Micro surface normal derived from skyline slope + interior gully relief
        const nxRaw = -ridgeSlopeX * 0.72 - (gullyR - gully) * 14.5;
        const nyRaw = 0.55 - (gullyD - gully) * 11.0;
        const nzRaw = 0.72;
        const nInv = 1 / Math.hypot(nxRaw, nyRaw, nzRaw);
        const nx = nxRaw * nInv;
        const ny = nyRaw * nInv;
        const nz = nzRaw * nInv;

        const ndotl = clamp01(nx * lx + ny * ly + nz * lz);
        const slopeMag = Math.abs(ridgeSlopeX) * 0.6 + Math.abs(gullyR - gully) * 8.0;
        const mat = classifyAlpineMaterial(elev01 + (strata - 0.5) * 0.08, slopeMag, gully, spec.snowLine);

        // Blinn-Phong specular glint on icy snow & exposed quartz granite
        const hx = lx;
        const hy = ly;
        const hz = lz + 1;
        const hInv = 1 / Math.hypot(hx, hy, hz);
        const ndoth = clamp01((nx * hx + ny * hy + nz * hz) * hInv);
        const specPow = lerp(12, 42, 1 - mat.roughness);
        const specular = Math.pow(ndoth, specPow) * lerp(0.04, 0.34, 1 - mat.roughness);

        // Crevice ambient occlusion inside deep gullies & base of range
        const ao = lerp(0.55, 1.0, smoothstep(0.0, 0.55, gully)) * lerp(1.0, 0.78, depth01);

        // Combine direct warm sunset key + cool sky hemisphere fill + rim highlight on crest
        const rim = smoothstep(8, 0, depthPx) * smoothstep(-0.1, 0.6, ndotl) * 0.35;
        let r = mat.color.r * (skyAmbient.r / 255 * 0.68 * ao + (sunColor.r / 255) * ndotl * 1.18) + sunColor.r * (specular + rim);
        let g = mat.color.g * (skyAmbient.g / 255 * 0.68 * ao + (sunColor.g / 255) * ndotl * 1.06) + sunColor.g * (specular + rim);
        let b = mat.color.b * (skyAmbient.b / 255 * 0.72 * ao + (sunColor.b / 255) * ndotl * 0.96) + sunColor.b * (specular * 0.85 + rim * 0.7);

        // Subtle atmospheric aerial perspective haze rising from valley floor
        const valleyLift = smoothstep(0.65, 0.0, elev01) * 0.42;
        const hazeAlpha = clamp01(spec.hazeMix + valleyLift * (1 - spec.hazeMix));
        const finalRGB = lerpRGB({ r, g, b }, spec.hazeColor, hazeAlpha);

        const idx = (y * w + x) * 4;
        data[idx] = Math.round(clamp01(finalRGB.r / 255) * 255);
        data[idx + 1] = Math.round(clamp01(finalRGB.g / 255) * 255);
        data[idx + 2] = Math.round(clamp01(finalRGB.b / 255) * 255);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  public configureForLevel(stageIndex: number, worldWidth: number, worldHeight: number): void {
    this.worldWidth = worldWidth;
    this.worldHeight = worldHeight;

    if (this.lastStageSeed === stageIndex) return;
    this.lastStageSeed = stageIndex;

    // Slight solar elevation/azimuth variation per stage for visual variety across campaign
    this.sunXNorm = 0.22 + (stageIndex % 3) * 0.11;
    this.sunYNorm = 0.31 + (stageIndex % 2) * 0.06;
    const skyU = this.skyFilter.resources.skyUniforms.uniforms as {
      uSunPos: { x: number; y: number };
    };
    skyU.uSunPos = { x: this.sunXNorm, y: this.sunYNorm };
    (this.waterFilter.resources.waterUniforms.uniforms as { uSunX: number }).uSunX = this.sunXNorm;

    // Rebuild 3 parallax eroded mountain ranges with PBR alpine rock/snow shading
    while (this.mountainsContainer.children.length > 0) {
      const child = this.mountainsContainer.removeChildAt(0);
      if (child instanceof Sprite) {
        child.destroy({ texture: true });
      } else {
        child.destroy();
      }
    }

    const w = 960;
    const h = 360;
    const seedBase = 3 + stageIndex * 7;

    const specs: MountainRangeSpec[] = [
      {
        seed: seedBase + 1,
        baseYRatio: 0.94,
        ampRatio: 0.78,
        freq: 3.4,
        snowLine: 0.56,
        hazeColor: { r: 204, g: 138, b: 112 },
        hazeMix: 0.52,
        sunDirX: -0.78,
        sunDirY: 0.35,
      },
      {
        seed: seedBase + 11,
        baseYRatio: 0.96,
        ampRatio: 0.56,
        freq: 4.5,
        snowLine: 0.64,
        hazeColor: { r: 152, g: 112, b: 108 },
        hazeMix: 0.33,
        sunDirX: -0.82,
        sunDirY: 0.38,
      },
      {
        seed: seedBase + 23,
        baseYRatio: 0.99,
        ampRatio: 0.36,
        freq: 5.2,
        snowLine: 0.78,
        hazeColor: { r: 92, g: 82, b: 92 },
        hazeMix: 0.16,
        sunDirX: -0.85,
        sunDirY: 0.42,
      },
    ];

    for (const s of specs) {
      const tex = Texture.from(this.renderMountainRangeCanvas(w, h, s));
      const sp = new Sprite(tex);
      this.mountainsContainer.addChild(sp);
    }

    this.resize(this.screenW, this.screenH, this.worldOffsetX, this.worldOffsetY, this.worldScale);
  }

  public resize(
    sw: number,
    sh: number,
    worldOffsetX: number,
    worldOffsetY: number,
    worldScale: number,
  ): void {
    this.screenW = Math.max(320, sw);
    this.screenH = Math.max(240, sh);
    this.worldOffsetX = worldOffsetX;
    this.worldOffsetY = worldOffsetY;
    this.worldScale = worldScale;

    // 1. Sky quad covers full screen
    this.skyGraphic.clear();
    this.skyGraphic.rect(0, 0, this.screenW, this.screenH).fill({ color: 0xffffff });

    // 2. Align eroded mountains right behind the coastal fjord horizon (~520 worldY)
    const groundScreenY = this.worldOffsetY + 562 * this.worldScale;
    const waterTopY = this.worldOffsetY + 492 * this.worldScale;
    const waterHeight = Math.max(40, groundScreenY - waterTopY + 12);

    const farSp = this.mountainsContainer.children[0] as Sprite | undefined;
    const midSp = this.mountainsContainer.children[1] as Sprite | undefined;
    const nearSp = this.mountainsContainer.children[2] as Sprite | undefined;

    if (farSp) {
      farSp.width = this.screenW * 1.12;
      farSp.height = Math.max(180, this.screenH * 0.48);
      farSp.x = -this.screenW * 0.06;
      farSp.y = waterTopY - farSp.height * 0.86;
    }
    if (midSp) {
      midSp.width = this.screenW * 1.18;
      midSp.height = Math.max(150, this.screenH * 0.36);
      midSp.x = -this.screenW * 0.09;
      midSp.y = waterTopY - midSp.height * 0.82;
    }
    if (nearSp) {
      nearSp.width = this.screenW * 1.24;
      nearSp.height = Math.max(120, this.screenH * 0.25);
      nearSp.x = -this.screenW * 0.12;
      nearSp.y = groundScreenY - nearSp.height * 0.96;
    }

    // 3. Wave shader ocean/fjord bay sits between the distant mountains and foreground terrain cliff
    this.waterGraphic.clear();
    this.waterGraphic.rect(0, waterTopY, this.screenW, waterHeight).fill({ color: 0x0b2540 });

    // 4. Valley mist band drifts between the mid and near peaks
    for (let i = 0; i < this.mistSprites.length; i++) {
      const m = this.mistSprites[i]!;
      m.sprite.width = this.screenW * (0.42 + (i % 2) * 0.14);
      m.sprite.height = Math.max(44, this.screenH * 0.10);
      m.sprite.x = (i / this.mistSprites.length) * this.screenW * 1.15;
      m.sprite.y = waterTopY - 12 + (i % 2) * 18;
    }
  }

  public notifyBlast(worldX: number, worldY: number, intensity = 1): void {
    this.blastXNorm = clamp01(worldX / Math.max(1, this.worldWidth));
    this.blastYNorm = clamp01(worldY / Math.max(1, this.worldHeight));
    this.blastGlow = Math.min(1.15, Math.max(this.blastGlow, intensity * 0.9));
    this.blastAgeSec = 0;
    this.blastAmp = Math.min(2.6, Math.max(this.blastAmp, intensity * 1.65));

    // Upward light bounce illuminates foreground volumetric clouds directly above blast
    for (const c of this.foregroundClouds) {
      const dist = Math.hypot(c.sprite.x - worldX, (c.sprite.y - worldY) * 1.1);
      if (dist < 480) {
        c.glowAmount = Math.max(c.glowAmount, (1 - dist / 480) * Math.min(1, intensity));
      }
    }
  }

  public setParallaxX(normX: number): void {
    const centered = Math.max(-1, Math.min(1, (normX - 0.5) * 2));
    const farSp = this.mountainsContainer.children[0] as Sprite | undefined;
    const midSp = this.mountainsContainer.children[1] as Sprite | undefined;
    const nearSp = this.mountainsContainer.children[2] as Sprite | undefined;
    if (farSp) farSp.x = -this.screenW * 0.06 - centered * this.screenW * 0.025;
    if (midSp) midSp.x = -this.screenW * 0.09 - centered * this.screenW * 0.048;
    if (nearSp) nearSp.x = -this.screenW * 0.12 - centered * this.screenW * 0.075;
  }

  public notifyAircraftPass(worldX: number, worldY: number, vx: number): boolean {
    let inside = false;
    for (const c of this.foregroundClouds) {
      const dx = worldX - c.sprite.x;
      const dy = worldY - c.sprite.y;
      if (Math.abs(dx) < c.sprite.width * 0.46 && Math.abs(dy) < c.sprite.height * 0.42) {
        inside = true;
        c.glowAmount = Math.max(c.glowAmount, 0.52);
        // Gentle air-wake drift when jet tears through cloud
        c.sprite.x += Math.sign(vx || 1) * 0.95;
      }
    }
    return inside;
  }

  public notifyProjectilePass(worldX: number, worldY: number): void {
    // Subtle wake illumination & push when shells physically fly through volumetric clouds
    for (const c of this.foregroundClouds) {
      const dx = worldX - c.sprite.x;
      const dy = worldY - c.sprite.y;
      if (Math.abs(dx) < c.sprite.width * 0.55 && Math.abs(dy) < c.sprite.height * 0.55) {
        c.glowAmount = Math.max(c.glowAmount, 0.36);
        c.sprite.x += Math.sign(dx || 1) * 0.65;
      }
    }
  }

  public update(dt: number): void {
    this.elapsedSec += dt;
    this.blastAgeSec += dt;
    this.blastGlow = Math.max(0, this.blastGlow - dt * 2.1);
    this.blastAmp = Math.max(0, this.blastAmp - dt * 0.55);

    const skyU = this.skyFilter.resources.skyUniforms.uniforms as {
      uTime: number;
      uBlastGlow: number;
      uBlastPos: { x: number; y: number };
    };
    skyU.uTime = this.elapsedSec;
    skyU.uBlastGlow = this.blastGlow;
    skyU.uBlastPos = { x: this.blastXNorm, y: this.blastYNorm };

    const waterU = this.waterFilter.resources.waterUniforms.uniforms as {
      uTime: number;
      uBlastX: number;
      uBlastAge: number;
      uBlastAmp: number;
    };
    waterU.uTime = this.elapsedSec;
    waterU.uBlastX = this.blastXNorm;
    waterU.uBlastAge = this.blastAgeSec;
    waterU.uBlastAmp = this.blastAmp;

    // Drift valley haze mist
    const mistWrap = this.screenW + 260;
    for (const m of this.mistSprites) {
      m.sprite.x += m.speed * dt;
      if (m.sprite.x > mistWrap) {
        m.sprite.x = -260;
      }
    }

    // Drift foreground volumetric clouds across the upper firing arc
    const cloudWrap = this.worldWidth + 240;
    for (const c of this.foregroundClouds) {
      c.sprite.x += c.speed * dt;
      if (c.sprite.x > cloudWrap) {
        c.sprite.x = -240;
      }
      if (c.glowAmount > 0) {
        c.glowAmount = Math.max(0, c.glowAmount - dt * 1.9);
        c.sprite.alpha = Math.min(0.65, c.baseAlpha + c.glowAmount * 0.25);
        c.sprite.tint = c.glowAmount > 0.08 ? 0xffedd5 : 0xffffff;
      } else {
        c.sprite.alpha = c.baseAlpha;
        c.sprite.tint = 0xffffff;
      }
    }
  }
}
