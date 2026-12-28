import * as THREE from 'three';

function createPanelBumpTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#909090';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle surface grain / brushed alloy streaks
  for (let y = 0; y < 256; y += 2) {
    const tone = 135 + ((y * 13) % 24);
    ctx.fillStyle = `rgb(${tone},${tone},${tone})`;
    ctx.fillRect(0, y, 256, 1);
  }

  // Aircraft skin panel seams
  ctx.strokeStyle = '#404040';
  ctx.lineWidth = 2;
  for (const pos of [32, 96, 160, 224]) {
    ctx.beginPath();
    ctx.moveTo(0, pos);
    ctx.lineTo(256, pos);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(pos, 0);
    ctx.lineTo(pos, 256);
    ctx.stroke();
  }

  // Rivet dots along seams
  ctx.fillStyle = '#d4d4d4';
  for (let p = 8; p < 256; p += 16) {
    for (const seam of [32, 96, 160, 224]) {
      ctx.fillRect(p, seam - 4, 2, 2);
      ctx.fillRect(seam + 3, p, 2, 2);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.needsUpdate = true;
  return tex;
}

export class FighterJet {
  public readonly group = new THREE.Group();
  private readonly afterburnerMat: THREE.MeshStandardMaterial;
  private readonly flameLeft: THREE.Mesh;
  private readonly flameRight: THREE.Mesh;
  private readonly leftElevon: THREE.Mesh;
  private readonly rightElevon: THREE.Mesh;
  private readonly textures: THREE.Texture[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  constructor() {
    this.group.name = 'FighterJet';
    const bumpTex = createPanelBumpTexture();
    this.textures.push(bumpTex);

    // PBR Materials across distinct roughness/metalness tiers
    const fuselageMat = new THREE.MeshStandardMaterial({
      color: 0x8e99a6,
      metalness: 0.72,
      roughness: 0.36,
      bumpMap: bumpTex,
      bumpScale: 0.035,
    });
    const wingMat = new THREE.MeshStandardMaterial({
      color: 0x6f7c8a,
      metalness: 0.68,
      roughness: 0.44,
      bumpMap: bumpTex,
      bumpScale: 0.025,
    });
    const radomeMat = new THREE.MeshStandardMaterial({
      color: 0x262c34,
      metalness: 0.18,
      roughness: 0.74,
    });
    const canopyMat = new THREE.MeshPhysicalMaterial({
      color: 0x2c4e6b,
      metalness: 0.1,
      roughness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      emissive: 0x0b1c2c,
      emissiveIntensity: 0.3,
    });
    const nozzleMat = new THREE.MeshStandardMaterial({
      color: 0x2b2d33,
      metalness: 0.85,
      roughness: 0.42,
    });
    const ordnanceMat = new THREE.MeshStandardMaterial({
      color: 0x454d42,
      metalness: 0.35,
      roughness: 0.62,
    });
    this.afterburnerMat = new THREE.MeshStandardMaterial({
      color: 0xffaa44,
      emissive: 0xff6a1a,
      emissiveIntensity: 2.2,
      roughness: 0.2,
      metalness: 0.0,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });

    this.materials.push(
      fuselageMat,
      wingMat,
      radomeMat,
      canopyMat,
      nozzleMat,
      ordnanceMat,
      this.afterburnerMat,
    );

    // 1. Sculpted supersonic fuselage spine (oriented along -Z forward)
    const fuselageGeo = new THREE.CylinderGeometry(0.46, 0.68, 7.6, 14);
    fuselageGeo.rotateX(Math.PI / 2);
    fuselageGeo.scale(1.18, 0.82, 1.0);
    this.geometries.push(fuselageGeo);
    const fuselage = new THREE.Mesh(fuselageGeo, fuselageMat);
    fuselage.castShadow = true;
    fuselage.receiveShadow = true;
    this.group.add(fuselage);

    // 2. Radome nose cone (-Z tip)
    const noseGeo = new THREE.ConeGeometry(0.54, 2.5, 14);
    noseGeo.rotateX(-Math.PI / 2);
    noseGeo.scale(1.14, 0.78, 1.0);
    this.geometries.push(noseGeo);
    const nose = new THREE.Mesh(noseGeo, radomeMat);
    nose.position.set(0, -0.02, -5.0);
    nose.castShadow = true;
    this.group.add(nose);

    // 3. Bubble cockpit canopy
    const canopyGeo = new THREE.CapsuleGeometry(0.38, 1.45, 6, 12);
    canopyGeo.rotateX(Math.PI / 2);
    canopyGeo.scale(0.95, 0.85, 1.0);
    this.geometries.push(canopyGeo);
    const canopy = new THREE.Mesh(canopyGeo, canopyMat);
    canopy.position.set(0, 0.45, -2.35);
    this.group.add(canopy);

    // 4. Swept Delta Main Wings (ExtrudeGeometry with crisp bevel)
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 1.1);
    wingShape.lineTo(4.7, -1.9);
    wingShape.lineTo(4.7, -2.8);
    wingShape.lineTo(0.8, -2.6);
    wingShape.lineTo(0, -2.2);
    wingShape.closePath();

    const wingExtrude = new THREE.ExtrudeGeometry(wingShape, {
      depth: 0.14,
      bevelEnabled: true,
      bevelThickness: 0.04,
      bevelSize: 0.05,
      bevelSegments: 2,
    });
    wingExtrude.rotateX(-Math.PI / 2);
    this.geometries.push(wingExtrude);

    const wingR = new THREE.Mesh(wingExtrude, wingMat);
    wingR.position.set(0.3, 0.02, 0.1);
    wingR.castShadow = true;
    wingR.receiveShadow = true;
    this.group.add(wingR);

    const wingL = new THREE.Mesh(wingExtrude, wingMat);
    wingL.scale.x = -1;
    wingL.position.set(-0.3, 0.02, 0.1);
    wingL.castShadow = true;
    wingL.receiveShadow = true;
    this.group.add(wingL);

    // 5. Animated Horizontal Elevons (aft tailplanes)
    const elevonGeo = new THREE.BoxGeometry(1.75, 0.08, 0.95);
    this.geometries.push(elevonGeo);
    this.leftElevon = new THREE.Mesh(elevonGeo, wingMat);
    this.leftElevon.position.set(-1.35, 0.02, 3.25);
    this.leftElevon.castShadow = true;
    this.group.add(this.leftElevon);

    this.rightElevon = new THREE.Mesh(elevonGeo, wingMat);
    this.rightElevon.position.set(1.35, 0.02, 3.25);
    this.rightElevon.castShadow = true;
    this.group.add(this.rightElevon);

    // 6. Twin Canted Vertical Stabilizers
    const stabShape = new THREE.Shape();
    stabShape.moveTo(0, 0);
    stabShape.lineTo(1.2, 0);
    stabShape.lineTo(1.7, 1.55);
    stabShape.lineTo(0.8, 1.55);
    stabShape.closePath();

    const stabGeo = new THREE.ExtrudeGeometry(stabShape, {
      depth: 0.09,
      bevelEnabled: true,
      bevelThickness: 0.02,
      bevelSize: 0.02,
      bevelSegments: 1,
    });
    stabGeo.rotateY(Math.PI / 2);
    this.geometries.push(stabGeo);

    const stabL = new THREE.Mesh(stabGeo, fuselageMat);
    stabL.position.set(-0.66, 0.25, 3.5);
    stabL.rotation.z = 0.24;
    stabL.castShadow = true;
    this.group.add(stabL);

    const stabR = new THREE.Mesh(stabGeo, fuselageMat);
    stabR.position.set(0.66, 0.25, 3.5);
    stabR.rotation.z = -0.24;
    stabR.castShadow = true;
    this.group.add(stabR);

    // 7. Twin Side Air Intakes
    const intakeGeo = new THREE.BoxGeometry(0.46, 0.42, 2.6);
    this.geometries.push(intakeGeo);
    for (const side of [-1, 1]) {
      const intake = new THREE.Mesh(intakeGeo, nozzleMat);
      intake.position.set(side * 0.72, -0.08, -1.2);
      this.group.add(intake);
    }

    // 8. Under-wing ordnance pylons + bomb shapes
    const pylonGeo = new THREE.BoxGeometry(0.1, 0.34, 0.85);
    const bombPodGeo = new THREE.CapsuleGeometry(0.14, 0.9, 4, 8);
    bombPodGeo.rotateX(Math.PI / 2);
    this.geometries.push(pylonGeo, bombPodGeo);
    for (const side of [-1, 1]) {
      const pylon = new THREE.Mesh(pylonGeo, nozzleMat);
      pylon.position.set(side * 2.05, -0.18, 0.4);
      this.group.add(pylon);

      const pod = new THREE.Mesh(bombPodGeo, ordnanceMat);
      pod.position.set(side * 2.05, -0.38, 0.4);
      this.group.add(pod);
    }

    // 9. Twin Exhaust Nozzles + HDR Afterburner Plumes
    const nozzleGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.7, 12);
    nozzleGeo.rotateX(Math.PI / 2);
    const flameGeo = new THREE.ConeGeometry(0.26, 2.2, 12);
    flameGeo.rotateX(Math.PI / 2);
    flameGeo.translate(0, 0, 1.1);
    this.geometries.push(nozzleGeo, flameGeo);

    for (const side of [-1, 1]) {
      const nozzle = new THREE.Mesh(nozzleGeo, nozzleMat);
      nozzle.position.set(side * 0.34, -0.02, 3.85);
      this.group.add(nozzle);
    }

    this.flameLeft = new THREE.Mesh(flameGeo, this.afterburnerMat);
    this.flameLeft.position.set(-0.34, -0.02, 4.15);
    this.group.add(this.flameLeft);

    this.flameRight = new THREE.Mesh(flameGeo, this.afterburnerMat);
    this.flameRight.position.set(0.34, -0.02, 4.15);
    this.group.add(this.flameRight);
  }

  public updateVisuals(
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    throttle: number,
    afterburner: boolean,
    pitchRate: number,
    rollRate: number,
    elapsedSec: number,
  ): void {
    this.group.position.copy(position);
    this.group.quaternion.copy(quaternion);

    // Control surface deflection tied to live pitch/roll rate
    this.leftElevon.rotation.x = THREE.MathUtils.clamp(-pitchRate * 0.35 + rollRate * 0.25, -0.45, 0.45);
    this.rightElevon.rotation.x = THREE.MathUtils.clamp(-pitchRate * 0.35 - rollRate * 0.25, -0.45, 0.45);

    // HDR Afterburner pulse (intensity > 1.5 triggers mipmap Bloom glow)
    const flicker = 0.92 + Math.sin(elapsedSec * 48.0) * 0.08;
    const scaleZ = afterburner ? 1.55 * flicker : 0.35 + throttle * 0.65 * flicker;
    const radius = afterburner ? 1.18 : 0.72 + throttle * 0.28;
    this.flameLeft.scale.set(radius, radius, scaleZ);
    this.flameRight.scale.set(radius, radius, scaleZ);

    this.afterburnerMat.emissiveIntensity = afterburner ? 4.2 : 1.4 + throttle * 1.4;
    this.afterburnerMat.opacity = afterburner ? 0.96 : 0.45 + throttle * 0.4;
  }

  public dispose(): void {
    for (const geo of this.geometries) geo.dispose();
    for (const mat of this.materials) mat.dispose();
    for (const tex of this.textures) tex.dispose();
  }
}
