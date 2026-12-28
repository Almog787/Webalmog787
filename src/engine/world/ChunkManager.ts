import * as THREE from 'three';
import { ATMOSPHERE_GLSL, SUN_DIRECTION } from '../shaders/atmosphere';
import type { ChunkGeometryPayload, TargetSpec } from '../types';
import { CHUNK_SIZE, DEFAULT_WORLD_SEED } from './terrainMath';

interface ActiveChunk {
  key: string;
  chunkX: number;
  chunkZ: number;
  segments: number;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  targets: TargetSpec[];
  intactMesh: THREE.InstancedMesh | null;
  rubbleMesh: THREE.InstancedMesh | null;
  intactIndexByLocalId: Map<number, number>;
  rubbleIndexByLocalId: Map<number, number>;
}

export interface TargetHitResult {
  destroyedCount: number;
  scoreAwarded: number;
  hitPositions: THREE.Vector3[];
}

interface PendingJob {
  key: string;
  chunkX: number;
  chunkZ: number;
  segments: number;
  score: number;
}

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _frustum = new THREE.Frustum();
const _projScreen = new THREE.Matrix4();
const _box = new THREE.Box3();
const _minV = new THREE.Vector3();
const _maxV = new THREE.Vector3();
const _chunkDir = new THREE.Vector3();

function createTerrainMaterial(worldOriginOffset: THREE.Vector3): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.86,
    metalness: 0.04,
  });

  mat.userData.uWorldOriginOffset = { value: new THREE.Vector2(worldOriginOffset.x, worldOriginOffset.z) };
  mat.userData.uSunDir = { value: SUN_DIRECTION.clone() };
  mat.userData.uSunIntensity = { value: 1.0 };

  mat.customProgramCacheKey = () => 'terrain-triplanar-pbr-v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWorldOriginOffset = mat.userData.uWorldOriginOffset;
    shader.uniforms.uSunDir = mat.userData.uSunDir;
    shader.uniforms.uSunIntensity = mat.userData.uSunIntensity;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec2 uWorldOriginOffset;
        varying vec3 vSceneWorldPos;
        varying vec3 vTrueWorldPos;
        varying vec3 vTerrainWorldNormal;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 wpLocal = modelMatrix * vec4(transformed, 1.0);
        vSceneWorldPos = wpLocal.xyz;
        vTrueWorldPos = wpLocal.xyz + vec3(uWorldOriginOffset.x, 0.0, uWorldOriginOffset.y);
        vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSceneWorldPos;
        varying vec3 vTrueWorldPos;
        varying vec3 vTerrainWorldNormal;
        ${ATMOSPHERE_GLSL}

        float hash31(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.yzx + 33.33);
          return fract((p.x + p.y) * p.z);
        }

        float noise3D(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), f.x),
                mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
                mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y),
            f.z
          );
        }

        float triplanarDetail(vec3 p, vec3 n, float scale) {
          vec3 w = abs(n);
          w = pow(w, vec3(4.0));
          w /= max(dot(w, vec3(1.0)), 0.0001);
          float nx = noise3D(vec3(p.yz * scale, 1.7));
          float ny = noise3D(vec3(p.xz * scale, 3.1));
          float nz = noise3D(vec3(p.xy * scale, 5.3));
          return nx * w.x + ny * w.y + nz * w.z;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 wn = normalize(vTerrainWorldNormal);
        float slope = 1.0 - clamp(wn.y, 0.0, 1.0);
        float h = vTrueWorldPos.y;

        float macro = triplanarDetail(vTrueWorldPos, wn, 0.018);
        float detail = triplanarDetail(vTrueWorldPos, wn, 0.095);
        float micro = triplanarDetail(vTrueWorldPos, wn, 0.34);

        // Organic stratified cliff rock variation without artificial striping
        float rockLayer = triplanarDetail(vTrueWorldPos * vec3(0.6, 2.4, 0.6), wn, 0.042);
        vec3 wetSand = vec3(0.24, 0.20, 0.15);
        vec3 drySand = vec3(0.48, 0.42, 0.31);
        vec3 grassCol = mix(vec3(0.08, 0.16, 0.06), vec3(0.16, 0.24, 0.09), macro);
        vec3 drySoil = mix(vec3(0.22, 0.18, 0.12), vec3(0.31, 0.25, 0.17), detail);
        vec3 cliffCol = mix(vec3(0.14, 0.13, 0.12), vec3(0.30, 0.26, 0.23), rockLayer * 0.65 + detail * 0.35);
        vec3 snowCol = vec3(0.84, 0.88, 0.94);

        // Coastal wet -> dry sand
        vec3 groundAlbedo = mix(wetSand, drySand, smoothstep(-1.5, 4.5, h));
        // Dry plateau soil & coastal grass
        vec3 plateauAlbedo = mix(grassCol, drySoil, smoothstep(0.04, 0.18, slope) * 0.65 + macro * 0.35);
        groundAlbedo = mix(groundAlbedo, plateauAlbedo, smoothstep(3.0, 12.0, h));

        // Steep cliff & gully exposure
        float cliffMask = smoothstep(0.06, 0.22, slope);
        groundAlbedo = mix(groundAlbedo, cliffCol, cliffMask);

        // High altitude alpine snow on gentler upper faces
        float snowMask = smoothstep(140.0, 195.0, h + (macro - 0.5) * 34.0) * (1.0 - smoothstep(0.18, 0.42, slope));
        groundAlbedo = mix(groundAlbedo, snowCol, snowMask);

        // Fine procedural albedo variation
        groundAlbedo *= 0.82 + micro * 0.36;
        diffuseColor.rgb *= groundAlbedo;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float hRough = vTrueWorldPos.y;
        float wetZone = 1.0 - smoothstep(-0.5, 3.2, hRough);
        float snowZone = smoothstep(150.0, 195.0, hRough) * (1.0 - smoothstep(0.18, 0.42, 1.0 - clamp(normalize(vTerrainWorldNormal).y, 0.0, 1.0)));
        roughnessFactor = mix(roughnessFactor, 0.26, wetZone * 0.8);
        roughnessFactor = mix(roughnessFactor, 0.44, snowZone * 0.65);`,
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
        vec3 viewToFrag = vSceneWorldPos - cameraPosition;
        float distToFrag = length(viewToFrag);
        vec3 viewDirNorm = viewToFrag / max(distToFrag, 0.0001);
        gl_FragColor.rgb = applyAerialPerspective(gl_FragColor.rgb, distToFrag, vTrueWorldPos.y, viewDirNorm, uSunDir);`,
      );
  };

  return mat;
}

function createBuildingMaterial(worldOriginOffset: THREE.Vector3, rubble: boolean): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: rubble ? 0x3b3530 : 0xffffff,
    roughness: rubble ? 0.94 : 0.52,
    metalness: rubble ? 0.05 : 0.22,
  });

  mat.userData.uWorldOriginOffset = { value: new THREE.Vector2(worldOriginOffset.x, worldOriginOffset.z) };
  mat.userData.uSunDir = { value: SUN_DIRECTION.clone() };
  mat.userData.uSunIntensity = { value: 1.0 };
  mat.customProgramCacheKey = () => (rubble ? 'city-rubble-pbr-v1' : 'city-building-pbr-v1');

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWorldOriginOffset = mat.userData.uWorldOriginOffset;
    shader.uniforms.uSunDir = mat.userData.uSunDir;
    shader.uniforms.uSunIntensity = mat.userData.uSunIntensity;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSceneWorldPos;
        varying vec3 vObjPos;
        varying vec3 vObjNorm;
        varying float vInstY;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vObjPos = position;
        vObjNorm = normal;
        #ifdef USE_INSTANCING
          vec4 bWorldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
        #else
          vec4 bWorldPos = modelMatrix * vec4(position, 1.0);
        #endif
        vSceneWorldPos = bWorldPos.xyz;
        vInstY = bWorldPos.y;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSceneWorldPos;
        varying vec3 vObjPos;
        varying vec3 vObjNorm;
        varying float vInstY;
        ${ATMOSPHERE_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        rubble
          ? `#include <color_fragment>
             float scorch = 0.72 + 0.28 * fract(sin(dot(vObjPos.xz, vec2(12.9898, 78.233))) * 43758.5453);
             diffuseColor.rgb *= scorch;`
          : `#include <color_fragment>
             float isSide = 1.0 - step(0.6, abs(vObjNorm.y));
             float floorBand = step(0.32, fract(vObjPos.y * 5.4));
             float colBand = step(0.36, fract((vObjPos.x + vObjPos.z) * 5.0));
             float windowMask = isSide * floorBand * colBand;
             diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.14, 0.21, 0.29), windowMask * 0.68);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        rubble
          ? `#include <roughnessmap_fragment>`
          : `#include <roughnessmap_fragment>
             float isSideR = 1.0 - step(0.6, abs(vObjNorm.y));
             float wMask = isSideR * step(0.32, fract(vObjPos.y * 5.4)) * step(0.36, fract((vObjPos.x + vObjPos.z) * 5.0));
             roughnessFactor = mix(roughnessFactor, 0.14, wMask);`,
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
        vec3 viewToFrag = vSceneWorldPos - cameraPosition;
        float distToFrag = length(viewToFrag);
        vec3 viewDirNorm = viewToFrag / max(distToFrag, 0.0001);
        gl_FragColor.rgb = applyAerialPerspective(gl_FragColor.rgb, distToFrag, vInstY, viewDirNorm, uSunDir);`,
      );
  };

  return mat;
}

export class ChunkManager {
  public readonly group = new THREE.Group();
  private worker: Worker;
  private activeChunks = new Map<string, ActiveChunk>();
  private inFlightKeys = new Set<string>();
  private completedQueue: ChunkGeometryPayload[] = [];
  private destroyedByChunk = new Map<string, Set<number>>();

  private terrainMaterial: THREE.MeshStandardMaterial;
  private intactMaterial: THREE.MeshStandardMaterial;
  private rubbleMaterial: THREE.MeshStandardMaterial;
  private unitBoxGeo: THREE.BoxGeometry;
  private rubbleGeo: THREE.CylinderGeometry;

  private seed = DEFAULT_WORLD_SEED;
  private chunkRadius = 3;
  private castShadows = true;
  private worldOriginOffset: THREE.Vector3;

  constructor(worldOriginOffset: THREE.Vector3) {
    this.worldOriginOffset = worldOriginOffset;
    this.group.name = 'TerrainChunks';

    this.terrainMaterial = createTerrainMaterial(worldOriginOffset);
    this.intactMaterial = createBuildingMaterial(worldOriginOffset, false);
    this.rubbleMaterial = createBuildingMaterial(worldOriginOffset, true);

    // Base unit box pivoted at bottom-center (y in [0..1])
    this.unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.unitBoxGeo.translate(0, 0.5, 0);

    // Flat jagged rubble mound geometry
    this.rubbleGeo = new THREE.CylinderGeometry(0.45, 0.72, 0.28, 7, 1);
    this.rubbleGeo.translate(0, 0.14, 0);

    this.worker = new Worker(new URL('./terrain.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (ev: MessageEvent<ChunkGeometryPayload>) => {
      const payload = ev.data;
      this.inFlightKeys.delete(payload.key);
      this.completedQueue.push(payload);
    };
  }

  public setSeed(newSeed: number): void {
    this.seed = newSeed;
    this.destroyedByChunk.clear();
    this.clearAllChunks();
  }

  public setQuality(chunkRadius: number, castShadows: boolean): void {
    const radiusChanged = this.chunkRadius !== chunkRadius;
    this.chunkRadius = chunkRadius;
    this.castShadows = castShadows;
    for (const chunk of this.activeChunks.values()) {
      chunk.mesh.receiveShadow = castShadows;
      if (chunk.intactMesh) {
        chunk.intactMesh.castShadow = castShadows;
        chunk.intactMesh.receiveShadow = castShadows;
      }
    }
    if (radiusChanged) {
      this.completedQueue.length = 0;
    }
  }

  public shiftOrigin(dx: number, dz: number): void {
    this.terrainMaterial.userData.uWorldOriginOffset.value.set(
      this.worldOriginOffset.x,
      this.worldOriginOffset.z,
    );
    this.intactMaterial.userData.uWorldOriginOffset.value.set(
      this.worldOriginOffset.x,
      this.worldOriginOffset.z,
    );
    this.rubbleMaterial.userData.uWorldOriginOffset.value.set(
      this.worldOriginOffset.x,
      this.worldOriginOffset.z,
    );

    for (const chunk of this.activeChunks.values()) {
      chunk.mesh.position.x -= dx;
      chunk.mesh.position.z -= dz;
      if (chunk.intactMesh) {
        chunk.intactMesh.position.x -= dx;
        chunk.intactMesh.position.z -= dz;
      }
      if (chunk.rubbleMesh) {
        chunk.rubbleMesh.position.x -= dx;
        chunk.rubbleMesh.position.z -= dz;
      }
    }
  }

  public update(
    jetWorldX: number,
    jetWorldZ: number,
    jetForwardWorld: THREE.Vector3,
    camera: THREE.PerspectiveCamera,
    maxUploadsThisFrame = 2,
  ): void {
    const centerCX = Math.floor(jetWorldX / CHUNK_SIZE);
    const centerCZ = Math.floor(jetWorldZ / CHUNK_SIZE);

    camera.updateMatrixWorld();
    _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreen);

    const desiredKeys = new Set<string>();
    const pending: PendingJob[] = [];

    for (let dz = -this.chunkRadius; dz <= this.chunkRadius; dz++) {
      for (let dx = -this.chunkRadius; dx <= this.chunkRadius; dx++) {
        const cx = centerCX + dx;
        const cz = centerCZ + dz;
        const key = `${cx},${cz}`;
        desiredKeys.add(key);

        const chebyshev = Math.max(Math.abs(dx), Math.abs(dz));
        const segments = chebyshev <= 1 ? 64 : chebyshev === 2 ? 32 : 16;

        const existing = this.activeChunks.get(key);
        if (existing && existing.segments === segments) {
          continue;
        }
        if (this.inFlightKeys.has(key)) {
          continue;
        }

        // Frustum-biased + forward-dot priority scoring
        const worldMidX = (cx + 0.5) * CHUNK_SIZE;
        const worldMidZ = (cz + 0.5) * CHUNK_SIZE;
        const localMidX = worldMidX - this.worldOriginOffset.x;
        const localMidZ = worldMidZ - this.worldOriginOffset.z;

        _minV.set(localMidX - CHUNK_SIZE * 0.5, -80, localMidZ - CHUNK_SIZE * 0.5);
        _maxV.set(localMidX + CHUNK_SIZE * 0.5, 420, localMidZ + CHUNK_SIZE * 0.5);
        _box.set(_minV, _maxV);
        const inFrustum = _frustum.intersectsBox(_box) ? 2.5 : 0;

        _chunkDir.set(worldMidX - jetWorldX, 0, worldMidZ - jetWorldZ);
        const dist = Math.max(_chunkDir.length(), 1);
        _chunkDir.divideScalar(dist);
        const forwardDot = _chunkDir.x * jetForwardWorld.x + _chunkDir.z * jetForwardWorld.z;

        const score = inFrustum + forwardDot * 1.4 - chebyshev * 0.85;
        pending.push({ key, chunkX: cx, chunkZ: cz, segments, score });
      }
    }

    // Recycle out-of-range chunks immediately and dispose GPU memory cleanly
    for (const [key, chunk] of this.activeChunks.entries()) {
      if (!desiredKeys.has(key)) {
        this.disposeChunk(chunk);
        this.activeChunks.delete(key);
      }
    }

    // Dispatch highest-priority worker requests (keep <= 8 in flight)
    pending.sort((a, b) => b.score - a.score);
    for (const job of pending) {
      if (this.inFlightKeys.size >= 8) break;
      this.inFlightKeys.add(job.key);
      this.worker.postMessage({
        type: 'generate',
        key: job.key,
        chunkX: job.chunkX,
        chunkZ: job.chunkZ,
        segments: job.segments,
        seed: this.seed,
      });
    }

    // Upload at most 1–2 finished chunk geometries per frame to prevent stutter
    let uploaded = 0;
    while (this.completedQueue.length > 0 && uploaded < maxUploadsThisFrame) {
      const payload = this.completedQueue.shift()!;
      if (!desiredKeys.has(payload.key)) continue;

      const old = this.activeChunks.get(payload.key);
      if (old) {
        this.disposeChunk(old);
        this.activeChunks.delete(payload.key);
      }

      const chunk = this.mountChunk(payload);
      this.activeChunks.set(payload.key, chunk);
      uploaded++;
    }
  }

  private mountChunk(payload: ChunkGeometryPayload): ActiveChunk {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(payload.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(payload.normals, 3));
    geo.setIndex(new THREE.BufferAttribute(payload.indices, 1));
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, this.terrainMaterial);
    mesh.name = `Chunk_${payload.key}`;
    mesh.position.set(
      payload.chunkX * CHUNK_SIZE - this.worldOriginOffset.x,
      0,
      payload.chunkZ * CHUNK_SIZE - this.worldOriginOffset.z,
    );
    mesh.receiveShadow = this.castShadows;
    mesh.castShadow = false;
    this.group.add(mesh);

    const destroyedSet = this.destroyedByChunk.get(payload.key);
    const intactList: TargetSpec[] = [];
    const rubbleList: TargetSpec[] = [];

    for (const target of payload.targets) {
      if (destroyedSet?.has(target.localId)) {
        rubbleList.push(target);
      } else {
        intactList.push(target);
      }
    }

    const totalTargets = payload.targets.length;
    let intactMesh: THREE.InstancedMesh | null = null;
    let rubbleMesh: THREE.InstancedMesh | null = null;
    const intactIndexByLocalId = new Map<number, number>();
    const rubbleIndexByLocalId = new Map<number, number>();

    if (totalTargets > 0) {
      // Allocate capacity = totalTargets on both InstancedMeshes so individual targets can swap to rubble without reallocating buffers
      intactMesh = new THREE.InstancedMesh(this.unitBoxGeo, this.intactMaterial, totalTargets);
      intactMesh.count = intactList.length;
      intactMesh.castShadow = this.castShadows;
      intactMesh.receiveShadow = this.castShadows;
      intactMesh.frustumCulled = false;

      rubbleMesh = new THREE.InstancedMesh(this.rubbleGeo, this.rubbleMaterial, totalTargets);
      rubbleMesh.count = rubbleList.length;
      rubbleMesh.castShadow = false;
      rubbleMesh.receiveShadow = this.castShadows;
      rubbleMesh.frustumCulled = false;

      intactList.forEach((t, idx) => {
        intactIndexByLocalId.set(t.localId, idx);
        this.applyTargetMatrix(intactMesh!, idx, t, false);
      });
      rubbleList.forEach((t, idx) => {
        rubbleIndexByLocalId.set(t.localId, idx);
        this.applyTargetMatrix(rubbleMesh!, idx, t, true);
      });

      intactMesh.instanceMatrix.needsUpdate = true;
      if (intactMesh.instanceColor) intactMesh.instanceColor.needsUpdate = true;
      rubbleMesh.instanceMatrix.needsUpdate = true;

      this.group.add(intactMesh);
      this.group.add(rubbleMesh);
    }

    return {
      key: payload.key,
      chunkX: payload.chunkX,
      chunkZ: payload.chunkZ,
      segments: payload.segments,
      mesh,
      targets: payload.targets,
      intactMesh,
      rubbleMesh,
      intactIndexByLocalId,
      rubbleIndexByLocalId,
    };
  }

  private applyTargetMatrix(
    instMesh: THREE.InstancedMesh,
    index: number,
    t: TargetSpec,
    isRubble: boolean,
  ): void {
    const lx = t.worldX - this.worldOriginOffset.x;
    const lz = t.worldZ - this.worldOriginOffset.z;
    _dummy.position.set(lx, t.worldY, lz);
    _dummy.rotation.set(0, t.yaw, 0);

    if (isRubble) {
      _dummy.scale.set(t.width * 1.15, Math.max(4, t.height * 0.2), t.depth * 1.15);
    } else {
      _dummy.scale.set(t.width, t.height, t.depth);
    }
    _dummy.updateMatrix();
    instMesh.setMatrixAt(index, _dummy.matrix);

    if (!isRubble) {
      if (t.kind === 'tower') {
        _color.setRGB(0.68 + t.tint * 0.14, 0.72 + t.tint * 0.12, 0.77 + t.tint * 0.1);
      } else if (t.kind === 'hangar') {
        _color.setRGB(0.45 + t.tint * 0.12, 0.48 + t.tint * 0.1, 0.44);
      } else if (t.kind === 'depot') {
        _color.setRGB(0.68, 0.44 + t.tint * 0.15, 0.34);
      } else {
        _color.setRGB(0.56 + t.tint * 0.18, 0.56 + t.tint * 0.15, 0.54 + t.tint * 0.12);
      }
      instMesh.setColorAt(index, _color);
    }
  }

  /**
   * Damages intact buildings in world-space blast radius and swaps them to scorched rubble mounds.
   */
  public damageTargetsInRadius(worldX: number, worldZ: number, blastRadius: number): TargetHitResult {
    let destroyedCount = 0;
    let scoreAwarded = 0;
    const hitPositions: THREE.Vector3[] = [];
    const rSq = blastRadius * blastRadius;

    for (const chunk of this.activeChunks.values()) {
      const cMinX = chunk.chunkX * CHUNK_SIZE - blastRadius;
      const cMaxX = (chunk.chunkX + 1) * CHUNK_SIZE + blastRadius;
      const cMinZ = chunk.chunkZ * CHUNK_SIZE - blastRadius;
      const cMaxZ = (chunk.chunkZ + 1) * CHUNK_SIZE + blastRadius;
      if (worldX < cMinX || worldX > cMaxX || worldZ < cMinZ || worldZ > cMaxZ) continue;
      if (!chunk.intactMesh || !chunk.rubbleMesh) continue;

      let destroyedSet = this.destroyedByChunk.get(chunk.key);
      let chunkModified = false;

      for (const target of chunk.targets) {
        if (destroyedSet?.has(target.localId)) continue;
        const dx = target.worldX - worldX;
        const dz = target.worldZ - worldZ;
        if (dx * dx + dz * dz > rSq) continue;

        if (!destroyedSet) {
          destroyedSet = new Set<number>();
          this.destroyedByChunk.set(chunk.key, destroyedSet);
        }
        destroyedSet.add(target.localId);
        destroyedCount++;
        scoreAwarded += target.kind === 'tower' ? 300 : target.kind === 'depot' ? 250 : 150;
        hitPositions.push(
          new THREE.Vector3(
            target.worldX - this.worldOriginOffset.x,
            target.worldY + target.height * 0.35,
            target.worldZ - this.worldOriginOffset.z,
          ),
        );

        // Hide intact instance cleanly by swapping with last active intact instance
        const intactIdx = chunk.intactIndexByLocalId.get(target.localId);
        if (intactIdx !== undefined) {
          const lastIdx = chunk.intactMesh.count - 1;
          if (intactIdx !== lastIdx) {
            const swapMat = new THREE.Matrix4();
            const swapCol = new THREE.Color();
            chunk.intactMesh.getMatrixAt(lastIdx, swapMat);
            chunk.intactMesh.setMatrixAt(intactIdx, swapMat);
            if (chunk.intactMesh.instanceColor) {
              chunk.intactMesh.getColorAt(lastIdx, swapCol);
              chunk.intactMesh.setColorAt(intactIdx, swapCol);
            }
            for (const [lid, idx] of chunk.intactIndexByLocalId.entries()) {
              if (idx === lastIdx) {
                chunk.intactIndexByLocalId.set(lid, intactIdx);
                break;
              }
            }
          }
          chunk.intactIndexByLocalId.delete(target.localId);
          chunk.intactMesh.count = Math.max(0, lastIdx);
        }

        // Append scorched rubble instance
        const rubbleIdx = chunk.rubbleMesh.count;
        chunk.rubbleMesh.count = rubbleIdx + 1;
        chunk.rubbleIndexByLocalId.set(target.localId, rubbleIdx);
        this.applyTargetMatrix(chunk.rubbleMesh, rubbleIdx, target, true);
        chunkModified = true;
      }

      if (chunkModified) {
        chunk.intactMesh.instanceMatrix.needsUpdate = true;
        if (chunk.intactMesh.instanceColor) chunk.intactMesh.instanceColor.needsUpdate = true;
        chunk.rubbleMesh.instanceMatrix.needsUpdate = true;
      }
    }

    return { destroyedCount, scoreAwarded, hitPositions };
  }

  public getActiveChunkCount(): number {
    return this.activeChunks.size;
  }

  private disposeChunk(chunk: ActiveChunk): void {
    this.group.remove(chunk.mesh);
    chunk.mesh.geometry.dispose();
    if (chunk.intactMesh) {
      this.group.remove(chunk.intactMesh);
      chunk.intactMesh.dispose();
    }
    if (chunk.rubbleMesh) {
      this.group.remove(chunk.rubbleMesh);
      chunk.rubbleMesh.dispose();
    }
  }

  private clearAllChunks(): void {
    this.completedQueue.length = 0;
    this.inFlightKeys.clear();
    for (const chunk of this.activeChunks.values()) {
      this.disposeChunk(chunk);
    }
    this.activeChunks.clear();
  }

  public dispose(): void {
    this.worker.terminate();
    this.clearAllChunks();
    this.terrainMaterial.dispose();
    this.intactMaterial.dispose();
    this.rubbleMaterial.dispose();
    this.unitBoxGeo.dispose();
    this.rubbleGeo.dispose();
  }
}
