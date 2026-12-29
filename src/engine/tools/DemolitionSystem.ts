import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { DestructibleCity, RaycastHitInfo } from '../world/DestructibleCity';
import { SoundEngine } from '../audio/SoundEngine';
import type { ProceduralTextureBundle } from '../textures/proceduralTextures';

interface RocketEntity {
  active: boolean;
  mesh: THREE.Group;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
}

interface AirstrikeBombEntity {
  active: boolean;
  mesh: THREE.Group;
  markerMesh: THREE.Mesh;
  pos: THREE.Vector3;
  targetPos: THREE.Vector3;
  vy: number;
}

interface C4ChargeEntity {
  mesh: THREE.Group;
  bodyHandle: number | null;
  localPos: THREE.Vector3;
  worldPos: THREE.Vector3;
  worldQuat: THREE.Quaternion;
  blinkPhase: number;
}

interface SmokeParticleSlot {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  sizeStart: number;
  sizeEnd: number;
  colorStart: THREE.Color;
  colorEnd: THREE.Color;
  gravityScale: number;
}

interface DebrisChunkSlot {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  angVel: THREE.Vector3;
  age: number;
  life: number;
  scale: number;
}

const MAX_SMOKE = 260;
const MAX_DEBRIS = 96;
const MAX_CRATERS = 26;
const MAX_ROCKETS = 10;
const MAX_BOMBS = 4;

export interface BlastFeedback {
  trauma: number;
  exposureFlash: number;
  hitstopSec: number;
}

export class DemolitionSystem {
  public readonly group = new THREE.Group();

  private readonly city: DestructibleCity;
  private readonly sound: SoundEngine;
  private readonly textures: ProceduralTextureBundle;

  // Soft volumetric-style smoke/fireball billboard points (zero-GC buffer)
  private readonly smokePoints: THREE.Points;
  private readonly smokeGeo: THREE.BufferGeometry;
  private readonly smokeMat: THREE.ShaderMaterial;
  private readonly smokePositions = new Float32Array(MAX_SMOKE * 3);
  private readonly smokeColors = new Float32Array(MAX_SMOKE * 3);
  private readonly smokeSizes = new Float32Array(MAX_SMOKE);
  private readonly smokeAlphas = new Float32Array(MAX_SMOKE);
  private readonly smokeSlots: SmokeParticleSlot[] = [];
  private smokeCursor = 0;

  // Flying concrete/ember debris chunks (InstancedMesh zero-GC pool)
  private readonly debrisMesh: THREE.InstancedMesh;
  private readonly debrisGeo: THREE.BoxGeometry;
  private readonly debrisMat: THREE.MeshStandardMaterial;
  private readonly debrisSlots: DebrisChunkSlot[] = [];
  private debrisCursor = 0;

  // Pooled ground blast decals
  private readonly craterGeo: THREE.PlaneGeometry;
  private readonly craterMat: THREE.MeshBasicMaterial;
  private readonly craters: THREE.Mesh[] = [];
  private craterCursor = 0;

  // Projectiles & bombs
  private readonly rockets: RocketEntity[] = [];
  private readonly bombs: AirstrikeBombEntity[] = [];
  private readonly rocketGeo: THREE.CylinderGeometry;
  private readonly rocketTipGeo: THREE.ConeGeometry;
  private readonly rocketBodyMat: THREE.MeshStandardMaterial;
  private readonly rocketGlowMat: THREE.MeshBasicMaterial;

  // Remote C4 charges
  private readonly c4Charges: C4ChargeEntity[] = [];
  private readonly c4BoxGeo: THREE.BoxGeometry;
  private readonly c4LedGeo: THREE.SphereGeometry;
  private readonly c4BodyMat: THREE.MeshStandardMaterial;
  private readonly c4LedMat: THREE.MeshBasicMaterial;

  // Grapple Winch (Rapier ImpulseJoint)
  private grappleAnchorBody: RAPIER.RigidBody | null = null;
  private grappleJoint: RAPIER.ImpulseJoint | null = null;
  private grappleTargetBodyHandle: number | null = null;
  private grappleTargetLocalAnchor = new THREE.Vector3();
  private grappleRestLength = 0;
  private grappleReeling = false;
  private readonly grappleLineGeo: THREE.BufferGeometry;
  private readonly grappleLineMat: THREE.LineBasicMaterial;
  private readonly grappleLine: THREE.Line;

  // Strike target ground ring indicator
  private readonly strikePreviewMesh: THREE.Mesh;

  // Scratch vectors (zero-GC per tick)
  private readonly _v1 = new THREE.Vector3();
  private readonly _v2 = new THREE.Vector3();
  private readonly _v3 = new THREE.Vector3();
  private readonly _q1 = new THREE.Quaternion();
  private readonly _s1 = new THREE.Vector3();
  private readonly _m1 = new THREE.Matrix4();
  private readonly _c1 = new THREE.Color();

  private shotsFired = 0;

  constructor(
    scene: THREE.Scene,
    city: DestructibleCity,
    sound: SoundEngine,
    textures: ProceduralTextureBundle,
  ) {
    this.city = city;
    this.sound = sound;
    this.textures = textures;
    this.group.name = 'DemolitionFXGroup';
    scene.add(this.group);

    // 1. Pooled Soft Smoke & Fireball Points
    this.smokeGeo = new THREE.BufferGeometry();
    this.smokeGeo.setAttribute('position', new THREE.BufferAttribute(this.smokePositions, 3));
    this.smokeGeo.setAttribute('aColor', new THREE.BufferAttribute(this.smokeColors, 3));
    this.smokeGeo.setAttribute('aSize', new THREE.BufferAttribute(this.smokeSizes, 1));
    this.smokeGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.smokeAlphas, 1));

    this.smokeMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: this.textures.smokePuffMap },
        uScale: { value: 520.0 },
      },
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute vec3 aColor;
        attribute float aAlpha;
        uniform float uScale;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          if (aSize <= 0.001) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            gl_PointSize = 0.0;
            return;
          }
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          gl_PointSize = clamp((aSize * uScale) / max(-mvPosition.z, 1.2), 1.0, 180.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float alpha = tex.a * vAlpha;
          if (alpha < 0.02) discard;
          gl_FragColor = vec4(vColor * tex.rgb, alpha);
        }
      `,
    });

    this.smokePoints = new THREE.Points(this.smokeGeo, this.smokeMat);
    this.smokePoints.frustumCulled = false;
    this.smokePoints.renderOrder = 5;
    this.group.add(this.smokePoints);

    for (let i = 0; i < MAX_SMOKE; i++) {
      this.smokeSlots.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        life: 1,
        sizeStart: 1,
        sizeEnd: 2,
        colorStart: new THREE.Color(0xffaa44),
        colorEnd: new THREE.Color(0x333333),
        gravityScale: 0,
      });
    }

    // 2. Pooled Solid Debris Chunks
    this.debrisGeo = new THREE.BoxGeometry(0.36, 0.24, 0.3);
    this.debrisMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0.12,
    });
    this.debrisMesh = new THREE.InstancedMesh(this.debrisGeo, this.debrisMat, MAX_DEBRIS);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.group.add(this.debrisMesh);

    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    const white = new THREE.Color(0xffffff);
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debrisSlots.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        angVel: new THREE.Vector3(),
        age: 0,
        life: 1.5,
        scale: 1,
      });
      this.debrisMesh.setMatrixAt(i, zeroMat);
      this.debrisMesh.setColorAt(i, white);
    }

    // 3. Ground Scorched Craters
    this.craterGeo = new THREE.PlaneGeometry(1, 1);
    this.craterGeo.rotateX(-Math.PI * 0.5);
    this.craterMat = new THREE.MeshBasicMaterial({
      map: this.textures.craterDecalMap,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    for (let i = 0; i < MAX_CRATERS; i++) {
      const m = new THREE.Mesh(this.craterGeo, this.craterMat);
      m.visible = false;
      this.group.add(m);
      this.craters.push(m);
    }

    // 4. Pooled Rockets & Bunker-Buster Bombs
    this.rocketGeo = new THREE.CylinderGeometry(0.11, 0.12, 1.05, 8);
    this.rocketGeo.rotateX(Math.PI * 0.5);
    this.rocketTipGeo = new THREE.ConeGeometry(0.13, 0.34, 8);
    this.rocketTipGeo.rotateX(Math.PI * 0.5);
    this.rocketBodyMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.4,
      metalness: 0.75,
    });
    this.rocketGlowMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 1.25, 0.32),
    });

    for (let i = 0; i < MAX_ROCKETS; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(this.rocketGeo, this.rocketBodyMat);
      const tip = new THREE.Mesh(this.rocketTipGeo, this.rocketBodyMat);
      tip.position.z = -0.68;
      const nozzle = new THREE.Mesh(
        new THREE.SphereGeometry(0.13, 6, 6),
        this.rocketGlowMat,
      );
      nozzle.position.z = 0.56;
      g.add(body, tip, nozzle);
      g.visible = false;
      this.group.add(g);
      this.rockets.push({
        active: false,
        mesh: g,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
      });
    }

    const bombGeo = new THREE.CylinderGeometry(0.32, 0.38, 2.2, 10);
    const markerGeo = new THREE.RingGeometry(1.4, 2.1, 24);
    markerGeo.rotateX(-Math.PI * 0.5);
    const markerMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.2, 0.45, 0.2),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
    });

    for (let i = 0; i < MAX_BOMBS; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(bombGeo, this.rocketBodyMat);
      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.35, 8, 8), this.rocketGlowMat);
      glow.position.y = 1.2;
      g.add(body, glow);
      g.visible = false;
      const markerMesh = new THREE.Mesh(markerGeo, markerMat);
      markerMesh.visible = false;
      this.group.add(g, markerMesh);
      this.bombs.push({
        active: false,
        mesh: g,
        markerMesh,
        pos: new THREE.Vector3(),
        targetPos: new THREE.Vector3(),
        vy: -55,
      });
    }

    // 5. Remote C4 Charge Assets
    this.c4BoxGeo = new THREE.BoxGeometry(0.42, 0.28, 0.16);
    this.c4LedGeo = new THREE.SphereGeometry(0.06, 6, 6);
    this.c4BodyMat = new THREE.MeshStandardMaterial({
      color: 0x3f4736,
      roughness: 0.65,
      metalness: 0.25,
    });
    this.c4LedMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.6, 0.25, 0.2),
    });

    // 6. Grapple Winch Cable Visual
    this.grappleLineGeo = new THREE.BufferGeometry();
    const linePositions = new Float32Array(6);
    this.grappleLineGeo.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
    this.grappleLineMat = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
    });
    this.grappleLine = new THREE.Line(this.grappleLineGeo, this.grappleLineMat);
    this.grappleLine.visible = false;
    this.grappleLine.frustumCulled = false;
    this.group.add(this.grappleLine);

    // 7. Airstrike Targeting Ring Preview
    this.strikePreviewMesh = new THREE.Mesh(markerGeo, markerMat);
    this.strikePreviewMesh.visible = false;
    this.group.add(this.strikePreviewMesh);
  }

  public fireRocket(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const slot = this.rockets.find((r) => !r.active);
    if (!slot) return;

    slot.active = true;
    slot.age = 0;
    slot.pos.copy(origin);
    slot.vel.copy(dir).normalize().multiplyScalar(82);
    slot.mesh.position.copy(slot.pos);
    slot.mesh.lookAt(this._v1.copy(slot.pos).add(slot.vel));
    slot.mesh.visible = true;

    this.shotsFired++;
    this.sound.playRocketLaunch();

    // Subtle crisp spark flash safely forward of camera
    this.spawnSmokeBurst(origin, 3, 2.5, 0xffcc66, 0x94a3b8, 0.45, 0.16, 0);
  }

  public plantC4(hit: RaycastHitInfo): boolean {
    if (!hit.point) return false;
    const g = new THREE.Group();
    const box = new THREE.Mesh(this.c4BoxGeo, this.c4BodyMat);
    const led = new THREE.Mesh(this.c4LedGeo, this.c4LedMat);
    led.position.set(0.11, 0.06, 0.09);
    g.add(box, led);

    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 0, 1),
      hit.normal.clone().normalize(),
    );
    const worldPos = hit.point.clone().addScaledVector(hit.normal, 0.09);
    g.position.copy(worldPos);
    g.quaternion.copy(quat);
    this.group.add(g);

    const localPos = new THREE.Vector3();
    let bodyHandle: number | null = null;
    if (hit.body && hit.blockIndex !== null) {
      bodyHandle = hit.body.handle;
      const bPos = new THREE.Vector3();
      const bQuat = new THREE.Quaternion();
      this.city.getBodyTransform(bodyHandle, bPos, bQuat);
      localPos.copy(worldPos).sub(bPos).applyQuaternion(bQuat.invert());
    }

    this.c4Charges.push({
      mesh: g,
      bodyHandle,
      localPos,
      worldPos,
      worldQuat: quat,
      blinkPhase: 0,
    });

    this.shotsFired++;
    this.sound.playC4Plant();
    return true;
  }

  public detonateAllC4(): BlastFeedback | null {
    if (this.c4Charges.length === 0) return null;

    const maxFeedback: BlastFeedback = { trauma: 0, exposureFlash: 0, hitstopSec: 0 };
    const positions = this.c4Charges.map((c) => c.worldPos.clone());

    for (const c of this.c4Charges) {
      this.group.remove(c.mesh);
    }
    this.c4Charges.length = 0;

    for (const pos of positions) {
      const fb = this.triggerExplosion(pos, 13.0, 96, 1.35);
      maxFeedback.trauma = Math.max(maxFeedback.trauma, fb.trauma);
      maxFeedback.exposureFlash = Math.max(maxFeedback.exposureFlash, fb.exposureFlash);
      maxFeedback.hitstopSec = Math.max(maxFeedback.hitstopSec, fb.hitstopSec);
    }

    return maxFeedback;
  }

  public attachGrapple(playerPos: THREE.Vector3, hit: RaycastHitInfo): boolean {
    this.releaseGrapple();
    if (!hit.body || !this.city.world) return false;

    hit.body.wakeUp();
    const tr = hit.body.translation();
    const rot = hit.body.rotation();
    const bodyQuat = new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w);
    const localAnchor = hit.point
      .clone()
      .sub(new THREE.Vector3(tr.x, tr.y, tr.z))
      .applyQuaternion(bodyQuat.clone().invert());

    const anchorDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
      playerPos.x,
      playerPos.y - 0.35,
      playerPos.z,
    );
    this.grappleAnchorBody = this.city.world.createRigidBody(anchorDesc);

    const dist = Math.max(2.5, playerPos.distanceTo(hit.point));
    this.grappleRestLength = dist;
    this.grappleTargetBodyHandle = hit.body.handle;
    this.grappleTargetLocalAnchor.copy(localAnchor);

    const jointParams = RAPIER.JointData.spring(
      this.grappleRestLength,
      140.0,
      12.0,
      { x: 0, y: 0, z: 0 },
      { x: localAnchor.x, y: localAnchor.y, z: localAnchor.z },
    );
    this.grappleJoint = this.city.world.createImpulseJoint(
      jointParams,
      this.grappleAnchorBody,
      hit.body,
      true,
    );

    this.grappleLine.visible = true;
    this.shotsFired++;
    this.sound.playGrappleLatch();
    return true;
  }

  public setGrappleReeling(reeling: boolean): void {
    this.grappleReeling = reeling;
  }

  public releaseGrapple(): void {
    if (this.city.world) {
      if (this.grappleJoint) {
        try {
          this.city.world.removeImpulseJoint(this.grappleJoint, true);
        } catch {
          // Ignore if world already freed
        }
      }
      if (this.grappleAnchorBody) {
        try {
          this.city.world.removeRigidBody(this.grappleAnchorBody);
        } catch {
          // Ignore if world already freed
        }
      }
    }
    this.grappleJoint = null;
    this.grappleAnchorBody = null;
    this.grappleTargetBodyHandle = null;
    this.grappleReeling = false;
    this.grappleLine.visible = false;
  }

  public callBunkerBuster(targetPoint: THREE.Vector3): boolean {
    const slot = this.bombs.find((b) => !b.active);
    if (!slot) return false;

    slot.active = true;
    slot.targetPos.copy(targetPoint);
    slot.pos.set(targetPoint.x, Math.max(82, targetPoint.y + 72), targetPoint.z);
    slot.vy = -72;
    slot.mesh.position.copy(slot.pos);
    slot.mesh.visible = true;
    slot.markerMesh.position.set(targetPoint.x, targetPoint.y + 0.06, targetPoint.z);
    slot.markerMesh.visible = true;

    this.shotsFired++;
    this.sound.playAirstrikeWhistle();
    return true;
  }

  public updateStrikePreview(visible: boolean, hitPoint: THREE.Vector3 | null): void {
    if (!visible || !hitPoint) {
      this.strikePreviewMesh.visible = false;
      return;
    }
    this.strikePreviewMesh.visible = true;
    this.strikePreviewMesh.position.set(hitPoint.x, hitPoint.y + 0.08, hitPoint.z);
  }

  public triggerExplosion(
    origin: THREE.Vector3,
    radius: number,
    strength: number,
    soundScale = 1.0,
  ): BlastFeedback {
    const res = this.city.applyRadialExplosion(origin, radius, strength);
    this.sound.playExplosion(soundScale);
    if (res.shatteredGlass > 0) {
      this.sound.playGlassShatter();
    }

    // Layered HDR fireball + dark rising smoke + concrete/steel shrapnel chunks
    this.spawnSmokeBurst(origin, 12, 8, 0xffd27d, 0xff5a1f, 3.8, 0.45, -0.25);
    this.spawnSmokeBurst(origin, 14, 6, 0x787f8a, 0x262d38, 4.6, 1.55, -0.35);
    this.spawnDebrisBurst(origin, 18, 22);

    if (origin.y < 6.0) {
      this.placeCraterDecal(origin.x, origin.z, radius * 0.85);
    }

    return {
      trauma: Math.min(1, 0.45 + soundScale * 0.35),
      exposureFlash: Math.min(1, 0.35 * soundScale),
      hitstopSec: 0.035,
    };
  }

  public update(
    dt: number,
    playerWinchPos: THREE.Vector3,
    onFeedback: (fb: BlastFeedback) => void,
  ): void {
    // 1. Update Rockets
    for (const r of this.rockets) {
      if (!r.active) continue;
      r.age += dt;
      const stepDist = r.vel.length() * dt;
      this._v1.copy(r.vel).normalize();
      const hit = this.city.raycast(r.pos, this._v1, stepDist + 0.45);
      const nextY = r.pos.y + r.vel.y * dt;

      if (hit || nextY <= 0.1 || r.age > 4.5) {
        const impactPos = hit
          ? hit.point
          : nextY <= 0.1
            ? new THREE.Vector3(r.pos.x, 0.2, r.pos.z)
            : r.pos.clone();
        r.active = false;
        r.mesh.visible = false;
        const fb = this.triggerExplosion(impactPos, 12.2, 85, 1.0);
        onFeedback(fb);
      } else {
        r.pos.addScaledVector(r.vel, dt);
        r.mesh.position.copy(r.pos);
        this.spawnSingleSmoke(
          r.pos,
          this._v2.set((Math.random() - 0.5) * 1.2, 0.8 + Math.random(), (Math.random() - 0.5) * 1.2),
          0xffcc66,
          0x64748b,
          0.95,
          0.42,
          -0.08,
        );
      }
    }

    // 2. Update Bunker-Buster Bombs
    for (const b of this.bombs) {
      if (!b.active) continue;
      b.pos.y += b.vy * dt;
      b.mesh.position.copy(b.pos);

      this.spawnSingleSmoke(
        this._v1.set(b.pos.x, b.pos.y + 1.3, b.pos.z),
        this._v2.set((Math.random() - 0.5) * 1.5, 2.2, (Math.random() - 0.5) * 1.5),
        0xffe49c,
        0x475569,
        1.6,
        0.5,
        -0.1,
      );

      if (b.pos.y <= b.targetPos.y + 0.6) {
        b.active = false;
        b.mesh.visible = false;
        b.markerMesh.visible = false;
        const fb = this.triggerExplosion(b.targetPos, 16.5, 138, 1.65);
        onFeedback(fb);
      }
    }

    // 3. Sync C4 Charges
    for (const c of this.c4Charges) {
      c.blinkPhase += dt * 7.5;
      if (c.bodyHandle !== null) {
        if (this.city.getBodyTransform(c.bodyHandle, this._v1, this._q1)) {
          c.worldPos.copy(c.localPos).applyQuaternion(this._q1).add(this._v1);
          c.mesh.position.copy(c.worldPos);
        }
      }
    }

    // 4. Update Grapple Winch
    if (this.grappleAnchorBody && this.grappleJoint && this.grappleTargetBodyHandle !== null) {
      this.grappleAnchorBody.setNextKinematicTranslation({
        x: playerWinchPos.x,
        y: playerWinchPos.y - 0.25,
        z: playerWinchPos.z,
      });

      if (this.grappleReeling && this.grappleRestLength > 2.2) {
        this.grappleRestLength = Math.max(2.2, this.grappleRestLength - 16 * dt);
        this.city.world.removeImpulseJoint(this.grappleJoint, true);
        const body = this.city.world.getRigidBody(this.grappleTargetBodyHandle);
        if (body) {
          body.wakeUp();
          const jointParams = RAPIER.JointData.spring(
            this.grappleRestLength,
            185.0,
            14.0,
            { x: 0, y: 0, z: 0 },
            {
              x: this.grappleTargetLocalAnchor.x,
              y: this.grappleTargetLocalAnchor.y,
              z: this.grappleTargetLocalAnchor.z,
            },
          );
          this.grappleJoint = this.city.world.createImpulseJoint(
            jointParams,
            this.grappleAnchorBody,
            body,
            true,
          );
        }
      }

      if (this.city.getBodyTransform(this.grappleTargetBodyHandle, this._v1, this._q1)) {
        this._v2
          .copy(this.grappleTargetLocalAnchor)
          .applyQuaternion(this._q1)
          .add(this._v1);
        const attr = this.grappleLineGeo.getAttribute('position') as THREE.BufferAttribute;
        attr.setXYZ(0, playerWinchPos.x, playerWinchPos.y - 0.25, playerWinchPos.z);
        attr.setXYZ(1, this._v2.x, this._v2.y, this._v2.z);
        attr.needsUpdate = true;
      }
    }

    // 5. Update Soft Smoke / Fireball Billboards
    let dirtySmoke = false;
    for (let i = 0; i < MAX_SMOKE; i++) {
      const p = this.smokeSlots[i];
      if (!p.active) continue;
      dirtySmoke = true;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        this.smokeSizes[i] = 0;
        this.smokeAlphas[i] = 0;
        continue;
      }

      p.vel.y -= 9.8 * p.gravityScale * dt;
      p.pos.addScaledVector(p.vel, dt);
      const t = p.age / p.life;
      const idx3 = i * 3;
      this.smokePositions[idx3] = p.pos.x;
      this.smokePositions[idx3 + 1] = p.pos.y;
      this.smokePositions[idx3 + 2] = p.pos.z;

      this._c1.copy(p.colorStart).lerp(p.colorEnd, t);
      this.smokeColors[idx3] = this._c1.r;
      this.smokeColors[idx3 + 1] = this._c1.g;
      this.smokeColors[idx3 + 2] = this._c1.b;

      this.smokeSizes[i] = p.sizeStart + (p.sizeEnd - p.sizeStart) * t;
      this.smokeAlphas[i] = (1 - t) * 0.85;
    }

    if (dirtySmoke) {
      (this.smokeGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.smokeGeo.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
      (this.smokeGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
      (this.smokeGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    }

    // 6. Update Flying Solid Debris Chunks
    let dirtyDebris = false;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const d = this.debrisSlots[i];
      if (!d.active) continue;
      dirtyDebris = true;
      d.age += dt;
      if (d.age >= d.life) {
        d.active = false;
        this._m1.makeScale(0, 0, 0);
        this.debrisMesh.setMatrixAt(i, this._m1);
        continue;
      }
      d.vel.y -= 18 * dt;
      d.pos.addScaledVector(d.vel, dt);
      if (d.pos.y < 0.12) {
        d.pos.y = 0.12;
        d.vel.y *= -0.35;
        d.vel.x *= 0.72;
        d.vel.z *= 0.72;
      }
      d.rot.x += d.angVel.x * dt;
      d.rot.y += d.angVel.y * dt;
      d.rot.z += d.angVel.z * dt;
      const shrink = 1 - Math.max(0, (d.age - d.life * 0.7) / (d.life * 0.3));
      const s = d.scale * shrink;
      this._q1.setFromEuler(d.rot);
      this._s1.set(s, s, s);
      this._m1.compose(d.pos, this._q1, this._s1);
      this.debrisMesh.setMatrixAt(i, this._m1);
    }
    if (dirtyDebris) {
      this.debrisMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public spawnCollapseDust(pos: THREE.Vector3): void {
    this.spawnSmokeBurst(pos, 3, 3.2, 0xcbd5e1, 0x64748b, 2.4, 0.9, -0.15);
  }

  public getC4Count(): number {
    return this.c4Charges.length;
  }

  public isGrappleActive(): boolean {
    return this.grappleJoint !== null;
  }

  public isGrappleReeling(): boolean {
    return this.grappleReeling;
  }

  public getShotsFired(): number {
    return this.shotsFired;
  }

  public reset(): void {
    this.releaseGrapple();
    for (const r of this.rockets) {
      r.active = false;
      r.mesh.visible = false;
    }
    for (const b of this.bombs) {
      b.active = false;
      b.mesh.visible = false;
      b.markerMesh.visible = false;
    }
    for (const c of this.c4Charges) {
      this.group.remove(c.mesh);
    }
    this.c4Charges.length = 0;

    for (const m of this.craters) {
      m.visible = false;
    }
    for (let i = 0; i < MAX_SMOKE; i++) {
      this.smokeSlots[i].active = false;
      this.smokeSizes[i] = 0;
      this.smokeAlphas[i] = 0;
    }
    (this.smokeGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (this.smokeGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;

    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debrisSlots[i].active = false;
      this.debrisMesh.setMatrixAt(i, zeroMat);
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    this.shotsFired = 0;
  }

  public dispose(): void {
    this.reset();
    this.smokeGeo.dispose();
    this.smokeMat.dispose();
    this.debrisGeo.dispose();
    this.debrisMat.dispose();
    this.debrisMesh.dispose();
    this.craterGeo.dispose();
    this.craterMat.dispose();
    this.rocketGeo.dispose();
    this.rocketTipGeo.dispose();
    this.rocketBodyMat.dispose();
    this.rocketGlowMat.dispose();
    this.c4BoxGeo.dispose();
    this.c4LedGeo.dispose();
    this.c4BodyMat.dispose();
    this.c4LedMat.dispose();
    this.grappleLineGeo.dispose();
    this.grappleLineMat.dispose();
    this.group.parent?.remove(this.group);
  }

  private placeCraterDecal(x: number, z: number, diameter: number): void {
    const m = this.craters[this.craterCursor];
    this.craterCursor = (this.craterCursor + 1) % MAX_CRATERS;
    m.position.set(x, 0.03, z);
    m.scale.set(diameter, 1, diameter);
    m.rotation.y = Math.random() * Math.PI * 2;
    m.visible = true;
  }

  private spawnSmokeBurst(
    origin: THREE.Vector3,
    count: number,
    speed: number,
    colStartHex: number,
    colEndHex: number,
    size: number,
    life: number,
    gravityScale: number,
  ): void {
    for (let i = 0; i < count; i++) {
      this._v3
        .set((Math.random() - 0.5) * 2, Math.random() * 1.4, (Math.random() - 0.5) * 2)
        .normalize()
        .multiplyScalar(speed * (0.4 + Math.random() * 0.8));
      this.spawnSingleSmoke(
        origin,
        this._v3,
        colStartHex,
        colEndHex,
        size * (0.75 + Math.random() * 0.55),
        life * (0.75 + Math.random() * 0.45),
        gravityScale,
      );
    }
  }

  private spawnSingleSmoke(
    origin: THREE.Vector3,
    vel: THREE.Vector3,
    colStartHex: number,
    colEndHex: number,
    size: number,
    life: number,
    gravityScale: number,
  ): void {
    const slot = this.smokeSlots[this.smokeCursor];
    this.smokeCursor = (this.smokeCursor + 1) % MAX_SMOKE;
    slot.active = true;
    slot.pos.copy(origin);
    slot.vel.copy(vel);
    slot.age = 0;
    slot.life = life;
    slot.sizeStart = size;
    slot.sizeEnd = size * 2.25;
    slot.colorStart.setHex(colStartHex);
    slot.colorEnd.setHex(colEndHex);
    slot.gravityScale = gravityScale;
  }

  private spawnDebrisBurst(origin: THREE.Vector3, count: number, speed: number): void {
    for (let i = 0; i < count; i++) {
      const idx = this.debrisCursor;
      this.debrisCursor = (this.debrisCursor + 1) % MAX_DEBRIS;
      const d = this.debrisSlots[idx];
      d.active = true;
      d.pos.copy(origin);
      d.vel
        .set((Math.random() - 0.5) * 2, 0.35 + Math.random() * 1.1, (Math.random() - 0.5) * 2)
        .normalize()
        .multiplyScalar(speed * (0.45 + Math.random() * 0.7));
      d.rot.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      d.angVel.set((Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9);
      d.age = 0;
      d.life = 1.2 + Math.random() * 0.8;
      d.scale = 0.75 + Math.random() * 0.85;
      this._c1.setHex(i % 3 === 0 ? 0xff7b29 : 0x94a3b8);
      this.debrisMesh.setColorAt(idx, this._c1);
    }
    if (this.debrisMesh.instanceColor) {
      this.debrisMesh.instanceColor.needsUpdate = true;
    }
  }
}
