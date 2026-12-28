import type { ChunkGeometryPayload, TargetSpec } from '../types';

export const CHUNK_SIZE = 512;
export const BASIN_CELL_SIZE = 1600;
export const DEFAULT_WORLD_SEED = 10420;
const SKIRT_DROP = 30;

function fract(x: number): number {
  return x - Math.floor(x);
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function hash2D(ix: number, iz: number, seed: number): number {
  const h = Math.sin(ix * 127.1 + iz * 311.7 + seed * 17.13) * 43758.5453123;
  return fract(h);
}

/**
 * Value noise with analytical spatial partial derivatives (val in [0..1], dx, dz).
 */
function valueNoiseD(x: number, z: number, seed: number): [number, number, number] {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;

  // Quintic C2 interpolation for smooth normals without grid creases
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const dux = 30 * fx * fx * (fx * (fx - 2) + 1);
  const duz = 30 * fz * fz * (fz * (fz - 2) + 1);

  const a = hash2D(ix, iz, seed);
  const b = hash2D(ix + 1, iz, seed);
  const c = hash2D(ix, iz + 1, seed);
  const d = hash2D(ix + 1, iz + 1, seed);

  const k0 = a;
  const k1 = b - a;
  const k2 = c - a;
  const k3 = a - b - c + d;

  const val = k0 + k1 * ux + k2 * uz + k3 * ux * uz;
  const dx = (k1 + k3 * uz) * dux;
  const dz = (k2 + k3 * ux) * duz;
  return [val, dx, dz];
}

/**
 * Ridged multifractal + analytical gradient pseudo-erosion.
 * Returns elevation in meters (sea level = 0, valleys ~ -65m, alpine peaks ~ 420m).
 */
function sampleErodedMountainHeight(wx: number, wz: number, seed: number): number {
  // Domain warp for organic river channels and twisted ridge spurs
  const [wx0] = valueNoiseD(wx * 0.00055 + 11.3, wz * 0.00055 - 7.1, seed + 3);
  const [wz0] = valueNoiseD(wx * 0.00055 - 5.9, wz * 0.00055 + 19.7, seed + 11);
  const px = wx + (wx0 - 0.5) * 420;
  const pz = wz + (wz0 - 0.5) * 420;

  // Macro continental mask: keeps starting bay (-300..+600 Z, +-700 X) open ocean
  // while framing coastline & peninsula ridges all around.
  const [contVal] = valueNoiseD(px * 0.00038, pz * 0.00038, seed + 29);
  let continental = (contVal - 0.44) * 2.15;

  // Guarantee starting bay around (wx: 0, wz: -200) is open ocean bay leading to coastal harbor
  const bayDist = Math.hypot(wx * 0.65, (wz + 120) * 0.85);
  const bayCarve = 1 - smoothstep(320, 740, bayDist);

  // Guarantee prime coastal city & mountain ridge corridor behind z = -1050..-2400
  const coastalLandingDist = Math.hypot(wx * 0.7, wz + 1680);
  const coastalBoost = 1 - smoothstep(560, 1280, coastalLandingDist);
  continental = Math.max(continental, coastalBoost * 1.18 - 0.12);

  if (continental < -0.52 && bayCarve <= 0.01) {
    return -55 + continental * 25;
  }

  // Ridged multifractal fBM with analytical-gradient pseudo-erosion
  let sum = 0;
  let amp = 1.0;
  let freq = 0.00092;
  let weight = 1.0;
  let gradX = 0;
  let gradZ = 0;

  for (let i = 0; i < 5; i++) {
    const [n, dx, dz] = valueNoiseD(px * freq, pz * freq, seed + 101 + i * 37);
    const centered = n * 2 - 1;
    // Sharp ridge crease via 1 - |n|
    const sign = centered >= 0 ? -1 : 1;
    const ridge = 1 - Math.abs(centered);
    const r2 = ridge * ridge;

    // Accumulate analytical slope gradients to simulate hydraulic gully erosion
    const rGradScale = 2 * ridge * sign * freq;
    gradX += dx * rGradScale * amp;
    gradZ += dz * rGradScale * amp;

    const gradMag = Math.hypot(gradX, gradZ);
    const erosionAttenuation = 1 / (1 + gradMag * 280);

    const contrib = r2 * weight * erosionAttenuation;
    sum += contrib * amp;

    weight = clamp(ridge * 1.35, 0.25, 1.0);
    freq *= 2.07;
    amp *= 0.48;
  }

  let baseHeight = continental * 75 + sum * 240 * smoothstep(-0.32, 0.45, continental);
  // Subtle micro-erosion ribbing on slopes
  const [detail] = valueNoiseD(wx * 0.0085, wz * 0.0085, seed + 503);
  baseHeight += (detail - 0.5) * 7.5 * smoothstep(2, 45, baseHeight);

  // Carve harbor bay cleanly below sea level (y = -28m) before the coastal city shoreline
  return lerp(baseHeight, -28, bayCarve);
}

export interface BasinInfo {
  hasBasin: boolean;
  centerX: number;
  centerZ: number;
  radius: number;
  elevation: number;
  cellKey: string;
}

export function getBasinForCell(cx: number, cz: number, seed = DEFAULT_WORLD_SEED): BasinInfo {
  // Primary hero coastal city plateau ahead of launch corridor
  if (cx === 0 && cz === -1) {
    return {
      hasBasin: true,
      centerX: 0,
      centerZ: -960,
      radius: 315,
      elevation: 22,
      cellKey: `${cx},${cz}`,
    };
  }

  const chance = hash2D(cx, cz, seed + 701);
  if (chance < 0.42) {
    return {
      hasBasin: false,
      centerX: 0,
      centerZ: 0,
      radius: 0,
      elevation: 0,
      cellKey: `${cx},${cz}`,
    };
  }

  const ox = (hash2D(cx, cz, seed + 719) - 0.5) * BASIN_CELL_SIZE * 0.44;
  const oz = (hash2D(cx, cz, seed + 733) - 0.5) * BASIN_CELL_SIZE * 0.44;
  const centerX = cx * BASIN_CELL_SIZE + BASIN_CELL_SIZE * 0.5 + ox;
  const centerZ = cz * BASIN_CELL_SIZE + BASIN_CELL_SIZE * 0.5 + oz;

  // Skip basin if center falls inside launch ocean bay
  if (Math.hypot(centerX, centerZ) < 760) {
    return {
      hasBasin: false,
      centerX,
      centerZ,
      radius: 0,
      elevation: 0,
      cellKey: `${cx},${cz}`,
    };
  }

  const rawHeight = sampleErodedMountainHeight(centerX, centerZ, seed);
  if (rawHeight < 8) {
    return {
      hasBasin: false,
      centerX,
      centerZ,
      radius: 0,
      elevation: 0,
      cellKey: `${cx},${cz}`,
    };
  }

  const radius = 210 + hash2D(cx, cz, seed + 751) * 95;
  const elevation = clamp(rawHeight * 0.55 + 16, 18, 72);
  return {
    hasBasin: true,
    centerX,
    centerZ,
    radius,
    elevation,
    cellKey: `${cx},${cz}`,
  };
}

/**
 * Shared deterministic height sampler used by Worker, physics, buildings, ocean shoreline, and CCIP.
 */
export function sampleTerrainHeight(
  worldX: number,
  worldZ: number,
  seed = DEFAULT_WORLD_SEED,
): number {
  let h = sampleErodedMountainHeight(worldX, worldZ, seed);

  const cx = Math.floor(worldX / BASIN_CELL_SIZE);
  const cz = Math.floor(worldZ / BASIN_CELL_SIZE);

  // Check current cell + adjacent 8 cells in case a basin spans a cell border
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const basin = getBasinForCell(cx + dx, cz + dz, seed);
      if (!basin.hasBasin) continue;
      const dist = Math.hypot(worldX - basin.centerX, worldZ - basin.centerZ);
      const blendRadius = basin.radius + 190;
      if (dist < blendRadius) {
        const flatten = 1 - smoothstep(basin.radius * 0.86, blendRadius, dist);
        h = lerp(h, basin.elevation, flatten);
      }
    }
  }

  return h;
}

/**
 * Central-difference normal & slope magnitude for PBR splatting, building placement, and shadows.
 */
export function sampleTerrainSlope(
  worldX: number,
  worldZ: number,
  seed = DEFAULT_WORLD_SEED,
): { nx: number; ny: number; nz: number; slope: number } {
  const eps = 4.0;
  const hL = sampleTerrainHeight(worldX - eps, worldZ, seed);
  const hR = sampleTerrainHeight(worldX + eps, worldZ, seed);
  const hD = sampleTerrainHeight(worldX, worldZ - eps, seed);
  const hU = sampleTerrainHeight(worldX, worldZ + eps, seed);

  const dx = (hR - hL) / (2 * eps);
  const dz = (hU - hD) / (2 * eps);
  const invLen = 1 / Math.hypot(dx, 1, dz);
  const nx = -dx * invLen;
  const ny = invLen;
  const nz = -dz * invLen;

  return { nx, ny, nz, slope: 1 - ny };
}

export function generateChunkTargets(
  chunkX: number,
  chunkZ: number,
  seed = DEFAULT_WORLD_SEED,
): TargetSpec[] {
  const minX = chunkX * CHUNK_SIZE;
  const maxX = minX + CHUNK_SIZE;
  const minZ = chunkZ * CHUNK_SIZE;
  const maxZ = minZ + CHUNK_SIZE;

  const cellMinX = Math.floor(minX / BASIN_CELL_SIZE) - 1;
  const cellMaxX = Math.floor(maxX / BASIN_CELL_SIZE) + 1;
  const cellMinZ = Math.floor(minZ / BASIN_CELL_SIZE) - 1;
  const cellMaxZ = Math.floor(maxZ / BASIN_CELL_SIZE) + 1;

  const targets: TargetSpec[] = [];
  let localId = 0;

  for (let cz = cellMinZ; cz <= cellMaxZ; cz++) {
    for (let cx = cellMinX; cx <= cellMaxX; cx++) {
      const basin = getBasinForCell(cx, cz, seed);
      if (!basin.hasBasin) continue;

      if (
        basin.centerX + basin.radius < minX ||
        basin.centerX - basin.radius > maxX ||
        basin.centerZ + basin.radius < minZ ||
        basin.centerZ - basin.radius > maxZ
      ) {
        continue;
      }

      // Deterministic grid of city blocks inside the flat plateau radius * 0.78
      const step = 46;
      const limit = Math.floor((basin.radius * 0.74) / step);
      for (let gz = -limit; gz <= limit; gz++) {
        for (let gx = -limit; gx <= limit; gx++) {
          // Leave main avenue cross clear through city center
          if (gx === 0 || gz === 0) continue;

          const wx = basin.centerX + gx * step;
          const wz = basin.centerZ + gz * step;
          if (wx < minX || wx >= maxX || wz < minZ || wz >= maxZ) continue;
          if (Math.hypot(wx - basin.centerX, wz - basin.centerZ) > basin.radius * 0.76) continue;

          const r = hash2D(cx * 31 + gx, cz * 37 + gz, seed + 911);
          if (r < 0.24) continue;

          const worldY = sampleTerrainHeight(wx, wz, seed);
          if (worldY < 3) continue;

          const distRatio =
            Math.hypot(wx - basin.centerX, wz - basin.centerZ) / (basin.radius * 0.76);
          const kindRoll = hash2D(gx + 19, gz - 23, seed + 977);

          let kind: TargetSpec['kind'] = 'block';
          let width = 20;
          let depth = 20;
          let height = 24;

          if (distRatio < 0.42 && kindRoll > 0.45) {
            kind = 'tower';
            width = 16 + kindRoll * 8;
            depth = 16 + kindRoll * 8;
            height = 46 + r * 54;
          } else if (distRatio > 0.56 && kindRoll < 0.35) {
            kind = 'hangar';
            width = 28;
            depth = 18;
            height = 12 + r * 6;
          } else if (kindRoll > 0.78) {
            kind = 'depot';
            width = 14;
            depth = 14;
            height = 16 + r * 10;
          } else {
            kind = 'block';
            width = 18 + kindRoll * 10;
            depth = 18 + r * 8;
            height = 20 + r * 26;
          }

          targets.push({
            localId: localId++,
            worldX: wx,
            worldY,
            worldZ: wz,
            width,
            height,
            depth,
            kind,
            yaw: Math.floor(r * 4) * (Math.PI * 0.5),
            tint: hash2D(gx * 7, gz * 13, seed + 991),
          });
        }
      }
    }
  }

  return targets;
}

/**
 * Generates crack-free chunk mesh data with downward LOD skirts along all 4 edges.
 * Vertex positions are relative to chunk corner (0..CHUNK_SIZE on X & Z).
 */
export function buildChunkGeometryData(
  chunkX: number,
  chunkZ: number,
  segments: number,
  seed = DEFAULT_WORLD_SEED,
): ChunkGeometryPayload {
  const cols = segments + 1;
  const topVertCount = cols * cols;
  // 4 edge skirts, each `cols` top verts + `cols` dropped verts
  const skirtVertsPerSide = cols * 2;
  const totalVerts = topVertCount + skirtVertsPerSide * 4;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);

  const topTriCount = segments * segments * 2;
  const skirtTriCount = segments * 2 * 4;
  const indices = new Uint32Array((topTriCount + skirtTriCount) * 3);

  const originX = chunkX * CHUNK_SIZE;
  const originZ = chunkZ * CHUNK_SIZE;
  const step = CHUNK_SIZE / segments;

  // Fill top grid vertices & analytical terrain normals
  for (let iz = 0; iz <= segments; iz++) {
    const lz = iz * step;
    const wz = originZ + lz;
    for (let ix = 0; ix <= segments; ix++) {
      const lx = ix * step;
      const wx = originX + lx;
      const idx = iz * cols + ix;
      const h = sampleTerrainHeight(wx, wz, seed);
      const slope = sampleTerrainSlope(wx, wz, seed);

      positions[idx * 3] = lx;
      positions[idx * 3 + 1] = h;
      positions[idx * 3 + 2] = lz;

      normals[idx * 3] = slope.nx;
      normals[idx * 3 + 1] = slope.ny;
      normals[idx * 3 + 2] = slope.nz;
    }
  }

  // Top surface triangles (CCW winding facing +Y)
  let ptr = 0;
  for (let iz = 0; iz < segments; iz++) {
    for (let ix = 0; ix < segments; ix++) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;

      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;

      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  // Helper to append a downward skirt along one boundary edge
  let vCursor = topVertCount;
  const appendSkirt = (getGridIdx: (k: number) => number, flipWinding: boolean) => {
    const startV = vCursor;
    for (let k = 0; k <= segments; k++) {
      const src = getGridIdx(k);
      const x = positions[src * 3];
      const y = positions[src * 3 + 1];
      const z = positions[src * 3 + 2];
      const nx = normals[src * 3];
      const ny = normals[src * 3 + 1];
      const nz = normals[src * 3 + 2];

      // Top skirt vertex
      positions[vCursor * 3] = x;
      positions[vCursor * 3 + 1] = y;
      positions[vCursor * 3 + 2] = z;
      normals[vCursor * 3] = nx;
      normals[vCursor * 3 + 1] = ny;
      normals[vCursor * 3 + 2] = nz;
      vCursor++;

      // Bottom dropped skirt vertex
      positions[vCursor * 3] = x;
      positions[vCursor * 3 + 1] = y - SKIRT_DROP;
      positions[vCursor * 3 + 2] = z;
      normals[vCursor * 3] = nx;
      normals[vCursor * 3 + 1] = ny;
      normals[vCursor * 3 + 2] = nz;
      vCursor++;
    }

    for (let k = 0; k < segments; k++) {
      const t0 = startV + k * 2;
      const b0 = t0 + 1;
      const t1 = t0 + 2;
      const b1 = t0 + 3;

      if (!flipWinding) {
        indices[ptr++] = t0;
        indices[ptr++] = b0;
        indices[ptr++] = t1;
        indices[ptr++] = t1;
        indices[ptr++] = b0;
        indices[ptr++] = b1;
      } else {
        indices[ptr++] = t0;
        indices[ptr++] = t1;
        indices[ptr++] = b0;
        indices[ptr++] = t1;
        indices[ptr++] = b1;
        indices[ptr++] = b0;
      }
    }
  };

  // North edge (iz = 0, ix: 0..segments) -> faces -Z
  appendSkirt((k) => k, true);
  // South edge (iz = segments, ix: 0..segments) -> faces +Z
  appendSkirt((k) => segments * cols + k, false);
  // West edge (ix = 0, iz: 0..segments) -> faces -X
  appendSkirt((k) => k * cols, false);
  // East edge (ix = segments, iz: 0..segments) -> faces +X
  appendSkirt((k) => k * cols + segments, true);

  return {
    key: `${chunkX},${chunkZ}`,
    chunkX,
    chunkZ,
    segments,
    positions,
    normals,
    indices,
    targets: generateChunkTargets(chunkX, chunkZ, seed),
  };
}
