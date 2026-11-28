export const FIXED_DT = 1 / 60;
export const MAX_DELTA_SEC = 0.1;

export class FixedLoop {
  private accumulator = 0;
  private hitstopSec = 0;
  private lastTimestampMs = 0;
  private running = false;
  private paused = false;
  private rafId = 0;

  private fpsFrameCount = 0;
  private fpsElapsedSec = 0;
  public currentFps = 60;
  public totalFrames = 0;

  private readonly onFixedStep: (dt: number) => void;
  private readonly onVfxStep: (dt: number) => void;
  private readonly onRender: (alpha: number, frameDt: number) => void;

  constructor(callbacks: {
    onFixedStep: (dt: number) => void;
    onVfxStep: (dt: number) => void;
    onRender: (alpha: number, frameDt: number) => void;
  }) {
    this.onFixedStep = callbacks.onFixedStep;
    this.onVfxStep = callbacks.onVfxStep;
    this.onRender = callbacks.onRender;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTimestampMs = performance.now();
    this.rafId = requestAnimationFrame(this.frame);
  }

  public stop(): void {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) {
      this.lastTimestampMs = performance.now();
      this.accumulator = 0;
    }
  }

  public triggerHitstop(ms: number): void {
    const sec = Math.max(0, ms) / 1000;
    if (sec > this.hitstopSec) {
      this.hitstopSec = sec;
    }
  }

  public resetTiming(): void {
    this.accumulator = 0;
    this.hitstopSec = 0;
    this.lastTimestampMs = performance.now();
  }

  private frame = (nowMs: number): void => {
    if (!this.running) return;

    let deltaSec = (nowMs - this.lastTimestampMs) / 1000;
    this.lastTimestampMs = nowMs;

    if (deltaSec < 0) deltaSec = 0;
    // Spiral of death guard when tab loses focus
    if (deltaSec > MAX_DELTA_SEC) deltaSec = MAX_DELTA_SEC;

    this.fpsFrameCount++;
    this.fpsElapsedSec += deltaSec;
    if (this.fpsElapsedSec >= 0.5) {
      this.currentFps = Math.round(this.fpsFrameCount / this.fpsElapsedSec);
      this.fpsFrameCount = 0;
      this.fpsElapsedSec = 0;
    }
    this.totalFrames++;

    if (!this.paused) {
      // Camera trauma & VFX particles continue updating during hitstop
      this.onVfxStep(deltaSec);

      if (this.hitstopSec > 0) {
        this.hitstopSec = Math.max(0, this.hitstopSec - deltaSec);
      } else {
        this.accumulator += deltaSec;
        while (this.accumulator >= FIXED_DT) {
          this.onFixedStep(FIXED_DT);
          this.accumulator -= FIXED_DT;
        }
      }
    }

    const alpha = this.paused ? 1 : this.accumulator / FIXED_DT;
    this.onRender(alpha, deltaSec);

    this.rafId = requestAnimationFrame(this.frame);
  };
}
