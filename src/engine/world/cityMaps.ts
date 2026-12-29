import type {
  BlockMaterialKind,
  CityBlockSpec,
  CityMapBlueprint,
  MapId,
} from '../types';

export const MAP_CATALOG: Record<MapId, { name: string; subtitle: string }> = {
  downtown: {
    name: 'Downtown Core',
    subtitle: 'High-rise tower & twin flanking offices',
  },
  twintowers: {
    name: 'Twin Skybridges',
    subtitle: 'Linked 11-story towers & suspended steel spans',
  },
  industrial: {
    name: 'Industrial Depot',
    subtitle: 'Steel gantry depot, smokestack & volatile silos',
  },
};

const MATERIAL_PROPS: Record<
  BlockMaterialKind,
  { density: number; friction: number; restitution: number; baseTint: number }
> = {
  concrete: { density: 2.35, friction: 0.78, restitution: 0.06, baseTint: 0xe6e9ee },
  pillar: { density: 2.85, friction: 0.85, restitution: 0.05, baseTint: 0xd0d6df },
  glass: { density: 0.72, friction: 0.35, restitution: 0.14, baseTint: 0xd4ecff },
  steel: { density: 3.4, friction: 0.62, restitution: 0.12, baseTint: 0xc2ccd8 },
  explosive: { density: 1.5, friction: 0.72, restitution: 0.18, baseTint: 0xffede4 },
};

function varyTint(baseHex: number, seed: number): number {
  const r = (baseHex >> 16) & 0xff;
  const g = (baseHex >> 8) & 0xff;
  const b = baseHex & 0xff;
  const s = Math.sin(seed * 12.9898) * 43758.5453;
  const frac = s - Math.floor(s);
  const delta = Math.round((frac - 0.5) * 18);
  const clamp = (v: number) => Math.max(40, Math.min(255, v));
  return (clamp(r + delta) << 16) | (clamp(g + delta) << 8) | clamp(b + delta);
}

class BlueprintBuilder {
  public blocks: CityBlockSpec[] = [];
  private nextId = 0;

  public addBlock(
    material: BlockMaterialKind,
    cx: number,
    cy: number,
    cz: number,
    hx: number,
    hy: number,
    hz: number,
    buildingIndex: number,
    floorIndex: number,
  ): void {
    const props = MATERIAL_PROPS[material];
    const id = this.nextId++;
    this.blocks.push({
      id,
      material,
      position: [cx, cy, cz],
      halfExtents: [hx, hy, hz],
      density: props.density,
      friction: props.friction,
      restitution: props.restitution,
      tintHex: varyTint(props.baseTint, id + 1),
      buildingIndex,
      floorIndex,
    });
  }

  public addTower(opts: {
    centerX: number;
    centerZ: number;
    floors: number;
    halfWidth: number;
    halfDepth: number;
    pillarHalf?: number;
    floorHeight?: number;
    slabHalfH?: number;
    buildingIndex: number;
    withGlassCurtain?: boolean;
    withCore?: boolean;
    rooftopCrown?: boolean;
  }): void {
    const {
      centerX,
      centerZ,
      floors,
      halfWidth,
      halfDepth,
      pillarHalf = 0.62,
      floorHeight = 2.4,
      slabHalfH = 0.24,
      buildingIndex,
      withGlassCurtain = true,
      withCore = true,
      rooftopCrown = true,
    } = opts;

    const pillarHy = floorHeight * 0.5;
    const storyStep = floorHeight + slabHalfH * 2;
    const px = halfWidth - pillarHalf;
    const pz = halfDepth - pillarHalf;

    for (let f = 0; f < floors; f++) {
      const baseY = f * storyStep;
      const colY = baseY + pillarHy;

      // Four corner load-bearing pillars
      this.addBlock('pillar', centerX - px, colY, centerZ - pz, pillarHalf, pillarHy, pillarHalf, buildingIndex, f);
      this.addBlock('pillar', centerX + px, colY, centerZ - pz, pillarHalf, pillarHy, pillarHalf, buildingIndex, f);
      this.addBlock('pillar', centerX - px, colY, centerZ + pz, pillarHalf, pillarHy, pillarHalf, buildingIndex, f);
      this.addBlock('pillar', centerX + px, colY, centerZ + pz, pillarHalf, pillarHy, pillarHalf, buildingIndex, f);

      // Mid-span perimeter columns when wide
      if (halfWidth >= 5.5) {
        this.addBlock('pillar', centerX, colY, centerZ - pz, pillarHalf * 0.9, pillarHy, pillarHalf * 0.9, buildingIndex, f);
        this.addBlock('pillar', centerX, colY, centerZ + pz, pillarHalf * 0.9, pillarHy, pillarHalf * 0.9, buildingIndex, f);
      }
      if (halfDepth >= 5.5) {
        this.addBlock('pillar', centerX - px, colY, centerZ, pillarHalf * 0.9, pillarHy, pillarHalf * 0.9, buildingIndex, f);
        this.addBlock('pillar', centerX + px, colY, centerZ, pillarHalf * 0.9, pillarHy, pillarHalf * 0.9, buildingIndex, f);
      }

      // Central structural spine column on lower 70% floors
      if (withCore && f < Math.ceil(floors * 0.75)) {
        this.addBlock('concrete', centerX, colY, centerZ, pillarHalf * 1.15, pillarHy, pillarHalf * 1.15, buildingIndex, f);
      }

      // Curtain-wall glass bays on upper floors (leave ground lobby open between pillars!)
      if (withGlassCurtain && f >= 1) {
        const glassThick = 0.16;
        const spanW = Math.max(0.8, px - pillarHalf - 0.12);
        const spanD = Math.max(0.8, pz - pillarHalf - 0.12);
        if (halfWidth >= 5.5) {
          const bayW = (px - pillarHalf * 1.9 - 0.24) * 0.5;
          if (bayW > 0.5) {
            const offset = pillarHalf * 0.9 + bayW + 0.1;
            this.addBlock('glass', centerX - offset, colY, centerZ + pz, bayW, pillarHy, glassThick, buildingIndex, f);
            this.addBlock('glass', centerX + offset, colY, centerZ + pz, bayW, pillarHy, glassThick, buildingIndex, f);
            this.addBlock('glass', centerX - offset, colY, centerZ - pz, bayW, pillarHy, glassThick, buildingIndex, f);
            this.addBlock('glass', centerX + offset, colY, centerZ - pz, bayW, pillarHy, glassThick, buildingIndex, f);
          }
        } else {
          this.addBlock('glass', centerX, colY, centerZ + pz, spanW, pillarHy, glassThick, buildingIndex, f);
          this.addBlock('glass', centerX, colY, centerZ - pz, spanW, pillarHy, glassThick, buildingIndex, f);
        }

        if (halfDepth >= 5.5) {
          const bayD = (pz - pillarHalf * 1.9 - 0.24) * 0.5;
          if (bayD > 0.5) {
            const offset = pillarHalf * 0.9 + bayD + 0.1;
            this.addBlock('glass', centerX - px, colY, centerZ - offset, glassThick, pillarHy, bayD, buildingIndex, f);
            this.addBlock('glass', centerX - px, colY, centerZ + offset, glassThick, pillarHy, bayD, buildingIndex, f);
            this.addBlock('glass', centerX + px, colY, centerZ - offset, glassThick, pillarHy, bayD, buildingIndex, f);
            this.addBlock('glass', centerX + px, colY, centerZ + offset, glassThick, pillarHy, bayD, buildingIndex, f);
          }
        } else {
          this.addBlock('glass', centerX - px, colY, centerZ, glassThick, pillarHy, spanD, buildingIndex, f);
          this.addBlock('glass', centerX + px, colY, centerZ, glassThick, pillarHy, spanD, buildingIndex, f);
        }
      }

      // Floor slab sitting cleanly atop pillars
      const slabY = baseY + floorHeight + slabHalfH;
      this.addBlock('concrete', centerX, slabY, centerZ, halfWidth, slabHalfH, halfDepth, buildingIndex, f);
    }

    // Rooftop penthouse / mechanical spire
    if (rooftopCrown) {
      const roofY = floors * storyStep;
      this.addBlock(
        'steel',
        centerX,
        roofY + 0.9,
        centerZ,
        halfWidth * 0.45,
        0.9,
        halfDepth * 0.45,
        buildingIndex,
        floors,
      );
      this.addBlock(
        'steel',
        centerX,
        roofY + 2.8,
        centerZ,
        0.24,
        1.0,
        0.24,
        buildingIndex,
        floors + 1,
      );
    }
  }
}

export function buildCityBlueprint(mapId: MapId): CityMapBlueprint {
  const b = new BlueprintBuilder();

  if (mapId === 'downtown') {
    // 1. Flagship 10-story Downtown Glass & Concrete Skyscraper
    b.addTower({
      centerX: 0,
      centerZ: -34,
      floors: 10,
      halfWidth: 6.2,
      halfDepth: 6.2,
      pillarHalf: 0.62,
      floorHeight: 2.35,
      slabHalfH: 0.24,
      buildingIndex: 0,
      withGlassCurtain: true,
      withCore: true,
      rooftopCrown: true,
    });

    // 2. West 7-story Tower
    b.addTower({
      centerX: -20,
      centerZ: -26,
      floors: 7,
      halfWidth: 4.4,
      halfDepth: 4.4,
      pillarHalf: 0.54,
      floorHeight: 2.3,
      slabHalfH: 0.22,
      buildingIndex: 1,
      withGlassCurtain: true,
      withCore: false,
      rooftopCrown: true,
    });

    // 3. East 6-story Office Annex
    b.addTower({
      centerX: 20,
      centerZ: -28,
      floors: 6,
      halfWidth: 4.8,
      halfDepth: 4.2,
      pillarHalf: 0.55,
      floorHeight: 2.3,
      slabHalfH: 0.22,
      buildingIndex: 2,
      withGlassCurtain: true,
      withCore: false,
      rooftopCrown: true,
    });

    // 4. Plaza concrete monoliths & volatile utility drums
    b.addBlock('concrete', -8.5, 1.1, -18, 0.7, 1.1, 0.7, 3, 0);
    b.addBlock('concrete', 8.5, 1.1, -18, 0.7, 1.1, 0.7, 3, 0);
    b.addBlock('explosive', -4.2, 0.85, -24.5, 0.65, 0.85, 0.65, 3, 0);
    b.addBlock('explosive', 4.2, 0.85, -24.5, 0.65, 0.85, 0.65, 3, 0);

    return {
      id: 'downtown',
      name: MAP_CATALOG.downtown.name,
      subtitle: MAP_CATALOG.downtown.subtitle,
      spawnPosition: [0, 2.2, 14],
      spawnYawRad: 0,
      orbitCenter: [0, 13, -30],
      orbitRadius: 48,
      orbitHeight: 22,
      blocks: b.blocks,
    };
  }

  if (mapId === 'twintowers') {
    const floorH = 2.3;
    const slabH = 0.22;
    const storyStep = floorH + slabH * 2;
    const bridgeHalfGap = 4.6;

    // West Tower
    b.addTower({
      centerX: -12.5,
      centerZ: -34,
      floors: 10,
      halfWidth: 4.6,
      halfDepth: 4.6,
      pillarHalf: 0.58,
      floorHeight: floorH,
      slabHalfH: slabH,
      buildingIndex: 0,
      withGlassCurtain: true,
      withCore: true,
      rooftopCrown: true,
    });

    // East Tower
    b.addTower({
      centerX: 12.5,
      centerZ: -34,
      floors: 10,
      halfWidth: 4.6,
      halfDepth: 4.6,
      pillarHalf: 0.58,
      floorHeight: floorH,
      slabHalfH: slabH,
      buildingIndex: 1,
      withGlassCurtain: true,
      withCore: true,
      rooftopCrown: true,
    });

    // Two suspended Steel & Glass Skybridges bearing cleanly onto the West/East tower slabs [-9.2 .. +9.2]
    for (const bridgeFloor of [4, 8]) {
      const baseY = bridgeFloor * storyStep;
      const deckY = baseY + slabH;
      const bridgeSpanHalf = 9.2;
      // Bridge floor deck resting 1.3m onto each tower slab between the corner pillars
      b.addBlock('steel', 0, deckY, -34, bridgeSpanHalf, slabH, 2.0, 2, bridgeFloor);
      // Bridge roof truss
      b.addBlock('steel', 0, baseY + floorH + slabH, -34, 7.8, slabH, 2.0, 2, bridgeFloor);
      // Glass walls along the skybridge
      b.addBlock('glass', 0, baseY + floorH * 0.5 + slabH * 2, -32.16, 7.6, floorH * 0.42, 0.14, 2, bridgeFloor);
      b.addBlock('glass', 0, baseY + floorH * 0.5 + slabH * 2, -35.84, 7.6, floorH * 0.42, 0.14, 2, bridgeFloor);
    }

    // Plaza explosive barrels beneath the central span
    b.addBlock('explosive', -2.5, 0.85, -34, 0.65, 0.85, 0.65, 3, 0);
    b.addBlock('explosive', 2.5, 0.85, -34, 0.65, 0.85, 0.65, 3, 0);

    return {
      id: 'twintowers',
      name: MAP_CATALOG.twintowers.name,
      subtitle: MAP_CATALOG.twintowers.subtitle,
      spawnPosition: [0, 2.2, 16],
      spawnYawRad: 0,
      orbitCenter: [0, 14, -34],
      orbitRadius: 52,
      orbitHeight: 24,
      blocks: b.blocks,
    };
  }

  // 'industrial' map: Refinery Warehouse + Tall Smokestack + Steel Gantry + Volatile Silos
  b.addTower({
    centerX: 0,
    centerZ: -32,
    floors: 4,
    halfWidth: 8.0,
    halfDepth: 5.5,
    pillarHalf: 0.65,
    floorHeight: 2.6,
    slabHalfH: 0.25,
    buildingIndex: 0,
    withGlassCurtain: false,
    withCore: true,
    rooftopCrown: false,
  });

  // Tall brick/concrete smokestack tower on left
  b.addTower({
    centerX: -19,
    centerZ: -30,
    floors: 11,
    halfWidth: 2.6,
    halfDepth: 2.6,
    pillarHalf: 0.52,
    floorHeight: 2.1,
    slabHalfH: 0.2,
    buildingIndex: 1,
    withGlassCurtain: false,
    withCore: false,
    rooftopCrown: false,
  });

  // Steel crane/loading gantry on right
  b.addTower({
    centerX: 18,
    centerZ: -28,
    floors: 5,
    halfWidth: 3.8,
    halfDepth: 3.8,
    pillarHalf: 0.5,
    floorHeight: 2.5,
    slabHalfH: 0.22,
    buildingIndex: 2,
    withGlassCurtain: true,
    withCore: false,
    rooftopCrown: true,
  });

  // Volatile fuel silos & stacked explosive hazard drums
  const siloCoords: [number, number][] = [
    [-10, -21],
    [-6.5, -21],
    [6.5, -21],
    [10, -21],
    [0, -21],
    [-13.5, -28],
  ];
  for (const [sx, sz] of siloCoords) {
    b.addBlock('explosive', sx, 1.35, sz, 1.05, 1.35, 1.05, 3, 0);
    b.addBlock('steel', sx, 2.95, sz, 0.9, 0.25, 0.9, 3, 1);
  }

  return {
    id: 'industrial',
    name: MAP_CATALOG.industrial.name,
    subtitle: MAP_CATALOG.industrial.subtitle,
    spawnPosition: [0, 2.2, 15],
    spawnYawRad: 0,
    orbitCenter: [0, 11, -29],
    orbitRadius: 48,
    orbitHeight: 20,
    blocks: b.blocks,
  };
}

export interface BlastImpulseResult {
  wake: boolean;
  impulseX: number;
  impulseY: number;
  impulseZ: number;
  falloff: number;
}

/**
 * Pure radial explosion impulse solver shared between runtime physics and unit tests.
 */
export function computeBlastImpulse(
  origin: [number, number, number],
  radius: number,
  strength: number,
  targetPos: [number, number, number],
  targetMass: number,
): BlastImpulseResult {
  const dx = targetPos[0] - origin[0];
  const dy = targetPos[1] - origin[1];
  const dz = targetPos[2] - origin[2];
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq >= radius * radius) {
    return { wake: false, impulseX: 0, impulseY: 0, impulseZ: 0, falloff: 0 };
  }

  const dist = Math.sqrt(distSq);
  const norm = dist > 0.001 ? 1 / dist : 0;
  const falloff = Math.pow(Math.max(0, 1 - dist / radius), 1.35);
  const effectiveMass = Math.max(1.0, Math.min(targetMass, 220));
  const mag = strength * falloff * Math.pow(effectiveMass, 0.72);

  // Add slight upward lift so slabs heave and topple realistically
  const dirX = dist > 0.001 ? dx * norm : 0;
  const dirY = (dist > 0.001 ? dy * norm : 0.45) + 0.42;
  const dirZ = dist > 0.001 ? dz * norm : 0;
  const dirLen = Math.hypot(dirX, dirY, dirZ) || 1;

  return {
    wake: true,
    impulseX: (dirX / dirLen) * mag,
    impulseY: (dirY / dirLen) * mag,
    impulseZ: (dirZ / dirLen) * mag,
    falloff,
  };
}

export function calculateDamagePercentage(displacedCount: number, totalCount: number): number {
  if (totalCount <= 0) return 0;
  const pct = (displacedCount / totalCount) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}
