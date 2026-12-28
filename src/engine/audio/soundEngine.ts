export class ProceduralSoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private turbineOsc: OscillatorNode | null = null;
  private noiseFilter: BiquadFilterNode | null = null;
  private noiseGain: GainNode | null = null;
  private noiseSource: AudioBufferSourceNode | null = null;
  private muted = false;
  private started = false;

  public unlock(): void {
    if (this.started) {
      if (this.ctx?.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.45;
      master.connect(ctx.destination);
      this.masterGain = master;

      const engineGain = ctx.createGain();
      engineGain.gain.value = 0.0;
      engineGain.connect(master);
      this.engineGain = engineGain;

      // Turbine whine oscillator
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 140;
      const oscFilter = ctx.createBiquadFilter();
      oscFilter.type = 'bandpass';
      oscFilter.frequency.value = 420;
      oscFilter.Q.value = 2.2;
      const oscGain = ctx.createGain();
      oscGain.gain.value = 0.08;
      osc.connect(oscFilter);
      oscFilter.connect(oscGain);
      oscGain.connect(engineGain);
      osc.start();
      this.turbineOsc = osc;

      // White noise buffer for jet afterburner roar & explosions
      const bufferSize = ctx.sampleRate * 2;
      const noiseBuf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      noiseSrc.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 260;

      const nGain = ctx.createGain();
      nGain.gain.value = 0.25;

      noiseSrc.connect(filter);
      filter.connect(nGain);
      nGain.connect(engineGain);
      noiseSrc.start();

      this.noiseSource = noiseSrc;
      this.noiseFilter = filter;
      this.noiseGain = nGain;
      this.started = true;
    } catch {
      // Ignore WebAudio restrictions in restricted environments
    }
  }

  public updateEngine(throttle: number, afterburner: boolean, active: boolean): void {
    if (!this.ctx || !this.engineGain || !this.turbineOsc || !this.noiseFilter || !this.noiseGain) {
      return;
    }
    const t = this.ctx.currentTime;
    const targetGain = active ? (afterburner ? 0.36 : 0.14 + throttle * 0.14) : 0.0;
    this.engineGain.gain.setTargetAtTime(targetGain, t, 0.08);
    this.turbineOsc.frequency.setTargetAtTime(110 + throttle * 185 + (afterburner ? 75 : 0), t, 0.06);
    this.noiseFilter.frequency.setTargetAtTime(afterburner ? 920 : 180 + throttle * 340, t, 0.08);
    this.noiseGain.gain.setTargetAtTime(afterburner ? 0.48 : 0.18 + throttle * 0.14, t, 0.08);
  }

  public playBombDrop(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(860, t);
    osc.frequency.exponentialRampToValueAtTime(210, t + 0.65);

    gain.gain.setValueAtTime(0.08, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.68);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.7);
  }

  public playExplosion(intensity = 1.0, overWater = false): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const amp = Math.max(0.2, Math.min(1.0, intensity));

    // Low-frequency sub boom
    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(overWater ? 92 : 118, t);
    sub.frequency.exponentialRampToValueAtTime(26, t + 0.58);

    subGain.gain.setValueAtTime(0.55 * amp, t);
    subGain.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
    sub.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(t);
    sub.stop(t + 0.68);

    // Filtered noise shockwave burst
    const len = Math.floor(this.ctx.sampleRate * 0.8);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (this.ctx.sampleRate * 0.24));
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(overWater ? 1400 : 980, t);
    filter.frequency.exponentialRampToValueAtTime(140, t + 0.75);

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.45 * amp, t);
    nGain.gain.exponentialRampToValueAtTime(0.001, t + 0.78);

    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.masterGain);
    src.start(t);
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.45, this.ctx.currentTime, 0.04);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public dispose(): void {
    try {
      this.turbineOsc?.stop();
      this.noiseSource?.stop();
      void this.ctx?.close();
    } catch {
      // Ignore cleanup errors
    }
    this.ctx = null;
  }
}
