import * as THREE from 'three';
import type { ChunkManager } from '../world/ChunkManager';
import { sampleTerrainHeight } from '../world/terrainMath';

export const BOMB_GRAVITY = 38.0;

export interface CCIPSolution {
  valid: boolean;
  point: THREE.Vector3; // Local scene coordinates
  timeToImpact: number;
  distance: number;
}

export function solveBallisticCCIP(
  startPos: THREE.Vector3,
  startVel: THREE.Vector3,
  worldOriginOffset: THREE.Vector3,
  seed: number,
  maxTime = 11.0,
  stepDt = 0.08,
): CCIPSolution {
  let px = startPos.x;
  let py = startPos.y;
  let pz = startPos.z;
  const vx = startVel.x;
  let vy = startVel.y;
  const vz = startVel.z;

  let prevX = px;
  let prevY = py;
  let prevZ = pz;
  let t = 0;

  while (t < maxTime) {
    prevX = px;
    prevY = py;
    prevZ = pz;

    px += vx * stepDt;
    py += vy * stepDt;
    pz += vz * stepDt;
    vy -= BOMB_GRAVITY * stepDt;
    t += stepDt;

    const surfaceY = Math.max(0, sampleTerrainHeight(px + worldOriginOffset.x, pz + worldOriginOffset.z, seed));
    if (py <= surfaceY) {
      const prevSurface = Math.max(
        0,
        sampleTerrainHeight(prevX + worldOriginOffset.x, prevZ + worldOriginOffset.z, seed),
      );
      const d0 = prevY - prevSurface;
      const d1 = surfaceY - py;
      const frac = d0 + d1 > 0.0001 ? Math.max(0, Math.min(1, d0 / (d0 + d1))) : 0.5;

      const hitX = prevX + (px - prevX) * frac;
      const hitZ = prevZ + (pz - prevZ) * frac;
      const hitY = Math.max(0, sampleTerrainHeight(hitX + worldOriginOffset.x, hitZ + worldOriginOffset.z, seed));

      const pt = new THREE.Vector3(hitX, hitY, hitZ);
      return {
        valid: true,
        point: pt,
        timeToImpact: t - stepDt * (1 - frac),
        distance: pt.distanceTo(startPos),
      };
    }
  }

  return {
    valid: false,
    point: new THREE.Vector3(px, Math.max(0, py), pz),
    timeToImpact: maxTime,
    distance: 0,
  };
}

interface ActiveBomb {
  active: boolean;
  mesh: THREE.Mesh;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
}

interface Particle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  color: THREE.Color;
}

interface ShockwaveRing {
  active: boolean;
  mesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  age: number;
  maxAge: number;
  maxRadius: number;
}

export interface ExplosionFeedback {
  cameraTrauma: number;
  exposureFlash: number;
  hitstopSec: number;
  destroyedCount: number;
  scoreAwarded: number;
  detonated: boolean;
  overWater: boolean;
}

const MAX_BOMBS = 12;
const MAX_CRATERS = 36;
const MAX_PARTICLES = 240;
const MAX_SHOCKWAVES = 8;

const _mat4 = new THREE.Matrix4();
const _scale = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _col = new THREE.Color();

export class OrdnanceSystem {
  public readonly group = new THREE.Group();
  private readonly bombs: ActiveBomb[] = [];
  private readonly craters: THREE.Mesh[] = [];
  private craterCursor = 0;

  private readonly particles: Particle[] = [];
  private particleCursor = 0;
  private readonly particleMesh: THREE.InstancedMesh;

  private readonly shockwaves: ShockwaveRing[] = [];
  private shockwaveCursor = 0;

  private readonly ccipRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;

  private readonly bombGeo: THREE.BufferGeometry;
  private readonly bombMat: THREE.MeshStandardMaterial;
  private readonly craterGeo: THREE.BufferGeometry;
  private readonly craterMat: THREE.MeshStandardMaterial;
  private readonly particleGeo: THREE.BufferGeometry;
  private readonly particleMat: THREE.MeshBasicMaterial;
  private readonly shockGeo: THREE.RingGeometry;

  private bombsRemaining = 16;
  private readonly maxBombs = 16;
  private bombReloadTimer = 0;
  private dropCooldown = 0;

  constructor() {
    this.group.name = 'OrdnanceAndFX';

    this.bombGeo = new THREE.CapsuleGeometry(0.32, 1.35, 4, 8);
    this.bombGeo.rotateX(Math.PI / 2);
    this.bombMat = new THREE.MeshStandardMaterial({
      color: 0x3f473c,
      metalness: 0.45,
      roughness: 0.5,
      emissive: 0xff5a1f,
      emissiveIntensity: 0.18,
    });

    for (let i = 0; i < MAX_BOMBS; i++) {
      const mesh = new THREE.Mesh(this.bombGeo, this.bombMat);
      mesh.visible = false;
      this.group.add(mesh);
      this.bombs.push({
        active: false,
        mesh,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
      });
    }

    // Pooled craters with polygonOffset so they never z-fight terrain
    this.craterGeo = new THREE.CircleGeometry(18, 20);
    this.craterGeo.rotateX(-Math.PI / 2);
    this.craterMat = new THREE.MeshStandardMaterial({
      color: 0x161412,
      roughness: 0.96,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    for (let i = 0; i < MAX_CRATERS; i++) {
      const mesh = new THREE.Mesh(this.craterGeo, this.craterMat);
      mesh.visible = false;
      this.group.add(mesh);
      this.craters.push(mesh);
    }

    // Pooled InstancedMesh explosion/smoke/spray particles
    this.particleGeo = new THREE.IcosahedronGeometry(1.0, 1);
    this.particleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.particleMesh = new THREE.InstancedMesh(this.particleGeo, this.particleMat, MAX_PARTICLES);
    this.particleMesh.count = 0;
    this.particleMesh.frustumCulled = false;
    this.group.add(this.particleMesh);

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 1,
        startScale: 1,
        endScale: 4,
        color: new THREE.Color(0xffffff),
      });
    }

    // Pooled expanding shockwave rings
    this.shockGeo = new THREE.RingGeometry(0.75, 1.0, 28);
    this.shockGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffb86c,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.shockGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.shockwaves.push({
        active: false,
        mesh,
        age: 0,
        maxAge: 0.6,
        maxRadius: 65,
      });
    }

    // World-space CCIP target ring
    const ccipGeo = new THREE.RingGeometry(8.5, 11.0, 32);
    ccipGeo.rotateX(-Math.PI / 2);
    const ccipMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.ccipRing = new THREE.Mesh(ccipGeo, ccipMat);
    this.ccipRing.visible = false;
    this.group.add(this.ccipRing);
  }

  public getBombsRemaining(): number {
    return this.bombsRemaining;
  }

  public getMaxBombs(): number {
    return this.maxBombs;
  }

  public reset(): void {
    this.bombsRemaining = this.maxBombs;
    this.bombReloadTimer = 0;
    this.dropCooldown = 0;
    for (const b of this.bombs) {
      b.active = false;
      b.mesh.visible = false;
    }
    for (const c of this.craters) {
      c.visible = false;
    }
    for (const p of this.particles) {
      p.active = false;
    }
    this.particleMesh.count = 0;
    for (const s of this.shockwaves) {
      s.active = false;
      s.mesh.visible = false;
    }
  }

  public shiftOrigin(dx: number, dz: number): void {
    for (const b of this.bombs) {
      if (b.active) {
        b.pos.x -= dx;
        b.pos.z -= dz;
      }
    }
    for (const c of this.craters) {
      if (c.visible) {
        c.position.x -= dx;
        c.position.z -= dz;
      }
    }
    for (const p of this.particles) {
      if (p.active) {
        p.pos.x -= dx;
        p.pos.z -= dz;
      }
    }
    for (const s of this.shockwaves) {
      if (s.active) {
        s.mesh.position.x -= dx;
        s.mesh.position.z -= dz;
      }
    }
  }

  public dropBomb(jetPos: THREE.Vector3, jetVel: THREE.Vector3, jetQuat: THREE.Quaternion): boolean {
    if (this.dropCooldown > 0 || this.bombsRemaining <= 0) return false;
    const slot = this.bombs.find((b) => !b.active);
    if (!slot) return false;

    this.bombsRemaining--;
    this.dropCooldown = 0.22;

    slot.active = true;
    slot.age = 0;
    slot.pos.copy(jetPos);
    slot.pos.y -= 1.4;
    slot.vel.copy(jetVel);
    slot.vel.y -= 4.5; // clean downward ejector impulse
    slot.mesh.position.copy(slot.pos);
    slot.mesh.quaternion.copy(jetQuat);
    slot.mesh.visible = true;
    return true;
  }

  public updateCCIPVisual(ccip: CCIPSolution, show: boolean): void {
    if (!show || !ccip.valid) {
      this.ccipRing.visible = false;
      return;
    }
    this.ccipRing.visible = true;
    this.ccipRing.position.set(ccip.point.x, ccip.point.y + 0.85, ccip.point.z);
    const scale = Math.max(0.7, Math.min(2.6, ccip.distance / 360));
    this.ccipRing.scale.setScalar(scale);
  }

  public update(
    dt: number,
    jetPos: THREE.Vector3,
    worldOriginOffset: THREE.Vector3,
    seed: number,
    chunkManager: ChunkManager,
  ): ExplosionFeedback {
    if (this.dropCooldown > 0) this.dropCooldown = Math.max(0, this.dropCooldown - dt);
    if (this.bombsRemaining < this.maxBombs) {
      this.bombReloadTimer += dt;
      if (this.bombReloadTimer >= 1.65) {
        this.bombReloadTimer = 0;
        this.bombsRemaining++;
      }
    } else {
      this.bombReloadTimer = 0;
    }

    const feedback: ExplosionFeedback = {
      cameraTrauma: 0,
      exposureFlash: 0,
      hitstopSec: 0,
      destroyedCount: 0,
      scoreAwarded: 0,
      detonated: false,
      overWater: false,
    };

    // Update active falling bombs
    for (const b of this.bombs) {
      if (!b.active) continue;
      b.age += dt;
      b.vel.y -= BOMB_GRAVITY * dt;
      b.pos.addScaledVector(b.vel, dt);
      b.mesh.position.copy(b.pos);

      // Nose-follow velocity alignment
      if (b.vel.lengthSq() > 1) {
        const dir = b.vel.clone().normalize();
        b.mesh.lookAt(b.pos.x + dir.x, b.pos.y + dir.y, b.pos.z + dir.z);
      }

      const wx = b.pos.x + worldOriginOffset.x;
      const wz = b.pos.z + worldOriginOffset.z;
      const terrainY = sampleTerrainHeight(wx, wz, seed);
      const surfaceY = Math.max(0, terrainY);

      if (b.pos.y <= surfaceY || b.age > 14) {
        b.active = false;
        b.mesh.visible = false;

        const overWater = terrainY < 0;
        const impactPos = new THREE.Vector3(b.pos.x, surfaceY, b.pos.z);
        this.spawnImpactFX(impactPos, overWater);

        feedback.detonated = true;
        feedback.overWater = overWater;

        if (!overWater) {
          this.placeCrater(impactPos);
        }

        const hit = chunkManager.damageTargetsInRadius(wx, wz, 56);
        feedback.destroyedCount += hit.destroyedCount;
        feedback.scoreAwarded += hit.scoreAwarded + (hit.destroyedCount > 0 ? 50 : 10);

        for (const hp of hit.hitPositions) {
          this.spawnExplosionBurst(hp, 12, false);
        }

        const distToJet = impactPos.distanceTo(jetPos);
        const proximity = Math.max(0.18, 1 - distToJet / 950);
        feedback.cameraTrauma = Math.max(feedback.cameraTrauma, proximity * (hit.destroyedCount > 0 ? 0.72 : 0.48));
        feedback.exposureFlash = Math.max(feedback.exposureFlash, proximity * 0.85);
        if (distToJet < 520 || hit.destroyedCount > 0) {
          feedback.hitstopSec = Math.max(feedback.hitstopSec, 0.036);
        }
      }
    }

    // Update shockwave rings
    for (const s of this.shockwaves) {
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      const p = s.age / s.maxAge;
      const r = 6 + s.maxRadius * (1 - Math.pow(1 - p, 2.2));
      s.mesh.scale.setScalar(r);
      s.mesh.material.opacity = (1 - p) * 0.85;
    }

    // Update pooled InstancedMesh particles zero-GC
    let activeCount = 0;
    for (const p of this.particles) {
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        continue;
      }
      p.vel.y -= 9.5 * dt;
      p.vel.multiplyScalar(Math.exp(-1.1 * dt));
      p.pos.addScaledVector(p.vel, dt);

      const t = p.age / p.maxAge;
      const sc = p.startScale + (p.endScale - p.startScale) * t;
      _scale.setScalar(sc * (1 - t * 0.35));
      _mat4.compose(p.pos, _quat, _scale);
      this.particleMesh.setMatrixAt(activeCount, _mat4);

      _col.copy(p.color).lerp(_col.setHex(0x28292c), Math.min(1, t * 1.15));
      this.particleMesh.setColorAt(activeCount, _col);
      activeCount++;
    }

    this.particleMesh.count = activeCount;
    if (activeCount > 0) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) {
        this.particleMesh.instanceColor.needsUpdate = true;
      }
    }

    return feedback;
  }

  private placeCrater(pos: THREE.Vector3): void {
    const crater = this.craters[this.craterCursor];
    this.craterCursor = (this.craterCursor + 1) % MAX_CRATERS;
    crater.position.set(pos.x, pos.y + 0.35, pos.z);
    crater.rotation.y = Math.random() * Math.PI * 2;
    crater.scale.setScalar(0.85 + Math.random() * 0.45);
    crater.visible = true;
  }

  private spawnImpactFX(pos: THREE.Vector3, overWater: boolean): void {
    const sw = this.shockwaves[this.shockwaveCursor];
    this.shockwaveCursor = (this.shockwaveCursor + 1) % MAX_SHOCKWAVES;
    sw.active = true;
    sw.age = 0;
    sw.maxAge = overWater ? 0.85 : 0.65;
    sw.maxRadius = overWater ? 52 : 76;
    sw.mesh.position.set(pos.x, pos.y + 1.1, pos.z);
    sw.mesh.material.color.setHex(overWater ? 0xdbeafe : 0xffb86c);
    sw.mesh.scale.setScalar(4);
    sw.mesh.visible = true;

    this.spawnExplosionBurst(pos, 26, overWater);
  }

  private spawnExplosionBurst(origin: THREE.Vector3, count: number, overWater: boolean): void {
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      const angle = Math.random() * Math.PI * 2;
      const horiz = (0.35 + Math.random() * 0.95) * (overWater ? 34 : 46);
      const up = (0.55 + Math.random() * 1.15) * (overWater ? 42 : 58);

      p.active = true;
      p.age = 0;
      p.maxAge = 0.9 + Math.random() * 1.3;
      p.pos.set(
        origin.x + (Math.random() - 0.5) * 6,
        origin.y + 1.5,
        origin.z + (Math.random() - 0.5) * 6,
      );
      p.vel.set(Math.cos(angle) * horiz, up, Math.sin(angle) * horiz);
      p.startScale = 3.2 + Math.random() * 3.8;
      p.endScale = 9.0 + Math.random() * 9.0;
      p.color.setHex(
        overWater
          ? 0xe2e8f0
          : i % 3 === 0
            ? 0xffa94d
            : i % 3 === 1
              ? 0xff5a1f
              : 0x3b3835,
      );
    }
  }

  public dispose(): void {
    this.bombGeo.dispose();
    this.bombMat.dispose();
    this.craterGeo.dispose();
    this.craterMat.dispose();
    this.particleGeo.dispose();
    this.particleMat.dispose();
    this.shockGeo.dispose();
    this.particleMesh.dispose();
    this.ccipRing.geometry.dispose();
    this.ccipRing.material.dispose();
    for (const s of this.shockwaves) {
      s.mesh.material.dispose();
    }
  }
}
