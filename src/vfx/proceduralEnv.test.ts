import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAlpineMaterial,
  computeSurfaceNormal,
  computeWaveHeight,
  erodedMountainHeight,
  sampleAtmosphericColor,
  sampleCloudDensity,
} from './proceduralEnv';

test('erodedMountainHeight is deterministic, bounded, and non-conical', () => {
  const a = erodedMountainHeight(1.25, 3, 6);
  const b = erodedMountainHeight(1.25, 3, 6);
  assert.equal(a, b);

  let minH = Infinity;
  let maxH = -Infinity;
  for (let i = 0; i < 60; i++) {
    const h = erodedMountainHeight(i * 0.17, 7, 6);
    assert.ok(h >= 0 && h <= 1, `height ${h} out of [0,1]`);
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  assert.ok(maxH - minH > 0.25, 'mountain silhouette should have meaningful relief');
});

test('computeSurfaceNormal produces unit-length normals responding to slope', () => {
  const ridge = [0.1, 0.25, 0.65, 0.9, 0.5, 0.2];
  const nLeft = computeSurfaceNormal(ridge, 1, 0.1);
  const nRight = computeSurfaceNormal(ridge, 4, 0.1);
  assert.ok(Math.abs(Math.hypot(nLeft.nx, nLeft.ny, nLeft.nz) - 1) < 1e-4);
  assert.ok(nLeft.nx < 0, 'rising slope left face should tilt negative X');
  assert.ok(nRight.nx > 0, 'falling slope right face should tilt positive X');
});

test('classifyAlpineMaterial retains snow on high flats and sheds snow on sheer cliffs', () => {
  const flatPeak = classifyAlpineMaterial(0.88, 0.1, 0.6, 0.62);
  const sheerCliff = classifyAlpineMaterial(0.88, 1.8, 0.6, 0.62);
  assert.ok(flatPeak.snowAmount > 0.65, 'high flat peak should hold snow');
  assert.ok(sheerCliff.snowAmount < flatPeak.snowAmount, 'sheer cliff must shed snow');
  assert.ok(flatPeak.roughness < sheerCliff.roughness, 'snow sheen should be smoother than raw scree');
});

test('computeWaveHeight responds to blast ripple impulse near wavefront', () => {
  const calm = computeWaveHeight(100, 1.0);
  const blast = computeWaveHeight(190, 1.0, 0, 1.0, 2.0);
  assert.ok(Number.isFinite(calm) && Number.isFinite(blast));
  const ripple = Math.abs(computeWaveHeight(190 + 7, 1.0, 0, 1.0, 2.5) - computeWaveHeight(190 + 7, 1.0));
  assert.ok(ripple > 0.5, 'blast ripple should noticeably perturb water elevation');
});

test('sampleAtmosphericColor transitions from warm sunset horizon to deep zenith blue', () => {
  const horizon = sampleAtmosphericColor(0.0, 0.9);
  const zenith = sampleAtmosphericColor(1.0, 0.0);
  assert.ok(horizon.r > horizon.b, 'sunset horizon should be warm');
  assert.ok(zenith.b > zenith.r, 'zenith sky should be cool deep blue');
});

test('sampleCloudDensity stays normalized in [0,1] and drifts over time', () => {
  const t0 = sampleCloudDensity(0.4, 0.5, 0);
  const t1 = sampleCloudDensity(0.4, 0.5, 25);
  assert.ok(t0 >= 0 && t0 <= 1);
  assert.ok(t1 >= 0 && t1 <= 1);
  assert.notEqual(t0, t1);
});
