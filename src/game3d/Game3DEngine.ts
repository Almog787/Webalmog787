import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  Crosshair,
  Flame,
  type IconNode,
  Pause,
  RefreshCw,
  RotateCcw,
  Star,
  Volume2,
  VolumeX,
} from 'lucide';
import { SoundEngine } from '../audio/SoundEngine';
import type { GameState } from '../types/game';
import { Aircraft3D } from './Aircraft3D';
import { type CityBlueprint, generateCityBlueprint } from './cityGenerator';
import { Environment3D } from './Environment3D';
import {
  type Aircraft3DState,
  compute3DOrdnanceVelocity,
  createInitialAircraft3D,
  type Flight3DInput,
  getAircraftForward,
  stepAircraft3D,
  type WeaponId3D,
} from './flightPhysics3D';
import { createProceduralMaterials, type ProceduralMaterialLibrary } from './materials';
import { PostFX3D } from './PostFX3D';
import { Structures3D } from './Structures3D';
import { pickWorldMood, WORLD_MOODS, type WorldMood } from './terrainMath';

export type CameraMode = 'chase' | 'wing' | 'dive';

interface Projectile3D {
  mesh: THREE.Mesh;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  weapon: WeaponId3D;
  age: number;
  isSubmunition?: boolean;
}

const WEAPON_META: Record<
  WeaponId3D,
  { name: string; short: string; key: string; hex: string; radius: number; damage: number; gravity: number; maxAmmo: number }
> = {
  autocannon: {
    name: 'AP Autocannon',
    short: 'Cannon',
    key: '1',
    hex: '#38bdf8',
    radius: 9,
    damage: 55,
    gravity: 6,
    maxAmmo: 999,
  },
  he_bomb: {
    name: 'HE Gravity Bomb',
    short: 'HE Bomb',
    key: '2',
    hex: '#f59e0b',
    radius: 32,
    damage: 175,
    gravity: 42,
    maxAmmo: 24,
  },
  cluster_bomb: {
    name: 'Cluster Munition',
    short: 'Cluster',
    key: '3',
    hex: '#f43f5e',
    radius: 24,
    damage: 130,
    gravity: 38,
    maxAmmo: 14,
  },
  bunker_buster: {
    name: 'Bunker Buster',
    short: 'Buster',
    key: '4',
    hex: '#a855f7',
    radius: 44,
    damage: 290,
    gravity: 54,
    maxAmmo: 10,
  },
};
const WEAPON_LIST: WeaponId3D[] = ['autocannon', 'he_bomb', 'cluster_bomb', 'bunker_buster'];

function renderLucide(iconNode: IconNode, size = 16): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const [tag, attrs] of iconNode) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined) el.setAttribute(k, String(v));
    }
    svg.appendChild(el);
  }
  return svg;
}

function randomWorldSeed(): number {
  return Math.floor(10000 + Math.random() * 89999);
}

export class Game3DEngine {
  private readonly host: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly postFx: PostFX3D;
  private readonly isSoftwareGl: boolean;
  private readonly mats: ProceduralMaterialLibrary;
  private readonly sound = new SoundEngine();

  private env: Environment3D | null = null;
  private aircraft: Aircraft3D | null = null;
  private structures: Structures3D | null = null;

  // Dynamic regenerating world state
  private currentSeed = randomWorldSeed();
  private currentMood: WorldMood = pickWorldMood(this.currentSeed);
  private currentCity: CityBlueprint = generateCityBlueprint(this.currentSeed);
  private propsDestroyed = 0;

  // Live 3D CCIP drop sightline & target ring
  private readonly ccipLine: THREE.Line;
  private readonly ccipGeo = new THREE.BufferGeometry();
  private readonly ccipPts = new Float32Array(26 * 3);
  private readonly ccipRing: THREE.Mesh;

  private readonly projGeo = new THREE.SphereGeometry(0.95, 10, 8);
  private readonly projectiles: Projectile3D[] = [];

  private state: GameState = 'TITLE_MENU';
  private planeState: Aircraft3DState = createInitialAircraft3D();
  private selectedWeapon: WeaponId3D = 'he_bomb';
  private ammo: Record<WeaponId3D, number> = {
    autocannon: 999,
    he_bomb: 24,
    cluster_bomb: 14,
    bunker_buster: 10,
  };
  private shotsFired = 0;
  private cameraMode: CameraMode = 'chase';
  private dockCollapsed = false;

  private readonly input: Flight3DInput = {
    pitchUp: false,
    pitchDown: false,
    turnLeft: false,
    turnRight: false,
    throttleUp: false,
    throttleDown: false,
    boost: false,
    aimOffsetX: 0,
    aimOffsetY: 0,
  };
  private keyState = {
    up: false,
    down: false,
    left: false,
    right: false,
    tUp: false,
    tDown: false,
    boost: false,
  };
  private touchState = {
    up: false,
    down: false,
    left: false,
    right: false,
    boost: false,
  };

  private camPosCurrent = new THREE.Vector3(0, 102, 315);
  private camLookCurrent = new THREE.Vector3(0, 28, 0);
  private trauma = 0;
  private resupplyTimer = 0;
  private totalFrames = 0;
  private titleOrbitAngle = 0.35;
  private lastTimeMs = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private currentFps = 60;
  private frameId = 0;
  private disposed = false;

  private readonly _desiredCamPos = new THREE.Vector3();
  private readonly _desiredCamLook = new THREE.Vector3();

  // DOM handles
  private readonly hudTop = document.getElementById('hud-top')!;
  private readonly hudDockWrap = document.getElementById('hud-dock-wrap')!;
  private readonly hudBottom = document.getElementById('hud-bottom')!;
  private readonly btnToggleDock = document.getElementById('btn-toggle-dock')!;
  private readonly screenTitle = document.getElementById('screen-title')!;
  private readonly screenPause = document.getElementById('screen-pause')!;
  private readonly screenSummary = document.getElementById('screen-summary')!;
  private readonly moodGrid = document.getElementById('mood-grid')!;
  private readonly titleCityPreview = document.getElementById('title-city-preview')!;
  private readonly weaponBar = document.getElementById('weapon-bar')!;
  private readonly clusterHint = document.getElementById('cluster-hint')!;
  private readonly lowAltHint = document.getElementById('low-alt-hint')!;
  private readonly cloudMist = document.getElementById('cloud-mist')!;
  private readonly hudStageName = document.getElementById('hud-stage-name')!;
  private readonly hudSeedBadge = document.getElementById('hud-seed-badge')!;
  private readonly hudPctText = document.getElementById('hud-destruction-text')!;
  private readonly hudPctBar = document.getElementById('hud-destruction-bar')! as HTMLElement;
  private readonly hudCoresText = document.getElementById('hud-cores-text')!;
  private readonly hudAltText = document.getElementById('hud-alt-text')!;
  private readonly hudSpdText = document.getElementById('hud-spd-text')!;
  private readonly hudHullText = document.getElementById('hud-hull-text')!;
  private readonly hudScoreText = document.getElementById('hud-score-text')!;
  private readonly btnMuteIcon = document.getElementById('btn-mute-icon')!;
  private readonly btnFire = document.getElementById('btn-fire-touch')! as HTMLButtonElement;
  private readonly btnFireIcon = document.getElementById('btn-fire-icon')!;
  private readonly btnFireLabel = document.getElementById('btn-fire-label')!;
  private readonly btnCam = document.getElementById('btn-cam-mode')!;

  constructor(host: HTMLElement) {
    this.host = host;

    this.isSoftwareGl = (() => {
      try {
        const probe = document.createElement('canvas').getContext('webgl2');
        if (!probe) return true;
        const ext = probe.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
        const gpu = String(probe.getParameter(param));
        probe.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.94;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.host.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.48;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.5,
      3800,
    );

    this.postFx = new PostFX3D(this.renderer, this.scene, this.camera, this.isSoftwareGl);
    this.mats = createProceduralMaterials(this.renderer, this.isSoftwareGl);
    this.sound.init([]);

    // Live CCIP bombing sightline & ground ring
    this.ccipGeo.setAttribute('position', new THREE.BufferAttribute(this.ccipPts, 3));
    const ccipMat = new THREE.LineDashedMaterial({
      color: 0xf59e0b,
      dashSize: 5,
      gapSize: 3,
      transparent: true,
      opacity: 0.82,
    });
    this.ccipLine = new THREE.Line(this.ccipGeo, ccipMat);
    this.ccipLine.frustumCulled = false;
    this.scene.add(this.ccipLine);

    const ringGeo = new THREE.RingGeometry(5.0, 7.0, 32);
    ringGeo.rotateX(-Math.PI / 2);
    this.ccipRing = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      }),
    );
    this.scene.add(this.ccipRing);

    this.bindUi();
    this.bindInput();
    this.generateWorld(this.currentSeed, undefined, false);
    this.setState('TITLE_MENU');

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    window.addEventListener('resize', this.handleResize);
    this.lastTimeMs = performance.now();
    this.tick();
  }

  private handleResize = (): void => {
    const w = Math.max(320, window.innerWidth);
    const h = Math.max(240, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.postFx.setSize(w, h);
  };

  /**
   * Generates a brand-new eroded terrain heightmap, ocean atmosphere mood, cloud deck, and destructible 3D city!
   */
  public generateWorld(seed = randomWorldSeed(), forcedMoodId?: WorldMood['id'], enterPlaying = true): void {
    this.currentSeed = seed;
    this.currentMood = forcedMoodId
      ? WORLD_MOODS.find((m) => m.id === forcedMoodId) ?? pickWorldMood(seed)
      : pickWorldMood(seed);
    this.currentCity = generateCityBlueprint(seed);
    this.propsDestroyed = 0;

    for (const p of this.projectiles) {
      this.scene.remove(p.mesh);
      (p.mesh.material as THREE.Material).dispose();
    }
    this.projectiles.length = 0;
    this.aircraft?.dispose();
    this.structures?.dispose();
    this.env?.dispose();

    this.postFx.applyMood(this.currentMood);
    this.env = new Environment3D(
      this.scene,
      this.mats,
      this.isSoftwareGl,
      this.currentSeed,
      this.currentMood,
    );

    this.structures = new Structures3D(this.scene, this.mats, {
      onDestroy: (ev) => {
        if (ev.material === 'barrel' || ev.material === 'fuel_tank') {
          this.sound.playExplosion(ev.x, 0.92);
          this.trauma = Math.min(1, this.trauma + 0.55);
        } else if (ev.material === 'core') {
          this.sound.playExplosion(ev.x, 1.0);
          this.trauma = Math.min(1, this.trauma + 0.65);
        } else if (ev.material === 'vehicle') {
          this.sound.playExplosion(ev.x, 0.52);
        } else {
          this.sound.playImpact(ev.material === 'glass' || ev.material === 'glass_tower' ? 'glass' : 'wood', ev.x, 0.55);
        }
      },
      onBlastTerrain: (x, z, r, depth) => {
        this.env?.stampCrater(x, z, r, depth);
        const treesHit = this.env?.blastProps(x, z, r * 1.45) ?? 0;
        this.propsDestroyed += treesHit;
      },
    });
    this.structures.buildFromCityBlueprint(this.currentCity);

    this.planeState = createInitialAircraft3D();
    this.planeState.y = 86;
    this.planeState.z = 278;
    this.aircraft = new Aircraft3D(this.scene, this.mats);
    this.aircraft.resetTrails(this.planeState);

    this.resupplyAmmo();
    this.selectedWeapon = 'he_bomb';
    this.shotsFired = 0;
    this.trauma = 0;
    this.camPosCurrent.set(0, 108, 318);
    this.camLookCurrent.set(0, 28, 0);

    this.renderWeaponBar();
    this.syncFireBtn();
    this.refreshTitlePreview();
    this.refreshHud();

    if (enterPlaying) {
      this.setState('PLAYING');
    }
  }

  public resupplyAmmo(): void {
    this.ammo = {
      autocannon: WEAPON_META.autocannon.maxAmmo,
      he_bomb: WEAPON_META.he_bomb.maxAmmo,
      cluster_bomb: WEAPON_META.cluster_bomb.maxAmmo,
      bunker_buster: WEAPON_META.bunker_buster.maxAmmo,
    };
    this.renderWeaponBar();
    this.syncFireBtn();
  }

  private hasSplittableCluster(): boolean {
    return this.projectiles.some((p) => p.weapon === 'cluster_bomb' && !p.isSubmunition && p.age > 0.25);
  }

  private triggerClusterSplit(): boolean {
    let split = false;
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i]!;
      if (p.weapon !== 'cluster_bomb' || p.isSubmunition || p.age <= 0.25) continue;
      split = true;
      this.sound.playExplosion(p.x, 0.45);
      this.scene.remove(p.mesh);
      (p.mesh.material as THREE.Material).dispose();
      this.projectiles.splice(i, 1);

      for (let k = -3; k <= 3; k++) {
        const subMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e });
        const subMesh = new THREE.Mesh(this.projGeo, subMat);
        subMesh.scale.setScalar(0.72);
        subMesh.position.set(p.x, p.y, p.z);
        this.scene.add(subMesh);
        this.projectiles.push({
          mesh: subMesh,
          x: p.x,
          y: p.y,
          z: p.z,
          vx: p.vx + k * 14,
          vy: p.vy + 4,
          vz: p.vz + (Math.abs(k) - 1.5) * 9,
          weapon: 'cluster_bomb',
          age: 0,
          isSubmunition: true,
        });
      }
    }
    return split;
  }

  public fireWeapon(): void {
    if (this.state !== 'PLAYING' || this.planeState.crashed) return;
    if (this.hasSplittableCluster()) {
      this.triggerClusterSplit();
      this.syncFireBtn();
      return;
    }
    const count = this.ammo[this.selectedWeapon] ?? 0;
    if (count <= 0 && this.selectedWeapon !== 'autocannon') return;

    if (this.selectedWeapon !== 'autocannon') {
      this.ammo[this.selectedWeapon] = Math.max(0, count - 1);
    }
    this.shotsFired++;

    const launch = compute3DOrdnanceVelocity(this.planeState, this.selectedWeapon);
    const meta = WEAPON_META[this.selectedWeapon];
    const pMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(meta.hex),
      emissive: new THREE.Color(meta.hex),
      emissiveIntensity: 0.9,
      roughness: 0.25,
    });
    const mesh = new THREE.Mesh(this.projGeo, pMat);
    mesh.scale.setScalar(
      this.selectedWeapon === 'autocannon' ? 0.58 : this.selectedWeapon === 'bunker_buster' ? 1.38 : 0.96,
    );
    mesh.position.set(launch.spawnPos.x, launch.spawnPos.y, launch.spawnPos.z);
    this.scene.add(mesh);

    this.projectiles.push({
      mesh,
      x: launch.spawnPos.x,
      y: launch.spawnPos.y,
      z: launch.spawnPos.z,
      vx: launch.velocity.x,
      vy: launch.velocity.y,
      vz: launch.velocity.z,
      weapon: this.selectedWeapon,
      age: 0,
    });

    this.sound.playLaunch(
      this.planeState.x,
      this.selectedWeapon === 'autocannon' ? 'ap_shell' : 'he_mortar',
    );
    this.trauma = Math.min(1, this.trauma + (this.selectedWeapon === 'autocannon' ? 0.08 : 0.16));

    if (this.selectedWeapon !== 'autocannon' && this.ammo[this.selectedWeapon] <= 0) {
      const next = WEAPON_LIST.find((w) => w === 'autocannon' || this.ammo[w] > 0);
      if (next) this.selectedWeapon = next;
    }
    this.renderWeaponBar();
    this.syncFireBtn();
    this.refreshHud();
  }

  private stepSimulation(dt: number): void {
    if (!this.env || !this.aircraft || !this.structures) return;

    if (this.state === 'PLAYING') {
      this.input.pitchUp = this.keyState.up || this.touchState.up;
      this.input.pitchDown = this.keyState.down || this.touchState.down;
      this.input.turnLeft = this.keyState.left || this.touchState.left;
      this.input.turnRight = this.keyState.right || this.touchState.right;
      this.input.throttleUp = this.keyState.tUp;
      this.input.throttleDown = this.keyState.tDown;
      this.input.boost = this.keyState.boost || this.touchState.boost;

      const { crashedNow, skimmedGround } = stepAircraft3D(
        this.planeState,
        this.input,
        dt,
        (x, z) => this.env!.getGroundHeight(x, z),
      );

      if (skimmedGround && !crashedNow) {
        this.trauma = Math.min(1, this.trauma + 0.42);
        this.sound.playExplosion(this.planeState.x, 0.42);
      }
      if (crashedNow) {
        this.trauma = 1;
        this.structures.applyExplosion(this.planeState.x, this.planeState.y, this.planeState.z, 32, 120, false, true);
        this.sound.playExplosion(this.planeState.x, 1.0);
        this.sound.updateJetEngine(0, 0, false);
        // Smoothly display summary screen with option to fly again or generate a brand-new world
        this.openSummary(false);
      }

      const gY = Math.max(0, this.env.getGroundHeight(this.planeState.x, this.planeState.z));
      this.lowAltHint.classList.toggle('hidden', this.planeState.crashed || this.planeState.y - gY > 22);

      // Slowly trickle-resupply heavy bombs so the player can truly level the entire city!
      this.resupplyTimer += dt;
      if (this.resupplyTimer >= 9.0) {
        this.resupplyTimer = 0;
        let refilled = false;
        for (const w of ['he_bomb', 'cluster_bomb', 'bunker_buster'] as WeaponId3D[]) {
          if (this.ammo[w] < WEAPON_META[w].maxAmmo) {
            this.ammo[w] = Math.min(WEAPON_META[w].maxAmmo, this.ammo[w] + 1);
            refilled = true;
          }
        }
        if (refilled) {
          this.renderWeaponBar();
          this.syncFireBtn();
        }
      }

      this.sound.updateJetEngine(
        this.planeState.boostActive ? 1.3 : this.planeState.throttle,
        this.planeState.speed / 110,
        !this.planeState.crashed,
      );
    } else {
      this.lowAltHint.classList.add('hidden');
      this.sound.updateJetEngine(0, 0, false);
    }

    const inCloud = this.env.update(dt, this.planeState.x, this.planeState.y, this.planeState.z);
    this.planeState.inCloud = inCloud;
    this.cloudMist.style.opacity = this.state === 'PLAYING' && inCloud ? '0.22' : '0';

    const gYUnderPlane = Math.max(0, this.env.getGroundHeight(this.planeState.x, this.planeState.z));
    this.aircraft.update(this.planeState, dt, gYUnderPlane);

    // Step 3D ordnance projectiles
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i]!;
      const meta = WEAPON_META[p.weapon];
      p.age += dt;
      p.vy -= meta.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.mesh.position.set(p.x, p.y, p.z);

      const hitBlock = this.structures.rayHitBlock(p.x, p.y, p.z, p.weapon === 'autocannon' ? 2.8 : 3.5);
      const groundH = Math.max(0, this.env.getGroundHeight(p.x, p.z));
      const hitGround = p.y <= groundH + 0.8;

      if (hitBlock || hitGround || p.age > 8.0) {
        if (hitBlock || hitGround) {
          if (p.weapon === 'autocannon' && hitBlock) {
            this.structures.damageDirect(hitBlock, meta.damage, p.x, p.y, p.z);
            this.structures.applyExplosion(p.x, p.y, p.z, meta.radius, 45, false, false);
            this.sound.playImpact('concrete', p.x, 0.65);
          } else {
            this.structures.applyExplosion(p.x, p.y, p.z, meta.radius, meta.damage, false, true);
            this.sound.playExplosion(p.x, p.weapon === 'bunker_buster' ? 1.0 : 0.82);
            this.trauma = Math.min(1, this.trauma + (p.weapon === 'bunker_buster' ? 0.68 : 0.44));
          }
        }
        this.scene.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
        this.projectiles.splice(i, 1);
      }
    }

    this.structures.update(dt);
    this.updateCcip();
    this.updateCamera(dt);

    // Check if city has reached 85%+ leveled for victory celebration (while still allowing New World / keep flying!)
    if (this.state === 'PLAYING' && this.structures.getDestructionPct() >= 85 && this.projectiles.length === 0) {
      this.openSummary(true);
    }

    this.clusterHint.classList.toggle('hidden', this.state !== 'PLAYING' || !this.hasSplittableCluster());
    if (this.trauma > 0) this.trauma = Math.max(0, this.trauma - dt * 2.1);
  }

  private updateCcip(): void {
    const show = this.state === 'PLAYING' && !this.planeState.crashed && this.env !== null && this.structures !== null;
    this.ccipLine.visible = show;
    this.ccipRing.visible = show;
    if (!show || !this.env || !this.structures) return;

    const meta = WEAPON_META[this.selectedWeapon];
    const colHex = new THREE.Color(meta.hex);
    (this.ccipLine.material as THREE.LineDashedMaterial).color.copy(colHex);
    (this.ccipRing.material as THREE.MeshBasicMaterial).color.copy(colHex);

    const launch = compute3DOrdnanceVelocity(this.planeState, this.selectedWeapon);
    let impactX = launch.spawnPos.x;
    let impactY = launch.spawnPos.y;
    let impactZ = launch.spawnPos.z;
    let hit = false;

    const steps = 26;
    for (let i = 0; i < steps; i++) {
      const t = i * 0.14;
      const px = launch.spawnPos.x + launch.velocity.x * t;
      const py = launch.spawnPos.y + launch.velocity.y * t - 0.5 * meta.gravity * t * t;
      const pz = launch.spawnPos.z + launch.velocity.z * t;
      this.ccipPts[i * 3] = px;
      this.ccipPts[i * 3 + 1] = py;
      this.ccipPts[i * 3 + 2] = pz;

      if (!hit) {
        const gY = Math.max(0, this.env.getGroundHeight(px, pz));
        if (py <= gY + 1.0 || this.structures.rayHitBlock(px, py, pz, 2.2)) {
          impactX = px;
          impactY = Math.max(gY + 0.6, py);
          impactZ = pz;
          hit = true;
        }
      }
    }
    this.ccipGeo.attributes.position!.needsUpdate = true;
    this.ccipLine.computeLineDistances();

    this.ccipRing.visible = hit;
    if (hit) {
      this.ccipRing.position.set(impactX, impactY + 0.5, impactZ);
      const rs = Math.max(0.85, meta.radius / 20);
      this.ccipRing.scale.setScalar(rs);
    }
  }

  private updateCamera(dt: number): void {
    const damp = 1 - Math.exp(-5.6 * dt);

    if (this.state === 'TITLE_MENU') {
      this.titleOrbitAngle += dt * 0.11;
      this._desiredCamPos.set(
        Math.sin(this.titleOrbitAngle) * 165,
        74,
        Math.cos(this.titleOrbitAngle) * 165,
      );
      this._desiredCamLook.set(0, 32, 0);
      this.camPosCurrent.lerp(this._desiredCamPos, damp * 0.65);
      this.camLookCurrent.lerp(this._desiredCamLook, damp * 0.65);
    } else {
      const fwd = getAircraftForward(this.planeState);
      if (this.cameraMode === 'chase') {
        const backDist = this.planeState.boostActive ? 35 : 29;
        this._desiredCamPos.set(
          this.planeState.x - fwd.x * backDist,
          this.planeState.y - fwd.y * backDist + 10.5,
          this.planeState.z - fwd.z * backDist,
        );
        this._desiredCamLook.set(
          this.planeState.x + fwd.x * 42,
          this.planeState.y + fwd.y * 42 - 2.0,
          this.planeState.z + fwd.z * 42,
        );
      } else if (this.cameraMode === 'wing') {
        const rightX = -fwd.z;
        const rightZ = fwd.x;
        this._desiredCamPos.set(
          this.planeState.x - fwd.x * 16 + rightX * 15,
          this.planeState.y + 6.0,
          this.planeState.z - fwd.z * 16 + rightZ * 15,
        );
        this._desiredCamLook.set(
          this.planeState.x + fwd.x * 36,
          this.planeState.y + fwd.y * 24 - 2.5,
          this.planeState.z + fwd.z * 36,
        );
      } else {
        this._desiredCamPos.set(
          this.planeState.x - fwd.x * 20,
          this.planeState.y + 24,
          this.planeState.z - fwd.z * 20,
        );
        this._desiredCamLook.set(
          this.planeState.x + fwd.x * 52,
          Math.max(18, this.planeState.y - 30),
          this.planeState.z + fwd.z * 52,
        );
      }

      if (this.env) {
        const camGround = Math.max(0, this.env.getGroundHeight(this._desiredCamPos.x, this._desiredCamPos.z));
        this._desiredCamPos.y = Math.max(camGround + 6, this._desiredCamPos.y);
      }

      this.camPosCurrent.lerp(this._desiredCamPos, damp);
      this.camLookCurrent.lerp(this._desiredCamLook, damp);
    }

    const shake = this.trauma * this.trauma * 2.4;
    const sx = (Math.random() - 0.5) * shake;
    const sy = (Math.random() - 0.5) * shake;

    this.camera.position.set(this.camPosCurrent.x + sx, this.camPosCurrent.y + sy, this.camPosCurrent.z);
    this.camera.lookAt(this.camLookCurrent);

    const targetFov = this.state === 'PLAYING' && this.planeState.boostActive ? 75 : 62;
    if (Math.abs(this.camera.fov - targetFov) > 0.1) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 6);
      this.camera.updateProjectionMatrix();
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
      const st = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (st === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick = (): void => {
    if (this.disposed) return;
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTimeMs) / 1000));
    this.lastTimeMs = now;

    this.fpsAccum += dt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.5) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    if (this.state !== 'PAUSED') {
      this.stepSimulation(dt);
    }

    this.postFx.render(this.planeState.speed / 132, this.state === 'PLAYING' && this.planeState.boostActive);
    this.totalFrames++;
    if (this.totalFrames % 8 === 0) {
      this.refreshHud();
    }

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  private openSummary(cleared: boolean): void {
    const s = this.structures!;
    const pct = s.getDestructionPct();
    const total = s.directScore + s.chainBonusScore + this.propsDestroyed * 60;
    const stars = cleared ? 3 : pct >= 55 ? 2 : pct >= 25 ? 1 : 0;

    const kicker = document.getElementById('summary-kicker')!;
    const title = document.getElementById('summary-title')!;
    kicker.textContent = cleared ? 'City Leveled' : 'Aircraft Down';
    kicker.className = cleared
      ? 'text-xs font-semibold tracking-wider text-emerald-400'
      : 'text-xs font-semibold tracking-wider text-rose-400';
    title.textContent = cleared ? `${this.currentCity.name} Demolished` : 'Sortie Ended';

    const starsEl = document.getElementById('summary-stars')!;
    starsEl.innerHTML = '';
    for (let i = 1; i <= 3; i++) {
      const svg = renderLucide(Star, 26);
      if (i <= stars) {
        svg.setAttribute('fill', 'currentColor');
        svg.classList.add('text-amber-400');
      } else svg.classList.add('text-slate-700');
      starsEl.appendChild(svg);
    }

    document.getElementById('summary-pct')!.textContent = `${pct}%`;
    document.getElementById('summary-chain')!.textContent = `+${s.chainBonusScore}`;
    document.getElementById('summary-ammo')!.textContent = `${this.propsDestroyed} trees/rocks`;
    document.getElementById('summary-total')!.textContent = `${total}`;

    this.setState(cleared ? 'ROUND_SUMMARY' : 'GAME_OVER');
  }

  public setState(next: GameState): void {
    const prev = this.state;
    this.state = next;
    if (prev === 'TITLE_MENU' && next === 'PLAYING') {
      const fwd = getAircraftForward(this.planeState);
      this.camPosCurrent.set(
        this.planeState.x - fwd.x * 29,
        this.planeState.y - fwd.y * 29 + 10.5,
        this.planeState.z - fwd.z * 29,
      );
      this.camLookCurrent.set(
        this.planeState.x + fwd.x * 42,
        this.planeState.y + fwd.y * 42 - 2.0,
        this.planeState.z + fwd.z * 42,
      );
    }
    if (next !== 'PLAYING') {
      Object.keys(this.keyState).forEach((k) => {
        (this.keyState as Record<string, boolean>)[k] = false;
      });
      Object.keys(this.touchState).forEach((k) => {
        (this.touchState as Record<string, boolean>)[k] = false;
      });
      this.sound.updateJetEngine(0, 0, false);
      this.cloudMist.style.opacity = '0';
    }

    const playing = next === 'PLAYING';
    this.hudTop.classList.toggle('hidden', !playing);
    this.hudTop.classList.toggle('flex', playing);
    this.hudDockWrap.classList.toggle('hidden', !playing);
    this.hudDockWrap.classList.toggle('flex', playing);

    this.screenTitle.classList.toggle('hidden', next !== 'TITLE_MENU');
    this.screenTitle.classList.toggle('flex', next === 'TITLE_MENU');
    this.screenPause.classList.toggle('hidden', next !== 'PAUSED');
    this.screenPause.classList.toggle('flex', next === 'PAUSED');
    const showSum = next === 'ROUND_SUMMARY' || next === 'GAME_OVER';
    this.screenSummary.classList.toggle('hidden', !showSum);
    this.screenSummary.classList.toggle('flex', showSum);

    if (next === 'TITLE_MENU') {
      this.renderMoodGrid();
      this.refreshTitlePreview();
    }
  }

  private refreshTitlePreview(): void {
    this.titleCityPreview.textContent = `${this.currentCity.name} · Seed #${this.currentSeed} · ${this.currentCity.skyscraperCount} Towers · ${this.currentCity.fuelCount} Fuel Tanks · ${this.currentMood.label}`;
  }

  private renderMoodGrid(): void {
    this.moodGrid.innerHTML = '';
    for (const mood of WORLD_MOODS) {
      const active = this.currentMood.id === mood.id;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = [
        'flex flex-col justify-between rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-amber-400',
        active
          ? 'border-amber-400 bg-amber-500/15 text-white'
          : 'border-slate-700/80 bg-slate-900/90 text-slate-200 hover:border-amber-500/60 hover:bg-slate-800/90',
      ].join(' ');

      const top = document.createElement('div');
      top.className = 'flex items-center justify-between gap-2';
      const title = document.createElement('span');
      title.className = 'font-display text-lg font-bold';
      title.textContent = mood.label;
      const swatch = document.createElement('span');
      swatch.className = 'h-4 w-4 rounded-full border border-white/25 shrink-0';
      swatch.style.backgroundColor = `#${mood.sunColor.toString(16).padStart(6, '0')}`;
      top.append(title, swatch);

      const sub = document.createElement('span');
      sub.className = 'mt-1 text-xs text-slate-400';
      sub.textContent = active ? 'Active Atmosphere' : 'Generate World in Mood';

      card.append(top, sub);
      card.addEventListener('click', () => {
        this.sound.unlock();
        this.sound.playUiClick();
        this.generateWorld(randomWorldSeed(), mood.id, false);
        this.renderMoodGrid();
      });
      this.moodGrid.appendChild(card);
    }
  }

  private renderWeaponBar(): void {
    this.weaponBar.innerHTML = '';
    for (const id of WEAPON_LIST) {
      const m = WEAPON_META[id];
      const count = this.ammo[id] ?? 0;
      const isInf = id === 'autocannon';
      const active = this.selectedWeapon === id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.disabled = !isInf && count <= 0;
      btn.className = [
        'inline-flex h-11 items-center gap-1 sm:gap-1.5 rounded-lg border px-2 sm:px-2.5 text-[11px] sm:text-xs font-medium whitespace-nowrap shrink-0 transition-colors',
        active
          ? 'border-amber-400 bg-amber-500/20 text-white'
          : 'border-slate-700 bg-slate-800/90 text-slate-300 hover:bg-slate-700',
        !isInf && count <= 0 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer',
      ].join(' ');
      const k = document.createElement('span');
      k.className = 'font-mono-tabular hidden sm:inline text-[11px] font-bold text-slate-400';
      k.textContent = m.key;
      const n = document.createElement('span');
      n.textContent = m.short;
      const c = document.createElement('span');
      c.className = 'font-mono-tabular font-bold';
      c.style.color = m.hex;
      c.textContent = isInf ? '∞' : `×${count}`;
      btn.append(k, n, c);
      btn.addEventListener('click', () => {
        if (!isInf && count <= 0) return;
        this.sound.unlock();
        this.sound.playUiClick();
        this.selectedWeapon = id;
        this.renderWeaponBar();
        this.syncFireBtn();
      });
      this.weaponBar.appendChild(btn);
    }
  }

  private syncFireBtn(): void {
    const isSplit = this.hasSplittableCluster();
    const hasAmmo = this.selectedWeapon === 'autocannon' || (this.ammo[this.selectedWeapon] ?? 0) > 0;
    this.btnFireIcon.innerHTML = '';
    if (isSplit) {
      this.btnFireIcon.appendChild(renderLucide(Flame, 15));
      this.btnFireLabel.textContent = 'Split';
      this.btnFire.disabled = false;
      this.btnFire.className =
        'inline-flex h-11 min-w-[74px] items-center justify-center gap-1.5 rounded-lg bg-rose-500 px-3.5 text-xs font-bold text-white hover:bg-rose-400 active:scale-[0.97] whitespace-nowrap shrink-0';
    } else {
      this.btnFireIcon.appendChild(renderLucide(Crosshair, 15));
      this.btnFireLabel.textContent = 'Fire';
      this.btnFire.disabled = !hasAmmo;
      this.btnFire.className = [
        'inline-flex h-11 min-w-[74px] items-center justify-center gap-1.5 rounded-lg px-3.5 text-xs font-bold whitespace-nowrap shrink-0',
        hasAmmo ? 'bg-amber-500 text-slate-950 hover:bg-amber-400 active:scale-[0.97]' : 'bg-slate-700 text-slate-400 opacity-50',
      ].join(' ');
    }
  }

  private refreshHud(): void {
    const s = this.structures;
    if (!s || !this.env) return;

    const pct = s.getDestructionPct();
    this.hudStageName.textContent = this.currentCity.name;
    this.hudSeedBadge.textContent = `#${this.currentSeed}`;
    this.hudPctText.textContent = `${pct}%`;
    this.hudPctBar.style.width = `${Math.min(100, pct)}%`;
    this.hudPctBar.className = pct >= 85 ? 'h-full bg-emerald-400' : 'h-full bg-amber-500';
    this.hudCoresText.textContent = s.coresTotal > 0 ? `Cores ${s.coresDestroyed}/${s.coresTotal}` : 'City';
    this.hudScoreText.textContent = String(s.directScore + s.chainBonusScore + this.propsDestroyed * 60);

    const gY = Math.max(0, this.env.getGroundHeight(this.planeState.x, this.planeState.z));
    const alt = Math.max(0, Math.round(this.planeState.y - gY));
    this.hudAltText.textContent = `ALT ${alt}m`;
    this.hudSpdText.textContent = `SPD ${Math.round(this.planeState.speed * 2.4)}kt`;
    this.hudHullText.textContent = `HULL ${Math.round(this.planeState.hullHp)}%`;
    this.btnCam.textContent = this.cameraMode === 'chase' ? 'Chase' : this.cameraMode === 'wing' ? 'Wing' : 'Dive';
  }

  private syncMute(): void {
    const muted = this.sound.isMuted();
    this.btnMuteIcon.innerHTML = '';
    this.btnMuteIcon.appendChild(renderLucide(muted ? VolumeX : Volume2, 15));
  }

  private toggleDock(): void {
    this.dockCollapsed = !this.dockCollapsed;
    this.hudBottom.classList.toggle('hidden', this.dockCollapsed);
    this.btnToggleDock.textContent = this.dockCollapsed ? '▴ Show Controls' : '▾ Hide Controls';
  }

  private cycleCamera(): void {
    const order: CameraMode[] = ['chase', 'wing', 'dive'];
    this.cameraMode = order[(order.indexOf(this.cameraMode) + 1) % order.length]!;
    this.refreshHud();
  }

  private bindUi(): void {
    document.getElementById('btn-new-world-icon')!.appendChild(renderLucide(RefreshCw, 15));
    document.getElementById('btn-restart-icon')!.appendChild(renderLucide(RotateCcw, 15));
    document.getElementById('btn-pause-icon')!.appendChild(renderLucide(Pause, 15));
    this.syncMute();

    document.getElementById('btn-start-game')!.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playUiClick();
      this.setState('PLAYING');
    });
    document.getElementById('btn-title-new-world')!.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playUiClick();
      this.generateWorld(randomWorldSeed(), undefined, false);
      this.renderMoodGrid();
    });
    document.getElementById('btn-new-world')!.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playUiClick();
      this.generateWorld(randomWorldSeed(), undefined, true);
    });
    document.getElementById('btn-restart')!.addEventListener('click', () => {
      this.sound.unlock();
      this.generateWorld(this.currentSeed, this.currentMood.id, true);
    });
    document.getElementById('btn-pause')!.addEventListener('click', () => this.setState('PAUSED'));
    document.getElementById('btn-mute')!.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.setMuted(!this.sound.isMuted());
      this.syncMute();
    });
    this.btnToggleDock.addEventListener('click', () => this.toggleDock());
    this.btnCam.addEventListener('click', () => this.cycleCamera());
    this.btnFire.addEventListener('click', () => {
      this.sound.unlock();
      this.fireWeapon();
    });

    const bindHold = (id: string, key: keyof typeof this.touchState) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.sound.unlock();
        this.touchState[key] = true;
      });
      const up = () => {
        this.touchState[key] = false;
      };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointerleave', up);
      el.addEventListener('pointercancel', up);
    };
    bindHold('btn-pitch-up', 'up');
    bindHold('btn-pitch-down', 'down');
    bindHold('btn-turn-left', 'left');
    bindHold('btn-turn-right', 'right');
    bindHold('btn-boost', 'boost');

    document.getElementById('btn-resume')!.addEventListener('click', () => this.setState('PLAYING'));
    document.getElementById('btn-pause-restart')!.addEventListener('click', () =>
      this.generateWorld(this.currentSeed, this.currentMood.id, true),
    );
    document.getElementById('btn-pause-menu')!.addEventListener('click', () => this.setState('TITLE_MENU'));
    document.getElementById('btn-next-stage')!.addEventListener('click', () =>
      this.generateWorld(randomWorldSeed(), undefined, true),
    );
    document.getElementById('btn-replay-stage')!.addEventListener('click', () =>
      this.generateWorld(this.currentSeed, this.currentMood.id, true),
    );
    document.getElementById('btn-summary-menu')!.addEventListener('click', () => this.setState('TITLE_MENU'));
  }

  private bindInput(): void {
    const canvas = this.renderer.domElement;
    canvas.style.touchAction = 'none';

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let pointerType = 'mouse';

    canvas.addEventListener('pointerdown', (e) => {
      if (this.state !== 'PLAYING') return;
      this.sound.unlock();
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      pointerType = e.pointerType || 'mouse';
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging || this.state !== 'PLAYING') return;
      this.input.aimOffsetX = Math.max(-1, Math.min(1, (e.clientX - startX) / 140));
      this.input.aimOffsetY = Math.max(-1, Math.min(1, (startY - e.clientY) / 140));
    });
    window.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
      dragging = false;
      this.input.aimOffsetX = 0;
      this.input.aimOffsetY = 0;
      if (this.state === 'PLAYING' && pointerType === 'mouse' && dist < 14) {
        this.fireWeapon();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyW' || e.code === 'ArrowUp') {
        if (this.state === 'PLAYING') e.preventDefault();
        this.keyState.up = true;
      } else if (e.code === 'KeyS' || e.code === 'ArrowDown') {
        if (this.state === 'PLAYING') e.preventDefault();
        this.keyState.down = true;
      } else if (e.code === 'KeyA' || e.code === 'ArrowLeft') {
        if (this.state === 'PLAYING') e.preventDefault();
        this.keyState.left = true;
      } else if (e.code === 'KeyD' || e.code === 'ArrowRight') {
        if (this.state === 'PLAYING') e.preventDefault();
        this.keyState.right = true;
      } else if (e.code === 'KeyE') {
        this.keyState.tUp = true;
      } else if (e.code === 'KeyQ') {
        this.keyState.tDown = true;
      } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        this.keyState.boost = true;
      } else if (e.code === 'Space') {
        if (this.state === 'PLAYING') {
          e.preventDefault();
          this.sound.unlock();
          this.fireWeapon();
        }
      } else if (e.key >= '1' && e.key <= '4') {
        const id = WEAPON_LIST[Number(e.key) - 1];
        if (id && (id === 'autocannon' || this.ammo[id] > 0)) {
          this.selectedWeapon = id;
          this.renderWeaponBar();
          this.syncFireBtn();
        }
      } else if (e.key === 'n' || e.key === 'N') {
        this.sound.unlock();
        this.generateWorld(randomWorldSeed(), undefined, this.state === 'PLAYING');
      } else if (e.key === 'b' || e.key === 'B') {
        this.resupplyAmmo();
      } else if (e.key === 'c' || e.key === 'C') {
        this.cycleCamera();
      } else if (e.key === 'h' || e.key === 'H') {
        if (this.state === 'PLAYING') this.toggleDock();
      } else if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') {
        if (this.state === 'PLAYING') this.setState('PAUSED');
        else if (this.state === 'PAUSED') this.setState('PLAYING');
      } else if (e.key === 'r' || e.key === 'R') {
        if (this.state === 'PLAYING' || this.state === 'PAUSED') {
          this.generateWorld(this.currentSeed, this.currentMood.id, true);
        }
      } else if (e.key === 'm' || e.key === 'M') {
        this.sound.setMuted(!this.sound.isMuted());
        this.syncMute();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'KeyW' || e.code === 'ArrowUp') this.keyState.up = false;
      if (e.code === 'KeyS' || e.code === 'ArrowDown') this.keyState.down = false;
      if (e.code === 'KeyA' || e.code === 'ArrowLeft') this.keyState.left = false;
      if (e.code === 'KeyD' || e.code === 'ArrowRight') this.keyState.right = false;
      if (e.code === 'KeyE') this.keyState.tUp = false;
      if (e.code === 'KeyQ') this.keyState.tDown = false;
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.keyState.boost = false;
    });
  }

  public getDebugInfo() {
    return {
      wasmReady: true,
      mode: '3D',
      rendererType: this.isSoftwareGl ? 'three-webgl-sw' : 'three-webgl-postfx',
      getState: () => this.state,
      getSeed: () => this.currentSeed,
      getCityName: () => this.currentCity.name,
      getMoodId: () => this.currentMood.id,
      getCityBlockCount: () => this.structures?.totalInitialBlocks ?? 0,
      regenerateWorld: (seed?: number) => this.generateWorld(seed ?? randomWorldSeed(), undefined, this.state === 'PLAYING'),
      getTotalFrames: () => this.totalFrames,
      getShotsFired: () => this.shotsFired,
      getFps: () => this.currentFps,
      getDestructionPct: () => this.structures?.getDestructionPct() ?? 0,
      getAircraftPos: () => ({
        x: this.planeState.x,
        y: this.planeState.y,
        z: this.planeState.z,
        yaw: this.planeState.yaw,
        pitch: this.planeState.pitch,
        roll: this.planeState.roll,
        speed: this.planeState.speed,
        crashed: this.planeState.crashed,
        inCloud: this.planeState.inCloud,
      }),
      getCameraMode: () => this.cameraMode,
    };
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    window.removeEventListener('resize', this.handleResize);
    this.aircraft?.dispose();
    this.structures?.dispose();
    this.env?.dispose();
    this.mats.dispose();
    this.postFx.dispose();
    this.ccipGeo.dispose();
    this.projGeo.dispose();
    this.renderer.dispose();
  }
}
