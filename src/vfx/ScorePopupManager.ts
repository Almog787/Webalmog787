import { Container, Text } from 'pixi.js';

interface ActivePopup {
  label: Text;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  baseScale: number;
}

/**
 * Pooled floating world-space score & combo cascade popups.
 * Uses un-bloomed hudWorldLayer so typography remains razor-sharp over explosions.
 */
export class ScorePopupManager {
  private readonly layer: Container;
  private readonly active: ActivePopup[] = [];
  private readonly pool: Text[] = [];
  private readonly maxActive = 26;

  constructor(layer: Container) {
    this.layer = layer;
  }

  private acquireText(): Text {
    const recycled = this.pool.pop();
    if (recycled) {
      recycled.visible = true;
      return recycled;
    }
    const text = new Text({
      text: '',
      style: {
        fontFamily: 'Barlow Condensed, Plus Jakarta Sans, sans-serif',
        fontSize: 22,
        fontWeight: '700',
        fill: '#ffffff',
        stroke: { color: '#090d16', width: 4 },
        letterSpacing: 0.5,
      },
    });
    text.anchor.set(0.5);
    this.layer.addChild(text);
    return text;
  }

  public spawnScore(x: number, y: number, points: number, colorHex = '#fbbf24', labelSuffix = ''): void {
    if (points <= 0) return;
    if (this.active.length >= this.maxActive) {
      this.recycleAt(0);
    }
    const text = this.acquireText();
    text.text = `+${points}${labelSuffix}`;
    text.style.fill = colorHex;
    text.style.fontSize = points >= 400 ? 28 : points >= 200 ? 24 : 20;
    text.x = x;
    text.y = y - 10;
    text.alpha = 1;
    text.scale.set(0.75);

    this.active.push({
      label: text,
      vx: (Math.random() - 0.5) * 22,
      vy: -56 - Math.random() * 20,
      life: 0,
      maxLife: 0.95,
      baseScale: 1,
    });
  }

  public spawnCombo(x: number, y: number, comboCount: number, bonusPoints: number): void {
    if (comboCount < 2) return;
    if (this.active.length >= this.maxActive) {
      this.recycleAt(0);
    }
    const text = this.acquireText();
    const tag = comboCount >= 6 ? 'COLLAPSE' : comboCount >= 4 ? 'CASCADE' : 'CHAIN';
    text.text = `${comboCount}x ${tag}! +${bonusPoints}`;
    text.style.fill = comboCount >= 5 ? '#34d399' : '#38bdf8';
    text.style.fontSize = Math.min(34, 24 + comboCount * 1.5);
    text.x = x;
    text.y = y - 28;
    text.alpha = 1;
    text.scale.set(0.65);

    this.active.push({
      label: text,
      vx: 0,
      vy: -68,
      life: 0,
      maxLife: 1.2,
      baseScale: 1.08,
    });
  }

  public update(dt: number): void {
    for (let i = this.active.length - 1; i >= 0; i--) {
      const p = this.active[i]!;
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.recycleAt(i);
        continue;
      }

      const progress = p.life / p.maxLife;
      p.label.x += p.vx * dt;
      p.label.y += p.vy * dt;
      p.vy *= Math.pow(0.95, dt * 60);

      // Quick spring pop-in then smooth fade out
      const pop = progress < 0.16 ? 0.75 + (progress / 0.16) * 0.35 : 1.1 - Math.min(0.1, (progress - 0.16) * 0.25);
      p.label.scale.set(pop * p.baseScale);
      p.label.alpha = progress > 0.6 ? Math.max(0, 1 - (progress - 0.6) / 0.4) : 1;
    }
  }

  private recycleAt(idx: number): void {
    const p = this.active[idx];
    if (!p) return;
    p.label.visible = false;
    this.pool.push(p.label);
    this.active.splice(idx, 1);
  }

  public clear(): void {
    while (this.active.length > 0) {
      this.recycleAt(this.active.length - 1);
    }
  }
}
