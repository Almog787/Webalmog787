import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOrdnanceVelocity,
  createInitialAircraft,
  stepAircraftFlight,
} from './flightPhysics';

const flatGround = () => 560;
const idleInput = {
  pitchUp: false,
  pitchDown: false,
  throttleUp: false,
  throttleDown: false,
  boost: false,
  pointerTarget: null,
};

test('idle aircraft cruises safely for 3+ seconds without crashing', () => {
  const plane = createInitialAircraft(1408, 768);
  const startX = plane.x;
  for (let i = 0; i < 200; i++) {
    const res = stepAircraftFlight(plane, idleInput, 1 / 60, 1408, 768, flatGround);
    assert.equal(res.crashedNow, false);
  }
  assert.ok(plane.x > startX + 200, 'aircraft should advance forward under cruise thrust');
  assert.ok(plane.y > 40 && plane.y < 520, 'aircraft should maintain safe altitude');
});

test('pitch up climbs and boost accelerates beyond cruise speed', () => {
  const plane = createInitialAircraft(1408, 768);
  const y0 = plane.y;
  const spd0 = Math.hypot(plane.vx, plane.vy);
  for (let i = 0; i < 45; i++) {
    stepAircraftFlight(
      plane,
      { ...idleInput, pitchUp: true, boost: true },
      1 / 60,
      1408,
      768,
      flatGround,
    );
  }
  const spd1 = Math.hypot(plane.vx, plane.vy);
  assert.ok(plane.y < y0, 'pitchUp should climb to lower Y');
  assert.ok(spd1 > spd0 + 60, 'boost should significantly increase airspeed');
});

test('aircraft banks back automatically near right arena boundary', () => {
  const plane = createInitialAircraft(1408, 768);
  plane.x = 1360;
  plane.y = 240;
  plane.vx = 300;
  plane.angleRad = 0;
  for (let i = 0; i < 90; i++) {
    stepAircraftFlight(plane, idleInput, 1 / 60, 1408, 768, flatGround);
  }
  assert.ok(plane.x < 1400 && plane.x > 0, 'aircraft stays inside arena bounds');
  assert.ok(Math.cos(plane.angleRad) < 0, 'aircraft turned around to head back left');
});

test('ordnance inherits aircraft velocity momentum for bombs and cannons', () => {
  const plane = createInitialAircraft(1408, 768);
  plane.vx = 320;
  plane.vy = 20;
  plane.angleRad = 0;
  const bomb = computeOrdnanceVelocity(plane, 780, 'he_mortar');
  assert.ok(bomb.vx > 260, 'gravity bomb inherits forward velocity');
  assert.ok(bomb.vy > 80, 'gravity bomb drops downward');

  const cannon = computeOrdnanceVelocity(plane, 1180, 'ap_shell');
  assert.ok(cannon.vx > 1200, 'AP cannon adds aircraft velocity to muzzle speed');
});

test('steep dive into ground after invulnerability triggers crash', () => {
  const plane = createInitialAircraft(1408, 768);
  plane.invulnSec = 0;
  plane.y = 540;
  plane.angleRad = 1.05;
  plane.vy = 260;
  const res = stepAircraftFlight(plane, { ...idleInput, pitchDown: true }, 1 / 60, 1408, 768, flatGround);
  assert.equal(res.crashedNow, true);
  assert.equal(plane.crashed, true);
});
