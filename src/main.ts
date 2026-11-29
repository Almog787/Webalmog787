import RAPIER from '@dimforge/rapier2d-compat';
import {
  Application,
  Assets,
  Container,
  Graphics,
  Sprite,
  Texture,
} from 'pixi.js';
import {
  Crosshair,
  Flame,
  type IconNode,
  Pause,
  Play,
  RotateCcw,
  Star,
  Volume2,
  VolumeX,
} from 'lucide';
import backdropUrl from './assets/images/demolition_skyline_backdrop_1795896820869.jpg';
import { SoundEngine } from './audio/SoundEngine';
import { FixedLoop } from './core/FixedLoop';
import { DebrisObjectPool } from './core/ObjectPool';
import rawLevels from './levels/levels.json';
import { PhysicsWorld } from './physics/PhysicsWorld';
import { StructureBuilder } from './physics/StructureBuilder';
import { TerrainGrid } from './physics/TerrainGrid';
import type {
  GameState,
  LevelDefinition,
  SavedProgress,
  StageStats,
  WeaponType,
} from './types/game';
import { CameraEffects } from './vfx/CameraEffects';
import { ParticleSystem } from './vfx/ParticleSystem';
import { ScorePopupManager } from './vfx/ScorePopupManager';
import { Arsenal, WEAPON_ORDER, WEAPON_SPECS } from './weapons/Arsenal';
import { FragmentWorkerClient } from './workers/fragmentWorkerClient';

const STORAGE_KEY = 'breachline_progress_v1';
const LEVELS = rawLevels as LevelDefinition[];

interface LoadedAssetBundle {
  blockTextures: Record<string, Texture>;
  vfxTextures: Record<string, Texture>;
  terrainImages: Partial<Record<'soil' | 'clay' | 'bedrock', HTMLImageElement>>;
  audioUrls: string[];
  backdropTexture: Texture | null;
}

interface AmbientCloud {
  graphic: Graphics;
  speed: number;
}

function renderLucideIcon(iconNode: IconNode, size = 16): SVGSVGElement {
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
      if (v !== undefined) {
        el.setAttribute(k, String(v));
      }
    }
    svg.appendChild(el);
  }
  return svg;
}

function loadProgress(): SavedProgress {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { bestByLevel: {} };
    const parsed = JSON.parse(raw) as SavedProgress;
    return parsed && typeof parsed.bestByLevel === 'object' ? parsed : { bestByLevel: {} };
  } catch {
    return { bestByLevel: {} };
  }
}

function saveProgress(progress: SavedProgress): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // ignore storage quota errors
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

async function loadGameAssets(): Promise<LoadedAssetBundle> {
  const blockTextures: Record<string, Texture> = {};
  const vfxTextures: Record<string, Texture> = {};
  const terrainImages: Partial<Record<'soil' | 'clay' | 'bedrock', HTMLImageElement>> = {};
  const audioUrls: string[] = [];
  let backdropTexture: Texture | null = null;

  try {
    const manifestResp = await fetch('./assets/manifest.json');
    if (manifestResp.ok) {
      const manifestData = (await manifestResp.json()) as {
        bundles?: Array<{ name: string; assets: Array<{ alias: string[]; src: string[] }> }>;
      };

      await Assets.init({ manifest: './assets/manifest.json', basePath: './assets' });
      const bundle = manifestData.bundles?.[0];
      if (bundle) {
        const assetList = bundle.assets;
        for (const item of assetList) {
          const alias = item.alias[0] ?? '';
          const firstSrc = item.src[0] ?? '';
          if (alias.includes('sfx-sprite') || firstSrc.endsWith('.ogg') || firstSrc.endsWith('.mp3')) {
            for (const s of item.src) {
              audioUrls.push(`./assets/${s}`);
            }
            continue;
          }
          if (alias.startsWith('terrain/')) {
            const name = alias.replace(/^terrain\//, '').replace(/\.png$/, '') as
              | 'soil'
              | 'clay'
              | 'bedrock';
            const pngSrc = item.src.find((s) => s.endsWith('.png')) ?? firstSrc;
            if (pngSrc) {
              try {
                terrainImages[name] = await loadImage(`./assets/${pngSrc}`);
              } catch {
                // fallback procedural terrain
              }
            }
            continue;
          }
          if (firstSrc.endsWith('.json')) {
            try {
              const sheet = await Assets.load<{ textures: Record<string, Texture> }>(alias);
              if (sheet && sheet.textures) {
                if (alias.includes('blocks')) {
                  Object.assign(blockTextures, sheet.textures);
                } else if (alias.includes('vfx')) {
                  Object.assign(vfxTextures, sheet.textures);
                }
              }
            } catch {
              // ignore individual sheet failures
            }
          }
        }
      }
    }
  } catch {
    // Fallback procedural textures remain active if AssetPack manifest is absent
  }

  try {
    backdropTexture = await Assets.load<Texture>(backdropUrl);
  } catch {
    backdropTexture = null;
  }

  return { blockTextures, vfxTextures, terrainImages, audioUrls, backdropTexture };
}

class DestructionGame {
  private readonly app: Application;
  private readonly assets: LoadedAssetBundle;
  private readonly sound = new SoundEngine();
  private readonly loop: FixedLoop;
  private readonly cameraEffects: CameraEffects;
  private readonly particles: ParticleSystem;
  private readonly popups: ScorePopupManager;
  private readonly fragmentClient = new FragmentWorkerClient();
  private readonly debrisPool = new DebrisObjectPool(300);

  private readonly backdropLayerContainer = new Container();
  private readonly ambientClouds: AmbientCloud[] = [];
  private readonly terrainLayer = new Container();
  private readonly structureLayer = new Container();
  private readonly debrisLayer = new Container();
  private readonly launcherGraphic = new Graphics();

  private physics: PhysicsWorld | null = null;
  private terrain: TerrainGrid | null = null;
  private structures: StructureBuilder | null = null;
  private arsenal: Arsenal | null = null;

  private state: GameState = 'TITLE_MENU';
  private currentLevelIdx = 0;
  private progress: SavedProgress = loadProgress();

  // Aim & unified touch/mouse pointer state
  private aimAngleRad = -0.62;
  private aimPower = 0.85;
  private activePointerId: number | null = null;
  private activePointerType = 'mouse';
  private pointerDownScreen = { x: 0, y: 0 };
  private dragDistancePx = 0;
  private isAimCanceling = false;
  private settleTimerSec = 0;
  private stageEnded = false;

  // Articulated turret recoil & muzzle flash
  private barrelRecoilPx = 0;
  private muzzleFlashAlpha = 0;
  private lastDrawnTurretAngle = NaN;
  private lastDrawnRecoil = -1;
  private lastDrawnFlash = -1;
  private lastDrawnAimKey = '';

  // Layout transform
  private worldScale = 1;
  private worldOffsetX = 0;
  private worldOffsetY = 0;

  // DOM references
  private readonly hudTop = document.getElementById('hud-top')!;
  private readonly hudBottom = document.getElementById('hud-bottom')!;
  private readonly screenTitle = document.getElementById('screen-title')!;
  private readonly screenPause = document.getElementById('screen-pause')!;
  private readonly screenSummary = document.getElementById('screen-summary')!;
  private readonly levelGrid = document.getElementById('level-grid')!;
  private readonly weaponBar = document.getElementById('weapon-bar')!;
  private readonly clusterHint = document.getElementById('cluster-hint')!;
  private readonly aimCancelHint = document.getElementById('aim-cancel-hint')!;

  private readonly hudStageName = document.getElementById('hud-stage-name')!;
  private readonly hudDestructionText = document.getElementById('hud-destruction-text')!;
  private readonly hudDestructionBar = document.getElementById('hud-destruction-bar')! as HTMLElement;
  private readonly hudCoresText = document.getElementById('hud-cores-text')!;
  private readonly hudScoreText = document.getElementById('hud-score-text')!;
  private readonly hudChainText = document.getElementById('hud-chain-text')!;
  private readonly hudAimReadout = document.getElementById('hud-aim-readout')!;
  private readonly hudFpsReadout = document.getElementById('hud-fps-readout')!;

  private readonly btnMuteLabel = document.getElementById('btn-mute-label')!;
  private readonly btnMuteIcon = document.getElementById('btn-mute-icon')!;
  private readonly btnFireTouch = document.getElementById('btn-fire-touch')! as HTMLButtonElement;
  private readonly btnFireIcon = document.getElementById('btn-fire-icon')!;
  private readonly btnFireLabel = document.getElementById('btn-fire-label')!;
  private lastFireBtnMode: 'fire' | 'split' | 'empty' = 'fire';

  constructor(app: Application, assets: LoadedAssetBundle) {
    this.app = app;
    this.assets = assets;
    this.sound.init(assets.audioUrls);

    this.loop = new FixedLoop({
      onFixedStep: (dt) => this.stepPhysics(dt),
      onVfxStep: (dt) => this.stepVfx(dt),
      onRender: (alpha) => this.renderFrame(alpha),
    });

    this.cameraEffects = new CameraEffects(this.app.stage, this.loop);
    this.particles = new ParticleSystem(900);
    this.particles.setTextures(assets.vfxTextures, Texture.WHITE);
    this.popups = new ScorePopupManager(this.cameraEffects.hudWorldLayer);

    this.cameraEffects.backgroundLayer.addChild(this.backdropLayerContainer);
    this.cameraEffects.worldLayer.addChild(this.terrainLayer);
    this.cameraEffects.worldLayer.addChild(this.structureLayer);
    this.cameraEffects.worldLayer.addChild(this.debrisLayer);
    this.cameraEffects.worldLayer.addChild(this.launcherGraphic);
    this.cameraEffects.vfxLayer.addChild(this.particles.container);

    this.buildBackdrop();
    this.bindUi();
    this.bindInput();
    this.loadLevel(0, false);
    this.setState('TITLE_MENU');
    this.loop.start();

    window.addEventListener('resize', () => this.updateViewportFit());
  }

  private buildBackdrop(): void {
    this.backdropLayerContainer.removeChildren();
    this.ambientClouds.length = 0;

    if (this.assets.backdropTexture) {
      const sp = new Sprite(this.assets.backdropTexture);
      sp.alpha = 0.92;
      this.backdropLayerContainer.addChild(sp);
    } else {
      const bg = new Graphics();
      bg.rect(0, 0, 1920, 1080).fill({ color: 0x131c2b });
      this.backdropLayerContainer.addChild(bg);
    }

    // Subtle atmospheric quarry haze wisps for depth
    for (let i = 0; i < 3; i++) {
      const cloud = new Graphics();
      cloud.ellipse(0, 0, 190 + i * 55, 28 + i * 8).fill({ color: 0xcbd5e1, alpha: 0.055 });
      cloud.x = 240 + i * 540;
      cloud.y = 110 + i * 68;
      this.backdropLayerContainer.addChild(cloud);
      this.ambientClouds.push({ graphic: cloud, speed: 6 + i * 3.5 });
    }

    this.fitBackdrop();
  }

  private fitBackdrop(): void {
    const sw = this.app.screen.width;
    const sh = this.app.screen.height;
    const child = this.backdropLayerContainer.children[0];
    if (!child) return;
    if (child instanceof Sprite && child.texture) {
      const scale = Math.max(sw / child.texture.width, sh / child.texture.height);
      child.scale.set(scale);
      child.x = (sw - child.texture.width * scale) * 0.5;
      child.y = (sh - child.texture.height * scale) * 0.5;
    } else {
      child.width = sw;
      child.height = sh;
    }
  }

  private updateViewportFit(): void {
    const level = LEVELS[this.currentLevelIdx] ?? LEVELS[0]!;
    const sw = Math.max(320, this.app.screen.width);
    const sh = Math.max(240, this.app.screen.height);

    const scale = Math.min(sw / level.worldWidth, sh / level.worldHeight);
    this.worldScale = scale;
    this.worldOffsetX = (sw - level.worldWidth * scale) * 0.5;
    this.worldOffsetY = (sh - level.worldHeight * scale) * 0.5;

    this.cameraEffects.setBaseTransform(this.worldOffsetX, this.worldOffsetY, this.worldScale);
    this.sound.setCameraBounds(level.worldWidth * 0.5, level.worldWidth * 0.5);
    this.fitBackdrop();
  }

  private screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.worldOffsetX) / this.worldScale,
      y: (sy - this.worldOffsetY) / this.worldScale,
    };
  }

  public loadLevel(idx: number, enterPlaying = true): void {
    this.currentLevelIdx = ((idx % LEVELS.length) + LEVELS.length) % LEVELS.length;
    const level = LEVELS[this.currentLevelIdx]!;

    // Reset transient touch/aim state cleanly
    this.activePointerId = null;
    this.isAimCanceling = false;
    this.aimCancelHint.classList.add('hidden');
    this.barrelRecoilPx = 0;
    this.muzzleFlashAlpha = 0;
    this.lastDrawnTurretAngle = NaN;
    this.lastDrawnRecoil = -1;
    this.lastDrawnFlash = -1;
    this.lastDrawnAimKey = '';

    // Dispose previous level cleanly
    this.arsenal?.dispose();
    this.structures?.dispose();
    this.terrain?.dispose();
    if (this.physics) {
      this.debrisPool.dispose(this.physics.world);
      this.physics.dispose();
    }
    this.particles.clear();
    this.popups.clear();
    this.cameraEffects.reset();

    // Create fresh Rapier2D world + terrain + structures + pool + arsenal
    this.physics = new PhysicsWorld(level.worldWidth, level.worldHeight);
    this.terrain = new TerrainGrid(
      this.physics.world,
      this.terrainLayer,
      level,
      this.assets.terrainImages,
    );
    this.debrisPool.init(
      this.physics.world,
      this.debrisLayer,
      this.assets.blockTextures,
      Texture.WHITE,
    );
    this.structures = new StructureBuilder({
      world: this.physics.world,
      layer: this.structureLayer,
      textures: this.assets.blockTextures,
      fallbackTexture: Texture.WHITE,
      debrisPool: this.debrisPool,
      particles: this.particles,
      cameraEffects: this.cameraEffects,
      sound: this.sound,
      terrain: this.terrain,
      fragmentClient: this.fragmentClient,
      popups: this.popups,
    });
    this.structures.buildFromLevel(level);

    this.arsenal = new Arsenal({
      physics: this.physics,
      worldLayer: this.structureLayer,
      vfxLayer: this.cameraEffects.vfxLayer,
      terrain: this.terrain,
      structures: this.structures,
      debrisPool: this.debrisPool,
      particles: this.particles,
      cameraEffects: this.cameraEffects,
      sound: this.sound,
      onLaunch: () => {
        this.barrelRecoilPx = 12;
        this.muzzleFlashAlpha = 1.0;
        this.lastDrawnAimKey = '';
      },
    });
    this.arsenal.loadAmmo(level.ammo);

    this.settleTimerSec = 0;
    this.stageEnded = false;
    this.aimAngleRad = -0.62;
    this.aimPower = 0.85;
    this.drawLauncherTurret(level.launcherPos.x, level.launcherPos.y, this.aimAngleRad, 0, 0);

    this.updateViewportFit();
    this.renderWeaponBar();
    this.syncFireButton(true);
    this.refreshHud();

    if (enterPlaying) {
      this.setState('PLAYING');
    }
  }

  private drawLauncherTurret(
    lx: number,
    ly: number,
    angleRad: number,
    recoilPx: number,
    flashAlpha: number,
  ): void {
    const g = this.launcherGraphic;
    g.clear();

    // Concrete & steel base pedestal
    g.roundRect(lx - 30, ly + 10, 60, 26, 5)
      .fill({ color: 0x1e293b })
      .stroke({ width: 1.6, color: 0x475569 });
    g.poly([lx - 22, ly + 12, lx - 14, ly - 4, lx + 14, ly - 4, lx + 22, ly + 12])
      .fill({ color: 0x334155 })
      .stroke({ width: 1.5, color: 0x64748b });

    // Rotating cannon barrel & breech with recoil travel
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    const nx = -sin;
    const ny = cos;

    const breechOffset = -8 - recoilPx;
    const muzzleOffset = 38 - recoilPx;
    const bx = lx + cos * breechOffset;
    const by = ly + sin * breechOffset;
    const mx = lx + cos * muzzleOffset;
    const my = ly + sin * muzzleOffset;

    // Main barrel tube
    g.poly([
      bx + nx * 6.5,
      by + ny * 6.5,
      mx + nx * 4.8,
      my + ny * 4.8,
      mx - nx * 4.8,
      my - ny * 4.8,
      bx - nx * 6.5,
      by - ny * 6.5,
    ])
      .fill({ color: 0x475569 })
      .stroke({ width: 1.5, color: 0x0f172a });

    // Top barrel highlight stripe
    g.moveTo(bx + nx * 2.5, by + ny * 2.5)
      .lineTo(mx + nx * 2, my + ny * 2)
      .stroke({ width: 2, color: 0x94a3b8, alpha: 0.7 });

    // Muzzle brake collar
    g.poly([
      mx + nx * 6.2,
      my + ny * 6.2,
      mx + cos * 6 + nx * 6.2,
      my + sin * 6 + ny * 6.2,
      mx + cos * 6 - nx * 6.2,
      my + sin * 6 - ny * 6.2,
      mx - nx * 6.2,
      my - ny * 6.2,
    ]).fill({ color: 0x1e293b });

    // Muzzle flash blast cone
    if (flashAlpha > 0.05) {
      const fx = mx + cos * 8;
      const fy = my + sin * 8;
      const tipX = mx + cos * (34 + 16 * flashAlpha);
      const tipY = my + sin * (34 + 16 * flashAlpha);
      g.poly([
        fx + nx * 8,
        fy + ny * 8,
        tipX,
        tipY,
        fx - nx * 8,
        fy - ny * 8,
      ]).fill({ color: 0xfde047, alpha: flashAlpha * 0.85 });
      g.circle(fx, fy, 11 * flashAlpha).fill({ color: 0xffffff, alpha: flashAlpha * 0.75 });
    }

    // Pivot hub gear
    g.circle(lx, ly, 12)
      .fill({ color: 0x1e293b })
      .stroke({ width: 2.5, color: 0xf59e0b });
    g.circle(lx, ly, 4.5).fill({ color: 0x94a3b8 });
  }

  private stepPhysics(dt: number): void {
    if (!this.physics || !this.structures || !this.arsenal) return;
    const level = LEVELS[this.currentLevelIdx]!;

    this.structures.preStep();
    this.debrisPool.preStep();
    this.arsenal.preStep();

    this.physics.step();

    this.structures.postStep(dt, this.physics.eventQueue, level.worldHeight);
    this.debrisPool.postStep(dt, level.worldHeight);
    this.arsenal.postStep(dt);

    // Check stage completion or ammo depletion after projectiles & collapse settle
    if (this.state === 'PLAYING' && !this.stageEnded) {
      const pct = this.structures.getDestructionPct();
      const coresOk =
        !level.requireAllCores || this.structures.coresDestroyed >= this.structures.coresTotal;
      const cleared = pct >= level.clearThresholdPct && coresOk;

      const activeFlight = this.arsenal.hasActiveProjectiles();
      const ammoLeft = this.arsenal.getTotalRemainingAmmo();

      if (cleared) {
        if (!activeFlight && this.structures.isAllSettled()) {
          this.settleTimerSec += dt;
          if (this.settleTimerSec >= 0.9) {
            this.finishStage(true);
          }
        } else {
          this.settleTimerSec = 0;
        }
      } else if (ammoLeft === 0 && !activeFlight) {
        if (this.structures.isAllSettled()) {
          this.settleTimerSec += dt;
          if (this.settleTimerSec >= 1.4) {
            this.finishStage(false);
          }
        } else {
          this.settleTimerSec = 0;
        }
      } else {
        this.settleTimerSec = 0;
      }
    }
  }

  private stepVfx(dt: number): void {
    this.particles.update(dt);
    this.popups.update(dt);
    this.cameraEffects.update(dt);

    if (this.barrelRecoilPx > 0) {
      this.barrelRecoilPx = Math.max(0, this.barrelRecoilPx - dt * 54);
    }
    if (this.muzzleFlashAlpha > 0) {
      this.muzzleFlashAlpha = Math.max(0, this.muzzleFlashAlpha - dt * 9.5);
    }

    const wrapW = this.app.screen.width + 240;
    for (const c of this.ambientClouds) {
      c.graphic.x += c.speed * dt;
      if (c.graphic.x > wrapW) {
        c.graphic.x = -240;
      }
    }
  }

  private syncFireButton(force = false): void {
    if (!this.arsenal) return;
    const isSplit = this.arsenal.hasSplittableCluster();
    const hasAmmo = (this.arsenal.ammo[this.arsenal.selectedWeapon] ?? 0) > 0;
    const mode: 'fire' | 'split' | 'empty' = isSplit ? 'split' : hasAmmo ? 'fire' : 'empty';

    if (!force && mode === this.lastFireBtnMode) return;
    this.lastFireBtnMode = mode;

    this.btnFireIcon.innerHTML = '';
    if (mode === 'split') {
      this.btnFireIcon.appendChild(renderLucideIcon(Flame, 15));
      this.btnFireLabel.textContent = 'Split';
      this.btnFireTouch.disabled = false;
      this.btnFireTouch.className =
        'inline-flex h-11 min-w-[76px] items-center justify-center gap-1.5 rounded-lg bg-rose-500 px-4 text-xs font-bold text-white transition-colors hover:bg-rose-400 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-white whitespace-nowrap shrink-0';
    } else {
      this.btnFireIcon.appendChild(renderLucideIcon(Crosshair, 15));
      this.btnFireLabel.textContent = 'Fire';
      this.btnFireTouch.disabled = mode === 'empty';
      this.btnFireTouch.className = [
        'inline-flex h-11 min-w-[76px] items-center justify-center gap-1.5 rounded-lg px-4 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-white whitespace-nowrap shrink-0',
        mode === 'empty'
          ? 'bg-slate-700 text-slate-400 opacity-50 cursor-not-allowed'
          : 'bg-amber-500 text-slate-950 hover:bg-amber-400 active:scale-[0.97]',
      ].join(' ');
    }
  }

  private renderFrame(alpha: number): void {
    this.structures?.renderInterpolated(alpha);
    this.debrisPool.renderInterpolated(alpha);
    this.arsenal?.renderInterpolated(alpha);

    const level = LEVELS[this.currentLevelIdx]!;
    if (
      this.aimAngleRad !== this.lastDrawnTurretAngle ||
      this.barrelRecoilPx !== this.lastDrawnRecoil ||
      this.muzzleFlashAlpha !== this.lastDrawnFlash
    ) {
      this.lastDrawnTurretAngle = this.aimAngleRad;
      this.lastDrawnRecoil = this.barrelRecoilPx;
      this.lastDrawnFlash = this.muzzleFlashAlpha;
      this.drawLauncherTurret(
        level.launcherPos.x,
        level.launcherPos.y,
        this.aimAngleRad,
        this.barrelRecoilPx,
        this.muzzleFlashAlpha,
      );
    }

    if (this.state === 'PLAYING' && this.arsenal) {
      const aimKey = `${this.arsenal.selectedWeapon}:${this.arsenal.ammo[this.arsenal.selectedWeapon]}:${this.aimAngleRad.toFixed(3)}:${this.aimPower.toFixed(3)}:${this.isAimCanceling}:${Math.floor(this.loop.totalFrames / 6)}`;
      if (aimKey !== this.lastDrawnAimKey) {
        this.lastDrawnAimKey = aimKey;
        this.arsenal.drawAimPreview(
          level.launcherPos.x,
          level.launcherPos.y,
          this.aimAngleRad,
          this.aimPower,
          this.isAimCanceling,
        );
      }
      const canSplit = this.arsenal.hasSplittableCluster();
      this.clusterHint.classList.toggle('hidden', !canSplit);
      this.aimCancelHint.classList.toggle('hidden', canSplit || !this.isAimCanceling);
      this.syncFireButton();
    } else {
      if (this.lastDrawnAimKey !== '') {
        this.lastDrawnAimKey = '';
        this.arsenal?.clearAimPreview();
      }
      this.clusterHint.classList.add('hidden');
      this.aimCancelHint.classList.add('hidden');
    }

    if (this.loop.totalFrames % 10 === 0) {
      this.refreshHud();
    }
  }

  private computeStageStats(cleared: boolean): StageStats {
    const level = LEVELS[this.currentLevelIdx]!;
    const s = this.structures!;
    const a = this.arsenal!;
    const pct = s.getDestructionPct();
    const ammoRemaining = a.getTotalRemainingAmmo();
    const unusedAmmoScore = cleared ? ammoRemaining * 350 : 0;
    const totalScore = s.directScore + s.chainBonusScore + unusedAmmoScore;

    let stars: 0 | 1 | 2 | 3 = 0;
    if (cleared) {
      stars = 1;
      if (pct >= 90 || ammoRemaining >= 2) stars = 2;
      if (pct >= 95 && (ammoRemaining >= 2 || s.chainBonusScore >= 600)) stars = 3;
    }

    return {
      levelId: level.id,
      destructionPct: pct,
      coresDestroyed: s.coresDestroyed,
      coresTotal: s.coresTotal,
      directScore: s.directScore,
      chainBonusScore: s.chainBonusScore,
      unusedAmmoScore,
      totalScore,
      stars,
      shotsFired: a.shotsFired,
      ammoRemaining,
    };
  }

  private finishStage(cleared: boolean): void {
    this.stageEnded = true;
    const stats = this.computeStageStats(cleared);

    if (cleared) {
      const prev = this.progress.bestByLevel[stats.levelId];
      this.progress.bestByLevel[stats.levelId] = {
        stars: Math.max(prev?.stars ?? 0, stats.stars),
        highScore: Math.max(prev?.highScore ?? 0, stats.totalScore),
        bestPct: Math.max(prev?.bestPct ?? 0, stats.destructionPct),
      };
      saveProgress(this.progress);
    }

    this.populateSummaryModal(cleared, stats);
    this.setState(cleared ? 'ROUND_SUMMARY' : 'GAME_OVER');
  }

  private populateSummaryModal(cleared: boolean, stats: StageStats): void {
    const kicker = document.getElementById('summary-kicker')!;
    const title = document.getElementById('summary-title')!;
    const starsEl = document.getElementById('summary-stars')!;
    const btnNext = document.getElementById('btn-next-stage')! as HTMLButtonElement;

    kicker.textContent = cleared ? 'Stage Complete' : 'Out of Ammunition';
    kicker.className = cleared
      ? 'text-xs font-semibold tracking-wider text-emerald-400'
      : 'text-xs font-semibold tracking-wider text-rose-400';
    title.textContent = cleared ? 'Structure Demolished' : 'Demolition Incomplete';

    starsEl.innerHTML = '';
    for (let i = 1; i <= 3; i++) {
      const svg = renderLucideIcon(Star, 26);
      if (i <= stats.stars) {
        svg.setAttribute('fill', 'currentColor');
        svg.classList.add('text-amber-400');
      } else {
        svg.classList.add('text-slate-700');
      }
      starsEl.appendChild(svg);
    }

    document.getElementById('summary-pct')!.textContent = `${stats.destructionPct}%`;
    document.getElementById('summary-chain')!.textContent = `+${stats.chainBonusScore}`;
    document.getElementById('summary-ammo')!.textContent = `+${stats.unusedAmmoScore}`;
    document.getElementById('summary-total')!.textContent = `${stats.totalScore}`;

    btnNext.classList.toggle('hidden', !cleared || this.currentLevelIdx >= LEVELS.length - 1);
  }

  public setState(next: GameState): void {
    this.state = next;
    this.loop.setPaused(next === 'PAUSED');

    if (next !== 'PLAYING') {
      this.activePointerId = null;
      this.isAimCanceling = false;
      this.aimCancelHint.classList.add('hidden');
      this.clusterHint.classList.add('hidden');
    }

    const playing = next === 'PLAYING';
    this.hudTop.classList.toggle('hidden', !playing);
    this.hudTop.classList.toggle('flex', playing);
    this.hudBottom.classList.toggle('hidden', !playing);
    this.hudBottom.classList.toggle('flex', playing);

    this.screenTitle.classList.toggle('hidden', next !== 'TITLE_MENU');
    this.screenTitle.classList.toggle('flex', next === 'TITLE_MENU');

    this.screenPause.classList.toggle('hidden', next !== 'PAUSED');
    this.screenPause.classList.toggle('flex', next === 'PAUSED');

    const showSummary = next === 'ROUND_SUMMARY' || next === 'GAME_OVER';
    this.screenSummary.classList.toggle('hidden', !showSummary);
    this.screenSummary.classList.toggle('flex', showSummary);

    if (next === 'TITLE_MENU') {
      this.renderLevelGrid();
    }
  }

  private renderLevelGrid(): void {
    this.levelGrid.innerHTML = '';
    for (let i = 0; i < LEVELS.length; i++) {
      const lvl = LEVELS[i]!;
      const best = this.progress.bestByLevel[lvl.id];

      const card = document.createElement('button');
      card.type = 'button';
      card.className =
        'group flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-left transition-colors hover:border-amber-500/60 hover:bg-slate-800/70 focus-visible:outline-2 focus-visible:outline-amber-400';

      const header = document.createElement('div');
      header.className = 'flex items-center justify-between gap-2';

      const num = document.createElement('span');
      num.className = 'font-mono-tabular text-xs font-semibold text-amber-400';
      num.textContent = `Stage 0${lvl.index}`;

      const starRow = document.createElement('div');
      starRow.className = 'flex items-center gap-0.5';
      for (let s = 1; s <= 3; s++) {
        const icon = renderLucideIcon(Star, 14);
        if (best && s <= best.stars) {
          icon.setAttribute('fill', 'currentColor');
          icon.classList.add('text-amber-400');
        } else {
          icon.classList.add('text-slate-700');
        }
        starRow.appendChild(icon);
      }

      header.append(num, starRow);

      const title = document.createElement('div');
      title.className = 'font-display mt-1.5 text-xl font-bold text-white group-hover:text-amber-300';
      title.textContent = lvl.name;

      const desc = document.createElement('p');
      desc.className = 'mt-1 text-xs leading-relaxed text-slate-400';
      desc.textContent = lvl.subtitle;

      const meta = document.createElement('div');
      meta.className = 'font-mono-tabular mt-3 text-xs text-slate-500';
      meta.textContent = best
        ? `Best: ${best.bestPct}% · ${best.highScore} pts`
        : `Target: ${lvl.clearThresholdPct}%${lvl.requireAllCores ? ' · Destroy Cores' : ''}`;

      card.append(header, title, desc, meta);
      card.addEventListener('click', () => {
        this.sound.unlock();
        this.sound.playUiClick();
        this.loadLevel(i, true);
      });
      this.levelGrid.appendChild(card);
    }
  }

  private renderWeaponBar(): void {
    if (!this.arsenal) return;
    this.weaponBar.innerHTML = '';

    for (const type of WEAPON_ORDER) {
      const spec = WEAPON_SPECS[type];
      const count = this.arsenal.ammo[type] ?? 0;
      const isSelected = this.arsenal.selectedWeapon === type;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.disabled = count <= 0;
      btn.title = spec.description;
      btn.className = [
        'inline-flex h-11 items-center gap-1.5 sm:gap-2 rounded-lg border px-2.5 sm:px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0',
        isSelected
          ? 'border-amber-400 bg-amber-500/20 text-white'
          : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-700',
        count <= 0 ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer',
      ].join(' ');

      const keySpan = document.createElement('span');
      keySpan.className = 'font-mono-tabular hidden sm:inline text-[11px] font-bold text-slate-400';
      keySpan.textContent = spec.hotkey;

      const nameSpan = document.createElement('span');
      nameSpan.textContent = spec.shortName;

      const countSpan = document.createElement('span');
      countSpan.className = 'font-mono-tabular font-bold';
      countSpan.style.color = spec.accentHex;
      countSpan.textContent = `×${count}`;

      btn.append(keySpan, nameSpan, countSpan);
      btn.addEventListener('click', () => {
        if (!this.arsenal || count <= 0) return;
        this.sound.unlock();
        this.sound.playUiClick();
        this.arsenal.selectedWeapon = type;
        this.renderWeaponBar();
        this.syncFireButton(true);
      });
      this.weaponBar.appendChild(btn);
    }
  }

  private refreshHud(): void {
    const level = LEVELS[this.currentLevelIdx]!;
    const s = this.structures;
    if (!s) return;

    const pct = s.getDestructionPct();
    this.hudStageName.textContent = `${level.index}. ${level.name}`;
    this.hudDestructionText.textContent = `${pct}% / ${level.clearThresholdPct}%`;
    this.hudDestructionBar.style.width = `${Math.min(100, pct)}%`;
    this.hudDestructionBar.className =
      pct >= level.clearThresholdPct
        ? 'h-full bg-emerald-400 transition-[width] duration-150'
        : 'h-full bg-amber-500 transition-[width] duration-150';

    this.hudCoresText.textContent =
      s.coresTotal > 0 ? `Cores ${s.coresDestroyed}/${s.coresTotal}` : 'No Cores';
    this.hudScoreText.textContent = String(s.directScore + s.chainBonusScore);
    this.hudChainText.textContent = `Chain +${s.chainBonusScore}`;

    const deg = Math.round((-this.aimAngleRad * 180) / Math.PI);
    this.hudAimReadout.textContent = `Angle ${deg}° · Power ${Math.round(this.aimPower * 100)}%`;
    this.hudFpsReadout.textContent = `${this.loop.currentFps} FPS`;
  }

  private bindUi(): void {
    document.getElementById('btn-restart-icon')!.appendChild(renderLucideIcon(RotateCcw, 15));
    document.getElementById('btn-pause-icon')!.appendChild(renderLucideIcon(Pause, 15));
    this.syncMuteButton();
    this.syncFireButton(true);

    document.getElementById('btn-start-game')!.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playUiClick();
      this.loadLevel(this.currentLevelIdx, true);
    });

    document.getElementById('btn-restart')!.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playUiClick();
      this.loadLevel(this.currentLevelIdx, true);
    });

    document.getElementById('btn-pause')!.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playUiClick();
      this.setState('PAUSED');
    });

    document.getElementById('btn-mute')!.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.setMuted(!this.sound.isMuted());
      this.syncMuteButton();
    });

    this.btnFireTouch.addEventListener('click', () => {
      if (this.state !== 'PLAYING' || !this.arsenal) return;
      this.sound.unlock();
      if (this.arsenal.hasSplittableCluster()) {
        this.arsenal.triggerClusterSplit();
        this.syncFireButton(true);
        return;
      }
      this.fireCurrentWeapon();
    });

    document.getElementById('btn-resume')!.addEventListener('click', () => {
      this.sound.playUiClick();
      this.setState('PLAYING');
    });

    document.getElementById('btn-pause-restart')!.addEventListener('click', () => {
      this.sound.playUiClick();
      this.loadLevel(this.currentLevelIdx, true);
    });

    document.getElementById('btn-pause-menu')!.addEventListener('click', () => {
      this.sound.playUiClick();
      this.setState('TITLE_MENU');
    });

    document.getElementById('btn-next-stage')!.addEventListener('click', () => {
      this.sound.playUiClick();
      this.loadLevel(this.currentLevelIdx + 1, true);
    });

    document.getElementById('btn-replay-stage')!.addEventListener('click', () => {
      this.sound.playUiClick();
      this.loadLevel(this.currentLevelIdx, true);
    });

    document.getElementById('btn-summary-menu')!.addEventListener('click', () => {
      this.sound.playUiClick();
      this.setState('TITLE_MENU');
    });
  }

  private syncMuteButton(): void {
    const muted = this.sound.isMuted();
    this.btnMuteIcon.innerHTML = '';
    this.btnMuteIcon.appendChild(renderLucideIcon(muted ? VolumeX : Volume2, 15));
    this.btnMuteLabel.textContent = muted ? 'Muted' : 'Sound On';
  }

  private updateAimFromPointer(clientX: number, clientY: number, checkCancel: boolean): void {
    const rect = this.app.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const wPos = this.screenToWorld(sx, sy);
    const level = LEVELS[this.currentLevelIdx]!;

    const dx = wPos.x - level.launcherPos.x;
    const dy = wPos.y - level.launcherPos.y;
    const dist = Math.hypot(dx, dy);

    if (checkCancel && this.dragDistancePx >= 18 && dist < 44) {
      this.isAimCanceling = true;
      return;
    }
    this.isAimCanceling = false;

    // Support both intuitive slingshot pullback (dragging behind launcher) AND direct forward aiming
    let aimDx = dx;
    let aimDy = dy;
    if (dx < -16) {
      aimDx = -dx;
      aimDy = -dy;
    } else {
      aimDx = Math.max(18, dx);
    }

    // Clamp firing arc toward right/upward quadrant (-82 deg to +19 deg)
    let angle = Math.atan2(aimDy, Math.max(18, aimDx));
    angle = Math.max(-1.43, Math.min(0.34, angle));
    this.aimAngleRad = angle;
    this.aimPower = Math.max(0.28, Math.min(1.0, dist / 560));
    this.refreshHud();
  }

  private fireCurrentWeapon(): void {
    if (this.state !== 'PLAYING' || !this.arsenal) return;
    const level = LEVELS[this.currentLevelIdx]!;
    const fired = this.arsenal.fireWeapon(
      level.launcherPos.x,
      level.launcherPos.y,
      this.aimAngleRad,
      this.aimPower,
    );
    if (fired) {
      if ((this.arsenal.ammo[this.arsenal.selectedWeapon] ?? 0) <= 0) {
        const nextAvail = WEAPON_ORDER.find((w) => (this.arsenal!.ammo[w] ?? 0) > 0);
        if (nextAvail) this.arsenal.selectedWeapon = nextAvail;
      }
      this.renderWeaponBar();
      this.syncFireButton(true);
      this.refreshHud();
    }
  }

  private bindInput(): void {
    const canvas = this.app.canvas;
    canvas.style.touchAction = 'none';
    canvas.style.userSelect = 'none';

    canvas.addEventListener('pointerdown', (e) => {
      if (this.state !== 'PLAYING') return;
      this.sound.unlock();
      if (this.arsenal?.hasSplittableCluster()) {
        this.arsenal.triggerClusterSplit();
        this.syncFireButton(true);
        return;
      }
      if (this.activePointerId !== null) return;

      this.activePointerId = e.pointerId;
      this.activePointerType = e.pointerType || 'mouse';
      this.pointerDownScreen = { x: e.clientX, y: e.clientY };
      this.dragDistancePx = 0;
      this.isAimCanceling = false;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic events without active pointer
      }
      this.updateAimFromPointer(e.clientX, e.clientY, false);
    });

    window.addEventListener('pointermove', (e) => {
      if (this.state !== 'PLAYING' || e.pointerId !== this.activePointerId) return;
      this.dragDistancePx = Math.max(
        this.dragDistancePx,
        Math.hypot(e.clientX - this.pointerDownScreen.x, e.clientY - this.pointerDownScreen.y),
      );
      this.updateAimFromPointer(e.clientX, e.clientY, true);
    });

    const handlePointerEnd = (e: PointerEvent, canceled: boolean): void => {
      if (e.pointerId !== this.activePointerId) return;
      this.activePointerId = null;

      if (canceled || this.state !== 'PLAYING') {
        this.isAimCanceling = false;
        this.aimCancelHint.classList.add('hidden');
        return;
      }

      this.dragDistancePx = Math.max(
        this.dragDistancePx,
        Math.hypot(e.clientX - this.pointerDownScreen.x, e.clientY - this.pointerDownScreen.y),
      );
      this.updateAimFromPointer(e.clientX, e.clientY, true);

      if (this.isAimCanceling) {
        this.isAimCanceling = false;
        this.aimCancelHint.classList.add('hidden');
        return;
      }

      // On touchscreens, quick taps (<16px drag) lock the aim without accidental misfire;
      // intentional drags (>=16px) or tapping the Fire button launch the shot!
      if (this.activePointerType === 'touch' && this.dragDistancePx < 16) {
        return;
      }

      this.fireCurrentWeapon();
    };

    window.addEventListener('pointerup', (e) => handlePointerEnd(e, false));
    window.addEventListener('pointercancel', (e) => handlePointerEnd(e, true));

    window.addEventListener('keydown', (e) => {
      if (e.key >= '1' && e.key <= '6') {
        const idx = Number(e.key) - 1;
        const type: WeaponType | undefined = WEAPON_ORDER[idx];
        if (type && this.arsenal && (this.arsenal.ammo[type] ?? 0) > 0) {
          this.sound.unlock();
          this.sound.playUiClick();
          this.arsenal.selectedWeapon = type;
          this.renderWeaponBar();
          this.syncFireButton(true);
        }
        return;
      }

      if (e.code === 'Space') {
        if (this.state === 'PLAYING' && this.arsenal?.hasSplittableCluster()) {
          e.preventDefault();
          this.arsenal.triggerClusterSplit();
          this.syncFireButton(true);
        }
        return;
      }

      if (e.key === 'r' || e.key === 'R') {
        if (this.state === 'PLAYING' || this.state === 'PAUSED') {
          this.loadLevel(this.currentLevelIdx, true);
        }
        return;
      }

      if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') {
        if (this.state === 'PLAYING') {
          this.setState('PAUSED');
        } else if (this.state === 'PAUSED') {
          this.setState('PLAYING');
        }
        return;
      }

      if (e.key === 'm' || e.key === 'M') {
        this.sound.setMuted(!this.sound.isMuted());
        this.syncMuteButton();
      }
    });
  }

  public getState(): GameState {
    return this.state;
  }

  public getTotalFrames(): number {
    return this.loop.totalFrames;
  }

  public getShotsFired(): number {
    return this.arsenal?.shotsFired ?? 0;
  }

  public getVoronoiTemplateCount(): number {
    return this.fragmentClient.getTemplateCount();
  }

  public isWorkerActive(): boolean {
    return this.fragmentClient.isWorkerActive();
  }
}

async function bootstrapGame(): Promise<void> {
  await RAPIER.init();

  const host = document.getElementById('canvas-host');
  if (!host) {
    throw new Error('Missing #canvas-host element');
  }

  const params = new URLSearchParams(window.location.search);
  const preferWebGpu = params.get('renderer') === 'webgpu';

  const app = new Application();
  await app.init({
    preference: preferWebGpu ? 'webgpu' : 'webgl',
    antialias: true,
    backgroundColor: 0x0b111a,
    resizeTo: window,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    autoDensity: true,
  });

  host.appendChild(app.canvas);

  const assets = await loadGameAssets();
  const game = new DestructionGame(app, assets);

  (window as unknown as { __GAME_DEBUG__: unknown }).__GAME_DEBUG__ = {
    wasmReady: true,
    rendererType: app.renderer.name,
    getState: () => game.getState(),
    getTotalFrames: () => game.getTotalFrames(),
    getShotsFired: () => game.getShotsFired(),
    getVoronoiTemplateCount: () => game.getVoronoiTemplateCount(),
    isWorkerActive: () => game.isWorkerActive(),
  };

  void Play;
}

void bootstrapGame();
