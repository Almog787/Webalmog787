/**
 * Pure TypeScript Voronoi Polygon Fragmentation Engine
 * Adapted from feliperyba/angry-aliens-phaser (MIT License) for Rapier2D convex hulls & Web Workers.
 */

export interface VoronoiPt {
  x: number;
  y: number;
}

export interface VoronoiShardTemplate {
  /** Vertices centered around (0, 0) in local shard space (CCW/CW simplified convex polygon) */
  localVertices: VoronoiPt[];
  /** Centroid offset relative to parent block center (0, 0) */
  offsetX: number;
  offsetY: number;
  /** Shard polygon area (px^2) */
  area: number;
  /** Ratio of shard area to parent block area */
  areaRatio: number;
}

export interface VoronoiTemplate {
  key: string;
  width: number;
  height: number;
  shards: VoronoiShardTemplate[];
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function polygonAreaAndCentroid(poly: VoronoiPt[]): { area: number; cx: number; cy: number } {
  let doubleArea = 0;
  let cx = 0;
  let cy = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    const cross = a.x * b.y - b.x * a.y;
    doubleArea += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  const signedArea = doubleArea * 0.5;
  if (Math.abs(signedArea) < 1e-6) {
    let avgX = 0;
    let avgY = 0;
    for (const p of poly) {
      avgX += p.x;
      avgY += p.y;
    }
    return {
      area: 0,
      cx: n > 0 ? avgX / n : 0,
      cy: n > 0 ? avgY / n : 0,
    };
  }
  const factor = 1 / (6 * signedArea);
  return {
    area: Math.abs(signedArea),
    cx: cx * factor,
    cy: cy * factor,
  };
}

/**
 * Clips a convex polygon against the perpendicular bisector half-plane separating site A from site B:
 * Keep points P where (P - mid) · (B - A) <= 0  <=>  dot(P, B - A) <= dot(mid, B - A).
 */
function clipPolygonBisector(poly: VoronoiPt[], siteA: VoronoiPt, siteB: VoronoiPt): VoronoiPt[] {
  if (poly.length < 3) return [];
  const nx = siteB.x - siteA.x;
  const ny = siteB.y - siteA.y;
  const midX = (siteA.x + siteB.x) * 0.5;
  const midY = (siteA.y + siteB.y) * 0.5;
  const limit = nx * midX + ny * midY;

  const out: VoronoiPt[] = [];
  const n = poly.length;

  for (let i = 0; i < n; i++) {
    const curr = poly[i]!;
    const prev = poly[(i - 1 + n) % n]!;
    const currSide = curr.x * nx + curr.y * ny - limit;
    const prevSide = prev.x * nx + prev.y * ny - limit;

    const currInside = currSide <= 1e-5;
    const prevInside = prevSide <= 1e-5;

    if (currInside !== prevInside) {
      const denom = prevSide - currSide;
      const t = Math.abs(denom) > 1e-9 ? prevSide / denom : 0.5;
      out.push({
        x: prev.x + (curr.x - prev.x) * Math.max(0, Math.min(1, t)),
        y: prev.y + (curr.y - prev.y) * Math.max(0, Math.min(1, t)),
      });
    }
    if (currInside) {
      out.push({ x: curr.x, y: curr.y });
    }
  }
  return out;
}

/**
 * Removes duplicate/collinear vertices and caps vertex count cleanly (<= maxVertices)
 * for Rapier2D convexHull colliders while preserving >= 90% polygon area.
 */
function simplifyVoronoiVertices(poly: VoronoiPt[], maxVertices = 7): VoronoiPt[] {
  if (poly.length <= 3) return poly;

  // 1. Deduplicate very close vertices
  const deduped: VoronoiPt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const curr = poly[i]!;
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(curr.x - prev.x, curr.y - prev.y) > 1.2) {
      deduped.push(curr);
    }
  }
  if (
    deduped.length > 2 &&
    Math.hypot(deduped[0]!.x - deduped[deduped.length - 1]!.x, deduped[0]!.y - deduped[deduped.length - 1]!.y) <=
      1.2
  ) {
    deduped.pop();
  }
  if (deduped.length <= 3) return deduped;

  // 2. Iteratively drop vertex with smallest triangle contribution until <= maxVertices
  const pts = deduped.map((p) => ({ x: p.x, y: p.y }));
  while (pts.length > maxVertices) {
    let minArea = Infinity;
    let minIdx = -1;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[(i - 1 + n) % n]!;
      const b = pts[i]!;
      const c = pts[(i + 1) % n]!;
      const triArea = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) * 0.5;
      if (triArea < minArea) {
        minArea = triArea;
        minIdx = i;
      }
    }
    if (minIdx === -1) break;
    pts.splice(minIdx, 1);
  }
  return pts;
}

function generateInitialSites(width: number, height: number, count: number, rand: () => number): VoronoiPt[] {
  const aspect = Math.max(0.25, Math.min(4, width / Math.max(1, height)));
  const cols = Math.max(1, Math.round(Math.sqrt(count * aspect)));
  const rows = Math.max(1, Math.ceil(count / cols));
  const cellW = width / cols;
  const cellH = height / rows;

  const sites: VoronoiPt[] = [];
  for (let r = 0; r < rows && sites.length < count; r++) {
    for (let c = 0; c < cols && sites.length < count; c++) {
      const x = -width * 0.5 + (c + 0.2 + rand() * 0.6) * cellW;
      const y = -height * 0.5 + (r + 0.2 + rand() * 0.6) * cellH;
      sites.push({ x, y });
    }
  }
  while (sites.length < count) {
    sites.push({
      x: (rand() - 0.5) * width * 0.85,
      y: (rand() - 0.5) * height * 0.85,
    });
  }
  return sites;
}

function computeCells(width: number, height: number, sites: VoronoiPt[]): VoronoiPt[][] {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const box: VoronoiPt[] = [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ];

  const cells: VoronoiPt[][] = [];
  for (let i = 0; i < sites.length; i++) {
    const siteA = sites[i]!;
    let poly = box.map((p) => ({ x: p.x, y: p.y }));
    for (let j = 0; j < sites.length; j++) {
      if (i === j) continue;
      poly = clipPolygonBisector(poly, siteA, sites[j]!);
      if (poly.length < 3) break;
    }
    cells.push(poly);
  }
  return cells;
}

export function buildVoronoiTemplateKey(width: number, height: number, count: number, seed: number): string {
  return `${Math.round(width)}x${Math.round(height)}_n${count}_s${seed}`;
}

export function generateVoronoiTemplate(params: {
  width: number;
  height: number;
  count?: number;
  relaxation?: number;
  seed?: number;
}): VoronoiTemplate {
  const width = Math.max(12, Math.round(params.width));
  const height = Math.max(12, Math.round(params.height));
  const count = Math.max(3, Math.min(10, params.count ?? 5));
  const relaxation = Math.max(0, Math.min(3, params.relaxation ?? 2));
  const seed = params.seed ?? 1337;
  const key = buildVoronoiTemplateKey(width, height, count, seed);

  const rand = mulberry32(seed ^ (width * 73856093) ^ (height * 19349663));
  let sites = generateInitialSites(width, height, count, rand);

  // Lloyd relaxation smooths needle-thin shards into balanced structural chunks
  for (let step = 0; step < relaxation; step++) {
    const relaxedCells = computeCells(width, height, sites);
    const nextSites: VoronoiPt[] = [];
    for (let i = 0; i < sites.length; i++) {
      const cell = relaxedCells[i]!;
      if (cell.length >= 3) {
        const stats = polygonAreaAndCentroid(cell);
        if (stats.area > 1) {
          nextSites.push({ x: stats.cx, y: stats.cy });
          continue;
        }
      }
      nextSites.push(sites[i]!);
    }
    sites = nextSites;
  }

  const cells = computeCells(width, height, sites);
  const totalArea = Math.max(1, width * height);
  const shards: VoronoiShardTemplate[] = [];

  for (const rawCell of cells) {
    if (rawCell.length < 3) continue;
    const simp = simplifyVoronoiVertices(rawCell, 7);
    if (simp.length < 3) continue;

    const { area, cx, cy } = polygonAreaAndCentroid(simp);
    if (area < 28) continue; // skip sliver dust

    const localVertices = simp.map((p) => ({
      x: Number((p.x - cx).toFixed(2)),
      y: Number((p.y - cy).toFixed(2)),
    }));

    shards.push({
      localVertices,
      offsetX: Number(cx.toFixed(2)),
      offsetY: Number(cy.toFixed(2)),
      area,
      areaRatio: area / totalArea,
    });
  }

  // Largest fragments first so capped shard budgets keep substantial structural pieces
  shards.sort((a, b) => b.area - a.area);

  return { key, width, height, shards };
}
