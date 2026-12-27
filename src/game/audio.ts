/**
 * Multi-Layer Procedural Automotive Acoustic Engine for APEX HORIZON.
 *
 * Replaces simple sawtooth synthesis with:
 * - Custom PeriodicWave V10/V12 firing-order harmonics + sub-crankshaft rumble
 * - Exhaust waveshaper saturation + dual On-Load / Off-Load formant filters
 * - Dynamic Canyon & Tunnel Convolution Reverb (ConvolverNode)
 * - Turbo compressor spool + rhythmic Blow-Off Valve (BOV) flutter
 * - Exhaust crackles/pops on overrun lift-off & downshift rev-match blips
 * - Dual-band resonant tire screech, dirt gravel pings, wet spray & aero wind rush
 * - F1/GT 5-light start countdown beeps & launch rev-limiter stutter
 */

export interface EngineAudioExtra {
  gear?: number;
  turboBoost?: number;
  isWet?: boolean;
  inTunnel?: boolean;
  inCockpit?: boolean;
  redlineLimiter?: boolean;
  throttleLevel?: number;
}

export interface AudioBusVolumes {
  master: number;      // 0..1
  engine: number;      // 0..1
  tires: number;       // 0..1
  environment: number; // 0..1
}

function makeSoftExhaustClipCurve(amount = 28): Float32Array<ArrayBuffer> {
  const n = 512;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    // Slight asymmetric saturation evokes authentic 4-stroke exhaust pulse bite
    const asym = x + 0.14 * x * x;
    curve[i] = Math.tanh(asym * (1 + amount * 0.08));
  }
  return curve;
}

function createCanyonImpulseBuffer(ctx: AudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const duration = 0.72;
  const len = Math.floor(sr * duration);
  const buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, 2.4);
      // Early canyon wall slap-back reflections at ~38ms and ~82ms
      const slap1 = Math.abs(i - Math.floor(sr * (0.036 + ch * 0.004))) < 18 ? 0.55 : 0;
      const slap2 = Math.abs(i - Math.floor(sr * (0.081 + ch * 0.007))) < 24 ? 0.34 : 0;
      const white = Math.random() * 2 - 1;
      lp = lp * 0.62 + white * 0.38;
      data[i] = (lp * env * 0.42 + slap1 + slap2) * (1 - t * 0.25);
    }
  }
  return buf;
}

export class GameAudio {
  private ctx: AudioContext | null = null;
  private masterComp: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;

  // Multi-harmonic combustion oscillators
  private oscSub: OscillatorNode | null = null;
  private oscCore: OscillatorNode | null = null;
  private oscBark: OscillatorNode | null = null;
  private oscIntake: OscillatorNode | null = null;
  private oscTurbo: OscillatorNode | null = null;

  // Dynamic timbre & load shaping
  private subGain: GainNode | null = null;
  private coreGain: GainNode | null = null;
  private barkGain: GainNode | null = null;
  private intakeGain: GainNode | null = null;
  private engineShaper: WaveShaperNode | null = null;
  private lowpassFilter: BiquadFilterNode | null = null;
  private formantFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;
  private turboGain: GainNode | null = null;

  // Canyon & Tunnel acoustic reflection bus
  private reverbNode: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;

  // Surface friction & wind rush channels
  private screechFilterA: BiquadFilterNode | null = null;
  private screechFilterB: BiquadFilterNode | null = null;
  private screechGain: GainNode | null = null;
  private surfaceFilter: BiquadFilterNode | null = null;
  private surfaceGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private started = false;
  private lastCrackleAt = 0;
  private volumes: AudioBusVolumes = {
    master: 0.9,
    engine: 0.9,
    tires: 0.85,
    environment: 0.8
  };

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

    // Master compressor keeps layered exhaust + pops + screech punchy with zero clipping
    this.masterComp = this.ctx.createDynamicsCompressor();
    this.masterComp.threshold.value = -14;
    this.masterComp.knee.value = 18;
    this.masterComp.ratio.value = 6;
    this.masterComp.attack.value = 0.004;
    this.masterComp.release.value = 0.12;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 0.92 * this.volumes.master;
    this.masterComp.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);

    // Canyon & tunnel acoustic reverb bus
    this.reverbNode = this.ctx.createConvolver();
    this.reverbNode.buffer = createCanyonImpulseBuffer(this.ctx);
    this.reverbSend = this.ctx.createGain();
    this.reverbSend.gain.value = 0.10;
    this.reverbSend.connect(this.reverbNode);
    this.reverbNode.connect(this.masterComp);

    // Custom V10/V12 firing-order PeriodicWave (rich real combustion harmonics, not buzzy saw)
    const harmCount = 16;
    const real = new Float32Array(harmCount);
    const imag = new Float32Array(harmCount);
    const weights = [0, 1.0, 0.72, 0.56, 0.34, 0.42, 0.24, 0.16, 0.19, 0.11, 0.14, 0.08, 0.09, 0.05, 0.04, 0.03];
    for (let i = 1; i < harmCount; i++) {
      imag[i] = weights[i] ?? 0;
    }
    const v12Wave = this.ctx.createPeriodicWave(real, imag, { disableNormalization: false });

    // Engine bus: sub rumble + core V12 + upper exhaust bark + intake growl -> waveshaper -> filters
    this.engineShaper = this.ctx.createWaveShaper();
    this.engineShaper.curve = makeSoftExhaustClipCurve(24);
    this.engineShaper.oversample = '2x';

    this.formantFilter = this.ctx.createBiquadFilter();
    this.formantFilter.type = 'peaking';
    this.formantFilter.frequency.value = 480;
    this.formantFilter.Q.value = 1.8;
    this.formantFilter.gain.value = 6.5;

    this.lowpassFilter = this.ctx.createBiquadFilter();
    this.lowpassFilter.type = 'lowpass';
    this.lowpassFilter.frequency.value = 650;
    this.lowpassFilter.Q.value = 1.6;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;

    this.oscSub = this.ctx.createOscillator();
    this.oscSub.type = 'triangle';
    this.oscSub.frequency.value = 42;
    this.subGain = this.ctx.createGain();
    this.subGain.gain.value = 0.52;

    this.oscCore = this.ctx.createOscillator();
    this.oscCore.setPeriodicWave(v12Wave);
    this.oscCore.frequency.value = 84;
    this.coreGain = this.ctx.createGain();
    this.coreGain.gain.value = 0.65;

    this.oscBark = this.ctx.createOscillator();
    this.oscBark.setPeriodicWave(v12Wave);
    this.oscBark.frequency.value = 126; // 1.5x fifth order harmonic for exotic V10/V12 howl
    this.barkGain = this.ctx.createGain();
    this.barkGain.gain.value = 0.28;

    this.oscIntake = this.ctx.createOscillator();
    this.oscIntake.type = 'sawtooth';
    this.oscIntake.frequency.value = 168;
    this.intakeGain = this.ctx.createGain();
    this.intakeGain.gain.value = 0.14;

    this.oscSub.connect(this.subGain);
    this.oscCore.connect(this.coreGain);
    this.oscBark.connect(this.barkGain);
    this.oscIntake.connect(this.intakeGain);

    this.subGain.connect(this.engineShaper);
    this.coreGain.connect(this.engineShaper);
    this.barkGain.connect(this.engineShaper);
    this.intakeGain.connect(this.engineShaper);

    this.engineShaper.connect(this.formantFilter);
    this.formantFilter.connect(this.lowpassFilter);
    this.lowpassFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterComp);
    this.engineGain.connect(this.reverbSend);

    // Turbo compressor spool channel
    this.oscTurbo = this.ctx.createOscillator();
    this.oscTurbo.type = 'sine';
    this.oscTurbo.frequency.value = 950;
    this.turboGain = this.ctx.createGain();
    this.turboGain.gain.value = 0;
    this.oscTurbo.connect(this.turboGain);
    this.turboGain.connect(this.masterComp);

    // Shared 2-second pink-weighted noise buffer for tires, gravel, wet spray, wind & pops
    const bufLen = this.ctx.sampleRate * 2;
    this.noiseBuffer = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
    const ch = this.noiseBuffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < bufLen; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + w * 0.029;
      b1 = 0.985 * b1 + w * 0.032;
      b2 = 0.950 * b2 + w * 0.048;
      ch[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + w * 0.42) * 0.72));
    }

    // 1) Dual-resonant rubber tire screech channel (real tire howl sits around ~950Hz + ~1650Hz)
    const screechSrc = this.ctx.createBufferSource();
    screechSrc.buffer = this.noiseBuffer;
    screechSrc.loop = true;

    this.screechFilterA = this.ctx.createBiquadFilter();
    this.screechFilterA.type = 'bandpass';
    this.screechFilterA.frequency.value = 960;
    this.screechFilterA.Q.value = 8.0;

    this.screechFilterB = this.ctx.createBiquadFilter();
    this.screechFilterB.type = 'bandpass';
    this.screechFilterB.frequency.value = 1680;
    this.screechFilterB.Q.value = 9.0;

    this.screechGain = this.ctx.createGain();
    this.screechGain.gain.value = 0;

    screechSrc.connect(this.screechFilterA);
    screechSrc.connect(this.screechFilterB);
    this.screechFilterA.connect(this.screechGain);
    this.screechFilterB.connect(this.screechGain);
    this.screechGain.connect(this.masterComp);
    this.screechGain.connect(this.reverbSend);

    // 2) Road surface texture channel (dirt gravel scrub / wet road water spray)
    const surfaceSrc = this.ctx.createBufferSource();
    surfaceSrc.buffer = this.noiseBuffer;
    surfaceSrc.loop = true;

    this.surfaceFilter = this.ctx.createBiquadFilter();
    this.surfaceFilter.type = 'bandpass';
    this.surfaceFilter.frequency.value = 540;
    this.surfaceFilter.Q.value = 1.2;

    this.surfaceGain = this.ctx.createGain();
    this.surfaceGain.gain.value = 0;

    surfaceSrc.connect(this.surfaceFilter);
    this.surfaceFilter.connect(this.surfaceGain);
    this.surfaceGain.connect(this.masterComp);

    // 3) High-speed aerodynamic wind rush channel
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;

    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 320;
    this.windFilter.Q.value = 0.7;

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0;

    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.masterComp);

    this.oscSub.start();
    this.oscCore.start();
    this.oscBark.start();
    this.oscIntake.start();
    this.oscTurbo.start();
    screechSrc.start();
    surfaceSrc.start();
    windSrc.start();
    this.started = true;
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx && this.masterGain) {
      const target = m ? 0 : 0.92 * this.volumes.master;
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.04);
    }
  }

  public setVolumes(partial: Partial<AudioBusVolumes>): void {
    const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
    if (partial.master !== undefined) this.volumes.master = clamp01(partial.master);
    if (partial.engine !== undefined) this.volumes.engine = clamp01(partial.engine);
    if (partial.tires !== undefined) this.volumes.tires = clamp01(partial.tires);
    if (partial.environment !== undefined) this.volumes.environment = clamp01(partial.environment);
    if (this.ctx && this.masterGain && !this.muted) {
      this.masterGain.gain.setTargetAtTime(0.92 * this.volumes.master, this.ctx.currentTime, 0.04);
    }
  }

  public getVolumes(): AudioBusVolumes {
    return { ...this.volumes };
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
    isDirt = false,
    extra?: EngineAudioExtra
  ): void {
    if (
      !this.ctx ||
      !this.engineGain ||
      !this.turboGain ||
      !this.oscSub ||
      !this.oscCore ||
      !this.oscBark ||
      !this.oscIntake ||
      !this.oscTurbo ||
      !this.subGain ||
      !this.coreGain ||
      !this.barkGain ||
      !this.intakeGain ||
      !this.lowpassFilter ||
      !this.formantFilter ||
      !this.reverbSend ||
      !this.screechGain ||
      !this.screechFilterA ||
      !this.screechFilterB ||
      !this.surfaceGain ||
      !this.surfaceFilter ||
      !this.windGain ||
      !this.windFilter
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!active || this.muted) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      this.turboGain.gain.setTargetAtTime(0, now, 0.08);
      this.screechGain.gain.setTargetAtTime(0, now, 0.06);
      this.surfaceGain.gain.setTargetAtTime(0, now, 0.06);
      this.windGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    const r = Math.max(0, Math.min(1.06, rpmNorm));
    const load = extra?.throttleLevel !== undefined ? extra.throttleLevel : throttle ? 1 : 0;
    const boost = extra?.turboBoost ?? (nitro ? 1 : load * Math.min(1, r * 0.9));
    const isWet = Boolean(extra?.isWet);
    const inTunnel = Boolean(extra?.inTunnel);
    const inCockpit = Boolean(extra?.inCockpit);

    // Authentic V10/V12 firing frequency curve (950 RPM idle -> 8800 RPM wail)
    const baseHz = 38 + r * 172 + (nitro ? 20 : 0);
    // Cyclic ignition cut stutter when bouncing off launch/redline rev limiter
    const limiterPulse = extra?.redlineLimiter ? (Math.sin(now * 145) > 0.15 ? 1.0 : 0.22) : 1.0;

    this.oscSub.frequency.setTargetAtTime(baseHz * 0.5, now, 0.032);
    this.oscCore.frequency.setTargetAtTime(baseHz, now, 0.032);
    this.oscBark.frequency.setTargetAtTime(baseHz * 1.503, now, 0.032);
    this.oscIntake.frequency.setTargetAtTime(baseHz * 2.008, now, 0.032);

    // On-Load vs Off-Load harmonic balance + enclosed cabin warmth (GDD Part 17.2)
    this.subGain.gain.setTargetAtTime((0.46 + (1 - load) * 0.18) * (inCockpit ? 1.18 : 1.0), now, 0.04);
    this.coreGain.gain.setTargetAtTime(0.54 + load * 0.26, now, 0.04);
    this.barkGain.gain.setTargetAtTime((0.14 + load * 0.34 * (0.35 + r * 0.65)) * (inCockpit ? 0.68 : 1.0), now, 0.04);
    this.intakeGain.gain.setTargetAtTime((0.05 + load * 0.22 * r + (nitro ? 0.12 : 0)) * (inCockpit ? 1.12 : 1.0), now, 0.04);

    // Formant sweep tracks combustion resonance with load; cockpit cabin attenuates harsh high-end exhaust
    const rawCutoff = (360 + r * 2250) * (0.58 + load * 0.52) + (nitro ? 950 : 0);
    const cutoff = inCockpit ? Math.min(2400, rawCutoff * 0.62) : Math.min(5400, rawCutoff);
    this.lowpassFilter.frequency.setTargetAtTime(cutoff, now, 0.045);
    this.formantFilter.frequency.setTargetAtTime(280 + r * 820 + load * 190, now, 0.05);
    this.formantFilter.gain.setTargetAtTime((3.0 + load * 6.0) * (inCockpit ? 0.85 : 1.0), now, 0.05);

    const engVol = ((0.052 + load * 0.048 + r * 0.025) + (nitro ? 0.028 : 0)) * limiterPulse * this.volumes.engine * (inCockpit ? 0.84 : 1.0);
    this.engineGain.gain.setTargetAtTime(engVol, now, 0.035);

    // Canyon & Tunnel acoustic reflection mix
    const targetReverb = (inTunnel ? 0.52 : speedKmh > 60 ? 0.14 : 0.08) * this.volumes.environment * (inCockpit ? 0.55 : 1.0);
    this.reverbSend.gain.setTargetAtTime(targetReverb, now, 0.14);

    // Turbo compressor spool pitch tracks boost pressure
    const turboHz = 1150 + boost * 1950 + r * 650 + (nitro ? 550 : 0);
    this.oscTurbo.frequency.setTargetAtTime(turboHz, now, 0.055);
    const turboVol = (nitro ? 0.032 : boost > 0.25 && load > 0.2 ? boost * 0.018 : 0) * this.volumes.engine;
    this.turboGain.gain.setTargetAtTime(turboVol, now, 0.06);

    // Tire screech on asphalt / drift slip
    const slip = Math.max(0, Math.min(1, tireSlip));
    const cabinExtScale = inCockpit ? 0.62 : 1.0;
    if (!isDirt && slip > 0.16 && speedKmh > 14) {
      const pitchShift = 0.88 + Math.min(0.42, speedKmh / 360) + slip * 0.18;
      this.screechFilterA.frequency.setTargetAtTime(920 * pitchShift, now, 0.04);
      this.screechFilterB.frequency.setTargetAtTime(1620 * pitchShift, now, 0.04);
      this.screechFilterA.Q.setTargetAtTime(isWet ? 3.5 : 8.5, now, 0.05);
      this.screechFilterB.Q.setTargetAtTime(isWet ? 4.0 : 9.5, now, 0.05);
      this.screechGain.gain.setTargetAtTime(slip * (isWet ? 0.024 : 0.052) * this.volumes.tires * cabinExtScale, now, 0.04);
    } else {
      this.screechGain.gain.setTargetAtTime(0, now, 0.06);
    }

    // Surface gravel scrub / wet water spray
    if (isDirt && speedKmh > 10) {
      const dirtAmp = Math.min(1, speedKmh / 140) * (0.045 + slip * 0.045) * this.volumes.tires * cabinExtScale;
      this.surfaceFilter.frequency.setTargetAtTime(420 + Math.min(480, speedKmh * 3.2), now, 0.05);
      this.surfaceFilter.Q.setTargetAtTime(0.95, now, 0.05);
      this.surfaceGain.gain.setTargetAtTime(dirtAmp, now, 0.05);
    } else if (isWet && speedKmh > 28) {
      const wetAmp = Math.min(1, speedKmh / 220) * (0.032 + slip * 0.028) * this.volumes.tires * cabinExtScale;
      this.surfaceFilter.frequency.setTargetAtTime(2150 + Math.min(1100, speedKmh * 5), now, 0.06);
      this.surfaceFilter.Q.setTargetAtTime(0.65, now, 0.06);
      this.surfaceGain.gain.setTargetAtTime(wetAmp, now, 0.06);
    } else {
      this.surfaceGain.gain.setTargetAtTime(0, now, 0.07);
    }

    // Aerodynamic Wind Rush above 120 km/h
    const windRatio = Math.max(0, Math.min(1, (speedKmh - 115) / 225));
    this.windFilter.frequency.setTargetAtTime(260 + windRatio * 680, now, 0.09);
    this.windGain.gain.setTargetAtTime(windRatio * windRatio * 0.055 * this.volumes.environment * cabinExtScale, now, 0.09);
  }

  /** Dual-clutch crisp upshift exhaust bark/pop */
  public playShiftPop(): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(46, now + 0.085);
    g.gain.setValueAtTime(0.085, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(g);
    g.connect(this.masterComp);
    if (this.reverbSend) g.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  /** Automatic downshift rev-match throttle blip + exhaust pop */
  public playDownshiftBlip(): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(215, now + 0.065);
    osc.frequency.exponentialRampToValueAtTime(125, now + 0.16);

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 950;

    g.gain.setValueAtTime(0.065, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    osc.connect(lp);
    lp.connect(g);
    g.connect(this.masterComp);
    if (this.reverbSend) g.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  /** Turbo Blow-Off Valve (BOV) compressor flutter ("stu-tu-tu") on lift-off */
  public playBlowOffValve(boostLevel = 0.7): void {
    if (this.muted || !this.ctx || !this.noiseBuffer || !this.masterComp) return;
    const level = Math.max(0.2, Math.min(1, boostLevel));
    const now = this.ctx.currentTime;
    for (let p = 0; p < 3; p++) {
      const start = now + p * 0.055;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2700 - p * 380, start);
      bp.Q.value = 4.5;
      const g = this.ctx.createGain();
      const amp = 0.045 * level * Math.pow(0.65, p);
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(amp, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0008, start + 0.052);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.masterComp);
      src.start(start, Math.random() * 0.6, 0.06);
    }
  }

  /** Overrun exhaust crackle/pop burst when lifting off at high RPM */
  public playExhaustCrackle(intensity = 0.7): void {
    if (this.muted || !this.ctx || !this.noiseBuffer || !this.masterComp) return;
    const now = this.ctx.currentTime;
    if (now - this.lastCrackleAt < 0.28) return;
    this.lastCrackleAt = now;

    const pops = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < pops; i++) {
      const t = now + i * (0.06 + Math.random() * 0.055);
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 220 + Math.random() * 260;
      bp.Q.value = 2.2;
      const g = this.ctx.createGain();
      const amp = (0.06 + Math.random() * 0.05) * intensity;
      g.gain.setValueAtTime(amp, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.048);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.masterComp);
      if (this.reverbSend) g.connect(this.reverbSend);
      src.start(t, Math.random() * 1.1, 0.055);
    }
  }

  /** F1 / GT Race Start Countdown Light Beep (isGo = true plays bright green-light tone) */
  public playCountdownBeep(isGo: boolean): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = isGo ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(isGo ? 880 : 440, now);
    const dur = isGo ? 0.36 : 0.14;
    g.gain.setValueAtTime(isGo ? 0.11 : 0.075, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(this.masterComp);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  public playBoost(): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(840, now + 0.34);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    g.gain.setValueAtTime(0.09, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
    osc.connect(lp);
    lp.connect(g);
    g.connect(this.masterComp);
    osc.start(now);
    osc.stop(now + 0.42);
  }

  public playLanding(intensity = 0.7): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.18);
    g.gain.setValueAtTime(Math.min(0.16, 0.07 + intensity * 0.08), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(g);
    g.connect(this.masterComp);
    osc.start(now);
    osc.stop(now + 0.22);
  }

  public playImpact(intensity = 0.6): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    const clampI = Math.max(0.15, Math.min(1, intensity));
    // Low metallic body thud
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(125, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.14);
    g.gain.setValueAtTime(0.14 * clampI, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g);
    g.connect(this.masterComp);
    osc.start(now);
    osc.stop(now + 0.18);

    // Guardrail scrape burst
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1400;
      bp.Q.value = 1.6;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.08 * clampI, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.masterComp);
      src.start(now, Math.random() * 0.8, 0.16);
    }
  }

  public playSkillChime(): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now);
    osc.frequency.setValueAtTime(880, now + 0.07);
    g.gain.setValueAtTime(0.04, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.masterComp);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  public playFinish(): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    const now = this.ctx.currentTime;
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.masterComp) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.1);
      g.gain.setValueAtTime(0.08, now + i * 0.1);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.1 + 0.45);
      osc.connect(g);
      g.connect(this.masterComp);
      osc.start(now + i * 0.1);
      osc.stop(now + i * 0.1 + 0.48);
    });
  }
}
