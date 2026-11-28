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
  startTint: number;
}

export class ParticleSystem {
  public readonly container: ParticleContainer;
  private readonly pool: SimParticle[] = [];
  private cursor = 0;
  private textures: Record<string, Texture> = {};
  private fallbackTexture: Texture = Texture.WHITE;

  constructor(maxParticles = 900) {
    this.container = new ParticleContainer({
      dynamicProperties: {
        position: true,
        rotation: true,
        color: true,
        vertex: false,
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
        startTint: 0xffffff,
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
    slot.node.alpha = 1;

    slot.vx = vx;
    slot.vy = vy;
    slot.vr = (Math.random() - 0.5) * 6;
    slot.gravity = gravity;
    slot.drag = drag;
    slot.life = 0;
    slot.maxLife = maxLife;
    slot.active = true;
    slot.startTint = tint;
  }

  public emitExplosion(x: number, y: number, radius: number, accentTint = 0xff8a2b): void {
    const scaleFactor = Math.max(0.6, radius / 60);
    // Fire core
    const fireCount = Math.min(28, Math.round(16 * scaleFactor));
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
        0.25 + Math.random() * 0.3,
        -60,
        0.92,
      );
    }

    // Bright sparks
    const sparkCount = Math.min(40, Math.round(24 * scaleFactor));
    for (let i = 0; i < sparkCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (140 + Math.random() * 340) * scaleFactor;
      this.emitOne(
        'spark',
        x,
        y,
        Math.cos(a) * spd,
        Math.sin(a) * spd - 60,
        0.3 + Math.random() * 0.45,
        0xfff2b2,
        0.3 + Math.random() * 0.45,
        520,
        0.97,
      );
    }

    // Smoke plumes
    const smokeCount = Math.min(24, Math.round(14 * scaleFactor));
    for (let i = 0; i < smokeCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (25 + Math.random() * 95) * scaleFactor;
      this.emitOne(
        'smoke',
        x + (Math.random() - 0.5) * 24,
        y + (Math.random() - 0.5) * 24,
        Math.cos(a) * spd,
        Math.sin(a) * spd - 45,
        0.75 + Math.random() * 0.9 * scaleFactor,
        0x94a3b8,
        0.65 + Math.random() * 0.75,
        -45,
        0.94,
      );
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

      const t = p.life / p.maxLife;
      p.node.alpha = Math.max(0, 1 - t * t);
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
