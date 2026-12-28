import { MotionBlurFilter } from 'pixi-filters';
import { Container, Graphics } from 'pixi.js';
import type { AircraftState } from './flightPhysics';

interface ContrailPoint {
  x: number;
  y: number;
  age: number;
  inCloud: boolean;
}

export class StrikeAircraft {
  public readonly root = new Container();
  private readonly contrailGraphic = new Graphics();
  private readonly jetContainer = new Container();
  private readonly bodyGraphic = new Graphics();
  private readonly flameGraphic = new Graphics();
  private readonly motionBlur: MotionBlurFilter;

  private readonly upperTrail: ContrailPoint[] = [];
  private readonly lowerTrail: ContrailPoint[] = [];
  private trailTimer = 0;
  private flickerAccum = 0;

  constructor(parentLayer: Container) {
    this.root.addChild(this.contrailGraphic);
    this.jetContainer.addChild(this.flameGraphic);
    this.jetContainer.addChild(this.bodyGraphic);
    this.root.addChild(this.jetContainer);

    this.motionBlur = new MotionBlurFilter({
      velocity: { x: 0, y: 0 },
      kernelSize: 5,
    });
    this.jetContainer.filters = [this.motionBlur];

    this.drawFighterMesh();
    parentLayer.addChild(this.root);
  }

  private drawFighterMesh(): void {
    const g = this.bodyGraphic;
    g.clear();

    // 1. Far vertical tailplane fin (cool slate-blue shaded)
    g.poly([-30, -2, -36, -16, -24, -16, -12, -2])
      .fill({ color: 0x334155 })
      .stroke({ width: 1.2, color: 0x0f172a });
    // Squadron amber tail flash stripe
    g.poly([-33, -12, -25, -12, -22, -7, -31, -7]).fill({ color: 0xf59e0b });

    // 2. Main swept delta wing underside (dark shadow AO)
    g.poly([-14, 3, -24, 11, -10, 10, 8, 3])
      .fill({ color: 0x1e293b })
      .stroke({ width: 1.0, color: 0x090d16 });

    // 3. Engine exhaust nozzle (titanium/carbon)
    g.poly([-26, -5, -34, -4, -34, 4, -26, 5])
      .fill({ color: 0x1e293b })
      .stroke({ width: 1.1, color: 0x64748b });

    // 4. Sculpted metallic fuselage (brushed slate + warm sunset upper bevel)
    g.poly([-27, -4.5, -6, -6.5, 16, -5.5, 36, -0.5, 39, 0.8, 22, 4.5, -10, 5.5, -27, 4.5])
      .fill({ color: 0x475569 })
      .stroke({ width: 1.3, color: 0x0f172a });

    // Upper sunlit metallic panel sheen (matching sunset key light)
    g.poly([-24, -4, -4, -5.8, 16, -4.8, 34, -0.5, 14, -1.5, -20, -1.5])
      .fill({ color: 0xcbd5e1, alpha: 0.72 });
    // Warm amber rim specular line along fuselage spine
    g.moveTo(-22, -4.5).lineTo(14, -5.2).lineTo(35, -0.5)
      .stroke({ width: 1.3, color: 0xfed7aa, alpha: 0.85 });

    // Dark belly shadow & air intake vent
    g.poly([-18, 2, 18, 1.5, 22, 4.2, -10, 5.1, -24, 4.1])
      .fill({ color: 0x0f172a, alpha: 0.62 });
    g.poly([4, 2.5, 13, 2.2, 12, 6.2, 2, 6.0])
      .fill({ color: 0x1e293b })
      .stroke({ width: 0.9, color: 0x334155 });

    // Squadron wing stripe + nose radome
    g.poly([25, -3.5, 38, 0.4, 25, 3.3]).fill({ color: 0x1e293b });
    g.moveTo(30, -1.8).lineTo(39, 0.6).stroke({ width: 1.2, color: 0xf59e0b });
    g.rect(-18, -1, 14, 2.2).fill({ color: 0xf59e0b });

    // 5. Curved tinted glass canopy with Fresnel sunset highlight
    g.poly([-4, -5.5, 3, -10.8, 13, -10.2, 19, -4.8])
      .fill({ color: 0x0ea5e9, alpha: 0.75 })
      .stroke({ width: 1.2, color: 0x0f172a });
    g.poly([0, -6.2, 5, -9.8, 11, -9.4, 13, -5.8])
      .fill({ color: 0xfff7ed, alpha: 0.65 });

    // 6. Wingtip ordnance pylon + sidewinder rail
    g.rect(-4, 5.5, 14, 2.6).fill({ color: 0x334155 });
    g.rect(1, 7.6, 12, 2.2).fill({ color: 0xe2e8f0 });
    g.rect(11, 7.6, 3, 2.2).fill({ color: 0xf43f5e });

    // Tiny glowing wingtip navigation strobe
    g.circle(-16, 9, 1.8).fill({ color: 0x22d3ee, alpha: 0.95 });
  }

  public clearTrails(): void {
    this.upperTrail.length = 0;
    this.lowerTrail.length = 0;
    this.contrailGraphic.clear();
  }

  public update(state: AircraftState, dt: number): void {
    this.flickerAccum += dt * 42;
    this.jetContainer.visible = !state.crashed;
    this.jetContainer.x = state.x;
    this.jetContainer.y = state.y;
    this.jetContainer.rotation = state.angleRad;
    this.jetContainer.scale.set(1.22, 1.22 * state.flipY);

    // Subtle speed-driven MotionBlurFilter on jet during boost/high speed
    const spd = Math.hypot(state.vx, state.vy);
    if (spd > 310 || state.boostActive) {
      const k = state.boostActive ? 0.022 : 0.01;
      this.motionBlur.velocity = {
        x: Math.max(-16, Math.min(16, state.vx * k)),
        y: Math.max(-16, Math.min(16, state.vy * k)),
      };
    } else {
      this.motionBlur.velocity = { x: 0, y: 0 };
    }

    // Dynamic afterburner exhaust plume
    this.flameGraphic.clear();
    if (!state.crashed) {
      const power = state.boostActive ? 1.45 : Math.max(0.25, state.throttle);
      const flicker = 0.85 + 0.25 * Math.sin(this.flickerAccum) + 0.1 * Math.cos(this.flickerAccum * 1.9);
      const len = (18 + power * 28) * flicker;
      const halfW = state.boostActive ? 5.2 : 3.6;

      // Outer orange-amber plasma plume
      this.flameGraphic
        .poly([-33, -halfW, -33 - len, 0, -33, halfW])
        .fill({ color: state.boostActive ? 0x38bdf8 : 0xf97316, alpha: 0.78 });
      // Inner hot gold-white Mach diamond core
      this.flameGraphic
        .poly([-33, -halfW * 0.52, -33 - len * 0.62, 0, -33, halfW * 0.52])
        .fill({ color: 0xfef9c3, alpha: 0.96 });
      if (state.boostActive) {
        this.flameGraphic.circle(-33 - len * 0.28, 0, 2.4).fill({ color: 0xe0f2fe, alpha: 0.9 });
      }
    }

    // Emit wingtip condensation contrails (thicker & brighter when passing through clouds or boosting!)
    this.trailTimer += dt;
    if (!state.crashed && this.trailTimer >= 0.025) {
      this.trailTimer = 0;
      const cos = Math.cos(state.angleRad);
      const sin = Math.sin(state.angleRad);
      const tipRear = -24;
      const tipSpan = 11 * state.flipY;
      this.upperTrail.push({
        x: state.x + cos * tipRear - sin * (-tipSpan),
        y: state.y + sin * tipRear + cos * (-tipSpan),
        age: 0,
        inCloud: state.inCloud || state.boostActive,
      });
      this.lowerTrail.push({
        x: state.x + cos * tipRear - sin * tipSpan,
        y: state.y + sin * tipRear + cos * tipSpan,
        age: 0,
        inCloud: state.inCloud || state.boostActive,
      });
      if (this.upperTrail.length > 50) this.upperTrail.shift();
      if (this.lowerTrail.length > 50) this.lowerTrail.shift();
    }

    const g = this.contrailGraphic;
    g.clear();
    const drawRibbon = (pts: ContrailPoint[]) => {
      for (let i = pts.length - 1; i >= 0; i--) {
        pts[i]!.age += dt;
        if (pts[i]!.age > 1.05) {
          pts.splice(i, 1);
        }
      }
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!;
        const b = pts[i]!;
        const fade = Math.max(0, 1 - b.age / 1.05);
        g.moveTo(a.x, a.y)
          .lineTo(b.x, b.y)
          .stroke({
            width: b.inCloud ? 2.8 * fade + 0.8 : 1.5 * fade + 0.4,
            color: b.inCloud ? 0xf8fafc : 0xffedd5,
            alpha: fade * (b.inCloud ? 0.56 : 0.28),
          });
      }
    };
    drawRibbon(this.upperTrail);
    drawRibbon(this.lowerTrail);
  }

  public dispose(): void {
    if (this.root.parent) {
      this.root.parent.removeChild(this.root);
    }
    this.root.destroy({ children: true });
  }
}
