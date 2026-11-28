import RAPIER from '@dimforge/rapier2d-compat';
import { Container, Sprite, Texture } from 'pixi.js';
import { PIXELS_PER_METER } from '../physics/PhysicsWorld';

export interface PooledDebrisSlot {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  sprite: Sprite;
  active: boolean;
  lifeSec: number;
  maxLifeSec: number;
  prevX: number;
  prevY: number;
  prevAngle: number;
  currX: number;
  currY: number;
  currAngle: number;
}

const PARK_X = -10000;
const PARK_Y = -10000;

export class DebrisObjectPool {
  private readonly capacity: number;
  private slots: PooledDebrisSlot[] = [];
  private cursor = 0;
  private layer: Container | null = null;
  private textures: Record<string, Texture> = {};
  private fallbackTexture: Texture = Texture.WHITE;

  constructor(capacity = 300) {
    this.capacity = capacity;
  }

  public init(
    world: RAPIER.World,
    layer: Container,
    textures: Record<string, Texture>,
    fallbackTexture: Texture,
  ): void {
    this.dispose(world);
    this.layer = layer;
    this.textures = textures;
    this.fallbackTexture = fallbackTexture;
    this.slots = [];
    this.cursor = 0;

    for (let i = 0; i < this.capacity; i++) {
      const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(PARK_X, PARK_Y - i * 4)
        .setCanSleep(true)
        .setLinearDamping(0.35)
        .setAngularDamping(0.45);
      const body = world.createRigidBody(bodyDesc);
      body.setEnabled(false);
      body.sleep();

      const colliderDesc = RAPIER.ColliderDesc.cuboid(5, 5)
        .setDensity(1.1)
        .setFriction(0.65)
        .setRestitution(0.18)
        .setCollisionGroups((0x0004 << 16) | 0x0003); // Debris collides with terrain & blocks, not other debris
      const collider = world.createCollider(colliderDesc, body);

      const sprite = new Sprite(fallbackTexture);
      sprite.anchor.set(0.5);
      sprite.visible = false;
      sprite.width = 12;
      sprite.height = 12;
      layer.addChild(sprite);

      this.slots.push({
        body,
        collider,
        sprite,
        active: false,
        lifeSec: 0,
        maxLifeSec: 5.5,
        prevX: PARK_X,
        prevY: PARK_Y,
        prevAngle: 0,
        currX: PARK_X,
        currY: PARK_Y,
        currAngle: 0,
      });
    }
  }

  public spawnBurst(
    originX: number,
    originY: number,
    spreadW: number,
    spreadH: number,
    count: number,
    textureKey: string,
    tint: number,
    blastDirX: number,
    blastDirY: number,
    baseSpeed = 240,
  ): void {
    if (this.slots.length === 0) return;
    const tex = this.textures[textureKey] ?? this.fallbackTexture;

    for (let i = 0; i < count; i++) {
      const slot = this.slots[this.cursor];
      this.cursor = (this.cursor + 1) % this.slots.length;
      if (!slot) continue;

      const ox = originX + (Math.random() - 0.5) * spreadW;
      const oy = originY + (Math.random() - 0.5) * spreadH;
      const angle = Math.random() * Math.PI * 2;
      const speed = baseSpeed * (0.5 + Math.random() * 0.9);
      const vx = Math.cos(angle) * speed + blastDirX * (0.4 + Math.random() * 0.6);
      const vy = Math.sin(angle) * speed - 80 + blastDirY * (0.4 + Math.random() * 0.6);
      const size = 8 + Math.random() * 8;

      slot.body.setEnabled(true);
      slot.body.setTranslation({ x: ox, y: oy }, true);
      slot.body.setRotation(angle, true);
      slot.body.setLinvel({ x: vx, y: vy }, true);
      slot.body.setAngvel((Math.random() - 0.5) * 14, true);
      slot.body.wakeUp();

      slot.sprite.texture = tex;
      slot.sprite.tint = tex === this.fallbackTexture ? tint : 0xffffff;
      slot.sprite.width = size;
      slot.sprite.height = size;
      slot.sprite.alpha = 1;
      slot.sprite.visible = true;

      slot.active = true;
      slot.lifeSec = 0;
      slot.maxLifeSec = 3.5 + Math.random() * 2.5;
      slot.prevX = ox;
      slot.prevY = oy;
      slot.prevAngle = angle;
      slot.currX = ox;
      slot.currY = oy;
      slot.currAngle = angle;
    }
  }

  public preStep(): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s || !s.active) continue;
      s.prevX = s.currX;
      s.prevY = s.currY;
      s.prevAngle = s.currAngle;
    }
  }

  public postStep(dt: number, worldHeight: number): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s || !s.active) continue;

      s.lifeSec += dt;
      const pos = s.body.translation();
      s.currX = pos.x;
      s.currY = pos.y;
      s.currAngle = s.body.rotation();

      if (s.lifeSec >= s.maxLifeSec || pos.y > worldHeight + 250) {
        this.deactivate(s, i);
      } else if (s.lifeSec > s.maxLifeSec - 0.8) {
        s.sprite.alpha = Math.max(0, (s.maxLifeSec - s.lifeSec) / 0.8);
      }
    }
  }

  public renderInterpolated(alpha: number): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s || !s.active) continue;
      s.sprite.x = s.prevX + (s.currX - s.prevX) * alpha;
      s.sprite.y = s.prevY + (s.currY - s.prevY) * alpha;
      s.sprite.rotation = s.prevAngle + (s.currAngle - s.prevAngle) * alpha;
    }
  }

  public applyRadialImpulse(cx: number, cy: number, radius: number, impulseStrength: number): void {
    const rSq = radius * radius;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s || !s.active) continue;
      const pos = s.body.translation();
      const dx = pos.x - cx;
      const dy = pos.y - cy;
      const dSq = dx * dx + dy * dy;
      if (dSq > rSq || dSq < 1e-4) continue;
      const dist = Math.sqrt(dSq);
      const falloff = 1 - dist / radius;
      const mag = impulseStrength * falloff * 0.12 * PIXELS_PER_METER;
      s.body.applyImpulse({ x: (dx / dist) * mag, y: ((dy / dist) * mag) - 0.35 * mag }, true);
    }
  }

  private deactivate(slot: PooledDebrisSlot, idx: number): void {
    slot.active = false;
    slot.sprite.visible = false;
    slot.body.setLinvel({ x: 0, y: 0 }, false);
    slot.body.setAngvel(0, false);
    slot.body.setTranslation({ x: PARK_X, y: PARK_Y - idx * 4 }, false);
    slot.body.sleep();
    slot.body.setEnabled(false);
  }

  public dispose(world?: RAPIER.World): void {
    for (const s of this.slots) {
      if (this.layer && s.sprite.parent === this.layer) {
        this.layer.removeChild(s.sprite);
      }
      s.sprite.destroy();
      if (world) {
        try {
          world.removeRigidBody(s.body);
        } catch {
          // world already freed
        }
      }
    }
    this.slots = [];
  }
}
