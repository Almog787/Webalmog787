import type { WeaponType } from '../types/game';

export interface AircraftState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angleRad: number; // 0 = right, PI/-PI = left, -PI/2 = up, PI/2 = down
  throttle: number; // 0.2 .. 1.0
  boostActive: boolean;
  hullHp: number;
  maxHullHp: number;
  crashed: boolean;
  invulnSec: number;
  inCloud: boolean;
  fireCooldownSec: number;
  ageSec: number;
  flipY: number; // +1 right-side-up heading right, -1 flipped upright when heading left
}

export interface FlightInput {
  pitchUp: boolean;
  pitchDown: boolean;
  throttleUp: boolean;
  throttleDown: boolean;
  boost: boolean;
  pointerTarget: { x: number; y: number } | null;
}

export function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function shortestAngleDelta(fromRad: number, toRad: number): number {
  return normalizeAngle(toRad - fromRad);
}

export function createInitialAircraft(worldWidth: number, worldHeight: number): AircraftState {
  const startY = Math.min(220, Math.max(110, worldHeight * 0.28));
  return {
    x: Math.max(130, worldWidth * 0.13),
    y: startY,
    vx: 255,
    vy: 0,
    angleRad: 0,
    throttle: 0.62,
    boostActive: false,
    hullHp: 100,
    maxHullHp: 100,
    crashed: false,
    invulnSec: 1.5,
    inCloud: false,
    fireCooldownSec: 0,
    ageSec: 0,
    flipY: 1,
  };
}

export function stepAircraftFlight(
  state: AircraftState,
  input: FlightInput,
  dt: number,
  worldWidth: number,
  worldHeight: number,
  groundYAtX: (wx: number) => number,
): { crashedNow: boolean; skimmedGround: boolean } {
  if (state.crashed) {
    return { crashedNow: false, skimmedGround: false };
  }

  state.ageSec += dt;
  if (state.invulnSec > 0) state.invulnSec = Math.max(0, state.invulnSec - dt);
  if (state.fireCooldownSec > 0) state.fireCooldownSec = Math.max(0, state.fireCooldownSec - dt);

  // 1. Throttle control
  if (input.throttleUp) state.throttle = Math.min(1.0, state.throttle + dt * 0.95);
  if (input.throttleDown) state.throttle = Math.max(0.24, state.throttle - dt * 0.95);
  state.boostActive = input.boost;
  const effectiveThrottle = state.boostActive ? 1.28 : state.throttle;

  // 2. Pitch / steering control (keyboard pitch + optional smooth pointer follow)
  const headingRight = Math.cos(state.angleRad) >= 0;
  const pitchRate = 2.65;
  let desiredDelta = 0;
  let manualSteering = false;

  if (input.pitchUp) {
    // Intuitive: "Up" pitches nose toward sky regardless of flight direction
    desiredDelta += headingRight ? -pitchRate * dt : pitchRate * dt;
    manualSteering = true;
  }
  if (input.pitchDown) {
    desiredDelta += headingRight ? pitchRate * dt : -pitchRate * dt;
    manualSteering = true;
  }

  if (!manualSteering && input.pointerTarget) {
    const dx = input.pointerTarget.x - state.x;
    const dy = input.pointerTarget.y - state.y;
    if (Math.hypot(dx, dy) > 48) {
      const targetAngle = Math.atan2(dy, dx);
      const diff = shortestAngleDelta(state.angleRad, targetAngle);
      desiredDelta = Math.max(-pitchRate * dt * 1.15, Math.min(pitchRate * dt * 1.15, diff * 3.8 * dt));
      manualSteering = true;
    }
  }

  // Soft edge turnaround autopilot so aircraft smoothly performs an upward bank back into the strike zone
  const marginX = 135;
  const ceilingY = 64;
  const floorSafeY = Math.max(200, groundYAtX(state.x) - 115);

  if (state.x < marginX && Math.cos(state.angleRad) < 0) {
    const goUp = state.y > 95;
    const turnDir = goUp ? 1 : -1; // clockwise (+dAngle) climbs up from PI; CCW dives down
    const targetBack = goUp ? -0.18 : 0.22;
    const diff = shortestAngleDelta(state.angleRad, targetBack);
    desiredDelta = Math.abs(diff) < 0.45 ? diff * 4.5 * dt : turnDir * 3.8 * dt;
  } else if (state.x > worldWidth - marginX && Math.cos(state.angleRad) > 0) {
    const goUp = state.y > 95;
    const turnDir = goUp ? -1 : 1; // counter-clockwise (-dAngle) climbs up from 0; CW dives down
    const targetBack = goUp ? -Math.PI + 0.18 : Math.PI - 0.22;
    const diff = shortestAngleDelta(state.angleRad, targetBack);
    desiredDelta = Math.abs(diff) < 0.45 ? diff * 4.5 * dt : turnDir * 3.8 * dt;
  } else if (state.y < ceilingY && Math.sin(state.angleRad) < 0) {
    const targetLevel = headingRight ? 0.18 : Math.PI - 0.18;
    const diff = shortestAngleDelta(state.angleRad, targetLevel);
    desiredDelta += Math.max(-3.2 * dt, Math.min(3.2 * dt, diff * 5.5 * dt));
  } else if (!manualSteering) {
    // Gentle stability trim toward level cruise so idling never crashes the plane
    const levelTarget = headingRight ? 0 : Math.PI;
    const diff = shortestAngleDelta(state.angleRad, levelTarget);
    desiredDelta += diff * dt * 2.2;
    if (state.y > floorSafeY && state.invulnSec > 0) {
      const climbTarget = headingRight ? -0.25 : -Math.PI + 0.25;
      desiredDelta += shortestAngleDelta(state.angleRad, climbTarget) * dt * 2.6;
    }
  }

  state.angleRad = normalizeAngle(state.angleRad + desiredDelta);
  state.flipY = Math.cos(state.angleRad) >= -0.05 ? 1 : -1;

  // 3. Thrust, gravity, lift & aerodynamic drag
  const nx = Math.cos(state.angleRad);
  const ny = Math.sin(state.angleRad);
  const thrustAccel = 415 * effectiveThrottle;
  const speed = Math.hypot(state.vx, state.vy);
  const dragCoeff = 0.0022;
  const dragAccel = dragCoeff * speed * speed;

  const gravity = 155;
  // Lift opposes gravity and scales with speed up to cruise balance
  const liftStrength = Math.min(gravity * 1.15, (speed / 235) * gravity);
  const liftNormalX = ny * state.flipY;
  const liftNormalY = -nx * state.flipY;

  let ax = nx * thrustAccel - (speed > 1 ? (state.vx / speed) * dragAccel : 0);
  let ay = ny * thrustAccel - (speed > 1 ? (state.vy / speed) * dragAccel : 0) + gravity;

  // Align flight path smoothly with nose vector (crisp jet handling with punchy afterburner)
  const targetCruiseSpeed = state.boostActive
    ? 475
    : 150 + effectiveThrottle * 225;
  const speedRate = state.boostActive ? 5.8 : 2.6;
  const nextSpeed = Math.max(
    155,
    Math.min(state.boostActive ? 485 : 395, speed + (targetCruiseSpeed - speed) * Math.min(1, dt * speedRate)),
  );
  const alignBlend = Math.min(1, dt * 9.5);
  state.vx += (nx * nextSpeed - state.vx) * alignBlend + ax * dt * 0.05 + liftNormalX * liftStrength * dt * 0.03;
  state.vy += (ny * nextSpeed - state.vy) * alignBlend + ay * dt * 0.05 + liftNormalY * liftStrength * dt * 0.02;

  // Clamp velocity range safely
  const newSpd = Math.hypot(state.vx, state.vy);
  const minSpd = 145;
  const maxSpd = state.boostActive ? 490 : 395;
  if (newSpd < minSpd && newSpd > 1e-3) {
    state.vx = (state.vx / newSpd) * minSpd;
    state.vy = (state.vy / newSpd) * minSpd;
  } else if (newSpd > maxSpd) {
    state.vx = (state.vx / newSpd) * maxSpd;
    state.vy = (state.vy / newSpd) * maxSpd;
  }

  state.x += state.vx * dt;
  state.y += state.vy * dt;

  // Soft clamp within sky bounds
  if (state.x < 34) {
    state.x = 34;
    state.vx = Math.abs(state.vx) * 0.7;
  } else if (state.x > worldWidth - 34) {
    state.x = worldWidth - 34;
    state.vx = -Math.abs(state.vx) * 0.7;
  }
  if (state.y < 32) {
    state.y = 32;
    state.vy = Math.max(0, state.vy);
  }

  // 4. Ground / cliff collision & belly skim handling
  const gY = groundYAtX(state.x);
  if (state.y + 16 >= gY && state.y < worldHeight) {
    const steepDive = Math.sin(state.angleRad) > 0.58;
    if (steepDive && state.invulnSec <= 0) {
      state.hullHp = 0;
      state.crashed = true;
      state.y = gY - 12;
      return { crashedNow: true, skimmedGround: false };
    }
    // Shallow belly skim bounces plane upward with hull damage
    state.y = gY - 15;
    state.vy = -Math.max(60, Math.abs(state.vy) * 0.55);
    const levelFix = Math.cos(state.angleRad) >= 0 ? -0.22 : -Math.PI + 0.22;
    state.angleRad = levelFix;
    if (state.invulnSec <= 0) {
      state.hullHp = Math.max(0, state.hullHp - 18);
      state.invulnSec = 0.75;
      if (state.hullHp <= 0) {
        state.crashed = true;
        return { crashedNow: true, skimmedGround: true };
      }
    }
    return { crashedNow: false, skimmedGround: true };
  }

  return { crashedNow: false, skimmedGround: false };
}

export function computeOrdnanceVelocity(
  state: AircraftState,
  weaponSpeed: number,
  weaponType: WeaponType,
): { vx: number; vy: number; launchAngle: number } {
  if (weaponType === 'he_mortar' || weaponType === 'cluster_bomb' || weaponType === 'bunker_buster') {
    // Gravity bombs drop cleanly beneath fuselage while inheriting real aircraft momentum!
    const dropVx = state.vx * 0.88 + Math.cos(state.angleRad) * (weaponSpeed * 0.22);
    const dropVy = state.vy * 0.55 + Math.max(90, Math.sin(state.angleRad) * (weaponSpeed * 0.22) + 85);
    return { vx: dropVx, vy: dropVy, launchAngle: Math.atan2(dropVy, dropVx) };
  }

  // Forward cannons, impulse shells & plasma fire straight along the nose + partial velocity inheritance
  const nx = Math.cos(state.angleRad);
  const ny = Math.sin(state.angleRad);
  const vx = nx * weaponSpeed + state.vx * 0.45;
  const vy = ny * weaponSpeed + state.vy * 0.45;
  return { vx, vy, launchAngle: state.angleRad };
}
