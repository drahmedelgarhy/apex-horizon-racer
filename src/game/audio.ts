/**
 * Tactile Physical Automotive Acoustic Engine for APEX HORIZON (v5).
 *
 * Strictly WHISTLE-FREE (zero sine turbo whine, zero high-Q ringing screech,
 * zero sawtooth siren sweeps). Every audio channel is physically coupled to
 * vehicle/road telemetry:
 * - Multi-harmonic V8/V10/V12 combustion synthesis + sub-crankshaft growl
 * - Continuous asphalt tire rolling hum (rubber contact patch on pavement)
 * - Speed-synced red/white kerb rumble-strip thrum (38-92 Hz rhythmic vibration)
 * - Hydraulic suspension bump & crest compression thumps (playSuspensionBump)
 * - Textured low-Q dry rubber brake bite & drift scrub (zero whistling Q-peaks)
 * - Granular gravel shoulder / dirt scatter + wet road water spray
 * - Weighted chassis & guardrail metallic impact crunch
 * - Canyon & tunnel convolution reflections + cockpit cabin acoustic attenuation
 */

export type EngineFamily = 'v12' | 'v10' | 'v8' | 'w16' | 'inline6' | 'ev_hyper';

export interface EngineAudioExtra {
  gear?: number;
  turboBoost?: number;
  isWet?: boolean;
  inTunnel?: boolean;
  inCockpit?: boolean;
  redlineLimiter?: boolean;
  throttleLevel?: number;
  engineFamily?: EngineFamily;
  /** True when left or right wheels are riding red/white racing kerbs */
  onKerb?: boolean;
  /** 0..1 intensity of kerb contact scaled by wheel load & speed */
  kerbIntensity?: number;
  /** 0..1 hard braking rubber scrub / brake-pad bite intensity */
  brakeScrub?: number;
  /** 0..1 gravel/shoulder stone scatter intensity */
  gravelIntensity?: number;
}

export interface AudioBusVolumes {
  master: number;      // 0..1
  engine: number;      // 0..1
  tires: number;       // 0..1
  environment: number; // 0..1
}

function makeSoftExhaustClipCurve(amount = 26): Float32Array<ArrayBuffer> {
  const n = 512;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    // Slight asymmetric saturation evokes authentic 4-stroke exhaust pulse warmth
    const asym = x + 0.14 * x * x;
    curve[i] = Math.tanh(asym * (1 + amount * 0.08));
  }
  return curve;
}

function createCanyonImpulseBuffer(ctx: AudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const duration = 0.68;
  const len = Math.floor(sr * duration);
  const buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, 2.5);
      // Early canyon wall slap-back reflections at ~36ms and ~80ms
      const slap1 = Math.abs(i - Math.floor(sr * (0.036 + ch * 0.004))) < 18 ? 0.50 : 0;
      const slap2 = Math.abs(i - Math.floor(sr * (0.080 + ch * 0.007))) < 24 ? 0.30 : 0;
      const white = Math.random() * 2 - 1;
      lp = lp * 0.68 + white * 0.32;
      data[i] = (lp * env * 0.38 + slap1 + slap2) * (1 - t * 0.25);
    }
  }
  return buf;
}

export class GameAudio {
  private ctx: AudioContext | null = null;
  private masterComp: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;

  // Multi-harmonic combustion oscillators (deep V8/V10/V12 character — NO turbo whistle!)
  private oscSub: OscillatorNode | null = null;
  private oscCore: OscillatorNode | null = null;
  private oscBark: OscillatorNode | null = null;
  private oscIntake: OscillatorNode | null = null;

  // Dynamic timbre & load shaping
  private subGain: GainNode | null = null;
  private coreGain: GainNode | null = null;
  private barkGain: GainNode | null = null;
  private intakeGain: GainNode | null = null;
  private engineShaper: WaveShaperNode | null = null;
  private lowpassFilter: BiquadFilterNode | null = null;
  private formantFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  // Canyon & Tunnel acoustic reflection bus
  private reverbNode: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;

  // 1) Continuous Asphalt Tire Rolling Hum (gives planted tire-to-road feel)
  private rollFilter: BiquadFilterNode | null = null;
  private rollGain: GainNode | null = null;

  // 2) Tactile Kerb & Rumble-Strip Vibration (speed-modulated low-frequency thrum)
  private kerbOsc: OscillatorNode | null = null;
  private kerbFilter: BiquadFilterNode | null = null;
  private kerbGain: GainNode | null = null;

  // 3) Textured Low-Q Dry Rubber Brake Bite & Drift Scrub (ZERO high-Q whistle!)
  private scrubFilterLow: BiquadFilterNode | null = null;
  private scrubFilterMid: BiquadFilterNode | null = null;
  private scrubGain: GainNode | null = null;

  // 4) Gravel Shoulder Pebble Scatter / Wet Spray channel
  private surfaceFilter: BiquadFilterNode | null = null;
  private surfaceGain: GainNode | null = null;

  // 5) High-speed aerodynamic wind rush channel
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private gravelBuffer: AudioBuffer | null = null;
  private muted = false;
  private started = false;
  private lastCrackleAt = 0;
  private lastBumpAt = 0;
  private lastImpactAt = 0;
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

    // Master compressor keeps layered exhaust + road thumps + tire scrub cohesive with zero clipping
    this.masterComp = this.ctx.createDynamicsCompressor();
    this.masterComp.threshold.value = -14;
    this.masterComp.knee.value = 18;
    this.masterComp.ratio.value = 5.5;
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
    this.reverbSend.gain.value = 0.09;
    this.reverbSend.connect(this.reverbNode);
    this.reverbNode.connect(this.masterComp);

    // Custom V8/V10 firing-order PeriodicWave (warm muscular low-mid harmonics, no harsh highs)
    const harmCount = 14;
    const real = new Float32Array(harmCount);
    const imag = new Float32Array(harmCount);
    const weights = [0, 1.0, 0.78, 0.54, 0.36, 0.38, 0.22, 0.14, 0.16, 0.09, 0.10, 0.05, 0.05, 0.025];
    for (let i = 1; i < harmCount; i++) {
      imag[i] = weights[i] ?? 0;
    }
    const engineWave = this.ctx.createPeriodicWave(real, imag, { disableNormalization: false });

    // Engine bus: sub crankshaft rumble + core combustion + exhaust bark + intake growl -> shaper -> filters
    this.engineShaper = this.ctx.createWaveShaper();
    this.engineShaper.curve = makeSoftExhaustClipCurve(24);
    this.engineShaper.oversample = '2x';

    this.formantFilter = this.ctx.createBiquadFilter();
    this.formantFilter.type = 'peaking';
    this.formantFilter.frequency.value = 420;
    this.formantFilter.Q.value = 1.5;
    this.formantFilter.gain.value = 5.5;

    this.lowpassFilter = this.ctx.createBiquadFilter();
    this.lowpassFilter.type = 'lowpass';
    this.lowpassFilter.frequency.value = 620;
    this.lowpassFilter.Q.value = 1.2;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;

    this.oscSub = this.ctx.createOscillator();
    this.oscSub.type = 'triangle';
    this.oscSub.frequency.value = 38;
    this.subGain = this.ctx.createGain();
    this.subGain.gain.value = 0.58;

    this.oscCore = this.ctx.createOscillator();
    this.oscCore.setPeriodicWave(engineWave);
    this.oscCore.frequency.value = 76;
    this.coreGain = this.ctx.createGain();
    this.coreGain.gain.value = 0.65;

    this.oscBark = this.ctx.createOscillator();
    this.oscBark.setPeriodicWave(engineWave);
    this.oscBark.frequency.value = 114;
    this.barkGain = this.ctx.createGain();
    this.barkGain.gain.value = 0.24;

    this.oscIntake = this.ctx.createOscillator();
    this.oscIntake.type = 'sawtooth';
    this.oscIntake.frequency.value = 152;
    this.intakeGain = this.ctx.createGain();
    this.intakeGain.gain.value = 0.11;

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

    // Shared 2-second pink-weighted broadband noise buffer (warm rubber & pavement character)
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
      ch[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + w * 0.36) * 0.72));
    }

    // Granular gravel-scatter buffer (pink bed + micro stone-impact clicks against wheel wells)
    this.gravelBuffer = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
    const gch = this.gravelBuffer.getChannelData(0);
    let gEnv = 0;
    for (let i = 0; i < bufLen; i++) {
      if (Math.random() < 0.0028) {
        gEnv = 0.45 + Math.random() * 0.55;
      } else {
        gEnv *= 0.945;
      }
      const grain = (Math.random() * 2 - 1) * gEnv;
      gch[i] = Math.max(-1, Math.min(1, ch[i] * 0.58 + grain * 0.72));
    }

    // 1) Continuous Asphalt Tire Rolling Hum (broadband warm contact-patch roar 110..270 Hz)
    const rollSrc = this.ctx.createBufferSource();
    rollSrc.buffer = this.noiseBuffer;
    rollSrc.loop = true;

    this.rollFilter = this.ctx.createBiquadFilter();
    this.rollFilter.type = 'lowpass';
    this.rollFilter.frequency.value = 180;
    this.rollFilter.Q.value = 0.85;

    this.rollGain = this.ctx.createGain();
    this.rollGain.gain.value = 0;

    rollSrc.connect(this.rollFilter);
    this.rollFilter.connect(this.rollGain);
    this.rollGain.connect(this.masterComp);

    // 2) Tactile Kerb & Rumble-Strip Vibration (sawtooth through tight lowpass = authentic rumble thrum)
    this.kerbOsc = this.ctx.createOscillator();
    this.kerbOsc.type = 'sawtooth';
    this.kerbOsc.frequency.value = 52;

    this.kerbFilter = this.ctx.createBiquadFilter();
    this.kerbFilter.type = 'lowpass';
    this.kerbFilter.frequency.value = 145;
    this.kerbFilter.Q.value = 1.6;

    this.kerbGain = this.ctx.createGain();
    this.kerbGain.gain.value = 0;

    this.kerbOsc.connect(this.kerbFilter);
    this.kerbFilter.connect(this.kerbGain);
    this.kerbGain.connect(this.masterComp);

    // 3) Realistic Textured Dry Rubber Brake Bite & Drift Scrub (LOW-Q dual bands — ZERO whistling!)
    const scrubSrc = this.ctx.createBufferSource();
    scrubSrc.buffer = this.noiseBuffer;
    scrubSrc.loop = true;

    this.scrubFilterLow = this.ctx.createBiquadFilter();
    this.scrubFilterLow.type = 'bandpass';
    this.scrubFilterLow.frequency.value = 460;
    this.scrubFilterLow.Q.value = 2.1; // Broad textured rubber scrub, never rings

    this.scrubFilterMid = this.ctx.createBiquadFilter();
    this.scrubFilterMid.type = 'bandpass';
    this.scrubFilterMid.frequency.value = 890;
    this.scrubFilterMid.Q.value = 2.6; // Authentic hot rubber grip limit, zero sine whistle

    this.scrubGain = this.ctx.createGain();
    this.scrubGain.gain.value = 0;

    scrubSrc.connect(this.scrubFilterLow);
    scrubSrc.connect(this.scrubFilterMid);
    this.scrubFilterLow.connect(this.scrubGain);
    this.scrubFilterMid.connect(this.scrubGain);
    this.scrubGain.connect(this.masterComp);
    this.scrubGain.connect(this.reverbSend);

    // 4) Gravel Shoulder Pebble Scatter / Wet Road Spray channel
    const surfaceSrc = this.ctx.createBufferSource();
    surfaceSrc.buffer = this.gravelBuffer;
    surfaceSrc.loop = true;

    this.surfaceFilter = this.ctx.createBiquadFilter();
    this.surfaceFilter.type = 'bandpass';
    this.surfaceFilter.frequency.value = 680;
    this.surfaceFilter.Q.value = 0.9;

    this.surfaceGain = this.ctx.createGain();
    this.surfaceGain.gain.value = 0;

    surfaceSrc.connect(this.surfaceFilter);
    this.surfaceFilter.connect(this.surfaceGain);
    this.surfaceGain.connect(this.masterComp);

    // 5) High-speed aerodynamic wind rush channel
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;

    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 280;
    this.windFilter.Q.value = 0.65;

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0;

    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.masterComp);

    this.oscSub.start();
    this.oscCore.start();
    this.oscBark.start();
    this.oscIntake.start();
    this.kerbOsc.start();
    rollSrc.start();
    scrubSrc.start();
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
      !this.oscSub ||
      !this.oscCore ||
      !this.oscBark ||
      !this.oscIntake ||
      !this.subGain ||
      !this.coreGain ||
      !this.barkGain ||
      !this.intakeGain ||
      !this.lowpassFilter ||
      !this.formantFilter ||
      !this.reverbSend ||
      !this.rollFilter ||
      !this.rollGain ||
      !this.kerbOsc ||
      !this.kerbFilter ||
      !this.kerbGain ||
      !this.scrubGain ||
      !this.scrubFilterLow ||
      !this.scrubFilterMid ||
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
      this.rollGain.gain.setTargetAtTime(0, now, 0.06);
      this.kerbGain.gain.setTargetAtTime(0, now, 0.04);
      this.scrubGain.gain.setTargetAtTime(0, now, 0.05);
      this.surfaceGain.gain.setTargetAtTime(0, now, 0.06);
      this.windGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    const absSpeed = Math.abs(speedKmh);
    const r = Math.max(0, Math.min(1.06, rpmNorm));
    const load = extra?.throttleLevel !== undefined ? extra.throttleLevel : throttle ? 1 : 0;
    const isWet = Boolean(extra?.isWet);
    const inTunnel = Boolean(extra?.inTunnel);
    const inCockpit = Boolean(extra?.inCockpit);
    const onKerb = Boolean(extra?.onKerb);
    const kerbIntensity = Math.max(0, Math.min(1, extra?.kerbIntensity ?? (onKerb ? 0.85 : 0)));
    const brakeScrub = Math.max(0, Math.min(1, extra?.brakeScrub ?? 0));
    const gravelIntensity = Math.max(0, Math.min(1, extra?.gravelIntensity ?? (isDirt ? 0.8 : 0)));
    const cabinExtScale = inCockpit ? 0.65 : 1.0;

    // ─── 1. Deep Per-Brand Combustion / EV Acoustic Character (strictly zero whistle!) ───
    const family = extra?.engineFamily || 'v12';
    let baseOffset = 36;
    let rpmSpan = 164;
    let subScale = 1.0;
    let barkScale = 1.0;
    let barkRatio = 1.502;
    let cutoffScale = 1.0;

    if (family === 'v8') {
      baseOffset = 28;
      rpmSpan = 126;
      subScale = 1.28;
      barkScale = 0.85;
      barkRatio = 1.335;
      cutoffScale = 0.78;
    } else if (family === 'w16') {
      baseOffset = 33;
      rpmSpan = 148;
      subScale = 1.22;
      barkScale = 1.12;
      barkRatio = 1.498;
      cutoffScale = 0.92;
    } else if (family === 'inline6') {
      baseOffset = 35;
      rpmSpan = 158;
      subScale = 0.92;
      barkScale = 1.18;
      barkRatio = 1.504;
      cutoffScale = 1.06;
    } else if (family === 'ev_hyper') {
      baseOffset = 46;
      rpmSpan = 112;
      subScale = 0.86;
      barkScale = 0.42;
      barkRatio = 1.25;
      cutoffScale = 0.48;
    }

    const baseHz = baseOffset + r * rpmSpan + (nitro ? 16 : 0);
    const limiterPulse = extra?.redlineLimiter ? (Math.sin(now * 140) > 0.15 ? 1.0 : 0.24) : 1.0;

    this.oscSub.frequency.setTargetAtTime(baseHz * 0.5, now, 0.032);
    this.oscCore.frequency.setTargetAtTime(baseHz, now, 0.032);
    this.oscBark.frequency.setTargetAtTime(baseHz * barkRatio, now, 0.032);
    this.oscIntake.frequency.setTargetAtTime(baseHz * 2.005, now, 0.032);

    this.subGain.gain.setTargetAtTime((0.52 + (1 - load) * 0.16 + (nitro ? 0.14 : 0)) * subScale * (inCockpit ? 1.16 : 1.0), now, 0.04);
    this.coreGain.gain.setTargetAtTime(0.56 + load * 0.26, now, 0.04);
    this.barkGain.gain.setTargetAtTime((0.12 + load * 0.30 * (0.35 + r * 0.65)) * barkScale * (inCockpit ? 0.68 : 1.0), now, 0.04);
    this.intakeGain.gain.setTargetAtTime((0.04 + load * 0.18 * r + (nitro ? 0.10 : 0)) * (family === 'ev_hyper' ? 0.25 : 1.0) * (inCockpit ? 1.08 : 1.0), now, 0.04);

    // Warm muscular exhaust filter curve (capped below harsh fizz frequencies)
    const rawCutoff = ((340 + r * 1950) * (0.58 + load * 0.50) + (nitro ? 720 : 0)) * cutoffScale;
    const cutoff = inCockpit ? Math.min(2100, rawCutoff * 0.62) : Math.min(4200, rawCutoff);
    this.lowpassFilter.frequency.setTargetAtTime(cutoff, now, 0.045);
    this.formantFilter.frequency.setTargetAtTime(260 + r * 740 + load * 170, now, 0.05);
    this.formantFilter.gain.setTargetAtTime((2.8 + load * 5.2) * (inCockpit ? 0.85 : 1.0), now, 0.05);

    const engVol =
      (0.054 + load * 0.048 + r * 0.024 + (nitro ? 0.026 : 0)) *
      limiterPulse *
      this.volumes.engine *
      (inCockpit ? 0.84 : 1.0);
    this.engineGain.gain.setTargetAtTime(engVol, now, 0.035);

    // Canyon & Tunnel reflections
    const targetReverb =
      (inTunnel ? 0.48 : absSpeed > 60 ? 0.13 : 0.07) *
      this.volumes.environment *
      (inCockpit ? 0.55 : 1.0);
    this.reverbSend.gain.setTargetAtTime(targetReverb, now, 0.14);

    // ─── 2. Continuous Asphalt Tire Rolling Hum (planted contact patch) ───
    if (absSpeed > 6) {
      const speedNorm = Math.min(1, absSpeed / 220);
      const rollHz = 115 + speedNorm * 175 + (isDirt ? 60 : 0);
      const rollAmp =
        Math.pow(speedNorm, 0.78) *
        (isDirt ? 0.040 : 0.058) *
        this.volumes.tires *
        (inCockpit ? 0.92 : 1.0);
      this.rollFilter.frequency.setTargetAtTime(rollHz, now, 0.05);
      this.rollGain.gain.setTargetAtTime(rollAmp, now, 0.05);
    } else {
      this.rollGain.gain.setTargetAtTime(0, now, 0.06);
    }

    // ─── 3. Tactile Kerb & Rumble-Strip Vibration ───
    if ((onKerb || kerbIntensity > 0.05) && absSpeed > 8) {
      // Rumble strip ridges spaced ~0.45m -> pulse frequency scales directly with vehicle speed
      const kerbHz = Math.max(28, Math.min(96, 26 + absSpeed * 0.34));
      const kerbAmp =
        Math.min(1, absSpeed / 90) *
        Math.max(0.35, kerbIntensity) *
        0.095 *
        this.volumes.tires *
        (inCockpit ? 1.05 : 0.95);
      this.kerbOsc.frequency.setTargetAtTime(kerbHz, now, 0.025);
      this.kerbFilter.frequency.setTargetAtTime(115 + absSpeed * 0.55, now, 0.03);
      this.kerbGain.gain.setTargetAtTime(kerbAmp, now, 0.022);
    } else {
      this.kerbGain.gain.setTargetAtTime(0, now, 0.035);
    }

    // ─── 4. Realistic Dry Rubber Brake Bite & Drift Scrub (ZERO whistle!) ───
    const slip = Math.max(0, Math.min(1, tireSlip));
    const combinedScrub = Math.max(slip, brakeScrub * 0.92);
    if (!isDirt && combinedScrub > 0.14 && absSpeed > 10) {
      const speedFactor = 0.85 + Math.min(0.32, absSpeed / 380);
      // Braking emphasizes lower-frequency tire-block grab; lateral drift lifts mid scrub slightly
      const lowHz = (brakeScrub > slip ? 360 : 480) * speedFactor;
      const midHz = (brakeScrub > slip ? 740 : 920) * speedFactor + slip * 110;
      this.scrubFilterLow.frequency.setTargetAtTime(lowHz, now, 0.04);
      this.scrubFilterMid.frequency.setTargetAtTime(midHz, now, 0.04);
      this.scrubFilterLow.Q.setTargetAtTime(isWet ? 1.3 : 2.1, now, 0.05);
      this.scrubFilterMid.Q.setTargetAtTime(isWet ? 1.5 : 2.7, now, 0.05);
      const scrubAmp =
        Math.pow(combinedScrub, 0.85) *
        (isWet ? 0.032 : 0.068) *
        this.volumes.tires *
        cabinExtScale;
      this.scrubGain.gain.setTargetAtTime(scrubAmp, now, 0.035);
    } else {
      this.scrubGain.gain.setTargetAtTime(0, now, 0.05);
    }

    // ─── 5. Gravel Shoulder Pebble Scatter / Wet Spray ───
    const activeGravel = Math.max(isDirt ? 0.85 : 0, gravelIntensity);
    if (activeGravel > 0.06 && absSpeed > 8) {
      const dirtAmp =
        Math.min(1, absSpeed / 130) *
        activeGravel *
        (0.055 + slip * 0.048) *
        this.volumes.tires *
        cabinExtScale;
      this.surfaceFilter.frequency.setTargetAtTime(520 + Math.min(620, absSpeed * 3.6), now, 0.045);
      this.surfaceFilter.Q.setTargetAtTime(0.85, now, 0.05);
      this.surfaceGain.gain.setTargetAtTime(dirtAmp, now, 0.045);
    } else if (isWet && absSpeed > 24) {
      const wetAmp =
        Math.min(1, absSpeed / 220) * (0.036 + slip * 0.03) * this.volumes.tires * cabinExtScale;
      this.surfaceFilter.frequency.setTargetAtTime(1650 + Math.min(850, absSpeed * 4.0), now, 0.06);
      this.surfaceFilter.Q.setTargetAtTime(0.65, now, 0.06);
      this.surfaceGain.gain.setTargetAtTime(wetAmp, now, 0.06);
    } else {
      this.surfaceGain.gain.setTargetAtTime(0, now, 0.06);
    }

    // ─── 6. Aerodynamic Wind Rush above 115 km/h ───
    const windRatio = Math.max(0, Math.min(1, (absSpeed - 115) / 225));
    this.windFilter.frequency.setTargetAtTime(240 + windRatio * 560, now, 0.09);
    this.windGain.gain.setTargetAtTime(
      windRatio * windRatio * 0.052 * this.volumes.environment * cabinExtScale,
      now,
      0.09
    );
  }

  /** Tactile hydraulic suspension & tire bump thump on kerb edges, expansion joints & crests */
  public playSuspensionBump(intensity = 0.5): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    if (now - this.lastBumpAt < 0.075) return;
    this.lastBumpAt = now;

    const k = Math.max(0.15, Math.min(1.0, intensity));

    // Low-end damped tire carcass & coilover thump
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(86 + k * 24, now);
    osc.frequency.exponentialRampToValueAtTime(29, now + 0.11);
    g.gain.setValueAtTime((0.055 + k * 0.095) * this.volumes.tires, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.125);
    osc.connect(g);
    g.connect(this.masterComp);
    osc.start(now);
    osc.stop(now + 0.14);

    // Brief chassis/damper bush transient
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 340 + k * 220;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.048 * k * this.volumes.tires, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      src.connect(lp);
      lp.connect(ng);
      ng.connect(this.masterComp);
      src.start(now, Math.random() * 0.9, 0.075);
    }
  }

  /** Dual-clutch crisp upshift exhaust bark/pop */
  public playShiftPop(): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(155, now);
    osc.frequency.exponentialRampToValueAtTime(44, now + 0.085);
    g.gain.setValueAtTime(0.085 * this.volumes.engine, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(g);
    g.connect(this.masterComp);
    if (this.reverbSend) g.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  /** Automatic downshift rev-match throttle blip */
  public playDownshiftBlip(): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(102, now);
    osc.frequency.exponentialRampToValueAtTime(195, now + 0.065);
    osc.frequency.exponentialRampToValueAtTime(118, now + 0.16);

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 780;

    g.gain.setValueAtTime(0.062 * this.volumes.engine, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    osc.connect(lp);
    lp.connect(g);
    g.connect(this.masterComp);
    if (this.reverbSend) g.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  /** Subtle mechanical wastegate pressure sigh on lift-off (low-mid air release — ZERO whistle!) */
  public playBlowOffValve(boostLevel = 0.6): void {
    if (this.muted || !this.ctx || !this.noiseBuffer || !this.masterComp) return;
    const level = Math.max(0.15, Math.min(0.85, boostLevel));
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(680, now);
    lp.frequency.exponentialRampToValueAtTime(240, now + 0.12);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.022 * level * this.volumes.engine, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    src.connect(lp);
    lp.connect(g);
    g.connect(this.masterComp);
    src.start(now, Math.random() * 0.6, 0.14);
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
      bp.frequency.value = 195 + Math.random() * 230;
      bp.Q.value = 1.9;
      const g = this.ctx.createGain();
      const amp = (0.058 + Math.random() * 0.045) * intensity * this.volumes.engine;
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
    const dur = isGo ? 0.34 : 0.13;
    g.gain.setValueAtTime(isGo ? 0.095 : 0.065, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(this.masterComp);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  /** Deep pressurized exhaust bass surge when engaging Nitro (ZERO sawtooth whistle!) */
  public playBoost(): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    // Deep exhaust bass punch
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(92, now);
    osc.frequency.exponentialRampToValueAtTime(56, now + 0.28);
    g.gain.setValueAtTime(0.11 * this.volumes.engine, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(g);
    g.connect(this.masterComp);
    if (this.reverbSend) g.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 0.34);

    // Broadband low-pass exhaust rush
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(620, now);
      lp.frequency.exponentialRampToValueAtTime(220, now + 0.34);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.075 * this.volumes.engine, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
      src.connect(lp);
      lp.connect(ng);
      ng.connect(this.masterComp);
      src.start(now, Math.random() * 0.5, 0.38);
    }
  }

  public playLanding(intensity = 0.7): void {
    this.playSuspensionBump(Math.min(1, 0.45 + intensity * 0.55));
  }

  /** Physical chassis & guardrail impact crunch */
  public playImpact(intensity = 0.6): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    if (now - this.lastImpactAt < 0.11) return;
    this.lastImpactAt = now;

    const clampI = Math.max(0.18, Math.min(1, intensity));
    // Heavy damped chassis body thud
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(118 + clampI * 28, now);
    osc.frequency.exponentialRampToValueAtTime(31, now + 0.17);
    g.gain.setValueAtTime(0.17 * clampI * this.volumes.environment, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(g);
    g.connect(this.masterComp);
    osc.start(now);
    osc.stop(now + 0.21);

    // Guardrail steel crunch & scrape burst (broadband mid-low, no metallic ringing whine)
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(760 + clampI * 420, now);
      bp.frequency.exponentialRampToValueAtTime(290, now + 0.18);
      bp.Q.value = 1.1;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.11 * clampI * this.volumes.environment, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.masterComp);
      if (this.reverbSend) ng.connect(this.reverbSend);
      src.start(now, Math.random() * 0.8, 0.21);
    }
  }

  public playSkillChime(): void {
    if (this.muted || !this.ctx || !this.masterComp) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(523.25, now);
    osc.frequency.setValueAtTime(783.99, now + 0.07);
    g.gain.setValueAtTime(0.038, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.21);
    osc.connect(g);
    g.connect(this.masterComp);
    osc.start(now);
    osc.stop(now + 0.23);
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
