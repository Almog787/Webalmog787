import RAPIER from '@dimforge/rapier2d-compat';
import { Container, Graphics, Texture, TilingSprite } from 'pixi.js';
import type { SoundEngine } from '../audio/SoundEngine';
import type { DebrisObjectPool } from '../core/ObjectPool';
import type { LevelDefinition, MaterialSpec, MaterialType } from '../types/game';
import type { CameraEffects } from '../vfx/CameraEffects';
import type { ParticleSystem } from '../vfx/ParticleSystem';
import { PIXELS_PER_METER } from './PhysicsWorld';
import type { TerrainGrid } from './TerrainGrid';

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
  tileVisual: TilingSprite;
  crackOverlay: Graphics;
  w: number;
  h: number;
  hp: number;
  maxHp: number;
  damageStage: number;
  massScore: number;
  destroyed: boolean;
  isFragment: boolean;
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

const MAX_DYNAMIC_FRAGMENTS = 24;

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

  private static readonly IMPACT_WEIGHT_MULT: Record<MaterialType, number> = {
    glass: 4.5,
    wood: 8.0,
    brick: 11.0,
    concrete: 16.0,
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
  }

  private createBlockVisual(
    material: MaterialType,
    spec: MaterialSpec,
    w: number,
    h: number,
  ): { container: Container; tileVisual: TilingSprite; crackOverlay: Graphics } {
    const container = new Container();

    const texKey = `${spec.spritePrefix}_0`;
    const tex = this.textures[texKey] ?? this.fallbackTexture;
    const isFallback = tex === this.fallbackTexture;

    // Seamless TilingSprite prevents long beams from stretching textures vertically/horizontally
    const scaleRatio = isFallback ? 1 : Math.max(0.38, Math.min(1.0, Math.min(w, h) / 42));
    const tileVisual = new TilingSprite({
      texture: tex,
      width: w,
      height: h,
      anchor: 0.5,
      tileScale: { x: scaleRatio, y: scaleRatio },
    });
    if (isFallback) {
      tileVisual.tint = spec.color;
    }
    if (material === 'glass') {
      tileVisual.alpha = 0.78;
    }
    container.addChild(tileVisual);

    // Crisp architectural detail overlay (rivets, mullions, mortar, bevels)
    const arch = new Graphics();
    const hw = w * 0.5;
    const hh = h * 0.5;

    // Subtle top-left bevel highlight and bottom-right drop shadow
    arch.moveTo(-hw + 1, hh - 1).lineTo(-hw + 1, -hh + 1).lineTo(hw - 1, -hh + 1)
      .stroke({ width: 1.4, color: 0xffffff, alpha: material === 'glass' ? 0.55 : 0.22 });
    arch.moveTo(hw - 1, -hh + 1).lineTo(hw - 1, hh - 1).lineTo(-hw + 1, hh - 1)
      .stroke({ width: 1.6, color: 0x090d16, alpha: 0.45 });

    if (material === 'glass') {
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.5, color: 0xe0f2fe, alpha: 0.65 });
      const streakW = Math.min(w * 0.4, 24);
      arch.poly([-hw + 4, hh - 2, -hw + 4 + streakW, -hh + 2, -hw + 10 + streakW, -hh + 2, -hw + 10, hh - 2])
        .fill({ color: 0xffffff, alpha: 0.18 });
      if (w >= 72) {
        for (let mx = -hw + 36; mx < hw - 18; mx += 44) {
          arch.moveTo(mx, -hh).lineTo(mx, hh).stroke({ width: 1.5, color: 0x94a3b8, alpha: 0.55 });
        }
      }
    } else if (material === 'wood') {
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.2, color: 0x451a03, alpha: 0.55 });
      if (w >= 64) {
        arch.circle(-hw + 6, 0, 2).fill({ color: 0x1e293b, alpha: 0.75 });
        arch.circle(hw - 6, 0, 2).fill({ color: 0x1e293b, alpha: 0.75 });
      }
    } else if (material === 'concrete') {
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.5, color: 0x334155, alpha: 0.7 });
      if (w >= 60) {
        for (let rx = -hw + 24; rx < hw - 12; rx += 48) {
          arch.circle(rx, 0, 1.8).fill({ color: 0x1e293b, alpha: 0.65 });
        }
      }
    } else if (material === 'barrel') {
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.5, color: 0x7f1d1d, alpha: 0.85 });
      arch.rect(-hw + 1, -4, w - 2, 8).fill({ color: 0xfacc15, alpha: 0.8 });
      arch.moveTo(-hw + 1, -hh * 0.45).lineTo(hw - 1, -hh * 0.45).stroke({ width: 2, color: 0x450a0a, alpha: 0.6 });
      arch.moveTo(-hw + 1, hh * 0.45).lineTo(hw - 1, hh * 0.45).stroke({ width: 2, color: 0x450a0a, alpha: 0.6 });
    } else if (material === 'core') {
      arch.rect(-hw, -hh, w, h).stroke({ width: 2, color: 0x06b6d4, alpha: 0.85 });
      arch.circle(0, 0, Math.min(hw, hh) * 0.45).stroke({ width: 2, color: 0x67e8f9, alpha: 0.9 });
    } else {
      arch.rect(-hw, -hh, w, h).stroke({ width: 1.2, color: 0x451a03, alpha: 0.45 });
    }
    container.addChild(arch);

    const crackOverlay = new Graphics();
    container.addChild(crackOverlay);

    return { container, tileVisual, crackOverlay };
  }

  private drawCracks(block: BlockInstance, stage: number): void {
    const g = block.crackOverlay;
    g.clear();
    if (stage <= 0) return;

    const hw = block.w * 0.5;
    const hh = block.h * 0.5;
    const strokeColor = block.material === 'glass' ? 0xe0f2fe : 0x090d16;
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

  private spawnBlockInternal(params: {
    material: MaterialType;
    x: number;
    y: number;
    w: number;
    h: number;
    angleRad: number;
    anchored: boolean;
    isFragment: boolean;
    hpOverride?: number;
    vx?: number;
    vy?: number;
    angVel?: number;
  }): BlockInstance {
    const spec = MATERIAL_SPECS[params.material];
    const bodyDesc = (params.anchored ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic())
      .setTranslation(params.x, params.y)
      .setRotation(params.angleRad)
      .setLinearDamping(0.2)
      .setAngularDamping(0.35);

    if (params.vx !== undefined && params.vy !== undefined) {
      bodyDesc.setLinvel(params.vx, params.vy);
    }
    if (params.angVel !== undefined) {
      bodyDesc.setAngvel(params.angVel);
    }

    const body = this.world.createRigidBody(bodyDesc);
    const areaWeight = Math.max(0.4, (params.w * params.h) / (48 * 48));
    const maxHp = params.hpOverride ?? spec.maxHp * Math.sqrt(areaWeight);

    const colliderDesc = RAPIER.ColliderDesc.cuboid(params.w * 0.5, params.h * 0.5)
      .setDensity(spec.density)
      .setFriction(spec.friction)
      .setRestitution(spec.restitution)
      .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
      .setContactForceEventThreshold(spec.contactForceThreshold * 400)
      .setCollisionGroups((0x0002 << 16) | 0xffff);

    const collider = this.world.createCollider(colliderDesc, body);
    const visual = this.createBlockVisual(params.material, spec, params.w, params.h);
    visual.container.x = params.x;
    visual.container.y = params.y;
    visual.container.rotation = params.angleRad;
    this.layer.addChild(visual.container);

    const massScore = params.isFragment ? 0 : params.w * params.h * spec.density;
    const block: BlockInstance = {
      id: this.nextBlockId++,
      material: params.material,
      spec,
      body,
      collider,
      sprite: visual.container,
      tileVisual: visual.tileVisual,
      crackOverlay: visual.crackOverlay,
      w: params.w,
      h: params.h,
      hp: maxHp,
      maxHp,
      damageStage: 0,
      massScore,
      destroyed: false,
      isFragment: params.isFragment,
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

    this.fireSpreadAccum += dt;
    const spreadThisTick = this.fireSpreadAccum >= 0.28;
    if (spreadThisTick) {
      this.fireSpreadAccum = 0;
    }

    // 1. Update positions, burn timers, and fire propagation
    for (const b of this.blocks) {
      if (b.destroyed) continue;
      const pos = b.body.translation();
      b.currX = pos.x;
      b.currY = pos.y;
      b.currAngle = b.body.rotation();

      if (b.onFireSec > 0) {
        b.onFireSec -= dt;
        this.damageBlock(b, 44 * dt, true, 0, -25);
        if (Math.random() < 0.45) {
          this.particles.emitTrail(
            b.currX + (Math.random() - 0.5) * b.w * 0.5,
            b.currY - b.h * 0.25,
            0xf97316,
            'spark',
          );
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

      if (pos.y > worldHeight + 180) {
        this.destroyBlock(b, true, 0, 1);
      }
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
        try {
          this.world.removeImpulseJoint(link.joint, true);
        } catch {
          // already removed
        }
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
        this.joints.splice(i, 1);
      }
    }

    // 4. Process any queued fuel barrel secondary detonations
    while (this.pendingBarrelBlasts.length > 0) {
      const blast = this.pendingBarrelBlasts.shift()!;
      this.applyExplosion(blast.x, blast.y, 130, 250, 275, 64, true, false);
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
  ): void {
    this.activeDirectWeaponFrame = !isChainReaction;

    if (craterRadius > 0) {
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

      if (damage > 0) {
        this.damageBlock(b, damage * falloff, isChainReaction, nx * 240, ny * 240);
      }
    }

    this.particles.emitExplosion(cx, cy, Math.max(45, blastRadius * 0.78));
    this.cameraEffects.triggerShockwave(cx, cy, {
      radius: Math.max(220, blastRadius * 2.2),
      amplitude: Math.min(34, 14 + blastRadius * 0.14),
    });
    this.cameraEffects.addTrauma(Math.min(0.85, 0.25 + blastRadius / 220));
    this.sound.playExplosion(cx, Math.min(1, blastRadius / 130));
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
    this.damageBlock(block, damage, false, 0, -40);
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
      const texKey = `${block.spec.spritePrefix}_${stage}`;
      const tex = this.textures[texKey];
      if (tex && block.tileVisual.texture !== tex) {
        block.tileVisual.texture = tex;
      }
      this.drawCracks(block, stage);
    }
  }

  private spawnBeamFractureHalves(
    block: BlockInstance,
    blastDirX: number,
    blastDirY: number,
  ): void {
    const splitHorizontal = block.w >= block.h;
    const halfW = splitHorizontal ? Math.max(24, block.w * 0.5 - 3) : block.w;
    const halfH = splitHorizontal ? block.h : Math.max(24, block.h * 0.5 - 3);
    const offset = (splitHorizontal ? block.w : block.h) * 0.25;

    const c = Math.cos(block.currAngle);
    const s = Math.sin(block.currAngle);
    const axisX = splitHorizontal ? c : -s;
    const axisY = splitHorizontal ? s : c;

    const parentVel = block.body.linvel();
    const parentAngVel = block.body.angvel();

    for (const sign of [-1, 1] as const) {
      const fx = block.currX + axisX * offset * sign;
      const fy = block.currY + axisY * offset * sign;
      const vx = parentVel.x + axisX * sign * 45 + blastDirX * 0.25;
      const vy = parentVel.y + axisY * sign * 45 - 35 + blastDirY * 0.25;
      this.spawnBlockInternal({
        material: block.material,
        x: fx,
        y: fy,
        w: halfW,
        h: halfH,
        angleRad: block.currAngle + sign * 0.04,
        anchored: false,
        isFragment: true,
        hpOverride: block.maxHp * 0.34,
        vx,
        vy,
        angVel: parentAngVel + sign * (1.8 + Math.random() * 1.4),
      });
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
      if (isChainReaction) {
        this.chainBonusScore += Math.round(block.spec.scoreValue * 1.5);
      } else {
        this.directScore += block.spec.scoreValue;
      }
    }

    // Dynamic structural fracturing: large beams snap into physical tumbling half-sections!
    const canFracture =
      !block.isFragment &&
      (block.material === 'wood' || block.material === 'brick' || block.material === 'concrete') &&
      (block.w >= 96 || block.h >= 72) &&
      this.activeFragmentCount + 2 <= MAX_DYNAMIC_FRAGMENTS;

    // Particle Curtain hides body-to-debris/fracture swap
    this.particles.emitParticleCurtain(block.currX, block.currY, block.w, block.h, block.spec.color);

    const debrisKey =
      block.material === 'core'
        ? 'debris_concrete'
        : block.material === 'barrel'
          ? 'debris_brick'
          : `debris_${block.material}`;

    this.debrisPool.spawnBurst(
      block.currX,
      block.currY,
      block.w * 0.7,
      block.h * 0.7,
      block.material === 'glass' ? 9 : canFracture ? 4 : 6,
      debrisKey,
      block.spec.color,
      blastDirX,
      blastDirY,
    );

    if (block.material === 'barrel') {
      this.pendingBarrelBlasts.push({ x: block.currX, y: block.currY });
    }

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

    if (canFracture) {
      this.spawnBeamFractureHalves(block, blastDirX, blastDirY);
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
  }
}
