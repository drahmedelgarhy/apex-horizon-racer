export class GameAudio {
  private ctx: AudioContext | null = null;
  private oscMain: OscillatorNode | null = null;
  private oscHarm: OscillatorNode | null = null;
  private oscTurbo: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private turboGain: GainNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private muted = false;
  private started = false;

  public unlock(): void {
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.filter = this.ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 600;
    this.filter.Q.value = 2.4;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;

    this.turboGain = this.ctx.createGain();
    this.turboGain.gain.value = 0;

    this.oscMain = this.ctx.createOscillator();
    this.oscMain.type = 'sawtooth';
    this.oscMain.frequency.value = 80;

    this.oscHarm = this.ctx.createOscillator();
    this.oscHarm.type = 'triangle';
    this.oscHarm.frequency.value = 160;

    this.oscTurbo = this.ctx.createOscillator();
    this.oscTurbo.type = 'sine';
    this.oscTurbo.frequency.value = 650;

    this.oscMain.connect(this.filter);
    this.oscHarm.connect(this.filter);
    this.filter.connect(this.engineGain);
    this.oscTurbo.connect(this.turboGain);

    this.engineGain.connect(this.ctx.destination);
    this.turboGain.connect(this.ctx.destination);

    this.oscMain.start();
    this.oscHarm.start();
    this.oscTurbo.start();
    this.started = true;
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (m && this.engineGain && this.turboGain && this.ctx) {
      this.engineGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
      this.turboGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public updateEngine(speedKmh: number, rpmNorm: number, throttle: boolean, nitro: boolean, active: boolean): void {
    if (!this.ctx || !this.engineGain || !this.turboGain || !this.oscMain || !this.oscHarm || !this.oscTurbo || !this.filter) return;
    const now = this.ctx.currentTime;
    if (!active || this.muted) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      this.turboGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    const baseFreq = 62 + rpmNorm * 195 + (nitro ? 32 : 0);
    this.oscMain.frequency.setTargetAtTime(baseFreq, now, 0.05);
    this.oscHarm.frequency.setTargetAtTime(baseFreq * 2.02, now, 0.05);
    this.filter.frequency.setTargetAtTime(420 + rpmNorm * 1900 + (nitro ? 900 : 0), now, 0.06);
    const vol = (throttle ? 0.075 : 0.036) + (nitro ? 0.03 : 0);
    this.engineGain.gain.setTargetAtTime(vol, now, 0.06);

    const turboFreq = 580 + Math.min(1, speedKmh / 340) * 1450 + (nitro ? 420 : 0);
    this.oscTurbo.frequency.setTargetAtTime(turboFreq, now, 0.07);
    this.turboGain.gain.setTargetAtTime(nitro ? 0.04 : throttle && speedKmh > 120 ? 0.015 : 0, now, 0.08);
  }

  public playBoost(): void {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.35);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.44);
  }

  public playLanding(intensity = 0.7): void {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 0.18);
    g.gain.setValueAtTime(Math.min(0.16, 0.08 + intensity * 0.08), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.22);
  }

  public playSkillChime(): void {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now);
    osc.frequency.setValueAtTime(880, now + 0.07);
    g.gain.setValueAtTime(0.045, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  public playFinish(): void {
    if (this.muted || !this.ctx) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    const now = this.ctx.currentTime;
    notes.forEach((freq, i) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.1);
      g.gain.setValueAtTime(0.08, now + i * 0.1);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.1 + 0.45);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now + i * 0.1);
      osc.stop(now + i * 0.1 + 0.48);
    });
  }
}
