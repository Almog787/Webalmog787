import { Particle, ParticleContainer, Texture } from 'pixi.js';

interface SimParticle {
  node: Particle;
  vx: number;
  vy: number;
  vr: number;
  gravity: number;
  drag: number;
  life: number;
  maxLife: number;
  active: boolean;
  startAlpha: number;
  growRate: number;
}

export class ParticleSystem {
  public readonly container: ParticleContainer;
  private readonly pool: SimParticle[] = [];
  private cursor = 0;
  private textures: Record<string, Texture> = {};
  private fallbackTexture: Texture = Texture.WHITE;

  constructor(maxParticles = 1200) {
    this.container = new ParticleContainer({
      dynamicProperties: {
        position: true,
        rotation: true,
        color: true,
        vertex: true,
      },
    });

    for (let i = 0; i < maxParticles; i++) {
      const node = new Particle({
        texture: Texture.WHITE,
        x: -9999,
        y: -9999,
        anchorX: 0.5,
        anchorY: 0.5,
        alpha: 0,
      });
      this.container.addParticle(node);
      this.pool.push({
        node,
        vx: 0,
        vy: 0,
        vr: 0,
        gravity: 0,
        drag: 0.98,
        life: 0,
        maxLife: 1,
        active: false,
        startAlpha: 1,
        growRate: 0,
      });
    }
  }

  public setTextures(textures: Record<string, Texture>, fallback: Texture): void {
    this.textures = textures;
    this.fallbackTexture = fallback;
  }

  private emitOne(
    texKey: string,
    x: number,
    y: number,
    vx: number,
    vy: number,
    scale: number,
    tint: number,
    maxLife: number,
    gravity: number,
    drag: number,
    startAlpha = 1,
    growRate = 0,
  ): void {
    const slot = this.pool[this.cursor];
    this.cursor = (this.cursor + 1) % this.pool.length;
    if (!slot) return;

    const tex = this.textures[texKey] ?? this.fallbackTexture;
    slot.node.texture = tex;
    slot.node.x = x;
    slot.node.y = y;
    slot.node.scaleX = scale;
    slot.node.scaleY = scale;
    slot.node.rotation = Math.random() * Math.PI * 2;
    slot.node.tint = tint;
    slot.node.alpha = startAlpha;

    slot.vx = vx;
    slot.vy = vy;
    slot.vr = (Math.random() - 0.5) * 6;
    slot.gravity = gravity;
    slot.drag = drag;
    slot.life = 0;
    slot.maxLife = maxLife;
    slot.active = true;
    slot.startAlpha = startAlpha;
    slot.growRate = growRate;
  }

  public emitExplosion(x: number, y: number, radius: number, accentTint = 0xff8a2b): void {
    const scaleFactor = Math.max(0.6, radius / 60);

    // Bright blast core flash sprite
    this.emitOne('muzzle', x, y, 0, 0, 1.3 * scaleFactor, 0xfff7ed, 0.14, 0, 0.9, 0.92, 3.2);

    // Fire core
    const fireCount = Math.min(30, Math.round(18 * scaleFactor));
    for (let i = 0; i < fireCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (40 + Math.random() * 190) * scaleFactor;
      this.emitOne(
        'fire',
        x + (Math.random() - 0.5) * 16,
        y + (Math.random() - 0.5) * 16,
        Math.cos(a) * spd,
        Math.sin(a) * spd - 35,
        0.55 + Math.random() * 0.75 * scaleFactor,
        accentTint,
        0.26 + Math.random() * 0.32,
        -60,
        0.92,
        0.95,
        0.4,
      );
    }

    // Bright sparks
    const sparkCount = Math.min(44, Math.round(26 * scaleFactor));
    for (let i = 0; i < sparkCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (150 + Math.random() * 350) * scaleFactor;
      this.emitOne(
        'spark',
        x,
        y,
        Math.cos(a) * spd,
        Math.sin(a) * spd - 65,
        0.3 + Math.random() * 0.45,
        0xfff2b2,
        0.32 + Math.random() * 0.48,
        520,
        0.97,
      );
    }

    // Rising billowing smoke plumes
    const smokeCount = Math.min(26, Math.round(16 * scaleFactor));
    for (let i = 0; i < smokeCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (25 + Math.random() * 95) * scaleFactor;
      this.emitOne(
        'smoke',
        x + (Math.random() - 0.5) * 26,
        y + (Math.random() - 0.5) * 26,
        Math.cos(a) * spd,
        Math.sin(a) * spd - 50,
        0.75 + Math.random() * 0.9 * scaleFactor,
        0x94a3b8,
        0.85 + Math.random() * 0.95,
        -38,
        0.94,
        0.72,
        0.55,
      );
    }
    this.container.update();
  }

  public emitDustCloud(x: number, y: number, w: number, h: number, tint = 0x94a3b8): void {
    const count = 8;
    for (let i = 0; i < count; i++) {
      const px = x + (Math.random() - 0.5) * w * 0.9;
      const py = y + (Math.random() - 0.5) * h * 0.7;
      this.emitOne(
        'smoke',
        px,
        py,
        (Math.random() - 0.5) * 55,
        -12 - Math.random() * 32,
        0.65 + Math.random() * 0.65,
        tint,
        1.25 + Math.random() * 0.95,
        -14,
        0.95,
        0.48,
        0.42,
      );
    }
    this.container.update();
  }

  public emitGlassMist(x: number, y: number, w: number, h: number): void {
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 65 + Math.random() * 190;
      this.emitOne(
        'spark',
        x + (Math.random() - 0.5) * w * 0.6,
        y + (Math.random() - 0.5) * h * 0.6,
        Math.cos(a) * spd,
        Math.sin(a) * spd - 45,
        0.22 + Math.random() * 0.3,
        0xe0f2fe,
        0.45 + Math.random() * 0.35,
        360,
        0.96,
        0.95,
      );
    }
    this.container.update();
  }

  public emitDirectionalSparks(
    x: number,
    y: number,
    dirX: number,
    dirY: number,
    count = 8,
    tint = 0xfef08a,
  ): void {
    const baseAngle = Math.atan2(dirY, dirX);
    for (let i = 0; i < count; i++) {
      const a = baseAngle + (Math.random() - 0.5) * 1.1;
      const spd = 140 + Math.random() * 240;
      this.emitOne(
        'spark',
        x,
        y,
        Math.cos(a) * spd,
        Math.sin(a) * spd,
        0.25 + Math.random() * 0.3,
        tint,
        0.24 + Math.random() * 0.25,
        460,
        0.97,
      );
    }
    this.container.update();
  }

  public emitMuzzleBlast(x: number, y: number, dirX: number, dirY: number, accentTint: number): void {
    this.emitDirectionalSparks(x, y, dirX, dirY, 7, accentTint);
    for (let i = 0; i < 5; i++) {
      const spread = (Math.random() - 0.5) * 0.7;
      const cos = Math.cos(spread);
      const sin = Math.sin(spread);
      const vx = (dirX * cos - dirY * sin) * (80 + Math.random() * 90);
      const vy = (dirX * sin + dirY * cos) * (80 + Math.random() * 90);
      this.emitOne('smoke', x, y, vx, vy, 0.45 + Math.random() * 0.35, 0xcbd5e1, 0.48, -22, 0.92, 0.55, 0.5);
    }
    this.container.update();
  }

  public emitParticleCurtain(x: number, y: number, w: number, h: number, tint: number): void {
    const count = 14;
    for (let i = 0; i < count; i++) {
      const px = x + (Math.random() - 0.5) * w;
      const py = y + (Math.random() - 0.5) * h;
      const a = Math.random() * Math.PI * 2;
      const spd = 30 + Math.random() * 140;
      this.emitOne(
        i % 3 === 0 ? 'spark' : 'smoke',
        px,
        py,
        Math.cos(a) * spd,
        Math.sin(a) * spd - 20,
        0.35 + Math.random() * 0.45,
        tint,
        0.35 + Math.random() * 0.4,
        240,
        0.95,
      );
    }
    this.container.update();
  }

  public emitTrail(x: number, y: number, tint = 0xfbbf24, key: 'spark' | 'smoke' = 'smoke'): void {
    this.emitOne(
      key,
      x + (Math.random() - 0.5) * 4,
      y + (Math.random() - 0.5) * 4,
      (Math.random() - 0.5) * 20,
      (Math.random() - 0.5) * 20 - 10,
      key === 'spark' ? 0.25 : 0.36,
      tint,
      key === 'spark' ? 0.22 : 0.45,
      key === 'spark' ? 120 : -25,
      0.95,
      key === 'spark' ? 0.95 : 0.65,
      key === 'smoke' ? 0.35 : 0,
    );
  }

  public update(dt: number): void {
    let anyActive = false;
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      if (!p || !p.active) continue;
      anyActive = true;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        p.node.alpha = 0;
        p.node.x = -9999;
        p.node.y = -9999;
        continue;
      }

      const damping = Math.pow(p.drag, dt * 60);
      p.vx *= damping;
      p.vy = p.vy * damping + p.gravity * dt;

      p.node.x += p.vx * dt;
      p.node.y += p.vy * dt;
      p.node.rotation += p.vr * dt;
      if (p.growRate !== 0) {
        p.node.scaleX += p.growRate * dt;
        p.node.scaleY += p.growRate * dt;
      }

      const t = p.life / p.maxLife;
      p.node.alpha = Math.max(0, p.startAlpha * (1 - t * t));
    }
    if (anyActive) {
      this.container.update();
    }
  }

  public clear(): void {
    for (const p of this.pool) {
      p.active = false;
      p.node.alpha = 0;
      p.node.x = -9999;
      p.node.y = -9999;
    }
    this.container.update();
  }
}
