import type { Vec3 } from './terrainMath';

export type WeaponId3D = 'autocannon' | 'he_bomb' | 'cluster_bomb' | 'bunker_buster';

export interface Aircraft3DState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number; // radians, 0 faces -Z (into the scene toward fortress!)
  pitch: number; // radians, +up / -down
  roll: number; // radians, +bank left / -bank right
  speed: number; // m/s
  throttle: number; // 0.35..1.0
  boostActive: boolean;
  hullHp: number;
  maxHullHp: number;
  crashed: boolean;
  invulnSec: number;
  inCloud: boolean;
  ageSec: number;
}

export interface Flight3DInput {
  pitchUp: boolean;
  pitchDown: boolean;
  turnLeft: boolean;
  turnRight: boolean;
  throttleUp: boolean;
  throttleDown: boolean;
  boost: boolean;
  aimOffsetX: number; // optional normalized pointer steer -1..1
  aimOffsetY: number; // optional normalized pointer steer -1..1
}

export const ARENA_SOFT_RADIUS = 520;
export const FLIGHT_CEILING_Y = 230;
export const MIN_SPEED_MS = 46;
export const CRUISE_SPEED_MS = 78;
export const MAX_SPEED_MS = 132;

export function createInitialAircraft3D(): Aircraft3DState {
  return {
    x: 0,
    y: 78,
    z: 270,
    vx: 0,
    vy: 0,
    vz: -CRUISE_SPEED_MS,
    yaw: 0, // facing straight north (-Z) toward the fortress plateau!
    pitch: -0.04,
    roll: 0,
    speed: CRUISE_SPEED_MS,
    throttle: 0.65,
    boostActive: false,
    hullHp: 100,
    maxHullHp: 100,
    crashed: false,
    invulnSec: 2.0,
    inCloud: false,
    ageSec: 0,
  };
}

export function normalizeRad(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function getAircraftForward(state: Aircraft3DState): Vec3 {
  const cp = Math.cos(state.pitch);
  return {
    x: -Math.sin(state.yaw) * cp,
    y: Math.sin(state.pitch),
    z: -Math.cos(state.yaw) * cp,
  };
}

export function stepAircraft3D(
  state: Aircraft3DState,
  input: Flight3DInput,
  dt: number,
  groundHeightAt: (x: number, z: number) => number,
): { crashedNow: boolean; skimmedGround: boolean; perimeterTurn: boolean } {
  if (state.crashed) {
    return { crashedNow: false, skimmedGround: false, perimeterTurn: false };
  }

  const stepDt = Math.min(0.05, Math.max(0.001, dt));
  state.ageSec += stepDt;
  if (state.invulnSec > 0) state.invulnSec = Math.max(0, state.invulnSec - stepDt);

  // 1. Throttle & afterburner boost
  if (input.throttleUp) state.throttle = Math.min(1.0, state.throttle + stepDt * 0.75);
  if (input.throttleDown) state.throttle = Math.max(0.35, state.throttle - stepDt * 0.75);
  state.boostActive = input.boost;

  const targetSpeed = state.boostActive
    ? MAX_SPEED_MS
    : MIN_SPEED_MS + state.throttle * (104 - MIN_SPEED_MS);
  const speedRate = state.boostActive ? 4.4 : 2.2;
  state.speed += (targetSpeed - state.speed) * Math.min(1, stepDt * speedRate);

  // 2. Pitch & yaw steering (keyboard + gentle pointer steer)
  let pitchCmd = (input.pitchUp ? 1 : 0) - (input.pitchDown ? 1 : 0);
  let turnCmd = (input.turnLeft ? 1 : 0) - (input.turnRight ? 1 : 0); // +1 left (+yaw), -1 right (-yaw)

  if (pitchCmd === 0 && Math.abs(input.aimOffsetY) > 0.08) {
    pitchCmd = Math.max(-1, Math.min(1, input.aimOffsetY * 1.1));
  }
  if (turnCmd === 0 && Math.abs(input.aimOffsetX) > 0.08) {
    turnCmd = Math.max(-1, Math.min(1, -input.aimOffsetX * 1.1));
  }

  // Soft natural perimeter turn-back so player smoothly banks back toward the fortress bay
  const distFromCenter = Math.hypot(state.x, state.z);
  let perimeterTurn = false;
  if (distFromCenter > ARENA_SOFT_RADIUS) {
    perimeterTurn = true;
    const toCenterYaw = Math.atan2(-state.x, -state.z);
    // Notice our forward vector at yaw=0 is (0,0,-1) => atan2(-dx, -dz)
    const desiredYaw = Math.atan2(-(-state.x), -(-state.z)); // = atan2(state.x, state.z)
    const diff = normalizeRad(desiredYaw - state.yaw);
    turnCmd = Math.max(-1, Math.min(1, diff * 1.8));
    if (state.y < 60) pitchCmd = Math.max(pitchCmd, 0.35);
    void toCenterYaw;
  }

  // Apply pitch rate with soft comfort limits (-1.05 rad dive .. +0.98 rad climb)
  const pitchRate = 1.45;
  if (Math.abs(pitchCmd) > 0.02) {
    state.pitch += pitchCmd * pitchRate * stepDt;
  } else {
    // Gentle self-trim toward level flight so idling never dives into terrain
    state.pitch += (0 - state.pitch) * Math.min(1, stepDt * 1.65);
  }
  state.pitch = Math.max(-1.05, Math.min(0.98, state.pitch));

  // Ceiling soft push-down
  if (state.y > FLIGHT_CEILING_Y - 22 && state.pitch > 0) {
    state.pitch -= (state.y - (FLIGHT_CEILING_Y - 22)) * 0.04 * stepDt;
  }

  // Apply coordinated bank roll & yaw turn
  const yawRate = 1.38;
  state.yaw = normalizeRad(state.yaw + turnCmd * yawRate * stepDt);

  const targetRoll = turnCmd * 0.72; // banking visually left/right
  state.roll += (targetRoll - state.roll) * Math.min(1, stepDt * 6.5);

  // 3. Forward velocity + aerodynamic momentum
  const fwd = getAircraftForward(state);
  const targetVx = fwd.x * state.speed;
  const targetVy = fwd.y * state.speed;
  const targetVz = fwd.z * state.speed;
  const velBlend = Math.min(1, stepDt * 7.5);
  state.vx += (targetVx - state.vx) * velBlend;
  state.vy += (targetVy - state.vy) * velBlend;
  state.vz += (targetVz - state.vz) * velBlend;

  state.x += state.vx * stepDt;
  state.y += state.vy * stepDt;
  state.z += state.vz * stepDt;

  // Hard ceiling clamp
  if (state.y > FLIGHT_CEILING_Y) {
    state.y = FLIGHT_CEILING_Y;
    state.vy = Math.min(0, state.vy);
  }

  // 4. Ground / sea skim & steep-dive crash collision
  const terrainH = Math.max(0, groundHeightAt(state.x, state.z));
  const clearance = state.y - (terrainH + 4.2);

  if (clearance <= 0) {
    const steepDive = state.pitch < -0.52;
    if (steepDive && state.invulnSec <= 0) {
      state.hullHp = 0;
      state.crashed = true;
      state.y = terrainH + 2.5;
      return { crashedNow: true, skimmedGround: false, perimeterTurn };
    }
    // Shallow belly skim / ocean skip bounces jet upward with hull wear
    state.y = terrainH + 4.6;
    state.pitch = Math.max(0.22, state.pitch + 0.35);
    state.vy = Math.max(18, Math.abs(state.vy) * 0.45);
    if (state.invulnSec <= 0) {
      state.hullHp = Math.max(0, state.hullHp - 20);
      state.invulnSec = 0.85;
      if (state.hullHp <= 0) {
        state.crashed = true;
        return { crashedNow: true, skimmedGround: true, perimeterTurn };
      }
    }
    return { crashedNow: false, skimmedGround: true, perimeterTurn };
  }

  return { crashedNow: false, skimmedGround: false, perimeterTurn };
}

export function compute3DOrdnanceVelocity(
  state: Aircraft3DState,
  weapon: WeaponId3D,
): { spawnPos: Vec3; velocity: Vec3 } {
  const fwd = getAircraftForward(state);

  if (weapon === 'autocannon') {
    const muzzleSpeed = 285;
    return {
      spawnPos: {
        x: state.x + fwd.x * 7.5,
        y: state.y + fwd.y * 7.5 - 0.6,
        z: state.z + fwd.z * 7.5,
      },
      velocity: {
        x: fwd.x * muzzleSpeed + state.vx * 0.35,
        y: fwd.y * muzzleSpeed + state.vy * 0.35,
        z: fwd.z * muzzleSpeed + state.vz * 0.35,
      },
    };
  }

  // Bombs release beneath fuselage carrying forward aircraft momentum + clean downward drop
  const extraDrop = weapon === 'bunker_buster' ? 28 : 16;
  const fwdCarry = weapon === 'bunker_buster' ? 0.92 : 0.88;
  return {
    spawnPos: {
      x: state.x,
      y: state.y - 2.6,
      z: state.z,
    },
    velocity: {
      x: state.vx * fwdCarry,
      y: state.vy * 0.65 - extraDrop,
      z: state.vz * fwdCarry,
    },
  };
}
