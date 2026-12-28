export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface AlpineMaterialSample {
  color: RGB;
  roughness: number;
  snowAmount: number;
  rockExposure: number;
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpRGB(a: RGB, b: RGB, t: number): RGB {
  const k = clamp01(t);
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0 || 1e-6));
  return t * t * (3 - 2 * t);
}

export function hash2D(ix: number, iy: number, seed = 0): number {
  const n = Math.sin(ix * 127.1 + iy * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

export function valueNoise2D(x: number, y: number, seed = 0): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hash2D(ix, iy, seed);
  const b = hash2D(ix + 1, iy, seed);
  const c = hash2D(ix, iy + 1, seed);
  const d = hash2D(ix + 1, iy + 1, seed);

  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

export function fbm2D(x: number, y: number, seed = 0, octaves = 5): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2D(x * freq, y * freq, seed + i * 17.3) * amp;
    norm += amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return norm > 0 ? sum / norm : 0;
}

/**
 * Ridged multifractal fBM with hydraulic-erosion-inspired derivative attenuation.
 * Produces sharp alpine arêtes, eroded gullies, and gentle talus aprons instead of conical peaks.
 */
export function erodedMountainHeight(x: number, seed = 1, octaves = 6): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  let weight = 1;
  let slopeAccum = 0;
  const eps = 0.015;

  for (let i = 0; i < octaves; i++) {
    const px = x * freq;
    const py = seed * 0.37 + i * 3.1;
    const n = valueNoise2D(px, py, seed + i * 13.7);
    const nR = valueNoise2D(px + eps, py, seed + i * 13.7);
    const nL = valueNoise2D(px - eps, py, seed + i * 13.7);
    const deriv = Math.abs(nR - nL) / (2 * eps);
    slopeAccum += deriv * 0.14;

    // Sharp ridge crest folded from 1 - |2n - 1|
    let ridge = 1 - Math.abs(n * 2 - 1);
    ridge = ridge * ridge;
    // Hydraulic erosion dampens fine jagged noise inside deep eroded chutes & steep slopes
    const erosionDamp = 1 / (1 + slopeAccum * 0.42);
    ridge *= weight * erosionDamp;
    weight = clamp01(ridge * 1.65);

    sum += ridge * amp;
    freq *= 2.08;
    amp *= 0.48;
  }

  // Broad massing envelope + subtle talus smoothing near base
  const macro = fbm2D(x * 0.42, seed * 0.19, seed + 91, 3);
  const raw = sum * 0.78 + macro * 0.32;
  return clamp01(Math.pow(clamp01(raw), 1.18));
}

export function computeSurfaceNormal(
  heights: readonly number[],
  idx: number,
  scaleX: number,
): { nx: number; ny: number; nz: number } {
  const len = heights.length;
  const iL = Math.max(0, idx - 1);
  const iR = Math.min(len - 1, idx + 1);
  const dhdx = ((heights[iR] ?? 0) - (heights[iL] ?? 0)) / Math.max(1e-4, scaleX * (iR - iL || 1));
  // Steep ridges tilt sideways in screen X and slightly forward in Z for 2.5D relief
  const invLen = 1 / Math.hypot(-dhdx, 1.0, 0.55);
  return {
    nx: -dhdx * invLen,
    ny: 1.0 * invLen,
    nz: 0.55 * invLen,
  };
}

/**
 * Classifies PBR-inspired alpine materials (snow caps, exposed stratified rock, weathered talus scree)
 * from elevation, surface slope, and a procedural weathering mask.
 */
export function classifyAlpineMaterial(
  height01: number,
  slope: number,
  weatherNoise: number,
  snowLine = 0.62,
): AlpineMaterialSample {
  // Snow clings to high ridges and flatter ledges, slides off sheer cliff walls
  const elevationMask = smoothstep(snowLine - 0.12, snowLine + 0.16, height01 + (weatherNoise - 0.5) * 0.14);
  const slopeRetention = 1 - smoothstep(0.45, 1.25, Math.abs(slope));
  const snowAmount = clamp01(elevationMask * (0.28 + 0.72 * slopeRetention));

  // Rock strata shifts from warm lichen/scree near valley floor to cool bare granite up high
  const rockExposure = clamp01(smoothstep(0.28, 0.9, Math.abs(slope)) * 0.7 + height01 * 0.35);

  const valleyScree: RGB = { r: 66, g: 64, b: 68 };
  const bareGranite: RGB = { r: 88, g: 92, b: 102 };
  const ironStrata: RGB = { r: 102, g: 82, b: 72 };
  const snowAlbedo: RGB = { r: 232, g: 236, b: 244 };

  const rockBase = lerpRGB(valleyScree, bareGranite, smoothstep(0.15, 0.75, height01));
  const weatheredRock = lerpRGB(rockBase, ironStrata, clamp01(weatherNoise * 0.55 * rockExposure));
  const color = lerpRGB(weatheredRock, snowAlbedo, snowAmount);
  const roughness = lerp(lerp(0.92, 0.74, rockExposure), 0.52, snowAmount);

  return { color, roughness, snowAmount, rockExposure };
}

/**
 * Multi-octave ocean wave elevation + optional expanding blast ripple ring.
 */
export function computeWaveHeight(
  x: number,
  t: number,
  blastX = -9999,
  blastAgeSec = 999,
  blastAmp = 0,
): number {
  let h =
    Math.sin(x * 0.045 + t * 1.8) * 0.42 +
    Math.sin(x * 0.093 - t * 2.55 + 1.2) * 0.24 +
    Math.sin(x * 0.21 + t * 3.7 + 2.8) * 0.11;

  if (blastAmp > 0.001 && blastAgeSec >= 0 && blastAgeSec < 4.5) {
    const dist = Math.abs(x - blastX);
    const waveFront = blastAgeSec * 190;
    const envelope = Math.exp(-Math.pow((dist - waveFront) / 58, 2)) * Math.exp(-blastAgeSec * 0.95);
    h += Math.sin((dist - waveFront) * 0.18) * envelope * blastAmp;
  }

  return h;
}

/**
 * Pure Rayleigh/Mie-inspired sunset atmospheric scattering color along vertical sky elevation (0=horizon, 1=zenith).
 */
export function sampleAtmosphericColor(elevation01: number, sunDot: number): RGB {
  const e = clamp01(elevation01);
  const zenith: RGB = { r: 16, g: 31, b: 62 };
  const midSky: RGB = { r: 58, g: 72, b: 108 };
  const horizonGlow: RGB = { r: 234, g: 136, b: 74 };
  const mieCore: RGB = { r: 255, g: 214, b: 148 };

  const rayleigh =
    e < 0.42
      ? lerpRGB(horizonGlow, midSky, smoothstep(0.0, 0.42, e))
      : lerpRGB(midSky, zenith, smoothstep(0.42, 1.0, e));

  const mieFactor = Math.pow(clamp01(sunDot), 6.0) * (1 - e * 0.55) * 0.72;
  return lerpRGB(rayleigh, mieCore, mieFactor);
}

/**
 * Volumetric cloud density field with domain warping and soft coverage threshold.
 */
export function sampleCloudDensity(u: number, v: number, timeSec: number): number {
  const driftU = u + timeSec * 0.012;
  const warpX = fbm2D(driftU * 2.2, v * 2.2, 4, 3) - 0.5;
  const warpY = fbm2D(driftU * 2.2 + 5.1, v * 2.2 + 1.9, 9, 3) - 0.5;
  const raw = fbm2D(driftU * 3.4 + warpX * 0.95, v * 2.8 + warpY * 0.7, 21, 5);
  return smoothstep(0.36, 0.70, raw);
}
