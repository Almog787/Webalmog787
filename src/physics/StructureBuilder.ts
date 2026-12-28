import RAPIER from '@dimforge/rapier2d-compat';
import { Container, Graphics, Texture, TilingSprite } from 'pixi.js';
import type { SoundEngine } from '../audio/SoundEngine';
import type { DebrisObjectPool } from '../core/ObjectPool';
import type { LevelDefinition, MaterialSpec, MaterialType } from '../types/game';
import type { CameraEffects } from '../vfx/CameraEffects';
import type { ParticleSystem } from '../vfx/ParticleSystem';
import type { ScorePopupManager } from '../vfx/ScorePopupManager';
import type { FragmentWorkerClient } from '../workers/fragmentWorkerClient';
import { PIXELS_PER_METER } from './PhysicsWorld';
import type { TerrainGrid } from './TerrainGrid';
import type { VoronoiPt } from './VoronoiFracture';

export const MATERIAL_SPECS: Record<MaterialType, MaterialSpec> = {
  glass: {
    type: 'glass',
    label: 'Tempered Glass',
    density: 1.2,
    friction: 0.2,
    restitution: 0.1,
    maxHp: 32,
    contactForceThreshold: 1400,
    damageThresholds: [0.65, 0.3],
    maxJointStrainPx: 2.5,
    maxJointAngleRad: 0.06,
    scoreValue: 90,
    color: 0x93d5f5,
    spritePrefix: 'glass',
    maxSpriteStage: 2,
  },
  wood: {
    type: 'wood',
    label: 'Timber Beam',
    density: 0.7,
    friction: 0.6,
    restitution: 0.15,
    maxHp: 95,
    contactForceThreshold: 3800,
    damageThresholds: [0.65, 0.35],
    maxJointStrainPx: 6.0,
    maxJointAngleRad: 0.16,
    scoreValue: 110,
    color: 0xa36a3e,
    spritePrefix: 'wood',
    maxSpriteStage: 2,
  },
  brick: {
    type: 'brick',
    label: 'Masonry Brick',
    density: 1.8,
    friction: 0.75,
    restitution: 0.05,
    maxHp: 175,
    contactForceThreshold: 7200,
    damageThresholds: [0.6, 0.25],
    maxJointStrainPx: 3.5,
    maxJointAngleRad: 0.08,
    scoreValue: 160,
    color: 0xb84e38,
    spritePrefix: 'brick',
    maxSpriteStage: 3,
  },
  concrete: {
    type: 'concrete',
    label: 'Reinforced Concrete',
    density: 2.5,
    friction: 0.85,
    restitution: 0.05,
    maxHp: 380,
    contactForceThreshold: 14500,
    damageThresholds: [0.7, 0.4, 0.15],
    maxJointStrainPx: 5.0,
    maxJointAngleRad: 0.09,
    scoreValue: 260,
    color: 0x7c848e,
    spritePrefix: 'concrete',
    maxSpriteStage: 3,
  },
  metal: {
    type: 'metal',
    label: 'Steel Girder',
    density: 3.2,
    friction: 0.55,
    restitution: 0.16,
    maxHp: 460,
    contactForceThreshold: 18500,
    damageThresholds: [0.72, 0.4, 0.16],
    maxJointStrainPx: 7.5,
    maxJointAngleRad: 0.18,
    scoreValue: 340,
    color: 0x64748b,
    spritePrefix: 'concrete',
    maxSpriteStage: 3,
  },
  barrel: {
    type: 'barrel',
    label: 'Fuel Drum',
    density: 1.1,
    friction: 0.65,
    restitution: 0.12,
    maxHp: 45,
    contactForceThreshold: 2800,
    damageThresholds: [0.5],
    maxJointStrainPx: 4.0,
    maxJointAngleRad: 0.2,
    scoreValue: 300,
    color: 0xd93829,
    spritePrefix: 'barrel',
    maxSpriteStage: 1,
  },
  core: {
    type: 'core',
    label: 'Structural Core',
    density: 1.9,
    friction: 0.7,
    restitution: 0.08,
    maxHp: 120,
    contactForceThreshold: 5500,
    damageThresholds: [0.5],
    maxJointStrainPx: 4.5,
    maxJointAngleRad: 0.12,
    scoreValue: 500,
    color: 0x22d3ee,
    spritePrefix: 'core',
    maxSpriteStage: 1,
  },
};

export interface BlockInstance {
  id: number;
  material: MaterialType;
  spec: MaterialSpec;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  sprite: Container;
  tileVisual: TilingSprite | null;
  scorchOverlay: Graphics;
  crackOverlay: Graphics;
  w: number;
  h: number;
  hp: number;
  maxHp: number;
  damageStage: number;
  scorchLevel: number;
  massScore: number;
  destroyed: boolean;
  isFragment: boolean;
  shardAgeSec: number;
  shardMaxLifeSec: number;
  onFireSec: number;
  prevX: number;
  prevY: number;
  prevAngle: number;
  currX: number;
  currY: number;
  currAngle: number;
}

interface JointLink {
  joint: RAPIER.ImpulseJoint;
  blockA: BlockInstance;
  blockB: BlockInstance;
  maxStrainPx: number;
  maxAngleRad: number;
  initialAngleDiff: number;
}

const MAX_DYNAMIC_FRAGMENTS = 28;
const COMBO_WINDOW_SEC = 0.65;

export class StructureBuilder {
  private readonly world: RAPIER.World;
  private readonly layer: Container;
  private readonly textures: Record<string, Texture>;
  private readonly fallbackTexture: Texture;
  private readonly debrisPool: DebrisObjectPool;
  private readonly particles: ParticleSystem;
  private readonly cameraEffects: CameraEffects;
  private readonly sound: SoundEngine;
  private readonly terrain: TerrainGrid;
  private readonly fragmentClient: FragmentWorkerClient;
  private readonly popups: ScorePopupManager;

  private readonly blocks: BlockInstance[] = [];
  private readonly colliderToBlock = new Map<number, BlockInstance>();
  private readonly joints: JointLink[] = [];
  private readonly pendingBarrelBlasts: Array<{ x: number; y: number }> = [];

  public initialMass = 0;
  public destroyedMass = 0;
  public coresTotal = 0;
  public coresDestroyed = 0;
  public directScore = 0;
  public chainBonusScore = 0;

  private nextBlockId = 1;
  private activeFragmentCount = 0;
  private activeDirectWeaponFrame = false;
  private fireSpreadAccum = 0;
  private settleGraceSec = 0.45;

  // Rolling time-window ComboTracker (adapted from feliperyba/angry-aliens-phaser)
  private comboCount = 0;
  private comboTimerSec = 0;
  private lastComboX = 0;
  private lastComboY = 0;

  private static readonly IMPACT_WEIGHT_MULT: Record<MaterialType, number> = {
    glass: 4.5,
    wood: 8.0,
    brick: 11.0,
    concrete: 16.0,
    metal: 20.0,
    barrel: 5.5,
    core: 9.0,
  };

  constructor(deps: {
    world: RAPIER.World;
    layer: Container;
    textures: Record<string, Texture>;
    fallbackTexture: Texture;
    debrisPool: DebrisObjectPool;
    particles: ParticleSystem;
    cameraEffects: CameraEffects;
    sound: SoundEngine;
    terrain: TerrainGrid;
    fragmentClient: FragmentWorkerClient;
    popups: ScorePopupManager;
  }) {
    this.world = deps.world;
    this.layer = deps.layer;
    this.textures = deps.textures;
    this.fallbackTexture = deps.fallbackTexture;
    this.debrisPool = deps.debrisPool;
    this.particles = deps.particles;
    this.cameraEffects = deps.cameraEffects;
    this.sound = deps.sound;
    this.terrain = deps.terrain;
    this.fragmentClient = deps.fragmentClient;
    this.popups = deps.popups;
  }

  private createBlockVisual(
    material: MaterialType,
    spec: MaterialSpec,
    w: number,
    h: number,
  ): { container: Container; tileVisual: TilingSprite; scorchOverlay: Graphics; crackOverlay: Graphics } {
    const container = new Container();

    const texKey = `${spec.spritePrefix}_0`;
    const tex = this.textures[texKey] ?? this.fallbackTexture;
    const isFallback = tex === this.fallbackTexture;

    const scaleRatio = isFallback ? 1 : Math.max(0.38, Math.min(1.0, Math.min(w, h) / 42));
    const tileVisual = new TilingSprite({
      texture: tex,
      width: w,
      height: h,
      anchor: 0.5,
      tileScale: { x: scaleRatio, y: scaleRatio },
    });
    if (isFallback || material === 'metal') {
      tileVisual.tint = material === 'metal' ? 0x64748b : spec.color;
    }
    if (material === 'glass') {
      tileVisual.alpha = 0.78;
    }
    container.addChild(tileVisual);

    const arch = new Graphics();
    const hw = w * 0.5;
    const hh = h * 0.5;

    // PBR directional sunset key rim (upper-left warm bounce) + cool ambient shadow edge (lower-right)
    arch.moveTo(-hw + 1, hh - 1).lineTo(-hw + 1, -hh + 1).lineTo(hw - 1, -hh + 1)
      .stroke({
        width: material === 'metal' || material === 'glass' ? 1.8 : 1.4,
        color: material === 'glass' ? 0xfff7ed : 0xfed7aa,
        alpha: material === 'glass' ? 0.65 : material === 'metal' ? 0.48 : 0.28,
      });
    arch.moveTo(hw - 1, -hh + 1).lineTo(hw - 1, hh - 1).lineTo(-hw + 1, hh - 1)
      .stroke({ width: 1.8, color: 0x0b1526, alpha: 0.52 });

    // Subtle ground/contact AO shading along lower base of every block
    if (h >= 18) {
      arch.rect(-hw + 1, hh - Math.min(10, h * 0.28), w - 2, Math.min(10, h * 0.28))
        .fill({ color: 0x090d16, alpha: material === 'glass' ? 0.08 : 0.19 });
    }

    if (material === 'glass') {
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.5, color: 0xe0f2fe, alpha: 0.72 });
      const clampX = (x: number) => Math.max(-hw + 1.5, Math.min(hw - 1.5, x));
      const streakW = Math.min(w * 0.48, 22);
      // Warm sunset Fresnel reflection streak strictly inside block bounds
      arch.poly([
        clampX(-hw + 2.5), hh - 2,
        clampX(-hw + 2.5 + streakW), -hh + 2,
        clampX(-hw + 7.5 + streakW), -hh + 2,
        clampX(-hw + 7.5), hh - 2,
      ]).fill({ color: 0xffedd5, alpha: 0.24 });
      if (w >= 44) {
        arch.poly([
          clampX(-hw + 11 + streakW), hh - 2,
          clampX(-hw + 14 + streakW), -hh + 2,
          clampX(-hw + 17 + streakW), -hh + 2,
          clampX(-hw + 14 + streakW), hh - 2,
        ]).fill({ color: 0xbae6fd, alpha: 0.20 });
      }
      if (w >= 72) {
        for (let mx = -hw + 36; mx < hw - 18; mx += 44) {
          arch.moveTo(mx, -hh).lineTo(mx, hh).stroke({ width: 1.5, color: 0x94a3b8, alpha: 0.55 });
        }
      }
    } else if (material === 'metal') {
      // Weathered brushed steel girder I-beam flanges + rivets + oxidized patina
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.8, color: 0x0f172a, alpha: 0.94 });
      if (w >= h * 1.6) {
        arch.rect(-hw + 1, -hh + 2, w - 2, 4).fill({ color: 0xcbd5e1, alpha: 0.48 });
        arch.rect(-hw + 1, -hh + 6, w - 2, 1.5).fill({ color: 0x92400e, alpha: 0.24 });
        arch.rect(-hw + 1, hh - 6, w - 2, 4).fill({ color: 0x0f172a, alpha: 0.52 });
        for (let rx = -hw + 14; rx <= hw - 10; rx += 28) {
          arch.circle(rx, 0, 2.2).fill({ color: 0x1e293b, alpha: 0.85 });
          arch.circle(rx - 0.5, -0.5, 1.5).fill({ color: 0xe2e8f0, alpha: 0.85 });
        }
      } else {
        arch.rect(-hw + 2, -hh + 1, 4, h - 2).fill({ color: 0xcbd5e1, alpha: 0.46 });
        arch.rect(-hw + 6, -hh + 1, 1.5, h - 2).fill({ color: 0x92400e, alpha: 0.24 });
        arch.rect(hw - 6, -hh + 1, 4, h - 2).fill({ color: 0x0f172a, alpha: 0.52 });
        for (let ry = -hh + 14; ry <= hh - 10; ry += 28) {
          arch.circle(0, ry, 2.2).fill({ color: 0x1e293b, alpha: 0.85 });
          arch.circle(-0.5, ry - 0.5, 1.5).fill({ color: 0xe2e8f0, alpha: 0.85 });
        }
      }
      // Diagonal brushed metal sheen
      arch.moveTo(-hw + 4, -hh + 3).lineTo(hw - 4, -hh + 3)
        .stroke({ width: 1.2, color: 0xfff7ed, alpha: 0.36 });
    } else if (material === 'wood') {
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.2, color: 0x451a03, alpha: 0.6 });
      if (w >= 64) {
        arch.circle(-hw + 6, 0, 2).fill({ color: 0x1e293b, alpha: 0.78 });
        arch.circle(hw - 6, 0, 2).fill({ color: 0x1e293b, alpha: 0.78 });
      }
    } else if (material === 'concrete') {
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.5, color: 0x334155, alpha: 0.78 });
      // Weathered water-stain top drip & exposed aggregate flecks
      arch.rect(-hw + 2, -hh + 1, w - 4, Math.min(6, h * 0.22)).fill({ color: 0xfef3c7, alpha: 0.12 });
      if (w >= 60) {
        for (let rx = -hw + 24; rx < hw - 12; rx += 48) {
          arch.circle(rx, 0, 1.8).fill({ color: 0x1e293b, alpha: 0.7 });
        }
      }
    } else if (material === 'barrel') {
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.5, color: 0x7f1d1d, alpha: 0.85 });
      arch.rect(-hw + 1, -4, w - 2, 8).fill({ color: 0xfacc15, alpha: 0.82 });
      arch.rect(-hw + 4, -hh + 2, 5, h - 4).fill({ color: 0xfef3c7, alpha: 0.22 });
      arch.moveTo(-hw + 1, -hh * 0.45).lineTo(hw - 1, -hh * 0.45).stroke({ width: 2, color: 0x450a0a, alpha: 0.65 });
      arch.moveTo(-hw + 1, hh * 0.45).lineTo(hw - 1, hh * 0.45).stroke({ width: 2, color: 0x450a0a, alpha: 0.65 });
    } else if (material === 'core') {
      arch.rect(-hw, -hh, w, h).stroke({ width: 2, color: 0x06b6d4, alpha: 0.9 });
      arch.circle(0, 0, Math.min(hw, hh) * 0.45).stroke({ width: 2.2, color: 0x67e8f9, alpha: 0.95 });
      arch.circle(-hw * 0.15, -hh * 0.15, Math.min(hw, hh) * 0.16).fill({ color: 0xe0f2fe, alpha: 0.85 });
    } else {
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.2, color: 0x451a03, alpha: 0.48 });
    }
    container.addChild(arch);

    const scorchOverlay = new Graphics();
    container.addChild(scorchOverlay);

    const crackOverlay = new Graphics();
    container.addChild(crackOverlay);

    return { container, tileVisual, scorchOverlay, crackOverlay };
  }

  private createVoronoiShardVisual(
    material: MaterialType,
    spec: MaterialSpec,
    localVertices: VoronoiPt[],
    offsetX: number,
    offsetY: number,
    damageStage: number,
    scorchLevel: number,
  ): { container: Container; scorchOverlay: Graphics; crackOverlay: Graphics } {
    const container = new Container();

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const flat: number[] = [];
    for (const p of localVertices) {
      flat.push(p.x, p.y);
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }

    const boxW = Math.max(8, maxX - minX + 4);
    const boxH = Math.max(8, maxY - minY + 4);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;

    const texStage = Math.min(spec.maxSpriteStage, Math.max(1, damageStage));
    const texKey = `${spec.spritePrefix}_${texStage}`;
    const tex = this.textures[texKey] ?? this.textures[`${spec.spritePrefix}_0`] ?? this.fallbackTexture;
    const isFallback = tex === this.fallbackTexture;

    const maskPoly = new Graphics();
    maskPoly.poly(flat).fill({ color: 0xffffff });
    container.addChild(maskPoly);

    const scaleRatio = isFallback ? 1 : Math.max(0.4, Math.min(1.0, Math.min(boxW, boxH) / 36));
    const tileShard = new TilingSprite({
      texture: tex,
      width: boxW,
      height: boxH,
      anchor: 0.5,
      tileScale: { x: scaleRatio, y: scaleRatio },
    });
    tileShard.x = cx;
    tileShard.y = cy;
    // Align tile pattern seamlessly to where this Voronoi piece fractured out of the parent block
    tileShard.tilePosition.x = -offsetX;
    tileShard.tilePosition.y = -offsetY;
    if (isFallback || material === 'metal') {
      tileShard.tint = material === 'metal' ? 0x64748b : spec.color;
    }
    if (material === 'glass') {
      tileShard.alpha = 0.78;
    }
    tileShard.mask = maskPoly;
    container.addChild(tileShard);

    // Beveled fracture rim & material accents clipped neatly around Voronoi silhouette
    const edgeOverlay = new Graphics();
    const strokeColor =
      material === 'glass' ? 0xe0f2fe : material === 'metal' ? 0x1e293b : 0x090d16;
    edgeOverlay.poly(flat).stroke({ width: material === 'glass' ? 1.3 : 1.7, color: strokeColor, alpha: 0.85 });

    if (localVertices.length >= 2) {
      const a = localVertices[0]!;
      const b = localVertices[1]!;
      edgeOverlay
        .moveTo(a.x * 0.82, a.y * 0.82)
        .lineTo(b.x * 0.82, b.y * 0.82)
        .stroke({ width: 1.2, color: 0xffffff, alpha: material === 'glass' ? 0.65 : 0.28 });
    }
    if (material === 'glass' && localVertices.length >= 3) {
      edgeOverlay
        .moveTo(cx - boxW * 0.22, cy + boxH * 0.22)
        .lineTo(cx + boxW * 0.22, cy - boxH * 0.22)
        .stroke({ width: 2.2, color: 0xffffff, alpha: 0.24 });
    } else if (material === 'metal') {
      edgeOverlay.circle(cx, cy, 1.8).fill({ color: 0xcbd5e1, alpha: 0.75 });
    }
    container.addChild(edgeOverlay);

    const scorchOverlay = new Graphics();
    if (scorchLevel > 0.05) {
      scorchOverlay.poly(flat).fill({ color: 0x090d16, alpha: Math.min(0.62, scorchLevel * 0.55) });
    }
    container.addChild(scorchOverlay);

    const crackOverlay = new Graphics();
    container.addChild(crackOverlay);
    return { container, scorchOverlay, crackOverlay };
  }

  private drawCracks(block: BlockInstance, stage: number): void {
    const g = block.crackOverlay;
    g.clear();
    if (stage <= 0) return;

    const hw = block.w * 0.5;
    const hh = block.h * 0.5;
    const strokeColor =
      block.material === 'glass' ? 0xe0f2fe : block.material === 'metal' ? 0xf97316 : 0x090d16;
    const alpha = block.material === 'glass' ? 0.85 : Math.min(0.88, 0.42 + stage * 0.16);

    const lines = Math.min(8, 2 + stage * 2);
    for (let i = 0; i < lines; i++) {
      const seed = block.id * 31 + i * 17;
      const sx = (((seed * 13) % 100) / 100 - 0.5) * block.w * 0.65;
      const sy = (((seed * 23) % 100) / 100 - 0.5) * block.h * 0.65;
      const angle = ((seed % 360) * Math.PI) / 180;
      const len = Math.min(Math.max(block.w, block.h) * 0.42, 16 + stage * 12);
      const mx = Math.max(-hw + 2, Math.min(hw - 2, sx + Math.cos(angle) * len * 0.5));
      const my = Math.max(-hh + 2, Math.min(hh - 2, sy + Math.sin(angle) * len * 0.5));
      const ex = Math.max(-hw + 2, Math.min(hw - 2, sx + Math.cos(angle + 0.45) * len));
      const ey = Math.max(-hh + 2, Math.min(hh - 2, sy + Math.sin(angle - 0.35) * len));

      g.moveTo(sx, sy).lineTo(mx, my).lineTo(ex, ey)
        .stroke({ width: block.material === 'glass' ? 1.1 : 1.7, color: strokeColor, alpha });
    }
  }

  private applyBlockScorch(block: BlockInstance, amount: number, blastX: number, blastY: number): void {
    if (block.destroyed || amount <= 0.04) return;
    block.scorchLevel = Math.min(0.85, block.scorchLevel + amount);
    const g = block.scorchOverlay;
    g.clear();
    if (block.isFragment) return;

    const hw = block.w * 0.5;
    const hh = block.h * 0.5;
    const dx = blastX - block.currX;
    const dy = blastY - block.currY;
    const c = Math.cos(-block.currAngle);
    const s = Math.sin(-block.currAngle);
    const lx = Math.max(-hw, Math.min(hw, dx * c - dy * s));
    const ly = Math.max(-hh, Math.min(hh, dx * s + dy * c));

    g.rect(-hw, -hh, block.w, block.h).fill({ color: 0x090d16, alpha: block.scorchLevel * 0.35 });
    g.circle(lx * 0.65, ly * 0.65, Math.max(12, Math.min(hw, hh) * 1.1)).fill({
      color: 0x090d16,
      alpha: Math.min(0.55, block.scorchLevel * 0.6),
    });
  }

  private spawnBlockInternal(params: {
    material: MaterialType;
    x: number;
    y: number;
    w: number;
    h: number;
    angleRad: number;
    anchored: boolean;
    isFragment: boolean;
    polygonVertices?: VoronoiPt[];
    shardOffsetX?: number;
    shardOffsetY?: number;
    parentDamageStage?: number;
    parentScorchLevel?: number;
    hpOverride?: number;
    vx?: number;
    vy?: number;
    angVel?: number;
  }): BlockInstance {
    const spec = MATERIAL_SPECS[params.material];
    const bodyDesc = (params.anchored ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic())
      .setTranslation(params.x, params.y)
      .setRotation(params.angleRad)
      .setLinearDamping(params.isFragment ? 0.25 : 0.2)
      .setAngularDamping(params.isFragment ? 0.4 : 0.35);

    if (params.vx !== undefined && params.vy !== undefined) {
      bodyDesc.setLinvel(params.vx, params.vy);
    }
    if (params.angVel !== undefined) {
      bodyDesc.setAngvel(params.angVel);
    }

    const body = this.world.createRigidBody(bodyDesc);
    const areaWeight = Math.max(0.4, (params.w * params.h) / (48 * 48));
    const maxHp = params.hpOverride ?? spec.maxHp * Math.sqrt(areaWeight);

    let colliderDesc: RAPIER.ColliderDesc | null = null;
    if (params.polygonVertices && params.polygonVertices.length >= 3) {
      const flat = new Float32Array(params.polygonVertices.length * 2);
      for (let i = 0; i < params.polygonVertices.length; i++) {
        flat[i * 2] = params.polygonVertices[i]!.x;
        flat[i * 2 + 1] = params.polygonVertices[i]!.y;
      }
      colliderDesc = RAPIER.ColliderDesc.convexHull(flat);
    }
    if (!colliderDesc) {
      colliderDesc = RAPIER.ColliderDesc.cuboid(
        Math.max(4, params.w * 0.5),
        Math.max(4, params.h * 0.5),
      );
    }

    colliderDesc
      .setDensity(spec.density)
      .setFriction(spec.friction)
      .setRestitution(spec.restitution)
      .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
      .setContactForceEventThreshold(spec.contactForceThreshold * 400)
      .setCollisionGroups(
        params.isFragment ? (0x0004 << 16) | 0x0003 : (0x0002 << 16) | 0xffff,
      );

    const collider = this.world.createCollider(colliderDesc, body);

    let container: Container;
    let tileVisual: TilingSprite | null = null;
    let scorchOverlay: Graphics;
    let crackOverlay: Graphics;

    if (params.polygonVertices && params.polygonVertices.length >= 3) {
      const shardVis = this.createVoronoiShardVisual(
        params.material,
        spec,
        params.polygonVertices,
        params.shardOffsetX ?? 0,
        params.shardOffsetY ?? 0,
        params.parentDamageStage ?? 1,
        params.parentScorchLevel ?? 0,
      );
      container = shardVis.container;
      scorchOverlay = shardVis.scorchOverlay;
      crackOverlay = shardVis.crackOverlay;
    } else {
      const boxVis = this.createBlockVisual(params.material, spec, params.w, params.h);
      container = boxVis.container;
      tileVisual = boxVis.tileVisual;
      scorchOverlay = boxVis.scorchOverlay;
      crackOverlay = boxVis.crackOverlay;
    }

    container.x = params.x;
    container.y = params.y;
    container.rotation = params.angleRad;
    this.layer.addChild(container);

    const massScore = params.isFragment ? 0 : params.w * params.h * spec.density;
    const block: BlockInstance = {
      id: this.nextBlockId++,
      material: params.material,
      spec,
      body,
      collider,
      sprite: container,
      tileVisual,
      scorchOverlay,
      crackOverlay,
      w: params.w,
      h: params.h,
      hp: maxHp,
      maxHp,
      damageStage: 0,
      scorchLevel: params.parentScorchLevel ?? 0,
      massScore,
      destroyed: false,
      isFragment: params.isFragment,
      shardAgeSec: 0,
      shardMaxLifeSec: params.isFragment ? 4.4 + Math.random() * 1.8 : 0,
      onFireSec: 0,
      prevX: params.x,
      prevY: params.y,
      prevAngle: params.angleRad,
      currX: params.x,
      currY: params.y,
      currAngle: params.angleRad,
    };

    if (params.isFragment) {
      this.activeFragmentCount++;
      this.drawCracks(block, 1);
    }

    this.blocks.push(block);
    this.colliderToBlock.set(collider.handle, block);
    return block;
  }

  public buildFromLevel(level: LevelDefinition): void {
    this.dispose();
    this.settleGraceSec = 0.45;
    this.fragmentClient.prewarmLevel(level.blocks);

    for (const def of level.blocks) {
      const angleRad = ((def.angleDeg ?? 0) * Math.PI) / 180;
      const block = this.spawnBlockInternal({
        material: def.material,
        x: def.x,
        y: def.y,
        w: def.w,
        h: def.h,
        angleRad,
        anchored: Boolean(def.anchored),
        isFragment: false,
      });

      if (def.material === 'core') {
        this.coresTotal++;
      } else if (def.material !== 'barrel') {
        this.initialMass += block.massScore;
      }
    }

    // Create ImpulseJoints between adjacent/overlapping blocks for realistic structural cohesion
    for (let i = 0; i < this.blocks.length; i++) {
      const a = this.blocks[i]!;
      for (let j = i + 1; j < this.blocks.length; j++) {
        const b = this.blocks[j]!;
        if (a.body.isFixed() && b.body.isFixed()) continue;
        if (a.material === 'barrel' || b.material === 'barrel') continue;

        const dx = b.currX - a.currX;
        const dy = b.currY - a.currY;
        const maxGapX = (a.w + b.w) * 0.5 + 4;
        const maxGapY = (a.h + b.h) * 0.5 + 4;
        if (Math.abs(dx) <= maxGapX && Math.abs(dy) <= maxGapY) {
          const midX = (a.currX + b.currX) * 0.5;
          const midY = (a.currY + b.currY) * 0.5;
          const localA = this.worldToLocal(a, midX, midY);
          const localB = this.worldToLocal(b, midX, midY);
          const jointData = RAPIER.JointData.fixed(localA, 0, localB, b.currAngle - a.currAngle);
          const joint = this.world.createImpulseJoint(jointData, a.body, b.body, true);

          this.joints.push({
            joint,
            blockA: a,
            blockB: b,
            maxStrainPx: Math.min(a.spec.maxJointStrainPx, b.spec.maxJointStrainPx),
            maxAngleRad: Math.min(a.spec.maxJointAngleRad, b.spec.maxJointAngleRad),
            initialAngleDiff: b.currAngle - a.currAngle,
          });
        }
      }
    }
  }

  private worldToLocal(block: BlockInstance, wx: number, wy: number): { x: number; y: number } {
    const dx = wx - block.currX;
    const dy = wy - block.currY;
    const c = Math.cos(-block.currAngle);
    const s = Math.sin(-block.currAngle);
    return { x: dx * c - dy * s, y: dx * s + dy * c };
  }

  private localToWorld(body: RAPIER.RigidBody, local: { x: number; y: number }): { x: number; y: number } {
    const pos = body.translation();
    const ang = body.rotation();
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    return {
      x: pos.x + local.x * c - local.y * s,
      y: pos.y + local.x * s + local.y * c,
    };
  }

  /**
   * WakeCascadeManager (adapted from feliperyba/angry-aliens-phaser):
   * Whenever a support block shatters or a joint snaps, wake sleeping rigid bodies in the
   * vertical collapse column above it and nearby radial zone so towers topple cleanly.
   */
  public wakeCascade(cx: number, cy: number, halfWidth: number, radius = 150): void {
    const colHalfW = Math.max(48, halfWidth + 28);
    const rSq = radius * radius;
    for (const b of this.blocks) {
      if (b.destroyed || b.body.isFixed()) continue;
      const dx = Math.abs(b.currX - cx);
      const inUpperColumn = dx <= colHalfW && b.currY <= cy + 48 && b.currY >= cy - 420;
      const dSq = (b.currX - cx) ** 2 + (b.currY - cy) ** 2;
      if (inUpperColumn || dSq <= rSq) {
        if (b.body.isSleeping()) {
          b.body.wakeUp();
        }
      }
    }
  }

  public preStep(): void {
    for (const b of this.blocks) {
      if (b.destroyed) continue;
      b.prevX = b.currX;
      b.prevY = b.currY;
      b.prevAngle = b.currAngle;
    }
  }

  public postStep(dt: number, eventQueue: RAPIER.EventQueue, worldHeight: number): void {
    if (this.settleGraceSec > 0) {
      this.settleGraceSec = Math.max(0, this.settleGraceSec - dt);
    }

    if (this.comboTimerSec > 0) {
      this.comboTimerSec -= dt;
      if (this.comboTimerSec <= 0) {
        if (this.comboCount >= 3) {
          const comboBonus = this.comboCount * 45;
          this.chainBonusScore += comboBonus;
          this.popups.spawnCombo(this.lastComboX, this.lastComboY, this.comboCount, comboBonus);
          this.sound.playCombo(this.comboCount);
        }
        this.comboCount = 0;
      }
    }

    this.fireSpreadAccum += dt;
    const spreadThisTick = this.fireSpreadAccum >= 0.28;
    if (spreadThisTick) {
      this.fireSpreadAccum = 0;
    }

    const retiredShards: BlockInstance[] = [];

    // 1. Update positions, burn timers, shard lifetimes, and fire propagation
    for (const b of this.blocks) {
      if (b.destroyed) continue;
      const pos = b.body.translation();
      b.currX = pos.x;
      b.currY = pos.y;
      b.currAngle = b.body.rotation();

      if (b.isFragment) {
        b.shardAgeSec += dt;
        const remain = b.shardMaxLifeSec - b.shardAgeSec;
        if (remain <= 0) {
          retiredShards.push(b);
          continue;
        }
        if (remain < 0.85) {
          b.sprite.alpha = Math.max(0, remain / 0.85);
        }
      }

      if (b.onFireSec > 0) {
        b.onFireSec -= dt;
        this.damageBlock(b, 44 * dt, true, 0, -25);
        if (!b.destroyed && Math.random() < 0.52) {
          this.particles.emitTrail(
            b.currX + (Math.random() - 0.5) * b.w * 0.5,
            b.currY - b.h * 0.25,
            0xf97316,
            'spark',
          );
          if (Math.random() < 0.45) {
            this.particles.emitTrail(b.currX, b.currY - b.h * 0.3, 0x64748b, 'smoke');
          }
          if (Math.random() < 0.16) {
            this.applyBlockScorch(b, 0.08, b.currX, b.currY);
          }
        }
        if (spreadThisTick) {
          for (const other of this.blocks) {
            if (other.destroyed || other === b || other.onFireSec > 0) continue;
            if (other.material !== 'wood' && other.material !== 'barrel') continue;
            const d = Math.hypot(other.currX - b.currX, other.currY - b.currY);
            if (d <= 76) {
              other.onFireSec = 2.4;
            }
          }
        }
      }

      if (pos.y > worldHeight + 180 && !b.destroyed) {
        this.destroyBlock(b, true, 0, 1);
      }
    }

    for (const shard of retiredShards) {
      this.retireFragment(shard);
    }

    // 2. Drain Rapier contact force events into a JS array FIRST so world mutations never alias WASM borrows
    const contactEvents: Array<{ h1: number; h2: number; forceMag: number }> = [];
    eventQueue.drainContactForceEvents((event) => {
      contactEvents.push({
        h1: event.collider1(),
        h2: event.collider2(),
        forceMag: event.totalForceMagnitude(),
      });
    });

    if (this.settleGraceSec <= 0) {
      for (const ev of contactEvents) {
        const b1 = this.colliderToBlock.get(ev.h1);
        const b2 = this.colliderToBlock.get(ev.h2);

        const speed1 = b1 && !b1.destroyed && !b1.body.isFixed()
          ? Math.hypot(b1.body.linvel().x, b1.body.linvel().y)
          : 0;
        const speed2 = b2 && !b2.destroyed && !b2.body.isFixed()
          ? Math.hypot(b2.body.linvel().x, b2.body.linvel().y)
          : 0;
        const hasMotion = speed1 > 28 || speed2 > 28 || this.activeDirectWeaponFrame;
        if (!hasMotion) continue;

        const applyCf = (block: BlockInstance | undefined): void => {
          if (!block || block.destroyed) return;
          const weight = Math.max(400, block.body.mass()) * 627.84;
          const threshold = weight * StructureBuilder.IMPACT_WEIGHT_MULT[block.material];
          if (ev.forceMag > threshold) {
            const dmg = ((ev.forceMag - threshold) / weight) * 14;
            const isChain = !this.activeDirectWeaponFrame;
            this.damageBlock(block, dmg, isChain, 0, 0);
            if (block.material === 'metal') {
              this.particles.emitTrail(block.currX, block.currY, 0xfef08a, 'spark');
            }
            this.sound.playImpact(block.material, block.currX, Math.min(1, dmg / 45));
          }
        };

        applyCf(b1);
        applyCf(b2);
      }
    }

    // 3. Structural Joint Strain Check (anchor distance + angular twist)
    for (let i = this.joints.length - 1; i >= 0; i--) {
      const link = this.joints[i]!;
      if (link.blockA.destroyed || link.blockB.destroyed) {
        // Rapier automatically removes attached joints when a RigidBody is removed; just drop the JS ref.
        this.joints.splice(i, 1);
        continue;
      }

      const wA = this.localToWorld(link.blockA.body, link.joint.anchor1());
      const wB = this.localToWorld(link.blockB.body, link.joint.anchor2());
      const strain = Math.hypot(wB.x - wA.x, wB.y - wA.y);
      const angleDiff = Math.abs(
        (link.blockB.currAngle - link.blockA.currAngle) - link.initialAngleDiff,
      );

      if (strain > link.maxStrainPx || angleDiff > link.maxAngleRad) {
        this.world.removeImpulseJoint(link.joint, true);
        link.blockA.body.wakeUp();
        link.blockB.body.wakeUp();
        this.sound.playStressCreak(link.blockA.currX, Math.min(1, strain / 10));
        this.wakeCascade(link.blockA.currX, link.blockA.currY, link.blockA.w * 0.5, 110);
        this.joints.splice(i, 1);
      }
    }

    // 4. Process any queued fuel barrel secondary detonations
    while (this.pendingBarrelBlasts.length > 0) {
      const blast = this.pendingBarrelBlasts.shift()!;
      this.applyExplosion(blast.x, blast.y, 138, 260, 290, 66, true, false);
    }

    this.activeDirectWeaponFrame = false;
  }

  public applyExplosion(
    cx: number,
    cy: number,
    blastRadius: number,
    damage: number,
    impulseStrength: number,
    craterRadius: number,
    isChainReaction = false,
    canBreakBedrock = false,
    polygonCarvePts?: Array<{ x: number; y: number }>,
    subterranean = false,
  ): void {
    this.activeDirectWeaponFrame = !isChainReaction;

    if (polygonCarvePts && polygonCarvePts.length >= 3) {
      const carved = this.terrain.carvePolygon(polygonCarvePts, 14, canBreakBedrock);
      if (carved > 0) {
        this.debrisPool.spawnBurst(
          cx,
          cy - 6,
          craterRadius * 0.85,
          craterRadius * 0.45,
          Math.min(16, 5 + Math.floor(carved / 18)),
          'debris_dirt',
          0x6b4c35,
          0,
          -250,
          260,
        );
      }
    } else if (craterRadius > 0) {
      const carved = this.terrain.carveCrater(cx, cy, craterRadius, canBreakBedrock, false);
      if (carved > 0) {
        this.debrisPool.spawnBurst(
          cx,
          cy - 6,
          craterRadius * 0.85,
          craterRadius * 0.45,
          Math.min(14, 4 + Math.floor(carved / 18)),
          'debris_dirt',
          0x6b4c35,
          0,
          -240,
          260,
        );
      }
    }
    this.debrisPool.applyRadialImpulse(cx, cy, blastRadius, impulseStrength);
    this.wakeCascade(cx, cy, blastRadius * 0.8, blastRadius * 1.35);

    const rSq = blastRadius * blastRadius;
    for (const b of this.blocks) {
      if (b.destroyed) continue;
      const dx = b.currX - cx;
      const dy = b.currY - cy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq) continue;

      const dist = Math.max(8, Math.sqrt(dSq));
      const falloff = 1 - dist / blastRadius;
      const nx = dx / dist;
      const ny = dy / dist;

      if (!b.body.isFixed() && impulseStrength > 0) {
        const mag = impulseStrength * falloff * 0.65 * PIXELS_PER_METER;
        b.body.applyImpulse({ x: nx * mag, y: (ny - 0.25) * mag }, true);
        b.body.wakeUp();
      }

      if ((b.material === 'wood' || b.material === 'barrel') && falloff > 0.45) {
        b.onFireSec = Math.max(b.onFireSec, 2.0);
      }

      if (falloff > 0.2 && !b.isFragment) {
        this.applyBlockScorch(b, falloff * 0.48, cx, cy);
      }

      if (damage > 0) {
        const matMultiplier = b.material === 'metal' && !canBreakBedrock ? 0.55 : 1.0;
        this.damageBlock(b, damage * falloff * matMultiplier, isChainReaction, nx * 240, ny * 240);
      }
    }

    const intensity = Math.min(1.2, blastRadius / 130);
    this.particles.emitExplosion(cx, cy, Math.max(45, blastRadius * 0.78));
    this.particles.emitDustCloud(cx, cy, blastRadius * 0.9, blastRadius * 0.5, 0x94a3b8);
    this.cameraEffects.triggerShockwave(cx, cy, {
      radius: Math.max(220, blastRadius * 2.2),
      amplitude: Math.min(34, 14 + blastRadius * 0.14),
    });
    if (blastRadius >= 95) {
      this.cameraEffects.triggerBlastFlash(Math.min(0.32, 0.12 + intensity * 0.15), subterranean ? 0xfdba74 : 0xfff7ed);
      this.cameraEffects.triggerImpactPulse(cx, cy, Math.min(10, 4 + intensity * 5), intensity > 0.85 ? 0.08 : 0);
    }
    this.cameraEffects.addTrauma(Math.min(0.85, 0.25 + blastRadius / 220));
    this.sound.playExplosion(cx, intensity, { subterranean });
  }

  public applyDirectHit(
    colliderHandle: number,
    damage: number,
    dirX: number,
    dirY: number,
    impulse: number,
  ): BlockInstance | null {
    const block = this.colliderToBlock.get(colliderHandle);
    if (!block || block.destroyed) return null;

    this.activeDirectWeaponFrame = true;
    if (!block.body.isFixed()) {
      block.body.applyImpulse({ x: dirX * impulse * PIXELS_PER_METER, y: dirY * impulse * PIXELS_PER_METER }, true);
      block.body.wakeUp();
    }
    if (block.material === 'metal') {
      for (let i = 0; i < 4; i++) {
        this.particles.emitTrail(block.currX, block.currY, 0xfef08a, 'spark');
      }
    }
    this.damageBlock(block, damage, false, dirX * 260, dirY * 260);
    this.sound.playImpact(block.material, block.currX, Math.min(1, damage / 100));
    return block;
  }

  public applyThermalTick(colliderHandle: number, damage: number, hitX: number, hitY: number): void {
    const block = this.colliderToBlock.get(colliderHandle);
    if (!block || block.destroyed) return;
    this.activeDirectWeaponFrame = true;
    if (block.material === 'wood' || block.material === 'barrel') {
      block.onFireSec = Math.max(block.onFireSec, 2.5);
    }
    // Plasma beam melts metal & concrete super-effectively
    const thermalMult = block.material === 'metal' || block.material === 'concrete' ? 1.45 : 1.0;
    this.damageBlock(block, damage * thermalMult, false, 0, -40);
    this.particles.emitTrail(hitX, hitY, 0xfbbf24, 'spark');
  }

  public getBlockByCollider(handle: number): BlockInstance | undefined {
    return this.colliderToBlock.get(handle);
  }

  public damageBlock(
    block: BlockInstance,
    amount: number,
    isChainReaction: boolean,
    blastDirX: number,
    blastDirY: number,
  ): void {
    if (block.destroyed || amount <= 0) return;
    block.hp -= amount;

    if (block.hp <= 0) {
      this.destroyBlock(block, isChainReaction, blastDirX, blastDirY);
      return;
    }

    const ratio = block.hp / block.maxHp;
    let stage = 0;
    for (const threshold of block.spec.damageThresholds) {
      if (ratio <= threshold) stage++;
    }
    stage = Math.min(stage, block.spec.maxSpriteStage);
    if (stage !== block.damageStage) {
      block.damageStage = stage;
      if (block.tileVisual) {
        const texKey = `${block.spec.spritePrefix}_${stage}`;
        const tex = this.textures[texKey];
        if (tex && block.tileVisual.texture !== tex) {
          block.tileVisual.texture = tex;
        }
      }
      this.drawCracks(block, stage);
    }
  }

  /**
   * True Voronoi polygon fragmentation + FragmentVelocity blending
   * (adapted from feliperyba/angry-aliens-phaser).
   */
  private spawnVoronoiShards(
    block: BlockInstance,
    parentVel: { x: number; y: number },
    parentAngVel: number,
    blastDirX: number,
    blastDirY: number,
  ): void {
    const tpl = this.fragmentClient.getOrGenerateTemplate(block.material, block.w, block.h, block.id);
    const cos = Math.cos(block.currAngle);
    const sin = Math.sin(block.currAngle);

    const budget = MAX_DYNAMIC_FRAGMENTS - this.activeFragmentCount;
    const maxToSpawn = Math.min(budget, tpl.shards.length, block.material === 'glass' ? 5 : 4);

    for (let i = 0; i < maxToSpawn; i++) {
      const shard = tpl.shards[i]!;
      const wx = block.currX + shard.offsetX * cos - shard.offsetY * sin;
      const wy = block.currY + shard.offsetX * sin + shard.offsetY * cos;

      // Radial spread outward from block center + blast impulse blend + slight upward pop
      const outDist = Math.max(4, Math.hypot(shard.offsetX, shard.offsetY));
      const worldOffX = shard.offsetX * cos - shard.offsetY * sin;
      const worldOffY = shard.offsetX * sin + shard.offsetY * cos;
      const spreadSpeed = (block.material === 'glass' ? 140 : 95) * (0.7 + Math.random() * 0.6);

      const vx = parentVel.x * 0.55 + (worldOffX / outDist) * spreadSpeed + blastDirX * 0.35;
      const vy = parentVel.y * 0.55 + (worldOffY / outDist) * spreadSpeed - 35 + blastDirY * 0.35;

      const approxSize = Math.max(12, Math.sqrt(shard.area));
      const angSpin =
        block.material === 'metal'
          ? (Math.random() - 0.5) * 3.5
          : parentAngVel * 0.6 + (Math.random() - 0.5) * 7.5;

      this.spawnBlockInternal({
        material: block.material,
        x: wx,
        y: wy,
        w: approxSize,
        h: approxSize,
        angleRad: block.currAngle,
        anchored: false,
        isFragment: true,
        polygonVertices: shard.localVertices,
        shardOffsetX: shard.offsetX,
        shardOffsetY: shard.offsetY,
        parentDamageStage: block.damageStage,
        parentScorchLevel: block.scorchLevel,
        hpOverride: Math.max(14, block.maxHp * shard.areaRatio * 0.8),
        vx,
        vy,
        angVel: angSpin,
      });
    }
  }

  private retireFragment(block: BlockInstance): void {
    if (block.destroyed) return;
    block.destroyed = true;
    this.activeFragmentCount = Math.max(0, this.activeFragmentCount - 1);
    this.colliderToBlock.delete(block.collider.handle);
    if (block.sprite.parent === this.layer) {
      this.layer.removeChild(block.sprite);
    }
    block.sprite.destroy({ children: true });
    try {
      this.world.removeRigidBody(block.body);
    } catch {
      // ignore if world freed
    }
  }

  private destroyBlock(
    block: BlockInstance,
    isChainReaction: boolean,
    blastDirX: number,
    blastDirY: number,
  ): void {
    if (block.destroyed) return;
    block.destroyed = true;
    if (block.isFragment) {
      this.activeFragmentCount = Math.max(0, this.activeFragmentCount - 1);
    }

    if (block.material === 'core') {
      this.coresDestroyed++;
    } else if (block.material !== 'barrel' && !block.isFragment) {
      this.destroyedMass += block.massScore;
    }

    if (!block.isFragment) {
      const pts = isChainReaction ? Math.round(block.spec.scoreValue * 1.5) : block.spec.scoreValue;
      if (isChainReaction) {
        this.chainBonusScore += pts;
      } else {
        this.directScore += pts;
      }

      const popupColor =
        block.material === 'core'
          ? '#22d3ee'
          : isChainReaction
            ? '#34d399'
            : '#fbbf24';
      const suffix = block.material === 'core' ? ' CORE!' : '';
      this.popups.spawnScore(block.currX, block.currY, pts, popupColor, suffix);

      this.comboCount++;
      this.comboTimerSec = COMBO_WINDOW_SEC;
      this.lastComboX = block.currX;
      this.lastComboY = block.currY;

      this.sound.playShatter(
        block.material,
        block.currX,
        Math.min(1.3, Math.sqrt((block.w * block.h) / 2400)),
      );
    }

    const canVoronoiShatter =
      !block.isFragment &&
      block.material !== 'barrel' &&
      block.w * block.h >= 420 &&
      this.activeFragmentCount + 2 <= MAX_DYNAMIC_FRAGMENTS;

    // Read body velocities BEFORE removing RigidBody from Rapier world (never touch freed WASM handles)
    const rawVel = block.body.linvel();
    const parentVel = { x: rawVel.x, y: rawVel.y };
    const parentAngVel = block.body.angvel();

    // Particle Curtain + material-specific lingering VFX hide body-to-voronoi-shard swap cleanly
    this.particles.emitParticleCurtain(block.currX, block.currY, block.w, block.h, block.spec.color);
    if (block.material === 'glass') {
      this.particles.emitGlassMist(block.currX, block.currY, block.w, block.h);
    } else if (block.material === 'metal') {
      this.particles.emitDirectionalSparks(block.currX, block.currY, blastDirX, blastDirY - 60, 10, 0xfef08a);
    } else if (!block.isFragment) {
      this.particles.emitDustCloud(block.currX, block.currY, block.w, block.h, 0x94a3b8);
    }

    const debrisKey =
      block.material === 'core' || block.material === 'metal'
        ? 'debris_concrete'
        : block.material === 'barrel'
          ? 'debris_brick'
          : `debris_${block.material}`;

    this.debrisPool.spawnBurst(
      block.currX,
      block.currY,
      block.w * 0.7,
      block.h * 0.7,
      block.material === 'glass' ? 8 : canVoronoiShatter ? 3 : 6,
      debrisKey,
      block.spec.color,
      blastDirX,
      blastDirY,
    );

    if (block.material === 'barrel') {
      this.pendingBarrelBlasts.push({ x: block.currX, y: block.currY });
    }

    const bx = block.currX;
    const by = block.currY;
    const bw = block.w;

    this.colliderToBlock.delete(block.collider.handle);
    if (block.sprite.parent === this.layer) {
      this.layer.removeChild(block.sprite);
    }
    block.sprite.destroy({ children: true });
    try {
      this.world.removeRigidBody(block.body);
    } catch {
      // ignore if world freed
    }

    // Wake all sleeping upper-story supports immediately!
    this.wakeCascade(bx, by, bw * 0.65, 130);

    if (canVoronoiShatter) {
      this.spawnVoronoiShards(block, parentVel, parentAngVel, blastDirX, blastDirY);
    }
  }

  public getDestructionPct(): number {
    if (this.initialMass <= 0) {
      return this.coresTotal > 0 ? Math.round((this.coresDestroyed / this.coresTotal) * 100) : 100;
    }
    return Math.min(100, Math.round((this.destroyedMass / this.initialMass) * 100));
  }

  public isAllSettled(): boolean {
    for (const b of this.blocks) {
      if (b.destroyed || b.body.isFixed() || b.body.isSleeping()) continue;
      // Ignore small already-settling Voronoi shards after 2s so round summary isn't delayed
      if (b.isFragment && b.shardAgeSec > 1.8) continue;
      const v = b.body.linvel();
      if (Math.hypot(v.x, v.y) > 18) return false;
    }
    return true;
  }

  public renderInterpolated(alpha: number): void {
    for (const b of this.blocks) {
      if (b.destroyed) continue;
      b.sprite.x = b.prevX + (b.currX - b.prevX) * alpha;
      b.sprite.y = b.prevY + (b.currY - b.prevY) * alpha;
      b.sprite.rotation = b.prevAngle + (b.currAngle - b.prevAngle) * alpha;
    }
  }

  public dispose(): void {
    this.pendingBarrelBlasts.length = 0;
    for (const link of this.joints) {
      try {
        this.world.removeImpulseJoint(link.joint, false);
      } catch {
        // world already freed
      }
    }
    this.joints.length = 0;

    for (const b of this.blocks) {
      if (!b.destroyed) {
        if (b.sprite.parent === this.layer) {
          this.layer.removeChild(b.sprite);
        }
        b.sprite.destroy({ children: true });
        try {
          this.world.removeRigidBody(b.body);
        } catch {
          // world already freed
        }
      }
    }
    this.blocks.length = 0;
    this.colliderToBlock.clear();
    this.initialMass = 0;
    this.destroyedMass = 0;
    this.coresTotal = 0;
    this.coresDestroyed = 0;
    this.directScore = 0;
    this.chainBonusScore = 0;
    this.activeFragmentCount = 0;
    this.fireSpreadAccum = 0;
    this.comboCount = 0;
    this.comboTimerSec = 0;
  }
}
