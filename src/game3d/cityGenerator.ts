import { BASE_PLATEAU_HEIGHT, mulberry32 } from './terrainMath';

export type CityBlockMaterial =
  | 'glass_tower'
  | 'apartment'
  | 'brick'
  | 'concrete'
  | 'steel'
  | 'fuel_tank'
  | 'barrel'
  | 'core'
  | 'vehicle';

export interface CityBlockBlueprint {
  x: number;
  y: number; // center Y in world meters
  z: number;
  w: number;
  h: number;
  d: number;
  material: CityBlockMaterial;
  category: 'skyscraper' | 'apartment' | 'industrial' | 'fuel' | 'bridge' | 'radar' | 'vehicle';
  points: number;
  hp: number;
  shape: 'box' | 'cylinder' | 'octahedron';
}

export interface CityRoadSegment {
  x: number;
  z: number;
  w: number;
  d: number;
  isCross: boolean;
}

export interface CityLamp {
  x: number;
  z: number;
}

export interface CityBlueprint {
  seed: number;
  name: string;
  blocks: CityBlockBlueprint[];
  roads: CityRoadSegment[];
  lamps: CityLamp[];
  harborSide: -1 | 1;
  downtownOffset: { x: number; z: number };
  skyscraperCount: number;
  fuelCount: number;
  coreCount: number;
  vehicleCount: number;
}

const CITY_PREFIXES = [
  'Port',
  'New',
  'Nova',
  'Iron',
  'Harbor',
  'Crest',
  'Bay',
  'Crown',
  'Azure',
  'Redrock',
];
const CITY_SUFFIXES = [
  'Valkyrie',
  'Haven',
  'Metropolis',
  'Cove',
  'Spire',
  'Point',
  'Basin',
  'Citadel',
  'Mercer',
  'Delta',
];

/**
 * Generates a unique, richly layered coastal 3D destructible city per random world seed:
 * - Asphalt avenue grid & harbor pier extending over the Gerstner ocean
 * - Downtown reflective glass skyscrapers (multi-floor stacked collapsible towers + spires!)
 * - Mid-rise brick & concrete residential apartment blocks
 * - Industrial fuel tank depot & steel warehouses (chain-reaction explosions!)
 * - Strategic command radar dome & glowing energy cores
 * - Coastal steel arch bridge & parked city vehicles along avenues
 */
export function generateCityBlueprint(seed: number): CityBlueprint {
  const rng = mulberry32(seed ^ 0x45d9f3b);
  const name = `${CITY_PREFIXES[Math.floor(rng() * CITY_PREFIXES.length)]!} ${CITY_SUFFIXES[Math.floor(rng() * CITY_SUFFIXES.length)]!}`;
  const blocks: CityBlockBlueprint[] = [];
  const roads: CityRoadSegment[] = [];
  const lamps: CityLamp[] = [];

  const harborSide: -1 | 1 = rng() > 0.5 ? 1 : -1;
  const downtownOffset = {
    x: (rng() - 0.5) * 18,
    z: (rng() - 0.5) * 14,
  };

  // 1. Main orthogonal avenue grid inside the flat city peninsula
  const avePositions = [-58, -19, 19, 58];
  const roadW = 10.5;
  for (const pos of avePositions) {
    // North-south avenue
    roads.push({ x: pos, z: 0, w: roadW, d: 186, isCross: false });
    // East-west cross street
    roads.push({ x: 0, z: pos, w: 186, d: roadW, isCross: true });
    for (let s = -72; s <= 72; s += 36) {
      lamps.push({ x: pos + roadW * 0.55, z: s });
      lamps.push({ x: s, z: pos + roadW * 0.55 });
    }
  }

  let skyscraperCount = 0;
  let fuelCount = 0;
  let coreCount = 0;
  let vehicleCount = 0;

  // 2. Build each city lot between avenues (3x3 = 9 dense urban districts!)
  const lotCenters = [-38.5, 0, 38.5];
  const downtownLotIdx = Math.floor(rng() * 3); // shift tallest tower cluster per seed

  for (let lz = 0; lz < lotCenters.length; lz++) {
    for (let lx = 0; lx < lotCenters.length; lx++) {
      const cx = lotCenters[lx]!;
      const cz = lotCenters[lz]!;
      const distFromCore = Math.hypot(lx - 1, lz - (downtownLotIdx === 0 ? 1 : 1));
      const isHarborSide = Math.sign(cx || harborSide) === harborSide && lx !== 1;
      const roll = rng();

      if (lx === 1 && lz === 1) {
        // Central Command Plaza: Tall flagship skyscraper + glowing energy core spire
        skyscraperCount++;
        const towerW = 15;
        const towerD = 15;
        const floors = 4 + Math.floor(rng() * 2); // 4..5 stacked collapsible modules
        let curY = BASE_PLATEAU_HEIGHT;
        for (let f = 0; f < floors; f++) {
          const shrink = 1 - f * 0.08;
          const fh = f === 0 ? 10 : 9.2;
          blocks.push({
            x: cx,
            y: curY + fh * 0.5,
            z: cz,
            w: towerW * shrink,
            h: fh,
            d: towerD * shrink,
            material: f === 0 ? 'concrete' : 'glass_tower',
            category: 'skyscraper',
            points: 340,
            hp: f === 0 ? 130 : 88,
            shape: 'box',
          });
          curY += fh;
        }
        // Rooftop steel mechanical penthouse & command core beacon
        blocks.push({
          x: cx,
          y: curY + 3.2,
          z: cz,
          w: 7,
          h: 6.4,
          d: 7,
          material: 'steel',
          category: 'radar',
          points: 420,
          hp: 95,
          shape: 'box',
        });
        blocks.push({
          x: cx,
          y: curY + 9.2,
          z: cz,
          w: 5.5,
          h: 5.5,
          d: 5.5,
          material: 'core',
          category: 'radar',
          points: 900,
          hp: 42,
          shape: 'octahedron',
        });
        coreCount++;
      } else if (distFromCore <= 1.05 && roll > 0.25) {
        // Downtown Glass Skyscraper Block (2 stepped towers!)
        const pairs = [
          { ox: -7.5, oz: -6.5, floors: 3 + Math.floor(rng() * 2), w: 11.2, d: 10.8 },
          { ox: 7.5, oz: 6.5, floors: 2 + Math.floor(rng() * 2), w: 10.6, d: 11.2 },
        ];
        for (const p of pairs) {
          skyscraperCount++;
          let curY = BASE_PLATEAU_HEIGHT;
          for (let f = 0; f < p.floors; f++) {
            const fh = 8.8;
            const shrink = 1 - f * 0.06;
            blocks.push({
              x: cx + p.ox,
              y: curY + fh * 0.5,
              z: cz + p.oz,
              w: p.w * shrink,
              h: fh,
              d: p.d * shrink,
              material: f === 0 ? 'concrete' : 'glass_tower',
              category: 'skyscraper',
              points: 280,
              hp: f === 0 ? 115 : 80,
              shape: 'box',
            });
            curY += fh;
          }
          // Rooftop AC/steel mast
          blocks.push({
            x: cx + p.ox,
            y: curY + 2.4,
            z: cz + p.oz,
            w: 4.5,
            h: 4.8,
            d: 4.5,
            material: 'steel',
            category: 'skyscraper',
            points: 220,
            hp: 90,
            shape: 'box',
          });
        }
        // Alleyway explosive fuel barrel cluster next to skyscraper
        blocks.push({
          x: cx + 7.5,
          y: BASE_PLATEAU_HEIGHT + 2.8,
          z: cz - 7.5,
          w: 4.2,
          h: 5.6,
          d: 4.2,
          material: 'barrel',
          category: 'fuel',
          points: 350,
          hp: 18,
          shape: 'cylinder',
        });
        fuelCount++;
      } else if (isHarborSide || roll < 0.34) {
        // Industrial Fuel Depot & Warehouse Block (huge chain explosions!)
        const tankOffsets = [
          { ox: -7.5, oz: -6.5 },
          { ox: 6.5, oz: -6.5 },
          { ox: -7.5, oz: 6.5 },
        ];
        for (const t of tankOffsets) {
          blocks.push({
            x: cx + t.ox,
            y: BASE_PLATEAU_HEIGHT + 5.2,
            z: cz + t.oz,
            w: 8.6,
            h: 10.4,
            d: 8.6,
            material: 'fuel_tank',
            category: 'fuel',
            points: 460,
            hp: 26,
            shape: 'cylinder',
          });
          fuelCount++;
        }
        // Steel industrial warehouse
        blocks.push({
          x: cx + 6.5,
          y: BASE_PLATEAU_HEIGHT + 5.0,
          z: cz + 6.5,
          w: 11.5,
          h: 10,
          d: 10.5,
          material: 'steel',
          category: 'industrial',
          points: 260,
          hp: 120,
          shape: 'box',
        });
        // One strategic fuel depot energy core
        if (coreCount < 3) {
          blocks.push({
            x: cx + 6.5,
            y: BASE_PLATEAU_HEIGHT + 13.0,
            z: cz + 6.5,
            w: 4.8,
            h: 4.8,
            d: 4.8,
            material: 'core',
            category: 'radar',
            points: 850,
            hp: 40,
            shape: 'octahedron',
          });
          coreCount++;
        }
      } else {
        // Mid-rise Residential & Brick Apartment Block (3 cozy destructible buildings)
        const homes = [
          { ox: -7.2, oz: -6.8, w: 10.2, d: 9.8, floors: 2 + (rng() > 0.45 ? 1 : 0), mat: 'brick' as const },
          { ox: 7.2, oz: -6.8, w: 9.6, d: 10.2, floors: 2, mat: 'apartment' as const },
          { ox: 0, oz: 7.2, w: 17.5, d: 9.5, floors: 2, mat: 'apartment' as const },
        ];
        for (const h of homes) {
          let curY = BASE_PLATEAU_HEIGHT;
          for (let f = 0; f < h.floors; f++) {
            const fh = 7.2;
            blocks.push({
              x: cx + h.ox,
              y: curY + fh * 0.5,
              z: cz + h.oz,
              w: h.w,
              h: fh,
              d: h.d,
              material: h.mat,
              category: 'apartment',
              points: 185,
              hp: 76,
              shape: 'box',
            });
            curY += fh;
          }
        }
      }
    }
  }

  // 3. Outer city waterfront industrial pier & highway bridge extending dramatically over the coast!
  const bridgeSideZ = -104;
  for (let bx = -44; bx <= 44; bx += 22) {
    blocks.push({
      x: bx,
      y: BASE_PLATEAU_HEIGHT + 1.2,
      z: bridgeSideZ,
      w: 20,
      h: 2.8,
      d: 11,
      material: 'concrete',
      category: 'bridge',
      points: 240,
      hp: 110,
      shape: 'box',
    });
    blocks.push({
      x: bx,
      y: BASE_PLATEAU_HEIGHT - 8.5,
      z: bridgeSideZ,
      w: 4.5,
      h: 17,
      d: 7.5,
      material: 'concrete',
      category: 'bridge',
      points: 200,
      hp: 120,
      shape: 'box',
    });
  }
  // Fuel cargo tank at the harbor pier edge
  blocks.push({
    x: harborSide * 92,
    y: BASE_PLATEAU_HEIGHT + 4.8,
    z: 18,
    w: 9.2,
    h: 9.6,
    d: 9.2,
    material: 'fuel_tank',
    category: 'fuel',
    points: 480,
    hp: 25,
    shape: 'cylinder',
  });
  fuelCount++;

  // 4. Parked & avenue vehicles (explode cleanly when hit by bombs or cannons!)
  for (const pos of avePositions) {
    for (let s = -64; s <= 64; s += 42) {
      if (rng() > 0.52) continue;
      blocks.push({
        x: pos + (rng() - 0.5) * 3.8,
        y: BASE_PLATEAU_HEIGHT + 1.4,
        z: s,
        w: 2.8,
        h: 2.4,
        d: 5.4,
        material: 'vehicle',
        category: 'vehicle',
        points: 140,
        hp: 20,
        shape: 'box',
      });
      vehicleCount++;
    }
  }

  return {
    seed,
    name,
    blocks,
    roads,
    lamps,
    harborSide,
    downtownOffset,
    skyscraperCount,
    fuelCount,
    coreCount,
    vehicleCount,
  };
}
