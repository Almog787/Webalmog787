import * as THREE from 'three';
import type { LevelDefinition, MaterialType } from '../types/game';
import type { CityBlockMaterial, CityBlueprint } from './cityGenerator';
import type { ProceduralMaterialLibrary } from './materials';
import { BASE_PLATEAU_HEIGHT } from './terrainMath';

type UnifiedBlockMat = MaterialType | CityBlockMaterial;

export interface Block3D {
  mesh: THREE.Mesh;
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  material: UnifiedBlockMat;
  hp: number;
  maxHp: number;
  points: number;
  alive: boolean;
  falling: boolean;
  explosive: boolean;
}

interface DebrisChunk {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  life: number;
  maxLife: number;
}

interface SmokePlume {
  sprite: THREE.Sprite;
  vy: number;
  age: number;
  maxAge: number;
  startScale: number;
}

interface ExplosionVfx {
  fireball: THREE.Mesh;
  ring: THREE.Mesh;
  age: number;
  duration: number;
  maxRadius: number;
}

const MAT_HP: Record<MaterialType, number> = {
  glass: 22,
  wood: 52,
  brick: 95,
  concrete: 155,
  metal: 230,
  barrel: 18,
  core: 40,
};

const MAT_POINTS: Record<MaterialType, number> = {
  glass: 90,
  wood: 115,
  brick: 150,
  concrete: 210,
  metal: 260,
  barrel: 320,
  core: 750,
};

export interface DestroyEvent {
  x: number;
  y: number;
  z: number;
  material: UnifiedBlockMat;
  isChain: boolean;
  points: number;
}

export class Structures3D {
  public readonly group = new THREE.Group();
  private readonly cityDecalsGroup = new THREE.Group();
  public blocks: Block3D[] = [];
  private debris: DebrisChunk[] = [];
  private explosions: ExplosionVfx[] = [];
  private smokes: SmokePlume[] = [];
  private readonly blastLight: THREE.PointLight;
  private blastLightTimer = 0;

  public totalInitialBlocks = 0;
  public destroyedBlocks = 0;
  public coresTotal = 0;
  public coresDestroyed = 0;
  public directScore = 0;
  public chainBonusScore = 0;

  private readonly mats: ProceduralMaterialLibrary;
  private readonly debrisGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly fireGeo = new THREE.SphereGeometry(1, 12, 10);
  private readonly ringGeo = new THREE.RingGeometry(0.75, 1.0, 28);
  private readonly onDestroy: (ev: DestroyEvent) => void;
  private readonly onBlastTerrain: (x: number, z: number, radius: number, depth: number) => void;
  private elapsed = 0;

  constructor(
    scene: THREE.Scene,
    mats: ProceduralMaterialLibrary,
    callbacks: {
      onDestroy: (ev: DestroyEvent) => void;
      onBlastTerrain: (x: number, z: number, radius: number, depth: number) => void;
    },
  ) {
    this.mats = mats;
    this.onDestroy = callbacks.onDestroy;
    this.onBlastTerrain = callbacks.onBlastTerrain;
    this.ringGeo.rotateX(-Math.PI / 2);

    this.blastLight = new THREE.PointLight(0xffb454, 0, 220, 1.5);
    scene.add(this.blastLight);
    scene.add(this.cityDecalsGroup);
    scene.add(this.group);
  }

  private getMaterial(type: UnifiedBlockMat): THREE.Material {
    switch (type) {
      case 'glass':
        return this.mats.glass;
      case 'glass_tower':
        return this.mats.skyscraperGlass;
      case 'apartment':
        return this.mats.apartment;
      case 'wood':
        return this.mats.wood;
      case 'brick':
        return this.mats.brick;
      case 'concrete':
        return this.mats.concrete;
      case 'metal':
      case 'steel':
        return this.mats.steel;
      case 'barrel':
        return this.mats.fuelBarrel;
      case 'fuel_tank':
        return this.mats.fuelTank;
      case 'core':
        return this.mats.core;
      case 'vehicle':
        return this.mats.vehicle;
    }
  }

  /**
   * Builds a rich coastal procedural 3D city from a deterministic CityBlueprint.
   * Every skyscraper module, apartment, fuel tank, bridge pier, core, and vehicle is bombable!
   */
  public buildFromCityBlueprint(bp: CityBlueprint): void {
    this.clear();

    // 1. Lay down asphalt avenues & crosswalk grid flush on plateau (+0.12m offset avoids Z-fighting)
    for (const r of bp.roads) {
      const roadGeo = new THREE.PlaneGeometry(r.isCross ? r.d : r.w, r.isCross ? r.w : r.d);
      roadGeo.rotateX(-Math.PI / 2);
      if (r.isCross) roadGeo.rotateY(Math.PI / 2);
      const mesh = new THREE.Mesh(roadGeo, this.mats.asphalt);
      mesh.position.set(r.x, BASE_PLATEAU_HEIGHT + (r.isCross ? 0.14 : 0.1), r.z);
      mesh.receiveShadow = true;
      this.cityDecalsGroup.add(mesh);
    }

    // 2. Subtle harbor pier concrete deck extending toward the Gerstner coast
    const pierGeo = new THREE.BoxGeometry(28, 3.2, 54);
    const pierMesh = new THREE.Mesh(pierGeo, this.mats.concrete);
    pierMesh.position.set(bp.harborSide * 92, BASE_PLATEAU_HEIGHT - 0.8, 18);
    pierMesh.receiveShadow = true;
    this.cityDecalsGroup.add(pierMesh);

    // 3. Instanced warm glowing streetlamps framing city avenues
    if (bp.lamps.length > 0) {
      const poleGeo = new THREE.CylinderGeometry(0.18, 0.24, 5.2, 5);
      poleGeo.translate(0, 2.6, 0);
      const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6, metalness: 0.7 });
      const poles = new THREE.InstancedMesh(poleGeo, poleMat, bp.lamps.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < bp.lamps.length; i++) {
        const l = bp.lamps[i]!;
        dummy.position.set(l.x, BASE_PLATEAU_HEIGHT, l.z);
        dummy.updateMatrix();
        poles.setMatrixAt(i, dummy.matrix);
      }
      poles.instanceMatrix.needsUpdate = true;
      poles.computeBoundingSphere();
      this.cityDecalsGroup.add(poles);
    }

    // 4. Spawn every destructible skyscraper floor, apartment, fuel tank, bridge span, core & vehicle
    for (const blk of bp.blocks) {
      const geo =
        blk.shape === 'cylinder'
          ? new THREE.CylinderGeometry(Math.min(blk.w, blk.d) * 0.48, Math.min(blk.w, blk.d) * 0.48, blk.h, 14)
          : blk.shape === 'octahedron'
            ? new THREE.OctahedronGeometry(Math.min(blk.w, blk.h) * 0.56, 1)
            : new THREE.BoxGeometry(blk.w, blk.h, blk.d);

      const mat =
        blk.material === 'vehicle'
          ? new THREE.MeshStandardMaterial({
              color: [0xdc2626, 0x2563eb, 0xf59e0b, 0xe2e8f0, 0x10b981][Math.floor(Math.random() * 5)],
              roughness: 0.3,
              metalness: 0.6,
            })
          : this.getMaterial(blk.material);

      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(blk.x, blk.y, blk.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);

      this.blocks.push({
        mesh,
        x: blk.x,
        y: blk.y,
        z: blk.z,
        w: blk.w,
        h: blk.h,
        d: blk.d,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        material: blk.material,
        hp: blk.hp,
        maxHp: blk.hp,
        points: blk.points,
        alive: true,
        falling: false,
        explosive: blk.material === 'barrel' || blk.material === 'fuel_tank' || blk.material === 'vehicle',
      });
    }

    this.totalInitialBlocks = this.blocks.length;
    this.coresTotal = this.blocks.filter((b) => b.material === 'core').length;
  }

  public buildFromLevel(level: LevelDefinition): void {
    this.clear();

    const xs = level.blocks.map((b) => b.x);
    const ys = level.blocks.map((b) => b.y + b.h / 2);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const centerX = (minX + maxX) * 0.5;
    const baseY2D = Math.max(...ys);

    const scale = 0.145;
    const depthRows = level.index >= 4 ? [-11, 11] : [-6, 6];

    for (const rowZ of depthRows) {
      for (const b of level.blocks) {
        if (b.material === 'core' && rowZ !== depthRows[0]) continue;
        const wx = (b.x - centerX) * scale;
        const w = Math.max(2.6, b.w * scale);
        const h = Math.max(2.8, b.h * scale);
        const d = b.material === 'barrel' || b.material === 'core' ? 4.2 : 6.4;
        const wy = BASE_PLATEAU_HEIGHT + (baseY2D - (b.y + b.h / 2)) * scale + h / 2;
        const wz = b.material === 'core' ? 0 : rowZ;
        this.spawnBlock(wx, wy, wz, w, h, d, b.material);
      }
    }
    this.totalInitialBlocks = this.blocks.length;
    this.coresTotal = this.blocks.filter((b) => b.material === 'core').length;
  }

  private spawnBlock(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    material: MaterialType,
  ): void {
    const geo =
      material === 'barrel'
        ? new THREE.CylinderGeometry(Math.min(w, d) * 0.48, Math.min(w, d) * 0.48, h, 12)
        : material === 'core'
          ? new THREE.OctahedronGeometry(Math.min(w, h) * 0.56, 1)
          : new THREE.BoxGeometry(w, h, d);
    const mesh = new THREE.Mesh(geo, this.getMaterial(material));
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);

    this.blocks.push({
      mesh,
      x,
      y,
      z,
      w,
      h,
      d,
      vx: 0,
      vy: 0,
      vz: 0,
      rx: 0,
      ry: 0,
      rz: 0,
      material,
      hp: MAT_HP[material],
      maxHp: MAT_HP[material],
      points: MAT_POINTS[material],
      alive: true,
      falling: false,
      explosive: material === 'barrel',
    });
  }

  public getDestructionPct(): number {
    if (this.totalInitialBlocks === 0) return 0;
    return Math.min(100, Math.round((this.destroyedBlocks / this.totalInitialBlocks) * 100));
  }

  public applyExplosion(
    wx: number,
    wy: number,
    wz: number,
    radius: number,
    damage: number,
    isChain = false,
    stampTerrain = true,
  ): number {
    let hitCount = 0;

    this.spawnExplosionVfx(wx, wy, wz, radius);
    if (stampTerrain && wy < BASE_PLATEAU_HEIGHT + 22) {
      this.onBlastTerrain(wx, wz, radius * 0.72, Math.min(4.8, radius * 0.14));
    }

    const toDetonate: Array<{ x: number; y: number; z: number; power: number }> = [];

    for (const b of this.blocks) {
      if (!b.alive) continue;
      const dist = Math.hypot(b.x - wx, b.y - wy, b.z - wz);
      const effDist = Math.max(0, dist - Math.max(b.w, b.h, b.d) * 0.35);
      if (effDist <= radius) {
        const falloff = 1 - effDist / radius;
        const dmg = damage * (0.38 + falloff * 0.62);
        b.hp -= dmg;
        hitCount++;
        if (b.hp <= 0) {
          this.destroyBlock(b, wx, wy, wz, isChain);
          if (b.explosive) {
            toDetonate.push({
              x: b.x,
              y: b.y,
              z: b.z,
              power: b.material === 'fuel_tank' ? 34 : b.material === 'barrel' ? 24 : 14,
            });
          }
        } else {
          b.falling = true;
          const inv = 1 / (dist || 1);
          b.vx += ((b.x - wx) * inv) * falloff * 14;
          b.vy += 4 + falloff * 12;
          b.vz += ((b.z - wz) * inv) * falloff * 14;
          b.rx += (Math.random() - 0.5) * 2.2;
          b.ry += (Math.random() - 0.5) * 2.2;
        }
      }
    }

    // Trigger massive fuel tank & barrel chain-reaction explosions!
    for (const pos of toDetonate) {
      this.applyExplosion(pos.x, pos.y, pos.z, pos.power, pos.power > 28 ? 195 : 140, true, true);
    }

    this.wakeUnsupportedBlocks();
    return hitCount;
  }

  public rayHitBlock(x: number, y: number, z: number, radius = 2.6): Block3D | null {
    for (const b of this.blocks) {
      if (!b.alive) continue;
      if (
        Math.abs(x - b.x) <= b.w * 0.5 + radius &&
        Math.abs(y - b.y) <= b.h * 0.5 + radius &&
        Math.abs(z - b.z) <= b.d * 0.5 + radius
      ) {
        return b;
      }
    }
    return null;
  }

  public damageDirect(b: Block3D, dmg: number, ix: number, iy: number, iz: number): void {
    if (!b.alive) return;
    b.hp -= dmg;
    if (b.hp <= 0) {
      this.destroyBlock(b, ix, iy, iz, false);
      if (b.explosive) {
        const power = b.material === 'fuel_tank' ? 34 : b.material === 'barrel' ? 24 : 14;
        this.applyExplosion(b.x, b.y, b.z, power, power > 28 ? 195 : 140, true, true);
      }
      this.wakeUnsupportedBlocks();
    } else {
      this.spawnDebrisBurst(ix, iy, iz, b.material, 4);
    }
  }

  private wakeUnsupportedBlocks(): void {
    for (const b of this.blocks) {
      if (!b.alive || b.falling) continue;
      const bottom = b.y - b.h * 0.5;
      if (bottom <= BASE_PLATEAU_HEIGHT + 1.0) continue;

      let supported = false;
      for (const s of this.blocks) {
        if (!s.alive || s === b) continue;
        const sTop = s.y + s.h * 0.5;
        if (Math.abs(sTop - bottom) < 2.2) {
          if (
            Math.abs(s.x - b.x) < (s.w + b.w) * 0.55 &&
            Math.abs(s.z - b.z) < (s.d + b.d) * 0.55
          ) {
            supported = true;
            break;
          }
        }
      }
      if (!supported) {
        b.falling = true;
        b.vy -= 1.8;
        b.rx += (Math.random() - 0.5) * 0.9;
      }
    }
  }

  private destroyBlock(b: Block3D, ox: number, oy: number, oz: number, isChain: boolean): void {
    if (!b.alive) return;
    b.alive = false;
    b.mesh.visible = false;
    this.destroyedBlocks++;

    if (b.material === 'core') {
      this.coresDestroyed++;
    }

    const pts = isChain ? Math.round(b.points * 1.35) : b.points;
    if (isChain) this.chainBonusScore += pts;
    else this.directScore += pts;

    const burst = b.material === 'glass_tower' || b.material === 'glass' ? 8 : b.material === 'fuel_tank' ? 10 : 5;
    this.spawnDebrisBurst(b.x, b.y, b.z, b.material, burst, ox, oy, oz);
    this.onDestroy({ x: b.x, y: b.y, z: b.z, material: b.material, isChain, points: pts });
  }

  private spawnDebrisBurst(
    x: number,
    y: number,
    z: number,
    material: UnifiedBlockMat,
    count: number,
    ox = x,
    oy = y - 1,
    oz = z,
  ): void {
    const colorMap: Record<UnifiedBlockMat, number> = {
      glass: 0xbae6fd,
      glass_tower: 0x38bdf8,
      apartment: 0xc4baa8,
      wood: 0x9a6b3e,
      brick: 0xa2543e,
      concrete: 0x8e969e,
      metal: 0x475569,
      steel: 0x475569,
      barrel: 0xf97316,
      fuel_tank: 0xef4444,
      core: 0x38bdf8,
      vehicle: 0xf59e0b,
    };
    const mat = new THREE.MeshStandardMaterial({
      color: colorMap[material],
      roughness: material === 'glass' || material === 'glass_tower' ? 0.16 : 0.8,
      metalness: material === 'metal' || material === 'steel' ? 0.8 : 0.1,
    });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(this.debrisGeo, mat);
      const sx = 0.8 + Math.random() * 1.6;
      const sy = 0.6 + Math.random() * 1.4;
      const sz = 0.8 + Math.random() * 1.6;
      m.scale.set(sx, sy, sz);
      m.position.set(
        x + (Math.random() - 0.5) * 3.8,
        y + (Math.random() - 0.5) * 3.8,
        z + (Math.random() - 0.5) * 3.8,
      );
      this.group.add(m);

      const dx = m.position.x - ox;
      const dy = m.position.y - oy + 1.5;
      const dz = m.position.z - oz;
      const len = Math.hypot(dx, dy, dz) || 1;
      const spd = 14 + Math.random() * 28;
      this.debris.push({
        mesh: m,
        vx: (dx / len) * spd + (Math.random() - 0.5) * 12,
        vy: Math.max(9, (dy / len) * spd + Math.random() * 16),
        vz: (dz / len) * spd + (Math.random() - 0.5) * 12,
        rx: (Math.random() - 0.5) * 9,
        ry: (Math.random() - 0.5) * 9,
        rz: (Math.random() - 0.5) * 9,
        life: 0,
        maxLife: 1.5 + Math.random() * 1.2,
      });
    }
    while (this.debris.length > 180) {
      const old = this.debris.shift()!;
      this.group.remove(old.mesh);
    }
  }

  private spawnExplosionVfx(x: number, y: number, z: number, radius: number): void {
    const fireMat = new THREE.MeshBasicMaterial({
      color: 0xffb347,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const fireball = new THREE.Mesh(this.fireGeo, fireMat);
    fireball.position.set(x, y, z);
    this.group.add(fireball);

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffedd5,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(this.ringGeo, ringMat);
    ring.position.set(x, Math.max(BASE_PLATEAU_HEIGHT + 0.5, y), z);
    this.group.add(ring);

    this.explosions.push({
      fireball,
      ring,
      age: 0,
      duration: 0.68,
      maxRadius: Math.max(11, radius * 0.82),
    });

    // Spawn lingering rising dark smoke plume for cinematic war-zone aftermath!
    const smokeCount = radius > 25 ? 3 : 2;
    for (let i = 0; i < smokeCount; i++) {
      const smMat = new THREE.SpriteMaterial({
        map: this.mats.smokePuffTexture,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      const sp = new THREE.Sprite(smMat);
      sp.position.set(
        x + (Math.random() - 0.5) * radius * 0.4,
        y + 2 + Math.random() * 4,
        z + (Math.random() - 0.5) * radius * 0.4,
      );
      const startScale = 8 + radius * 0.35;
      sp.scale.set(startScale, startScale, 1);
      this.group.add(sp);
      this.smokes.push({
        sprite: sp,
        vy: 10 + Math.random() * 7,
        age: 0,
        maxAge: 3.8 + Math.random() * 2.4,
        startScale,
      });
    }
    while (this.smokes.length > 42) {
      const old = this.smokes.shift()!;
      this.group.remove(old.sprite);
      (old.sprite.material as THREE.Material).dispose();
    }

    this.blastLight.position.set(x, y + 8, z);
    this.blastLight.intensity = 38;
    this.blastLightTimer = 0.32;
  }

  public update(dt: number): void {
    this.elapsed += dt;

    this.mats.core.emissiveIntensity = 1.35 + Math.sin(this.elapsed * 4.5) * 0.45;

    for (const b of this.blocks) {
      if (!b.alive || !b.falling) continue;
      b.vy -= 38 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      b.mesh.position.set(b.x, b.y, b.z);
      b.mesh.rotation.x += b.rx * dt;
      b.mesh.rotation.y += b.ry * dt;
      b.mesh.rotation.z += b.rz * dt;

      const minY = BASE_PLATEAU_HEIGHT + b.h * 0.45;
      if (b.y <= minY) {
        const impactSpd = Math.abs(b.vy);
        b.y = minY;
        b.vy = -b.vy * 0.22;
        b.vx *= 0.72;
        b.vz *= 0.72;
        if (impactSpd > 13) {
          b.hp -= impactSpd * 3.8;
          if (b.hp <= 0) {
            this.destroyBlock(b, b.x, b.y - 1, b.z, true);
            if (b.explosive) {
              const p = b.material === 'fuel_tank' ? 32 : 22;
              this.applyExplosion(b.x, b.y, b.z, p, 145, true, true);
            }
          }
        }
        if (Math.hypot(b.vx, b.vy, b.vz) < 1.2) {
          b.falling = false;
          b.vx = b.vy = b.vz = 0;
        }
      }
    }

    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i]!;
      d.life += dt;
      if (d.life >= d.maxLife) {
        this.group.remove(d.mesh);
        this.debris.splice(i, 1);
        continue;
      }
      d.vy -= 42 * dt;
      d.mesh.position.x += d.vx * dt;
      d.mesh.position.y += d.vy * dt;
      d.mesh.position.z += d.vz * dt;
      d.mesh.rotation.x += d.rx * dt;
      d.mesh.rotation.y += d.ry * dt;
      d.mesh.rotation.z += d.rz * dt;
      if (d.mesh.position.y < BASE_PLATEAU_HEIGHT + 0.5) {
        d.mesh.position.y = BASE_PLATEAU_HEIGHT + 0.5;
        d.vy = Math.abs(d.vy) * 0.35;
        d.vx *= 0.78;
        d.vz *= 0.78;
      }
      const fade = 1 - d.life / d.maxLife;
      d.mesh.scale.multiplyScalar(fade > 0.2 ? 1 : 0.92);
    }

    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i]!;
      ex.age += dt;
      if (ex.age >= ex.duration) {
        this.group.remove(ex.fireball);
        this.group.remove(ex.ring);
        (ex.fireball.material as THREE.Material).dispose();
        (ex.ring.material as THREE.Material).dispose();
        this.explosions.splice(i, 1);
        continue;
      }
      const t = ex.age / ex.duration;
      const fireScale = 2.5 + Math.sin(t * Math.PI) * ex.maxRadius * 0.85;
      ex.fireball.scale.setScalar(fireScale);
      const fm = ex.fireball.material as THREE.MeshBasicMaterial;
      fm.opacity = (1 - t) * 0.94;
      fm.color.setHex(t < 0.28 ? 0xfef08a : t < 0.62 ? 0xf97316 : 0x57534e);

      const ringScale = 1 + t * ex.maxRadius * 1.48;
      ex.ring.scale.setScalar(ringScale);
      (ex.ring.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.76;
    }

    for (let i = this.smokes.length - 1; i >= 0; i--) {
      const sm = this.smokes[i]!;
      sm.age += dt;
      if (sm.age >= sm.maxAge) {
        this.group.remove(sm.sprite);
        (sm.sprite.material as THREE.Material).dispose();
        this.smokes.splice(i, 1);
        continue;
      }
      const t = sm.age / sm.maxAge;
      sm.sprite.position.y += sm.vy * dt;
      sm.sprite.position.x += dt * 3.2; // wind drift
      const s = sm.startScale * (1 + t * 2.2);
      sm.sprite.scale.set(s, s, 1);
      (sm.sprite.material as THREE.SpriteMaterial).opacity = (1 - t) * 0.68;
    }

    if (this.blastLightTimer > 0) {
      this.blastLightTimer = Math.max(0, this.blastLightTimer - dt);
      this.blastLight.intensity = (this.blastLightTimer / 0.32) * 38;
    }
  }

  public clear(): void {
    for (const b of this.blocks) {
      this.group.remove(b.mesh);
      b.mesh.geometry.dispose();
    }
    this.blocks = [];
    while (this.cityDecalsGroup.children.length > 0) {
      const c = this.cityDecalsGroup.children.pop()!;
      if (c instanceof THREE.Mesh) c.geometry.dispose();
    }
    for (const d of this.debris) {
      this.group.remove(d.mesh);
    }
    this.debris = [];
    for (const ex of this.explosions) {
      this.group.remove(ex.fireball);
      this.group.remove(ex.ring);
      (ex.fireball.material as THREE.Material).dispose();
      (ex.ring.material as THREE.Material).dispose();
    }
    this.explosions = [];
    for (const sm of this.smokes) {
      this.group.remove(sm.sprite);
      (sm.sprite.material as THREE.Material).dispose();
    }
    this.smokes = [];
    this.totalInitialBlocks = 0;
    this.destroyedBlocks = 0;
    this.coresTotal = 0;
    this.coresDestroyed = 0;
    this.directScore = 0;
    this.chainBonusScore = 0;
    this.blastLight.intensity = 0;
    this.blastLightTimer = 0;
  }

  public dispose(): void {
    this.clear();
    this.debrisGeo.dispose();
    this.fireGeo.dispose();
    this.ringGeo.dispose();
    if (this.group.parent) this.group.parent.remove(this.group);
    if (this.cityDecalsGroup.parent) this.cityDecalsGroup.parent.remove(this.cityDecalsGroup);
    if (this.blastLight.parent) this.blastLight.parent.remove(this.blastLight);
  }
}
