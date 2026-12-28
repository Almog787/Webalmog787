import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  createInitialFighterState,
  getCompassHeadingDeg,
  getPitchDeg,
  getRollDeg,
  stepFlightPhysics,
  type FighterState,
  type FlightInput,
} from './aircraft/flightPhysics';
import { FighterJet } from './aircraft/FighterJet';
import { ProceduralSoundEngine } from './audio/soundEngine';
import { OrdnanceSystem, solveBallisticCCIP } from './combat/OrdnanceSystem';
import { PostFXPipeline } from './render/PostFXPipeline';
import { createSkyDome, SUN_DIRECTION, type SkyDomeHandle } from './shaders/atmosphere';
import {
  QUALITY_CONFIGS,
  type GamePhase,
  type HudSnapshot,
  type QualityPreset,
} from './types';
import { ChunkManager } from './world/ChunkManager';
import { Ocean } from './world/Ocean';
import { DEFAULT_WORLD_SEED } from './world/terrainMath';
import { VolumetricClouds } from './world/VolumetricClouds';

const ORIGIN_SHIFT_THRESHOLD = 2000;
const FIXED_STEP = 1 / 60;
const _vFwd = new THREE.Vector3();
const _vUp = new THREE.Vector3();
const _vDesiredCamPos = new THREE.Vector3();
const _vLookTarget = new THREE.Vector3();
const _qCamTarget = new THREE.Quaternion();
const _mLook = new THREE.Matrix4();
const _projVec = new THREE.Vector3();
const _vLightRight = new THREE.Vector3();
const _vLightUp = new THREE.Vector3();
const _vLightDir = new THREE.Vector3();

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class FlightSimEngine {
  private readonly container: HTMLElement;
  private readonly onHudUpdate: (snapshot: HudSnapshot) => void;
  private readonly isSoftwareGl: boolean;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly envTexture: THREE.Texture;

  private readonly worldOriginOffset = new THREE.Vector3(0, 0, 0);
  private readonly skyDome: SkyDomeHandle;
  private readonly chunkManager: ChunkManager;
  private readonly ocean: Ocean;
  private readonly clouds: VolumetricClouds;
  private readonly postFX: PostFXPipeline;
  private readonly jet: FighterJet;
  private readonly ordnance: OrdnanceSystem;
  private readonly sound: ProceduralSoundEngine;

  private fighterState: FighterState;
  private phase: GamePhase = 'title';
  private quality: QualityPreset = 'high';
  private seed = DEFAULT_WORLD_SEED;
  private score = 0;
  private targetsDestroyed = 0;
  private shotsFired = 0;

  private readonly heldKeys = new Set<string>();
  private readonly touchInput: Partial<FlightInput> = {};
  private mouseSteerEnabled = false;
  private mouseNdcX = 0;
  private mouseNdcY = 0;

  private readonly chasePos = new THREE.Vector3();
  private readonly chaseQuat = new THREE.Quaternion();
  private cameraTrauma = 0;
  private exposureFlash = 0;
  private hitstopRemaining = 0;

  private elapsedSec = 0;
  private accumulator = 0;
  private lastTimeMs = 0;
  private hudEmitAccum = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private currentFps = 60;
  private totalFrames = 0;

  private frameHandle = 0;
  private isTimeoutHandle = false;
  private disposed = false;
  private resizeObserver: ResizeObserver;

  constructor(container: HTMLElement, onHudUpdate: (snapshot: HudSnapshot) => void) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.isSoftwareGl = detectSoftwareWebGL();

    const width = Math.max(container.clientWidth, window.innerWidth, 320);
    const height = Math.max(container.clientHeight, window.innerHeight, 240);

    // Default quality preset (still respects GPU vs software WebGL rendering cost)
    this.quality = this.isSoftwareGl ? 'low' : 'high';
    const qCfg = QUALITY_CONFIGS[this.quality];

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, qCfg.dprCap),
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl && qCfg.shadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(64, width / height, 1.0, 12000);

    // Zero-asset studio/sky environment reflection map for PBR metals & glass
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTexture;
    pmrem.dispose();

    // Warm golden directional key light + cool sky/ground fill
    this.sunLight = new THREE.DirectionalLight(0xffcf96, 2.05);
    this.sunLight.position.copy(SUN_DIRECTION).multiplyScalar(1200);
    this.sunLight.castShadow = !this.isSoftwareGl && qCfg.shadows;
    this.sunLight.shadow.mapSize.set(qCfg.shadowMapSize, qCfg.shadowMapSize);
    this.sunLight.shadow.camera.near = 50;
    this.sunLight.shadow.camera.far = 2800;
    const shadowHalf = 360;
    this.sunLight.shadow.camera.left = -shadowHalf;
    this.sunLight.shadow.camera.right = shadowHalf;
    this.sunLight.shadow.camera.top = shadowHalf;
    this.sunLight.shadow.camera.bottom = -shadowHalf;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x8ec5fc, 0x1b241c, 0.45);
    this.scene.add(this.hemiLight);

    // World & Simulation Subsystems
    this.skyDome = createSkyDome(SUN_DIRECTION);
    this.scene.add(this.skyDome.mesh);

    this.chunkManager = new ChunkManager(this.worldOriginOffset);
    this.scene.add(this.chunkManager.group);

    this.ocean = new Ocean(this.worldOriginOffset);
    this.scene.add(this.ocean.mesh);

    this.clouds = new VolumetricClouds(width, height);
    this.clouds.configure(
      !this.isSoftwareGl && qCfg.cloudSteps > 0,
      qCfg.cloudSteps,
      qCfg.cloudResolutionScale,
      width,
      height,
    );

    this.jet = new FighterJet();
    this.scene.add(this.jet.group);

    this.ordnance = new OrdnanceSystem();
    this.scene.add(this.ordnance.group);

    this.postFX = new PostFXPipeline(this.renderer, this.scene, this.camera, this.isSoftwareGl);
    this.postFX.setEnabled(!this.isSoftwareGl && qCfg.postFX, this.renderer);
    this.postFX.setSize(width, height);

    this.sound = new ProceduralSoundEngine();
    this.fighterState = createInitialFighterState(this.seed);
    this.resetCameraBehindJet();

    // Check URL ?autostart=1 parameter
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      this.setPhase('playing');
    } else {
      this.setPhase('title');
    }

    // Apply initial quality configuration
    this.applyQuality(this.quality);

    // Pre-warm WebGL shaders on GPU devices
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Bind Window Input & ResizeObserver
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    // Expose clean read/test debug handle for automated checks
    (window as unknown as Record<string, unknown>).__GAME_DEBUG__ = {
      ready: true,
      isSoftwareGl: this.isSoftwareGl,
      getPhase: () => this.phase,
      getTotalFrames: () => this.totalFrames,
      getShotsFired: () => this.shotsFired,
      getActiveChunks: () => this.chunkManager.getActiveChunkCount(),
      getWorldOriginOffset: () => ({
        x: this.worldOriginOffset.x,
        y: this.worldOriginOffset.y,
        z: this.worldOriginOffset.z,
      }),
      getAircraft: () => ({
        x: this.fighterState.position.x,
        y: this.fighterState.position.y,
        z: this.fighterState.position.z,
        speed: this.fighterState.speed,
        pitchDeg: getPitchDeg(this.fighterState.quaternion),
        rollDeg: getRollDeg(this.fighterState.quaternion),
        headingDeg: getCompassHeadingDeg(this.fighterState.quaternion),
        bombsRemaining: this.ordnance.getBombsRemaining(),
        score: this.score,
        targetsDestroyed: this.targetsDestroyed,
      }),
      setQuality: (q: QualityPreset) => this.setQuality(q),
      dropBomb: () => this.triggerBombDrop(),
    };

    // Initial chunk warmup so title flyover & instant start render terrain immediately
    this.updateTerrainStreaming(4);
    this.emitHudSnapshot();

    this.lastTimeMs = performance.now();
    this.scheduleNextTick();
  }

  public startGame(): void {
    this.sound.unlock();
    this.heldKeys.clear();
    if (this.phase === 'title') {
      this.respawn();
    }
    this.setPhase('playing');
  }

  public resumeGame(): void {
    this.sound.unlock();
    this.heldKeys.clear();
    this.setPhase('playing');
  }

  public pauseGame(): void {
    this.heldKeys.clear();
    this.sound.updateEngine(0, false, false);
    this.setPhase('paused');
  }

  public returnToTitle(): void {
    this.heldKeys.clear();
    this.sound.updateEngine(0, false, false);
    this.respawn();
    this.setPhase('title');
  }

  public respawn(): void {
    this.worldOriginOffset.set(0, 0, 0);
    this.fighterState = createInitialFighterState(this.seed);
    this.ordnance.reset();
    this.chunkManager.shiftOrigin(0, 0);
    this.ocean.update(this.elapsedSec, 0, 0);
    this.cameraTrauma = 0;
    this.exposureFlash = 0;
    this.hitstopRemaining = 0;
    this.resetCameraBehindJet();
    this.updateTerrainStreaming(4);
    this.emitHudSnapshot();
  }

  public regenerateWorld(): void {
    this.seed = Math.floor(1000 + Math.random() * 89000);
    this.score = 0;
    this.targetsDestroyed = 0;
    this.shotsFired = 0;
    this.chunkManager.setSeed(this.seed);
    this.ocean.setSeed(this.seed);
    this.respawn();
  }

  public setQuality(preset: QualityPreset): void {
    this.quality = preset;
    this.applyQuality(preset);
    this.emitHudSnapshot();
  }

  public toggleMute(): void {
    this.sound.unlock();
    this.sound.setMuted(!this.sound.isMuted());
    this.emitHudSnapshot();
  }

  public toggleAutoLevel(): void {
    this.fighterState.autoLevel = !this.fighterState.autoLevel;
    this.emitHudSnapshot();
  }

  public setTouchControl(key: keyof FlightInput, active: boolean): void {
    if (key === 'mouseSteerX' || key === 'mouseSteerY') return;
    this.touchInput[key] = active;
  }

  public triggerBombDrop(): void {
    if (this.phase !== 'playing') return;
    this.sound.unlock();
    const dropped = this.ordnance.dropBomb(
      this.fighterState.position,
      this.fighterState.velocity,
      this.fighterState.quaternion,
    );
    if (dropped) {
      this.shotsFired++;
      this.sound.playBombDrop();
      this.emitHudSnapshot();
    }
  }

  private applyQuality(preset: QualityPreset): void {
    const cfg = QUALITY_CONFIGS[preset];
    const width = Math.max(this.container.clientWidth, 320);
    const height = Math.max(this.container.clientHeight, 240);

    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, cfg.dprCap),
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl && cfg.shadows;

    this.sunLight.castShadow = !this.isSoftwareGl && cfg.shadows;
    if (this.sunLight.shadow.mapSize.width !== cfg.shadowMapSize) {
      this.sunLight.shadow.mapSize.set(cfg.shadowMapSize, cfg.shadowMapSize);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }

    this.chunkManager.setQuality(cfg.chunkRadius, !this.isSoftwareGl && cfg.shadows);
    this.clouds.configure(
      !this.isSoftwareGl && cfg.cloudSteps > 0,
      cfg.cloudSteps,
      cfg.cloudResolutionScale,
      width,
      height,
    );
    this.postFX.setEnabled(!this.isSoftwareGl && cfg.postFX, this.renderer);
    this.postFX.setSize(width, height);
  }

  private setPhase(next: GamePhase): void {
    this.phase = next;
    document.body.dataset.state = next;
    if (next === 'playing' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    this.emitHudSnapshot();
  }

  private resetCameraBehindJet(): void {
    _vFwd.set(0, 0, -1).applyQuaternion(this.fighterState.quaternion);
    _vUp.set(0, 1, 0).applyQuaternion(this.fighterState.quaternion);
    this.chasePos
      .copy(this.fighterState.position)
      .addScaledVector(_vFwd, -19.5)
      .addScaledVector(_vUp, 4.8);
    this.chaseQuat.copy(this.fighterState.quaternion);
    this.camera.position.copy(this.chasePos);
    this.camera.quaternion.copy(this.chaseQuat);
  }

  private checkFloatingOrigin(): void {
    const px = this.fighterState.position.x;
    const pz = this.fighterState.position.z;
    if (Math.hypot(px, pz) <= ORIGIN_SHIFT_THRESHOLD) return;

    this.worldOriginOffset.x += px;
    this.worldOriginOffset.z += pz;

    this.fighterState.position.x -= px;
    this.fighterState.position.z -= pz;
    this.chasePos.x -= px;
    this.chasePos.z -= pz;
    this.camera.position.x -= px;
    this.camera.position.z -= pz;

    this.chunkManager.shiftOrigin(px, pz);
    this.ordnance.shiftOrigin(px, pz);
  }

  private updateSunShadowFrustum(): void {
    const mapSize = this.sunLight.shadow.mapSize.width || 1024;
    const frustumSpan = 720;
    const texelSize = frustumSpan / mapSize;

    // Anchor shadow box near jet & forward target area
    _vFwd.set(0, 0, -1).applyQuaternion(this.fighterState.quaternion);
    const anchorX = this.fighterState.position.x + _vFwd.x * 160;
    const anchorY = Math.max(20, this.fighterState.position.y * 0.35);
    const anchorZ = this.fighterState.position.z + _vFwd.z * 160;

    // Snap anchor in sun-light ortho basis to eliminate shadow texel swimming
    _vLightDir.copy(SUN_DIRECTION).normalize();
    _vLightRight.set(0, 1, 0).cross(_vLightDir).normalize();
    _vLightUp.copy(_vLightDir).cross(_vLightRight).normalize();

    const projX = Math.round((anchorX * _vLightRight.x + anchorY * _vLightRight.y + anchorZ * _vLightRight.z) / texelSize) * texelSize;
    const projY = Math.round((anchorX * _vLightUp.x + anchorY * _vLightUp.y + anchorZ * _vLightUp.z) / texelSize) * texelSize;
    const projZ = anchorX * _vLightDir.x + anchorY * _vLightDir.y + anchorZ * _vLightDir.z;

    this.sunLight.target.position
      .set(0, 0, 0)
      .addScaledVector(_vLightRight, projX)
      .addScaledVector(_vLightUp, projY)
      .addScaledVector(_vLightDir, projZ);
    this.sunLight.target.updateMatrixWorld();

    this.sunLight.position
      .copy(this.sunLight.target.position)
      .addScaledVector(_vLightDir, 1200);
  }

  private buildCurrentInput(): FlightInput {
    const k = this.heldKeys;
    const t = this.touchInput;
    return {
      pitchUp: k.has('KeyW') || k.has('ArrowUp') || Boolean(t.pitchUp),
      pitchDown: k.has('KeyS') || k.has('ArrowDown') || Boolean(t.pitchDown),
      rollLeft: k.has('KeyA') || k.has('ArrowLeft') || Boolean(t.rollLeft),
      rollRight: k.has('KeyD') || k.has('ArrowRight') || Boolean(t.rollRight),
      yawLeft: k.has('KeyQ') || Boolean(t.yawLeft),
      yawRight: k.has('KeyE') || Boolean(t.yawRight),
      afterburner: k.has('ShiftLeft') || k.has('ShiftRight') || Boolean(t.afterburner),
      airbrake: k.has('ControlLeft') || k.has('ControlRight') || k.has('KeyB') || Boolean(t.airbrake),
      mouseSteerX: this.mouseSteerEnabled ? this.mouseNdcX : 0,
      mouseSteerY: this.mouseSteerEnabled ? this.mouseNdcY : 0,
    };
  }

  private updateTerrainStreaming(maxUploads = 2): void {
    const jetWX = this.fighterState.position.x + this.worldOriginOffset.x;
    const jetWZ = this.fighterState.position.z + this.worldOriginOffset.z;
    _vFwd.set(0, 0, -1).applyQuaternion(this.fighterState.quaternion);
    this.chunkManager.update(jetWX, jetWZ, _vFwd, this.camera, maxUploads);
  }

  private stepSimulation(dt: number): void {
    this.elapsedSec += dt;

    // Decay visual juice (shake + flash + hitstop) in real dt
    this.cameraTrauma = Math.max(0, this.cameraTrauma - dt * 1.45);
    this.exposureFlash = Math.max(0, this.exposureFlash - dt * 5.2);

    if (this.phase === 'title') {
      // Smooth orbital flyover tour above the coastal bay looking toward city skyline & mountains
      const angle = this.elapsedSec * 0.14;
      const tourX = Math.sin(angle) * 320;
      const tourZ = -260 + Math.cos(angle) * 260;
      const tourY = 210 + Math.sin(this.elapsedSec * 0.3) * 22;
      this.camera.position.set(tourX, tourY, tourZ);
      this.camera.lookAt(0, 42, -960);
      this.camera.fov = 62;
      this.camera.updateProjectionMatrix();

      this.jet.updateVisuals(
        this.fighterState.position,
        this.fighterState.quaternion,
        0.58,
        false,
        0,
        0,
        this.elapsedSec,
      );
      this.skyDome.update(this.camera.position);
      this.ocean.update(this.elapsedSec, 0, -500);
      this.updateTerrainStreaming(2);
      this.updateSunShadowFrustum();
      return;
    }

    if (this.phase === 'paused') {
      return;
    }

    if (this.hitstopRemaining > 0) {
      this.hitstopRemaining = Math.max(0, this.hitstopRemaining - dt);
      this.updateChaseCamera(dt);
      return;
    }

    const input = this.buildCurrentInput();
    stepFlightPhysics(
      this.fighterState,
      input,
      dt,
      this.worldOriginOffset,
      this.seed,
    );

    if (this.fighterState.crashed) {
      this.sound.playExplosion(0.95, this.fighterState.position.y < 8);
      this.cameraTrauma = 0.85;
      this.exposureFlash = 0.65;
      this.respawn();
      return;
    }

    this.checkFloatingOrigin();

    this.jet.updateVisuals(
      this.fighterState.position,
      this.fighterState.quaternion,
      this.fighterState.throttle,
      this.fighterState.afterburner,
      this.fighterState.pitchRate,
      this.fighterState.rollRate,
      this.elapsedSec,
    );

    this.sound.updateEngine(
      this.fighterState.throttle,
      this.fighterState.afterburner,
      true,
    );

    const feedback = this.ordnance.update(
      dt,
      this.fighterState.position,
      this.worldOriginOffset,
      this.seed,
      this.chunkManager,
    );

    if (feedback.detonated) {
      this.sound.playExplosion(
        Math.max(0.4, feedback.cameraTrauma * 1.25),
        feedback.overWater,
      );
      this.cameraTrauma = Math.min(1.0, this.cameraTrauma + feedback.cameraTrauma);
      this.exposureFlash = Math.min(1.0, this.exposureFlash + feedback.exposureFlash);
      this.hitstopRemaining = Math.max(this.hitstopRemaining, feedback.hitstopSec);
      this.score += feedback.scoreAwarded;
      this.targetsDestroyed += feedback.destroyedCount;
      this.emitHudSnapshot();
    }

    this.updateChaseCamera(dt);

    const jetWX = this.fighterState.position.x + this.worldOriginOffset.x;
    const jetWZ = this.fighterState.position.z + this.worldOriginOffset.z;
    this.skyDome.update(this.camera.position);
    this.ocean.update(this.elapsedSec, jetWX, jetWZ);
    this.updateTerrainStreaming(2);
    this.updateSunShadowFrustum();
  }

  private updateChaseCamera(dt: number): void {
    const q = this.fighterState.quaternion;
    _vFwd.set(0, 0, -1).applyQuaternion(q);
    _vUp.set(0, 1, 0).applyQuaternion(q);

    // Thrust pullback & altitude offset
    const pullback = 17.5 + (this.fighterState.afterburner ? 4.2 : this.fighterState.throttle * 1.8);
    _vDesiredCamPos
      .copy(this.fighterState.position)
      .addScaledVector(_vFwd, -pullback)
      .addScaledVector(_vUp, 4.4);

    // Keep camera safely above ground/ocean surface
    _vLookTarget
      .copy(this.fighterState.position)
      .addScaledVector(_vFwd, 42)
      .addScaledVector(_vUp, 1.2);

    const posAlpha = 1 - Math.exp(-11.5 * dt);
    this.chasePos.lerp(_vDesiredCamPos, posAlpha);

    // Pure quaternion chase camera orientation with slight banking follow
    _mLook.lookAt(this.chasePos, _vLookTarget, _vUp);
    _qCamTarget.setFromRotationMatrix(_mLook);
    const rotAlpha = 1 - Math.exp(-10.0 * dt);
    this.chaseQuat.slerp(_qCamTarget, rotAlpha);

    // Trauma shake + subtle supersonic buffet
    const shakeMag = this.cameraTrauma * this.cameraTrauma * 2.2;
    const speedShake = this.fighterState.afterburner ? 0.08 : 0;
    const ox = (Math.random() - 0.5) * (shakeMag + speedShake);
    const oy = (Math.random() - 0.5) * (shakeMag + speedShake);

    this.camera.position.set(this.chasePos.x + ox, this.chasePos.y + oy, this.chasePos.z);
    this.camera.quaternion.copy(this.chaseQuat);

    // Dynamic FOV kick with airspeed
    const targetFov = 62 + Math.max(0, (this.fighterState.speed - 95) / 140) * 16;
    this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-6.0 * dt));
    this.camera.updateProjectionMatrix();
  }

  private emitHudSnapshot(): void {
    const ccip =
      this.phase === 'playing'
        ? solveBallisticCCIP(
            this.fighterState.position,
            this.fighterState.velocity,
            this.worldOriginOffset,
            this.seed,
          )
        : { valid: false, point: new THREE.Vector3(), timeToImpact: 0, distance: 0 };

    this.ordnance.updateCCIPVisual(ccip, this.phase === 'playing');

    let ccipX = 0.5;
    let ccipY = 0.5;
    let ccipVisible = false;

    if (ccip.valid && this.phase === 'playing') {
      this.camera.updateMatrixWorld();
      _projVec.copy(ccip.point).project(this.camera);
      if (_projVec.z >= -1 && _projVec.z <= 1) {
        ccipX = (_projVec.x + 1) * 0.5;
        ccipY = (-_projVec.y + 1) * 0.5;
        ccipVisible = ccipX >= 0.03 && ccipX <= 0.97 && ccipY >= 0.03 && ccipY <= 0.97;
      }
    }

    const airspeedKt = Math.round(this.fighterState.speed * 1.94384);
    const altitudeM = Math.max(0, Math.round(this.fighterState.position.y));
    const aglM = Math.max(0, Math.round(this.fighterState.aglM));

    this.onHudUpdate({
      phase: this.phase,
      airspeedKt,
      altitudeM,
      aglM,
      headingDeg: Math.round(getCompassHeadingDeg(this.fighterState.quaternion)),
      pitchDeg: getPitchDeg(this.fighterState.quaternion),
      rollDeg: getRollDeg(this.fighterState.quaternion),
      throttle: this.fighterState.throttle,
      afterburner: this.fighterState.afterburner,
      airbrake: this.fighterState.airbrake,
      autoLevel: this.fighterState.autoLevel,
      bombsRemaining: this.ordnance.getBombsRemaining(),
      maxBombs: this.ordnance.getMaxBombs(),
      score: this.score,
      targetsDestroyed: this.targetsDestroyed,
      fps: this.currentFps,
      quality: this.quality,
      muted: this.sound.isMuted(),
      stallWarning: this.fighterState.stallWarning,
      groundWarning: this.fighterState.groundWarning,
      inCloud: this.clouds.isInsideCloud(this.fighterState.position.y),
      ccipValid: ccipVisible,
      ccipX,
      ccipY,
      ccipDistM: Math.round(ccip.distance),
      seed: this.seed,
    });
  }

  private tick = (): void => {
    if (this.disposed) return;

    const now = performance.now();
    const rawDt = (now - this.lastTimeMs) / 1000;
    this.lastTimeMs = now;
    const clampedDt = Math.min(Math.max(rawDt, 0), 0.05);

    this.fpsAccum += Math.max(rawDt, 0.001);
    this.fpsFrames++;
    if (this.fpsAccum >= 0.5) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    this.accumulator += clampedDt;
    let steps = 0;
    while (this.accumulator >= FIXED_STEP && steps < 4) {
      this.stepSimulation(FIXED_STEP);
      this.accumulator -= FIXED_STEP;
      steps++;
    }
    // Drain excess accumulator under extreme load
    if (this.accumulator > FIXED_STEP * 2) {
      this.accumulator = 0;
    }

    const cloudTex = this.clouds.render(
      this.renderer,
      this.camera,
      this.elapsedSec,
      this.worldOriginOffset,
    );
    const speedFactor = this.fighterState.afterburner
      ? 1.0
      : Math.max(0, (this.fighterState.speed - 125) / 110) * 0.6;

    this.postFX.render(
      this.renderer,
      this.scene,
      this.camera,
      cloudTex,
      this.phase === 'playing' ? speedFactor : 0,
      this.exposureFlash,
    );

    this.totalFrames++;
    this.hudEmitAccum += clampedDt;
    if (this.hudEmitAccum >= 0.08) {
      this.hudEmitAccum = 0;
      this.emitHudSnapshot();
    }

    this.scheduleNextTick();
  };

  private scheduleNextTick(): void {
    if (this.disposed) return;
    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.isTimeoutHandle = false;
      this.frameHandle = requestAnimationFrame(this.tick);
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (status === gl.UNSIGNALED) {
        this.isTimeoutHandle = true;
        this.frameHandle = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.isTimeoutHandle = true;
        this.frameHandle = window.setTimeout(cb, 80);
      }
    };
    this.isTimeoutHandle = true;
    this.frameHandle = window.setTimeout(poll, 5);
  }

  private handleResize(): void {
    const w = Math.max(this.container.clientWidth, 320);
    const h = Math.max(this.container.clientHeight, 240);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.clouds.resize(w, h);
    this.postFX.setSize(w, h);
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;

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

    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }

    this.heldKeys.add(e.code);

    if (e.code === 'Space') {
      this.triggerBombDrop();
    } else if (e.code === 'KeyR') {
      this.respawn();
    } else if (e.code === 'KeyM') {
      this.toggleAutoLevel();
    } else if (e.code === 'KeyC') {
      this.mouseSteerEnabled = !this.mouseSteerEnabled;
    }
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.heldKeys.delete(e.code);
  };

  private handlePointerMove = (e: PointerEvent): void => {
    if (!this.mouseSteerEnabled || this.phase !== 'playing') return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.mouseNdcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouseNdcY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
  };

  private handleBlur = (): void => {
    this.heldKeys.clear();
    this.mouseNdcX = 0;
    this.mouseNdcY = 0;
  };

  private handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.heldKeys.clear();
    }
  };

  public dispose(): void {
    this.disposed = true;
    if (this.isTimeoutHandle) {
      clearTimeout(this.frameHandle);
    } else {
      cancelAnimationFrame(this.frameHandle);
    }

    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('blur', this.handleBlur);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.resizeObserver.disconnect();

    this.chunkManager.dispose();
    this.ocean.dispose();
    this.clouds.dispose();
    this.skyDome.dispose();
    this.jet.dispose();
    this.ordnance.dispose();
    this.postFX.dispose();
    this.sound.dispose();
    this.envTexture.dispose();

    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
