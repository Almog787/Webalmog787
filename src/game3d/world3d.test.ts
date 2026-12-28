import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCityBlueprint } from './cityGenerator';
import {
  compute3DOrdnanceVelocity,
  createInitialAircraft3D,
  stepAircraft3D,
} from './flightPhysics3D';
import {
  BASE_PLATEAU_HEIGHT,
  generateErodedHeightmap,
  pickWorldMood,
  sampleErodedHeight,
  sampleTerrainHeight,
} from './terrainMath';

test('3D terrain height is deterministic, flat on mission plateau, and rises in alpine ring', () => {
  const h0 = sampleTerrainHeight(0, 0, 0);
  const hRepeat = sampleTerrainHeight(0, 0, 0);
  assert.equal(h0, hRepeat);
  assert.ok(Math.abs(h0 - BASE_PLATEAU_HEIGHT) < 0.05, `expected flat plateau near 18, got ${h0}`);

  let maxNorth = -Infinity;
  for (let z = -350; z >= -750; z -= 40) {
    for (let x = -400; x <= 400; x += 60) {
      maxNorth = Math.max(maxNorth, sampleTerrainHeight(x, z, 0));
    }
  }
  assert.ok(maxNorth > 60, `expected tall alpine ridge in northern horizon, got ${maxNorth}`);
});

test('hydraulic erosion heightmap differs per seed and keeps city peninsula flat', () => {
  const fieldA = generateErodedHeightmap(1042, 64, 900, 900);
  const fieldB = generateErodedHeightmap(9876, 64, 900, 900);
  assert.ok(Math.abs(sampleErodedHeight(fieldA, 0, 0) - BASE_PLATEAU_HEIGHT) < 0.01);
  assert.ok(Math.abs(sampleErodedHeight(fieldB, 0, 0) - BASE_PLATEAU_HEIGHT) < 0.01);

  let diffCount = 0;
  for (let i = 0; i < fieldA.heights.length; i += 13) {
    if (Math.abs(fieldA.heights[i]! - fieldB.heights[i]!) > 1.0) diffCount++;
  }
  assert.ok(diffCount > 15, `expected different terrain per seed, diffCount=${diffCount}`);
  assert.notEqual(pickWorldMood(1042).id, pickWorldMood(1043).id);
});

test('procedural 3D city blueprint generates grounded districts and differs across seeds', () => {
  const cityA = generateCityBlueprint(1042);
  const cityB = generateCityBlueprint(9876);
  assert.ok(cityA.blocks.length >= 45, `expected rich city blocks, got ${cityA.blocks.length}`);
  assert.ok(cityA.skyscraperCount >= 2, 'expected downtown skyscrapers');
  assert.ok(cityA.fuelCount >= 1, 'expected explosive fuel tanks/barrels');
  assert.ok(cityA.roads.length >= 4, 'expected city street grid');
  assert.ok(cityA.coreCount >= 1, 'expected strategic energy cores');
  assert.notEqual(cityA.name, cityB.name);

  const heightsA = cityA.blocks.filter((b) => b.category === 'skyscraper').map((b) => b.y).join(',');
  const heightsB = cityB.blocks.filter((b) => b.category === 'skyscraper').map((b) => b.y).join(',');
  assert.notEqual(heightsA, heightsB, 'expected unique skyline layout per seed');
});

test('idle 3D aircraft cruises straight north safely without crashing', () => {
  const plane = createInitialAircraft3D();
  const z0 = plane.z;
  const input = {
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
  for (let i = 0; i < 60; i++) {
    stepAircraft3D(plane, input, 1 / 60, (x, z) => sampleTerrainHeight(x, z, 0));
  }
  assert.equal(plane.crashed, false);
  assert.ok(plane.z < z0 - 50, `expected forward flight along -Z, z0=${z0}, z1=${plane.z}`);
});

test('pitch up climbs, turn left rotates yaw & banks left, boost raises speed', () => {
  const plane = createInitialAircraft3D();
  const startSpeed = plane.speed;
  const startPitch = plane.pitch;
  const input = {
    pitchUp: true,
    pitchDown: false,
    turnLeft: true,
    turnRight: false,
    throttleUp: false,
    throttleDown: false,
    boost: true,
    aimOffsetX: 0,
    aimOffsetY: 0,
  };
  for (let i = 0; i < 30; i++) {
    stepAircraft3D(plane, input, 1 / 60, (x, z) => sampleTerrainHeight(x, z, 0));
  }
  assert.ok(plane.pitch > startPitch + 0.1, 'expected pitch up to climb');
  assert.ok(plane.yaw > 0.2, 'expected left turn to rotate +yaw');
  assert.ok(plane.roll > 0.15, 'expected left bank roll > 0');
  assert.ok(plane.speed > startSpeed + 20, 'expected boost to raise airspeed');
});

test('outer perimeter automatically turns aircraft back toward center combat bay', () => {
  const plane = createInitialAircraft3D();
  plane.x = 620;
  plane.z = 0;
  plane.yaw = -Math.PI / 2;
  const res = stepAircraft3D(
    plane,
    {
      pitchUp: false,
      pitchDown: false,
      turnLeft: false,
      turnRight: false,
      throttleUp: false,
      throttleDown: false,
      boost: false,
      aimOffsetX: 0,
      aimOffsetY: 0,
    },
    1 / 60,
    () => 0,
  );
  assert.equal(res.perimeterTurn, true);
  assert.ok(plane.yaw > -Math.PI / 2, 'expected perimeter auto-turn back toward center');
});

test('3D ordnance inherits forward aircraft momentum for cannons and bombs', () => {
  const plane = createInitialAircraft3D();
  const bomb = compute3DOrdnanceVelocity(plane, 'he_bomb');
  const cannon = compute3DOrdnanceVelocity(plane, 'autocannon');
  assert.ok(bomb.velocity.z < -50, 'bomb should inherit forward -Z momentum');
  assert.ok(bomb.velocity.y < -10, 'bomb should drop downward');
  assert.ok(cannon.velocity.z < bomb.velocity.z - 120, 'autocannon should fire faster than bomb');
});

test('steep dive into ground after invulnerability triggers crash', () => {
  const plane = createInitialAircraft3D();
  plane.invulnSec = 0;
  plane.y = BASE_PLATEAU_HEIGHT + 4.0;
  plane.x = 0;
  plane.z = 0;
  plane.pitch = -0.85;
  const res = stepAircraft3D(
    plane,
    {
      pitchUp: false,
      pitchDown: true,
      turnLeft: false,
      turnRight: false,
      throttleUp: false,
      throttleDown: false,
      boost: false,
      aimOffsetX: 0,
      aimOffsetY: 0,
    },
    1 / 60,
    () => BASE_PLATEAU_HEIGHT,
  );
  assert.equal(res.crashedNow, true);
  assert.equal(plane.crashed, true);
});
