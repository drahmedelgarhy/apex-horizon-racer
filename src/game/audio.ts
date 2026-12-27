export class GameAudio {
  private ctx: AudioContext | null = null;
  private oscMain: OscillatorNode | null = null;
  private oscHarm: OscillatorNode | null = null;
  private oscTurbo: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private turboGain: GainNode | null = null;
  private screechGain: GainNode | null = null;
  private screechFilter: BiquadFilterNode | null = null;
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
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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

    // Filtered noise channel for realistic tire screech / gravel scrub
    const bufLen = this.ctx.sampleRate * 2;
    const noiseBuf = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
    const ch = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) {
      ch[i] = Math.random() * 2 - 1;
    }
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    this.screechFilter = this.ctx.createBiquadFilter();
    this.screechFilter.type = 'bandpass';
    this.screechFilter.frequency.value = 1180;
    this.screechFilter.Q.value = 5.5;

    this.screechGain = this.ctx.createGain();
    this.screechGain.gain.value = 0;

    noiseSrc.connect(this.screechFilter);
    this.screechFilter.connect(this.screechGain);
    this.screechGain.connect(this.ctx.destination);

    this.oscMain.start();
    this.oscHarm.start();
    this.oscTurbo.start();
    noiseSrc.start();
    this.started = true;
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (m && this.engineGain && this.turboGain && this.screechGain && this.ctx) {
      this.engineGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
      this.turboGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
      this.screechGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public updateEngine(
    speedKmh: number,
    rpmNorm: number,
    throttle: boolean,
    nitro: boolean,
    active: boolean,
    tireSlip = 0,
    isDirt = false
  ): void {
    if (
      !this.ctx ||
      !this.engineGain ||
      !this.turboGain ||
      !this.oscMain ||
      !this.oscHarm ||
      !this.oscTurbo ||
      !this.filter ||
      !this.screechGain ||
      !this.screechFilter
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!active || this.muted) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      this.turboGain.gain.setTargetAtTime(0, now, 0.08);
      this.screechGain.gain.setTargetAtTime(0, now, 0.06);
      return;
    }

    const baseFreq = 60 + rpmNorm * 205 + (nitro ? 34 : 0);
    this.oscMain.frequency.setTargetAtTime(baseFreq, now, 0.045);
    this.oscHarm.frequency.setTargetAtTime(baseFreq * 2.01, now, 0.045);
    this.filter.frequency.setTargetAtTime(420 + rpmNorm * 1980 + (nitro ? 920 : 0), now, 0.055);
    const vol = (throttle ? 0.072 : 0.034) + (nitro ? 0.028 : 0);
    this.engineGain.gain.setTargetAtTime(vol, now, 0.055);

    const turboFreq = 580 + Math.min(1, speedKmh / 340) * 1480 + (nitro ? 440 : 0);
    this.oscTurbo.frequency.setTargetAtTime(turboFreq, now, 0.07);
    this.turboGain.gain.setTargetAtTime(nitro ? 0.038 : throttle && speedKmh > 120 ? 0.014 : 0, now, 0.08);

    // Tire screech / dirt gravel scrub
    const clampedSlip = Math.max(0, Math.min(1, tireSlip));
    if (clampedSlip > 0.2 && speedKmh > 18) {
      this.screechFilter.frequency.setTargetAtTime(isDirt ? 460 : 1080 + clampedSlip * 460, now, 0.05);
      this.screechFilter.Q.setTargetAtTime(isDirt ? 1.4 : 6.2, now, 0.05);
      this.screechGain.gain.setTargetAtTime(clampedSlip * (isDirt ? 0.042 : 0.036), now, 0.05);
    } else {
      this.screechGain.gain.setTargetAtTime(0, now, 0.06);
    }
  }

  public playShiftPop(): void {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.09);
    g.gain.setValueAtTime(0.06, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public playBoost(): void {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.35);
    g.gain.setValueAtTime(0.1, now);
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
    g.gain.setValueAtTime(Math.min(0.15, 0.07 + intensity * 0.08), now);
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
    g.gain.setValueAtTime(0.042, now);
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
