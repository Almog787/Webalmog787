export type GamePhase = 'title' | 'playing' | 'paused';

export type QualityPreset = 'low' | 'medium' | 'high';

export type MapId = 'downtown' | 'twintowers' | 'industrial';

export type ToolId = 'rocket' | 'c4' | 'grapple' | 'airstrike';

export type BlockMaterialKind = 'concrete' | 'pillar' | 'glass' | 'steel' | 'explosive';

export interface CityBlockSpec {
  id: number;
  material: BlockMaterialKind;
  position: [number, number, number];
  halfExtents: [number, number, number];
  density: number;
  friction: number;
  restitution: number;
  tintHex: number;
  buildingIndex: number;
  floorIndex: number;
}

export interface CityMapBlueprint {
  id: MapId;
  name: string;
  subtitle: string;
  spawnPosition: [number, number, number];
  spawnYawRad: number;
  orbitCenter: [number, number, number];
  orbitRadius: number;
  orbitHeight: number;
  blocks: CityBlockSpec[];
}

export interface HudSnapshot {
  phase: GamePhase;
  mapId: MapId;
  tool: ToolId;
  quality: QualityPreset;
  damagePct: number;
  displacedBlocks: number;
  totalBlocks: number;
  activeAwakeBlocks: number;
  c4Placed: number;
  grappleActive: boolean;
  grappleReeling: boolean;
  rangeM: number | null;
  aimMaterial: BlockMaterialKind | null;
  flyMode: boolean;
  pointerLocked: boolean;
  muted: boolean;
  fps: number;
  shotsFired: number;
}

export interface AftershockDebugApi {
  ready: boolean;
  isSoftwareGl: boolean;
  getPhase: () => GamePhase;
  getMapId: () => MapId;
  getTool: () => ToolId;
  getTotalFrames: () => number;
  getShotsFired: () => number;
  getSnapshot: () => HudSnapshot;
  getPlayer: () => {
    x: number;
    y: number;
    z: number;
    yawDeg: number;
    pitchDeg: number;
    flyMode: boolean;
  };
  setQuality: (q: QualityPreset) => void;
  setTool: (t: ToolId) => void;
  setMap: (m: MapId) => Promise<void>;
  firePrimary: () => void;
  fireSecondary: () => void;
  rebuild: () => Promise<void>;
}

declare global {
  interface Window {
    __GAME_DEBUG__?: AftershockDebugApi;
  }
}
