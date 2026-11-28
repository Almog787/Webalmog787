import RAPIER from '@dimforge/rapier2d-compat';

export const PIXELS_PER_METER = 64.0;
export const GRAVITY_MPS2 = 9.81;
export const GRAVITY_PX_S2 = GRAVITY_MPS2 * PIXELS_PER_METER; // 627.84 px/s^2

export class PhysicsWorld {
  public readonly world: RAPIER.World;
  public readonly eventQueue: RAPIER.EventQueue;
  private disposed = false;

  constructor(worldWidth: number, worldHeight: number) {
    // Verified Rapier2D scale: multiply gravity by lengthUnit (64 px/m)
    this.world = new RAPIER.World({ x: 0.0, y: GRAVITY_PX_S2 });
    this.world.lengthUnit = PIXELS_PER_METER;
    this.world.maxCcdSubsteps = 4;
    this.eventQueue = new RAPIER.EventQueue(true);

    this.createArenaBounds(worldWidth, worldHeight);
  }

  private createArenaBounds(worldWidth: number, worldHeight: number): void {
    const wallThickness = 64;
    const floorBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    // Solid floor well below terrain bottom
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(worldWidth, wallThickness)
        .setTranslation(worldWidth * 0.5, worldHeight + wallThickness)
        .setCollisionGroups((0x0001 << 16) | 0xffff),
      floorBody,
    );
    // Left boundary wall
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(wallThickness, worldHeight)
        .setTranslation(-wallThickness, worldHeight * 0.5)
        .setCollisionGroups((0x0001 << 16) | 0xffff),
      floorBody,
    );
    // Right boundary wall
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(wallThickness, worldHeight)
        .setTranslation(worldWidth + wallThickness, worldHeight * 0.5)
        .setCollisionGroups((0x0001 << 16) | 0xffff),
      floorBody,
    );
  }

  public step(): void {
    if (this.disposed) return;
    this.world.step(this.eventQueue);
  }

  public castRay(
    originX: number,
    originY: number,
    dirX: number,
    dirY: number,
    maxDistance: number,
    excludeBody?: RAPIER.RigidBody,
  ): RAPIER.RayColliderHit | null {
    const ray = new RAPIER.Ray({ x: originX, y: originY }, { x: dirX, y: dirY });
    return this.world.castRay(
      ray,
      maxDistance,
      true,
      undefined,
      undefined,
      undefined,
      excludeBody,
    );
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.eventQueue.free();
    this.world.free();
  }
}
