export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const WORLD_HALF_EXTENT = 1200;
export const BASE_PLATEAU_HEIGHT = 18;
export const BASE_PLATEAU_RADIUS = 88;
export const CITY_PLATEAU_RADIUS = 132;
export const BASE_PLATEAU_BLEND = 190;

export interface WorldMood {
  id: 'sunset' | 'alpine_dawn' | 'amber_dusk' | 'golden_coast';
  label: string;
  sunDir: Vec3;
  sunColor: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  rimColor: number;
  fogColor: number;
  fogDensity: number;
  skyZenith: [number, number, number];
  skyMid: [number, number, number];
  skyHorizon: [number, number, number];
  skyBelow: [number, number, number];
  cloudTint: number;
  exposure: number;
  contrast: number;
  saturation: number;
}

export const WORLD_MOODS: readonly WorldMood[] = [
  {
    id: 'sunset',
    label: 'Golden Sunset',
    sunDir: { x: -0.45, y: 0.24, z: -0.86 },
    sunColor: 0xffbe82,
    sunIntensity: 2.15,
    hemiSky: 0x6f9be0,
    hemiGround: 0x3f2d24,
    hemiIntensity: 0.48,
    rimColor: 0x7cb0f5,
    fogColor: 0x8d8fa8,
    fogDensity: 0.00038,
    skyZenith: [0.04, 0.09, 0.27],
    skyMid: [0.22, 0.34, 0.56],
    skyHorizon: [0.88, 0.54, 0.36],
    skyBelow: [0.54, 0.55, 0.65],
    cloudTint: 0xffe4ce,
    exposure: 0.94,
    contrast: 0.09,
    saturation: 0.14,
  },
  {
    id: 'alpine_dawn',
    label: 'Alpine Dawn',
    sunDir: { x: 0.56, y: 0.32, z: -0.76 },
    sunColor: 0xffe0be,
    sunIntensity: 2.1,
    hemiSky: 0x8cb8f2,
    hemiGround: 0x3b3532,
    hemiIntensity: 0.54,
    rimColor: 0x99ccff,
    fogColor: 0x8ea9c4,
    fogDensity: 0.00034,
    skyZenith: [0.05, 0.16, 0.42],
    skyMid: [0.24, 0.45, 0.72],
    skyHorizon: [0.80, 0.71, 0.66],
    skyBelow: [0.55, 0.66, 0.77],
    cloudTint: 0xfff5ec,
    exposure: 0.92,
    contrast: 0.07,
    saturation: 0.1,
  },
  {
    id: 'amber_dusk',
    label: 'Amber Twilight',
    sunDir: { x: -0.62, y: 0.18, z: -0.76 },
    sunColor: 0xff9b5e,
    sunIntensity: 1.95,
    hemiSky: 0x5c7eb8,
    hemiGround: 0x302421,
    hemiIntensity: 0.44,
    rimColor: 0x6ea0de,
    fogColor: 0x747794,
    fogDensity: 0.00042,
    skyZenith: [0.03, 0.06, 0.21],
    skyMid: [0.16, 0.23, 0.44],
    skyHorizon: [0.84, 0.43, 0.28],
    skyBelow: [0.44, 0.45, 0.56],
    cloudTint: 0xffcbb0,
    exposure: 0.98,
    contrast: 0.12,
    saturation: 0.18,
  },
  {
    id: 'golden_coast',
    label: 'Clear Coast',
    sunDir: { x: 0.28, y: 0.48, z: -0.83 },
    sunColor: 0xfff0d4,
    sunIntensity: 2.25,
    hemiSky: 0x7eb6f5,
    hemiGround: 0x3b4430,
    hemiIntensity: 0.52,
    rimColor: 0xa0d2ff,
    fogColor: 0x89a9c9,
    fogDensity: 0.00031,
    skyZenith: [0.04, 0.18, 0.48],
    skyMid: [0.19, 0.47, 0.78],
    skyHorizon: [0.76, 0.80, 0.84],
    skyBelow: [0.52, 0.65, 0.78],
    cloudTint: 0xffffff,
    exposure: 0.9,
    contrast: 0.08,
    saturation: 0.12,
  },
];

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickWorldMood(seed: number): WorldMood {
  const idx = Math.abs(Math.floor(seed)) % WORLD_MOODS.length;
  return WORLD_MOODS[idx]!;
}

function hash2(ix: number, iz: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);

  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function fbm2D(x: number, z: number, octaves = 5): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2D(x * freq, z * freq);
    norm += amp;
    freq *= 2.04;
    amp *= 0.48;
  }
  return norm > 0 ? sum / norm : 0;
}

/**
 * Domain-warped ridged multifractal terrain function.
 * Deterministic per seedOffset; flat central plateau guaranteed for city/fortress grounding.
 */
export function sampleTerrainHeight(x: number, z: number, seedOffset = 0): number {
  const ox = x + seedOffset * 173.4;
  const oz = z - seedOffset * 91.7;

  // Domain warping bends ridge lines into organic alpine spurs instead of parallel cones
  const warpX = (fbm2D(ox * 0.0012 + 3.1, oz * 0.0012 - 1.4, 3) - 0.5) * 240;
  const warpZ = (fbm2D(ox * 0.0012 - 5.2, oz * 0.0012 + 2.8, 3) - 0.5) * 240;
  const wx = ox + warpX;
  const wz = oz + warpZ;

  // Rotate mountain amphitheater angle subtly per world seed
  const rot = (seedOffset % 17) * 0.37;
  const rx = x * Math.cos(rot) - z * Math.sin(rot);
  const rz = x * Math.sin(rot) + z * Math.cos(rot);

  const rCenter = Math.hypot(x, z);
  const plateauT = 1 - smoothstep(BASE_PLATEAU_RADIUS, BASE_PLATEAU_RADIUS + BASE_PLATEAU_BLEND, rCenter);

  const ridgeBase = fbm2D(wx * 0.0017, wz * 0.0017, 4);
  const ridged = 1 - Math.abs(fbm2D(wx * 0.0031 + 4.1, wz * 0.0031 - 2.3, 4) * 2 - 1);
  const erodedPeak = Math.pow(ridged, 1.9) * 210;
  const detail = (fbm2D(ox * 0.011, oz * 0.011, 3) - 0.5) * 16;

  // Wide open shimmering coastal sea bay around the central island; tall alpine amphitheater behind
  const bayCarve = smoothstep(145, 340, rCenter);
  const ringFactor = smoothstep(230, 560, rCenter);
  const outerFade = 1 - smoothstep(980, 1340, rCenter);

  const approachCorridor =
    rz > 90 && rz < 720
      ? 1 - 0.85 * (1 - smoothstep(125, 345, Math.abs(rx)))
      : 1;

  const northBoost = rz < -95 ? 1 + smoothstep(-95, -520, rz) * 1.05 : 0.25;

  let naturalH =
    -15 +
    (ridgeBase * 36 + erodedPeak * ringFactor * northBoost) * bayCarve * approachCorridor +
    detail * ringFactor * northBoost;

  // Random flanking headlands / islets so each seed has a unique coastline
  const ang1 = (seedOffset * 1.7) % (Math.PI * 2);
  const eastX = Math.cos(ang1 * 0.1 + 0.2) * 435;
  const eastZ = Math.sin(ang1 * 0.1 - 0.25) * 435;
  const westX = -eastX * 0.96;
  const westZ = -Math.abs(eastZ) * 0.5 - 60;
  const eastIsland = Math.exp(-((x - eastX) ** 2 + (z - eastZ) ** 2) / (145 * 145)) * 64;
  const westIsland = Math.exp(-((x - westX) ** 2 + (z - westZ) ** 2) / (155 * 155)) * 68;
  naturalH += (eastIsland + westIsland) * approachCorridor;

  naturalH = -15 + (naturalH + 15) * Math.max(0.18, outerFade);

  return naturalH * (1 - plateauT) + BASE_PLATEAU_HEIGHT * plateauT;
}

export interface ErodedTerrainField {
  seed: number;
  segments: number;
  halfExtent: number;
  heights: Float32Array;
  baseHeights: Float32Array;
}

/**
 * Generates a real particle hydraulic-erosion + thermal talus smoothed heightmap grid (129x129)
 * inspired by tessapower/hydraulic-erosion & bigbigbig2/threeErosion, keeping the central city
 * peninsula flat and elevated cleanly above the ocean.
 */
export function generateErodedHeightmap(
  seed: number,
  segments = 128,
  halfExtent = WORLD_HALF_EXTENT,
  droplets = 2800,
): ErodedTerrainField {
  const size = segments + 1;
  const heights = new Float32Array(size * size);
  const step = (halfExtent * 2) / segments;
  const seedOffset = ((seed % 10000) / 100) + 1.37;

  // 1. Seed initial domain-warped ridged multifractal heightfield with flat city peninsula
  for (let iz = 0; iz < size; iz++) {
    const z = -halfExtent + iz * step;
    for (let ix = 0; ix < size; ix++) {
      const x = -halfExtent + ix * step;
      const rCenter = Math.hypot(x, z);
      const cityT = 1 - smoothstep(CITY_PLATEAU_RADIUS - 18, CITY_PLATEAU_RADIUS + 85, rCenter);

      const hRaw = sampleTerrainHeight(x, z, seedOffset);
      heights[iz * size + ix] = hRaw * (1 - cityT) + BASE_PLATEAU_HEIGHT * cityT;
    }
  }

  // 2. Real droplet hydraulic erosion carving dendritic valleys & gullies across mountain flanks
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const inertia = 0.25;
  const sedimentCapacityFactor = 3.2;
  const minCapacity = 0.01;
  const erodeSpeed = 0.28;
  const depositSpeed = 0.22;
  const evaporateSpeed = 0.04;
  const gravity = 4.0;
  const maxLifetime = 26;

  for (let d = 0; d < droplets; d++) {
    let px = 4 + rng() * (segments - 9);
    let pz = 4 + rng() * (segments - 9);

    // Protect flat city peninsula center from erosion cuts
    const wx0 = -halfExtent + px * step;
    const wz0 = -halfExtent + pz * step;
    if (Math.hypot(wx0, wz0) < CITY_PLATEAU_RADIUS + 18) continue;

    let dirX = 0;
    let dirZ = 0;
    let speed = 1;
    let water = 1;
    let sediment = 0;

    for (let life = 0; life < maxLifetime; life++) {
      const nodeX = Math.floor(px);
      const nodeZ = Math.floor(pz);
      if (nodeX < 1 || nodeX >= segments - 1 || nodeZ < 1 || nodeZ >= segments - 1) break;

      const u = px - nodeX;
      const v = pz - nodeZ;
      const idx = nodeZ * size + nodeX;

      const hNW = heights[idx]!;
      const hNE = heights[idx + 1]!;
      const hSW = heights[idx + size]!;
      const hSE = heights[idx + size + 1]!;

      const gradX = (hNE - hNW) * (1 - v) + (hSE - hSW) * v;
      const gradZ = (hSW - hNW) * (1 - u) + (hSE - hNE) * u;
      const height = hNW * (1 - u) * (1 - v) + hNE * u * (1 - v) + hSW * (1 - u) * v + hSE * u * v;

      if (height < 2.0) break; // reached sea level

      dirX = dirX * inertia - gradX * (1 - inertia);
      dirZ = dirZ * inertia - gradZ * (1 - inertia);
      const len = Math.hypot(dirX, dirZ);
      if (len < 0.0001) break;
      dirX /= len;
      dirZ /= len;

      px += dirX;
      pz += dirZ;
      if (px < 1 || px >= segments - 2 || pz < 1 || pz >= segments - 2) break;

      // Never erode into city pad
      const nwx = -halfExtent + px * step;
      const nwz = -halfExtent + pz * step;
      if (Math.hypot(nwx, nwz) < CITY_PLATEAU_RADIUS + 14) break;

      const nX = Math.floor(px);
      const nZ = Math.floor(pz);
      const nu = px - nX;
      const nv = pz - nZ;
      const nIdx = nZ * size + nX;
      const newH =
        heights[nIdx]! * (1 - nu) * (1 - nv) +
        heights[nIdx + 1]! * nu * (1 - nv) +
        heights[nIdx + size]! * (1 - nu) * nv +
        heights[nIdx + size + 1]! * nu * nv;

      const deltaH = newH - height;
      const capacity = Math.max(-deltaH * speed * water * sedimentCapacityFactor, minCapacity);

      if (sediment > capacity || deltaH > 0) {
        const amountToDeposit = deltaH > 0 ? Math.min(deltaH, sediment) : (sediment - capacity) * depositSpeed;
        sediment -= amountToDeposit;
        heights[idx]! += amountToDeposit * (1 - u) * (1 - v);
        heights[idx + 1]! += amountToDeposit * u * (1 - v);
        heights[idx + size]! += amountToDeposit * (1 - u) * v;
        heights[idx + size + 1]! += amountToDeposit * u * v;
      } else {
        const amountToErode = Math.min((capacity - sediment) * erodeSpeed, -deltaH);
        const clampedErode = Math.min(amountToErode, 1.4);
        heights[idx]! -= clampedErode * (1 - u) * (1 - v);
        heights[idx + 1]! -= clampedErode * u * (1 - v);
        heights[idx + size]! -= clampedErode * (1 - u) * v;
        heights[idx + size + 1]! -= clampedErode * u * v;
        sediment += clampedErode;
      }

      speed = Math.sqrt(Math.max(0.01, speed * speed + Math.max(0, -deltaH) * gravity));
      water *= 1 - evaporateSpeed;
      if (water < 0.05) break;
    }
  }

  // 3. One fast pass of thermal talus smoothing on extreme mountain spires for realistic scree slopes
  const talus = 18.0;
  for (let iz = 1; iz < segments; iz++) {
    const z = -halfExtent + iz * step;
    for (let ix = 1; ix < segments; ix++) {
      const x = -halfExtent + ix * step;
      if (Math.hypot(x, z) < CITY_PLATEAU_RADIUS + 18) continue;
      const idx = iz * size + ix;
      const h = heights[idx]!;
      if (h < 10) continue;
      const avgN = (heights[idx - 1]! + heights[idx + 1]! + heights[idx - size]! + heights[idx + size]!) * 0.25;
      const diff = h - avgN;
      if (diff > talus) {
        heights[idx] = h - (diff - talus) * 0.35;
      }
    }
  }

  // Final crisp flat clamp for city peninsula
  for (let iz = 0; iz < size; iz++) {
    const z = -halfExtent + iz * step;
    for (let ix = 0; ix < size; ix++) {
      const x = -halfExtent + ix * step;
      const rCenter = Math.hypot(x, z);
      if (rCenter <= CITY_PLATEAU_RADIUS - 6) {
        heights[iz * size + ix] = BASE_PLATEAU_HEIGHT;
      }
    }
  }

  return {
    seed,
    segments,
    halfExtent,
    heights,
    baseHeights: new Float32Array(heights),
  };
}

export function sampleErodedHeight(field: ErodedTerrainField, x: number, z: number): number {
  const { segments, halfExtent, heights } = field;
  const size = segments + 1;
  const step = (halfExtent * 2) / segments;
  const gx = (x + halfExtent) / step;
  const gz = (z + halfExtent) / step;
  if (gx <= 0 || gx >= segments || gz <= 0 || gz >= segments) return -14;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const u = gx - ix;
  const v = gz - iz;
  const idx = iz * size + ix;
  const h00 = heights[idx]!;
  const h10 = heights[idx + 1]!;
  const h01 = heights[idx + size]!;
  const h11 = heights[idx + size + 1]!;
  return h00 * (1 - u) * (1 - v) + h10 * u * (1 - v) + h01 * (1 - u) * v + h11 * u * v;
}

export function sampleErodedNormal(field: ErodedTerrainField, x: number, z: number): Vec3 {
  const e = 8.0;
  const hL = sampleErodedHeight(field, x - e, z);
  const hR = sampleErodedHeight(field, x + e, z);
  const hD = sampleErodedHeight(field, x, z - e);
  const hU = sampleErodedHeight(field, x, z + e);
  const nx = hL - hR;
  const ny = 2 * e;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

export function sampleTerrainNormal(x: number, z: number, seedOffset = 0): Vec3 {
  const e = 3.5;
  const hL = sampleTerrainHeight(x - e, z, seedOffset);
  const hR = sampleTerrainHeight(x + e, z, seedOffset);
  const hD = sampleTerrainHeight(x, z - e, seedOffset);
  const hU = sampleTerrainHeight(x, z + e, seedOffset);
  const nx = hL - hR;
  const ny = 2 * e;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

export interface RGB {
  r: number;
  g: number;
  b: number;
}

/**
 * Classifies PBR terrain biome color (sRGB 0..1) by elevation, slope normal.y, and distance from the city pad.
 */
export function classifyTerrainColor(
  height: number,
  normalY: number,
  x: number,
  z: number,
  cityRadius = BASE_PLATEAU_RADIUS,
): RGB {
  const rCenter = Math.hypot(x, z);

  // Underwater / sandy seabed
  if (height < 0.8) {
    return { r: 0.24, g: 0.26, b: 0.22 };
  }
  // Warm coastal beach sand & rocky shoreline
  if (height < 6.2) {
    const t = smoothstep(0.8, 6.2, height);
    return {
      r: 0.56 - t * 0.16,
      g: 0.49 - t * 0.11,
      b: 0.34 - t * 0.1,
    };
  }

  // Urban concrete/asphalt plateau directly beneath the procedural city
  if (rCenter < cityRadius - 10) {
    const grain = (hash2(Math.floor(x * 0.45), Math.floor(z * 0.45)) - 0.5) * 0.04;
    if (rCenter < cityRadius - 24) {
      return { r: 0.27 + grain, g: 0.28 + grain, b: 0.30 + grain };
    }
    const edgeT = smoothstep(cityRadius - 24, cityRadius - 10, rCenter);
    return {
      r: 0.27 * (1 - edgeT) + 0.22 * edgeT + grain,
      g: 0.28 * (1 - edgeT) + 0.34 * edgeT + grain,
      b: 0.30 * (1 - edgeT) + 0.16 * edgeT + grain,
    };
  }

  const slope = 1 - normalY; // 0 flat, 1 vertical cliff
  const rockMask = smoothstep(0.14, 0.42, slope);
  const snowMask =
    smoothstep(70, 114, height) * (1 - smoothstep(0.30, 0.55, slope));

  // Rich saturated alpine emerald/pine meadow
  let r = 0.20;
  let g = 0.35;
  let b = 0.14;

  const meadowNoise = (fbm2D(x * 0.022, z * 0.022, 2) - 0.5) * 0.08;
  r += meadowNoise * 0.6;
  g += meadowNoise;
  b += meadowNoise * 0.4;

  // Higher altitude shifts grass to rugged tawny alpine tundra
  const tundraT = smoothstep(32, 72, height);
  r = r * (1 - tundraT) + 0.34 * tundraT;
  g = g * (1 - tundraT) + 0.31 * tundraT;
  b = b * (1 - tundraT) + 0.22 * tundraT;

  // Exposed dark slate granite cliff rock on steep faces
  const rockShade = 0.27 + Math.min(0.15, height * 0.0012);
  r = r * (1 - rockMask) + (rockShade + 0.02) * rockMask;
  g = g * (1 - rockMask) + (rockShade + 0.01) * rockMask;
  b = b * (1 - rockMask) + (rockShade + 0.035) * rockMask;

  // Alpine sunlit snow caps on high flatter ridges
  r = r * (1 - snowMask) + 0.90 * snowMask;
  g = g * (1 - snowMask) + 0.92 * snowMask;
  b = b * (1 - snowMask) + 0.97 * snowMask;

  return {
    r: Math.max(0, Math.min(1, r)),
    g: Math.max(0, Math.min(1, g)),
    b: Math.max(0, Math.min(1, b)),
  };
}
