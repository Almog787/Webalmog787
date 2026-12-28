import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { ProceduralMaterialLibrary } from './materials';
import {
  CITY_PLATEAU_RADIUS,
  classifyTerrainColor,
  type ErodedTerrainField,
  generateErodedHeightmap,
  mulberry32,
  sampleErodedHeight,
  sampleErodedNormal,
  WORLD_HALF_EXTENT,
  type WorldMood,
} from './terrainMath';

interface CloudCluster {
  group: THREE.Group;
  center: THREE.Vector3;
  radius: number;
  driftSpeed: number;
}

interface TreeRecord {
  x: number;
  y: number;
  z: number;
  scale: number;
  alive: boolean;
}

interface RockRecord {
  x: number;
  y: number;
  z: number;
  scale: number;
  alive: boolean;
}

export class Environment3D {
  public readonly group = new THREE.Group();
  public readonly sunLight: THREE.DirectionalLight;
  public readonly terrainField: ErodedTerrainField;
  private readonly terrainMesh: THREE.Mesh;
  private readonly terrainGeo: THREE.PlaneGeometry;
  private readonly terrainMat: THREE.MeshStandardMaterial;
  private readonly oceanMesh: THREE.Mesh;
  private readonly skyMesh: THREE.Mesh;
  private readonly godRaySprite: THREE.Sprite;
  private readonly treesMesh: THREE.InstancedMesh;
  private readonly rocksMesh: THREE.InstancedMesh;
  private readonly treeRecords: TreeRecord[] = [];
  private readonly rockRecords: RockRecord[] = [];
  private readonly clouds: CloudCluster[] = [];
  private readonly mats: ProceduralMaterialLibrary;
  private readonly gridSegments = 128;
  private elapsed = 0;

  private readonly _dummy = new THREE.Object3D();

  constructor(
    scene: THREE.Scene,
    mats: ProceduralMaterialLibrary,
    isSoftwareGl: boolean,
    seed: number,
    mood: WorldMood,
  ) {
    this.mats = mats;
    this.mats.applyMood(mood);

    scene.fog = new THREE.FogExp2(mood.fogColor, mood.fogDensity);

    // 1. Dynamic 3-point atmospheric outdoor lighting rig matched to WorldMood
    const hemi = new THREE.HemisphereLight(mood.hemiSky, mood.hemiGround, mood.hemiIntensity);
    this.group.add(hemi);

    const sunDir = new THREE.Vector3(mood.sunDir.x, mood.sunDir.y, mood.sunDir.z).normalize();
    this.sunLight = new THREE.DirectionalLight(mood.sunColor, mood.sunIntensity);
    this.sunLight.position.copy(sunDir).multiplyScalar(360);
    this.sunLight.castShadow = !isSoftwareGl;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 60;
    this.sunLight.shadow.camera.far = 820;
    const d = 175;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.08;
    this.group.add(this.sunLight);

    const rimLight = new THREE.DirectionalLight(mood.rimColor, 0.44);
    rimLight.position.set(-sunDir.x * 200, 130, -sunDir.z * 200);
    this.group.add(rimLight);

    // 2. Atmospheric scattering sky dome + crepuscular sun-shaft god-ray halo
    const skyGeo = new THREE.SphereGeometry(2800, 32, 20);
    this.skyMesh = new THREE.Mesh(skyGeo, mats.skyMaterial);
    this.group.add(this.skyMesh);

    const rayMat = new THREE.SpriteMaterial({
      map: mats.godRayTexture,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      opacity: 0.44,
    });
    this.godRaySprite = new THREE.Sprite(rayMat);
    this.godRaySprite.position.copy(sunDir).multiplyScalar(1550);
    this.godRaySprite.scale.set(920, 920, 1);
    this.group.add(this.godRaySprite);

    // 3. Real droplet hydraulic-erosion & thermal-smoothed 3D heightmap terrain
    this.terrainField = generateErodedHeightmap(seed, this.gridSegments, WORLD_HALF_EXTENT, 2600);
    const size = WORLD_HALF_EXTENT * 2;
    this.terrainGeo = new THREE.PlaneGeometry(size, size, this.gridSegments, this.gridSegments);
    this.terrainGeo.rotateX(-Math.PI / 2);

    const pos = this.terrainGeo.attributes.position!;
    const count = pos.count;
    const colors = new Float32Array(count * 3);
    const tmpColor = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = this.terrainField.heights[i]!;
      pos.setY(i, h);

      const n = sampleErodedNormal(this.terrainField, x, z);
      const c = classifyTerrainColor(h, n.y, x, z, CITY_PLATEAU_RADIUS);
      tmpColor.setRGB(c.r, c.g, c.b, THREE.SRGBColorSpace);
      colors[i * 3] = tmpColor.r;
      colors[i * 3 + 1] = tmpColor.g;
      colors[i * 3 + 2] = tmpColor.b;
    }

    this.terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.terrainGeo.computeVertexNormals();

    this.terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      normalMap: mats.terrainNormalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: mats.terrainRoughnessMap,
      roughness: 0.92,
      metalness: 0.02,
    });
    this.terrainMesh = new THREE.Mesh(this.terrainGeo, this.terrainMat);
    this.terrainMesh.receiveShadow = true;
    this.group.add(this.terrainMesh);

    // 4. Multi-wave Gerstner ocean plane surrounding the coastal city peninsula
    const oceanGeo = new THREE.PlaneGeometry(4800, 4800, 108, 108);
    oceanGeo.rotateX(-Math.PI / 2);
    this.oceanMesh = new THREE.Mesh(oceanGeo, mats.oceanMaterial);
    this.oceanMesh.position.y = 0;
    this.group.add(this.oceanMesh);

    // 5. Bombable instanced coastal pine trees & basalt rock outcrops
    this.treesMesh = this.buildTrees(seed);
    this.rocksMesh = this.buildRocks(seed);
    this.group.add(this.treesMesh, this.rocksMesh);

    // 6. Multi-layer volumetric 3D cloud decks (fly straight through them!)
    this.buildClouds(seed, mood.cloudTint);

    scene.add(this.group);
  }

  private buildTrees(seed: number): THREE.InstancedMesh {
    const rng = mulberry32(seed ^ 0x1337beef);
    const lowerTier = new THREE.ConeGeometry(4.4, 10.5, 7);
    lowerTier.translate(0, 7.2, 0);
    const upperTier = new THREE.ConeGeometry(3.2, 8.8, 7);
    upperTier.translate(0, 12.2, 0);
    const trunk = new THREE.CylinderGeometry(0.65, 0.9, 4.0, 6);
    trunk.translate(0, 2.0, 0);
    const treeGeo = mergeGeometries([lowerTier, upperTier, trunk], false)!;
    lowerTier.dispose();
    upperTier.dispose();
    trunk.dispose();

    const treeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      flatShading: true,
    });
    const maxTrees = 180;
    const mesh = new THREE.InstancedMesh(treeGeo, treeMat, maxTrees);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let placed = 0;
    for (let i = 0; i < 950 && placed < maxTrees; i++) {
      const angle = rng() * Math.PI * 2;
      const dist = CITY_PLATEAU_RADIUS + 18 + rng() * 520;
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;
      // Keep southern approach corridor clear so player has dramatic view of the skyline
      if (z > 65 && Math.abs(x) < 72) continue;
      const h = sampleErodedHeight(this.terrainField, x, z);
      const n = sampleErodedNormal(this.terrainField, x, z);
      if (h > 7 && h < 62 && n.y > 0.78) {
        const s = 0.7 + rng() * 0.68;
        dummy.position.set(x, h - 0.9, z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.set(s, s * (0.9 + rng() * 0.25), s);
        dummy.updateMatrix();
        mesh.setMatrixAt(placed, dummy.matrix);
        color.setRGB(
          0.08 + rng() * 0.07,
          0.22 + rng() * 0.14,
          0.10 + rng() * 0.06,
          THREE.SRGBColorSpace,
        );
        mesh.setColorAt(placed, color);
        this.treeRecords.push({ x, y: h, z, scale: s, alive: true });
        placed++;
      }
    }
    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    return mesh;
  }

  private buildRocks(seed: number): THREE.InstancedMesh {
    const rng = mulberry32(seed ^ 0x51a7c9);
    const rockGeo = new THREE.DodecahedronGeometry(4.5, 0);
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.04,
      flatShading: true,
    });
    const maxRocks = 95;
    const mesh = new THREE.InstancedMesh(rockGeo, rockMat, maxRocks);
    mesh.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let placed = 0;
    for (let i = 0; i < 520 && placed < maxRocks; i++) {
      const angle = rng() * Math.PI * 2;
      const dist = CITY_PLATEAU_RADIUS + 12 + rng() * 460;
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;
      if (z > 65 && Math.abs(x) < 62) continue;
      const h = sampleErodedHeight(this.terrainField, x, z);
      if (h > 2 && h < 98) {
        const s = 0.65 + rng() * 1.15;
        dummy.position.set(x, h - s * 1.4, z);
        dummy.rotation.set(rng() * 3, rng() * 3, rng() * 1.5);
        dummy.scale.set(s * 1.2, s * 0.72, s);
        dummy.updateMatrix();
        mesh.setMatrixAt(placed, dummy.matrix);
        const g = 0.28 + rng() * 0.14;
        color.setRGB(g + 0.02, g + 0.01, g + 0.02, THREE.SRGBColorSpace);
        mesh.setColorAt(placed, color);
        this.rockRecords.push({ x, y: h, z, scale: s, alive: true });
        placed++;
      }
    }
    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    return mesh;
  }

  private buildClouds(seed: number, cloudTint: number): void {
    const rng = mulberry32(seed ^ 0x7771a3);
    const sunlitMat = new THREE.SpriteMaterial({
      map: this.mats.cloudPuffTexture,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      color: cloudTint,
    });
    const baseColor = new THREE.Color(cloudTint).multiplyScalar(0.72);
    const shadowMat = new THREE.SpriteMaterial({
      map: this.mats.cloudPuffTexture,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      color: baseColor,
    });

    // 14 volumetric layered cloud clusters framing the sky dome cleanly without blocking spawn sightlines
    for (let c = 0; c < 14; c++) {
      const grp = new THREE.Group();
      let x = (rng() - 0.5) * 860;
      const y = 112 + rng() * 78;
      let z = (rng() - 0.5) * 760;
      // Keep southern opening approach lane completely clear so the city & ocean shine vividly on frame 1!
      if (z > 60 && Math.abs(x) < 155) {
        x = x < 0 ? -175 - rng() * 160 : 175 + rng() * 160;
      }
      if (c === 0) {
        x = -190;
        z = -120;
      }
      const s = 0.95 + rng() * 0.75;
      grp.position.set(x, y, z);

      // Sunlit upper volumetric puffs + shaded underside puffs create authentic 3D thickness!
      for (let i = 0; i < 6; i++) {
        const isBottom = i < 2;
        const sp = new THREE.Sprite(isBottom ? shadowMat : sunlitMat);
        const ox = (i - 2.5) * 18 * s + (rng() - 0.5) * 10;
        const oy = (isBottom ? -6 : 4 + rng() * 7) * s;
        const oz = (rng() - 0.5) * 22 * s;
        sp.position.set(ox, oy, oz);
        const w = (48 + rng() * 24) * s;
        sp.scale.set(w, w * 0.58, 1);
        grp.add(sp);
      }

      this.group.add(grp);
      this.clouds.push({
        group: grp,
        center: grp.position,
        radius: 46 * s,
        driftSpeed: 2.6 + rng() * 3.0,
      });
    }
  }

  public getGroundHeight(x: number, z: number): number {
    return sampleErodedHeight(this.terrainField, x, z);
  }

  /**
   * Destroys/flattens nearby trees & rock outcrops when bombs detonate outside the city core.
   */
  public blastProps(wx: number, wz: number, radius: number): number {
    let removed = 0;
    const r2 = radius * radius;
    let treeDirty = false;
    for (let i = 0; i < this.treeRecords.length; i++) {
      const t = this.treeRecords[i]!;
      if (!t.alive) continue;
      const d2 = (t.x - wx) ** 2 + (t.z - wz) ** 2;
      if (d2 <= r2) {
        t.alive = false;
        this._dummy.position.set(t.x, -999, t.z);
        this._dummy.scale.set(0.001, 0.001, 0.001);
        this._dummy.updateMatrix();
        this.treesMesh.setMatrixAt(i, this._dummy.matrix);
        treeDirty = true;
        removed++;
      }
    }
    if (treeDirty) this.treesMesh.instanceMatrix.needsUpdate = true;

    let rockDirty = false;
    for (let i = 0; i < this.rockRecords.length; i++) {
      const r = this.rockRecords[i]!;
      if (!r.alive) continue;
      const d2 = (r.x - wx) ** 2 + (r.z - wz) ** 2;
      if (d2 <= r2 * 0.72) {
        r.alive = false;
        this._dummy.position.set(r.x, -999, r.z);
        this._dummy.scale.set(0.001, 0.001, 0.001);
        this._dummy.updateMatrix();
        this.rocksMesh.setMatrixAt(i, this._dummy.matrix);
        rockDirty = true;
        removed++;
      }
    }
    if (rockDirty) this.rocksMesh.instanceMatrix.needsUpdate = true;

    return removed;
  }

  /**
   * Stamps a persistent dark scorched crater directly onto the eroded terrain heightmap & vertex colors.
   */
  public stampCrater(wx: number, wz: number, radius: number, depth = 3.6): void {
    const pos = this.terrainGeo.attributes.position!;
    const col = this.terrainGeo.attributes.color!;
    let touched = false;
    const r2 = radius * radius;
    const segStep = (WORLD_HALF_EXTENT * 2) / this.gridSegments;

    if (Math.abs(wx) > WORLD_HALF_EXTENT || Math.abs(wz) > WORLD_HALF_EXTENT) return;

    const minIx = Math.max(0, Math.floor((wx - radius + WORLD_HALF_EXTENT) / segStep));
    const maxIx = Math.min(this.gridSegments, Math.ceil((wx + radius + WORLD_HALF_EXTENT) / segStep));
    const minIz = Math.max(0, Math.floor((wz - radius + WORLD_HALF_EXTENT) / segStep));
    const maxIz = Math.min(this.gridSegments, Math.ceil((wz + radius + WORLD_HALF_EXTENT) / segStep));

    for (let iz = minIz; iz <= maxIz; iz++) {
      for (let ix = minIx; ix <= maxIx; ix++) {
        const idx = iz * (this.gridSegments + 1) + ix;
        const vx = pos.getX(idx);
        const vz = pos.getZ(idx);
        const dx = vx - wx;
        const dz = vz - wz;
        const d2 = dx * dx + dz * dz;
        if (d2 > r2) continue;

        const t = 1 - Math.sqrt(d2) / radius;
        const scorch = t * t * 0.78;
        const curY = pos.getY(idx);
        const minY = this.terrainField.baseHeights[idx]! - depth;
        const nextY = Math.max(minY, curY - depth * t * t * 0.5);
        pos.setY(idx, nextY);
        this.terrainField.heights[idx] = nextY;

        const cr = col.getX(idx);
        const cg = col.getY(idx);
        const cb = col.getZ(idx);
        col.setXYZ(
          idx,
          cr * (1 - scorch) + 0.04 * scorch,
          cg * (1 - scorch) + 0.035 * scorch,
          cb * (1 - scorch) + 0.03 * scorch,
        );
        touched = true;
      }
    }

    if (touched) {
      pos.needsUpdate = true;
      col.needsUpdate = true;
      this.terrainGeo.computeVertexNormals();
    }
  }

  public update(dt: number, planeX: number, planeY: number, planeZ: number): boolean {
    this.elapsed += dt;
    this.mats.skyMaterial.uniforms.uTime!.value = this.elapsed;
    this.mats.oceanMaterial.uniforms.uTime!.value = this.elapsed;

    let inCloud = false;
    for (const c of this.clouds) {
      c.center.x += c.driftSpeed * dt;
      if (c.center.x > 520) c.center.x = -520;
      const dist = Math.hypot(
        planeX - c.center.x,
        (planeY - c.center.y) * 1.4,
        planeZ - c.center.z,
      );
      if (dist < c.radius) {
        inCloud = true;
      }
    }
    return inCloud;
  }

  public dispose(): void {
    this.terrainGeo.dispose();
    this.terrainMat.dispose();
    this.skyMesh.geometry.dispose();
    this.oceanMesh.geometry.dispose();
    (this.godRaySprite.material as THREE.Material).dispose();
    this.treesMesh.geometry.dispose();
    (this.treesMesh.material as THREE.Material).dispose();
    this.rocksMesh.geometry.dispose();
    (this.rocksMesh.material as THREE.Material).dispose();
    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
  }
}
