import * as THREE from 'three';
import {
  computeCarStats,
  getTireDef,
  type CarBuild,
  type CarStats,
  type TireDef
} from './catalog';
import {
  DEFAULT_DRIVING_FEEL_PROFILE,
  getDrivingFeelProfile,
  getEngineAudioProfile,
  getVehicleHandlingProfile,
  type AspirationType,
  type DrivingFeelProfileConfig,
  type DrivingFeelProfileId,
  type DrivetrainType,
  type TorqueCurveShape,
  type VehicleHandlingProfile
} from './handlingProfiles';
import type { SurfaceType } from './tireMarks';

export type { DrivingFeelProfileId, DrivetrainType };

export type HandlingMode = 'pro_drift' | 'grip';

export type StabilityState =
  | 'GRIP'
  | 'PROGRESSIVE_SLIP'
  | 'CONTROLLED_DRIFT'
  | 'ESC_INTERVENING'
  | 'TCS_ACTIVE'
  | 'ABS_ACTIVE'
  | 'AIRBORNE';

export interface DriftQualityTelemetry {
  active: boolean;
  angleDeg: number;
  smoothness: number;
  lineQuality: number;
  scoreRatePerSec: number;
}

export interface ControlInput {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
  nitro: boolean;
}

export interface TrackFrameQuery {
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  width: number;
  shoulderWidth: number;
  surface: SurfaceType;
  isBoost: boolean;
  isLoop: boolean;
  jumpBoostY: number;
  roadBumpY: number;
  curvature: number;
  onKerb?: boolean;
  inTunnel?: boolean;
}

export interface WheelPhysicsState {
  index: number;
  isFront: boolean;
  isLeft: boolean;
  localOffset: THREE.Vector3;
  worldPos: THREE.Vector3;
  surfaceNormal: THREE.Vector3;
  surface: SurfaceType;
  grounded: boolean;
  compression: number;
  steerAngle: number;
  spinDelta: number;
  slipRatio: number;
  lateralSlip: number;
  markIntensity: number;
  isLocked: boolean;
  isSpinning: boolean;
}

export interface VehicleStepOutput {
  s: number;
  d: number;
  h: number;
  speedMs: number;
  speedKmh: number;
  forwardSpeedMs: number;
  lateralVelMs: number;
  /** Yaw offset relative to track tangent (+ = nose turned right; apply rotateY(-headingSlipRad)) */
  headingSlipRad: number;
  gear: number;
  gearLabel: string;
  rpm: number;
  rpmNorm: number;
  nitro: number;
  nitroCap: number;
  isBoosting: boolean;
  isNitro: boolean;
  isBraking: boolean;
  isReversing: boolean;
  isDrifting: boolean;
  isAirborne: boolean;
  airTime: number;
  bodyPitch: number;
  bodyRoll: number;
  bodyHeave: number;
  steerAngle: number;
  impactIntensity: number;
  impactSide: number;
  justLanded: boolean;
  landingIntensity: number;
  justShiftedUp: boolean;
  justHitBoost: boolean;
  wheels: [WheelPhysicsState, WheelPhysicsState, WheelPhysicsState, WheelPhysicsState];
  /** Normalized rotor thermal glow 0..1 for [FL, FR, RL, RR] */
  brakeTemps: [number, number, number, number];
  /** Turbocharger boost spool 0..1 */
  turboBoost: number;
  /** True on frames when gearbox executes a rev-matched downshift */
  justShiftedDown: boolean;
  /** True on frames when driver lifts off sharply from high RPM/boost */
  justLiftedThrottle: boolean;
  /** True when ABS is actively pulsing brake pressure to preserve steering */
  absActive: boolean;
  /** True when traction control is actively moderating wheelspin */
  tcsActive: boolean;
  /** Active race-start launch control state */
  launchStatus: 'none' | 'perfect' | 'wheelspin' | 'bog';
  /** Chassis sideslip angle beta in degrees (+ = nose left of velocity vector) */
  driftAngleDeg: number;
  /** Cockpit steering wheel angle in radians (+ = turned clockwise/right) */
  steeringWheelAngle: number;
  /** True when any wheel is riding on red/white racing kerbs */
  onKerb: boolean;
  /** Normalized kerb rumble intensity 0..1 scaled by speed */
  kerbIntensity: number;
  /** Normalized suspension compression velocity spike 0..1 from bumps/landings/kerbs */
  suspBumpImpulse: number;
  /** Normalized dry-asphalt brake friction scrub intensity 0..1 */
  brakeScrub: number;
  /** Normalized dirt/gravel shoulder rumble intensity 0..1 scaled by speed */
  gravelIntensity: number;
  /** Backwards-compatible handling mode ('pro_drift' | 'grip') */
  handlingMode: HandlingMode;

  // ─── APEX HORIZON v7 Simcade Telemetry Extensions ───
  feelProfile: DrivingFeelProfileId;
  drivetrain: DrivetrainType;
  steerInputRaw: number;
  frontWheelAngleDeg: number;
  maxSteerAngleDeg: number;
  yawRateRadS: number;
  yawRateDegS: number;
  longitudinalG: number;
  lateralG: number;
  escActive: boolean;
  stabilityState: StabilityState;
  tireGripUtilization: [number, number, number, number];
  wheelNormalLoadsN: [number, number, number, number];
  suspensionTravelMm: [number, number, number, number];
  driftQuality: DriftQualityTelemetry;
}

export interface VehiclePhysicsOptions {
  isClosedLoop?: boolean;
  freeHeading360?: boolean;
  handlingMode?: HandlingMode;
  feelProfile?: DrivingFeelProfileId;
}

interface SurfacePhysicsSpec {
  readonly grip: number;
  readonly bScale: number;
  readonly cScale: number;
  readonly rollRes: number;
}

export const SURFACE_GRIP: Record<SurfaceType, number> = {
  asphalt: 1.0,
  skyway: 1.02,
  orange_ramp: 1.05,
  wet_asphalt: 0.74,
  gravel: 0.68,
  dirt: 0.56,
  sand: 0.46,
  gap: 0.0
};

export interface CollisionBodyState {
  s: number;
  d: number;
  h: number;
  psi: number;
  vAlong: number;
  vAcross: number;
  yawRate: number;
  massKg: number;
  yawInertia: number;
  halfL: number;
  halfW: number;
}

const SURFACE_SPECS: Record<SurfaceType, SurfacePhysicsSpec> = {
  asphalt: { grip: 1.0, bScale: 1.0, cScale: 1.0, rollRes: 0.014 },
  skyway: { grip: 1.02, bScale: 1.02, cScale: 1.0, rollRes: 0.014 },
  orange_ramp: { grip: 1.05, bScale: 1.03, cScale: 1.0, rollRes: 0.014 },
  wet_asphalt: { grip: 0.74, bScale: 0.88, cScale: 0.96, rollRes: 0.018 },
  gravel: { grip: 0.68, bScale: 0.76, cScale: 0.92, rollRes: 0.032 },
  dirt: { grip: 0.56, bScale: 0.68, cScale: 0.90, rollRes: 0.046 },
  sand: { grip: 0.46, bScale: 0.58, cScale: 0.87, rollRes: 0.068 },
  gap: { grip: 0.0, bScale: 0.0, cScale: 1.0, rollRes: 0.0 }
};

const REVERSE_RATIO = 3.18;
const AIR_GRAVITY = 23.5;
const WEIGHT_GRAVITY = 9.81;
const AIR_DENSITY = 1.225;
const WHEEL_RADIUS_FRONT = 0.34;
const WHEEL_RADIUS_REAR = 0.37;
const DRIVETRAIN_EFF = 0.91;
const BRAKE_AMBIENT_C = 55;
const BRAKE_MAX_C = 880;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

const OBB_CORNERS: ReadonlyArray<readonly [number, number]> = [
  [-1, 1],
  [1, 1],
  [-1, -1],
  [1, -1]
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function moveToward(cur: number, target: number, maxDelta: number): number {
  const diff = target - cur;
  if (Math.abs(diff) <= maxDelta) return target;
  return cur + Math.sign(diff) * maxDelta;
}

/**
 * Pacejka Magic Formula normalized lateral tire force curve.
 * Progressive linear turn-in region, rounded predictable peak, and controllable post-peak tail.
 */
function pacejka(slip: number, stiffnessB: number, shapeC: number, peakD: number): number {
  return peakD * Math.sin(shapeC * Math.atan(stiffnessB * slip));
}

/**
 * Evaluates all 5 per-engine normalized torque curves (0..1 across idle..redline).
 */
function evaluateTorqueCurve(shape: TorqueCurveShape, rpmNorm: number): number {
  const x = clamp(rpmNorm, 0, 1);
  switch (shape) {
    case 'na_screamer': {
      // High-revving NA Flat-6 / V10 / V12: crisp idle response building to screaming high-RPM peak
      if (x < 0.87) {
        const t = x / 0.87;
        return 0.58 + 0.42 * (0.42 * t + 0.58 * t * (2 - t));
      }
      const t = (x - 0.87) / 0.13;
      return 1.0 - 0.035 * t * t;
    }
    case 'turbo_mid': {
      // Single / Twin-Turbo I4 / I6 / Flat-Plane V8: turbo spool into thick mid-range torque surge
      if (x < 0.28) {
        const t = x / 0.28;
        return 0.55 + 0.39 * t * t * (3 - 2 * t);
      }
      if (x <= 0.74) {
        const t = (x - 0.28) / 0.46;
        return 0.94 + 0.06 * Math.sin(t * Math.PI);
      }
      const t = (x - 0.74) / 0.26;
      return 0.94 - 0.07 * t;
    }
    case 'biturbo_broad': {
      // Multi-turbo V6 LMP / V8TT / V12TT / Quad-Turbo W16: massive flat tabletop torque plateau
      if (x < 0.22) {
        const t = x / 0.22;
        return 0.66 + 0.31 * (t * (2 - t));
      }
      if (x <= 0.84) {
        const t = (x - 0.22) / 0.62;
        return 0.97 + 0.03 * Math.sin(t * Math.PI);
      }
      const t = (x - 0.84) / 0.16;
      return 0.97 - 0.06 * t;
    }
    case 'supercharged_linear': {
      // Positive-displacement Roots Supercharged V8: instant off-idle grunt + linear pull
      if (x < 0.75) {
        const t = x / 0.75;
        return 0.76 + 0.24 * (0.65 * t + 0.35 * t * (2 - t));
      }
      const t = (x - 0.75) / 0.25;
      return 1.0 - 0.06 * t;
    }
    case 'ev_instant': {
      // Quad-motor performance EV: 100% instant stall-to-midrange torque + constant-power taper
      if (x <= 0.58) return 1.0;
      const t = (x - 0.58) / 0.42;
      return 1.0 - 0.24 * (t * (1.35 - 0.35 * t));
    }
  }
}

export class VehiclePhysics {
  private readonly stats: CarStats;
  private readonly tireDef: TireDef;
  private readonly profile: VehicleHandlingProfile;
  private readonly aspiration: AspirationType;
  private readonly totalTrackLength: number;
  private readonly isClosedLoop: boolean;
  private readonly freeHeading360: boolean;

  private feelProfile: DrivingFeelProfileId;
  private feelConfig: DrivingFeelProfileConfig;

  //Derived per-vehicle physical chassis, suspension, brake, aero & powertrain properties
  private readonly drivetrain: DrivetrainType;
  private readonly gearRatios: readonly number[];
  private readonly torqueShape: TorqueCurveShape;
  private readonly massKg: number;
  private readonly cgHeightM: number;
  private readonly carHalfW: number;
  private readonly carHalfL: number;
  private readonly yawInertia: number;
  private readonly wheelbase: number;
  private readonly frontHalfX: number;
  private readonly rearHalfX: number;
  private readonly trackWidth: number;
  private readonly frontWeightFrac: number;
  private readonly lf: number; // CG to front axle (m, positive forward)
  private readonly lr: number; // CG to rear axle (m, positive rearward)
  private readonly idleRpm: number;
  private readonly redlineRpm: number;
  private readonly finalDrive: number;
  private readonly peakEngineTorqueNm: number;
  private readonly aeroDragK: number;
  private readonly downforceCoeff: number;
  private readonly aeroFrontBias: number;
  private readonly brakeForceMaxN: number;
  private readonly brakeBiasFront: number;
  private readonly brakeBiasRear: number;
  private readonly antiRollFrontBias: number;
  private readonly antiRollRearBias: number;
  private readonly frontSpringK: number;
  private readonly rearSpringK: number;
  private readonly frontDamperC: number;
  private readonly rearDamperC: number;
  private readonly suspTravelBumpM: number;
  private readonly suspTravelDroopM: number;
  private readonly shiftDurationSec: number;
  private readonly awdFrontBias: number;
  private readonly baseTireMu: number;
  private readonly frontTireWidthScale: number;
  private readonly rearTireWidthScale: number;

  // Track-relative & body-frame rigid-body state
  // (+psi = nose right; +vx = forward along car nose; +vy = moving right perp to nose; +yawRate = turning right)
  private s: number;
  private d: number;
  private h = 0;
  private vh = 0;
  private psi = 0;
  private vx = 0;
  private vy = 0;
  private yawRate = 0;
  private prevStepYawRate = 0;
  private prevYawAccel = 0;
  private yawJerkSmoothed = 0;

  // Progressive control inputs & steering rack state
  private steerInputRaw = 0;
  private smoothSteer = 0;
  private steerResponseFactor = 1.0;
  private lastFrontWheelRad = 0;
  private lastMaxWheelRad = 0.52;
  private pedalThrottle = 0;
  private pedalBrake = 0;
  private handbrakeLerp = 0;
  private prevRawThrottle = 0;
  private liftOffCooldown = 0;

  // Drivetrain, turbo & launch control state
  private gear = 1;
  private rpm = 1000;
  private rpmNorm = 0;
  private turboBoost = 0;
  private shiftTimer = 0;
  private shiftCooldown = 0;
  private pendingManualShiftUp = false;
  private pendingManualShiftDown = false;
  private simTime = 0;
  private nitro: number;
  private wasBoosting = false;

  private launchRevActive = false;
  private launchStatus: 'none' | 'perfect' | 'wheelspin' | 'bog' = 'none';
  private launchTimer = 0;
  private launchBogSeverity = 0;

  // Driver assists & transmission preferences
  private absEnabled = true;
  private tcsEnabled = true;
  private escEnabled = true;
  private steerAssistEnabled = true;
  private autoTransmission = true;

  // Progressive handbrake / donut / barrier release / post-steer lane settle state
  private rearHbSlipScale = 1.0;
  private donutHoldTime = 0;
  private wallReleaseTimer = 0;
  private lastWallSide = 0;
  private steerReleaseSettleTimer = 0;

  // Brake rotor temperatures (°C) for [FL, FR, RL, RR]
  private readonly brakeTempsC = new Float32Array([
    BRAKE_AMBIENT_C,
    BRAKE_AMBIENT_C,
    BRAKE_AMBIENT_C,
    BRAKE_AMBIENT_C
  ]);
  private readonly brakeGlowOut: [number, number, number, number] = [0, 0, 0, 0];

  // Airborne & 4-wheel suspension state
  private isAirborne = false;
  private airTime = 0;
  private bodyPitch = 0;
  private bodyRoll = 0;
  private bodyHeave = 0;
  private longAccelSmoothed = 0;
  private latAccelSmoothed = 0;
  private readonly wheelSuspVel = new Float32Array(4);
  private readonly wheelCompression = new Float32Array(4);
  private readonly wheelSpinPhase = new Float32Array(4);

  // Per-wheel last-substep telemetry (zero heap allocation in step())
  private readonly wFzStatic = new Float32Array(4);
  private readonly wFz = new Float32Array(4);
  private readonly wFxReq = new Float32Array(4);
  private readonly wFxAct = new Float32Array(4);
  private readonly wFyAct = new Float32Array(4);
  private readonly wFmax = new Float32Array(4);
  private readonly wFmaxLat = new Float32Array(4);
  private readonly wGripUtil = new Float32Array(4);
  private readonly wSlipRatio = new Float32Array(4);
  private readonly wSlipAngle = new Float32Array(4);
  private readonly wAbsActive = new Uint8Array(4);
  private readonly wTcsActive = new Uint8Array(4);
  private readonly wLocked = new Uint8Array(4);
  private readonly wSpinning = new Uint8Array(4);
  private readonly wSteerRad = new Float32Array(4);
  private readonly wSurfaceCache: SurfaceType[] = ['asphalt', 'asphalt', 'asphalt', 'asphalt'];
  private readonly wNormalX = new Float32Array(4);
  private readonly wNormalY = new Float32Array([1, 1, 1, 1]);
  private readonly wNormalZ = new Float32Array(4);
  private readonly wBumpY = new Float32Array(4);
  private readonly wPrevBumpY = new Float32Array(4);
  private readonly wGroundedCache = new Uint8Array([1, 1, 1, 1]);

  // Pre-allocated telemetry tuples
  private readonly gripUtilOut: [number, number, number, number] = [0, 0, 0, 0];
  private readonly normalLoadsOut: [number, number, number, number] = [0, 0, 0, 0];
  private readonly suspTravelMmOut: [number, number, number, number] = [0, 0, 0, 0];

  // Pending external collision impulses (from rival bumps)
  private pendingImpactIntensity = 0;
  private pendingImpactSide = 0;
  private externalImpulseTimer = 0;

  // Persistent pre-allocated wheel outputs
  private readonly wheels: [
    WheelPhysicsState,
    WheelPhysicsState,
    WheelPhysicsState,
    WheelPhysicsState
  ];

  // Scratch vectors to avoid heap allocations in step()
  private readonly _fwd = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _up = new THREE.Vector3();
  private readonly _carBase = new THREE.Vector3();

  private wrapOrClampS(sVal: number): number {
    if (this.isClosedLoop) {
      return ((sVal % this.totalTrackLength) + this.totalTrackLength) % this.totalTrackLength;
    }
    return clamp(sVal, 0, this.totalTrackLength - 12);
  }

  private wrapAnglePi(a: number): number {
    let out = (a + Math.PI) % (Math.PI * 2);
    if (out < 0) out += Math.PI * 2;
    return out - Math.PI;
  }

  constructor(
    car: CarBuild,
    startS: number,
    startD: number,
    totalTrackLength: number,
    opts?: VehiclePhysicsOptions
  ) {
    this.stats = computeCarStats(car);
    this.tireDef = getTireDef(car.tireId);
    this.profile = getVehicleHandlingProfile(car.chassis);
    this.aspiration = getEngineAudioProfile(this.profile.audioProfileId).aspiration;
    this.totalTrackLength = Math.max(100, totalTrackLength);
    this.isClosedLoop = Boolean(opts?.isClosedLoop);
    this.freeHeading360 = Boolean(opts?.freeHeading360);

    const initialFeel: DrivingFeelProfileId =
      opts?.feelProfile ??
      (opts?.handlingMode !== undefined
        ? opts.handlingMode === 'pro_drift'
          ? 'pro'
          : 'sport'
        : DEFAULT_DRIVING_FEEL_PROFILE);
    this.feelProfile = initialFeel;
    this.feelConfig = getDrivingFeelProfile(initialFeel);

    this.drivetrain = this.profile.drivetrain;
    this.gearRatios = this.profile.gearRatios;
    this.torqueShape = this.profile.torqueCurveShape;

    const u = car.upgrades;
    const cfg = car.bodyConfig;

    // 1. Per-vehicle physical mass & CG height honoring upgrades and stance
    const minMass = Math.round(this.profile.massKg * 0.85);
    this.massKg = clamp(this.profile.massKg - u.weight * 22, minMass, this.profile.massKg + 40);
    const rideDeltaM = cfg.rideHeight === 0 ? -0.016 : cfg.rideHeight === 2 ? 0.018 : 0.0;
    this.cgHeightM = clamp(this.profile.cgHeightM + rideDeltaM, 0.31, 0.68);

    // 2. Per-vehicle physical dimensions aligned with 3D mesh wheel footprints & OBB guardrails
    const widthScale = cfg.bodyWidth === 2 ? 1.06 : cfg.bodyWidth === 0 ? 0.95 : 1.0;
    const lengthScale = cfg.wheelbase === 2 ? 1.06 : cfg.wheelbase === 0 ? 0.95 : 1.0;
    const bodyLength = this.profile.bodyLengthM * lengthScale;
    const bodyWidth = this.profile.bodyWidthM * widthScale;

    this.carHalfW = bodyWidth * 0.5;
    this.carHalfL = bodyLength * 0.5;

    const frontZ = -bodyLength * 0.29;
    const rearZ = bodyLength * 0.28;
    this.frontHalfX = bodyWidth * 0.465;
    this.rearHalfX = bodyWidth * 0.485;

    this.wheelbase = rearZ - frontZ;
    this.trackWidth = this.frontHalfX + this.rearHalfX;

    // 3. Static axle weight distribution & polar yaw moment of inertia
    this.frontWeightFrac = this.profile.frontWeightFrac;
    this.lf = this.wheelbase * (1 - this.frontWeightFrac);
    this.lr = this.wheelbase * this.frontWeightFrac;

    this.yawInertia =
      ((this.massKg * (bodyLength * bodyLength + bodyWidth * bodyWidth)) / 12) *
      this.profile.yawInertiaFactor;

    // 4. Engine RPM envelope, torque curve scaling & calibrated final drive
    this.idleRpm = this.profile.idleRpm;
    const rpmUpgradeBonus = this.profile.gearboxType === 'direct_ev' ? u.engine * 240 : u.engine * 105;
    this.redlineRpm = this.profile.redlineRpm + rpmUpgradeBonus;

    const wheelCircumRear = Math.PI * 2 * WHEEL_RADIUS_REAR;
    const wheelRpmAtTop = (this.stats.physTopSpeedMs / wheelCircumRear) * 60;
    const topGearRatio = this.gearRatios[this.gearRatios.length - 1];
    this.finalDrive = (this.redlineRpm * 0.96) / Math.max(100, wheelRpmAtTop * topGearRatio);

    const engineUpgradeMult = 1.0 + u.engine * 0.055 + u.turbo * 0.065;
    this.peakEngineTorqueNm = this.profile.basePeakTorqueNm * engineUpgradeMult;

    // 5. Aerodynamic drag & downforce grounded in vehicle frontal area, Cd, Cl, and aero parts
    const frontalArea = clamp(bodyWidth * (0.98 + this.profile.cgHeightM * 0.72), 1.76, 2.55);
    const topDriveForce =
      (this.peakEngineTorqueNm *
        evaluateTorqueCurve(this.torqueShape, 0.95) *
        topGearRatio *
        this.finalDrive *
        DRIVETRAIN_EFF) /
      WHEEL_RADIUS_REAR;
    const rollingRes = SURFACE_SPECS.asphalt.rollRes * this.massKg * WEIGHT_GRAVITY;
    const targetTopSpeed = this.stats.physTopSpeedMs;
    const physicalCd = this.profile.aeroCd * this.stats.physDrag;
    const baseAeroK = 0.5 * AIR_DENSITY * physicalCd * frontalArea;
    this.aeroDragK = Math.max(
      baseAeroK,
      (topDriveForce - rollingRes) / Math.max(1, targetTopSpeed * targetTopSpeed)
    );

    const aeroPartsScale = 0.86 + (this.stats.aero / 100) * 0.34;
    this.downforceCoeff = 0.5 * AIR_DENSITY * frontalArea * this.profile.downforceCl * aeroPartsScale;
    this.aeroFrontBias = this.profile.aeroFrontBias;

    // 6. Mechanical tire compound mu & staggered F/R contact-patch width efficiency
    const tireCompMu = 1.0 + (this.tireDef.gripMult - 1.0) * 0.72;
    const chassisMu = clamp(0.95 + (this.stats.grip - 60) * 0.0068, 0.90, 1.24);
    this.baseTireMu = clamp(1.18 * tireCompMu * chassisMu, 1.06, 1.88);
    this.frontTireWidthScale = clamp(1.0 + (this.profile.frontTireWidthMm - 265) * 0.00038, 0.97, 1.04);
    this.rearTireWidthScale = clamp(1.0 + (this.profile.rearTireWidthMm - 265) * 0.00042, 0.97, 1.05);

    // 7. Hydraulic brake capacity, F/R brake bias & drivetrain torque bias
    this.brakeForceMaxN = this.massKg * (15.4 + this.stats.braking * 0.115);
    this.brakeBiasFront = this.profile.brakeBiasFront;
    this.brakeBiasRear = 1.0 - this.brakeBiasFront;
    this.awdFrontBias =
      this.drivetrain === 'FWD'
        ? 1.0
        : this.drivetrain === 'RWD'
        ? 0.0
        : clamp(this.profile.awdFrontTorqueBias, 0.15, 0.55);

    // Gearbox-matched shift transient duration
    const baseShiftSec =
      this.profile.gearboxType === 'direct_ev'
        ? 0.014
        : this.profile.gearboxType === 'sequential'
        ? 0.044
        : this.profile.gearboxType === 'dual_clutch'
        ? 0.048
        : this.profile.gearboxType === 'automatic'
        ? 0.086
        : 0.110;
    const shiftUpgradeGain = this.profile.gearboxType === 'direct_ev' ? 0.001 : 0.005;
    this.shiftDurationSec = Math.max(0.012, baseShiftSec - u.transmission * shiftUpgradeGain);

    // 8. Independent Front & Rear spring-damper rates, travel limits & anti-roll distribution
    this.antiRollFrontBias = this.profile.antiRollFrontBias;
    this.antiRollRearBias = 1.0 - this.antiRollFrontBias;
    const suspUpgradeScale = 1.0 + u.suspension * 0.065;
    this.frontSpringK = this.profile.frontSpringRateNm * suspUpgradeScale;
    this.rearSpringK = this.profile.rearSpringRateNm * suspUpgradeScale;

    const frontCornerMass = this.massKg * this.frontWeightFrac * 0.5;
    const rearCornerMass = this.massKg * (1 - this.frontWeightFrac) * 0.5;
    const dampUpgradeBonus = u.suspension * 0.015;
    this.frontDamperC =
      (this.profile.dampingRatioFront + dampUpgradeBonus) *
      2 *
      Math.sqrt(this.frontSpringK * frontCornerMass);
    this.rearDamperC =
      (this.profile.dampingRatioRear + dampUpgradeBonus) *
      2 *
      Math.sqrt(this.rearSpringK * rearCornerMass);
    this.suspTravelBumpM = this.profile.suspTravelBumpM;
    this.suspTravelDroopM = this.profile.suspTravelDroopM;

    const staticWeight = this.massKg * WEIGHT_GRAVITY;
    this.wFzStatic[0] = staticWeight * this.frontWeightFrac * 0.5;
    this.wFzStatic[1] = staticWeight * this.frontWeightFrac * 0.5;
    this.wFzStatic[2] = staticWeight * (1 - this.frontWeightFrac) * 0.5;
    this.wFzStatic[3] = staticWeight * (1 - this.frontWeightFrac) * 0.5;
    for (let i = 0; i < 4; i++) {
      this.wFz[i] = this.wFzStatic[i];
    }

    this.s = this.wrapOrClampS(startS);
    this.d = startD;
    this.nitro = this.stats.physNitroCap;
    this.rpm = this.idleRpm;

    const createWheel = (
      index: number,
      isFront: boolean,
      isLeft: boolean,
      x: number,
      z: number
    ): WheelPhysicsState => ({
      index,
      isFront,
      isLeft,
      localOffset: new THREE.Vector3(x, 0, z),
      worldPos: new THREE.Vector3(),
      surfaceNormal: new THREE.Vector3(0, 1, 0),
      surface: 'asphalt',
      grounded: true,
      compression: 0,
      steerAngle: 0,
      spinDelta: 0,
      slipRatio: 0,
      lateralSlip: 0,
      markIntensity: 0,
      isLocked: false,
      isSpinning: false
    });

    this.wheels = [
      createWheel(0, true, true, -this.frontHalfX, frontZ),
      createWheel(1, true, false, this.frontHalfX, frontZ),
      createWheel(2, false, true, -this.rearHalfX, rearZ),
      createWheel(3, false, false, this.rearHalfX, rearZ)
    ];
  }

  public getVehicleProfile(): VehicleHandlingProfile {
    return this.profile;
  }

  public setFeelProfile(id: DrivingFeelProfileId): void {
    this.feelConfig = getDrivingFeelProfile(id);
    this.feelProfile = this.feelConfig.id;
  }

  public getFeelProfile(): DrivingFeelProfileId {
    return this.feelProfile;
  }

  public setHandlingMode(mode: HandlingMode): void {
    this.setFeelProfile(mode === 'pro_drift' ? 'pro' : 'sport');
  }

  public getHandlingMode(): HandlingMode {
    return this.feelProfile === 'pro' ? 'pro_drift' : 'grip';
  }

  public setAssists(opts: {
    abs?: boolean;
    tcs?: boolean;
    esc?: boolean;
    steerAssist?: boolean;
    autoTransmission?: boolean;
  }): void {
    if (opts.abs !== undefined) this.absEnabled = Boolean(opts.abs);
    if (opts.tcs !== undefined) this.tcsEnabled = Boolean(opts.tcs);
    if (opts.esc !== undefined) this.escEnabled = Boolean(opts.esc);
    if (opts.steerAssist !== undefined) this.steerAssistEnabled = Boolean(opts.steerAssist);
    if (opts.autoTransmission !== undefined) this.autoTransmission = Boolean(opts.autoTransmission);
  }

  public getAssists(): {
    abs: boolean;
    tcs: boolean;
    esc: boolean;
    steerAssist: boolean;
    autoTransmission: boolean;
  } {
    return {
      abs: this.absEnabled,
      tcs: this.tcsEnabled,
      esc: this.escEnabled,
      steerAssist: this.steerAssistEnabled,
      autoTransmission: this.autoTransmission
    };
  }

  public setInputTuning(opts: { steerResponse?: number }): void {
    if (opts.steerResponse !== undefined && Number.isFinite(opts.steerResponse)) {
      this.steerResponseFactor = clamp(opts.steerResponse, 0.6, 1.5);
    }
  }

  /**
   * Manual / paddle-shift upshift (-1 -> 1, 0 -> 1, or gear -> gear + 1).
   */
  public shiftUp(): boolean {
    if (this.launchRevActive) return false;
    if (this.gear === -1) {
      if (this.vx >= -3.0) {
        this.gear = 1;
        this.shiftTimer = this.shiftDurationSec * 0.5;
        this.shiftCooldown = 0.14;
        this.pendingManualShiftUp = true;
        return true;
      }
      return false;
    }
    if (this.gear === 0) {
      this.gear = 1;
      this.shiftTimer = this.shiftDurationSec * 0.5;
      this.shiftCooldown = 0.14;
      this.pendingManualShiftUp = true;
      return true;
    }
    if (this.gear >= 1 && this.gear < this.gearRatios.length && this.shiftCooldown <= 0.05) {
      this.gear++;
      this.shiftTimer = this.shiftDurationSec;
      this.shiftCooldown = 0.14;
      this.turboBoost *= 0.76;
      this.pendingManualShiftUp = true;
      return true;
    }
    return false;
  }

  /**
   * Manual / paddle-shift downshift with rev-match blip and over-rev money-shift protection.
   */
  public shiftDown(): boolean {
    if (this.launchRevActive) return false;
    if (this.gear > 1 && this.shiftCooldown <= 0.05) {
      const curRatio = this.gearRatios[this.gear - 1];
      const nextRatio = this.gearRatios[this.gear - 2];
      const wheelRpm = (Math.abs(this.vx) / (Math.PI * 2 * WHEEL_RADIUS_REAR)) * 60;
      const nextCoupledRpm = wheelRpm * nextRatio * this.finalDrive;
      // Money-shift protection: prevent mechanical engine blow-up if downshift exceeds 104% redline
      if (nextCoupledRpm > this.redlineRpm * 1.04) {
        return false;
      }
      this.gear--;
      this.shiftTimer = this.shiftDurationSec * 0.65;
      this.shiftCooldown = 0.14;
      const blippedRpm = Math.max(nextCoupledRpm, this.rpm * (nextRatio / Math.max(0.2, curRatio)));
      this.rpm = clamp(blippedRpm, this.idleRpm, this.redlineRpm * 0.99);
      this.rpmNorm = clamp(
        (this.rpm - this.idleRpm) / Math.max(100, this.redlineRpm - this.idleRpm),
        0,
        1
      );
      this.pendingManualShiftDown = true;
      return true;
    }
    if (this.gear === 1 && this.vx <= 2.2 && this.shiftCooldown <= 0.05) {
      this.gear = -1;
      this.shiftTimer = 0;
      this.shiftCooldown = 0.14;
      this.pendingManualShiftDown = true;
      return true;
    }
    return false;
  }

  /**
   * Deterministic kinematic initializer for staged engineering verification & instant test setups.
   * Automatically selects the matched gear & coupled RPM when `vx` is provided without explicit `gear`.
   */
  public setKinematicState(state: {
    s?: number;
    d?: number;
    vx?: number;
    vy?: number;
    psi?: number;
    yawRate?: number;
    gear?: number;
  }): void {
    if (state.s !== undefined) this.s = this.wrapOrClampS(state.s);
    if (state.d !== undefined) this.d = state.d;
    if (state.vx !== undefined) this.vx = state.vx;
    if (state.vy !== undefined) this.vy = state.vy;
    if (state.psi !== undefined) this.psi = this.wrapAnglePi(state.psi);
    if (state.yawRate !== undefined) {
      this.yawRate = state.yawRate;
      this.prevStepYawRate = state.yawRate;
    }

    if (state.gear !== undefined) {
      this.gear = state.gear;
    } else if (state.vx !== undefined) {
      if (state.vx < -0.5) {
        this.gear = -1;
      } else {
        const wheelRpm = (Math.max(0, state.vx) / (Math.PI * 2 * WHEEL_RADIUS_REAR)) * 60;
        let chosenGear = 1;
        for (let g = 1; g <= this.gearRatios.length; g++) {
          const cRpm = wheelRpm * this.gearRatios[g - 1] * this.finalDrive;
          chosenGear = g;
          if (cRpm <= this.redlineRpm * 0.88) break;
        }
        this.gear = chosenGear;
      }
    }

    const ratio =
      this.gear === -1
        ? REVERSE_RATIO
        : this.gearRatios[clamp(this.gear - 1, 0, this.gearRatios.length - 1)];
    const wheelRpm = (Math.abs(this.vx) / (Math.PI * 2 * WHEEL_RADIUS_REAR)) * 60;
    this.rpm = clamp(
      Math.max(this.idleRpm, wheelRpm * ratio * this.finalDrive),
      this.idleRpm,
      this.redlineRpm
    );
    this.rpmNorm = clamp(
      (this.rpm - this.idleRpm) / Math.max(100, this.redlineRpm - this.idleRpm),
      0,
      1
    );
  }

  public reset(s: number, d: number): void {
    this.s = this.wrapOrClampS(s);
    this.d = d;
    this.h = 0;
    this.vh = 0;
    this.psi = 0;
    this.vx = 0;
    this.vy = 0;
    this.yawRate = 0;
    this.prevStepYawRate = 0;
    this.prevYawAccel = 0;
    this.yawJerkSmoothed = 0;

    this.steerInputRaw = 0;
    this.smoothSteer = 0;
    this.lastFrontWheelRad = 0;
    this.pedalThrottle = 0;
    this.pedalBrake = 0;
    this.handbrakeLerp = 0;
    this.prevRawThrottle = 0;
    this.liftOffCooldown = 0;

    this.gear = 1;
    this.rpm = this.idleRpm;
    this.rpmNorm = 0;
    this.turboBoost = 0;
    this.shiftTimer = 0;
    this.shiftCooldown = 0;
    this.pendingManualShiftUp = false;
    this.pendingManualShiftDown = false;
    this.simTime = 0;
    this.nitro = this.stats.physNitroCap;
    this.wasBoosting = false;

    this.launchRevActive = false;
    this.launchStatus = 'none';
    this.launchTimer = 0;
    this.launchBogSeverity = 0;
    this.rearHbSlipScale = 1.0;
    this.donutHoldTime = 0;
    this.wallReleaseTimer = 0;
    this.lastWallSide = 0;

    this.brakeTempsC.fill(BRAKE_AMBIENT_C);
    this.brakeGlowOut[0] = 0;
    this.brakeGlowOut[1] = 0;
    this.brakeGlowOut[2] = 0;
    this.brakeGlowOut[3] = 0;

    this.isAirborne = false;
    this.airTime = 0;
    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeave = 0;
    this.longAccelSmoothed = 0;
    this.latAccelSmoothed = 0;
    this.wheelSuspVel.fill(0);
    this.wheelCompression.fill(0);
    this.wheelSpinPhase.fill(0);

    for (let i = 0; i < 4; i++) {
      this.wFz[i] = this.wFzStatic[i];
    }
    this.wFxReq.fill(0);
    this.wFxAct.fill(0);
    this.wFyAct.fill(0);
    this.wFmax.fill(0);
    this.wFmaxLat.fill(0);
    this.wGripUtil.fill(0);
    this.wSlipRatio.fill(0);
    this.wSlipAngle.fill(0);
    this.wAbsActive.fill(0);
    this.wTcsActive.fill(0);
    this.wLocked.fill(0);
    this.wSpinning.fill(0);
    this.wSteerRad.fill(0);
    this.wBumpY.fill(0);
    this.wPrevBumpY.fill(0);

    this.pendingImpactIntensity = 0;
    this.pendingImpactSide = 0;
    this.externalImpulseTimer = 0;

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.grounded = true;
      w.surface = 'asphalt';
      w.compression = 0;
      w.steerAngle = 0;
      w.spinDelta = 0;
      w.slipRatio = 0;
      w.lateralSlip = 0;
      w.markIntensity = 0;
      w.isLocked = false;
      w.isSpinning = false;
    }
  }

  /**
   * 1-tap recovery placing the car cleanly on the road centerline at current s,
   * aligned straight with zero wall contact and ready to accelerate immediately.
   */
  public recoverToRoad(): void {
    this.d = 0;
    this.h = 0;
    this.vh = 0;
    this.psi = 0;
    this.vx = 0;
    this.vy = 0;
    this.yawRate = 0;
    this.prevStepYawRate = 0;
    this.prevYawAccel = 0;
    this.yawJerkSmoothed = 0;

    this.steerInputRaw = 0;
    this.smoothSteer = 0;
    this.lastFrontWheelRad = 0;
    this.pedalThrottle = 0;
    this.pedalBrake = 0;
    this.handbrakeLerp = 0;
    this.prevRawThrottle = 0;

    this.gear = 1;
    this.rpm = this.idleRpm;
    this.rpmNorm = 0;
    this.turboBoost = 0;
    this.shiftTimer = 0;
    this.shiftCooldown = 0;
    this.pendingManualShiftUp = false;
    this.pendingManualShiftDown = false;

    this.rearHbSlipScale = 1.0;
    this.donutHoldTime = 0;
    this.wallReleaseTimer = 0;
    this.lastWallSide = 0;

    this.isAirborne = false;
    this.airTime = 0;
    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeave = 0;
    this.longAccelSmoothed = 0;
    this.latAccelSmoothed = 0;
    this.wheelSuspVel.fill(0);
    this.wheelCompression.fill(0);

    for (let i = 0; i < 4; i++) {
      this.wFz[i] = this.wFzStatic[i];
    }
    this.wFxReq.fill(0);
    this.wFxAct.fill(0);
    this.wFyAct.fill(0);
    this.wGripUtil.fill(0);
    this.wSlipRatio.fill(0);
    this.wSlipAngle.fill(0);
    this.wAbsActive.fill(0);
    this.wTcsActive.fill(0);
    this.wLocked.fill(0);
    this.wSpinning.fill(0);
    this.wSteerRad.fill(0);

    this.pendingImpactIntensity = 0;
    this.pendingImpactSide = 0;
    this.externalImpulseTimer = 0;

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.grounded = true;
      w.compression = 0;
      w.steerAngle = 0;
      w.slipRatio = 0;
      w.lateralSlip = 0;
      w.markIntensity = 0;
      w.isLocked = false;
      w.isSpinning = false;
    }
  }

  public applyRivalBump(pushD: number, speedFactor: number): void {
    const push = clamp(pushD, -16, 16);
    const cosP = Math.cos(this.psi);
    const sinP = Math.sin(this.psi);
    const sFac = clamp(speedFactor, 0.55, 1.04);

    // Apply lateral track impulse converted into car-local (vx, vy) frame
    this.vx = this.vx * sFac + push * sinP * 0.85;
    this.vy += push * cosP * 0.85;
    this.yawRate += clamp(push * 0.055, -0.55, 0.55);
    this.d += push * 0.03;
    this.externalImpulseTimer = 0.28;

    const strength = clamp(Math.abs(push) / 9 + (1 - clamp(speedFactor, 0.6, 1)) * 1.4, 0.15, 1.0);
    if (strength > this.pendingImpactIntensity) {
      this.pendingImpactIntensity = strength;
      this.pendingImpactSide = push >= 0 ? -1 : 1;
    }
  }

  public getCollisionBodyState(): CollisionBodyState {
    const cosH = Math.cos(this.psi);
    const sinH = Math.sin(this.psi);
    return {
      s: this.s,
      d: this.d,
      h: this.h,
      psi: this.psi,
      vAlong: this.vx * cosH - this.vy * sinH,
      vAcross: this.vx * sinH + this.vy * cosH,
      yawRate: this.yawRate,
      massKg: this.massKg,
      yawInertia: this.yawInertia,
      halfL: this.carHalfL,
      halfW: this.carHalfW
    };
  }

  public applyCarCollision(opts: {
    depenS: number;
    depenD: number;
    dvAlong: number;
    dvAcross: number;
    dYawRate: number;
    maxAbsD: number;
    impactStrength: number;
    contactLocalX: number;
    contactLocalZ: number;
  }): { s: number; d: number } {
    this.s = this.wrapOrClampS(this.s + opts.depenS);
    const limitD = Math.max(2.0, opts.maxAbsD - this.carHalfW - 0.08);
    this.d = clamp(this.d + opts.depenD, -limitD, limitD);

    const cosH = Math.cos(this.psi);
    const sinH = Math.sin(this.psi);
    this.vx += opts.dvAlong * cosH + opts.dvAcross * sinH;
    this.vy += -opts.dvAlong * sinH + opts.dvAcross * cosH;
    this.yawRate = clamp(this.yawRate + clamp(opts.dYawRate, -0.88, 0.88), -2.4, 2.4);
    this.externalImpulseTimer = Math.max(this.externalImpulseTimer, 0.16);

    const jolt = clamp(opts.impactStrength, 0, 1.0) * 1.15;
    if (jolt > 0.06) {
      const fWeight = opts.contactLocalZ >= 0 ? 1.15 : 0.45;
      const rWeight = opts.contactLocalZ <= 0 ? 1.15 : 0.45;
      const lWeight = opts.contactLocalX <= 0 ? 1.15 : 0.45;
      const rtWeight = opts.contactLocalX >= 0 ? 1.15 : 0.45;
      this.wheelSuspVel[0] += jolt * fWeight * lWeight * 0.42;
      this.wheelSuspVel[1] += jolt * fWeight * rtWeight * 0.42;
      this.wheelSuspVel[2] += jolt * rWeight * lWeight * 0.42;
      this.wheelSuspVel[3] += jolt * rWeight * rtWeight * 0.42;
    }

    return { s: this.s, d: this.d };
  }

  /**
   * Free-rev engine in Neutral during race countdown for interactive Launch Control.
   * Sweet spot: rpmNorm in [0.58, 0.76]. Over-rev: rpmNorm > 0.78.
   */
  public stepLaunchRev(
    dt: number,
    throttle: number
  ): { rpm: number; rpmNorm: number; inSweetSpot: boolean; overRev: boolean } {
    const safeDt = Math.max(0.001, Math.min(0.05, dt));
    const thr = clamp(throttle, 0, 1);

    this.launchRevActive = true;
    this.gear = 0; // Neutral

    const rpmSpan = Math.max(100, this.redlineRpm - this.idleRpm);
    const limiterWave = Math.sin(this.simTime * 52) * 0.018;
    const rawTargetNorm = thr > 0.94 ? clamp(0.985 + limiterWave, 0.95, 1.02) : thr;
    const targetRpm = this.idleRpm + rpmSpan * rawTargetNorm;
    const revRate = targetRpm > this.rpm ? 7.4 : 4.4;
    this.rpm += (targetRpm - this.rpm) * (1 - Math.exp(-revRate * safeDt));
    this.rpm = clamp(this.rpm, this.idleRpm, this.redlineRpm * 1.03);
    this.rpmNorm = clamp((this.rpm - this.idleRpm) / rpmSpan, 0, 1);

    // Pre-spool turbo slightly while free-revving on the start line (only on turbocharged engines)
    const isTurbo =
      this.aspiration === 'turbo' ||
      this.aspiration === 'biturbo' ||
      this.aspiration === 'quad_turbo';
    if (isTurbo) {
      const targetBoost = clamp(thr * smoothstep(0.32, 0.74, this.rpmNorm) * 0.72, 0, 0.72);
      const boostRate = targetBoost > this.turboBoost ? 3.1 : 5.5;
      this.turboBoost = moveToward(this.turboBoost, targetBoost, safeDt * boostRate);
    } else {
      this.turboBoost = 0;
    }

    this.simTime += safeDt;

    const inSweetSpot = this.rpmNorm >= 0.58 && this.rpmNorm <= 0.76;
    const overRev = this.rpmNorm > 0.78;
    return {
      rpm: this.rpm,
      rpmNorm: this.rpmNorm,
      inSweetSpot,
      overRev
    };
  }

  /**
   * Dump the clutch at GO! Evaluates current free-rev RPM for launch quality.
   */
  public releaseLaunch(): 'perfect' | 'wheelspin' | 'bog' {
    this.launchRevActive = false;
    this.gear = 1;
    this.shiftTimer = 0;
    this.shiftCooldown = 0.22;
    const isTurbo =
      this.aspiration === 'turbo' ||
      this.aspiration === 'biturbo' ||
      this.aspiration === 'quad_turbo';

    if (this.rpmNorm >= 0.56 && this.rpmNorm <= 0.78) {
      this.launchStatus = 'perfect';
      this.launchTimer = 1.6;
      this.launchBogSeverity = 0;
      if (isTurbo) this.turboBoost = Math.max(this.turboBoost, 0.82);
      // Punchy rear squat on clean clutch dump
      this.wheelSuspVel[2] += 0.85;
      this.wheelSuspVel[3] += 0.85;
      this.wheelSuspVel[0] -= 0.40;
      this.wheelSuspVel[1] -= 0.40;
      return 'perfect';
    }

    if (this.rpmNorm > 0.78) {
      this.launchStatus = 'wheelspin';
      this.launchTimer = 1.1;
      this.launchBogSeverity = 0;
      if (isTurbo) this.turboBoost = Math.max(this.turboBoost, 0.88);
      this.wheelSuspVel[2] += 0.58;
      this.wheelSuspVel[3] += 0.58;
      return 'wheelspin';
    }

    this.launchStatus = 'bog';
    this.launchBogSeverity = clamp((0.56 - this.rpmNorm) / 0.56, 0.15, 1.0);
    this.launchTimer = 0.65 + 0.65 * this.launchBogSeverity;
    this.turboBoost *= 0.22;
    return 'bog';
  }

  /**
   * Computes speed-sensitive physical front road-wheel steering limit (radians),
   * progressively opening full opposite-lock drift authority during counter-steering & handbrake.
   */
  private computeMaxWheelRad(
    speedMs: number,
    steerFiltered: number,
    betaRad: number,
    handbrakeAmount: number
  ): number {
    const rackScale = clamp(13.5 / this.profile.steeringRatio, 0.88, 1.14);
    const lowSpeedLockRad = this.profile.maxSteerDeg * DEG2RAD * rackScale;

    // Physics-grounded Lateral-G + Pacejka optimal front slip envelope:
    // Matched to each vehicle's tire mu + Venturi ground-effect downforce so Left/Right steering
    // engages ~90% peak front lateral force immediately across all speeds (0–400 km/h) without spinout snap.
    const aeroDownforceAccel =
      ((this.downforceCoeff * 2.15 + this.massKg * 0.0014) * speedMs * speedMs) /
      Math.max(400, this.massKg);
    const ayGripPhys =
      (this.baseTireMu * WEIGHT_GRAVITY + aeroDownforceAccel) *
      this.feelConfig.speedSteerAuthority *
      1.34;
    const ayCap = clamp(ayGripPhys, 18.0, 56.0);
    const highSpeedTaper = 1.0 - 0.10 * smoothstep(55, 102, speedMs);
    const alphaOpt = 0.094 * this.feelConfig.speedSteerAuthority * highSpeedTaper;
    const highSpeedRackScale = 1.0 + (rackScale - 1.0) * 0.45;
    const envRadRaw =
      (Math.atan((ayCap * this.wheelbase) / (speedMs * speedMs + 14.0)) + alphaOpt) *
      highSpeedRackScale;
    const envRad = Math.max(envRadRaw, 6.2 * DEG2RAD * highSpeedRackScale);

    const baseMaxRad = Math.min(lowSpeedLockRad, envRad);

    // Open up real-world drift lock (25°–32°) when counter-steering a slide or pulling handbrake
    const betaAbsDeg = Math.abs(betaRad) * RAD2DEG;
    const driftLockCeiling = clamp(lowSpeedLockRad * 0.92, 24 * DEG2RAD, 32 * DEG2RAD);

    let driftLockBlend = 0;
    if (betaAbsDeg > 7.5 && steerFiltered * betaRad > 0.01) {
      // Driver is actively steering toward the velocity vector (counter-steering!)
      const csAlignment = smoothstep(0.02, 0.28, Math.abs(steerFiltered));
      driftLockBlend = Math.max(driftLockBlend, smoothstep(7.5, 22.0, betaAbsDeg) * csAlignment);
    }
    if (handbrakeAmount > 0.12) {
      // Handbrake turn-in / low-to-medium speed drift & donut authority
      const hbSpeedFactor = 1.0 - 0.42 * smoothstep(28, 66, speedMs);
      driftLockBlend = Math.max(
        driftLockBlend,
        smoothstep(0.12, 0.65, handbrakeAmount) * hbSpeedFactor
      );
    }

    return baseMaxRad + (driftLockCeiling - baseMaxRad) * clamp(driftLockBlend, 0, 1);
  }

  public step(
    dt: number,
    input: ControlInput,
    canDrive: boolean,
    drafting: boolean,
    queryTrack: (s: number, d: number) => TrackFrameQuery
  ): VehicleStepOutput {
    const safeDt = Math.max(0.001, Math.min(0.05, dt));
    this.simTime += safeDt;

    const feel = this.feelConfig;
    const rawThrottle = canDrive ? clamp(input.throttle, 0, 1) : 0;
    const rawBrake = canDrive ? clamp(input.brake, 0, 1) : 0;
    const steerInput = canDrive ? clamp(input.steer, -1, 1) : 0;
    const handbrake = canDrive && Boolean(input.handbrake);
    this.steerInputRaw = steerInput;

    // Auto-release Neutral if race started without explicit releaseLaunch() call
    if (canDrive && this.launchRevActive) {
      this.launchRevActive = false;
      if (this.gear === 0) this.gear = 1;
    } else if (canDrive && this.gear === 0) {
      this.gear = 1;
    }

    this.liftOffCooldown = Math.max(0, this.liftOffCooldown - safeDt);
    let justLiftedThrottle = false;
    if (
      canDrive &&
      this.prevRawThrottle > 0.55 &&
      rawThrottle < 0.2 &&
      (this.rpmNorm > 0.55 || this.turboBoost > 0.42) &&
      this.liftOffCooldown <= 0
    ) {
      justLiftedThrottle = true;
      this.liftOffCooldown = 0.26;
    }
    this.prevRawThrottle = rawThrottle;

    if (this.launchTimer > 0) {
      this.launchTimer = Math.max(0, this.launchTimer - safeDt);
      if (this.launchTimer === 0) {
        this.launchStatus = 'none';
        this.launchBogSeverity = 0;
      }
    }
    this.externalImpulseTimer = Math.max(0, this.externalImpulseTimer - safeDt);
    this.wallReleaseTimer = Math.max(0, this.wallReleaseTimer - safeDt);

    const frame = queryTrack(this.s, this.d);
    const isBoosting = canDrive && frame.isBoost && frame.surface !== 'gap';
    const justHitBoost = isBoosting && !this.wasBoosting;
    this.wasBoosting = isBoosting;

    // Nitro consumption & drift/draft recharge
    const useNitro = canDrive && input.nitro && this.nitro > 4;
    if (useNitro) {
      this.nitro = Math.max(0, this.nitro - safeDt * 26);
    } else {
      const speedStart = Math.hypot(this.vx, this.vy);
      const betaAbs = Math.abs(Math.atan2(this.vy, Math.max(2.5, Math.abs(this.vx))));
      const driftBonus =
        speedStart > 4 && (betaAbs > 0.16 || (handbrake && speedStart > 3)) ? 16 : 0;
      const regen = (drafting ? 16 : 6.2) + driftBonus;
      this.nitro = Math.min(this.stats.physNitroCap, this.nitro + safeDt * regen);
    }

    const centerSurface: SurfaceType = this.isAirborne ? 'gap' : frame.surface;
    const centerSpec = SURFACE_SPECS[centerSurface] ?? SURFACE_SPECS.asphalt;

    // Query per-wheel track surfaces for split-mu shoulders, kerbs, bumps & tire marks
    const cosHPre = Math.cos(this.psi);
    const sinHPre = Math.sin(this.psi);
    let anyWheelOnKerb = Boolean(frame.onKerb) && !this.isAirborne && frame.surface !== 'gap';
    let looseWheelCount = 0;
    let dryAsphaltWheelCount = 0;
    let groundedWheelCount = 0;

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const localFwd = -w.localOffset.z;
      const localRight = w.localOffset.x;
      const wheelS = this.wrapOrClampS(this.s + localFwd * cosHPre - localRight * sinHPre);
      const wheelD = this.d + localFwd * sinHPre + localRight * cosHPre;
      const wf = queryTrack(wheelS, wheelD);

      const wHalfW = wf.width * 0.5;
      const wAbsD = Math.abs(wheelD);
      let wSurf: SurfaceType = wf.surface;
      if (
        (wSurf === 'asphalt' || wSurf === 'wet_asphalt') &&
        wf.shoulderWidth > 0 &&
        wAbsD > wHalfW - 0.1
      ) {
        wSurf = 'dirt';
      }
      if (!this.isAirborne && wf.surface !== 'gap') {
        if (
          Boolean(wf.onKerb) ||
          (wf.shoulderWidth > 0 &&
            Math.abs(wf.curvature) > 0.0020 &&
            wAbsD >= wHalfW - 0.85 &&
            wAbsD <= wHalfW + 1.05)
        ) {
          anyWheelOnKerb = true;
        }
        if (wSurf === 'dirt' || wSurf === 'gravel' || wSurf === 'sand') {
          looseWheelCount++;
        } else if (wSurf === 'asphalt' || wSurf === 'skyway' || wSurf === 'orange_ramp') {
          dryAsphaltWheelCount++;
        }
      }
      this.wSurfaceCache[i] = wSurf;
      this.wPrevBumpY[i] = this.wBumpY[i];
      this.wBumpY[i] = wf.roadBumpY;
      const isGrnd = !this.isAirborne && wSurf !== 'gap';
      this.wGroundedCache[i] = isGrnd ? 1 : 0;
      if (isGrnd) groundedWheelCount++;
      const nLen = Math.hypot(wf.up.x, wf.up.y, wf.up.z) || 1;
      this.wNormalX[i] = wf.up.x / nLen;
      this.wNormalY[i] = wf.up.y / nLen;
      this.wNormalZ[i] = wf.up.z / nLen;
    }

    // 360° Donut command detection: holding Handbrake + Throttle > 0.55 + Full Steer > 0.7 at < 34 m/s
    const speedMagStart = Math.hypot(this.vx, this.vy);
    const isDonutCommand =
      canDrive &&
      !this.isAirborne &&
      handbrake &&
      rawThrottle > 0.55 &&
      Math.abs(steerInput) > 0.70 &&
      (speedMagStart < 34.0 || this.donutHoldTime > 0.12);
    if (isDonutCommand) {
      this.donutHoldTime = Math.min(2.2, this.donutHoldTime + safeDt);
    } else {
      this.donutHoldTime = Math.max(0, this.donutHoldTime - safeDt * 4.8);
    }
    const donutDelayBlend = smoothstep(14, 26, speedMagStart);
    const donutRampStart = 0.24 * donutDelayBlend;
    const donutRampEnd = 0.18 + 0.38 * donutDelayBlend;
    const donutIntensity = isDonutCommand
      ? smoothstep(donutRampStart, donutRampEnd, this.donutHoldTime) *
        (1.0 - smoothstep(33, 39, speedMagStart))
      : 0;

    // Gearbox & engine RPM coupling (supports Automatic + full Manual paddle shifting)
    this.shiftCooldown = Math.max(0, this.shiftCooldown - safeDt);
    this.shiftTimer = Math.max(0, this.shiftTimer - safeDt);
    let justShiftedUp = this.pendingManualShiftUp;
    let justShiftedDown = this.pendingManualShiftDown;
    this.pendingManualShiftUp = false;
    this.pendingManualShiftDown = false;

    const rpmSpan = Math.max(100, this.redlineRpm - this.idleRpm);
    const isTurbo =
      this.aspiration === 'turbo' ||
      this.aspiration === 'biturbo' ||
      this.aspiration === 'quad_turbo';

    if (!canDrive) {
      if (!this.launchRevActive) {
        this.rpm += (this.idleRpm - this.rpm) * (1 - Math.exp(-8.0 * safeDt));
        this.rpmNorm = clamp((this.rpm - this.idleRpm) / rpmSpan, 0, 1);
        this.turboBoost = moveToward(this.turboBoost, 0, safeDt * 5.0);
      }
    } else if (this.autoTransmission) {
      if (this.gear === -1) {
        if (rawThrottle > 0.15 && this.vx >= -2.2) {
          this.gear = 1;
          this.shiftTimer = 0;
          this.shiftCooldown = 0.10;
        }
      } else if (this.vx <= 0.22 && Math.abs(this.vy) < 0.7 && rawBrake > 0.25 && rawThrottle < 0.1) {
        this.gear = -1;
        this.shiftTimer = 0;
        this.shiftCooldown = 0.10;
      }
    }

    const activeRatioPre =
      this.gear === -1
        ? REVERSE_RATIO
        : this.gearRatios[clamp(this.gear - 1, 0, this.gearRatios.length - 1)];

    if (canDrive) {
      const wheelRpm = (Math.abs(this.vx) / (Math.PI * 2 * WHEEL_RADIUS_REAR)) * 60;
      const coupledRpm = wheelRpm * activeRatioPre * this.finalDrive;
      const isWheelspinLaunch = this.launchStatus === 'wheelspin' && this.launchTimer > 0;
      const clutchCeiling = this.idleRpm + rpmSpan * (isWheelspinLaunch || isDonutCommand ? 0.78 : 0.46);
      const clutchSlipRpm =
        this.gear !== 0 && rawThrottle > 0.05 && (Math.abs(this.vx) < 15 || isDonutCommand)
          ? this.idleRpm + (clutchCeiling - this.idleRpm) * rawThrottle
          : this.idleRpm;
      const bogRpmCap =
        this.launchStatus === 'bog' && this.launchTimer > 0
          ? this.idleRpm +
            rpmSpan * (0.42 + 0.58 * (1 - this.launchBogSeverity * (this.launchTimer / 1.0)))
          : this.redlineRpm * 1.025;
      const targetRpm = clamp(
        Math.max(this.idleRpm, coupledRpm, clutchSlipRpm),
        this.idleRpm,
        Math.max(this.idleRpm + 600, bogRpmCap)
      );
      const rpmFollowRate = this.shiftTimer > 0 ? 12.5 : 18.0;
      this.rpm += (targetRpm - this.rpm) * (1 - Math.exp(-rpmFollowRate * safeDt));
      this.rpmNorm = clamp((this.rpm - this.idleRpm) / rpmSpan, 0, 1);

      // Aspiration-aware boost state (NA / EV stay at 0 so BOV never misfires)
      if (isTurbo) {
        const targetBoost =
          this.shiftTimer > 0
            ? this.turboBoost * 0.68
            : rawThrottle * smoothstep(0.14, 0.52, this.rpmNorm) * (this.gear === -1 ? 0.65 : 1.0);
        const boostRate = targetBoost > this.turboBoost ? 5.0 : 7.0;
        this.turboBoost = moveToward(this.turboBoost, targetBoost, safeDt * boostRate);
      } else if (this.aspiration === 'supercharged') {
        const scTarget = rawThrottle * (0.10 + 0.22 * this.rpmNorm);
        this.turboBoost = moveToward(this.turboBoost, scTarget, safeDt * 9.0);
      } else {
        this.turboBoost = 0;
      }

      // Automatic upshift & ratio-aware rev-matched downshift (disabled in Manual mode)
      if (this.autoTransmission && this.gear >= 1 && this.shiftCooldown <= 0 && !this.isAirborne) {
        const curRatio = this.gearRatios[this.gear - 1];
        if (
          this.rpmNorm >= 0.935 &&
          this.gear < this.gearRatios.length &&
          this.vx > 6.5 &&
          rawThrottle > 0.1
        ) {
          this.gear++;
          this.shiftTimer = this.shiftDurationSec;
          this.shiftCooldown = 0.22;
          if (isTurbo) this.turboBoost *= 0.74;
          justShiftedUp = true;
        } else if (this.gear > 1) {
          const lowerRatio = this.gearRatios[this.gear - 2];
          const projectedLowerRpm = wheelRpm * lowerRatio * this.finalDrive;
          const projectedNorm = (projectedLowerRpm - this.idleRpm) / rpmSpan;
          const downshiftCeiling = rawThrottle > 0.65 ? 0.74 : 0.62;
          if (this.rpmNorm <= 0.48 && projectedNorm <= downshiftCeiling) {
            this.gear--;
            this.shiftTimer = this.shiftDurationSec * 0.65;
            this.shiftCooldown = 0.22;
            const blipRpm = Math.max(
              projectedLowerRpm,
              this.rpm * (lowerRatio / Math.max(0.2, curRatio))
            );
            this.rpm = clamp(blipRpm, this.idleRpm, this.redlineRpm * 0.95);
            this.rpmNorm = clamp((this.rpm - this.idleRpm) / rpmSpan, 0, 1);
            justShiftedDown = true;
          }
        }
      }
    }

    // Extra boost pad / nitro propulsion
    let extraPropulsionN = 0;
    if (isBoosting) extraPropulsionN += this.massKg * 19.5;
    if (useNitro) extraPropulsionN += this.massKg * (this.stats.physNitroBoost * 0.44);

    let softTopSpeed = this.stats.physTopSpeedMs;
    if (isBoosting) softTopSpeed += 25;
    if (useNitro) softTopSpeed += 17;
    if (drafting) softTopSpeed += 9;
    if (frame.isLoop) softTopSpeed = Math.max(softTopSpeed, 86);

    // -----------------------------------------------------------------------
    // Deterministic 480Hz substep rigid-body + 4-wheel Pacejka + differential + ESC solver
    // Ensures trajectory invariance across 30, 60, and 120 FPS!
    // -----------------------------------------------------------------------
    const substeps = clamp(Math.round(safeDt * 480), 4, 24);
    const subDt = safeDt / substeps;

    const staticWeight = this.massKg * WEIGHT_GRAVITY;
    const frontCornerMass = this.massKg * this.frontWeightFrac * 0.5;
    const rearCornerMass = this.massKg * (1 - this.frontWeightFrac) * 0.5;
    const minWheelFz = staticWeight * 0.04;
    const maxWheelFz = staticWeight * 2.85;
    const groundedFrac = groundedWheelCount * 0.25;

    const isPerfectLaunch = this.launchStatus === 'perfect' && this.launchTimer > 0;
    const isWheelspinLaunch = this.launchStatus === 'wheelspin' && this.launchTimer > 0;
    const isBogLaunch = this.launchStatus === 'bog' && this.launchTimer > 0;

    const shiftTorqueScale =
      this.shiftTimer > 0 ? (this.profile.gearboxType === 'direct_ev' ? 0.78 : 0.20) : 1.0;
    const turboTorqueMult = isTurbo ? 0.86 + 0.18 * this.turboBoost : 1.0;
    const launchTorqueMult = isPerfectLaunch
      ? 1.12
      : isBogLaunch
      ? Math.max(0.28, 1.0 - 0.72 * this.launchBogSeverity * clamp(this.launchTimer / 0.85, 0, 1))
      : 1.0;

    const activeRatio =
      this.gear === -1
        ? REVERSE_RATIO
        : this.gearRatios[clamp(this.gear - 1, 0, this.gearRatios.length - 1)];

    // Rev-limiter cut when hitting redline in Manual mode (or top gear)
    const wheelRpmNow = (Math.abs(this.vx) / (Math.PI * 2 * WHEEL_RADIUS_REAR)) * 60;
    const coupledRpmNow = wheelRpmNow * activeRatio * this.finalDrive;
    const revLimiterScale =
      this.gear >= 1 && coupledRpmNow > this.redlineRpm * 0.985
        ? clamp(1.0 - (coupledRpmNow - this.redlineRpm * 0.985) / (this.redlineRpm * 0.03), 0.0, 1.0)
        : 1.0;

    const effectiveEngineTorque =
      this.peakEngineTorqueNm *
      evaluateTorqueCurve(this.torqueShape, this.rpmNorm) *
      shiftTorqueScale *
      turboTorqueMult *
      launchTorqueMult *
      revLimiterScale *
      (drafting ? 1.15 : 1.0);

    // Impact accumulators across substeps
    let impactIntensity = this.pendingImpactIntensity;
    let impactSide = this.pendingImpactSide;
    this.pendingImpactIntensity = 0;
    this.pendingImpactSide = 0;

    let anyAbsActive = false;
    let anyTcsActive = false;
    let anyEscActive = false;
    let isBraking = false;
    let isReversing = false;
    let lastLongAccel = this.longAccelSmoothed;
    let lastLatAccel = this.latAccelSmoothed;
    let lastBrakeForceTotalUsed = 0;
    let maxSuspVelPeak = 0;

    const absPulseFreq = 15.0;
    const absWave = Math.sin(this.simTime * Math.PI * 2 * absPulseFreq);
    const absFactor = 0.89 + 0.06 * absWave;

    const curCurvature = frame.curvature;
    const railD = frame.inTunnel
      ? Math.max(this.carHalfW + 0.10, frame.width * 0.5 - 0.14)
      : Math.max(
          this.carHalfW + 0.25,
          frame.width * 0.5 + (frame.shoulderWidth > 0 ? frame.shoulderWidth * 0.65 : 0) - 0.16
        );

    const wDriveReqScratch = [0, 0, 0, 0];

    for (let stepIdx = 0; stepIdx < substeps; stepIdx++) {
      // 1) dt-independent pedal & steering bandwidth filtering per substep
      this.pedalThrottle = moveToward(
        this.pedalThrottle,
        rawThrottle,
        subDt * (rawThrottle > this.pedalThrottle ? 16.0 : 28.0)
      );
      this.pedalBrake = moveToward(
        this.pedalBrake,
        rawBrake,
        subDt * (rawBrake > this.pedalBrake ? 16.0 : 24.0)
      );
      this.handbrakeLerp = moveToward(
        this.handbrakeLerp,
        handbrake ? 1 : 0,
        subDt * (handbrake ? 16.5 : 10.5)
      );

      const isZeroSteer = Math.abs(steerInput) < 0.02;
      const isReversingSteerDir =
        !isZeroSteer &&
        Math.abs(this.smoothSteer) > 0.05 &&
        Math.sign(steerInput) !== Math.sign(this.smoothSteer);
      const isReturningToCenter =
        isZeroSteer ||
        isReversingSteerDir ||
        (Math.sign(steerInput) === Math.sign(this.smoothSteer) &&
          Math.abs(steerInput) < Math.abs(this.smoothSteer));
      const baseHz = isReturningToCenter
        ? feel.steerReturnHz * (isZeroSteer ? 1.28 : isReversingSteerDir ? 1.20 : 1.08)
        : feel.steerRiseHz;
      const steerHz = baseHz * this.steerResponseFactor;
      const expAlpha = 1 - Math.exp(-steerHz * subDt);
      const nextSteerExp = this.smoothSteer + (steerInput - this.smoothSteer) * expAlpha;
      // Direct electric/hydraulic power-steering rack slew ceiling (zero sluggish lag, zero step-shock)
      const maxRackSlew = (1.60 * steerHz + 9.5) * subDt;
      this.smoothSteer = moveToward(this.smoothSteer, nextSteerExp, maxRackSlew);
      if (isZeroSteer && Math.abs(this.smoothSteer) < 0.004) {
        this.smoothSteer = 0;
      }

      const speedSub = Math.hypot(this.vx, this.vy);
      const vxAbs = Math.abs(this.vx);
      const betaSub = speedSub > 1.5 ? Math.atan2(this.vy, Math.max(1.5, vxAbs)) : 0;

      const maxWheelRad = this.computeMaxWheelRad(
        speedSub,
        this.smoothSteer,
        betaSub,
        this.handbrakeLerp
      );
      this.lastMaxWheelRad = maxWheelRad;

      const driverWheelRad = this.smoothSteer * maxWheelRad;

      if (!isZeroSteer) {
        this.steerReleaseSettleTimer = 1.05;
      } else if (this.steerReleaseSettleTimer > 0) {
        this.steerReleaseSettleTimer = Math.max(0, this.steerReleaseSettleTimer - subDt);
      }

      // Physical pneumatic + mechanical caster self-aligning effect ONLY during oversteer recovery
      // (releasing wheel or actively counter-steering — NEVER opposes active player turn-in!),
      // plus brief 1.0s driver wrist lane-leveling when releasing digital steering buttons.
      let casterOffsetRad = 0;
      let laneLevelOffsetRad = 0;
      const betaSubDeg = Math.abs(betaSub) * RAD2DEG;
      const isCounterOrNeutral = isZeroSteer || steerInput * betaSub > 0.02;
      if (
        !this.isAirborne &&
        !isDonutCommand &&
        isCounterOrNeutral &&
        this.vx > 3.5 &&
        betaSubDeg > 9.5 &&
        this.handbrakeLerp < 0.5
      ) {
        const betaFront = Math.atan2(this.vy + this.lf * this.yawRate, Math.max(2.5, vxAbs));
        const trailFactor = clamp(this.profile.casterTrailM / 0.044, 0.75, 1.25);
        const assistGain = (this.steerAssistEnabled ? feel.casterCounterAssist : 0.04) * trailFactor;
        const slideBlend = smoothstep(9.5, 24.0, betaSubDeg);
        const casterCap = maxWheelRad * 0.45;
        casterOffsetRad = clamp(
          assistGain * slideBlend * (betaFront - driverWheelRad),
          -casterCap,
          casterCap
        );
      }
      if (
        this.steerAssistEnabled &&
        isZeroSteer &&
        this.steerReleaseSettleTimer > 0 &&
        !this.isAirborne &&
        !isDonutCommand &&
        this.handbrakeLerp < 0.12 &&
        this.vx > 3.5 &&
        betaSubDeg < 11.5 &&
        Math.abs(this.psi) < 0.52
      ) {
        const feelSettle =
          this.feelProfile === 'comfort' ? 1.0 : this.feelProfile === 'sport' ? 0.90 : 0.30;
        const timerFade = smoothstep(0.0, 0.22, this.steerReleaseSettleTimer);
        const slipFade = 1.0 - smoothstep(7.5, 11.5, betaSubDeg);
        const rLevel = clamp(-this.psi * 7.8 * feelSettle * timerFade * slipFade, -1.45, 1.45);
        laneLevelOffsetRad = clamp(
          Math.atan((rLevel * this.wheelbase) / Math.max(5.0, this.vx)),
          -maxWheelRad * 0.98,
          maxWheelRad * 0.98
        );
      }

      const deltaCenter = clamp(driverWheelRad + casterOffsetRad + laneLevelOffsetRad, -0.58, 0.58);
      this.lastFrontWheelRad = deltaCenter;

      // Ackermann front wheel geometry (+ = steered right)
      const tanD = Math.tan(deltaCenter);
      const halfTw = this.frontHalfX;
      const deltaL =
        Math.abs(deltaCenter) > 1e-4
          ? Math.atan((this.wheelbase * tanD) / Math.max(0.35, this.wheelbase + halfTw * tanD))
          : 0;
      const deltaR =
        Math.abs(deltaCenter) > 1e-4
          ? Math.atan((this.wheelbase * tanD) / Math.max(0.35, this.wheelbase - halfTw * tanD))
          : 0;
      this.wSteerRad[0] = deltaL;
      this.wSteerRad[1] = deltaR;
      this.wSteerRad[2] = 0;
      this.wSteerRad[3] = 0;

      // Progressive rear hydraulic handbrake slip release & smooth grip recovery
      let targetHbSlipScale = 1.0;
      if (donutIntensity > 0.01) {
        targetHbSlipScale = 1.0 - 0.76 * donutIntensity; // -> 0.24 for tight 360° burnout rings
      } else if (this.handbrakeLerp > 0.01) {
        targetHbSlipScale = 1.0 - 0.58 * this.handbrakeLerp; // -> 0.42 progressive rear lateral breakaway
      }
      const hbRecoverRate =
        targetHbSlipScale < this.rearHbSlipScale
          ? 9.5
          : this.handbrakeLerp < 0.1 && Math.abs(steerInput) < 0.15
          ? 4.6
          : 3.1;
      this.rearHbSlipScale = moveToward(this.rearHbSlipScale, targetHbSlipScale, subDt * hbRecoverRate);

      // Drive & foot-brake longitudinal force requests
      let rawDriveForceN = 0;
      let rawFootBrakeN = 0;
      let engineCoastDragN = 0;

      if (canDrive && !this.isAirborne) {
        if (this.gear === -1) {
          if (this.pedalBrake > 0.05 || this.vx < -0.25) isReversing = true;
          if (this.pedalBrake > 0.01 && this.vx > -22) {
            const revTorqueForce =
              (-effectiveEngineTorque *
                REVERSE_RATIO *
                this.finalDrive *
                DRIVETRAIN_EFF *
                this.pedalBrake *
                0.92) /
              WHEEL_RADIUS_REAR;
            const revPullFloor =
              -this.massKg * 13.5 * this.pedalBrake * (1 - clamp(Math.abs(this.vx) / 26, 0, 0.62));
            rawDriveForceN = Math.min(revTorqueForce, revPullFloor);
          } else if (this.vx < -0.15) {
            // Releasing Reverse button smoothly slows reverse motion via engine compression
            engineCoastDragN = -this.massKg * 1.45 * smoothstep(0.12, 1.5, Math.abs(this.vx));
          }
          if (this.pedalThrottle > 0 && this.vx < -0.1) {
            rawFootBrakeN = this.brakeForceMaxN * this.pedalThrottle * 1.15;
            isBraking = true;
          }
        } else {
          if (this.pedalThrottle > 0.01) {
            rawDriveForceN =
              (effectiveEngineTorque *
                activeRatio *
                this.finalDrive *
                DRIVETRAIN_EFF *
                this.pedalThrottle) /
              WHEEL_RADIUS_REAR;
          } else if (this.vx > 0.15) {
            // Continuous driven-axle engine compression braking down to rest (preserves FWD lift-off tuck-in!)
            const gearBrakeScale = clamp(activeRatio / 1.85, 0.78, 1.42);
            engineCoastDragN =
              this.massKg *
              (1.15 + 1.45 * this.rpmNorm) *
              gearBrakeScale *
              smoothstep(0.12, 1.6, this.vx);
          }
          if (this.pedalBrake > 0 && this.vx > 0.10) {
            rawFootBrakeN = this.brakeForceMaxN * this.pedalBrake;
            isBraking = true;
          }
        }
        if (handbrake && speedSub > 0.5 && !isDonutCommand) {
          isBraking = true;
        }
      }

      if (this.isAirborne) {
        // Ballistic air drag & subtle mid-air attitude control
        const airSpeed = Math.hypot(this.vx, this.vy);
        const dragA = (this.aeroDragK * airSpeed * airSpeed) / this.massKg;
        if (airSpeed > 0.1) {
          this.vx -= (this.vx / airSpeed) * dragA * subDt;
          this.vy -= (this.vy / airSpeed) * dragA * subDt;
        }
        this.vx += (extraPropulsionN / this.massKg) * subDt;
        this.yawRate += (this.smoothSteer * 0.22 - this.yawRate) * Math.min(1, subDt * 2.4);
        this.psi = this.wrapAnglePi(this.psi + this.yawRate * subDt);

        const cosP = Math.cos(this.psi);
        const sinP = Math.sin(this.psi);
        const vAlong = this.vx * cosP - this.vy * sinP;
        const vAcross = this.vx * sinP + this.vy * cosP;
        this.s = this.wrapOrClampS(this.s + vAlong * subDt);
        this.d += vAcross * subDt;
        this.psi = this.wrapAnglePi(this.psi - vAlong * curCurvature * subDt * 0.25);

        lastLongAccel = 0;
        lastLatAccel = 0;
        for (let i = 0; i < 4; i++) {
          this.wFz[i] = 0;
          this.wFxReq[i] = 0;
          this.wFxAct[i] = 0;
          this.wFyAct[i] = 0;
          this.wFmax[i] = 0;
          this.wFmaxLat[i] = 0;
          this.wGripUtil[i] = 0;
          this.wSlipRatio[i] = 0;
          this.wSlipAngle[i] = 0;
          this.wAbsActive[i] = 0;
          this.wTcsActive[i] = 0;
          this.wLocked[i] = 0;
          this.wSpinning[i] = 0;
        }
      } else {
        const speedSign = this.vx >= 0 ? 1 : -1;
        const isStationaryLocked =
          !isDonutCommand &&
          vxAbs < 0.20 &&
          Math.abs(this.vy) < 0.20 &&
          Math.abs(rawDriveForceN) < 1 &&
          Math.abs(extraPropulsionN) < 1 &&
          this.externalImpulseTimer <= 0;

        if (!canDrive || isStationaryLocked) {
          if (!canDrive) {
            const stopDrag = (this.aeroDragK * vxAbs * vxAbs) / this.massKg + (vxAbs > 0.05 ? 8.5 : 0);
            if (vxAbs <= stopDrag * subDt + 0.05) {
              this.vx = 0;
              this.vy = 0;
              this.yawRate = 0;
            } else {
              this.vx -= stopDrag * speedSign * subDt;
              this.vy *= Math.exp(-10 * subDt);
              this.yawRate *= Math.exp(-10 * subDt);
            }
          } else {
            this.vx = 0;
            this.vy = 0;
            this.yawRate = 0;
          }
          lastLongAccel = 0;
          lastLatAccel = 0;
          for (let i = 0; i < 4; i++) {
            this.wFz[i] = this.wFzStatic[i];
            this.wFxReq[i] = 0;
            this.wFxAct[i] = 0;
            this.wFyAct[i] = 0;
            this.wFmax[i] = this.baseTireMu * centerSpec.grip * this.wFz[i];
            this.wFmaxLat[i] = this.wFmax[i];
            this.wGripUtil[i] = 0;
            this.wSlipRatio[i] = 0;
            this.wSlipAngle[i] = 0;
            this.wAbsActive[i] = 0;
            this.wTcsActive[i] = 0;
            this.wLocked[i] = 0;
            this.wSpinning[i] = 0;
          }
        } else {
          // 2) Dynamic 4-wheel normal loads: static + Venturi ground-effect downforce + pitch + anti-roll lateral transfer
          const downforceN =
            (this.downforceCoeff * 2.15 + this.massKg * 0.0014) * vxAbs * vxAbs +
            (frame.isLoop ? this.massKg * 18 : 0);
          const fzFrontBase =
            staticWeight * this.frontWeightFrac + downforceN * this.aeroFrontBias;
          const fzRearBase =
            staticWeight * (1 - this.frontWeightFrac) + downforceN * (1 - this.aeroFrontBias);

          const dFzLong = (this.massKg * this.longAccelSmoothed * this.cgHeightM) / this.wheelbase;
          const fzFrontAxle = clamp(fzFrontBase - dFzLong, staticWeight * 0.12, staticWeight * 3.10);
          const fzRearAxle = clamp(fzRearBase + dFzLong, staticWeight * 0.12, staticWeight * 3.10);

          // Turning right (latAccelSmoothed > 0) shifts load onto LEFT (outer) tires [0=FL, 2=RL]
          const dFzLat = (this.massKg * this.latAccelSmoothed * this.cgHeightM) / this.trackWidth;
          this.wFz[0] = clamp(fzFrontAxle * 0.5 + dFzLat * this.antiRollFrontBias, minWheelFz, maxWheelFz);
          this.wFz[1] = clamp(fzFrontAxle * 0.5 - dFzLat * this.antiRollFrontBias, minWheelFz, maxWheelFz);
          this.wFz[2] = clamp(fzRearAxle * 0.5 + dFzLat * this.antiRollRearBias, minWheelFz, maxWheelFz);
          this.wFz[3] = clamp(fzRearAxle * 0.5 - dFzLat * this.antiRollRearBias, minWheelFz, maxWheelFz);

          // 3) Desired physical bicycle yaw rate & physics-grounded single-wheel outer-front ESC
          const vChar = 72.0;
          const understeerDenom = 1.0 + ((vxAbs * vxAbs) / (vChar * vChar)) * 0.08;
          const rKin = (this.vx * tanD) / (this.wheelbase * understeerDenom);
          const aeroLatG = downforceN / Math.max(1, this.massKg);
          const rMax =
            ((this.baseTireMu * centerSpec.grip * WEIGHT_GRAVITY + aeroLatG * centerSpec.grip) * 1.15) /
            Math.max(4.0, vxAbs);
          const rDes = clamp(rKin, -rMax, rMax);

          // ESC evaluates oversteer sideslip & yaw-rate excess (disabled when handbrake held)
          let escTargetWheel = -1;
          let escBrakeDemandFrac = 0;
          let escEngineTrim = 1.0;

          if (
            this.escEnabled &&
            this.handbrakeLerp < 0.18 &&
            !isDonutCommand &&
            this.vx > 4.5 &&
            groundedFrac >= 0.5
          ) {
            // Oversteer direction (+1 = nose rotating right / tail sliding left [beta < 0]; -1 = nose left / tail right [beta > 0])
            const oversteerDir =
              Math.abs(betaSub) > 0.03 ? -Math.sign(betaSub) : Math.sign(this.yawRate);
            if (oversteerDir !== 0) {
              const yawOversteerErr = Math.max(0, oversteerDir * (this.yawRate - rDes));
              const slipExcessDeg = Math.max(0, betaSubDeg - feel.escSlipThresholdDeg);
              const yawExcess = Math.max(0, yawOversteerErr - feel.escYawErrorThreshold);

              if (slipExcessDeg > 0 || yawExcess > 0) {
                // Step back smoothly when driver is actively counter-steering & holding a controlled drift inside driftSoftGuardDeg
                const isActivelyCounterDrifting =
                  this.smoothSteer * betaSub > 0.06 &&
                  this.pedalThrottle > 0.18 &&
                  betaSubDeg < feel.driftSoftGuardDeg &&
                  yawOversteerErr < 0.72;
                const driftStepBack = isActivelyCounterDrifting
                  ? this.feelProfile === 'pro'
                    ? 0.0
                    : this.feelProfile === 'sport'
                    ? 0.14
                    : 0.52
                  : 1.0;
                const softGuardUrgency =
                  betaSubDeg > feel.driftSoftGuardDeg
                    ? 1.0 + smoothstep(feel.driftSoftGuardDeg, feel.driftSoftGuardDeg + 16, betaSubDeg) * 0.45
                    : 1.0;

                const rawSeverity = clamp(slipExcessDeg / 14.0 + yawExcess / 0.55, 0, 1.25);
                escBrakeDemandFrac = clamp(
                  rawSeverity * feel.escAuthority * driftStepBack * softGuardUrgency,
                  0,
                  feel.escAuthority
                );

                if (escBrakeDemandFrac > 0.025) {
                  // Outer-front wheel: FL (0) stabilizes right oversteer (+1); FR (1) stabilizes left oversteer (-1)
                  escTargetWheel = oversteerDir > 0 ? 0 : 1;
                  escEngineTrim = clamp(1.0 - escBrakeDemandFrac * 0.48, 0.45, 1.0);
                  anyEscActive = true;
                }
              }
            }
          }

          // 4) Drivetrain center & Left/Right differential torque distribution
          let frontDriveShare = this.awdFrontBias;
          if (this.gear === -1) {
            frontDriveShare =
              this.drivetrain === 'FWD' ? 1.0 : this.drivetrain === 'RWD' ? 0.0 : 0.45;
          } else if (isDonutCommand && donutIntensity > 0.08 && this.drivetrain !== 'FWD') {
            frontDriveShare = 0.0;
          } else if (this.handbrakeLerp > 0.20 && this.drivetrain === 'AWD') {
            // Center diff decouples front axle under handbrake pull for crisp rotation
            frontDriveShare = this.awdFrontBias * (1.0 - smoothstep(0.20, 0.55, this.handbrakeLerp));
          } else if (
            (this.profile.diffType === 'active_awd' || this.profile.diffType === 'ev_vectoring') &&
            this.pedalThrottle > 0.25 &&
            this.vx > 4.0
          ) {
            // Active AWD shifts up to +12% torque forward when rear slip exceeds front slip on corner exit
            const prevFrontSlip =
              (Math.abs(this.wSlipAngle[0]) + Math.abs(this.wSlipAngle[1])) * 0.5;
            const prevRearSlip =
              (Math.abs(this.wSlipAngle[2]) + Math.abs(this.wSlipAngle[3])) * 0.5;
            const rearSlipExcess = Math.max(
              0,
              prevRearSlip - prevFrontSlip + (this.wSpinning[2] || this.wSpinning[3] ? 0.12 : 0)
            );
            frontDriveShare = clamp(
              this.awdFrontBias + 0.12 * smoothstep(0.02, 0.18, rearSlipExcess),
              0,
              0.54
            );
          }
          const rearDriveShare = 1.0 - frontDriveShare;

          const netDriveN = rawDriveForceN * escEngineTrim - engineCoastDragN;
          const frontAxleDriveN = netDriveN * frontDriveShare;
          const rearAxleDriveN = netDriveN * rearDriveShare;

          // Distribute Left/Right per axle according to differential type & locking coefficient
          const distributeAxleDiff = (
            axleDriveN: number,
            idxL: number,
            idxR: number
          ): void => {
            if (Math.abs(axleDriveN) < 0.5) {
              wDriveReqScratch[idxL] = 0;
              wDriveReqScratch[idxR] = 0;
              return;
            }
            const fzL = this.wFz[idxL];
            const fzR = this.wFz[idxR];
            const fzSum = Math.max(10, fzL + fzR);
            const loadBiasL = (fzL - fzR) / fzSum; // + when turning right (left is loaded outer wheel)
            const lockCoeff =
              axleDriveN >= 0 ? this.profile.diffLockAccel : this.profile.diffLockCoast;

            let shareL = 0.5;
            if (this.profile.diffType === 'ev_vectoring' && axleDriveN > 0 && betaSubDeg < 14) {
              // Quad-motor active torque vectoring biases outer wheel at low/mid speed, tapering for calm highway tracking
              const tvSpeedEnv = 1.0 - 0.84 * smoothstep(24.0, 48.0, vxAbs);
              const tvBias = clamp(this.smoothSteer * 0.15 * tvSpeedEnv, -0.15, 0.15);
              shareL = clamp(0.5 + tvBias + loadBiasL * 0.14 * lockCoeff, 0.30, 0.70);
            } else if (
              this.profile.diffType === 'torsen_front' ||
              this.profile.diffType === 'torsen_lsd' ||
              this.profile.diffType === 'active_awd'
            ) {
              // Helical Torsen / active diff biases torque toward higher-load outer tire
              shareL = clamp(0.5 + loadBiasL * 0.24 * lockCoeff, 0.32, 0.68);
            } else if (
              this.profile.diffType === 'clutch_2way' ||
              this.profile.diffType === 'active_e_diff'
            ) {
              // Mechanical 2-way clutch LSD locks L/R wheel speeds:
              // Under power, transfers torque past unloaded inner tire onto outer tire so both break traction together;
              // Under coast, adds stabilizing yaw lock opposing rapid yaw rate.
              const speedDiffFactor = clamp((this.yawRate * this.trackWidth) / Math.max(5.0, vxAbs), -0.35, 0.35);
              if (axleDriveN >= 0) {
                shareL = clamp(0.5 + loadBiasL * 0.44 * lockCoeff - speedDiffFactor * 0.12 * lockCoeff, 0.24, 0.76);
              } else {
                // Coast negative torque: resist yaw by putting more drag on slower inner wheel -> outer gets less negative drag
                shareL = clamp(0.5 + speedDiffFactor * 0.25 * lockCoeff, 0.32, 0.68);
              }
            } else {
              // open_comfort differential: near 50/50 equal torque split
              shareL = clamp(0.5 + loadBiasL * 0.06 * lockCoeff, 0.44, 0.56);
            }

            wDriveReqScratch[idxL] = axleDriveN * shareL;
            wDriveReqScratch[idxR] = axleDriveN * (1.0 - shareL);
          };

          distributeAxleDiff(frontAxleDriveN, 0, 1);
          distributeAxleDiff(rearAxleDriveN, 2, 3);

          // Progressive hydraulic handbrake rear drag (light when throttle pressed so drifts carry momentum!)
          const hbThrottleRelief = 1.0 - 0.68 * smoothstep(0.15, 0.75, this.pedalThrottle);
          const hbBrakeForceTotal =
            isDonutCommand && donutIntensity > 0.12
              ? 0
              : this.brakeForceMaxN * 0.24 * this.handbrakeLerp * hbThrottleRelief;

          // 5) Per-wheel load-sensitive friction, ABS, TCS, Pacejka lateral force & Elliptical Friction Circle
          let sumFxChassis = 0;
          let sumFyChassis = 0;
          let sumMz = 0;
          let stepBrakeUsed = 0;

          const perfectLaunchGrip = isPerfectLaunch ? 1.12 : 1.0;

          for (let i = 0; i < 4; i++) {
            const w = this.wheels[i];
            const wSurf = this.wSurfaceCache[i];
            const surfSpec = SURFACE_SPECS[wSurf] ?? SURFACE_SPECS.asphalt;
            const fz = this.wFz[i];
            const fz0 = Math.max(200, this.wFzStatic[i]);

            // Load-sensitive peak friction coefficient: mu_eff = mu0 * mu_surf * (1 - k_load * (Fz/Fz0 - 1))
            const overload = clamp(fz / fz0 - 1.0, -0.65, 1.45);
            const loadSens = clamp(1.0 - this.profile.loadSensitivityK * overload, 0.84, 1.04);
            const widthScale = w.isFront ? this.frontTireWidthScale : this.rearTireWidthScale;
            const launchMuMod = !w.isFront
              ? isWheelspinLaunch
                ? 0.84
                : perfectLaunchGrip
              : 1.0;

            const muEff = this.baseTireMu * surfSpec.grip * loadSens * widthScale * launchMuMod;
            const fMax = muEff * fz;
            const rearHbLatScale = !w.isFront ? this.rearHbSlipScale : 1.0;
            const fMaxLat = fMax * rearHbLatScale;

            this.wFmax[i] = fMax;
            this.wFmaxLat[i] = fMaxLat;

            let fxDrive = wDriveReqScratch[i];
            const brakeFrac = w.isFront ? this.brakeBiasFront * 0.5 : this.brakeBiasRear * 0.5;
            let wheelBrakeReq = rawFootBrakeN * brakeFrac;

            const isHbRear = !w.isFront && this.handbrakeLerp > 0.05 && vxAbs > 0.4;
            const hbTorqueN = isHbRear ? hbBrakeForceTotal * 0.5 : 0;

            let wheelAbs = 0;
            let wheelTcs = 0;
            let wheelLocked = 0;
            let wheelSpinning = 0;

            // 1) Driver foot-brake ABS modulation vs full hydraulic lockup
            if (wheelBrakeReq > 0.01 && fMax > 10) {
              if (wheelBrakeReq > fMax * 0.93) {
                if (this.absEnabled) {
                  wheelBrakeReq = fMax * absFactor;
                  wheelAbs = 1;
                  anyAbsActive = true;
                } else {
                  // ABS OFF: locked sliding tire drops to ~78% kinetic sliding friction!
                  wheelBrakeReq = fMax * 0.78;
                  wheelLocked = 1;
                }
              }
            }

            // 2) Single-wheel outer-front ESC only adds brake force when unlocked (never releases driver foot brake!)
            if (i === escTargetWheel && !wheelLocked && fMax > 10) {
              const escForceN = fMax * Math.min(0.92, escBrakeDemandFrac);
              if (escForceN > wheelBrakeReq) {
                wheelBrakeReq = escForceN;
              }
            }

            if (wheelBrakeReq > 0.01) {
              stepBrakeUsed += wheelBrakeReq;
            }
            if (hbTorqueN > 0.01) {
              stepBrakeUsed += Math.min(hbTorqueN, fMax);
            }
            if (
              !w.isFront &&
              this.handbrakeLerp > 0.52 &&
              this.pedalThrottle < 0.25 &&
              vxAbs > 2.0 &&
              !(isDonutCommand && donutIntensity > 0.12)
            ) {
              wheelLocked = 1;
            }

            // Wheel velocity in chassis & tire local frames
            const halfX = w.isFront ? this.frontHalfX : this.rearHalfX;
            const xI = w.isLeft ? -halfX : halfX;
            const zI = w.isFront ? this.lf : -this.lr;
            const vLongWheel = this.vx - this.yawRate * xI;
            const vLatWheel = this.vy + this.yawRate * zI;

            const dI = this.wSteerRad[i];
            const cosD = Math.cos(dI);
            const sinD = Math.sin(dI);
            const vTireLong = vLongWheel * cosD + vLatWheel * sinD;
            const vTireLat = -vLongWheel * sinD + vLatWheel * cosD;

            const alpha = Math.atan2(vTireLat, Math.max(1.35, Math.abs(vTireLong)));
            this.wSlipAngle[i] = alpha;

            // Traction Control System (TCS) driven by feel.tcsSlipThreshold & feel.tcsStrength
            const allowRawSpin =
              !this.tcsEnabled ||
              (!w.isFront && (this.handbrakeLerp > 0.22 || isDonutCommand)) ||
              (!w.isFront && isWheelspinLaunch);

            let wheelKappa = 0;
            if (fxDrive > 1.0 && wheelBrakeReq < 1.0 && hbTorqueN < 1.0 && fMax > 10) {
              const rawDriveRatio = fxDrive / fMax;
              // Physical longitudinal slip ratio estimate (~0.11 at peak fMax, rising nonlinearly past peak)
              const rawKappa =
                rawDriveRatio <= 1.0
                  ? 0.11 * rawDriveRatio
                  : 0.11 + (rawDriveRatio - 1.0) * 0.52;

              if (!allowRawSpin) {
                // Cornering-aware TCS (Bosch / Side-Slip Control):
                // On straights, allows ~98% fMax rocket acceleration. During medium/high-speed grip cornering in
                // Comfort & Sport modes, trims excess driven-wheel torque to preserve rear lateral friction-circle
                // stability (while Pro mode & low-gear hairpins retain authentic RWD power-oversteer!).
                const steerDemand = clamp(Math.abs(deltaCenter) / Math.max(0.04, maxWheelRad), 0, 1);
                const latSlideDemand = smoothstep(2.2, 8.5, betaSubDeg);
                const cornerDemand = Math.max(steerDemand * 0.85, latSlideDemand);
                const speedCornerBlend =
                  this.feelProfile === 'comfort'
                    ? smoothstep(8.0, 18.0, vxAbs)
                    : this.feelProfile === 'sport'
                    ? smoothstep(17.0, 27.0, vxAbs)
                    : 0.15 * smoothstep(28.0, 42.0, vxAbs);
                const cornerDriveCeiling =
                  1.0 -
                  (this.feelProfile === 'comfort' ? 0.44 : this.feelProfile === 'sport' ? 0.36 : 0.10) *
                    cornerDemand *
                    speedCornerBlend;

                if (rawDriveRatio > cornerDriveCeiling) {
                  fxDrive = fMax * cornerDriveCeiling;
                  wheelTcs = 1;
                  anyTcsActive = true;
                }

                const postCornerRatio = fxDrive / fMax;
                const postCornerKappa =
                  postCornerRatio <= 1.0
                    ? 0.11 * postCornerRatio
                    : 0.11 + (postCornerRatio - 1.0) * 0.52;

                if (postCornerKappa > feel.tcsSlipThreshold) {
                  const highSpeedGuard =
                    vxAbs > 26.0 && betaSubDeg < 10.5 ? Math.max(feel.tcsStrength, 0.82) : feel.tcsStrength;
                  const targetKappa =
                    postCornerKappa - (postCornerKappa - feel.tcsSlipThreshold) * highSpeedGuard;
                  const allowedDriveRatio =
                    targetKappa <= 0.11
                      ? targetKappa / 0.11
                      : 1.0 + (targetKappa - 0.11) / 0.52;
                  fxDrive = Math.min(fxDrive, fMax * Math.max(cornerDriveCeiling, allowedDriveRatio));
                  wheelTcs = 1;
                  anyTcsActive = true;
                }
              }

              const postDriveRatio = fxDrive / fMax;
              wheelKappa =
                postDriveRatio <= 1.0
                  ? 0.11 * postDriveRatio
                  : clamp(0.11 + (postDriveRatio - 1.0) * 0.55, 0.11, 1.0);
              if (postDriveRatio > 1.06) {
                wheelSpinning = 1;
              }
            }

            if (isWheelspinLaunch && !w.isFront && this.pedalThrottle > 0.25 && vxAbs < 24) {
              wheelSpinning = 1;
              wheelKappa = Math.max(wheelKappa, 0.58);
            }
            if (isDonutCommand && donutIntensity > 0.1 && !w.isFront) {
              wheelSpinning = 1;
              wheelLocked = 0;
              wheelKappa = Math.max(wheelKappa, 0.65 * donutIntensity + 0.25);
            }

            const brakeSigned = vxAbs > 0.06 ? (wheelBrakeReq + hbTorqueN) * speedSign : 0;
            const fxReq = fxDrive - brakeSigned;

            if (wheelLocked) {
              wheelKappa = -clamp(0.82 + 0.18 * Math.max(this.pedalBrake, this.handbrakeLerp), 0.75, 1.0);
            } else if (wheelAbs && speedSub > 2.5) {
              wheelKappa = -clamp(0.13 * absFactor, 0.09, 0.19);
            } else if (brakeSigned > 1.0 && fMax > 10 && fxDrive <= 1.0) {
              wheelKappa = -clamp(0.11 * (Math.abs(brakeSigned) / fMax), 0.0, 0.15);
            }

            this.wFxReq[i] = wDriveReqScratch[i] - brakeSigned;
            this.wSlipRatio[i] = wheelKappa;
            this.wAbsActive[i] = wheelAbs;
            this.wTcsActive[i] = wheelTcs;
            this.wLocked[i] = wheelLocked;
            this.wSpinning[i] = wheelSpinning;

            // Per-vehicle & per-surface Pacejka lateral demand
            const baseB = w.isFront
              ? this.profile.corneringStiffnessFront
              : this.profile.corneringStiffnessRear;
            const pB = baseB * surfSpec.bScale;
            const pC = this.profile.pacejkaShapeC * surfSpec.cScale;

            let fxAct = 0;
            let fyAct = 0;
            let rawGripUtil = 0;

            if (fMax > 1.0) {
              if (wheelLocked && !(isDonutCommand && !w.isFront)) {
                // Locked skidding wheel: isotropic kinetic sliding friction strictly opposing contact-patch slide vector!
                // Naturally causes loss of front steering directional authority when ABS is OFF!
                const vSlideMag = Math.max(0.35, Math.hypot(vTireLong, vTireLat));
                const slideF = fMax * 0.78;
                fxAct = -slideF * (vTireLong / vSlideMag);
                fyAct = -slideF * (vTireLat / vSlideMag);
                rawGripUtil = 1.18;
              } else {
                const fyPure = -fMaxLat * pacejka(alpha, pB, pC, 1.0);
                const uxRaw = fxReq / fMax;
                const uyRaw = fMaxLat > 1.0 ? fyPure / fMaxLat : 0;
                rawGripUtil = Math.hypot(uxRaw, uyRaw);

                // Elliptical combined-slip tire friction circle:
                // - In low-gear corners with heavy longitudinal saturation (|uxRaw| > 1.0), wheelspin physically reduces lateral force (RWD power oversteer & FWD throttle understeer!)
                // - At high speed (>32 m/s) below wheelspin stall, radial carcass combined-slip coupling retains reliable rear lateral stability.
                const spinOvershoot = Math.max(0, Math.abs(uxRaw) - 1.0);
                const highSpeedGripRetention =
                  fxReq > 0 && spinOvershoot < 0.05 && betaSubDeg < 10.0
                    ? 0.70 + 0.22 * (1.0 - smoothstep(18.0, 38.0, vxAbs))
                    : 0.94;

                const uxClamped = clamp(uxRaw, -1.0, 1.0);
                const uxForLat = clamp(uxClamped * highSpeedGripRetention, -0.96, 0.96);
                const spinDropGain = !w.isFront ? 1.62 : 1.18;
                const spinLatPenalty =
                  spinOvershoot > 0 ? 1.0 / (1.0 + spinDropGain * spinOvershoot) : 1.0;
                const latEllipseCap =
                  fMaxLat * Math.sqrt(Math.max(0.05, 1.0 - uxForLat * uxForLat)) * spinLatPenalty;

                fyAct = clamp(fyPure * spinLatPenalty, -latEllipseCap, latEllipseCap);

                // Bound longitudinal force on the friction ellipse while preserving drift drive momentum
                const uyUsed = fMaxLat > 1.0 ? clamp(fyAct / fMaxLat, -0.98, 0.98) : 0;
                const longEllipseCap =
                  fMax * Math.sqrt(Math.max(0.18, 1.0 - 0.62 * uyUsed * uyUsed));
                fxAct = clamp(fxReq, -fMax, Math.max(longEllipseCap, fxReq > 0 && betaSubDeg > 12 ? fMax * 0.78 : longEllipseCap));
              }
            }

            this.wFxAct[i] = fxAct;
            this.wFyAct[i] = fyAct;
            this.wGripUtil[i] = clamp(rawGripUtil, 0, 1.3);

            // Transform tire forces back to chassis frame
            const fxChassis = fxAct * cosD - fyAct * sinD;
            const fyChassis = fxAct * sinD + fyAct * cosD;

            sumFxChassis += fxChassis;
            sumFyChassis += fyChassis;
            sumMz += zI * fyChassis - xI * fxChassis;
          }

          // 6) Aerodynamic drag, surface rolling resistance & natural off-pedal driveline coast-to-stop
          const aeroDragN = this.aeroDragK * vxAbs * vxAbs * speedSign;
          const rollingResN = vxAbs < 0.05 ? 0 : centerSpec.rollRes * staticWeight * speedSign;
          let coastChassisDragN = 0;
          if (canDrive && !isDonutCommand && this.pedalThrottle < 0.02 && this.pedalBrake < 0.02 && vxAbs > 0.04) {
            const coastDecelMps2 = this.gear === -1 ? 2.25 : 2.15;
            coastChassisDragN =
              this.massKg *
              coastDecelMps2 *
              centerSpec.grip *
              groundedFrac *
              smoothstep(0.04, 0.48, vxAbs) *
              speedSign;
          }

          // Banked highway superelevation gravity projection (0 on straights, up to ~7.5° camber on tight curves)
          const bankSin = clamp(curCurvature * 22.0, -0.13, 0.13);
          const bankLateralN =
            this.massKg * WEIGHT_GRAVITY * bankSin * Math.cos(this.psi) * groundedFrac;

          let netFx = sumFxChassis + extraPropulsionN - aeroDragN - rollingResN - coastChassisDragN;
          let netFy = sumFyChassis + bankLateralN;

          // Keep instant reverse escape responsive on off-road shoulders
          if (this.gear === -1 && this.pedalBrake > 0.2 && this.vx > -14) {
            const minRevForce =
              -this.massKg * 12.4 * this.pedalBrake * (1 - clamp(Math.abs(this.vx) / 22, 0, 0.55));
            if (netFx > minRevForce) netFx = minRevForce;
          }

          // Keep sustained 360° donuts pivoting cleanly in tight smoky rings
          let mzExtra = 0;
          if (isDonutCommand && donutIntensity > 0.08) {
            const donutTargetSpeed = 7.4;
            if (this.donutHoldTime > 0.34 && speedSub > donutTargetSpeed + 1.0) {
              const bleed = (speedSub - donutTargetSpeed) * 2.1 * this.massKg;
              netFx -= (this.vx / speedSub) * bleed;
              netFy -= (this.vy / speedSub) * bleed;
            }
            if (this.vx < 5.6) {
              netFx += (5.6 - this.vx) * 2.7 * this.massKg * donutIntensity;
            }
            const steerSign = Math.sign(this.smoothSteer || steerInput || 1);
            const inertiaScale = this.yawInertia / 2200;
            const donutTorque =
              steerSign * (8800 + this.pedalThrottle * 5200) * donutIntensity * inertiaScale;
            const donutDamp = (3400 + vxAbs * 22) * this.yawRate * inertiaScale;
            mzExtra += donutTorque - donutDamp;
          } else if (this.vx < -0.5) {
            // Reverse yaw stability: prevent backward shopping-cart whip so post-crash reversing is effortless
            const dSideRev = this.d >= 0 ? 1 : -1;
            const nearWallEscaping =
              (this.wallReleaseTimer > 0 || Math.abs(this.d) > frame.width * 0.16) &&
              steerInput * (this.wallReleaseTimer > 0 ? this.lastWallSide : dSideRev) < 0 &&
              Math.sin(this.psi) * (this.wallReleaseTimer > 0 ? this.lastWallSide : dSideRev) > -0.15;
            const inertiaScale = this.yawInertia / 2200;
            if (nearWallEscaping) {
              const escSide = this.wallReleaseTimer > 0 ? this.lastWallSide : dSideRev;
              const targetYaw = -escSide * 0.75 * clamp(Math.abs(this.smoothSteer), 0.3, 1.0);
              mzExtra += (targetYaw - this.yawRate) * 7400 * inertiaScale;
            } else {
              const desiredRevYaw = clamp((this.vx / this.wheelbase) * tanD * 0.65, -1.6, 1.6);
              mzExtra += (desiredRevYaw - this.yawRate) * 6500 * inertiaScale;
            }
            netFy -= this.vy * this.massKg * 3.2;
          } else if (this.vx > 1.5) {
            // 7) Natural Tire Carcass Relaxation & Aerodynamic Yaw-Error Damping (zeta ~ 0.90..0.95 for crisp smooth tracking)
            // Scales strictly with yawInertia, grounded rolling wheels & surface friction; locked skidding front tires have rDes = 0!
            const frontRollingFrac = 1.0 - 0.5 * (this.wLocked[0] + this.wLocked[1]);
            const allRollingFrac =
              1.0 - 0.25 * (this.wLocked[0] + this.wLocked[1] + this.wLocked[2] + this.wLocked[3]);
            const intentionalDriftBlend = Math.max(
              smoothstep(0.15, 0.55, this.handbrakeLerp),
              this.pedalThrottle > 0.22 ? smoothstep(13.0, 26.0, betaSubDeg) * 0.68 : 0
            );
            const yawDampRate =
              (2.95 + 0.052 * vxAbs) *
              centerSpec.grip *
              groundedFrac *
              (0.18 + 0.82 * allRollingFrac) *
              (1.0 - 0.58 * intentionalDriftBlend);
            mzExtra -= this.yawInertia * yawDampRate * (this.yawRate - rDes * frontRollingFrac);

            // Progressive handbrake flick initiation moment (proportional to rear brake slip & steer)
            if (this.handbrakeLerp > 0.28 && Math.abs(deltaCenter) > 0.035 && betaSubDeg < 26) {
              const flickScale = (this.yawInertia / 2200) * (1.0 - betaSubDeg / 26);
              mzExtra +=
                Math.sign(deltaCenter) *
                (1850 + vxAbs * 30) *
                this.handbrakeLerp *
                flickScale;
            }
          } else {
            mzExtra -= this.yawInertia * 2.2 * this.yawRate;
          }

          // 8) Rigid-body Euler integration in rotating chassis frame (including Coriolis terms!)
          const ax = netFx / this.massKg + this.vy * this.yawRate;
          const ay = netFy / this.massKg - this.vx * this.yawRate;
          const alphaYaw = (sumMz + mzExtra) / this.yawInertia;

          const prevVx = this.vx;
          const vxNext = this.vx + ax * subDt;
          const vyDyn = this.vy + ay * subDt;
          const yawDyn = this.yawRate + alphaYaw * subDt;

          // Low-speed Ackermann kinematic bicycle (< 6.5 m/s) -> full 4-wheel dynamic Pacejka solver
          const frontRollingKin = 1.0 - 0.5 * (this.wLocked[0] + this.wLocked[1]);
          const dynBlend =
            (isDonutCommand && donutIntensity > 0.06) || frontRollingKin < 0.5
              ? 1.0
              : Math.max(smoothstep(0.6, 6.8, vxAbs), smoothstep(8.0, 18.0, betaSubDeg));
          let yawKin = (this.vx / this.wheelbase) * tanD * frontRollingKin;
          const vyKin = 0;

          const dSide = this.d >= 0 ? 1 : -1;
          const escSide = this.wallReleaseTimer > 0 ? this.lastWallSide : dSide;
          const noseFacingWall =
            Math.abs(this.d) > frame.width * 0.16 && Math.sin(this.psi) * escSide > -0.10;
          if (
            (this.wallReleaseTimer > 0 || noseFacingWall) &&
            this.vx < -0.2 &&
            steerInput * escSide < 0 &&
            speedSub < 18
          ) {
            yawKin = -escSide * Math.min(1.6, 0.7 + Math.abs(steerInput) * 0.9);
          }

          if (this.externalImpulseTimer > 0) {
            this.vy = vyDyn;
            this.yawRate = yawDyn;
          } else {
            this.vy = vyKin * (1 - dynBlend) + vyDyn * dynBlend;
            this.yawRate = yawKin * (1 - dynBlend) + yawDyn * dynBlend;
          }
          this.vx = vxNext;

          // Soft top-speed ceiling & reverse cap
          if (this.vx > softTopSpeed) {
            this.vx += (softTopSpeed - this.vx) * Math.min(1, subDt * 4.0);
          }
          if (this.vx < -18) {
            this.vx = -18;
          }
          if (
            this.externalImpulseTimer <= 0 &&
            rawThrottle === 0 &&
            ((rawBrake === 0 && Math.abs(this.vx) < 0.22) ||
              (this.gear >= 1 && rawBrake > 0 && Math.abs(this.vx) < 0.24 && Math.abs(prevVx) <= 0.28))
          ) {
            this.vx = 0;
            this.vy = 0;
            this.yawRate = 0;
            if (this.gear === -1 && rawBrake === 0 && this.autoTransmission) {
              this.gear = 1;
            }
          }
          if (frame.isLoop && this.vx < 58 && canDrive) {
            this.vx = Math.min(58, this.vx + 28 * subDt);
          }

          // Pure tire/aero accelerations (without Coriolis) drive physical chassis load transfer
          lastLongAccel = clamp(netFx / this.massKg, -28, 28);
          lastLatAccel = clamp(netFy / this.massKg, -52, 52);
          lastBrakeForceTotalUsed = stepBrakeUsed;

          const accelFiltAlpha = 1 - Math.exp(-15.0 * subDt);
          this.longAccelSmoothed += (lastLongAccel - this.longAccelSmoothed) * accelFiltAlpha;
          this.latAccelSmoothed += (lastLatAccel - this.latAccelSmoothed) * accelFiltAlpha;

          if (
            Math.abs(this.vx) < 0.06 &&
            Math.abs(rawDriveForceN) < 1 &&
            this.externalImpulseTimer <= 0
          ) {
            this.vx = 0;
            this.vy = 0;
            this.yawRate = 0;
          }

          // Project chassis velocity into track Frenet-Serret frame
          const cosP = Math.cos(this.psi);
          const sinP = Math.sin(this.psi);
          const vAlongTrack = this.vx * cosP - this.vy * sinP;
          const vAcrossTrack = this.vx * sinP + this.vy * cosP;

          const arcFactor = clamp(1 - this.d * curCurvature, 0.6, 1.6);
          this.s = this.wrapOrClampS(this.s + (vAlongTrack / arcFactor) * subDt);
          this.d += vAcrossTrack * subDt;
          this.psi = this.wrapAnglePi(this.psi + (this.yawRate - vAlongTrack * curCurvature) * subDt);
        }
      }

      // 9) Exact 4-Corner Oriented Bounding Box (OBB) guardrail collision response using per-vehicle dimensions
      {
        const cosP = Math.cos(this.psi);
        const sinP = Math.sin(this.psi);
        const vAlong = this.vx * cosP - this.vy * sinP;
        const vAcross = this.vx * sinP + this.vy * cosP;

        let maxPen = 0;
        let worstSide = 0;
        let worstSx = 0;
        let worstSz = 0;
        let worstCornerVAcross = 0;

        for (let cIdx = 0; cIdx < 4; cIdx++) {
          const corner = OBB_CORNERS[cIdx];
          const sx = corner[0];
          const sz = corner[1];
          const cornerD = this.d + sx * this.carHalfW * cosP + sz * this.carHalfL * sinP;
          const pen = Math.abs(cornerD) - railD;
          if (pen > maxPen) {
            maxPen = pen;
            worstSide = cornerD >= 0 ? 1 : -1;
            worstSx = sx;
            worstSz = sz;
            worstCornerVAcross =
              vAcross +
              sz * this.carHalfL * cosP * this.yawRate -
              sx * this.carHalfW * sinP * this.yawRate;
          }
        }

        if (maxPen > 0 && worstSide !== 0) {
          this.wallReleaseTimer = 0.45;
          this.lastWallSide = worstSide;

          const maxSafeMargin = Math.max(0, Math.min(0.08, railD - this.carHalfW - 0.02));
          this.d -= worstSide * (maxPen + maxSafeMargin);

          let oppPen = 0;
          for (let cIdx = 0; cIdx < 4; cIdx++) {
            const corner = OBB_CORNERS[cIdx];
            const cD = this.d + corner[0] * this.carHalfW * cosP + corner[1] * this.carHalfL * sinP;
            if (Math.abs(cD) > railD && Math.sign(cD) === -worstSide) {
              oppPen = Math.max(oppPen, Math.abs(cD) - railD);
            }
          }
          if (oppPen > 0) this.d += worstSide * oppPen;

          const speedPreHit = Math.hypot(vAlong, vAcross);
          const wantsSteerAway = steerInput * worstSide < 0;
          const wantsRelease =
            wantsSteerAway || (speedPreHit < 14 && rawBrake > 0.5);

          if (worstCornerVAcross * worstSide > 0 || wantsRelease) {
            const hitSpeed = Math.max(0, worstCornerVAcross * worstSide);
            const vAcrossNew = wantsSteerAway
              ? -worstSide * clamp(0.45 + speedPreHit * 0.045, 0.45, 2.2)
              : vAcross * worstSide > 0
              ? wantsRelease
                ? -worstSide * 0.25
                : -worstSide * Math.min(4.0, Math.abs(vAcross) * 0.18)
              : wantsRelease
              ? vAcross
              : vAcross - worstSide * Math.min(1.6, hitSpeed * 0.18);

            const grazeRatio = hitSpeed / Math.max(1, speedPreHit);
            const scrapeRate = wantsRelease
              ? 0
              : clamp(0.18 + hitSpeed * 0.04 + grazeRatio * 0.45, 0.18, 2.2);
            const slamScrub =
              !wantsRelease && hitSpeed > 4.0
                ? clamp(1.0 - (hitSpeed - 4.0) * 0.0085, 0.78, 1.0)
                : 1.0;
            const vAlongNew = canDrive
              ? vAlong * Math.exp(-scrapeRate * subDt) * slamScrub
              : vAlong;

            const rAlong = worstSz * this.carHalfL * cosP - worstSx * this.carHalfW * sinP;
            const glanceDir =
              Math.abs(rAlong) > 0.05 ? -Math.sign(rAlong) * worstSide : -worstSz * worstSide;
            const yawKickMag = clamp(
              hitSpeed * (0.28 + 0.35 * (Math.abs(rAlong) / this.carHalfL)) * 0.11,
              0.06,
              2.1
            );

            if (wantsRelease) {
              const releaseYaw =
                -worstSide * (wantsSteerAway ? clamp(0.85 + speedPreHit * 0.02, 0.85, 1.8) : 1.5);
              this.yawRate = releaseYaw;
              if (wantsSteerAway && this.psi * worstSide > -0.045) {
                this.psi = moveToward(this.psi, -worstSide * 0.05, subDt * 3.2 + 0.035);
              } else {
                this.psi = this.wrapAnglePi(this.psi + releaseYaw * subDt);
              }
            } else {
              this.yawRate = clamp(this.yawRate * 0.35 + glanceDir * yawKickMag, -3.2, 3.2);
              if (
                vAlong * worstSz > 6.0 &&
                hitSpeed > 1.5 &&
                Math.sin(this.psi) * worstSide * Math.sign(vAlong) > 0.15
              ) {
                this.psi = this.wrapAnglePi(
                  this.psi + glanceDir * Math.min(0.14, hitSpeed * 0.012) * Math.min(1, subDt * 18)
                );
              }
            }

            const cosN = Math.cos(this.psi);
            const sinN = Math.sin(this.psi);
            this.vx = vAlongNew * cosN + vAcrossNew * sinN;
            this.vy = -vAlongNew * sinN + vAcrossNew * cosN;

            let postPen = 0;
            let postSide = 0;
            for (let cIdx = 0; cIdx < 4; cIdx++) {
              const corner = OBB_CORNERS[cIdx];
              const cD = this.d + corner[0] * this.carHalfW * cosN + corner[1] * this.carHalfL * sinN;
              const p = Math.abs(cD) - railD;
              if (p > postPen) {
                postPen = p;
                postSide = cD >= 0 ? 1 : -1;
              }
            }
            if (postPen > 0 && postSide !== 0) {
              this.d -= postSide * postPen;
            }

            const speedNow = Math.hypot(this.vx, this.vy);
            if (!wantsRelease && (hitSpeed > 0.3 || speedNow > 6)) {
              const wallImpact = clamp(hitSpeed / 14 + (speedNow / 95) * 0.14, 0.12, 1.0);
              if (wallImpact > impactIntensity) {
                impactIntensity = wallImpact;
                impactSide = worstSide;
              }
            }
          }
        }
      }

      // 10) Independent F/R 4-corner Hooke's-law spring-damper suspension integration
      for (let i = 0; i < 4; i++) {
        const w = this.wheels[i];
        const springK = w.isFront ? this.frontSpringK : this.rearSpringK;
        const damperC = w.isFront ? this.frontDamperC : this.rearDamperC;
        const cMass = w.isFront ? frontCornerMass : rearCornerMass;

        if (this.isAirborne) {
          const err = -this.suspTravelDroopM - this.wheelCompression[i];
          this.wheelSuspVel[i] += (err * 38 - this.wheelSuspVel[i] * 8.5) * subDt;
          this.wheelCompression[i] = clamp(
            this.wheelCompression[i] + this.wheelSuspVel[i] * subDt,
            -this.suspTravelDroopM,
            this.suspTravelBumpM
          );
        } else {
          // Physical spring compression Delta_x = (Fz_dynamic - Fz_static) / K_spring + roadBump
          const deltaFz = this.wFz[i] - this.wFzStatic[i];
          const bumpInput = clamp(this.wBumpY[i] * 0.65, -0.024, 0.024);
          const targetComp = clamp(
            deltaFz / springK + bumpInput,
            -this.suspTravelDroopM,
            this.suspTravelBumpM
          );

          const disp = this.wheelCompression[i] - targetComp;
          const force = -springK * disp - damperC * this.wheelSuspVel[i];
          this.wheelSuspVel[i] += (force / cMass) * subDt;
          this.wheelCompression[i] = clamp(
            this.wheelCompression[i] + this.wheelSuspVel[i] * subDt,
            -this.suspTravelDroopM,
            this.suspTravelBumpM
          );
          const absVel = Math.abs(this.wheelSuspVel[i]);
          if (absVel > maxSuspVelPeak) maxSuspVelPeak = absVel;
        }
      }
    }

    if (this.isAirborne || !canDrive) {
      const decay = 1 - Math.exp(-10.0 * safeDt);
      this.longAccelSmoothed += (lastLongAccel - this.longAccelSmoothed) * decay;
      this.latAccelSmoothed += (lastLatAccel - this.latAccelSmoothed) * decay;
    }

    // Track-frame velocity projection for outputs & jump detection
    const cosH = Math.cos(this.psi);
    const sinH = Math.sin(this.psi);
    const vAlongTrackOut = this.vx * cosH - this.vy * sinH;
    const vAcrossTrackOut = this.vx * sinH + this.vy * cosH;
    const speedMs = Math.hypot(this.vx, this.vy);
    const speedKmh = speedMs * 3.6;

    const nextFrame = queryTrack(this.s, this.d);
    let justLanded = false;
    let landingIntensity = 0;

    if (!this.isAirborne && frame.jumpBoostY > 0 && nextFrame.surface === 'gap') {
      this.isAirborne = true;
      this.airTime = 0;
      this.vh = frame.jumpBoostY + Math.min(11, Math.max(0, vAlongTrackOut) * 0.15);
    } else if (!this.isAirborne && nextFrame.surface === 'gap' && vAlongTrackOut > 14) {
      this.isAirborne = true;
      this.airTime = 0;
      this.vh = Math.max(5.5, vAlongTrackOut * 0.085);
    }

    if (this.isAirborne) {
      this.airTime += safeDt;
      this.vh -= AIR_GRAVITY * safeDt;
      this.h += this.vh * safeDt;

      if (nextFrame.surface !== 'gap' && this.h <= 0) {
        this.h = 0;
        landingIntensity = clamp(Math.abs(this.vh) / 22, 0.12, 1.0);
        this.vh = 0;
        this.isAirborne = false;
        justLanded = true;
        const impactVel = 1.4 + landingIntensity * 3.8;
        for (let i = 0; i < 4; i++) {
          this.wheelSuspVel[i] += impactVel * (i < 2 ? 1.05 : 0.95);
        }
      } else if (this.h < -40) {
        this.h = 0;
        this.vh = 0;
        this.isAirborne = false;
        justLanded = true;
        landingIntensity = 0.5;
        for (let i = 0; i < 4; i++) this.wheelSuspVel[i] += 2.2;
      }
    } else {
      this.h = 0;
      this.vh = 0;
    }

    // Brake rotor thermal model honoring per-vehicle brakeBiasFront
    const totalBrakePowerW = lastBrakeForceTotalUsed * speedMs;
    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const wheelPowerW =
        totalBrakePowerW * (isFront ? this.brakeBiasFront * 0.5 : this.brakeBiasRear * 0.5);
      const heatCap = isFront ? 1000 : 760;
      const dTHeat = (wheelPowerW / heatCap) * safeDt;

      const tC = this.brakeTempsC[i];
      const deltaAmb = Math.max(0, tC - BRAKE_AMBIENT_C);
      const convCoeff = 0.014 + speedMs * 0.0014;
      const radTerm =
        0.35e-10 * (Math.pow(tC + 273.15, 4) - Math.pow(BRAKE_AMBIENT_C + 273.15, 4));
      const dTCool = (deltaAmb * convCoeff + radTerm) * safeDt;

      const nextTemp = clamp(tC + dTHeat - dTCool, BRAKE_AMBIENT_C, BRAKE_MAX_C);
      this.brakeTempsC[i] = nextTemp;
      this.brakeGlowOut[i] = smoothstep(380, 820, nextTemp);
    }

    // Derive visual bodyPitch, bodyRoll & bodyHeave strictly from physical 4-wheel suspension compressions
    const cFL = this.wheelCompression[0];
    const cFR = this.wheelCompression[1];
    const cRL = this.wheelCompression[2];
    const cRR = this.wheelCompression[3];

    const avgFront = (cFL + cFR) * 0.5;
    const avgRear = (cRL + cRR) * 0.5;
    const avgLeft = (cFL + cRL) * 0.5;
    const avgRight = (cFR + cRR) * 0.5;

    this.bodyHeave = clamp(-((avgFront + avgRear) * 0.5) * 0.54, -0.020, 0.018);
    // In Three.js car frame (-Z forward, +X right), negative X rotation pitches the front nose DOWN (nose dive under braking)
    this.bodyPitch = this.isAirborne
      ? clamp(this.vh * 0.008, -0.022, 0.022)
      : clamp(-((avgFront - avgRear) / this.wheelbase) * 1.12, -0.022, 0.022);
    this.bodyRoll = clamp(((avgLeft - avgRight) / this.trackWidth) * 0.98, -0.028, 0.028);

    // Build rotated world-space car basis from track frame + headingSlipRad (psi)
    this._up.copy(nextFrame.up).normalize();
    this._fwd
      .copy(nextFrame.tangent)
      .multiplyScalar(cosH)
      .addScaledVector(nextFrame.right, sinH)
      .normalize();
    this._right.crossVectors(this._fwd, this._up).normalize();
    this._carBase
      .copy(nextFrame.pos)
      .addScaledVector(nextFrame.right, this.d)
      .addScaledVector(this._up, this.h);

    // Sideslip angle beta & drift state
    const betaRad = speedMs > 1.5 ? Math.atan2(this.vy, Math.max(1.5, Math.abs(this.vx))) : 0;
    const driftAngleDeg = betaRad * RAD2DEG;
    const absDriftDeg = Math.abs(driftAngleDeg);
    const isDrifting =
      !this.isAirborne &&
      ((isDonutCommand && donutIntensity > 0.1) ||
        (speedMs > 7.5 && (this.handbrakeLerp > 0.35 || absDriftDeg > 10.5)));

    // Per-wheel outputs & strictly physical Tire Marks trigger
    const absPulseMark = 0.45 + 0.55 * (absWave > -0.15 ? 1 : 0);
    let maxTireGripUtil = 0;

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const wSurf = this.wSurfaceCache[i];
      const wGrounded = this.wGroundedCache[i] === 1;

      w.compression = this.wheelCompression[i];
      w.steerAngle = w.isFront ? -this.wSteerRad[i] : 0; // Three.js -Y = right turn
      w.grounded = wGrounded;
      w.surface = wGrounded ? wSurf : 'gap';
      w.surfaceNormal.set(this.wNormalX[i], this.wNormalY[i], this.wNormalZ[i]);

      const contactLift = wGrounded ? this.wBumpY[i] : this.wheelCompression[i] * 0.65;
      w.worldPos
        .copy(this._carBase)
        .addScaledVector(this._right, w.localOffset.x)
        .addScaledVector(this._fwd, -w.localOffset.z)
        .addScaledVector(this._up, contactLift);

      this.gripUtilOut[i] = wGrounded ? this.wGripUtil[i] : 0;
      this.normalLoadsOut[i] = wGrounded ? this.wFz[i] : 0;
      this.suspTravelMmOut[i] = this.wheelCompression[i] * 1000;
      if (this.gripUtilOut[i] > maxTireGripUtil) maxTireGripUtil = this.gripUtilOut[i];

      const radius = w.isFront ? WHEEL_RADIUS_FRONT : WHEEL_RADIUS_REAR;
      const baseSpin = (this.vx / radius) * safeDt;

      if (!wGrounded) {
        const isDrivenWheel =
          this.drivetrain === 'AWD' ||
          (this.drivetrain === 'FWD' && w.isFront) ||
          (this.drivetrain === 'RWD' && !w.isFront);
        w.isLocked = false;
        w.isSpinning = isDrivenWheel && this.pedalThrottle > 0.4;
        w.slipRatio = w.isSpinning ? 0.35 : 0;
        w.lateralSlip = 0;
        w.markIntensity = 0;
        w.spinDelta = w.isSpinning ? baseSpin + this.pedalThrottle * 24 * safeDt : baseSpin * 0.85;
        this.wheelSpinPhase[i] += w.spinDelta;
        continue;
      }

      const alpha = this.wSlipAngle[i];
      const wLocked = this.wLocked[i] === 1;
      const wAbs = this.wAbsActive[i] === 1;
      const wSpin = this.wSpinning[i] === 1;
      const slipRatio = this.wSlipRatio[i];

      const lateralSlipMag = speedMs > 1.0 ? clamp(Math.abs(alpha) / 0.36, 0, 1.0) : 0;
      const lateralSlip = lateralSlipMag * Math.sign(alpha);

      w.isLocked = wLocked;
      w.isSpinning = wSpin;
      w.slipRatio = slipRatio;
      w.lateralSlip = lateralSlip;

      if (wLocked) {
        w.spinDelta = baseSpin * 0.04;
      } else if (wSpin) {
        w.spinDelta = baseSpin + (15 + 24 * Math.abs(slipRatio)) * safeDt;
      } else {
        w.spinDelta = baseSpin;
      }
      this.wheelSpinPhase[i] += w.spinDelta;

      // Strict Tire Marks trigger (ZERO during normal straight driving or mild grip cornering!)
      const loadScale = clamp(this.wFz[i] / Math.max(200, this.wFzStatic[i]), 0.55, 1.32);
      let mark = 0;

      // 1. Handbrake rear drift / donut / lock
      if (isDonutCommand && donutIntensity > 0.08 && !w.isFront) {
        mark = Math.max(mark, clamp(0.88 + 0.12 * donutIntensity, 0.85, 1.0));
      } else if (this.handbrakeLerp > 0.25 && !w.isFront && speedMs > 3.5) {
        mark = Math.max(mark, (0.76 + 0.24 * lateralSlipMag) * this.handbrakeLerp);
      }
      // 2. Threshold / ABS heavy braking or full wheel lockup
      if (wAbs && speedMs > 6.0) {
        mark = Math.max(
          mark,
          clamp(0.42 + 0.44 * this.pedalBrake, 0, 0.88) *
            absPulseMark *
            (w.isFront ? 1.06 : 0.78)
        );
      } else if (wLocked && speedMs > 2.0) {
        mark = Math.max(mark, 0.84 * loadScale);
      }
      // 3. Real Pacejka lateral slip (strictly beyond ~6.5° tire slip angle!)
      if (lateralSlipMag > 0.31 && speedMs > 6.0) {
        const cornerNorm = clamp((lateralSlipMag - 0.31) / 0.52, 0, 1);
        mark = Math.max(mark, (0.28 + 0.66 * cornerNorm) * loadScale);
      }
      // 4. Power wheelspin / launch burnout
      if (wSpin && (speedMs > 0.6 || isWheelspinLaunch || isDonutCommand)) {
        const spinNorm = clamp((Math.abs(slipRatio) - 0.16) / 0.54, 0.2, 1.0);
        mark = Math.max(mark, (0.44 + 0.52 * spinNorm) * (w.isFront && this.drivetrain !== 'FWD' ? 0.35 : 1.0));
      }
      // 5. Loose surface carving (dirt / gravel / sand)
      if (
        (wSurf === 'dirt' || wSurf === 'gravel' || wSurf === 'sand') &&
        speedMs > 5.0 &&
        (lateralSlipMag > 0.16 || wSpin || this.pedalBrake > 0.3)
      ) {
        const looseFactor = clamp(
          Math.max(lateralSlipMag * 1.1, Math.abs(slipRatio), 0.26),
          0.22,
          0.90
        );
        mark = Math.max(mark, looseFactor);
      }
      if (wSurf === 'wet_asphalt' && mark > 0) {
        mark *= 0.88;
      }

      w.markIntensity = clamp(mark, 0, 1);
    }

    // Yaw jerk smoothness & Drift Quality Telemetry
    const yawAccel = (this.yawRate - this.prevStepYawRate) / safeDt;
    const yawJerk = Math.abs(yawAccel - this.prevYawAccel) / Math.max(0.008, safeDt);
    this.prevStepYawRate = this.yawRate;
    this.prevYawAccel = yawAccel;
    this.yawJerkSmoothed +=
      (Math.min(180, yawJerk) - this.yawJerkSmoothed) * (1 - Math.exp(-7.5 * safeDt));

    const driftSmoothness = clamp(1.0 - this.yawJerkSmoothed / 95.0, 0, 1);
    const onPaved =
      !this.isAirborne &&
      (centerSurface === 'asphalt' ||
        centerSurface === 'skyway' ||
        centerSurface === 'orange_ramp' ||
        centerSurface === 'wet_asphalt');
    const wallHitRecent = impactIntensity > 0.05 || this.wallReleaseTimer > 0.12;
    const laneUsage = Math.abs(this.d) / Math.max(2.0, frame.width * 0.5);
    const driftLineQuality = wallHitRecent
      ? 0
      : !onPaved
      ? 0.15
      : clamp(1.0 - smoothstep(0.76, 1.04, laneUsage) * 0.82, 0, 1);

    const driftScoringValid =
      onPaved &&
      !wallHitRecent &&
      speedKmh >= 25.0 &&
      absDriftDeg >= 12.0 &&
      absDriftDeg <= 78.0;

    let driftScoreRatePerSec = 0;
    if (driftScoringValid) {
      const enterCurve = smoothstep(12.0, 22.0, absDriftDeg);
      const sweetBonus = 0.72 + 0.28 * smoothstep(20.0, 34.0, absDriftDeg);
      const spinDecay = 1.0 - smoothstep(58.0, 78.0, absDriftDeg);
      const speedCurve =
        speedKmh < 35.0
          ? 0.22 + 0.33 * ((speedKmh - 25.0) / 10.0)
          : clamp(0.55 + ((speedKmh - 35.0) / 85.0) * 0.65, 0.55, 1.22);
      driftScoreRatePerSec = Math.round(
        440 *
          enterCurve *
          sweetBonus *
          spinDecay *
          speedCurve *
          (0.32 + 0.68 * driftSmoothness) *
          driftLineQuality
      );
    }

    const driftQuality: DriftQualityTelemetry = {
      active: driftScoringValid && driftScoreRatePerSec > 0,
      angleDeg: absDriftDeg,
      smoothness: driftSmoothness,
      lineQuality: driftLineQuality,
      scoreRatePerSec: driftScoreRatePerSec
    };

    // Authoritative StabilityState telemetry
    let stabilityState: StabilityState = 'GRIP';
    if (this.isAirborne) {
      stabilityState = 'AIRBORNE';
    } else if (anyEscActive) {
      stabilityState = 'ESC_INTERVENING';
    } else if (anyAbsActive) {
      stabilityState = 'ABS_ACTIVE';
    } else if (isDrifting || driftQuality.active) {
      stabilityState = 'CONTROLLED_DRIFT';
    } else if (anyTcsActive) {
      stabilityState = 'TCS_ACTIVE';
    } else if (maxTireGripUtil > 0.78 || absDriftDeg >= 5.0) {
      stabilityState = 'PROGRESSIVE_SLIP';
    }

    const wheelSteerVisual = -this.lastFrontWheelRad;
    const steeringWheelAngle = clamp(
      this.lastFrontWheelRad *
        this.profile.steeringRatio *
        (0.56 + 0.44 * (1 - smoothstep(0.08, 0.26, Math.abs(this.lastFrontWheelRad)))),
      -Math.PI * 1.22,
      Math.PI * 1.22
    );

    const gearLabel = this.gear === -1 ? 'R' : this.gear === 0 ? 'N' : String(this.gear);
    const onKerb = anyWheelOnKerb && !this.isAirborne;
    const kerbIntensity = onKerb ? clamp(speedMs / 38, 0, 1) : 0;
    let maxBumpDeltaRate = 0;
    if (!this.isAirborne) {
      for (let i = 0; i < 4; i++) {
        if (this.wGroundedCache[i] === 1) {
          const rate = Math.abs(this.wBumpY[i] - this.wPrevBumpY[i]) / safeDt;
          if (rate > maxBumpDeltaRate) maxBumpDeltaRate = rate;
        }
      }
    }
    const suspBumpImpulse = this.isAirborne
      ? 0
      : clamp(
          Math.max(
            (maxSuspVelPeak - 0.04) / 0.55,
            (maxBumpDeltaRate - 0.12) / 1.8,
            justLanded ? landingIntensity : 0
          ),
          0,
          1
        );
    const dryWheelFrac = dryAsphaltWheelCount * 0.25;
    const brakeForceNorm = clamp(lastBrakeForceTotalUsed / Math.max(1, staticWeight * 1.15), 0, 1);
    const brakeScrub =
      !this.isAirborne && dryWheelFrac > 0
        ? clamp(brakeForceNorm * dryWheelFrac * smoothstep(1.2, 16, speedMs), 0, 1)
        : 0;
    const gravelIntensity =
      !this.isAirborne && looseWheelCount > 0
        ? clamp((0.35 + 0.65 * (looseWheelCount * 0.25)) * smoothstep(1.5, 28, speedMs), 0, 1)
        : 0;

    return {
      s: this.s,
      d: this.d,
      h: this.h,
      speedMs,
      speedKmh,
      forwardSpeedMs: vAlongTrackOut,
      lateralVelMs: vAcrossTrackOut,
      headingSlipRad: this.psi,
      gear: this.gear,
      gearLabel,
      rpm: this.rpm,
      rpmNorm: this.rpmNorm,
      nitro: this.nitro,
      nitroCap: this.stats.physNitroCap,
      isBoosting,
      isNitro: useNitro,
      isBraking,
      isReversing,
      isDrifting,
      isAirborne: this.isAirborne,
      airTime: this.airTime,
      bodyPitch: this.bodyPitch,
      bodyRoll: this.bodyRoll,
      bodyHeave: this.bodyHeave,
      steerAngle: wheelSteerVisual,
      impactIntensity,
      impactSide,
      justLanded,
      landingIntensity,
      justShiftedUp,
      justHitBoost,
      wheels: this.wheels,
      brakeTemps: [
        this.brakeGlowOut[0],
        this.brakeGlowOut[1],
        this.brakeGlowOut[2],
        this.brakeGlowOut[3]
      ],
      turboBoost: this.turboBoost,
      justShiftedDown,
      justLiftedThrottle,
      absActive: anyAbsActive,
      tcsActive: anyTcsActive,
      launchStatus: this.launchStatus,
      driftAngleDeg,
      steeringWheelAngle,
      onKerb,
      kerbIntensity,
      suspBumpImpulse,
      brakeScrub,
      gravelIntensity,
      handlingMode: this.getHandlingMode(),

      // v7 Simcade Telemetry Extensions
      feelProfile: this.feelProfile,
      drivetrain: this.drivetrain,
      steerInputRaw: this.steerInputRaw,
      frontWheelAngleDeg: this.lastFrontWheelRad * RAD2DEG,
      maxSteerAngleDeg: this.lastMaxWheelRad * RAD2DEG,
      yawRateRadS: this.yawRate,
      yawRateDegS: this.yawRate * RAD2DEG,
      longitudinalG: this.longAccelSmoothed / WEIGHT_GRAVITY,
      lateralG: this.latAccelSmoothed / WEIGHT_GRAVITY,
      escActive: anyEscActive,
      stabilityState,
      tireGripUtilization: [
        this.gripUtilOut[0],
        this.gripUtilOut[1],
        this.gripUtilOut[2],
        this.gripUtilOut[3]
      ],
      wheelNormalLoadsN: [
        this.normalLoadsOut[0],
        this.normalLoadsOut[1],
        this.normalLoadsOut[2],
        this.normalLoadsOut[3]
      ],
      suspensionTravelMm: [
        this.suspTravelMmOut[0],
        this.suspTravelMmOut[1],
        this.suspTravelMmOut[2],
        this.suspTravelMmOut[3]
      ],
      driftQuality
    };
  }
}
