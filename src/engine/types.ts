export type QualityPreset = 'low' | 'medium' | 'high';

export type GamePhase = 'title' | 'playing' | 'paused';

export interface QualityConfig {
  id: QualityPreset;
  label: string;
  chunkRadius: number;
  shadowMapSize: number;
  shadows: boolean;
  cloudSteps: number;
  cloudResolutionScale: number;
  postFX: boolean;
  dprCap: number;
}

export const QUALITY_CONFIGS: Record<QualityPreset, QualityConfig> = {
  low: {
    id: 'low',
    label: 'Low',
    chunkRadius: 2, // 5x5 chunks
    shadowMapSize: 512,
    shadows: false,
    cloudSteps: 0,
    cloudResolutionScale: 0,
    postFX: false,
    dprCap: 1.0,
  },
  medium: {
    id: 'medium',
    label: 'Med',
    chunkRadius: 3, // 7x7 chunks
    shadowMapSize: 1024,
    shadows: true,
    cloudSteps: 24,
    cloudResolutionScale: 0.25,
    postFX: true,
    dprCap: 1.5,
  },
  high: {
    id: 'high',
    label: 'High',
    chunkRadius: 3, // 7x7 chunks
    shadowMapSize: 2048,
    shadows: true,
    cloudSteps: 36,
    cloudResolutionScale: 0.5,
    postFX: true,
    dprCap: 2.0,
  },
};

export interface HudSnapshot {
  phase: GamePhase;
  airspeedKt: number;
  altitudeM: number;
  aglM: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  throttle: number;
  afterburner: boolean;
  airbrake: boolean;
  autoLevel: boolean;
  bombsRemaining: number;
  maxBombs: number;
  score: number;
  targetsDestroyed: number;
  fps: number;
  quality: QualityPreset;
  muted: boolean;
  stallWarning: boolean;
  groundWarning: boolean;
  inCloud: boolean;
  ccipValid: boolean;
  ccipX: number;
  ccipY: number;
  ccipDistM: number;
  seed: number;
}

export interface TargetSpec {
  localId: number;
  worldX: number;
  worldY: number;
  worldZ: number;
  width: number;
  height: number;
  depth: number;
  kind: 'tower' | 'block' | 'hangar' | 'depot';
  yaw: number;
  tint: number;
}

export interface ChunkGeometryPayload {
  key: string;
  chunkX: number;
  chunkZ: number;
  segments: number;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  targets: TargetSpec[];
}
