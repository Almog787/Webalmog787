import RAPIER from '@dimforge/rapier2d-compat';
import { MotionBlurFilter } from 'pixi-filters';
import { Container, Graphics } from 'pixi.js';
import type { SoundEngine } from '../audio/SoundEngine';
import type { DebrisObjectPool } from '../core/ObjectPool';
import type { WeaponSpec, WeaponType } from '../types/game';
import type { CameraEffects } from '../vfx/CameraEffects';
import type { ParticleSystem } from '../vfx/ParticleSystem';
import { GRAVITY_PX_S2, type PhysicsWorld } from '../physics/PhysicsWorld';
import type { StructureBuilder } from '../physics/StructureBuilder';
import type { TerrainGrid } from '../physics/TerrainGrid';
import { type AircraftState, computeOrdnanceVelocity } from '../plane/flightPhysics';

export const WEAPON_SPECS: Record<WeaponType, WeaponSpec> = {
  ap_shell: {
    id: 'ap_shell',
    name: 'AP Piercer',
    shortName: 'AP Shell',
    hotkey: '1',
    description: 'High-velocity CCD kinetic round. Pierces thin walls and ricochets off bedrock.',
    speed: 1180,
    radius: 7,
    damage: 210,
    craterRadius: 22,
    blastRadius: 34,
    blastImpulse: 180,
    gravityScale: 0.35,
    pierceCount: 2,
    canBreakBedrock: false,
    accentHex: '#38bdf8',
    accentColor: 0x38bdf8,
  },
  he_mortar: {
    id: 'he_mortar',
    name: 'HE Mortar',
    shortName: 'HE Mortar',
    hotkey: '2',
    description: 'High-arc explosive shell carving R=75px craters with radial shockwave.',
    speed: 780,
    radius: 10,
    damage: 260,
    craterRadius: 75,
    blastRadius: 125,
    blastImpulse: 250,
    gravityScale: 1.0,
    pierceCount: 0,
    canBreakBedrock: false,
    accentHex: '#f59e0b',
    accentColor: 0xf59e0b,
  },
  cluster_bomb: {
    id: 'cluster_bomb',
    name: 'Cluster Bomb',
    shortName: 'Cluster',
    hotkey: '3',
    description: 'Splits mid-air on Space/Tap into 7 accelerated sub-munitions.',
    speed: 760,
    radius: 11,
    damage: 115,
    craterRadius: 42,
    blastRadius: 72,
    blastImpulse: 130,
    gravityScale: 0.95,
    pierceCount: 0,
    canBreakBedrock: false,
    accentHex: '#fb7185',
    accentColor: 0xfb7185,
  },
  bunker_buster: {
    id: 'bunker_buster',
    name: 'Subterranean Drill',
    shortName: 'Drill',
    hotkey: '4',
    description: 'Burrows into soil or concrete for 0.6s, then detonates from inside foundations.',
    speed: 860,
    radius: 10,
    damage: 360,
    craterRadius: 88,
    blastRadius: 145,
    blastImpulse: 310,
    gravityScale: 0.85,
    pierceCount: 0,
    canBreakBedrock: true,
    accentHex: '#a78bfa',
    accentColor: 0xa78bfa,
  },
  shockwave_pulse: {
    id: 'shockwave_pulse',
    name: 'Shockwave Pulse',
    shortName: 'Impulse',
    hotkey: '5',
    description: 'Massive 1.8x knockback wave that topples towers in domino cascades + 40ms Hitstop.',
    speed: 820,
    radius: 11,
    damage: 38,
    craterRadius: 34,
    blastRadius: 230,
    blastImpulse: 560,
    gravityScale: 0.85,
    pierceCount: 0,
    canBreakBedrock: false,
    accentHex: '#2dd4bf',
    accentColor: 0x2dd4bf,
  },
  thermal_laser: {
    id: 'thermal_laser',
    name: 'Thermal Plasma Beam',
    shortName: 'Plasma',
    hotkey: '6',
    description: 'Instant 0.5s raycast beam melting reinforced concrete and cutting bedrock.',
    speed: 0,
    radius: 6,
    damage: 340,
    craterRadius: 26,
    blastRadius: 30,
    blastImpulse: 40,
    gravityScale: 0,
    pierceCount: 0,
    canBreakBedrock: true,
    accentHex: '#ef4444',
    accentColor: 0xef4444,
  },
};

export const WEAPON_ORDER: WeaponType[] = [
  'ap_shell',
  'he_mortar',
  'cluster_bomb',
  'bunker_buster',
  'shockwave_pulse',
  'thermal_laser',
];

interface ActiveProjectile {
  type: WeaponType;
  spec: WeaponSpec;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  graphic: Graphics;
  motionBlur?: MotionBlurFilter;
  piercesLeft: number;
  hasSplit: boolean;
  isSubmunition: boolean;
  drillingTimer: number; // > 0 while bunker_buster is burrowing
  ageSec: number;
  prevX: number;
  prevY: number;
  prevAngle: number;
  currX: number;
  currY: number;
  currAngle: number;
  lastHitCollider: number;
}

interface ActiveBeam {
  originX: number;
  originY: number;
  dirX: number;
  dirY: number;
  remainingSec: number;
  tickAccum: number;
  graphic: Graphics;
}

export class Arsenal {
  private readonly physics: PhysicsWorld;
  private readonly worldLayer: Container;
  private readonly vfxLayer: Container;
  private readonly terrain: TerrainGrid;
  private readonly structures: StructureBuilder;
  private readonly debrisPool: DebrisObjectPool;
  private readonly particles: ParticleSystem;
  private readonly cameraEffects: CameraEffects;
  private readonly sound: SoundEngine;
  private readonly onLaunch?: () => void;
  private readonly onProjectilePass?: (worldX: number, worldY: number) => void;

  private readonly projectiles: ActiveProjectile[] = [];
  private readonly beams: ActiveBeam[] = [];
  private readonly colliderToProj = new Map<number, ActiveProjectile>();
  private readonly aimGraphic: Graphics;

  public ammo: Record<WeaponType, number> = {
    ap_shell: 0,
    he_mortar: 0,
    cluster_bomb: 0,
    bunker_buster: 0,
    shockwave_pulse: 0,
    thermal_laser: 0,
  };
  public selectedWeapon: WeaponType = 'he_mortar';
  public shotsFired = 0;

  constructor(deps: {
    physics: PhysicsWorld;
    worldLayer: Container;
    vfxLayer: Container;
    terrain: TerrainGrid;
    structures: StructureBuilder;
    debrisPool: DebrisObjectPool;
    particles: ParticleSystem;
    cameraEffects: CameraEffects;
    sound: SoundEngine;
    onLaunch?: () => void;
    onProjectilePass?: (worldX: number, worldY: number) => void;
  }) {
    this.physics = deps.physics;
    this.worldLayer = deps.worldLayer;
    this.vfxLayer = deps.vfxLayer;
    this.terrain = deps.terrain;
    this.structures = deps.structures;
    this.debrisPool = deps.debrisPool;
    this.particles = deps.particles;
    this.cameraEffects = deps.cameraEffects;
    this.sound = deps.sound;
    this.onLaunch = deps.onLaunch;
    this.onProjectilePass = deps.onProjectilePass;

    this.aimGraphic = new Graphics();
    this.vfxLayer.addChild(this.aimGraphic);
  }

  public loadAmmo(ammoMap: Record<WeaponType, number>): void {
    this.ammo = { ...ammoMap };
    this.shotsFired = 0;
    const firstAvailable = WEAPON_ORDER.find((w) => this.ammo[w] > 0);
    if (firstAvailable) {
      this.selectedWeapon = firstAvailable;
    }
  }

  public getTotalRemainingAmmo(): number {
    return WEAPON_ORDER.reduce((sum, w) => sum + Math.max(0, this.ammo[w] ?? 0), 0);
  }

  public hasActiveProjectiles(): boolean {
    return this.projectiles.length > 0 || this.beams.length > 0;
  }

  public hasSplittableCluster(): boolean {
    return this.projectiles.some((p) => p.type === 'cluster_bomb' && !p.hasSplit && !p.isSubmunition);
  }

  public triggerClusterSplit(): boolean {
    let didSplit = false;
    for (const p of this.projectiles) {
      if (p.type === 'cluster_bomb' && !p.hasSplit && !p.isSubmunition) {
        p.hasSplit = true;
        didSplit = true;
        const vel = p.body.linvel();
        const baseX = p.currX;
        const baseY = p.currY;

        this.particles.emitExplosion(baseX, baseY, 34, 0xfb7185);
        this.sound.playLaunch(baseX);

        for (let i = -3; i <= 3; i++) {
          const spreadAngle = i * 0.14;
          const cos = Math.cos(spreadAngle);
          const sin = Math.sin(spreadAngle);
          const vx = vel.x * cos - vel.y * sin + i * 28;
          const vy = vel.x * sin + vel.y * cos + 45;
          this.spawnProjectile('cluster_bomb', baseX + i * 4, baseY + 4, vx, vy, true);
        }
        p.ageSec = 999; // retire parent carrier
      }
    }
    return didSplit;
  }

  public drawAimPreview(
    launcherX: number,
    launcherY: number,
    angleRad: number,
    powerRatio: number,
    isCanceling = false,
  ): void {
    this.aimGraphic.clear();
    const spec = WEAPON_SPECS[this.selectedWeapon];
    if ((this.ammo[this.selectedWeapon] ?? 0) <= 0) return;

    if (isCanceling) {
      this.aimGraphic
        .circle(launcherX, launcherY, 44)
        .fill({ color: 0xf43f5e, alpha: 0.14 })
        .stroke({ width: 2.2, color: 0xf43f5e, alpha: 0.85 });
      return;
    }

    const dirX = Math.cos(angleRad);
    const dirY = Math.sin(angleRad);
    const muzzleX = launcherX + dirX * 38;
    const muzzleY = launcherY + dirY * 38;

    if (this.selectedWeapon === 'thermal_laser') {
      const hit = this.physics.castRay(muzzleX, muzzleY, dirX, dirY, 1600);
      const dist = hit ? hit.timeOfImpact : 1400;
      const endX = muzzleX + dirX * dist;
      const endY = muzzleY + dirY * dist;

      this.aimGraphic
        .moveTo(muzzleX, muzzleY)
        .lineTo(endX, endY)
        .stroke({ width: 2, color: spec.accentColor, alpha: 0.6 });
      this.drawReticle(endX, endY, spec.accentColor);
      return;
    }

    const launchSpeed = spec.speed * (0.35 + 0.65 * powerRatio);
    const vx = dirX * launchSpeed;
    const vy = dirY * launchSpeed;
    const g = GRAVITY_PX_S2 * spec.gravityScale;

    let prevX = muzzleX;
    let prevY = muzzleY;
    let impactX: number | null = null;
    let impactY: number | null = null;

    for (let i = 1; i <= 24; i++) {
      const t = i * 0.048;
      const px = muzzleX + vx * t;
      const py = muzzleY + vy * t + 0.5 * g * t * t;
      if (px < 0 || px > this.terrain.worldWidth || py > this.terrain.worldHeight) break;

      const segDx = px - prevX;
      const segDy = py - prevY;
      const segLen = Math.hypot(segDx, segDy);
      if (segLen > 1) {
        const hit = this.physics.castRay(prevX, prevY, segDx / segLen, segDy / segLen, segLen);
        if (hit) {
          impactX = prevX + (segDx / segLen) * hit.timeOfImpact;
          impactY = prevY + (segDy / segLen) * hit.timeOfImpact;
          break;
        }
      }
      if (this.terrain.getCellAtWorld(px, py) > 0) {
        impactX = px;
        impactY = py;
        break;
      }

      if (i <= 16) {
        const alpha = Math.max(0.18, 0.88 - i * 0.042);
        this.aimGraphic.circle(px, py, Math.max(1.8, 3.4 - i * 0.1)).fill({ color: spec.accentColor, alpha });
      }
      prevX = px;
      prevY = py;
    }

    if (impactX !== null && impactY !== null) {
      this.drawReticle(impactX, impactY, spec.accentColor);
    }
  }

  private drawReticle(x: number, y: number, color: number): void {
    this.aimGraphic.circle(x, y, 10).stroke({ width: 1.8, color, alpha: 0.8 });
    this.aimGraphic
      .moveTo(x - 14, y).lineTo(x - 6, y)
      .moveTo(x + 6, y).lineTo(x + 14, y)
      .moveTo(x, y - 14).lineTo(x, y - 6)
      .moveTo(x, y + 6).lineTo(x, y + 14)
      .stroke({ width: 1.8, color: 0xffffff, alpha: 0.85 });
  }

  public clearAimPreview(): void {
    this.aimGraphic.clear();
  }

  public drawCcipSightline(plane: AircraftState): void {
    this.aimGraphic.clear();
    if (plane.crashed) return;
    const spec = WEAPON_SPECS[this.selectedWeapon];
    const remaining = this.ammo[this.selectedWeapon] ?? 0;
    if (remaining <= 0) return;

    const dirX = Math.cos(plane.angleRad);
    const dirY = Math.sin(plane.angleRad);
    const muzzleX = plane.x + dirX * 36;
    const muzzleY = plane.y + dirY * 36;

    if (this.selectedWeapon === 'thermal_laser') {
      const hit = this.physics.castRay(muzzleX, muzzleY, dirX, dirY, 1400);
      const dist = hit ? hit.timeOfImpact : 1200;
      const ex = muzzleX + dirX * dist;
      const ey = muzzleY + dirY * dist;
      this.aimGraphic.moveTo(muzzleX, muzzleY).lineTo(ex, ey)
        .stroke({ width: 1.6, color: spec.accentColor, alpha: 0.45 });
      if (hit) this.drawReticle(ex, ey, spec.accentColor);
      return;
    }

    const launch = computeOrdnanceVelocity(plane, spec.speed * 0.92, this.selectedWeapon);
    const g = GRAVITY_PX_S2 * spec.gravityScale;
    let prevX = muzzleX;
    let prevY = muzzleY;
    let impactX: number | null = null;
    let impactY: number | null = null;

    for (let i = 1; i <= 36; i++) {
      const t = i * 0.04;
      const px = muzzleX + launch.vx * t;
      const py = muzzleY + launch.vy * t + 0.5 * g * t * t;
      if (px < 0 || px > this.terrain.worldWidth || py > this.terrain.worldHeight) break;

      const segDx = px - prevX;
      const segDy = py - prevY;
      const segLen = Math.hypot(segDx, segDy);
      if (segLen > 1) {
        const hit = this.physics.castRay(prevX, prevY, segDx / segLen, segDy / segLen, segLen);
        if (hit) {
          impactX = prevX + (segDx / segLen) * hit.timeOfImpact;
          impactY = prevY + (segDy / segLen) * hit.timeOfImpact;
          break;
        }
      }
      if (this.terrain.getCellAtWorld(px, py) > 0) {
        impactX = px;
        impactY = py;
        break;
      }

      if (i <= 24 && i % 2 === 0) {
        const alpha = Math.max(0.28, 0.92 - i * 0.028);
        this.aimGraphic
          .circle(px, py, 3.2)
          .fill({ color: spec.accentColor, alpha })
          .stroke({ width: 1.2, color: 0x0f172a, alpha: alpha * 0.85 });
      }
      prevX = px;
      prevY = py;
    }

    if (impactX !== null && impactY !== null) {
      this.drawReticle(impactX, impactY, spec.accentColor);
    }
  }

  public fireFromAircraft(plane: AircraftState): boolean {
    if (plane.crashed) return false;
    if (this.hasSplittableCluster()) {
      return this.triggerClusterSplit();
    }

    const count = this.ammo[this.selectedWeapon] ?? 0;
    if (count <= 0) return false;

    this.ammo[this.selectedWeapon] = count - 1;
    this.shotsFired++;

    const dirX = Math.cos(plane.angleRad);
    const dirY = Math.sin(plane.angleRad);
    const isBomb =
      this.selectedWeapon === 'he_mortar' ||
      this.selectedWeapon === 'cluster_bomb' ||
      this.selectedWeapon === 'bunker_buster';
    const muzzleX = isBomb ? plane.x : plane.x + dirX * 36;
    const muzzleY = isBomb ? plane.y + 14 : plane.y + dirY * 36;

    this.onLaunch?.();

    if (this.selectedWeapon === 'thermal_laser') {
      const graphic = new Graphics();
      this.vfxLayer.addChild(graphic);
      this.beams.push({
        originX: muzzleX,
        originY: muzzleY,
        dirX,
        dirY,
        remainingSec: 0.48,
        tickAccum: 0,
        graphic,
      });
      this.sound.playLaser(muzzleX);
      this.cameraEffects.addTrauma(0.18);
      return true;
    }

    const spec = WEAPON_SPECS[this.selectedWeapon];
    const launch = computeOrdnanceVelocity(plane, spec.speed * 0.92, this.selectedWeapon);
    this.spawnProjectile(this.selectedWeapon, muzzleX, muzzleY, launch.vx, launch.vy, false);
    this.particles.emitMuzzleBlast(
      muzzleX,
      muzzleY,
      Math.cos(launch.launchAngle),
      Math.sin(launch.launchAngle),
      spec.accentColor,
    );
    this.sound.playLaunch(muzzleX, this.selectedWeapon);
    this.cameraEffects.addTrauma(0.12);
    return true;
  }

  public fireWeapon(launcherX: number, launcherY: number, angleRad: number, powerRatio: number): boolean {
    if (this.hasSplittableCluster()) {
      return this.triggerClusterSplit();
    }

    const count = this.ammo[this.selectedWeapon] ?? 0;
    if (count <= 0) return false;

    this.ammo[this.selectedWeapon] = count - 1;
    this.shotsFired++;

    const dirX = Math.cos(angleRad);
    const dirY = Math.sin(angleRad);
    const muzzleX = launcherX + dirX * 38;
    const muzzleY = launcherY + dirY * 38;

    this.onLaunch?.();

    if (this.selectedWeapon === 'thermal_laser') {
      const graphic = new Graphics();
      this.vfxLayer.addChild(graphic);
      this.beams.push({
        originX: muzzleX,
        originY: muzzleY,
        dirX,
        dirY,
        remainingSec: 0.5,
        tickAccum: 0,
        graphic,
      });
      this.sound.playLaser(muzzleX);
      this.cameraEffects.addTrauma(0.18);
      return true;
    }

    const spec = WEAPON_SPECS[this.selectedWeapon];
    const speed = spec.speed * (0.35 + 0.65 * powerRatio);
    this.spawnProjectile(this.selectedWeapon, muzzleX, muzzleY, dirX * speed, dirY * speed, false);
    this.particles.emitMuzzleBlast(muzzleX, muzzleY, dirX, dirY, spec.accentColor);
    this.sound.playLaunch(muzzleX, this.selectedWeapon);
    this.cameraEffects.addTrauma(0.14);
    return true;
  }

  private createWarheadGraphic(type: WeaponType, radius: number, color: number, isSubmunition: boolean): Graphics {
    const g = new Graphics();

    if (type === 'ap_shell') {
      // Sleek sabot penetrator dart
      g.poly([-radius * 1.9, -radius * 0.5, radius * 0.6, -radius * 0.45, radius * 1.9, 0, radius * 0.6, radius * 0.45, -radius * 1.9, radius * 0.5])
        .fill({ color: 0xe2e8f0 })
        .stroke({ width: 1.2, color: 0x0f172a });
      g.poly([-radius * 2.1, -radius * 0.9, -radius * 1.2, -radius * 0.45, -radius * 1.2, radius * 0.45, -radius * 2.1, radius * 0.9])
        .fill({ color });
      g.circle(-radius * 1.7, 0, radius * 0.42).fill({ color: 0xffffff });
      return g;
    }

    if (type === 'he_mortar') {
      // Heavy olive-steel mortar shell with brass nose fuze & stabilizer fins
      g.poly([-radius * 1.5, -radius * 0.8, -radius * 0.9, -radius * 0.4, -radius * 0.9, radius * 0.4, -radius * 1.5, radius * 0.8])
        .fill({ color: 0x475569 });
      g.ellipse(0, 0, radius * 1.15, radius * 0.72).fill({ color: 0x334155 }).stroke({ width: 1.3, color });
      g.poly([radius * 0.75, -radius * 0.45, radius * 1.45, 0, radius * 0.75, radius * 0.45])
        .fill({ color });
      return g;
    }

    if (type === 'cluster_bomb') {
      if (isSubmunition) {
        g.circle(0, 0, radius).fill({ color }).stroke({ width: 1.2, color: 0x881337 });
        g.circle(2, -1, radius * 0.35).fill({ color: 0xfef2f2 });
        return g;
      }
      g.roundRect(-radius * 1.2, -radius * 0.75, radius * 2.4, radius * 1.5, 4)
        .fill({ color: 0x1e293b })
        .stroke({ width: 1.5, color });
      g.rect(-radius * 0.35, -radius * 0.75, radius * 0.7, radius * 1.5).fill({ color });
      g.circle(radius * 0.9, 0, radius * 0.35).fill({ color: 0xfef2f2 });
      return g;
    }

    if (type === 'bunker_buster') {
      // Armored casing + helical drill auger cone
      g.roundRect(-radius * 1.3, -radius * 0.65, radius * 1.6, radius * 1.3, 3)
        .fill({ color: 0x312e81 })
        .stroke({ width: 1.3, color });
      g.poly([radius * 0.3, -radius * 0.68, radius * 1.85, 0, radius * 0.3, radius * 0.68])
        .fill({ color: 0xc4b5fd })
        .stroke({ width: 1.2, color: 0x1e1b4b });
      g.moveTo(radius * 0.55, -radius * 0.45).lineTo(radius * 0.9, radius * 0.45)
        .moveTo(radius * 1.0, -radius * 0.3).lineTo(radius * 1.3, radius * 0.28)
        .stroke({ width: 1.5, color: 0x4c1d95 });
      return g;
    }

    // Shockwave Pulse: glowing electromagnetic core
    g.circle(0, 0, radius).fill({ color, alpha: 0.85 }).stroke({ width: 2, color: 0xccfbf1 });
    g.circle(0, 0, radius * 0.52).fill({ color: 0xffffff, alpha: 0.92 });
    return g;
  }

  private spawnProjectile(
    type: WeaponType,
    x: number,
    y: number,
    vx: number,
    vy: number,
    isSubmunition: boolean,
  ): void {
    const spec = WEAPON_SPECS[type];
    const radius = isSubmunition ? 6 : spec.radius;

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(x, y)
      .setLinvel(vx, vy)
      .setGravityScale(spec.gravityScale)
      .setCcdEnabled(true); // Prevent tunneling on high-speed shots
    const body = this.physics.world.createRigidBody(bodyDesc);

    const colliderDesc = RAPIER.ColliderDesc.ball(radius)
      .setDensity(type === 'ap_shell' ? 6.5 : 2.8)
      .setFriction(0.2)
      .setRestitution(type === 'ap_shell' ? 0.55 : 0.1)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS)
      .setCollisionGroups((0x0008 << 16) | 0x0003);

    const collider = this.physics.world.createCollider(colliderDesc, body);

    const angle = Math.atan2(vy, vx);
    const graphic = this.createWarheadGraphic(type, radius, spec.accentColor, isSubmunition);
    graphic.x = x;
    graphic.y = y;
    graphic.rotation = angle;

    const blurFactor = type === 'ap_shell' ? 0.028 : 0.018;
    const motionBlur = new MotionBlurFilter({
      velocity: { x: vx * blurFactor, y: vy * blurFactor },
      kernelSize: type === 'ap_shell' ? 7 : 5,
    });
    graphic.filters = [motionBlur];

    this.worldLayer.addChild(graphic);

    const proj: ActiveProjectile = {
      type,
      spec,
      body,
      collider,
      graphic,
      motionBlur,
      piercesLeft: spec.pierceCount,
      hasSplit: isSubmunition,
      isSubmunition,
      drillingTimer: 0,
      ageSec: 0,
      prevX: x,
      prevY: y,
      prevAngle: angle,
      currX: x,
      currY: y,
      currAngle: angle,
      lastHitCollider: -1,
    };

    this.projectiles.push(proj);
    this.colliderToProj.set(collider.handle, proj);
  }

  public preStep(): void {
    for (const p of this.projectiles) {
      p.prevX = p.currX;
      p.prevY = p.currY;
      p.prevAngle = p.currAngle;
    }
  }

  public postStep(dt: number): void {
    // 1. Update thermal laser beams
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const b = this.beams[i]!;
      b.remainingSec -= dt;
      b.tickAccum += dt;

      const hit = this.physics.castRay(b.originX, b.originY, b.dirX, b.dirY, 1600);
      const dist = hit ? hit.timeOfImpact : 1400;
      const endX = b.originX + b.dirX * dist;
      const endY = b.originY + b.dirY * dist;

      b.graphic.clear();
      b.graphic
        .moveTo(b.originX, b.originY)
        .lineTo(endX, endY)
        .stroke({ width: 10, color: 0xef4444, alpha: 0.45 });
      b.graphic
        .moveTo(b.originX, b.originY)
        .lineTo(endX, endY)
        .stroke({ width: 3.5, color: 0xfef08a, alpha: 0.95 });

      if (hit && b.tickAccum >= 0.05) {
        b.tickAccum = 0;
        const block = this.structures.getBlockByCollider(hit.collider.handle);
        if (block) {
          this.structures.applyThermalTick(hit.collider.handle, 34, endX, endY);
          this.particles.emitDirectionalSparks(endX, endY, -b.dirX, -b.dirY - 0.3, 4, 0xfef08a);
        } else {
          const carved = this.terrain.carveLine(
            endX - b.dirX * 4,
            endY - b.dirY * 4,
            endX + b.dirX * 30,
            endY + b.dirY * 30,
            24,
            true,
          );
          if (carved > 0) {
            this.debrisPool.spawnBurst(endX, endY, 14, 14, 3, 'debris_dirt', 0x6b4c35, -b.dirX * 160, -150, 190);
          }
          this.particles.emitDirectionalSparks(endX, endY, -b.dirX, -b.dirY - 0.3, 3, 0xf97316);
        }
      }

      if (b.remainingSec <= 0) {
        this.vfxLayer.removeChild(b.graphic);
        b.graphic.destroy();
        this.beams.splice(i, 1);
      }
    }

    // 2. Step projectile timers, trails, drilling & collisions
    const toRemove = new Set<ActiveProjectile>();

    for (const p of this.projectiles) {
      p.ageSec += dt;
      const pos = p.body.translation();
      p.currX = pos.x;
      p.currY = pos.y;

      const velNow = p.body.linvel();
      if (Math.hypot(velNow.x, velNow.y) > 20 && p.drillingTimer <= 0) {
        p.currAngle = Math.atan2(velNow.y, velNow.x);
      }

      if (p.ageSec > 10 || pos.x < -120 || pos.x > this.terrain.worldWidth + 120 || pos.y > this.terrain.worldHeight + 120) {
        toRemove.add(p);
        continue;
      }

      if (p.drillingTimer > 0) {
        p.drillingTimer -= dt;
        p.currAngle += dt * 18;
        this.particles.emitTrail(p.currX, p.currY, p.spec.accentColor, 'spark');
        if (p.drillingTimer <= 0) {
          this.detonateProjectile(p, p.currX, p.currY);
          toRemove.add(p);
        }
        continue;
      }

      this.onProjectilePass?.(p.currX, p.currY);

      if (p.motionBlur) {
        const speedMag = Math.hypot(velNow.x, velNow.y);
        if (speedMag > 110) {
          const factor = p.type === 'ap_shell' ? 0.028 : 0.018;
          p.motionBlur.velocity = {
            x: Math.max(-28, Math.min(28, velNow.x * factor)),
            y: Math.max(-28, Math.min(28, velNow.y * factor)),
          };
        } else {
          p.motionBlur.velocity = { x: 0, y: 0 };
        }
      }

      if (Math.random() < 0.78) {
        this.particles.emitTrail(p.currX, p.currY, p.spec.accentColor, p.type === 'ap_shell' ? 'spark' : 'smoke');
      }

      // Check contact pairs directly via Rapier narrowPhase (collect handles first to avoid aliasing world borrows)
      const hitHandles: number[] = [];
      this.physics.world.contactPairsWith(p.collider, (otherCollider: RAPIER.Collider) => {
        hitHandles.push(otherCollider.handle);
      });

      for (const otherHandle of hitHandles) {
        if (toRemove.has(p) || p.drillingTimer > 0) break;
        if (otherHandle === p.lastHitCollider) continue;
        p.lastHitCollider = otherHandle;

        const vel = p.body.linvel();
        const spd = Math.hypot(vel.x, vel.y);
        const dirX = spd > 1 ? vel.x / spd : 1;
        const dirY = spd > 1 ? vel.y / spd : 0;

        const hitBlock = this.structures.getBlockByCollider(otherHandle);

        if (p.type === 'bunker_buster') {
          p.drillingTimer = 0.6;
          p.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
          p.body.setTranslation({ x: p.currX + dirX * 14, y: p.currY + dirY * 14 }, true);
          p.collider.setSensor(true);
          this.sound.playDrillBurrow(p.currX);
          this.particles.emitDirectionalSparks(p.currX, p.currY, -dirX, -dirY, 10, 0xc4b5fd);
          break;
        }

        if (p.type === 'ap_shell') {
          if (hitBlock) {
            this.structures.applyDirectHit(otherHandle, p.spec.damage, dirX, dirY, 160);
            this.particles.emitExplosion(p.currX, p.currY, 26, p.spec.accentColor);
            if (p.piercesLeft > 0 && hitBlock.material !== 'concrete' && hitBlock.material !== 'metal') {
              p.piercesLeft--;
              p.body.setLinvel({ x: vel.x * 0.72, y: vel.y * 0.72 }, true);
              continue;
            }
          } else {
            const cell = this.terrain.getCellAtWorld(p.currX + dirX * 6, p.currY + dirY * 6);
            if (cell === 3 && p.piercesLeft > 0) {
              p.piercesLeft--;
              this.sound.playImpact('metal', p.currX, 0.85);
              this.particles.emitDirectionalSparks(p.currX, p.currY, -dirX, -dirY - 0.5, 10, 0xfffbeb);
              continue;
            }
            const carved = this.terrain.carveLine(
              p.currX - dirX * 4,
              p.currY - dirY * 4,
              p.currX + dirX * 26,
              p.currY + dirY * 26,
              18,
              false,
            );
            if (carved > 0) {
              this.debrisPool.spawnBurst(p.currX, p.currY - 4, 18, 12, 5, 'debris_dirt', 0x6b4c35, -dirX * 120, -180, 220);
            }
          }
          this.detonateProjectile(p, p.currX, p.currY);
          toRemove.add(p);
          break;
        }

        this.detonateProjectile(p, p.currX, p.currY);
        toRemove.add(p);
        break;
      }
    }

    for (const p of toRemove) {
      this.removeProjectile(p);
    }
  }

  private buildStarBlastPolygon(cx: number, cy: number, radius: number): Array<{ x: number; y: number }> {
    const pts: Array<{ x: number; y: number }> = [];
    const spikes = 10;
    for (let i = 0; i < spikes; i++) {
      const ang = (i / spikes) * Math.PI * 2;
      const r = i % 2 === 0 ? radius * 0.85 : radius * 0.62;
      pts.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r * 0.82 });
    }
    return pts;
  }

  private detonateProjectile(p: ActiveProjectile, x: number, y: number): void {
    const scale = p.isSubmunition ? 0.65 : 1.0;
    const isShockwave = p.type === 'shockwave_pulse';
    const craterR = p.spec.craterRadius * scale;
    const polyPts =
      p.type === 'bunker_buster' ? this.buildStarBlastPolygon(x, y, craterR) : undefined;

    this.structures.applyExplosion(
      x,
      y,
      p.spec.blastRadius * scale,
      p.spec.damage * scale,
      p.spec.blastImpulse * scale,
      craterR,
      false,
      p.spec.canBreakBedrock,
      polyPts,
      p.type === 'bunker_buster',
    );

    if (isShockwave) {
      this.sound.playShockwavePulse(x);
      this.cameraEffects.triggerHitstop(40);
      this.cameraEffects.triggerBlastFlash(0.36, 0xccfbf1);
      this.cameraEffects.triggerImpactPulse(x, y, 12, 0.14);
      this.cameraEffects.triggerShockwave(x, y, {
        radius: 420,
        amplitude: 38,
        speed: 680,
        duration: 0.65,
      });
      this.cameraEffects.addTrauma(0.65);
    }
  }

  private removeProjectile(p: ActiveProjectile): void {
    const idx = this.projectiles.indexOf(p);
    if (idx !== -1) this.projectiles.splice(idx, 1);
    this.colliderToProj.delete(p.collider.handle);
    if (p.graphic.parent === this.worldLayer) {
      this.worldLayer.removeChild(p.graphic);
    }
    p.graphic.destroy();
    try {
      this.physics.world.removeRigidBody(p.body);
    } catch {
      // world already freed
    }
  }

  public renderInterpolated(alpha: number): void {
    for (const p of this.projectiles) {
      p.graphic.x = p.prevX + (p.currX - p.prevX) * alpha;
      p.graphic.y = p.prevY + (p.currY - p.prevY) * alpha;
      p.graphic.rotation = p.prevAngle + (p.currAngle - p.prevAngle) * alpha;
    }
  }

  public dispose(): void {
    for (const b of this.beams) {
      if (b.graphic.parent === this.vfxLayer) {
        this.vfxLayer.removeChild(b.graphic);
      }
      b.graphic.destroy();
    }
    this.beams.length = 0;

    for (const p of [...this.projectiles]) {
      this.removeProjectile(p);
    }
    this.aimGraphic.clear();
  }
}
