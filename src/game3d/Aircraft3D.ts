import * as THREE from 'three';
import type { Aircraft3DState } from './flightPhysics3D';
import type { ProceduralMaterialLibrary } from './materials';

const TRAIL_SEGMENTS = 44;

/**
 * Composite 14-part procedural PBR strike fighter jet (THREE.Group)
 * with swept delta wings, twin canted stabilizers, tinted canopy glass,
 * dynamic vectored afterburner plumes, ordnance pylons, nav strobes,
 * and live world-space 3D wingtip condensation contrails.
 * Local nose points toward -Z.
 */
export class Aircraft3D {
  public readonly root = new THREE.Group();
  public readonly jetMesh = new THREE.Group();
  private readonly flameLeft: THREE.Mesh;
  private readonly flameRight: THREE.Mesh;
  private readonly navLeft: THREE.Mesh;
  private readonly navRight: THREE.Mesh;
  private readonly burnerLight: THREE.PointLight;
  private readonly shadowDecal: THREE.Mesh;

  // World-space wingtip contrail ribbon lines
  private readonly trailGroup = new THREE.Group();
  private readonly leftTrailGeo = new THREE.BufferGeometry();
  private readonly rightTrailGeo = new THREE.BufferGeometry();
  private readonly leftTrailPts = new Float32Array(TRAIL_SEGMENTS * 3);
  private readonly rightTrailPts = new Float32Array(TRAIL_SEGMENTS * 3);
  private readonly leftTrailLine: THREE.Line;
  private readonly rightTrailLine: THREE.Line;
  private readonly leftTrailMat: THREE.LineBasicMaterial;
  private readonly rightTrailMat: THREE.LineBasicMaterial;
  private trailInit = false;
  private trailAccum = 0;

  private readonly _leftTipLocal = new THREE.Vector3(-4.9, 0.0, 2.2);
  private readonly _rightTipLocal = new THREE.Vector3(4.9, 0.0, 2.2);
  private readonly _tmpV = new THREE.Vector3();

  private flicker = 0;

  constructor(scene: THREE.Scene, mats: ProceduralMaterialLibrary) {
    // 1. Primary brushed titanium fuselage
    const hullMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.34,
      metalness: 0.82,
    });
    const darkTrimMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.62,
      metalness: 0.55,
    });
    const amberStripeMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      roughness: 0.42,
      metalness: 0.25,
    });
    const canopyMat = new THREE.MeshPhysicalMaterial({
      color: 0x0ea5e9,
      roughness: 0.06,
      metalness: 0.1,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.72,
    });
    const missileBodyMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.35,
      metalness: 0.4,
    });
    const missileTipMat = new THREE.MeshStandardMaterial({
      color: 0xf43f5e,
      roughness: 0.3,
      metalness: 0.2,
    });

    // Fuselage core spine
    const fuselageGeo = new THREE.BoxGeometry(2.1, 1.15, 7.6);
    const fuselage = new THREE.Mesh(fuselageGeo, hullMat);
    fuselage.castShadow = true;
    this.jetMesh.add(fuselage);

    // Sculpted nose cone (points forward -Z)
    const noseGeo = new THREE.ConeGeometry(1.05, 4.4, 8);
    noseGeo.rotateX(-Math.PI / 2);
    const nose = new THREE.Mesh(noseGeo, hullMat);
    nose.position.set(0, -0.05, -6.0);
    nose.castShadow = true;
    this.jetMesh.add(nose);

    // Dark stealth radome tip
    const tipGeo = new THREE.ConeGeometry(0.45, 1.5, 8);
    tipGeo.rotateX(-Math.PI / 2);
    const tip = new THREE.Mesh(tipGeo, darkTrimMat);
    tip.position.set(0, -0.08, -7.8);
    this.jetMesh.add(tip);

    // Curved tinted glass canopy
    const canopyGeo = new THREE.SphereGeometry(0.86, 16, 12);
    canopyGeo.scale(0.95, 0.75, 2.35);
    const canopy = new THREE.Mesh(canopyGeo, canopyMat);
    canopy.position.set(0, 0.74, -2.55);
    this.jetMesh.add(canopy);

    // Squadron amber spine flash stripe
    const stripeGeo = new THREE.BoxGeometry(0.55, 0.14, 4.6);
    const stripe = new THREE.Mesh(stripeGeo, amberStripeMat);
    stripe.position.set(0, 0.62, 1.3);
    this.jetMesh.add(stripe);

    // Swept delta main wings (extruded bevel shape)
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, -2.4);
    wingShape.lineTo(5.1, 1.9);
    wingShape.lineTo(5.1, 3.0);
    wingShape.lineTo(0, 2.8);
    wingShape.closePath();

    const wingExtrude = new THREE.ExtrudeGeometry(wingShape, {
      depth: 0.22,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.05,
      bevelSegments: 2,
    });
    wingExtrude.rotateX(Math.PI / 2);

    const rightWing = new THREE.Mesh(wingExtrude, hullMat);
    rightWing.position.set(0.8, 0.05, 0.4);
    rightWing.castShadow = true;
    this.jetMesh.add(rightWing);

    const leftWing = new THREE.Mesh(wingExtrude, hullMat);
    leftWing.scale.x = -1;
    leftWing.position.set(-0.8, 0.05, 0.4);
    leftWing.castShadow = true;
    this.jetMesh.add(leftWing);

    // Forward canards
    const canardGeo = new THREE.BoxGeometry(1.9, 0.14, 0.85);
    const canardL = new THREE.Mesh(canardGeo, darkTrimMat);
    canardL.position.set(-1.5, 0.0, -3.5);
    canardL.rotation.y = 0.45;
    const canardR = new THREE.Mesh(canardGeo, darkTrimMat);
    canardR.position.set(1.5, 0.0, -3.5);
    canardR.rotation.y = -0.45;
    this.jetMesh.add(canardL, canardR);

    // Twin canted vertical tail stabilizers with amber tips
    const tailShape = new THREE.Shape();
    tailShape.moveTo(0, 0);
    tailShape.lineTo(1.75, 2.15);
    tailShape.lineTo(2.75, 2.15);
    tailShape.lineTo(2.3, 0);
    tailShape.closePath();
    const tailGeo = new THREE.ExtrudeGeometry(tailShape, {
      depth: 0.14,
      bevelEnabled: true,
      bevelSize: 0.03,
      bevelThickness: 0.03,
      bevelSegments: 1,
    });
    tailGeo.rotateY(-Math.PI / 2);

    const tailL = new THREE.Mesh(tailGeo, darkTrimMat);
    tailL.position.set(-0.95, 0.35, 1.9);
    tailL.rotation.z = 0.32;
    tailL.castShadow = true;

    const tailR = new THREE.Mesh(tailGeo, darkTrimMat);
    tailR.position.set(1.08, 0.35, 1.9);
    tailR.rotation.z = -0.32;
    tailR.castShadow = true;
    this.jetMesh.add(tailL, tailR);

    // Side air intakes
    const intakeGeo = new THREE.BoxGeometry(0.65, 0.72, 2.6);
    const intakeL = new THREE.Mesh(intakeGeo, darkTrimMat);
    intakeL.position.set(-1.25, -0.22, -1.6);
    const intakeR = new THREE.Mesh(intakeGeo, darkTrimMat);
    intakeR.position.set(1.25, -0.22, -1.6);
    this.jetMesh.add(intakeL, intakeR);

    // Under-wing ordnance pylons + Sidewinder missiles
    const pylonGeo = new THREE.BoxGeometry(0.18, 0.48, 1.2);
    const missGeo = new THREE.CylinderGeometry(0.14, 0.14, 2.4, 8);
    missGeo.rotateX(Math.PI / 2);
    const tipMissGeo = new THREE.ConeGeometry(0.14, 0.55, 8);
    tipMissGeo.rotateX(-Math.PI / 2);

    for (const side of [-1, 1]) {
      const pylon = new THREE.Mesh(pylonGeo, darkTrimMat);
      pylon.position.set(side * 3.1, -0.36, 0.85);
      const body = new THREE.Mesh(missGeo, missileBodyMat);
      body.position.set(side * 3.1, -0.62, 0.65);
      const mTip = new THREE.Mesh(tipMissGeo, missileTipMat);
      mTip.position.set(side * 3.1, -0.62, -0.82);
      this.jetMesh.add(pylon, body, mTip);
    }

    // Twin titanium exhaust nozzles
    const nozGeo = new THREE.CylinderGeometry(0.46, 0.56, 1.15, 12);
    nozGeo.rotateX(Math.PI / 2);
    const nozL = new THREE.Mesh(nozGeo, darkTrimMat);
    nozL.position.set(-0.56, 0.0, 4.1);
    const nozR = new THREE.Mesh(nozGeo, darkTrimMat);
    nozR.position.set(0.56, 0.0, 4.1);
    this.jetMesh.add(nozL, nozR);

    // Dynamic afterburner cones (pointing backward +Z)
    const flameGeo = new THREE.ConeGeometry(0.42, 4.4, 10);
    flameGeo.rotateX(Math.PI / 2);
    flameGeo.translate(0, 0, 2.2);
    const flameMat = new THREE.MeshBasicMaterial({
      color: 0xfb923c,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flameLeft = new THREE.Mesh(flameGeo, flameMat);
    this.flameLeft.position.set(-0.56, 0, 4.65);
    this.flameRight = new THREE.Mesh(flameGeo, flameMat.clone());
    this.flameRight.position.set(0.56, 0, 4.65);
    this.jetMesh.add(this.flameLeft, this.flameRight);

    // Subtle warm point light right behind engines
    this.burnerLight = new THREE.PointLight(0xf97316, 6, 18, 1.8);
    this.burnerLight.position.set(0, 0, 6.2);
    this.jetMesh.add(this.burnerLight);

    // Wingtip navigation lights (red port, cyan/green starboard)
    const navGeo = new THREE.SphereGeometry(0.18, 8, 8);
    this.navLeft = new THREE.Mesh(
      navGeo,
      new THREE.MeshBasicMaterial({ color: 0xf43f5e }),
    );
    this.navLeft.position.set(-5.0, 0.05, 2.0);
    this.navRight = new THREE.Mesh(
      navGeo,
      new THREE.MeshBasicMaterial({ color: 0x22d3ee }),
    );
    this.navRight.position.set(5.0, 0.05, 2.0);
    this.jetMesh.add(this.navLeft, this.navRight);

    this.root.add(this.jetMesh);
    scene.add(this.root);

    // Soft ground contact shadow decal projected underneath jet onto terrain/sea
    const shGeo = new THREE.PlaneGeometry(14, 14);
    shGeo.rotateX(-Math.PI / 2);
    const shMat = new THREE.MeshBasicMaterial({
      map: mats.contactShadowTexture,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.shadowDecal = new THREE.Mesh(shGeo, shMat);
    scene.add(this.shadowDecal);

    // Live 3D wingtip condensation contrails
    this.leftTrailGeo.setAttribute('position', new THREE.BufferAttribute(this.leftTrailPts, 3));
    this.rightTrailGeo.setAttribute('position', new THREE.BufferAttribute(this.rightTrailPts, 3));
    this.leftTrailMat = new THREE.LineBasicMaterial({
      color: 0xfff7ed,
      transparent: true,
      opacity: 0.48,
    });
    this.rightTrailMat = new THREE.LineBasicMaterial({
      color: 0xfff7ed,
      transparent: true,
      opacity: 0.48,
    });
    this.leftTrailLine = new THREE.Line(this.leftTrailGeo, this.leftTrailMat);
    this.rightTrailLine = new THREE.Line(this.rightTrailGeo, this.rightTrailMat);
    this.leftTrailLine.frustumCulled = false;
    this.rightTrailLine.frustumCulled = false;
    this.trailGroup.add(this.leftTrailLine, this.rightTrailLine);
    scene.add(this.trailGroup);
  }

  public resetTrails(state: Aircraft3DState): void {
    this.root.position.set(state.x, state.y, state.z);
    this.jetMesh.rotation.order = 'YXZ';
    this.jetMesh.rotation.set(state.pitch, state.yaw, state.roll);
    this.root.updateMatrixWorld(true);
    this.trailInit = false;
    this.seedTrails();
  }

  private seedTrails(): void {
    this._tmpV.copy(this._leftTipLocal).applyMatrix4(this.jetMesh.matrixWorld);
    for (let i = 0; i < TRAIL_SEGMENTS; i++) {
      this.leftTrailPts[i * 3] = this._tmpV.x;
      this.leftTrailPts[i * 3 + 1] = this._tmpV.y;
      this.leftTrailPts[i * 3 + 2] = this._tmpV.z;
    }
    this._tmpV.copy(this._rightTipLocal).applyMatrix4(this.jetMesh.matrixWorld);
    for (let i = 0; i < TRAIL_SEGMENTS; i++) {
      this.rightTrailPts[i * 3] = this._tmpV.x;
      this.rightTrailPts[i * 3 + 1] = this._tmpV.y;
      this.rightTrailPts[i * 3 + 2] = this._tmpV.z;
    }
    this.leftTrailGeo.attributes.position!.needsUpdate = true;
    this.rightTrailGeo.attributes.position!.needsUpdate = true;
    this.trailInit = true;
  }

  public update(state: Aircraft3DState, dt: number, groundY: number): void {
    this.flicker += dt * 44;
    this.root.visible = !state.crashed;
    this.root.position.set(state.x, state.y, state.z);
    this.jetMesh.rotation.order = 'YXZ';
    this.jetMesh.rotation.set(state.pitch, state.yaw, state.roll);
    this.root.updateMatrixWorld(true);

    // Afterburner plume scaling & color shift (orange cruise -> electric cyan boost)
    const pwr = state.boostActive ? 1.85 : 0.72 + state.throttle * 0.65;
    const pulse = 0.88 + 0.2 * Math.sin(this.flicker) + 0.08 * Math.cos(this.flicker * 1.7);
    const flMatL = this.flameLeft.material as THREE.MeshBasicMaterial;
    const flMatR = this.flameRight.material as THREE.MeshBasicMaterial;
    const colHex = state.boostActive ? 0x38bdf8 : 0xfb923c;
    flMatL.color.setHex(colHex);
    flMatR.color.setHex(colHex);
    this.burnerLight.color.setHex(colHex);
    this.burnerLight.intensity = state.boostActive ? 14 : 6 * state.throttle;

    this.flameLeft.scale.set(1, 1, pwr * pulse);
    this.flameRight.scale.set(1, 1, pwr * pulse * 0.96);

    // Projected soft ground shadow fading gently with altitude
    const alt = Math.max(0, state.y - groundY);
    this.shadowDecal.visible = !state.crashed && alt < 160;
    this.shadowDecal.position.set(state.x, groundY + 0.35, state.z);
    this.shadowDecal.rotation.y = state.yaw;
    const shScale = 1 + alt * 0.015;
    this.shadowDecal.scale.setScalar(shScale);
    (this.shadowDecal.material as THREE.MeshBasicMaterial).opacity =
      Math.max(0, 0.48 - alt * 0.003);

    // Update wingtip condensation contrails
    if (!this.trailInit) {
      this.seedTrails();
    }
    this.trailAccum += dt;
    if (!state.crashed && this.trailAccum >= 0.025) {
      this.trailAccum = 0;
      for (let i = TRAIL_SEGMENTS - 1; i > 0; i--) {
        this.leftTrailPts[i * 3] = this.leftTrailPts[(i - 1) * 3]!;
        this.leftTrailPts[i * 3 + 1] = this.leftTrailPts[(i - 1) * 3 + 1]!;
        this.leftTrailPts[i * 3 + 2] = this.leftTrailPts[(i - 1) * 3 + 2]!;
        this.rightTrailPts[i * 3] = this.rightTrailPts[(i - 1) * 3]!;
        this.rightTrailPts[i * 3 + 1] = this.rightTrailPts[(i - 1) * 3 + 1]!;
        this.rightTrailPts[i * 3 + 2] = this.rightTrailPts[(i - 1) * 3 + 2]!;
      }
      this._tmpV.copy(this._leftTipLocal).applyMatrix4(this.jetMesh.matrixWorld);
      this.leftTrailPts[0] = this._tmpV.x;
      this.leftTrailPts[1] = this._tmpV.y;
      this.leftTrailPts[2] = this._tmpV.z;
      this._tmpV.copy(this._rightTipLocal).applyMatrix4(this.jetMesh.matrixWorld);
      this.rightTrailPts[0] = this._tmpV.x;
      this.rightTrailPts[1] = this._tmpV.y;
      this.rightTrailPts[2] = this._tmpV.z;

      this.leftTrailGeo.attributes.position!.needsUpdate = true;
      this.rightTrailGeo.attributes.position!.needsUpdate = true;
    }

    const trailBoost = state.inCloud || state.boostActive;
    this.leftTrailMat.opacity = trailBoost ? 0.85 : 0.42;
    this.rightTrailMat.opacity = trailBoost ? 0.85 : 0.42;
    this.leftTrailMat.color.setHex(trailBoost ? 0xffffff : 0xffedd5);
    this.rightTrailMat.color.setHex(trailBoost ? 0xffffff : 0xffedd5);
  }

  public dispose(): void {
    this.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.geometry.dispose();
        if (Array.isArray(m.material)) m.material.forEach((mm) => mm.dispose());
        else m.material.dispose();
      }
    });
    this.leftTrailGeo.dispose();
    this.rightTrailGeo.dispose();
    this.leftTrailMat.dispose();
    this.rightTrailMat.dispose();
    this.shadowDecal.geometry.dispose();
    (this.shadowDecal.material as THREE.Material).dispose();
    if (this.root.parent) this.root.parent.remove(this.root);
    if (this.trailGroup.parent) this.trailGroup.parent.remove(this.trailGroup);
    if (this.shadowDecal.parent) this.shadowDecal.parent.remove(this.shadowDecal);
  }
}
