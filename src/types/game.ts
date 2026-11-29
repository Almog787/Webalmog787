export type MaterialType = 'glass' | 'wood' | 'brick' | 'concrete' | 'metal' | 'barrel' | 'core';

export interface MaterialSpec {
  type: MaterialType;
  label: string;
  density: number;
  friction: number;
  restitution: number;
  maxHp: number;
  /** Force magnitude threshold before collision registers structural damage */
  contactForceThreshold: number;
  /** Relative HP damage stage cutoffs (remaining HP ratio) */
  damageThresholds: number[];
  /** Maximum joint stretch in pixels before snapping */
  maxJointStrainPx: number;
  /** Maximum joint angular twist in radians before snapping */
  maxJointAngleRad: number;
  /** Points awarded when destroyed */
  scoreValue: number;
  /** Base tint/debris hex color */
  color: number;
  /** Sprite texture stem in blocks spritesheet */
  spritePrefix: string;
  /** Maximum sprite crack stage index */
  maxSpriteStage: number;
}

export type WeaponType =
  | 'ap_shell'
  | 'he_mortar'
  | 'cluster_bomb'
  | 'bunker_buster'
  | 'shockwave_pulse'
  | 'thermal_laser';

export interface WeaponSpec {
  id: WeaponType;
  name: string;
  shortName: string;
  hotkey: string;
  description: string;
  speed: number;
  radius: number;
  damage: number;
  craterRadius: number;
  blastRadius: number;
  blastImpulse: number;
  gravityScale: number;
  pierceCount: number;
  canBreakBedrock: boolean;
  accentHex: string;
  accentColor: number;
}

export type GameState = 'TITLE_MENU' | 'PLAYING' | 'PAUSED' | 'ROUND_SUMMARY' | 'GAME_OVER';

export interface BlockDef {
  material: MaterialType;
  /** Center X relative to level world coordinates (px) */
  x: number;
  /** Center Y relative to level world coordinates (px) */
  y: number;
  /** Width in px */
  w: number;
  /** Height in px */
  h: number;
  /** Optional angle in degrees */
  angleDeg?: number;
  /** Optional fixed ground anchor */
  anchored?: boolean;
}

export interface TerrainBandDef {
  /** Density value: 1 = soil, 2 = clay, 3 = bedrock */
  density: 1 | 2 | 3;
  /** Top Y surface profile points or flat band */
  yStart: number;
  yEnd: number;
  xStart?: number;
  xEnd?: number;
}

export interface TerrainCarveDef {
  shape?: 'circle' | 'line' | 'rect';
  x: number;
  y: number;
  radius?: number;
  x2?: number;
  y2?: number;
  width?: number;
  height?: number;
  angleDeg?: number;
}

export interface LevelDefinition {
  id: string;
  index: number;
  name: string;
  subtitle: string;
  worldWidth: number;
  worldHeight: number;
  launcherPos: { x: number; y: number };
  clearThresholdPct: number;
  requireAllCores: boolean;
  ammo: Record<WeaponType, number>;
  terrainBands: TerrainBandDef[];
  /** Optional pre-carved craters, trenches, or rects */
  terrainCarves?: TerrainCarveDef[];
  blocks: BlockDef[];
}

export interface StageStats {
  levelId: string;
  destructionPct: number;
  coresDestroyed: number;
  coresTotal: number;
  directScore: number;
  chainBonusScore: number;
  unusedAmmoScore: number;
  totalScore: number;
  stars: 0 | 1 | 2 | 3;
  shotsFired: number;
  ammoRemaining: number;
}

export interface SavedProgress {
  bestByLevel: Record<string, { stars: number; highScore: number; bestPct: number }>;
}
