import * as THREE from 'three';
import { DEFAULT_WORLD_SEED, sampleTerrainHeight } from '../world/terrainMath';

export interface FlightInput {
  pitchUp: boolean;
  pitchDown: boolean;
  rollLeft: boolean;
  rollRight: boolean;
  yawLeft: boolean;
  yawRight: boolean;
  afterburner: boolean;
  airbrake: boolean;
  mouseSteerX: number; // -1..1 optional gentle aim offset
  mouseSteerY: number; // -1..1
}

export interface FighterState {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  velocity: THREE.Vector3;
  throttle: number; // 0..1
  speed: number; // m/s
  pitchRate: number;
  rollRate: number;
  yawRate: number;
  afterburner: boolean;
  airbrake: boolean;
  autoLevel: boolean;
  stallWarning: boolean;
  groundWarning: boolean;
  crashed: boolean;
  aglM: number;
}

const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _qRot = new THREE.Quaternion();
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);

const MIN_STALL_SPEED = 52;
const CRUISE_SPEED = 132;
const AFTERBURNER_SPEED = 235;
const AIRBRAKE_SPEED = 64;

export function createInitialFighterState(seed = DEFAULT_WORLD_SEED): FighterState {
  // Spawn over open coastal bay facing North (-Z) toward the sunlit coastal city basin & eroded ridge
  const spawnX = 0;
  const spawnZ = 220;
  const ground = Math.max(0, sampleTerrainHeight(spawnX, spawnZ, seed));
  const spawnY = Math.max(195, ground + 150);

  const q = new THREE.Quaternion(); // Facing -Z (default Three.js camera/aircraft forward)
  const v = new THREE.Vector3(0, 0, -CRUISE_SPEED);

  return {
    position: new THREE.Vector3(spawnX, spawnY, spawnZ),
    quaternion: q,
    velocity: v,
    throttle: 0.58,
    speed: CRUISE_SPEED,
    pitchRate: 0,
    rollRate: 0,
    yawRate: 0,
    afterburner: false,
    airbrake: false,
    autoLevel: true,
    stallWarning: false,
    groundWarning: false,
    crashed: false,
    aglM: spawnY - ground,
  };
}

export function stepFlightPhysics(
  state: FighterState,
  input: FlightInput,
  dt: number,
  worldOriginOffset: THREE.Vector3,
  seed: number,
): void {
  if (dt <= 0 || state.crashed) return;

  // Throttle target & speed management
  const targetThrottle = input.afterburner ? 1.0 : input.airbrake ? 0.12 : 0.62;
  const throttleAlpha = 1 - Math.exp(-3.4 * dt);
  state.throttle += (targetThrottle - state.throttle) * throttleAlpha;
  state.afterburner = input.afterburner;
  state.airbrake = input.airbrake;

  let targetSpeed = CRUISE_SPEED;
  if (input.afterburner) targetSpeed = AFTERBURNER_SPEED;
  else if (input.airbrake) targetSpeed = AIRBRAKE_SPEED;

  // Pitch climb/dive energy exchange (diving accelerates, climbing bleeds excess energy cleanly)
  _fwd.set(0, 0, -1).applyQuaternion(state.quaternion).normalize();
  const gravityAccel = -_fwd.y * 28.0;
  const thrustAlpha = 1 - Math.exp(-(input.airbrake ? 1.8 : 1.15) * dt);
  state.speed += (targetSpeed - state.speed) * thrustAlpha + gravityAccel * dt;
  state.speed = Math.max(MIN_STALL_SPEED * 0.88, Math.min(AFTERBURNER_SPEED * 1.12, state.speed));
  state.stallWarning = state.speed < 62;

  // Speed-dependent aerodynamic turn authority
  const authority = Math.min(1.0, Math.max(0.35, (state.speed - 40) / 110));

  const pitchInput = (input.pitchUp ? 1 : 0) - (input.pitchDown ? 1 : 0) + input.mouseSteerY * 0.7;
  const rollInput = (input.rollLeft ? 1 : 0) - (input.rollRight ? 1 : 0) - input.mouseSteerX * 0.85;
  const yawInput = (input.yawLeft ? 1 : 0) - (input.yawRight ? 1 : 0);

  const maxPitchRate = 1.48 * authority;
  const maxRollRate = 2.65 * authority;
  const maxYawRate = 0.62 * authority;

  const rateDamp = 1 - Math.exp(-9.5 * dt);
  state.pitchRate += (pitchInput * maxPitchRate - state.pitchRate) * rateDamp;
  state.rollRate += (rollInput * maxRollRate - state.rollRate) * rateDamp;

  // Coordinated turn yaw coupling from bank + explicit rudder
  _right.set(1, 0, 0).applyQuaternion(state.quaternion).normalize();
  _up.set(0, 1, 0).applyQuaternion(state.quaternion).normalize();
  const bankTurnCoupling = -_right.y * 0.42 * authority;
  state.yawRate += (yawInput * maxYawRate + bankTurnCoupling - state.yawRate) * rateDamp;

  // Optional gentle horizon auto-level when roll input is released & not vertical
  if (state.autoLevel && Math.abs(rollInput) < 0.08 && Math.abs(_fwd.y) < 0.9) {
    const bankSin = Math.max(-1, Math.min(1, _right.y));
    const uprightSign = _up.y >= 0 ? 1 : -1;
    const autoRollCorrection = bankSin * uprightSign * 1.15;
    state.rollRate += (autoRollCorrection - state.rollRate) * (1 - Math.exp(-3.5 * dt));
  }

  // Gimbal-lock-free pure quaternion incremental rotation in aircraft body frame
  if (Math.abs(state.pitchRate) > 1e-5) {
    _qRot.setFromAxisAngle(_axisX, state.pitchRate * dt);
    state.quaternion.multiply(_qRot);
  }
  if (Math.abs(state.rollRate) > 1e-5) {
    _qRot.setFromAxisAngle(_axisZ, state.rollRate * dt);
    state.quaternion.multiply(_qRot);
  }
  if (Math.abs(state.yawRate) > 1e-5) {
    // Apply world-up yaw component plus slight local yaw so turns track naturally without vertical gimbal lock
    _qRot.setFromAxisAngle(_axisY, state.yawRate * dt * 0.55);
    state.quaternion.premultiply(_qRot);
    _qRot.setFromAxisAngle(_axisY, state.yawRate * dt * 0.45);
    state.quaternion.multiply(_qRot);
  }
  state.quaternion.normalize();

  // Recompute forward axis and blend velocity with slight aerodynamic inertia
  _fwd.set(0, 0, -1).applyQuaternion(state.quaternion).normalize();
  const desiredVx = _fwd.x * state.speed;
  const desiredVy = _fwd.y * state.speed;
  const desiredVz = _fwd.z * state.speed;

  const velAlign = 1 - Math.exp(-5.8 * dt);
  state.velocity.x += (desiredVx - state.velocity.x) * velAlign;
  state.velocity.y += (desiredVy - state.velocity.y) * velAlign;
  state.velocity.z += (desiredVz - state.velocity.z) * velAlign;

  // Integrate aircraft position
  state.position.addScaledVector(state.velocity, dt);
  // Prevent climbing endlessly above stratosphere ceiling (y = 1450m)
  if (state.position.y > 1450) {
    state.position.y = 1450;
    if (state.velocity.y > 0) state.velocity.y *= 0.5;
  }

  // Terrain & sea floor altitude check using shared deterministic height function
  const worldX = state.position.x + worldOriginOffset.x;
  const worldZ = state.position.z + worldOriginOffset.z;
  const floorHeight = Math.max(0, sampleTerrainHeight(worldX, worldZ, seed));
  state.aglM = Math.max(0, state.position.y - floorHeight);

  // Predict ground proximity 1.2s ahead for pull-up warning
  const lookAheadH = Math.max(
    0,
    sampleTerrainHeight(worldX + state.velocity.x * 1.1, worldZ + state.velocity.z * 1.1, seed),
  );
  state.groundWarning =
    state.aglM < 42 || (state.position.y + state.velocity.y * 1.1 < lookAheadH + 14 && state.velocity.y < -6);

  if (state.position.y <= floorHeight + 2.4) {
    state.crashed = true;
  }
}

export function getCompassHeadingDeg(quaternion: THREE.Quaternion): number {
  _fwd.set(0, 0, -1).applyQuaternion(quaternion);
  const rad = Math.atan2(_fwd.x, -_fwd.z);
  const deg = (rad * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

export function getPitchDeg(quaternion: THREE.Quaternion): number {
  _fwd.set(0, 0, -1).applyQuaternion(quaternion).normalize();
  return Math.round((Math.asin(Math.max(-1, Math.min(1, _fwd.y))) * 180) / Math.PI);
}

export function getRollDeg(quaternion: THREE.Quaternion): number {
  _right.set(1, 0, 0).applyQuaternion(quaternion);
  _up.set(0, 1, 0).applyQuaternion(quaternion);
  return Math.round((Math.atan2(-_right.y, _up.y) * 180) / Math.PI);
}
