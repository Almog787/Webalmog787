import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  createInitialFighterState,
  stepFlightPhysics,
  type FlightInput,
} from './aircraft/flightPhysics';
import { solveBallisticCCIP } from './combat/OrdnanceSystem';
import {
  buildChunkGeometryData,
  CHUNK_SIZE,
  DEFAULT_WORLD_SEED,
  generateChunkTargets,
  sampleTerrainHeight,
  sampleTerrainSlope,
} from './world/terrainMath';

const IDLE_INPUT: FlightInput = {
  pitchUp: false,
  pitchDown: false,
  rollLeft: false,
  rollRight: false,
  yawLeft: false,
  yawRight: false,
  afterburner: false,
  airbrake: false,
  mouseSteerX: 0,
  mouseSteerY: 0,
};

test('sampleTerrainHeight and sampleTerrainSlope are deterministic and finite', () => {
  const h1 = sampleTerrainHeight(120, -960, DEFAULT_WORLD_SEED);
  const h2 = sampleTerrainHeight(120, -960, DEFAULT_WORLD_SEED);
  assert.equal(h1, h2);
  assert.ok(Number.isFinite(h1));

  // Hero city basin around (0, -960) should form a flat buildable plateau near 22m
  assert.ok(Math.abs(h1 - 22) < 1.5, `Expected flat city plateau ~22m, got ${h1}`);
  const slope = sampleTerrainSlope(0, -960, DEFAULT_WORLD_SEED);
  assert.ok(slope.slope < 0.02, `Expected nearly flat city center slope, got ${slope.slope}`);
});

test('buildChunkGeometryData produces valid crack-free LOD skirts and deterministic targets', () => {
  const lod64 = buildChunkGeometryData(0, -3, 64, DEFAULT_WORLD_SEED);
  const lod16 = buildChunkGeometryData(0, -3, 16, DEFAULT_WORLD_SEED);

  // Top verts + 4 downward edge skirts
  assert.equal(lod64.positions.length, ((65 * 65) + 4 * 65 * 2) * 3);
  assert.equal(lod16.positions.length, ((17 * 17) + 4 * 17 * 2) * 3);
  assert.equal(lod64.normals.length, lod64.positions.length);

  // Corner height of LOD 64 and LOD 16 must match identically
  assert.equal(lod64.positions[1], lod16.positions[1]);
  assert.ok(lod64.targets.length > 0, 'City chunk should generate destructible targets');

  const targetsAgain = generateChunkTargets(0, -3, DEFAULT_WORLD_SEED);
  assert.equal(targetsAgain.length, lod64.targets.length);
  assert.equal(targetsAgain[0].worldX, lod64.targets[0].worldX);

  // Verify chunk boundaries span exact [0..CHUNK_SIZE]
  assert.equal(lod16.positions[0], 0);
  assert.equal(lod16.positions[16 * 3], CHUNK_SIZE);
});

test('Quaternion 6-DoF loop physics stays finite without gimbal lock through 360-degree pitch loop', () => {
  const state = createInitialFighterState(DEFAULT_WORLD_SEED);
  state.position.y = 800; // high altitude for full vertical loop
  const origin = new THREE.Vector3(0, 0, 0);

  const pitchLoopInput: FlightInput = {
    ...IDLE_INPUT,
    pitchUp: true,
    afterburner: true,
  };

  for (let i = 0; i < 320; i++) {
    stepFlightPhysics(state, pitchLoopInput, 1 / 60, origin, DEFAULT_WORLD_SEED);
    assert.ok(Number.isFinite(state.quaternion.x));
    assert.ok(Number.isFinite(state.quaternion.w));
    assert.ok(Math.abs(state.quaternion.length() - 1) < 1e-4);
    assert.ok(Number.isFinite(state.position.x));
    assert.ok(Number.isFinite(state.position.y));
    assert.ok(Number.isFinite(state.position.z));
  }
});

test('solveBallisticCCIP intersects terrain ahead of diving aircraft cleanly', () => {
  const origin = new THREE.Vector3(0, 0, 0);
  const startPos = new THREE.Vector3(0, 220, -1000);
  const startVel = new THREE.Vector3(0, -25, -140);

  const ccip = solveBallisticCCIP(startPos, startVel, origin, DEFAULT_WORLD_SEED);
  assert.equal(ccip.valid, true);
  assert.ok(ccip.point.z < startPos.z);
  assert.ok(ccip.timeToImpact > 0 && ccip.timeToImpact < 10);

  const surfaceAtImpact = Math.max(
    0,
    sampleTerrainHeight(ccip.point.x + origin.x, ccip.point.z + origin.z, DEFAULT_WORLD_SEED),
  );
  assert.ok(Math.abs(ccip.point.y - surfaceAtImpact) < 0.5);
});
