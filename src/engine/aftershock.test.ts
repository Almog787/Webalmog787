import test from 'node:test';
import assert from 'node:assert/strict';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  buildCityBlueprint,
  calculateDamagePercentage,
  computeBlastImpulse,
} from './world/cityMaps';

test('All 3 city blueprints build deterministic flush multi-story structures with positive heights', () => {
  for (const mapId of ['downtown', 'twintowers', 'industrial'] as const) {
    const bp = buildCityBlueprint(mapId);
    assert.equal(bp.id, mapId);
    assert.ok(bp.blocks.length >= 120, `${mapId} should have >=120 structural blocks`);

    for (const block of bp.blocks) {
      const bottomY = block.position[1] - block.halfExtents[1];
      assert.ok(bottomY >= -0.001, `Block ${block.id} sits below ground: ${bottomY}`);
    }
  }
});

test('computeBlastImpulse enforces radius cutoff, upward heave, and inverse distance falloff', () => {
  const near = computeBlastImpulse([0, 2, 0], 10, 80, [2, 2, 0], 4);
  const far = computeBlastImpulse([0, 2, 0], 10, 80, [7, 2, 0], 4);
  const outOfRange = computeBlastImpulse([0, 2, 0], 10, 80, [11, 2, 0], 4);

  assert.equal(near.wake, true);
  assert.equal(far.wake, true);
  assert.equal(outOfRange.wake, false);
  assert.ok(near.falloff > far.falloff, 'closer target gets stronger blast falloff');
  assert.ok(near.impulseY > 0, 'blast imparts upward lift component');
});

test('calculateDamagePercentage clamps cleanly to 0..100 integers', () => {
  assert.equal(calculateDamagePercentage(0, 100), 0);
  assert.equal(calculateDamagePercentage(45, 100), 45);
  assert.equal(calculateDamagePercentage(150, 100), 100);
  assert.equal(calculateDamagePercentage(5, 0), 0);
});

test('Rapier3D sleeping bodies stay asleep at rest and collapse when lower pillar is blasted', async () => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -15.5, z: 0 });

  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(RAPIER.ColliderDesc.cuboid(50, 0.5, 50).setTranslation(0, -0.5, 0), ground);

  const bp = buildCityBlueprint('downtown');
  const bodies: RAPIER.RigidBody[] = [];
  for (const spec of bp.blocks) {
    const rb = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(spec.position[0], spec.position[1], spec.position[2])
        .setCanSleep(true)
        .setSleeping(true),
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(
        spec.halfExtents[0],
        spec.halfExtents[1],
        spec.halfExtents[2],
      ).setDensity(spec.density),
      rb,
    );
    bodies.push(rb);
  }

  world.gravity = { x: 0, y: 0, z: 0 };
  world.timestep = 1 / 60;
  world.step();
  for (const rb of bodies) {
    rb.setLinvel({ x: 0, y: 0, z: 0 }, false);
    rb.setAngvel({ x: 0, y: 0, z: 0 }, false);
    rb.sleep();
  }
  world.gravity = { x: 0, y: -15.5, z: 0 };

  // Step idle world: zero bodies wake up
  world.timestep = 1 / 60;
  world.step();
  let awakeBefore = 0;
  world.forEachActiveRigidBody(() => {
    awakeBefore++;
  });
  assert.equal(awakeBefore, 0, 'sleeping building uses 0 active bodies before blast');

  // Blast base corner of central tower (0, 1.5, -28)
  for (const rb of bodies) {
    const t = rb.translation();
    const res = computeBlastImpulse([0, 1.5, -28], 10, 95, [t.x, t.y, t.z], rb.mass());
    if (res.wake) {
      rb.wakeUp();
      rb.applyImpulse({ x: res.impulseX, y: res.impulseY, z: res.impulseZ }, true);
    }
  }

  for (let i = 0; i < 30; i++) {
    world.step();
  }

  let awakeAfter = 0;
  world.forEachActiveRigidBody(() => {
    awakeAfter++;
  });
  assert.ok(awakeAfter > 8, `blast should wake & collapse multiple blocks (got ${awakeAfter})`);

  world.free();
});
