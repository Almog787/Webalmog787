import RAPIER from '@dimforge/rapier2d-compat';
import earcut from 'earcut';
import { Container, Sprite, Texture } from 'pixi.js';
import type { LevelDefinition } from '../types/game';

const CHUNK_SIZE = 128;
const CELL_SIZE = 4;
const GRID_DIM = CHUNK_SIZE / CELL_SIZE; // 32 cells per chunk axis

interface QuadNode {
  x: number;
  y: number;
  w: number;
  h: number;
  chunks: TerrainChunk[];
  children: QuadNode[] | null;
}

interface TerrainChunk {
  cx: number;
  cy: number;
  worldX: number;
  worldY: number;
  dirtyCollider: boolean;
  dirtyTexture: boolean;
  collider: RAPIER.Collider | null;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  scorchMask: Uint8Array; // 0..255 soot intensity per cell
  sprite: Sprite;
}

interface Pt {
  x: number;
  y: number;
}

function pointToSegmentDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function rdpSimplify(pts: Pt[], epsilon: number): Pt[] {
  if (pts.length <= 3) return pts;
  let maxDist = 0;
  let idx = 0;
  const end = pts.length - 1;
  const first = pts[0]!;
  const last = pts[end]!;
  for (let i = 1; i < end; i++) {
    const d = pointToSegmentDist(pts[i]!, first, last);
    if (d > maxDist) {
      maxDist = d;
      idx = i;
    }
  }
  if (maxDist > epsilon) {
    const left = rdpSimplify(pts.slice(0, idx + 1), epsilon);
    const right = rdpSimplify(pts.slice(idx), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

function signedArea(poly: Pt[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function pointInPolygon(pt: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i]!.x;
    const yi = poly[i]!.y;
    const xj = poly[j]!.x;
    const yj = poly[j]!.y;
    const intersect =
      yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export class TerrainGrid {
  public readonly worldWidth: number;
  public readonly worldHeight: number;
  public readonly cellsW: number;
  public readonly cellsH: number;
  public readonly chunksX: number;
  public readonly chunksY: number;

  private readonly grid: Uint8Array;
  private readonly chunks: TerrainChunk[] = [];
  private readonly quadRoot: QuadNode;
  private readonly layer: Container;
  private readonly terrainBody: RAPIER.RigidBody;
  private readonly world: RAPIER.World;
  private readonly textures: Record<number, HTMLImageElement | HTMLCanvasElement | null> = {};
  private initialSolidCells = 0;
  private remainingSolidCells = 0;

  constructor(
    world: RAPIER.World,
    layer: Container,
    level: LevelDefinition,
    terrainImages?: Partial<Record<'soil' | 'clay' | 'bedrock', HTMLImageElement | HTMLCanvasElement>>,
  ) {
    this.world = world;
    this.layer = layer;
    this.worldWidth = level.worldWidth;
    this.worldHeight = level.worldHeight;
    this.cellsW = Math.ceil(this.worldWidth / CELL_SIZE);
    this.cellsH = Math.ceil(this.worldHeight / CELL_SIZE);
    this.chunksX = Math.ceil(this.worldWidth / CHUNK_SIZE);
    this.chunksY = Math.ceil(this.worldHeight / CHUNK_SIZE);
    this.grid = new Uint8Array(this.cellsW * this.cellsH);

    this.textures[1] = terrainImages?.soil ?? null;
    this.textures[2] = terrainImages?.clay ?? null;
    this.textures[3] = terrainImages?.bedrock ?? null;

    this.terrainBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());

    // Populate initial density bands
    for (const band of level.terrainBands) {
      const gx0 = Math.max(0, Math.floor((band.xStart ?? 0) / CELL_SIZE));
      const gx1 = Math.min(this.cellsW - 1, Math.ceil((band.xEnd ?? this.worldWidth) / CELL_SIZE));
      const gy0 = Math.max(0, Math.floor(band.yStart / CELL_SIZE));
      const gy1 = Math.min(this.cellsH - 1, Math.ceil(band.yEnd / CELL_SIZE));
      for (let gy = gy0; gy <= gy1; gy++) {
        const rowOffset = gy * this.cellsW;
        for (let gx = gx0; gx <= gx1; gx++) {
          this.grid[rowOffset + gx] = band.density;
        }
      }
    }

    // Apply optional initial trenches/craters/rectangles
    if (level.terrainCarves) {
      for (const carve of level.terrainCarves) {
        if (carve.shape === 'line' && carve.x2 !== undefined && carve.y2 !== undefined) {
          this.carveLineCellsOnly(carve.x, carve.y, carve.x2, carve.y2, carve.width ?? 24, true);
        } else if (carve.shape === 'rect') {
          const rw = carve.width ?? 48;
          const rh = carve.height ?? 32;
          const ang = ((carve.angleDeg ?? 0) * Math.PI) / 180;
          const poly = this.buildRectPolygon(carve.x, carve.y, rw, rh, ang);
          this.carvePolygonCellsOnly(poly, true);
        } else {
          this.carveCellsOnly(carve.x, carve.y, carve.radius ?? 48, true);
        }
      }
    }

    for (let i = 0; i < this.grid.length; i++) {
      if ((this.grid[i] ?? 0) > 0) this.initialSolidCells++;
    }
    this.remainingSolidCells = this.initialSolidCells;

    // Initialize 128x128 chunks
    for (let cy = 0; cy < this.chunksY; cy++) {
      for (let cx = 0; cx < this.chunksX; cx++) {
        const canvas = document.createElement('canvas');
        canvas.width = CHUNK_SIZE;
        canvas.height = CHUNK_SIZE;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Failed to create 2D canvas context for terrain chunk');
        }
        const tex = Texture.from(canvas);
        const sprite = new Sprite(tex);
        sprite.x = cx * CHUNK_SIZE;
        sprite.y = cy * CHUNK_SIZE;
        this.layer.addChild(sprite);

        this.chunks.push({
          cx,
          cy,
          worldX: cx * CHUNK_SIZE,
          worldY: cy * CHUNK_SIZE,
          dirtyCollider: true,
          dirtyTexture: true,
          collider: null,
          canvas,
          ctx,
          scorchMask: new Uint8Array(GRID_DIM * GRID_DIM),
          sprite,
        });
      }
    }

    this.quadRoot = this.buildQuadtree(0, 0, this.chunksX * CHUNK_SIZE, this.chunksY * CHUNK_SIZE, this.chunks);
    this.flushDirtyChunks();
  }

  private buildQuadtree(x: number, y: number, w: number, h: number, allChunks: TerrainChunk[]): QuadNode {
    const inside = allChunks.filter(
      (c) =>
        c.worldX < x + w &&
        c.worldX + CHUNK_SIZE > x &&
        c.worldY < y + h &&
        c.worldY + CHUNK_SIZE > y,
    );
    if (inside.length <= 4 || w <= CHUNK_SIZE * 2 || h <= CHUNK_SIZE * 2) {
      return { x, y, w, h, chunks: inside, children: null };
    }
    const hw = Math.ceil(w * 0.5);
    const hh = Math.ceil(h * 0.5);
    return {
      x,
      y,
      w,
      h,
      chunks: [],
      children: [
        this.buildQuadtree(x, y, hw, hh, inside),
        this.buildQuadtree(x + hw, y, w - hw, hh, inside),
        this.buildQuadtree(x, y + hh, hw, h - hh, inside),
        this.buildQuadtree(x + hw, y + hh, w - hw, h - hh, inside),
      ],
    };
  }

  private queryQuadtree(node: QuadNode, minX: number, minY: number, maxX: number, maxY: number, out: TerrainChunk[]): void {
    if (node.x > maxX || node.x + node.w < minX || node.y > maxY || node.y + node.h < minY) {
      return;
    }
    if (node.children) {
      for (const child of node.children) {
        this.queryQuadtree(child, minX, minY, maxX, maxY, out);
      }
    } else {
      for (const c of node.chunks) {
        if (
          c.worldX <= maxX &&
          c.worldX + CHUNK_SIZE >= minX &&
          c.worldY <= maxY &&
          c.worldY + CHUNK_SIZE >= minY
        ) {
          out.push(c);
        }
      }
    }
  }

  private buildRectPolygon(cx: number, cy: number, w: number, h: number, angleRad: number): Pt[] {
    const hw = w * 0.5;
    const hh = h * 0.5;
    const c = Math.cos(angleRad);
    const s = Math.sin(angleRad);
    const corners: Pt[] = [
      { x: -hw, y: -hh },
      { x: hw, y: -hh },
      { x: hw, y: hh },
      { x: -hw, y: hh },
    ];
    return corners.map((p) => ({
      x: cx + p.x * c - p.y * s,
      y: cy + p.x * s + p.y * c,
    }));
  }

  private carveCellsOnly(cx: number, cy: number, radius: number, canBreakBedrock: boolean): void {
    const innerR = radius * 0.7;
    const innerRSq = innerR * innerR;
    const gx0 = Math.max(0, Math.floor((cx - innerR) / CELL_SIZE));
    const gx1 = Math.min(this.cellsW - 1, Math.ceil((cx + innerR) / CELL_SIZE));
    const gy0 = Math.max(0, Math.floor((cy - innerR) / CELL_SIZE));
    const gy1 = Math.min(this.cellsH - 1, Math.ceil((cy + innerR) / CELL_SIZE));

    for (let gy = gy0; gy <= gy1; gy++) {
      const wy = (gy + 0.5) * CELL_SIZE;
      const dy = wy - cy;
      const rowOffset = gy * this.cellsW;
      for (let gx = gx0; gx <= gx1; gx++) {
        const wx = (gx + 0.5) * CELL_SIZE;
        const dx = wx - cx;
        if (dx * dx + dy * dy <= innerRSq) {
          const val = this.grid[rowOffset + gx] ?? 0;
          if (val === 1 || val === 2 || (val === 3 && canBreakBedrock)) {
            this.grid[rowOffset + gx] = 0;
          }
        }
      }
    }
  }

  private carveLineCellsOnly(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    width: number,
    canBreakBedrock: boolean,
  ): void {
    const halfW = width * 0.5;
    const halfWSq = halfW * halfW;
    const a: Pt = { x: x1, y: y1 };
    const b: Pt = { x: x2, y: y2 };
    const gx0 = Math.max(0, Math.floor((Math.min(x1, x2) - halfW) / CELL_SIZE));
    const gx1 = Math.min(this.cellsW - 1, Math.ceil((Math.max(x1, x2) + halfW) / CELL_SIZE));
    const gy0 = Math.max(0, Math.floor((Math.min(y1, y2) - halfW) / CELL_SIZE));
    const gy1 = Math.min(this.cellsH - 1, Math.ceil((Math.max(y1, y2) + halfW) / CELL_SIZE));

    for (let gy = gy0; gy <= gy1; gy++) {
      const wy = (gy + 0.5) * CELL_SIZE;
      const rowOffset = gy * this.cellsW;
      for (let gx = gx0; gx <= gx1; gx++) {
        const wx = (gx + 0.5) * CELL_SIZE;
        const d = pointToSegmentDist({ x: wx, y: wy }, a, b);
        if (d * d <= halfWSq) {
          const val = this.grid[rowOffset + gx] ?? 0;
          if (val === 1 || val === 2 || (val === 3 && canBreakBedrock)) {
            this.grid[rowOffset + gx] = 0;
          }
        }
      }
    }
  }

  private carvePolygonCellsOnly(poly: Pt[], canBreakBedrock: boolean): void {
    if (poly.length < 3) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const gx0 = Math.max(0, Math.floor(minX / CELL_SIZE));
    const gx1 = Math.min(this.cellsW - 1, Math.ceil(maxX / CELL_SIZE));
    const gy0 = Math.max(0, Math.floor(minY / CELL_SIZE));
    const gy1 = Math.min(this.cellsH - 1, Math.ceil(maxY / CELL_SIZE));

    for (let gy = gy0; gy <= gy1; gy++) {
      const wy = (gy + 0.5) * CELL_SIZE;
      const rowOffset = gy * this.cellsW;
      for (let gx = gx0; gx <= gx1; gx++) {
        const wx = (gx + 0.5) * CELL_SIZE;
        if (pointInPolygon({ x: wx, y: wy }, poly)) {
          const val = this.grid[rowOffset + gx] ?? 0;
          if (val === 1 || val === 2 || (val === 3 && canBreakBedrock)) {
            this.grid[rowOffset + gx] = 0;
          }
        }
      }
    }
  }

  /**
   * Carves crater (r < 0.7R) and paints soot ring (0.7R <= r <= R) on dirty Quadtree chunks.
   * Returns number of dirt/clay/bedrock cells destroyed.
   */
  public carveCrater(
    cx: number,
    cy: number,
    radius: number,
    canBreakBedrock = false,
    scorchOnly = false,
  ): number {
    if (radius <= 1) return 0;

    const affected: TerrainChunk[] = [];
    this.queryQuadtree(this.quadRoot, cx - radius, cy - radius, cx + radius, cy + radius, affected);
    if (affected.length === 0) return 0;

    const innerR = scorchOnly ? 0 : radius * 0.7;
    const innerRSq = innerR * innerR;
    const outerRSq = radius * radius;
    let carvedCells = 0;

    for (const chunk of affected) {
      let chunkModified = false;
      let colliderDirty = false;

      const baseGx = chunk.cx * GRID_DIM;
      const baseGy = chunk.cy * GRID_DIM;

      for (let ly = 0; ly < GRID_DIM; ly++) {
        const gy = baseGy + ly;
        if (gy >= this.cellsH) break;
        const wy = (gy + 0.5) * CELL_SIZE;
        const dy = wy - cy;
        const rowOffset = gy * this.cellsW;

        for (let lx = 0; lx < GRID_DIM; lx++) {
          const gx = baseGx + lx;
          if (gx >= this.cellsW) break;
          const wx = (gx + 0.5) * CELL_SIZE;
          const dx = wx - cx;
          const distSq = dx * dx + dy * dy;

          if (distSq > outerRSq) continue;

          const val = this.grid[rowOffset + gx] ?? 0;
          if (val === 0) continue;

          if (!scorchOnly && distSq <= innerRSq) {
            if (val === 1 || val === 2 || (val === 3 && canBreakBedrock)) {
              this.grid[rowOffset + gx] = 0;
              carvedCells++;
              chunkModified = true;
              colliderDirty = true;
              continue;
            }
          }

          // Soot / scorch ring in 0.7R <= r <= R (or bedrock scorch)
          const dist = Math.sqrt(distSq);
          const ringFactor = scorchOnly
            ? Math.max(0, 1 - dist / radius)
            : Math.max(0, 1 - (dist - innerR) / Math.max(1, radius - innerR));
          const sootAdd = Math.round(ringFactor * 205);
          const cellIdx = ly * GRID_DIM + lx;
          const prev = chunk.scorchMask[cellIdx] ?? 0;
          if (sootAdd > prev) {
            chunk.scorchMask[cellIdx] = Math.min(245, sootAdd);
            chunkModified = true;
          }
        }
      }

      if (chunkModified) chunk.dirtyTexture = true;
      if (colliderDirty) chunk.dirtyCollider = true;
    }

    this.remainingSolidCells = Math.max(0, this.remainingSolidCells - carvedCells);
    this.flushDirtyChunks();
    return carvedCells;
  }

  /**
   * QuadTree multi-shape line/trench erasure (adapted from xjxxjx1017/Destructible-Terrain-With-Phaser).
   * Carves an oriented thick line segment (width px) with scorched edges for laser slicing & AP tunneling.
   */
  public carveLine(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    width: number,
    canBreakBedrock = false,
  ): number {
    const halfW = Math.max(4, width * 0.5);
    const scorchR = halfW + 10;
    const minX = Math.min(x1, x2) - scorchR;
    const minY = Math.min(y1, y2) - scorchR;
    const maxX = Math.max(x1, x2) + scorchR;
    const maxY = Math.max(y1, y2) + scorchR;

    const affected: TerrainChunk[] = [];
    this.queryQuadtree(this.quadRoot, minX, minY, maxX, maxY, affected);
    if (affected.length === 0) return 0;

    const a: Pt = { x: x1, y: y1 };
    const b: Pt = { x: x2, y: y2 };
    let carvedCells = 0;

    for (const chunk of affected) {
      let chunkModified = false;
      let colliderDirty = false;
      const baseGx = chunk.cx * GRID_DIM;
      const baseGy = chunk.cy * GRID_DIM;

      for (let ly = 0; ly < GRID_DIM; ly++) {
        const gy = baseGy + ly;
        if (gy >= this.cellsH) break;
        const wy = (gy + 0.5) * CELL_SIZE;
        const rowOffset = gy * this.cellsW;

        for (let lx = 0; lx < GRID_DIM; lx++) {
          const gx = baseGx + lx;
          if (gx >= this.cellsW) break;
          const val = this.grid[rowOffset + gx] ?? 0;
          if (val === 0) continue;

          const wx = (gx + 0.5) * CELL_SIZE;
          const dist = pointToSegmentDist({ x: wx, y: wy }, a, b);
          if (dist > scorchR) continue;

          if (dist <= halfW && (val === 1 || val === 2 || (val === 3 && canBreakBedrock))) {
            this.grid[rowOffset + gx] = 0;
            carvedCells++;
            chunkModified = true;
            colliderDirty = true;
            continue;
          }

          const ringFactor = Math.max(0, 1 - (dist - halfW) / Math.max(1, scorchR - halfW));
          const sootAdd = Math.round(ringFactor * 220);
          const cellIdx = ly * GRID_DIM + lx;
          if (sootAdd > (chunk.scorchMask[cellIdx] ?? 0)) {
            chunk.scorchMask[cellIdx] = Math.min(245, sootAdd);
            chunkModified = true;
          }
        }
      }

      if (chunkModified) chunk.dirtyTexture = true;
      if (colliderDirty) chunk.dirtyCollider = true;
    }

    this.remainingSolidCells = Math.max(0, this.remainingSolidCells - carvedCells);
    this.flushDirtyChunks();
    return carvedCells;
  }

  /**
   * QuadTree arbitrary polygon erasure with scorch rim (subterranean star-craters & breaches).
   */
  public carvePolygon(poly: Pt[], scorchMargin = 14, canBreakBedrock = false): number {
    if (poly.length < 3) return 0;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }

    const affected: TerrainChunk[] = [];
    this.queryQuadtree(
      this.quadRoot,
      minX - scorchMargin,
      minY - scorchMargin,
      maxX + scorchMargin,
      maxY + scorchMargin,
      affected,
    );
    if (affected.length === 0) return 0;

    let carvedCells = 0;

    for (const chunk of affected) {
      let chunkModified = false;
      let colliderDirty = false;
      const baseGx = chunk.cx * GRID_DIM;
      const baseGy = chunk.cy * GRID_DIM;

      for (let ly = 0; ly < GRID_DIM; ly++) {
        const gy = baseGy + ly;
        if (gy >= this.cellsH) break;
        const wy = (gy + 0.5) * CELL_SIZE;
        if (wy < minY - scorchMargin || wy > maxY + scorchMargin) continue;
        const rowOffset = gy * this.cellsW;

        for (let lx = 0; lx < GRID_DIM; lx++) {
          const gx = baseGx + lx;
          if (gx >= this.cellsW) break;
          const val = this.grid[rowOffset + gx] ?? 0;
          if (val === 0) continue;

          const wx = (gx + 0.5) * CELL_SIZE;
          if (wx < minX - scorchMargin || wx > maxX + scorchMargin) continue;

          const pt = { x: wx, y: wy };
          if (pointInPolygon(pt, poly)) {
            if (val === 1 || val === 2 || (val === 3 && canBreakBedrock)) {
              this.grid[rowOffset + gx] = 0;
              carvedCells++;
              chunkModified = true;
              colliderDirty = true;
              continue;
            }
          }

          if (scorchMargin > 0) {
            let minEdgeDist = Infinity;
            for (let i = 0; i < poly.length; i++) {
              const d = pointToSegmentDist(pt, poly[i]!, poly[(i + 1) % poly.length]!);
              if (d < minEdgeDist) minEdgeDist = d;
            }
            if (minEdgeDist <= scorchMargin) {
              const sootAdd = Math.round((1 - minEdgeDist / scorchMargin) * 210);
              const cellIdx = ly * GRID_DIM + lx;
              if (sootAdd > (chunk.scorchMask[cellIdx] ?? 0)) {
                chunk.scorchMask[cellIdx] = Math.min(245, sootAdd);
                chunkModified = true;
              }
            }
          }
        }
      }

      if (chunkModified) chunk.dirtyTexture = true;
      if (colliderDirty) chunk.dirtyCollider = true;
    }

    this.remainingSolidCells = Math.max(0, this.remainingSolidCells - carvedCells);
    this.flushDirtyChunks();
    return carvedCells;
  }

  public carveRect(
    cx: number,
    cy: number,
    w: number,
    h: number,
    angleRad = 0,
    canBreakBedrock = false,
  ): number {
    return this.carvePolygon(this.buildRectPolygon(cx, cy, w, h, angleRad), 12, canBreakBedrock);
  }

  public getRemainingTerrainAreaRatio(): number {
    if (this.initialSolidCells <= 0) return 0;
    return this.remainingSolidCells / this.initialSolidCells;
  }

  public getCellAtWorld(wx: number, wy: number): number {
    const gx = Math.floor(wx / CELL_SIZE);
    const gy = Math.floor(wy / CELL_SIZE);
    if (gx < 0 || gy < 0 || gx >= this.cellsW || gy >= this.cellsH) return 0;
    return this.grid[gy * this.cellsW + gx] ?? 0;
  }

  public flushDirtyChunks(): void {
    for (const chunk of this.chunks) {
      if (chunk.dirtyTexture) {
        this.rebuildChunkTexture(chunk);
        chunk.dirtyTexture = false;
      }
      if (chunk.dirtyCollider) {
        this.rebuildChunkCollider(chunk);
        chunk.dirtyCollider = false;
      }
    }
  }

  private drawStrataPattern(ctx: CanvasRenderingContext2D, density: 1 | 2 | 3, worldYOffset = 0): void {
    const texImg = this.textures[density];
    if (texImg) {
      const pattern = ctx.createPattern(texImg, 'repeat');
      if (pattern) {
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, CHUNK_SIZE, CHUNK_SIZE);
        return;
      }
      ctx.drawImage(texImg, 0, 0, CHUNK_SIZE, CHUNK_SIZE);
      return;
    }

    if (density === 1) {
      ctx.fillStyle = '#755436';
      ctx.fillRect(0, 0, CHUNK_SIZE, CHUNK_SIZE);
      ctx.fillStyle = 'rgba(42, 28, 16, 0.11)';
      for (let y = 0; y < CHUNK_SIZE; y += 2) {
        const wy = worldYOffset + y;
        if (Math.floor(wy / 18) % 2 === 0 && wy % 18 < 3) {
          ctx.fillRect(0, y, CHUNK_SIZE, 2);
        }
      }
    } else if (density === 2) {
      ctx.fillStyle = '#5a4031';
      ctx.fillRect(0, 0, CHUNK_SIZE, CHUNK_SIZE);
      ctx.fillStyle = 'rgba(28, 16, 10, 0.14)';
      for (let y = 0; y < CHUNK_SIZE; y += 2) {
        const wy = worldYOffset + y;
        if (wy % 16 < 2) {
          ctx.fillRect(0, y, CHUNK_SIZE, 2);
        }
      }
    } else {
      ctx.fillStyle = '#384457';
      ctx.fillRect(0, 0, CHUNK_SIZE, CHUNK_SIZE);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
      for (let y = 0; y < CHUNK_SIZE; y += 2) {
        const wy = worldYOffset + y;
        if (wy % 24 < 3) {
          ctx.fillRect(0, y, CHUNK_SIZE, 2);
        }
      }
    }
  }

  private rebuildChunkTexture(chunk: TerrainChunk): void {
    const { ctx } = chunk;
    ctx.clearRect(0, 0, CHUNK_SIZE, CHUNK_SIZE);

    const loops = this.extractChunkContours(chunk, (d) => d > 0);
    if (loops.length === 0) {
      chunk.sprite.texture.source.update();
      return;
    }

    const baseGx = chunk.cx * GRID_DIM;
    const baseGy = chunk.cy * GRID_DIM;

    // 1. Clip to smooth marching-squares-smoothed solid silhouette (eliminates 4px blockiness!)
    ctx.save();
    ctx.beginPath();
    for (const loop of loops) {
      if (loop.length < 3) continue;
      ctx.moveTo(loop[0]!.x, loop[0]!.y);
      for (let i = 1; i < loop.length; i++) {
        ctx.lineTo(loop[i]!.x, loop[i]!.y);
      }
      ctx.closePath();
    }
    ctx.clip('evenodd');

    // 2. Base Soil layer
    this.drawStrataPattern(ctx, 1, chunk.worldY);

    // 3. Smooth Clay sub-layer clipped to clay/bedrock contours
    const clayLoops = this.extractChunkContours(chunk, (d) => d >= 2);
    if (clayLoops.length > 0) {
      ctx.save();
      ctx.beginPath();
      for (const loop of clayLoops) {
        if (loop.length < 3) continue;
        ctx.moveTo(loop[0]!.x, loop[0]!.y);
        for (let i = 1; i < loop.length; i++) {
          ctx.lineTo(loop[i]!.x, loop[i]!.y);
        }
        ctx.closePath();
      }
      ctx.clip('evenodd');
      this.drawStrataPattern(ctx, 2, chunk.worldY);

      // Subtle clay sedimentary striations
      ctx.fillStyle = 'rgba(28, 16, 10, 0.14)';
      for (let y = 8; y < CHUNK_SIZE; y += 16) {
        ctx.fillRect(0, y, CHUNK_SIZE, 2);
      }
      ctx.restore();
    }

    // 4. Smooth Bedrock sub-layer clipped to bedrock contours
    const bedrockLoops = this.extractChunkContours(chunk, (d) => d === 3);
    if (bedrockLoops.length > 0) {
      ctx.save();
      ctx.beginPath();
      for (const loop of bedrockLoops) {
        if (loop.length < 3) continue;
        ctx.moveTo(loop[0]!.x, loop[0]!.y);
        for (let i = 1; i < loop.length; i++) {
          ctx.lineTo(loop[i]!.x, loop[i]!.y);
        }
        ctx.closePath();
      }
      ctx.clip('evenodd');
      this.drawStrataPattern(ctx, 3, chunk.worldY);

      // Rock fracture lines & crystalline PBR quartz specular flecks
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.52)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let x = 12; x < CHUNK_SIZE; x += 28) {
        const y0 = ((chunk.cx * 19 + x) % 22) + 4;
        ctx.moveTo(x, y0);
        ctx.lineTo(x + 14, y0 + 26);
        ctx.lineTo(x + 6, y0 + 58);
      }
      ctx.stroke();

      // Sunlit fracture edge bevels
      ctx.strokeStyle = 'rgba(254, 215, 170, 0.16)';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      for (let x = 11; x < CHUNK_SIZE; x += 28) {
        const y0 = ((chunk.cx * 19 + x) % 22) + 3;
        ctx.moveTo(x, y0);
        ctx.lineTo(x + 14, y0 + 26);
      }
      ctx.stroke();

      // Stroke ONLY true interior rock edges (never shared chunk seams!)
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.30)';
      ctx.lineWidth = 2;
      for (const loop of bedrockLoops) {
        if (loop.length < 3) continue;
        ctx.beginPath();
        for (let i = 0; i < loop.length; i++) {
          const a = loop[i]!;
          const b = loop[(i + 1) % loop.length]!;
          const onSharedSeam =
            (a.x <= 1 && b.x <= 1) ||
            (a.x >= CHUNK_SIZE - 1 && b.x >= CHUNK_SIZE - 1) ||
            (a.y <= 1 && b.y <= 1) ||
            (a.y >= CHUNK_SIZE - 1 && b.y >= CHUNK_SIZE - 1);
          if (onSharedSeam) continue;
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // 5. Organic geological pebbles & grain speckles inside soil/clay
    for (let i = 0; i < 28; i++) {
      const seed = chunk.cx * 97 + chunk.cy * 53 + i * 31;
      const px = (seed * 17) % CHUNK_SIZE;
      const py = (seed * 29) % CHUNK_SIZE;
      const r = 1.2 + (seed % 3) * 0.7;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(254, 224, 182, 0.13)' : 'rgba(15, 10, 6, 0.18)';
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // 6. Smooth crater scorch/soot gradients + ember specks (replaces 4x4 square stamps)
    for (let ly = 0; ly < GRID_DIM; ly += 2) {
      const gy = baseGy + ly;
      if (gy >= this.cellsH) break;
      for (let lx = 0; lx < GRID_DIM; lx += 2) {
        const gx = baseGx + lx;
        if (gx >= this.cellsW) break;
        const soot = Math.max(
          chunk.scorchMask[ly * GRID_DIM + lx] ?? 0,
          chunk.scorchMask[ly * GRID_DIM + Math.min(GRID_DIM - 1, lx + 1)] ?? 0,
          chunk.scorchMask[Math.min(GRID_DIM - 1, ly + 1) * GRID_DIM + lx] ?? 0,
        );
        if (soot <= 12) continue;

        const cx = (lx + 1) * CELL_SIZE;
        const cy = (ly + 1) * CELL_SIZE;
        const alpha = (soot / 255) * 0.72;
        const grad = ctx.createRadialGradient(cx, cy, 1, cx, cy, 10);
        grad.addColorStop(0, `rgba(10, 9, 8, ${alpha})`);
        grad.addColorStop(0.6, `rgba(24, 18, 14, ${alpha * 0.65})`);
        grad.addColorStop(1, 'rgba(24, 18, 14, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, 10, 0, Math.PI * 2);
        ctx.fill();

        if (soot > 140 && ((lx * 7 + ly * 13) & 3) === 0) {
          ctx.fillStyle = `rgba(249, 115, 22, ${Math.min(0.65, (soot - 130) / 140)})`;
          ctx.beginPath();
          ctx.arc(cx + ((lx & 1) ? 1.5 : -1.5), cy, 1.3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 7. Smooth inner rim bevel shadow ONLY along true air-facing edges (eliminates 128px chunk grid seams!)
    ctx.strokeStyle = 'rgba(8, 10, 14, 0.42)';
    ctx.lineWidth = 4;
    for (const loop of loops) {
      if (loop.length < 3) continue;
      ctx.beginPath();
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i]!;
        const b = loop[(i + 1) % loop.length]!;
        const onSharedSeam =
          (a.x <= 1 && b.x <= 1) ||
          (a.x >= CHUNK_SIZE - 1 && b.x >= CHUNK_SIZE - 1) ||
          (a.y <= 1 && b.y <= 1) ||
          (a.y >= CHUNK_SIZE - 1 && b.y >= CHUNK_SIZE - 1);
        if (onSharedSeam) continue;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    }

    // Exposed sunset highlight along top rock/turf edge + grass blades
    for (let lx = 0; lx < GRID_DIM; lx++) {
      const gx = baseGx + lx;
      if (gx >= this.cellsW) break;
      for (let ly = 0; ly < GRID_DIM; ly++) {
        const gy = baseGy + ly;
        if (gy >= this.cellsH) break;
        const density = this.grid[gy * this.cellsW + gx] ?? 0;
        if (density !== 1) continue;
        const above = gy > 0 ? (this.grid[(gy - 1) * this.cellsW + gx] ?? 0) : 0;
        if (above !== 0) continue;
        const soot = chunk.scorchMask[ly * GRID_DIM + lx] ?? 0;
        if (soot > 70) continue;

        const px = lx * CELL_SIZE;
        const py = ly * CELL_SIZE;
        ctx.fillStyle = '#538a40';
        ctx.beginPath();
        ctx.ellipse(px + 2, py + 1.8, 3.8, 2.6, 0, 0, Math.PI * 2);
        ctx.fill();

        // Warm sunset grazing rim on top turf ridge
        ctx.fillStyle = 'rgba(253, 224, 171, 0.28)';
        ctx.fillRect(px, py, CELL_SIZE, 1.4);

        if ((gx & 1) === 0) {
          ctx.strokeStyle = '#7bb85d';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(px + 1, py + 2);
          ctx.lineTo(px + ((gx & 2) ? 3 : -0.5), py - 2);
          ctx.stroke();
        }
      }
    }

    ctx.restore();

    chunk.sprite.texture.source.update();
  }

  private rebuildChunkCollider(chunk: TerrainChunk): void {
    if (chunk.collider) {
      this.world.removeCollider(chunk.collider, false);
      chunk.collider = null;
    }

    const loops = this.extractChunkContours(chunk, (d) => d > 0);
    if (loops.length === 0) return;

    // Simplify via Ramer-Douglas-Peucker (epsilon = 2.0 px)
    const simplified: { poly: Pt[]; area: number }[] = [];
    for (const rawLoop of loops) {
      const closed = rawLoop.concat([rawLoop[0]!]);
      const simp = rdpSimplify(closed, 2.0);
      if (simp.length >= 4) {
        simp.pop();
      }
      if (simp.length < 3) continue;
      const area = signedArea(simp);
      if (Math.abs(area) < 4.0) continue;
      simplified.push({ poly: simp, area });
    }

    if (simplified.length === 0) return;

    const outers = simplified.filter((s) => s.area > 0);
    const holes = simplified.filter((s) => s.area < 0);

    const flatVertices: number[] = [];
    const triIndices: number[] = [];

    for (const outer of outers) {
      const assignedHoles: Pt[][] = [];
      for (const h of holes) {
        if (pointInPolygon(h.poly[0]!, outer.poly)) {
          assignedHoles.push(h.poly);
        }
      }

      const earcutData: number[] = [];
      const holeIndices: number[] = [];

      for (const p of outer.poly) {
        earcutData.push(p.x, p.y);
      }
      for (const hPoly of assignedHoles) {
        holeIndices.push(earcutData.length / 2);
        for (const p of hPoly) {
          earcutData.push(p.x, p.y);
        }
      }

      const localTris = earcut(earcutData, holeIndices.length > 0 ? holeIndices : undefined, 2);
      const baseVertexIdx = flatVertices.length / 2;

      for (let i = 0; i < earcutData.length; i += 2) {
        flatVertices.push(earcutData[i]! + chunk.worldX, earcutData[i + 1]! + chunk.worldY);
      }

      // Mandatory degenerate triangle filter: area < 1e-3 skipped to protect Rapier WASM
      for (let i = 0; i < localTris.length; i += 3) {
        const i0 = localTris[i]!;
        const i1 = localTris[i + 1]!;
        const i2 = localTris[i + 2]!;
        const x1 = earcutData[i0 * 2]!;
        const y1 = earcutData[i0 * 2 + 1]!;
        const x2 = earcutData[i1 * 2]!;
        const y2 = earcutData[i1 * 2 + 1]!;
        const x3 = earcutData[i2 * 2]!;
        const y3 = earcutData[i2 * 2 + 1]!;
        const triArea = 0.5 * Math.abs((x2 - x1) * (y3 - y1) - (x3 - x1) * (y2 - y1));
        if (triArea >= 1e-3) {
          triIndices.push(baseVertexIdx + i0, baseVertexIdx + i1, baseVertexIdx + i2);
        }
      }
    }

    if (triIndices.length < 3) return;

    const vertices = new Float32Array(flatVertices);
    const indices = new Uint32Array(triIndices);

    try {
      const desc = RAPIER.ColliderDesc.trimesh(
        vertices,
        indices,
        RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
      )
        .setFriction(0.85)
        .setRestitution(0.05)
        .setCollisionGroups((0x0001 << 16) | 0xffff);
      chunk.collider = this.world.createCollider(desc, this.terrainBody);
    } catch {
      // Polyline fallback in edge-case degenerate contour
      const firstOuter = outers[0];
      if (firstOuter && firstOuter.poly.length >= 2) {
        const pts = new Float32Array(firstOuter.poly.length * 2);
        for (let i = 0; i < firstOuter.poly.length; i++) {
          pts[i * 2] = firstOuter.poly[i]!.x + chunk.worldX;
          pts[i * 2 + 1] = firstOuter.poly[i]!.y + chunk.worldY;
        }
        const polyDesc = RAPIER.ColliderDesc.polyline(pts)
          .setFriction(0.85)
          .setCollisionGroups((0x0001 << 16) | 0xffff);
        chunk.collider = this.world.createCollider(polyDesc, this.terrainBody);
      }
    }
  }

  private extractChunkContours(chunk: TerrainChunk, predicate: (density: number) => boolean): Pt[][] {
    const baseGx = chunk.cx * GRID_DIM;
    const baseGy = chunk.cy * GRID_DIM;
    const isSolid = (lx: number, ly: number): boolean => {
      if (lx < 0 || ly < 0 || lx >= GRID_DIM || ly >= GRID_DIM) return false;
      const gx = baseGx + lx;
      const gy = baseGy + ly;
      if (gx >= this.cellsW || gy >= this.cellsH) return false;
      return predicate(this.grid[gy * this.cellsW + gx] ?? 0);
    };

    const key = (vx: number, vy: number): number => vy * (GRID_DIM + 1) + vx;
    const adj = new Map<number, number[]>();

    const addEdge = (x0: number, y0: number, x1: number, y1: number): void => {
      const k0 = key(x0, y0);
      const k1 = key(x1, y1);
      const list = adj.get(k0);
      if (list) list.push(k1);
      else adj.set(k0, [k1]);
    };

    let solidCount = 0;
    for (let ly = 0; ly < GRID_DIM; ly++) {
      for (let lx = 0; lx < GRID_DIM; lx++) {
        if (!isSolid(lx, ly)) continue;
        solidCount++;
        if (!isSolid(lx, ly - 1)) addEdge(lx, ly, lx + 1, ly);
        if (!isSolid(lx + 1, ly)) addEdge(lx + 1, ly, lx + 1, ly + 1);
        if (!isSolid(lx, ly + 1)) addEdge(lx + 1, ly + 1, lx, ly + 1);
        if (!isSolid(lx - 1, ly)) addEdge(lx, ly + 1, lx, ly);
      }
    }

    if (solidCount === 0) return [];

    const loops: Pt[][] = [];
    const stride = GRID_DIM + 1;

    for (const [startKey] of adj) {
      while (true) {
        const startNext = adj.get(startKey);
        if (!startNext || startNext.length === 0) break;

        const loop: Pt[] = [];
        let curr = startKey;
        let next = startNext.pop()!;
        const firstNext = next;

        const pushPt = (k: number): void => {
          const vx = k % stride;
          const vy = Math.floor(k / stride);
          loop.push({ x: vx * CELL_SIZE, y: vy * CELL_SIZE });
        };

        pushPt(curr);

        let guard = 0;
        while (next !== startKey && guard < 8192) {
          guard++;
          pushPt(next);
          const choices = adj.get(next);
          if (!choices || choices.length === 0) break;

          let pickedIdx = choices.length - 1;
          if (choices.length > 1) {
            // Turn right/clockwise consistently on saddle vertices
            const cx = next % stride;
            const cy = Math.floor(next / stride);
            const px = curr % stride;
            const py = Math.floor(curr / stride);
            const inDx = cx - px;
            const inDy = cy - py;
            const rightDx = -inDy;
            const rightDy = inDx;
            for (let c = 0; c < choices.length; c++) {
              const cand = choices[c]!;
              const nx = (cand % stride) - cx;
              const ny = Math.floor(cand / stride) - cy;
              if (nx === rightDx && ny === rightDy) {
                pickedIdx = c;
                break;
              }
            }
          }

          curr = next;
          next = choices.splice(pickedIdx, 1)[0]!;
          if (curr === startKey && next === firstNext) break;
        }

        if (loop.length >= 3) {
          // Smooth interior staircase vertices while keeping chunk borders flush
          const smoothed: Pt[] = [];
          for (let i = 0; i < loop.length; i++) {
            const prev = loop[(i - 1 + loop.length) % loop.length]!;
            const pt = loop[i]!;
            const nxt = loop[(i + 1) % loop.length]!;
            const onBorder =
              pt.x <= 0 || pt.x >= CHUNK_SIZE || pt.y <= 0 || pt.y >= CHUNK_SIZE;
            if (onBorder) {
              smoothed.push(pt);
            } else {
              smoothed.push({
                x: prev.x * 0.22 + pt.x * 0.56 + nxt.x * 0.22,
                y: prev.y * 0.22 + pt.y * 0.56 + nxt.y * 0.22,
              });
            }
          }
          loops.push(smoothed);
        }
      }
    }

    return loops;
  }

  public dispose(): void {
    for (const chunk of this.chunks) {
      if (chunk.collider) {
        try {
          this.world.removeCollider(chunk.collider, false);
        } catch {
          // ignore
        }
      }
      if (chunk.sprite.parent === this.layer) {
        this.layer.removeChild(chunk.sprite);
      }
      chunk.sprite.destroy({ texture: true });
    }
    this.chunks.length = 0;
  }
}
