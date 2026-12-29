import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createSkyDome, SkyDomeHandle, SUN_DIRECTION } from './shaders/atmosphere';
import { PostFXPipeline } from './render/PostFXPipeline';
import {
  createProceduralTextureBundle,
  ProceduralTextureBundle,
} from './textures/proceduralTextures';
import { DestructibleCity, RaycastHitInfo } from './world/DestructibleCity';
import { DemolitionSystem, BlastFeedback } from './tools/DemolitionSystem';
import { SoundEngine } from './audio/SoundEngine';
import {
  GamePhase,
  HudSnapshot,
  MapId,
  QualityPreset,
  ToolId,
} from './types';

function detectSoftwareWebGL(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      const str = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
      if (/swiftshader|llvmpipe|softpipe|software/i.test(str)) {
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

export class AftershockEngine {
  private readonly host: HTMLElement;
  private readonly onHudUpdate: (snap: HudSnapshot) => void;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly isSoftwareGl: boolean;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly envRT: THREE.WebGLRenderTarget;

  private readonly skyDome: SkyDomeHandle;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly textures: ProceduralTextureBundle;
  private readonly city: DestructibleCity;
  private readonly demolition: DemolitionSystem;
  private readonly sound: SoundEngine;
  private readonly postFx: PostFXPipeline;

  private readonly groundMesh: THREE.Mesh;
  private readonly skylineGroup = new THREE.Group();
  private readonly resizeObserver: ResizeObserver;

  // Simulation state
  private phase: GamePhase = 'title';
  private mapId: MapId = 'downtown';
  private tool: ToolId = 'rocket';
  private quality: QualityPreset = 'high';
  private flyMode = false;

  // Player kinematics
  private readonly playerPos = new THREE.Vector3(0, 2.2, 14);
  private readonly playerVel = new THREE.Vector3();
  private yaw = 0; // radians (0 = looking -Z)
  private pitch = 0.08;
  private grounded = true;

  // Camera FX
  private trauma = 0;
  private exposureFlash = 0;
  private hitstopRemaining = 0;
  private orbitTime = 0;

  // Input state
  private readonly keysPressed = new Set<string>();
  private pointerLocked = false;
  private isDraggingLook = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private dragDistAccumulator = 0;
  private touchMoveVec = { x: 0, z: 0 };

  // Aiming probe cache
  private currentAimHit: RaycastHitInfo | null = null;
  private readonly _rayDir = new THREE.Vector3();
  private readonly _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly _forward = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();

  // Loop management
  private disposed = false;
  private rafId: number | null = null;
  private timeoutId: number | null = null;
  private lastTimeMs = 0;
  private hudEmitAccum = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private measuredFps = 60;
  private totalFrames = 0;

  constructor(host: HTMLElement, onHudUpdate: (snap: HudSnapshot) => void) {
    this.host = host;
    this.onHudUpdate = onHudUpdate;

    // 1. WebGL2 Renderer
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.isSoftwareGl = detectSoftwareWebGL(this.renderer);
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));

    const rect = this.host.getBoundingClientRect();
    const initW = Math.max(1, Math.floor(rect.width || window.innerWidth));
    const initH = Math.max(1, Math.floor(rect.height || window.innerHeight));
    this.renderer.setSize(initW, initH, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.host.appendChild(this.renderer.domElement);

    // 2. Scene, Camera, Environment & Fog
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x9cb3c9, 0.0046);

    this.camera = new THREE.PerspectiveCamera(64, initW / initH, 0.15, 1400);

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRT = this.pmremGenerator.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.65;
    roomEnv.dispose();

    // 3. Sky Dome & Warm/Cool Lighting Rig
    this.skyDome = createSkyDome(SUN_DIRECTION);
    this.scene.add(this.skyDome.mesh);

    this.hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x334155, 0.72);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.55);
    this.sunLight.position.copy(SUN_DIRECTION).multiplyScalar(110);
    this.sunLight.castShadow = !this.isSoftwareGl;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 230;
    const d = 58;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.target.position.set(0, 0, -28);
    this.scene.add(this.sunLight, this.sunLight.target);

    // 4. Procedural Textures, City Plaza & Distant Horizon Skyline Silhouettes
    this.textures = createProceduralTextureBundle(this.renderer.capabilities.getMaxAnisotropy());

    const groundGeo = new THREE.PlaneGeometry(380, 380);
    groundGeo.rotateX(-Math.PI * 0.5);
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.asphaltMap,
      bumpMap: this.textures.asphaltBump,
      bumpScale: 0.03,
      roughness: 0.88,
      metalness: 0.04,
    });
    this.groundMesh = new THREE.Mesh(groundGeo, groundMat);
    this.groundMesh.receiveShadow = !this.isSoftwareGl;
    this.scene.add(this.groundMesh);

    this.buildDistantSkylineRing();

    // 5. Physics City, Demolition Arsenal, Sound & PostFX
    this.sound = new SoundEngine();
    this.city = new DestructibleCity(this.scene, this.textures, !this.isSoftwareGl);
    this.demolition = new DemolitionSystem(this.scene, this.city, this.sound, this.textures);
    this.postFx = new PostFXPipeline(this.renderer, this.scene, this.camera, this.isSoftwareGl);
    this.postFx.setSize(initW, initH);

    // Quality baseline
    this.setQuality(this.isSoftwareGl ? 'low' : 'high');

    // 6. ResizeObserver & Listeners
    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(1, Math.floor(entry.contentRect.width));
        const h = Math.max(1, Math.floor(entry.contentRect.height));
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(w, h, false);
        this.postFx.setSize(w, h);
      }
    });
    this.resizeObserver.observe(this.host);

    this.bindEvents();
    this.registerDebugApi();

    // Boot map + start loop
    void this.initWorld();
  }

  private buildDistantSkylineRing(): void {
    const silhouetteMat = new THREE.MeshStandardMaterial({
      color: 0x3b4c63,
      roughness: 0.9,
      metalness: 0.1,
    });
    const ringRadius = 115;
    const count = 26;
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const mesh = new THREE.InstancedMesh(boxGeo, silhouetteMat, count);
    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();

    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2;
      const dist = ringRadius + ((i * 19) % 35);
      const w = 10 + ((i * 7) % 10);
      const h = 18 + ((i * 23) % 44);
      const d = 10 + ((i * 11) % 10);
      pos.set(Math.cos(ang) * dist, h * 0.5, Math.sin(ang) * dist - 20);
      quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -ang);
      scale.set(w, h, d);
      mat4.compose(pos, quat, scale);
      mesh.setMatrixAt(i, mat4);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.skylineGroup.add(mesh);
    this.scene.add(this.skylineGroup);
  }

  private async initWorld(): Promise<void> {
    await this.loadMap(this.mapId);

    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      this.startGame();
    } else {
      this.syncBodyState('title');
    }

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    if (window.__GAME_DEBUG__) {
      window.__GAME_DEBUG__.ready = true;
    }

    this.emitHudSnapshot();
    this.lastTimeMs = performance.now();
    this.scheduleNextTick();
  }

  public async loadMap(mapId: MapId): Promise<void> {
    this.mapId = mapId;
    this.demolition.reset();
    await this.city.build(mapId);
    const bp = this.city.blueprint;
    this.playerPos.set(bp.spawnPosition[0], bp.spawnPosition[1], bp.spawnPosition[2]);
    this.playerVel.set(0, 0, 0);
    this.yaw = bp.spawnYawRad;
    this.pitch = -0.02;
    this.grounded = true;
    this.emitHudSnapshot();
  }

  public startGame(): void {
    this.sound.unlock();
    this.phase = 'playing';
    this.syncBodyState('playing');
    const bp = this.city.blueprint;
    if (bp) {
      this.playerPos.set(bp.spawnPosition[0], bp.spawnPosition[1], bp.spawnPosition[2]);
      this.yaw = bp.spawnYawRad;
      this.pitch = -0.02;
    }
    this.playerVel.set(0, 0, 0);
    this.keysPressed.clear();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    this.emitHudSnapshot();
  }

  public pauseGame(): void {
    if (this.phase !== 'playing') return;
    this.phase = 'paused';
    this.syncBodyState('paused');
    this.keysPressed.clear();
    this.demolition.setGrappleReeling(false);
    if (document.pointerLockElement === this.renderer.domElement) {
      document.exitPointerLock?.();
    }
    this.emitHudSnapshot();
  }

  public resumeGame(): void {
    if (this.phase !== 'paused') return;
    this.sound.unlock();
    this.phase = 'playing';
    this.syncBodyState('playing');
    this.keysPressed.clear();
    this.emitHudSnapshot();
  }

  public returnToTitle(): void {
    this.phase = 'title';
    this.syncBodyState('title');
    this.keysPressed.clear();
    this.demolition.setGrappleReeling(false);
    if (document.pointerLockElement === this.renderer.domElement) {
      document.exitPointerLock?.();
    }
    this.emitHudSnapshot();
  }

  public async rebuildCity(): Promise<void> {
    this.sound.unlock();
    await this.loadMap(this.mapId);
    if (this.phase === 'paused') {
      this.resumeGame();
    }
  }

  public setTool(tool: ToolId): void {
    this.tool = tool;
    if (tool !== 'grapple') {
      this.demolition.setGrappleReeling(false);
    }
    if (tool !== 'airstrike') {
      this.demolition.updateStrikePreview(false, null);
    }
    this.emitHudSnapshot();
  }

  public toggleFlyMode(): void {
    this.flyMode = !this.flyMode;
    this.playerVel.y = 0;
    this.emitHudSnapshot();
  }

  public toggleMute(): void {
    this.sound.unlock();
    this.sound.setMuted(!this.sound.isMuted());
    this.emitHudSnapshot();
  }

  public setQuality(q: QualityPreset): void {
    this.quality = q;
    const allowShadows = !this.isSoftwareGl && q !== 'low';
    this.renderer.shadowMap.enabled = allowShadows;
    this.sunLight.castShadow = allowShadows;
    this.city.setShadowsEnabled(allowShadows);

    const allowPostFx = !this.isSoftwareGl && q !== 'low';
    this.postFx.setEnabled(allowPostFx, this.renderer);

    const pr =
      this.isSoftwareGl || q === 'low'
        ? 1
        : q === 'medium'
          ? Math.min(window.devicePixelRatio || 1, 1.5)
          : Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(pr);
    this.emitHudSnapshot();
  }

  public triggerPrimaryAction(): void {
    if (this.phase !== 'playing') return;
    this.sound.unlock();

    this.computeCameraForward(this._rayDir);
    const muzzle = this.playerPos
      .clone()
      .addScaledVector(this._rayDir, 1.8)
      .add(new THREE.Vector3(0, -0.18, 0));

    if (this.tool === 'rocket') {
      this.demolition.fireRocket(muzzle, this._rayDir);
    } else if (this.tool === 'c4') {
      if (this.currentAimHit) {
        this.demolition.plantC4(this.currentAimHit);
      }
    } else if (this.tool === 'grapple') {
      if (this.demolition.isGrappleActive()) {
        this.demolition.releaseGrapple();
      } else if (this.currentAimHit) {
        this.demolition.attachGrapple(this.playerPos, this.currentAimHit);
      }
    } else if (this.tool === 'airstrike') {
      const target = this.getStrikeTargetPoint();
      if (target) {
        this.demolition.callBunkerBuster(target);
      }
    }

    this.emitHudSnapshot();
  }

  public triggerSecondaryAction(): void {
    if (this.phase !== 'playing') return;
    this.sound.unlock();

    if (this.tool === 'c4' || this.demolition.getC4Count() > 0) {
      const fb = this.demolition.detonateAllC4();
      if (fb) this.applyFeedback(fb);
    } else if (this.tool === 'grapple' && this.demolition.isGrappleActive()) {
      this.demolition.setGrappleReeling(true);
    }
    this.emitHudSnapshot();
  }

  public releaseSecondaryAction(): void {
    this.demolition.setGrappleReeling(false);
  }

  public setTouchMove(x: number, z: number): void {
    this.touchMoveVec.x = x;
    this.touchMoveVec.z = z;
  }

  public setTouchLookDelta(dx: number, dy: number): void {
    this.yaw -= dx * 0.0045;
    this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch - dy * 0.0045));
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync !== 'function') {
      this.timeoutId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!sync) {
      this.timeoutId = window.setTimeout(cb, 80);
      return;
    }
    const poll = () => {
      if (this.disposed) {
        gl.deleteSync(sync);
        return;
      }
      const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.timeoutId = window.setTimeout(poll, 5);
      } else {
        gl.deleteSync(sync);
        this.timeoutId = window.setTimeout(cb, 80);
      }
    };
    this.timeoutId = window.setTimeout(poll, 5);
  }

  private scheduleNextTick(): void {
    if (this.disposed) return;

    if (this.isSoftwareGl) {
      const tick = () => {
        if (this.disposed) return;
        this.runFrame(performance.now());
        this.afterDraw(tick);
      };
      this.timeoutId = window.setTimeout(tick, 80);
    } else {
      const loop = (now: number) => {
        if (this.disposed) return;
        this.runFrame(now);
        this.rafId = window.requestAnimationFrame(loop);
      };
      this.rafId = window.requestAnimationFrame(loop);
    }
  }

  private runFrame(nowMs: number): void {
    const rawDt = Math.max(0.001, (nowMs - this.lastTimeMs) / 1000);
    this.lastTimeMs = nowMs;
    const dt = Math.min(rawDt, 0.05);

    this.totalFrames++;
    this.fpsAccum += rawDt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.5) {
      this.measuredFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    // Decay camera effects in real dt even during hitstop
    this.trauma = Math.max(0, this.trauma - dt * 1.45);
    this.exposureFlash = Math.max(0, this.exposureFlash - dt * 2.4);

    if (this.phase === 'title') {
      this.updateTitleCamera(dt);
    } else if (this.phase === 'playing') {
      this.updatePlayerMovement(dt);

      if (this.hitstopRemaining > 0) {
        this.hitstopRemaining = Math.max(0, this.hitstopRemaining - dt);
      } else {
        this.city.step(
          dt,
          (evt) => {
            if (evt.material === 'glass') {
              this.sound.playGlassShatter();
            } else {
              this.sound.playCollapseRumble(evt.energy);
            }
            if (Math.random() < 0.45) {
              this.demolition.spawnCollapseDust(evt.position);
            }
          },
          (secOrigin) => {
            const fb = this.demolition.triggerExplosion(secOrigin, 11.5, 95, 1.4);
            this.applyFeedback(fb);
          },
        );

        this.demolition.update(dt, this.playerPos, (fb) => {
          this.applyFeedback(fb);
        });
      }

      this.updateAimRaycast();
      this.applyPlayerCamera();
    }

    this.skyDome.update(this.camera.position);
    this.postFx.render(
      this.renderer,
      this.scene,
      this.camera,
      this.exposureFlash,
      this.trauma,
    );

    this.hudEmitAccum += dt;
    if (this.hudEmitAccum >= 0.15) {
      this.hudEmitAccum = 0;
      this.emitHudSnapshot();
    }
  }

  private updateTitleCamera(dt: number): void {
    this.orbitTime += dt * 0.22;
    const bp = this.city.blueprint;
    const cx = bp ? bp.orbitCenter[0] : 0;
    const cy = bp ? bp.orbitCenter[1] : 12;
    const cz = bp ? bp.orbitCenter[2] : -30;
    const radius = bp ? bp.orbitRadius : 48;
    const height = bp ? bp.orbitHeight : 22;

    const camX = cx + Math.sin(this.orbitTime) * radius;
    const camZ = cz + Math.cos(this.orbitTime) * radius;
    const camY = height + Math.sin(this.orbitTime * 1.4) * 3.5;

    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(cx, cy, cz);
  }

  private updatePlayerMovement(dt: number): void {
    // Keyboard look turn fallback (ArrowLeft / ArrowRight / ArrowUp / ArrowDown)
    const turnSpeed = 2.0;
    if (this.keysPressed.has('ArrowLeft')) this.yaw += turnSpeed * dt;
    if (this.keysPressed.has('ArrowRight')) this.yaw -= turnSpeed * dt;
    if (this.keysPressed.has('ArrowUp')) {
      this.pitch = Math.min(1.35, this.pitch + turnSpeed * 0.75 * dt);
    }
    if (this.keysPressed.has('ArrowDown')) {
      this.pitch = Math.max(-1.35, this.pitch - turnSpeed * 0.75 * dt);
    }

    let moveF = 0;
    let moveR = 0;
    if (this.keysPressed.has('KeyW')) moveF += 1;
    if (this.keysPressed.has('KeyS')) moveF -= 1;
    if (this.keysPressed.has('KeyD')) moveR += 1;
    if (this.keysPressed.has('KeyA')) moveR -= 1;

    moveF += this.touchMoveVec.z;
    moveR += this.touchMoveVec.x;

    this._forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).normalize();
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).normalize();

    const sprint = this.keysPressed.has('ShiftLeft') || this.keysPressed.has('ShiftRight');
    const speed = (this.flyMode ? 22 : 14) * (sprint ? 1.65 : 1.0);

    const wishLen = Math.hypot(moveF, moveR);
    if (wishLen > 0.01) {
      const inv = 1 / Math.max(1, wishLen);
      this.playerVel.x = (this._forward.x * moveF + this._right.x * moveR) * inv * speed;
      this.playerVel.z = (this._forward.z * moveF + this._right.z * moveR) * inv * speed;
    } else {
      const damp = Math.exp(-12 * dt);
      this.playerVel.x *= damp;
      this.playerVel.z *= damp;
    }

    if (this.flyMode) {
      let flyY = 0;
      if (this.keysPressed.has('Space')) flyY += 1;
      if (this.keysPressed.has('KeyC') || this.keysPressed.has('ControlLeft')) flyY -= 1;
      this.playerVel.y = flyY * 16;
      this.playerPos.addScaledVector(this.playerVel, dt);
      this.playerPos.y = Math.max(1.8, Math.min(95, this.playerPos.y));
    } else {
      if (this.keysPressed.has('Space') && this.grounded) {
        this.playerVel.y = 10.5;
        this.grounded = false;
      }
      this.playerVel.y -= 24.0 * dt;
      this.playerPos.addScaledVector(this.playerVel, dt);

      if (this.playerPos.y <= 2.2) {
        this.playerPos.y = 2.2;
        this.playerVel.y = 0;
        this.grounded = true;
      }
    }

    // Clamp player within city plaza arena
    this.playerPos.x = Math.max(-95, Math.min(95, this.playerPos.x));
    this.playerPos.z = Math.max(-95, Math.min(75, this.playerPos.z));
  }

  private updateAimRaycast(): void {
    this.computeCameraForward(this._rayDir);
    const maxRange = this.tool === 'grapple' ? 75 : this.tool === 'c4' ? 85 : 160;
    this.currentAimHit = this.city.raycast(this.playerPos, this._rayDir, maxRange);

    if (this.tool === 'airstrike') {
      const target = this.getStrikeTargetPoint();
      this.demolition.updateStrikePreview(Boolean(target), target);
    } else {
      this.demolition.updateStrikePreview(false, null);
    }
  }

  private getStrikeTargetPoint(): THREE.Vector3 | null {
    if (this.currentAimHit) {
      return this.currentAimHit.point.clone();
    }
    this.computeCameraForward(this._rayDir);
    if (this._rayDir.y < -0.04) {
      const t = (0 - this.playerPos.y) / this._rayDir.y;
      if (t > 2 && t < 160) {
        return new THREE.Vector3(
          this.playerPos.x + this._rayDir.x * t,
          0,
          this.playerPos.z + this._rayDir.z * t,
        );
      }
    }
    // Horizontal aim fallback onto plaza 46m ahead so Bunker Buster always responds cleanly
    const flatFwd = new THREE.Vector3(this._rayDir.x, 0, this._rayDir.z).normalize();
    return new THREE.Vector3(
      this.playerPos.x + flatFwd.x * 46,
      0,
      this.playerPos.z + flatFwd.z * 46,
    );
  }

  private applyPlayerCamera(): void {
    const shake = this.trauma * this.trauma;
    const jx = (Math.sin(performance.now() * 0.047) * 0.35) * shake;
    const jy = (Math.cos(performance.now() * 0.053) * 0.35) * shake;
    const roll = (Math.sin(performance.now() * 0.041) * 0.03) * shake;

    this.camera.position.set(
      this.playerPos.x + jx,
      this.playerPos.y + jy,
      this.playerPos.z,
    );
    this._euler.set(this.pitch + jy * 0.04, this.yaw + jx * 0.04, roll, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);
  }

  private computeCameraForward(out: THREE.Vector3): THREE.Vector3 {
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    return out.set(0, 0, -1).applyEuler(this._euler).normalize();
  }

  private applyFeedback(fb: BlastFeedback): void {
    this.trauma = Math.min(1, this.trauma + fb.trauma);
    this.exposureFlash = Math.min(1, Math.max(this.exposureFlash, fb.exposureFlash));
    this.hitstopRemaining = Math.max(this.hitstopRemaining, fb.hitstopSec);
  }

  private syncBodyState(state: GamePhase): void {
    document.body.dataset.state = state;
  }

  private emitHudSnapshot(): void {
    this.onHudUpdate({
      phase: this.phase,
      mapId: this.mapId,
      tool: this.tool,
      quality: this.quality,
      damagePct: this.city.getDamagePercentage(),
      displacedBlocks: this.city.getDisplacedCount(),
      totalBlocks: this.city.getTotalCount(),
      activeAwakeBlocks: this.city.getActiveAwakeCount(),
      c4Placed: this.demolition.getC4Count(),
      grappleActive: this.demolition.isGrappleActive(),
      grappleReeling: this.demolition.isGrappleReeling(),
      rangeM: this.currentAimHit ? Math.round(this.currentAimHit.distance) : null,
      aimMaterial: this.currentAimHit?.material ?? null,
      flyMode: this.flyMode,
      pointerLocked: this.pointerLocked,
      muted: this.sound.isMuted(),
      fps: this.measuredFps,
      shotsFired: this.demolition.getShotsFired(),
    });
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (this.phase === 'title') {
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        this.startGame();
      }
      return;
    }

    if (e.code === 'Escape' || e.code === 'KeyP') {
      e.preventDefault();
      if (this.phase === 'playing') this.pauseGame();
      else if (this.phase === 'paused') this.resumeGame();
      return;
    }

    if (this.phase !== 'playing') return;

    this.keysPressed.add(e.code);

    if (e.code === 'Digit1') this.setTool('rocket');
    else if (e.code === 'Digit2') this.setTool('c4');
    else if (e.code === 'Digit3') this.setTool('grapple');
    else if (e.code === 'Digit4') this.setTool('airstrike');
    else if (e.code === 'KeyF') this.triggerSecondaryAction();
    else if (e.code === 'KeyE') {
      if (this.demolition.isGrappleActive()) this.demolition.setGrappleReeling(true);
    } else if (e.code === 'KeyG') this.demolition.releaseGrapple();
    else if (e.code === 'KeyV') this.toggleFlyMode();
    else if (e.code === 'KeyR') void this.rebuildCity();
    else if (e.code === 'KeyM') this.toggleMute();
    else if (e.code === 'KeyJ') this.triggerPrimaryAction();
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keysPressed.delete(e.code);
    if (e.code === 'KeyE') {
      this.demolition.setGrappleReeling(false);
    }
  };

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (this.phase !== 'playing') return;
    if (e.target !== this.renderer.domElement) return;
    this.sound.unlock();

    if (e.button === 2) {
      e.preventDefault();
      this.triggerSecondaryAction();
      return;
    }

    if (e.button === 0) {
      if (!this.pointerLocked) {
        this.isDraggingLook = true;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        this.dragDistAccumulator = 0;
        // Request pointer lock on desktop clicks (harmlessly ignored in headless environments)
        try {
          this.renderer.domElement.requestPointerLock?.();
        } catch {
          // ignore
        }
      } else {
        this.triggerPrimaryAction();
      }
    }
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (this.phase !== 'playing') return;
    if (this.pointerLocked) {
      this.yaw -= e.movementX * 0.0022;
      this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch - e.movementY * 0.0022));
    } else if (this.isDraggingLook) {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.dragDistAccumulator += Math.abs(dx) + Math.abs(dy);
      this.yaw -= dx * 0.0035;
      this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch - dy * 0.0035));
    }
  };

  private readonly onMouseUp = (e: MouseEvent): void => {
    if (e.button === 2) {
      this.releaseSecondaryAction();
      return;
    }
    if (e.button === 0 && this.isDraggingLook) {
      this.isDraggingLook = false;
      // Short click without drag fires primary weapon immediately even without PointerLock!
      if (this.dragDistAccumulator < 8 && this.phase === 'playing') {
        this.triggerPrimaryAction();
      }
    }
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    if (this.phase === 'playing') e.preventDefault();
  };

  private readonly onPointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.renderer.domElement;
    this.emitHudSnapshot();
  };

  private readonly onBlur = (): void => {
    this.keysPressed.clear();
    this.isDraggingLook = false;
    this.demolition.setGrappleReeling(false);
  };

  private bindEvents(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('visibilitychange', this.onBlur);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);

    const canvas = this.renderer.domElement;
    canvas.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mouseup', this.onMouseUp);
    canvas.addEventListener('contextmenu', this.onContextMenu);
  }

  private registerDebugApi(): void {
    window.__GAME_DEBUG__ = {
      ready: false,
      isSoftwareGl: this.isSoftwareGl,
      getPhase: () => this.phase,
      getMapId: () => this.mapId,
      getTool: () => this.tool,
      getTotalFrames: () => this.totalFrames,
      getShotsFired: () => this.demolition.getShotsFired(),
      getSnapshot: () => ({
        phase: this.phase,
        mapId: this.mapId,
        tool: this.tool,
        quality: this.quality,
        damagePct: this.city.getDamagePercentage(),
        displacedBlocks: this.city.getDisplacedCount(),
        totalBlocks: this.city.getTotalCount(),
        activeAwakeBlocks: this.city.getActiveAwakeCount(),
        c4Placed: this.demolition.getC4Count(),
        grappleActive: this.demolition.isGrappleActive(),
        grappleReeling: this.demolition.isGrappleReeling(),
        rangeM: this.currentAimHit ? Math.round(this.currentAimHit.distance) : null,
        aimMaterial: this.currentAimHit?.material ?? null,
        flyMode: this.flyMode,
        pointerLocked: this.pointerLocked,
        muted: this.sound.isMuted(),
        fps: this.measuredFps,
        shotsFired: this.demolition.getShotsFired(),
      }),
      getPlayer: () => ({
        x: this.playerPos.x,
        y: this.playerPos.y,
        z: this.playerPos.z,
        yawDeg: Math.round((this.yaw * 180) / Math.PI),
        pitchDeg: Math.round((this.pitch * 180) / Math.PI),
        flyMode: this.flyMode,
      }),
      setQuality: (q) => this.setQuality(q),
      setTool: (t) => this.setTool(t),
      setMap: (m) => this.loadMap(m),
      firePrimary: () => this.triggerPrimaryAction(),
      fireSecondary: () => this.triggerSecondaryAction(),
      rebuild: () => this.rebuildCity(),
    };
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    if (this.timeoutId !== null) clearTimeout(this.timeoutId);

    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('visibilitychange', this.onBlur);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mouseup', this.onMouseUp);

    const canvas = this.renderer.domElement;
    canvas.removeEventListener('mousedown', this.onMouseDown);
    canvas.removeEventListener('contextmenu', this.onContextMenu);

    this.resizeObserver.disconnect();
    this.demolition.dispose();
    this.city.dispose();
    this.skyDome.dispose();
    this.textures.dispose();
    this.postFx.dispose();
    this.sound.dispose();

    this.groundMesh.geometry.dispose();
    (this.groundMesh.material as THREE.Material).dispose();
    this.skylineGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });

    this.envRT.dispose();
    this.pmremGenerator.dispose();
    this.renderer.dispose();
    if (canvas.parentElement) {
      canvas.parentElement.removeChild(canvas);
    }
  }
}
