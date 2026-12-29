import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  BlockMaterialKind,
  CityBlockSpec,
  CityMapBlueprint,
  MapId,
} from '../types';
import {
  buildCityBlueprint,
  calculateDamagePercentage,
  computeBlastImpulse,
} from './cityMaps';
import type { ProceduralTextureBundle } from '../textures/proceduralTextures';

let rapierInitPromise: Promise<void> | null = null;

export function ensureRapierInitialized(): Promise<void> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init();
  }
  return rapierInitPromise;
}

export interface RaycastHitInfo {
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
  body: RAPIER.RigidBody | null;
  blockIndex: number | null;
  material: BlockMaterialKind | null;
}

export interface CollapseImpactEvent {
  position: THREE.Vector3;
  material: BlockMaterialKind;
  energy: number;
}

interface BlockRuntime {
  spec: CityBlockSpec;
  body: RAPIER.RigidBody;
  colliderHandle: number;
  instanceIndex: number;
  displaced: boolean;
  explosiveTriggered: boolean;
}

const MATERIAL_KINDS: BlockMaterialKind[] = [
  'concrete',
  'pillar',
  'glass',
  'steel',
  'explosive',
];

export class DestructibleCity {
  public readonly group = new THREE.Group();
  public world!: RAPIER.World;
  public blueprint!: CityMapBlueprint;

  private readonly parentScene: THREE.Scene;
  private readonly textures: ProceduralTextureBundle;
  private readonly unitBoxGeo: THREE.BoxGeometry;
  private readonly materials: Record<BlockMaterialKind, THREE.MeshStandardMaterial>;
  private readonly instancedMeshes: Partial<Record<BlockMaterialKind, THREE.InstancedMesh>> = {};

  private blocks: BlockRuntime[] = [];
  private bodyHandleToIndex = new Map<number, number>();
  private colliderHandleToIndex = new Map<number, number>();

  private displacedCount = 0;
  private activeAwakeCount = 0;
  private shadowCastingEnabled = true;

  // Scratch objects (zero-GC per frame)
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _scale = new THREE.Vector3();
  private readonly _mat4 = new THREE.Matrix4();
  private readonly _color = new THREE.Color();

  constructor(
    scene: THREE.Scene,
    textures: ProceduralTextureBundle,
    shadowsEnabled: boolean,
  ) {
    this.parentScene = scene;
    this.textures = textures;
    this.shadowCastingEnabled = shadowsEnabled;
    this.group.name = 'DestructibleCityGroup';
    this.parentScene.add(this.group);

    // 2x2x2 cube so scale = halfExtents aligns 1:1 with Rapier ColliderDesc.cuboid(hx, hy, hz)
    this.unitBoxGeo = new THREE.BoxGeometry(2, 2, 2);

    this.materials = {
      concrete: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.textures.concreteMap,
        bumpMap: this.textures.concreteBump,
        bumpScale: 0.045,
        roughness: 0.86,
        metalness: 0.04,
      }),
      pillar: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.textures.pillarMap,
        bumpMap: this.textures.concreteBump,
        bumpScale: 0.035,
        roughness: 0.78,
        metalness: 0.08,
      }),
      glass: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.textures.glassMap,
        roughness: 0.14,
        metalness: 0.35,
        transparent: true,
        opacity: 0.82,
      }),
      steel: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.textures.steelMap,
        roughness: 0.42,
        metalness: 0.68,
      }),
      explosive: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.textures.explosiveMap,
        roughness: 0.48,
        metalness: 0.32,
      }),
    };
  }

  public setShadowsEnabled(enabled: boolean): void {
    this.shadowCastingEnabled = enabled;
    for (const kind of MATERIAL_KINDS) {
      const mesh = this.instancedMeshes[kind];
      if (mesh) {
        mesh.castShadow = enabled && kind !== 'glass';
        mesh.receiveShadow = enabled;
      }
    }
  }

  public async build(mapId: MapId): Promise<void> {
    await ensureRapierInitialized();
    this.clearPhysicsAndMeshes();

    this.blueprint = buildCityBlueprint(mapId);
    this.world = new RAPIER.World({ x: 0, y: -15.5, z: 0 });

    // Fixed ground slab collider (top surface strictly at y = 0)
    const groundBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(180, 0.5, 180)
        .setTranslation(0, -0.5, 0)
        .setFriction(0.92)
        .setRestitution(0.05),
      groundBody,
    );

    // Count instances per material
    const counts: Record<BlockMaterialKind, number> = {
      concrete: 0,
      pillar: 0,
      glass: 0,
      steel: 0,
      explosive: 0,
    };
    for (const spec of this.blueprint.blocks) {
      counts[spec.material]++;
    }

    // Create grouped InstancedMeshes
    const cursors: Record<BlockMaterialKind, number> = {
      concrete: 0,
      pillar: 0,
      glass: 0,
      steel: 0,
      explosive: 0,
    };

    for (const kind of MATERIAL_KINDS) {
      const count = counts[kind];
      if (count <= 0) continue;
      const mesh = new THREE.InstancedMesh(this.unitBoxGeo, this.materials[kind], count);
      mesh.name = `CityBlocks_${kind}`;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = this.shadowCastingEnabled && kind !== 'glass';
      mesh.receiveShadow = this.shadowCastingEnabled;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.instancedMeshes[kind] = mesh;
    }

    // Populate Sleeping Rigid Bodies & initial transforms
    for (let i = 0; i < this.blueprint.blocks.length; i++) {
      const spec = this.blueprint.blocks[i];
      const [px, py, pz] = spec.position;
      const [hx, hy, hz] = spec.halfExtents;

      const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(px, py, pz)
        .setCanSleep(true)
        .setSleeping(true)
        .setLinearDamping(0.08)
        .setAngularDamping(0.12);
      const body = this.world.createRigidBody(bodyDesc);

      const collider = this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(hx, hy, hz)
          .setDensity(spec.density)
          .setFriction(spec.friction)
          .setRestitution(spec.restitution),
        body,
      );

      // Put intact tower pieces to sleep immediately so idle buildings cost ~0 CPU
      body.sleep();

      const instIdx = cursors[spec.material]++;
      const mesh = this.instancedMeshes[spec.material]!;

      this._pos.set(px, py, pz);
      this._quat.identity();
      this._scale.set(hx, hy, hz);
      this._mat4.compose(this._pos, this._quat, this._scale);
      mesh.setMatrixAt(instIdx, this._mat4);

      this._color.setHex(spec.tintHex);
      mesh.setColorAt(instIdx, this._color);

      this.blocks.push({
        spec,
        body,
        colliderHandle: collider.handle,
        instanceIndex: instIdx,
        displaced: false,
        explosiveTriggered: false,
      });
      this.bodyHandleToIndex.set(body.handle, i);
      this.colliderHandleToIndex.set(collider.handle, i);
    }

    for (const kind of MATERIAL_KINDS) {
      const mesh = this.instancedMeshes[kind];
      if (mesh) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }

    this.displacedCount = 0;
    this.activeAwakeCount = 0;

    // Flush broadphase & modified colliders with zero gravity so no block drifts, then lock asleep
    this.world.gravity = { x: 0, y: 0, z: 0 };
    this.world.timestep = 1 / 60;
    this.world.step();
    for (const rt of this.blocks) {
      rt.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      rt.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
      rt.body.sleep();
    }
    this.world.gravity = { x: 0, y: -15.5, z: 0 };
  }

  public step(
    dt: number,
    onCollapseImpact?: (evt: CollapseImpactEvent) => void,
    onSecondaryExplosion?: (origin: THREE.Vector3) => void,
  ): void {
    if (!this.world) return;

    this.world.timestep = dt;
    this.world.step();

    let awake = 0;
    const dirtyKinds = new Set<BlockMaterialKind>();
    const pendingSecondary: THREE.Vector3[] = [];

    this.world.forEachActiveRigidBody((body) => {
      const idx = this.bodyHandleToIndex.get(body.handle);
      if (idx === undefined) return;
      awake++;

      const rt = this.blocks[idx];
      const tr = body.translation();
      const rot = body.rotation();

      this._pos.set(tr.x, tr.y, tr.z);
      this._quat.set(rot.x, rot.y, rot.z, rot.w);
      this._scale.set(
        rt.spec.halfExtents[0],
        rt.spec.halfExtents[1],
        rt.spec.halfExtents[2],
      );
      this._mat4.compose(this._pos, this._quat, this._scale);

      const mesh = this.instancedMeshes[rt.spec.material];
      if (mesh) {
        mesh.setMatrixAt(rt.instanceIndex, this._mat4);
        dirtyKinds.add(rt.spec.material);
      }

      const dx = tr.x - rt.spec.position[0];
      const dy = tr.y - rt.spec.position[1];
      const dz = tr.z - rt.spec.position[2];
      const distSq = dx * dx + dy * dy + dz * dz;

      if (!rt.displaced && (distSq > 1.45 || tr.y < rt.spec.position[1] - 0.85)) {
        rt.displaced = true;
        this.displacedCount++;

        if (onCollapseImpact) {
          const vel = body.linvel();
          const spd = Math.hypot(vel.x, vel.y, vel.z);
          onCollapseImpact({
            position: this._pos.clone(),
            material: rt.spec.material,
            energy: Math.min(1, spd / 12 + 0.35),
          });
        }
      }

      if (rt.spec.material === 'explosive' && !rt.explosiveTriggered) {
        const vel = body.linvel();
        const spd = Math.hypot(vel.x, vel.y, vel.z);
        if (spd > 4.2 || distSq > 1.2) {
          rt.explosiveTriggered = true;
          pendingSecondary.push(new THREE.Vector3(tr.x, tr.y, tr.z));
        }
      }
    });

    this.activeAwakeCount = awake;

    for (const kind of dirtyKinds) {
      const mesh = this.instancedMeshes[kind];
      if (mesh) {
        mesh.instanceMatrix.needsUpdate = true;
      }
    }

    if (onSecondaryExplosion && pendingSecondary.length > 0) {
      for (const pos of pendingSecondary) {
        onSecondaryExplosion(pos);
      }
    }
  }

  public applyRadialExplosion(
    origin: THREE.Vector3,
    radius: number,
    strength: number,
  ): { affected: number; shatteredGlass: number } {
    if (!this.world) return { affected: 0, shatteredGlass: 0 };

    const ox = origin.x;
    const oy = origin.y;
    const oz = origin.z;
    let affected = 0;
    let shatteredGlass = 0;

    // Wake nearby bodies slightly wider than primary impulse radius so upper floors settle naturally
    const wakeRadiusSq = (radius * 1.42) * (radius * 1.42);

    for (let i = 0; i < this.blocks.length; i++) {
      const rt = this.blocks[i];
      const tr = rt.body.translation();
      const dx = tr.x - ox;
      const dy = tr.y - oy;
      const dz = tr.z - oz;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq > wakeRadiusSq) continue;
      rt.body.wakeUp();

      const res = computeBlastImpulse(
        [ox, oy, oz],
        radius,
        strength,
        [tr.x, tr.y, tr.z],
        rt.body.mass(),
      );

      if (res.wake) {
        affected++;
        rt.body.applyImpulse(
          { x: res.impulseX, y: res.impulseY, z: res.impulseZ },
          true,
        );
        // Add realistic rotational tumble torque impulse
        const torqueScale = res.falloff * 14;
        rt.body.applyTorqueImpulse(
          {
            x: (Math.sin(i * 3.1) - 0.5) * torqueScale,
            y: (Math.cos(i * 5.7) - 0.5) * torqueScale,
            z: (Math.sin(i * 7.3) - 0.5) * torqueScale,
          },
          true,
        );

        if (rt.spec.material === 'glass') {
          shatteredGlass++;
        }
        if (rt.spec.material === 'explosive' && res.falloff > 0.2 && !rt.explosiveTriggered) {
          rt.explosiveTriggered = true;
        }
      }
    }

    return { affected, shatteredGlass };
  }

  public raycast(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxDistance: number,
  ): RaycastHitInfo | null {
    if (!this.world) return null;
    const ray = new RAPIER.Ray(
      { x: origin.x, y: origin.y, z: origin.z },
      { x: direction.x, y: direction.y, z: direction.z },
    );
    const hit = this.world.castRayAndGetNormal(ray, maxDistance, true);
    if (!hit) return null;

    const p = ray.pointAt(hit.timeOfImpact);
    const collider = hit.collider;
    const parentBody = collider.parent();
    const blockIdx = this.colliderHandleToIndex.get(collider.handle) ?? null;
    const material = blockIdx !== null ? this.blocks[blockIdx].spec.material : null;

    return {
      point: new THREE.Vector3(p.x, p.y, p.z),
      normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z),
      distance: hit.timeOfImpact,
      body: parentBody,
      blockIndex: blockIdx,
      material,
    };
  }

  public getBodyTransform(
    bodyHandle: number,
    outPos: THREE.Vector3,
    outQuat: THREE.Quaternion,
  ): boolean {
    const idx = this.bodyHandleToIndex.get(bodyHandle);
    if (idx === undefined) return false;
    const body = this.blocks[idx].body;
    const tr = body.translation();
    const rot = body.rotation();
    outPos.set(tr.x, tr.y, tr.z);
    outQuat.set(rot.x, rot.y, rot.z, rot.w);
    return true;
  }

  public getDamagePercentage(): number {
    return calculateDamagePercentage(this.displacedCount, this.blocks.length);
  }

  public getDisplacedCount(): number {
    return this.displacedCount;
  }

  public getTotalCount(): number {
    return this.blocks.length;
  }

  public getActiveAwakeCount(): number {
    return this.activeAwakeCount;
  }

  private clearPhysicsAndMeshes(): void {
    for (const kind of MATERIAL_KINDS) {
      const mesh = this.instancedMeshes[kind];
      if (mesh) {
        this.group.remove(mesh);
        mesh.dispose();
        delete this.instancedMeshes[kind];
      }
    }
    this.blocks = [];
    this.bodyHandleToIndex.clear();
    this.colliderHandleToIndex.clear();
    this.displacedCount = 0;
    this.activeAwakeCount = 0;

    if (this.world) {
      this.world.free();
    }
  }

  public dispose(): void {
    this.clearPhysicsAndMeshes();
    this.parentScene.remove(this.group);
    this.unitBoxGeo.dispose();
    for (const kind of MATERIAL_KINDS) {
      this.materials[kind].dispose();
    }
  }
}
