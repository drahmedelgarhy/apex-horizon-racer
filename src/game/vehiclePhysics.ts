import * as THREE from 'three';
import {
  computeCarStats,
  getChassisDef,
  getTireDef,
  type CarBuild,
  type CarStats,
  type ChassisDef,
  type TireDef
} from './catalog';
import type { SurfaceType } from './tireMarks';

export type HandlingMode = 'pro_drift' | 'grip';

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
  /** True on frames when automatic gearbox executes a rev-matched downshift */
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
  /** Active chassis handling mode ('pro_drift' | 'grip') */
  handlingMode: HandlingMode;
}

export interface VehiclePhysicsOptions {
  isClosedLoop?: boolean;
  freeHeading360?: boolean;
  handlingMode?: HandlingMode;
}

const GEAR_RATIOS: readonly number[] = [3.4, 2.35, 1.72, 1.32, 1.05, 0.86, 0.72];
const REVERSE_RATIO = 3.25;
const AIR_GRAVITY = 23.5;
const WEIGHT_GRAVITY = 9.81;
const AIR_DENSITY = 1.225;
const FRONTAL_AREA = 1.92;
const CG_HEIGHT = 0.48;
const SUSP_MIN_DROOP = -0.045;
const SUSP_MAX_BUMP = 0.038;
const WHEEL_RADIUS_FRONT = 0.34;
const WHEEL_RADIUS_REAR = 0.37;
const DRIVETRAIN_EFF = 0.90;

const CAR_HALF_W = 1.04;
const CAR_HALF_L = 2.42;
const OBB_CORNERS: ReadonlyArray<readonly [number, number]> = [
  [-1, 1],
  [1, 1],
  [-1, -1],
  [1, -1]
];

const MAX_HEADING_SLIP_RAD = 1.25; // ±71.6° soft limit for competitive races (disabled in freeHeading360)
const BRAKE_AMBIENT_C = 55;
const BRAKE_MAX_C = 880;
const FRONT_BRAKE_BIAS = 0.65;
const REAR_BRAKE_BIAS = 0.35;
const FRONT_DOWNFORCE_BIAS = 0.42;
const REAR_DOWNFORCE_BIAS = 0.58;
const FRONT_ROLL_BIAS = 0.52;
const REAR_ROLL_BIAS = 0.48;
const PHYSICS_SUBSTEPS = 4;

const SURFACE_GRIP: Record<SurfaceType, number> = {
  asphalt: 1.0,
  skyway: 1.02,
  orange_ramp: 1.05,
  wet_asphalt: 0.72,
  dirt: 0.56,
  gap: 0.0
};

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
 * Pacejka Magic Formula normalized lateral grip curve.
 * Progressive buildup to peak slip (~10.5°–14°) with controllable post-peak tail.
 */
function pacejka(slip: number, stiffnessB: number, shapeC: number, peakD: number): number {
  return peakD * Math.sin(shapeC * Math.atan(stiffnessB * slip));
}

/**
 * V12 / twin-turbo torque curve (normalized 0..1 across idle..redline).
 */
function torqueCurve(rpmNorm: number): number {
  const x = clamp(rpmNorm, 0, 1);
  if (x < 0.58) {
    const t = x / 0.58;
    return 0.68 + 0.32 * (t * (2 - t));
  }
  if (x <= 0.88) {
    const t = (x - 0.58) / 0.30;
    return 1.0 - 0.03 * (2 * t - 1) * (2 * t - 1);
  }
  const t = (x - 0.88) / 0.12;
  return 0.97 - 0.10 * t;
}

export class VehiclePhysics {
  private readonly stats: CarStats;
  private readonly tireDef: TireDef;
  private readonly totalTrackLength: number;
  private readonly isClosedLoop: boolean;
  private readonly freeHeading360: boolean;
  private handlingMode: HandlingMode;

  // Derived physical chassis properties
  private readonly massKg: number;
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
  private readonly brakeForceMaxN: number;
  private readonly springK: number;
  private readonly damperC: number;
  private readonly shiftDurationSec: number;
  private readonly awdFrontBias: number;
  private readonly baseTireMu: number;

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

  // Progressive control inputs
  private smoothSteer = 0;
  private pedalThrottle = 0;
  private pedalBrake = 0;
  private handbrakeLerp = 0;
  private prevRawThrottle = 0;
  private liftOffCooldown = 0;

  // Drivetrain, turbo & launch control state
  private gear = 1;
  private rpm = 1150;
  private rpmNorm = 0;
  private turboBoost = 0;
  private shiftTimer = 0;
  private shiftCooldown = 0;
  private simTime = 0;
  private nitro: number;
  private wasBoosting = false;

  private launchRevActive = false;
  private launchStatus: 'none' | 'perfect' | 'wheelspin' | 'bog' = 'none';
  private launchTimer = 0;
  private launchBogSeverity = 0;
  private absEnabled = true;
  private tcsEnabled = true;
  private rearGripScale = 1.0;
  private donutHoldTime = 0;
  private wallReleaseTimer = 0;
  private lastWallSide = 0;

  public setHandlingMode(mode: HandlingMode): void {
    this.handlingMode = mode;
  }

  public getHandlingMode(): HandlingMode {
    return this.handlingMode;
  }

  public setAssists(opts: { abs?: boolean; tcs?: boolean }): void {
    if (opts.abs !== undefined) this.absEnabled = Boolean(opts.abs);
    if (opts.tcs !== undefined) this.tcsEnabled = Boolean(opts.tcs);
  }

  // Brake rotor temperatures (°C) for [FL, FR, RL, RR]
  private readonly brakeTempsC = new Float32Array([
    BRAKE_AMBIENT_C,
    BRAKE_AMBIENT_C,
    BRAKE_AMBIENT_C,
    BRAKE_AMBIENT_C
  ]);
  private readonly brakeGlowOut: [number, number, number, number] = [0, 0, 0, 0];

  // Airborne & suspension state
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

  // Per-wheel last-substep telemetry (zero allocation)
  private readonly wFz = new Float32Array(4);
  private readonly wFxReq = new Float32Array(4);
  private readonly wFxAct = new Float32Array(4);
  private readonly wFmax = new Float32Array(4);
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
    this.totalTrackLength = Math.max(100, totalTrackLength);
    this.isClosedLoop = Boolean(opts?.isClosedLoop);
    this.freeHeading360 = Boolean(opts?.freeHeading360);
    this.handlingMode = opts?.handlingMode ?? 'pro_drift';

    const chassisDef = getChassisDef(car.chassis) as ChassisDef & {
      drivetrain?: string;
      massKg?: number;
    };
    const drivetrain = chassisDef.drivetrain ?? 'AWD';

    const u = car.upgrades;
    const cfg = car.bodyConfig;

    // Physical mass (honors optional chassisDef.massKg reduced by weight upgrade)
    const fallbackMass =
      car.chassis === 'gt_apex'
        ? 1450
        : car.chassis === 'spyder_rs'
        ? 1350
        : car.chassis === 'valkyrie'
        ? 1290
        : 1240;
    const baseMass =
      typeof chassisDef.massKg === 'number' && Number.isFinite(chassisDef.massKg)
        ? chassisDef.massKg
        : fallbackMass;
    this.massKg = clamp(baseMass - u.weight * 18, 1080, 1520);

    // Match carMesh.ts visual dimensions exactly so wheel tracks align under tires
    const widthScale = cfg.bodyWidth === 2 ? 1.07 : cfg.bodyWidth === 0 ? 0.94 : 1.0;
    const lengthScale = cfg.wheelbase === 2 ? 1.07 : cfg.wheelbase === 0 ? 0.94 : 1.0;
    const bodyLength =
      (car.chassis === 'gt_apex' ? 4.45 : car.chassis === 'spyder_rs' ? 4.55 : 4.78) * lengthScale;
    const bodyWidth = (car.chassis === 'track_proto' ? 2.12 : 2.04) * widthScale;

    const frontZ = -bodyLength * 0.29;
    const rearZ = bodyLength * 0.28;
    this.frontHalfX = bodyWidth * 0.47;
    this.rearHalfX = bodyWidth * 0.49;

    this.wheelbase = rearZ - frontZ;
    this.trackWidth = this.frontHalfX + this.rearHalfX;

    // Mid-engine hypercar weight balance: 46% front / 54% rear (GT-R front-mid: 51/49)
    this.frontWeightFrac = car.chassis === 'gt_apex' ? 0.51 : 0.46;
    this.lf = this.wheelbase * (1 - this.frontWeightFrac);
    this.lr = this.wheelbase * this.frontWeightFrac;

    // Yaw polar moment of inertia (lower factor = snappier mid-engine turn-in)
    const inertiaFactor =
      drivetrain === 'RWD' ? 0.80 : car.chassis === 'gt_apex' ? 0.92 : 0.82;
    this.yawInertia =
      (this.massKg * (bodyLength * bodyLength + bodyWidth * bodyWidth) / 12) * inertiaFactor;

    this.idleRpm = 1150;
    this.redlineRpm =
      8400 +
      (car.chassis === 'valkyrie' ? 600 : car.chassis === 'track_proto' ? 400 : 0) +
      u.engine * 100;

    // Calibrate final drive so 7th gear approaches redline right at top speed
    const wheelCircumRear = Math.PI * 2 * WHEEL_RADIUS_REAR;
    const wheelRpmAtTop = (this.stats.physTopSpeedMs / wheelCircumRear) * 60;
    const topGearRatio = GEAR_RATIOS[GEAR_RATIOS.length - 1];
    this.finalDrive = (this.redlineRpm * 0.96) / Math.max(100, wheelRpmAtTop * topGearRatio);

    // Engine torque sized for explosive hypercar off-the-line punch toward calibrated top speed
    const accelScale = this.stats.physAccel / 31.36;
    this.peakEngineTorqueNm = (840 + u.engine * 50 + u.turbo * 56) * clamp(accelScale, 0.80, 1.56);

    // Aerodynamic drag coefficient Cd * A * 0.5 * rho grounded in stats.physTopSpeedMs
    const topDriveForce =
      (this.peakEngineTorqueNm * torqueCurve(0.95) * topGearRatio * this.finalDrive * DRIVETRAIN_EFF) /
      WHEEL_RADIUS_REAR;
    const rollingRes = 0.015 * this.massKg * WEIGHT_GRAVITY;
    const targetTopSpeed = this.stats.physTopSpeedMs;
    const physicalCd = 0.34 * this.stats.physDrag;
    const baseAeroK = 0.5 * AIR_DENSITY * physicalCd * FRONTAL_AREA;
    this.aeroDragK = Math.max(
      baseAeroK,
      (topDriveForce - rollingRes) / Math.max(1, targetTopSpeed * targetTopSpeed)
    );

    // Aero downforce scales strongly with wing, splitter, diffuser, chassis aero rating
    this.downforceCoeff = 0.28 + (this.stats.aero / 100) * 1.05;

    // Mechanical tire grip coefficient (hypercar rubber ~1.35..1.95 before aero downforce)
    const tireCompMu = 1.0 + (this.tireDef.gripMult - 1.0) * 0.75;
    const chassisMu = clamp(this.stats.physGrip, 0.88, 1.26);
    this.baseTireMu = clamp(1.24 * tireCompMu * chassisMu, 1.05, 1.98);

    // Braking & drivetrain split (honors optional chassisDef.drivetrain)
    this.brakeForceMaxN = this.massKg * (12.8 + this.stats.braking * 0.105);
    this.awdFrontBias =
      drivetrain === 'RWD'
        ? 0.0
        : drivetrain === 'FWD'
        ? 0.72
        : car.chassis === 'gt_apex'
        ? 0.16
        : 0.24;
    // Snappy dual-clutch shift (~58 ms baseline, faster with transmission upgrades)
    this.shiftDurationSec = Math.max(0.038, 0.064 - u.transmission * 0.005);

    // 4-wheel spring-damper parameters scaled by suspension upgrade
    const cornerMass = this.massKg * 0.25;
    this.springK = 52000 + u.suspension * 6200;
    const dampingRatio = 0.74 + u.suspension * 0.032;
    this.damperC = dampingRatio * 2 * Math.sqrt(this.springK * cornerMass);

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

  public reset(s: number, d: number): void {
    this.s = this.wrapOrClampS(s);
    this.d = d;
    this.h = 0;
    this.vh = 0;
    this.psi = 0;
    this.vx = 0;
    this.vy = 0;
    this.yawRate = 0;

    this.smoothSteer = 0;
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
    this.simTime = 0;
    this.nitro = this.stats.physNitroCap;
    this.wasBoosting = false;

    this.launchRevActive = false;
    this.launchStatus = 'none';
    this.launchTimer = 0;
    this.launchBogSeverity = 0;
    this.rearGripScale = 1.0;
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

    this.wFz.fill((this.massKg * WEIGHT_GRAVITY) * 0.25);
    this.wFxReq.fill(0);
    this.wFxAct.fill(0);
    this.wFmax.fill(0);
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

    this.smoothSteer = 0;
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

    this.rearGripScale = 1.0;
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

    this.wFz.fill(this.massKg * WEIGHT_GRAVITY * 0.25);
    this.wFxReq.fill(0);
    this.wFxAct.fill(0);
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

    const limiterWave = Math.sin(this.simTime * 52) * 0.018;
    const rawTargetNorm = thr > 0.94 ? clamp(0.985 + limiterWave, 0.95, 1.02) : thr;
    const targetRpm = this.idleRpm + (this.redlineRpm - this.idleRpm) * rawTargetNorm;
    const revRate = targetRpm > this.rpm ? 7.2 : 4.2;
    this.rpm += (targetRpm - this.rpm) * Math.min(1, safeDt * revRate);
    this.rpm = clamp(this.rpm, this.idleRpm, this.redlineRpm * 1.03);
    this.rpmNorm = clamp((this.rpm - this.idleRpm) / (this.redlineRpm - this.idleRpm), 0, 1);

    // Pre-spool turbo slightly while free-revving on the start line
    const targetBoost = clamp(thr * smoothstep(0.32, 0.74, this.rpmNorm) * 0.72, 0, 0.72);
    const boostRate = targetBoost > this.turboBoost ? 3.1 : 5.5;
    this.turboBoost = moveToward(this.turboBoost, targetBoost, safeDt * boostRate);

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

    if (this.rpmNorm >= 0.56 && this.rpmNorm <= 0.78) {
      this.launchStatus = 'perfect';
      this.launchTimer = 1.6;
      this.launchBogSeverity = 0;
      this.turboBoost = Math.max(this.turboBoost, 0.8);
      // Punchy rear squat on clean clutch dump
      this.wheelSuspVel[2] += 0.95;
      this.wheelSuspVel[3] += 0.95;
      this.wheelSuspVel[0] -= 0.45;
      this.wheelSuspVel[1] -= 0.45;
      return 'perfect';
    }

    if (this.rpmNorm > 0.78) {
      this.launchStatus = 'wheelspin';
      this.launchTimer = 1.1;
      this.launchBogSeverity = 0;
      this.turboBoost = Math.max(this.turboBoost, 0.88);
      this.wheelSuspVel[2] += 0.65;
      this.wheelSuspVel[3] += 0.65;
      return 'wheelspin';
    }

    this.launchStatus = 'bog';
    this.launchBogSeverity = clamp((0.56 - this.rpmNorm) / 0.56, 0.15, 1.0);
    this.launchTimer = 0.65 + 0.65 * this.launchBogSeverity;
    this.turboBoost *= 0.22;
    return 'bog';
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

    const rawThrottle = canDrive ? clamp(input.throttle, 0, 1) : 0;
    const rawBrake = canDrive ? clamp(input.brake, 0, 1) : 0;
    const steerInput = canDrive ? clamp(input.steer, -1, 1) : 0;
    const handbrake = canDrive && input.handbrake;

    // Auto-release Neutral if race started without explicit releaseLaunch() call
    if (canDrive && this.launchRevActive) {
      this.launchRevActive = false;
      if (this.gear === 0) this.gear = 1;
    } else if (canDrive && this.gear === 0) {
      this.gear = 1;
    }

    // Snappy supercar pedal & handbrake response (~0.07s throttle ramp, ~0.075s brake ramp)
    this.pedalThrottle = moveToward(
      this.pedalThrottle,
      rawThrottle,
      safeDt * (rawThrottle > this.pedalThrottle ? 14.0 : 18.0)
    );
    this.pedalBrake = moveToward(
      this.pedalBrake,
      rawBrake,
      safeDt * (rawBrake > this.pedalBrake ? 13.0 : 18.0)
    );
    this.handbrakeLerp = moveToward(
      this.handbrakeLerp,
      handbrake ? 1 : 0,
      safeDt * (handbrake ? 16.0 : 8.5)
    );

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

    // Countdown launch timer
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

    const isProDrift = this.handlingMode === 'pro_drift';
    const allowFree360 = isProDrift || this.freeHeading360;

    // Nitro consumption & drift/draft recharge
    const useNitro = canDrive && input.nitro && this.nitro > 4;
    if (useNitro) {
      this.nitro = Math.max(0, this.nitro - safeDt * 26);
    } else {
      const betaAbs = Math.abs(Math.atan2(this.vy, Math.max(2.5, Math.abs(this.vx))));
      const driftBonus =
        Math.hypot(this.vx, this.vy) > 4 &&
        (betaAbs > 0.14 || (handbrake && Math.hypot(this.vx, this.vy) > 3))
          ? 16
          : 0;
      const regen = (drafting ? 16 : 6.2) + driftBonus;
      this.nitro = Math.min(this.stats.physNitroCap, this.nitro + safeDt * regen);
    }

    const centerSurface: SurfaceType = this.isAirborne ? 'gap' : frame.surface;
    const centerSurfaceMu = SURFACE_GRIP[centerSurface] ?? 1.0;

    // Steering rack & speed-progressive steering lock (0.50 rad at <10 m/s -> 0.19 rad at 80 m/s)
    const speedMagStart = Math.hypot(this.vx, this.vy);
    const steerTaper = smoothstep(10, 80, speedMagStart);
    const maxSteerAngle = handbrake
      ? 0.52 - steerTaper * 0.16
      : 0.50 - steerTaper * 0.31;
    const steerRate = Math.abs(steerInput) > 0.01 ? 11.5 : 15.0;
    this.smoothSteer += (steerInput - this.smoothSteer) * Math.min(1, safeDt * steerRate);
    // Physical steering angle: +delta = front wheels steered RIGHT
    const deltaCenter = this.smoothSteer * maxSteerAngle;
    // Three.js visual Y-rotation angle: right turn = negative Y rotation
    const wheelSteerVisual = -deltaCenter;
    // Cockpit steering wheel angle (+ = turned clockwise/right, radians)
    const steeringWheelAngle = this.smoothSteer * Math.PI * 1.1;

    // Pre-compute Ackermann front wheel angles (+ = right)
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

    // Full 360° Donut command detection (pro_drift mode, ANY speed 0..40+ m/s)
    const isDonutCommand =
      canDrive &&
      !this.isAirborne &&
      isProDrift &&
      handbrake &&
      rawThrottle > 0.5 &&
      Math.abs(steerInput) > 0.65 &&
      speedMagStart < 45;
    if (isDonutCommand) {
      this.donutHoldTime = Math.min(2.0, this.donutHoldTime + safeDt);
    } else {
      this.donutHoldTime = Math.max(0, this.donutHoldTime - safeDt * 4.5);
    }
    const donutDelayBlend = smoothstep(14, 24, speedMagStart);
    const donutRampStart = 0.36 * donutDelayBlend;
    const donutRampEnd = 0.22 + 0.48 * donutDelayBlend;
    const donutIntensity = isDonutCommand
      ? smoothstep(donutRampStart, donutRampEnd, this.donutHoldTime) *
        (1.0 - smoothstep(41, 47, speedMagStart))
      : 0;

    // Automatic 7-speed gearbox + instant Reverse <-> 1st transitions
    this.shiftCooldown = Math.max(0, this.shiftCooldown - safeDt);
    this.shiftTimer = Math.max(0, this.shiftTimer - safeDt);
    let justShiftedUp = false;
    let justShiftedDown = false;

    if (!canDrive) {
      if (!this.launchRevActive) {
        this.rpm += (this.idleRpm - this.rpm) * Math.min(1, safeDt * 8);
        this.rpmNorm = clamp((this.rpm - this.idleRpm) / (this.redlineRpm - this.idleRpm), 0, 1);
        this.turboBoost = moveToward(this.turboBoost, 0, safeDt * 5.0);
      }
    } else if (this.gear === -1) {
      if (this.pedalThrottle > 0.15 && this.vx >= -2.2) {
        this.gear = 1;
        this.shiftTimer = 0;
        this.shiftCooldown = 0.10;
      }
    } else if (this.vx <= 1.2 && rawBrake > 0.25 && rawThrottle < 0.1) {
      this.gear = -1;
      this.shiftTimer = 0;
      this.shiftCooldown = 0.10;
    }

    const activeRatio =
      this.gear === -1
        ? REVERSE_RATIO
        : GEAR_RATIOS[clamp(this.gear - 1, 0, GEAR_RATIOS.length - 1)];

    // Engine RPM coupled to driven wheels (skips idle drop during countdown launch rev)
    if (canDrive) {
      const wheelRpm = (Math.abs(this.vx) / (Math.PI * 2 * WHEEL_RADIUS_REAR)) * 60;
      const coupledRpm = wheelRpm * activeRatio * this.finalDrive;
      const isWheelspinLaunch = this.launchStatus === 'wheelspin' && this.launchTimer > 0;
      const clutchSlipRpm =
        this.gear !== 0 && this.pedalThrottle > 0.05 && (Math.abs(this.vx) < 15 || isDonutCommand)
          ? this.idleRpm + (isWheelspinLaunch || isDonutCommand ? 5800 : 3400) * this.pedalThrottle
          : this.idleRpm;
      const bogRpmCap =
        this.launchStatus === 'bog' && this.launchTimer > 0
          ? this.idleRpm + (this.redlineRpm - this.idleRpm) * (0.42 + 0.58 * (1 - this.launchBogSeverity * (this.launchTimer / 1.0)))
          : this.redlineRpm * 1.03;
      const targetRpm = clamp(
        Math.max(this.idleRpm, coupledRpm, clutchSlipRpm),
        this.idleRpm,
        Math.max(this.idleRpm + 800, bogRpmCap)
      );
      this.rpm += (targetRpm - this.rpm) * Math.min(1, safeDt * (this.shiftTimer > 0 ? 12 : 17));
      this.rpmNorm = clamp((this.rpm - this.idleRpm) / (this.redlineRpm - this.idleRpm), 0, 1);

      // Turbo boost spool (~0.21s build for punchier throttle response, crisp blow-off on lift/shift)
      const targetBoost =
        this.shiftTimer > 0
          ? this.turboBoost * 0.65
          : this.pedalThrottle * smoothstep(0.14, 0.52, this.rpmNorm) * (this.gear === -1 ? 0.65 : 1.0);
      const boostRate = targetBoost > this.turboBoost ? 4.8 : 6.8;
      this.turboBoost = moveToward(this.turboBoost, targetBoost, safeDt * boostRate);

      // Auto upshift & rev-matched downshift
      if (this.gear >= 1 && this.shiftCooldown <= 0 && !this.isAirborne) {
        if (
          this.rpmNorm >= 0.94 &&
          this.gear < GEAR_RATIOS.length &&
          this.vx > 7 &&
          this.pedalThrottle > 0.1
        ) {
          this.gear++;
          this.shiftTimer = this.shiftDurationSec; // ~65ms dual-clutch kick
          this.shiftCooldown = 0.24;
          this.turboBoost *= 0.72;
          justShiftedUp = true;
        } else if (this.rpmNorm <= 0.44 && this.gear > 1) {
          this.gear--;
          this.shiftTimer = this.shiftDurationSec * 0.65;
          this.shiftCooldown = 0.24;
          this.rpm = Math.min(this.redlineRpm * 0.95, this.rpm + 950); // auto rev-match blip
          this.rpmNorm = clamp((this.rpm - this.idleRpm) / (this.redlineRpm - this.idleRpm), 0, 1);
          justShiftedDown = true;
        }
      }
    }

    // Query per-wheel track surfaces once outside substep loop for split-mu shoulders, kerbs & marks
    const cosHPre = Math.cos(this.psi);
    const sinHPre = Math.sin(this.psi);
    let anyWheelOnKerb = Boolean(frame.onKerb) && !this.isAirborne && frame.surface !== 'gap';
    let dirtWheelCount = 0;
    let dryAsphaltWheelCount = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      // Wheel track offset accounting for car heading psi
      const localFwd = -w.localOffset.z; // +lf front, -lr rear
      const localRight = w.localOffset.x; // -left, +right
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
        if (wSurf === 'dirt') {
          dirtWheelCount++;
        } else if (wSurf === 'asphalt' || wSurf === 'skyway' || wSurf === 'orange_ramp') {
          dryAsphaltWheelCount++;
        }
      }
      this.wSurfaceCache[i] = wSurf;
      this.wPrevBumpY[i] = this.wBumpY[i];
      this.wBumpY[i] = wf.roadBumpY;
      this.wGroundedCache[i] = !this.isAirborne && wSurf !== 'gap' ? 1 : 0;
      const nLen = Math.hypot(wf.up.x, wf.up.y, wf.up.z) || 1;
      this.wNormalX[i] = wf.up.x / nLen;
      this.wNormalY[i] = wf.up.y / nLen;
      this.wNormalZ[i] = wf.up.z / nLen;
    }

    // Launch control modifiers
    const isPerfectLaunch = this.launchStatus === 'perfect' && this.launchTimer > 0;
    const isWheelspinLaunch = this.launchStatus === 'wheelspin' && this.launchTimer > 0;
    const isBogLaunch = this.launchStatus === 'bog' && this.launchTimer > 0;

    // Torque & engine force request
    const shiftTorqueScale = this.shiftTimer > 0 ? 0.18 : 1.0; // crisp dual-clutch cut
    const turboTorqueMult = 0.88 + 0.16 * this.turboBoost;
    const launchTorqueMult = isPerfectLaunch
      ? 1.12
      : isBogLaunch
      ? Math.max(0.28, 1.0 - 0.72 * this.launchBogSeverity * clamp(this.launchTimer / 0.85, 0, 1))
      : 1.0;
    const effectiveTorque =
      this.peakEngineTorqueNm *
      torqueCurve(this.rpmNorm) *
      shiftTorqueScale *
      turboTorqueMult *
      launchTorqueMult *
      (drafting ? 1.16 : 1.0);

    const activeRatioPost =
      this.gear === -1
        ? REVERSE_RATIO
        : GEAR_RATIOS[clamp(this.gear - 1, 0, GEAR_RATIOS.length - 1)];

    // Longitudinal drive & foot-brake requests (distributed to 4 wheels inside substep)
    let rawDriveForceN = 0;
    let rawFootBrakeN = 0;
    let isBraking = false;
    let isReversing = false;

    if (canDrive && !this.isAirborne) {
      if (this.gear === -1) {
        isReversing = this.pedalBrake > 0.05 || this.vx < -0.25;
        if (this.pedalBrake > 0 && this.vx > -22) {
          const revTorqueForce =
            (-effectiveTorque * REVERSE_RATIO * this.finalDrive * DRIVETRAIN_EFF * this.pedalBrake * 0.92) /
            WHEEL_RADIUS_REAR;
          // Guarantee crisp -14 m/s² initial reverse pull for instant post-crash wall recovery
          const revPullFloor = -this.massKg * 14.0 * this.pedalBrake * (1 - clamp(Math.abs(this.vx) / 26, 0, 0.62));
          rawDriveForceN = Math.min(revTorqueForce, revPullFloor);
        }
        if (this.pedalThrottle > 0 && this.vx < -0.1) {
          rawFootBrakeN = this.brakeForceMaxN * this.pedalThrottle * 1.15;
          isBraking = true;
        }
      } else {
        if (this.pedalThrottle > 0) {
          rawDriveForceN =
            (effectiveTorque * activeRatioPost * this.finalDrive * DRIVETRAIN_EFF * this.pedalThrottle) /
            WHEEL_RADIUS_REAR;
        }
        if (this.pedalBrake > 0 && this.vx > 0.12) {
          rawFootBrakeN = this.brakeForceMaxN * this.pedalBrake;
          isBraking = true;
        }
      }
      if (handbrake && speedMagStart > 0.5 && !isDonutCommand) {
        isBraking = true;
      }
    }

    // Extra boost pad / nitro propulsion (independent of tire slip ceiling for arcade thrill)
    let extraPropulsionN = 0;
    if (isBoosting) extraPropulsionN += this.massKg * 19.5;
    if (useNitro) extraPropulsionN += this.massKg * (this.stats.physNitroBoost * 0.44);

    // Soft top-speed ceiling honoring upgrades + boost/nitro/drafting
    let softTopSpeed = this.stats.physTopSpeedMs;
    if (isBoosting) softTopSpeed += 25;
    if (useNitro) softTopSpeed += 17;
    if (drafting) softTopSpeed += 9;
    if (frame.isLoop) softTopSpeed = Math.max(softTopSpeed, 86);

    // -----------------------------------------------------------------------
    // 4-substep rigid-body chassis + Pacejka 4-wheel tire + Kamm's circle solver
    // -----------------------------------------------------------------------
    const subDt = safeDt / PHYSICS_SUBSTEPS;
    const cornerMass = this.massKg * 0.25;
    const staticWeight = this.massKg * WEIGHT_GRAVITY;
    const nominalWheelFz = staticWeight * 0.25;
    const minWheelFz = staticWeight * 0.06;
    const maxWheelFz = staticWeight * 1.6;
    const betaDegStart =
      speedMagStart > 2.0
        ? Math.abs(Math.atan2(this.vy, Math.max(2.0, Math.abs(this.vx)))) * (180 / Math.PI)
        : 0;
    const powerOversteer =
      !this.isAirborne &&
      this.handbrakeLerp < 0.2 &&
      this.pedalThrottle > (isProDrift ? 0.60 : 0.72) &&
      Math.abs(this.smoothSteer) > (isProDrift ? 0.40 : 0.45) &&
      speedMagStart > (isProDrift ? 12 : 16)
        ? smoothstep(isProDrift ? 0.60 : 0.72, 1.0, this.pedalThrottle) *
          smoothstep(isProDrift ? 0.40 : 0.45, 0.88, Math.abs(this.smoothSteer))
        : 0;
    const activeThrottleDrift =
      isProDrift &&
      !this.isAirborne &&
      this.pedalThrottle > 0.25 &&
      speedMagStart > 10 &&
      betaDegStart > 15
        ? smoothstep(15, 28, betaDegStart) * smoothstep(0.25, 0.65, this.pedalThrottle)
        : 0;

    let targetRearGrip = 1.0;
    if (isProDrift) {
      if (donutIntensity > 0.01) {
        targetRearGrip = 1.0 - (1.0 - 0.22) * donutIntensity; // -> 0.22 for crisp 360° donuts
      } else {
        targetRearGrip = Math.min(
          1.0 - 0.56 * this.handbrakeLerp,       // -> 0.44 on handbrake drift
          1.0 - 0.50 * powerOversteer,           // -> 0.50 on throttle+steer drift initiation
          1.0 - 0.52 * activeThrottleDrift       // -> 0.48 while holding a sweeping pro drift
        );
      }
    } else {
      targetRearGrip = Math.min(
        1.0 - 0.36 * this.handbrakeLerp, // grip mode: controlled 15°-38° slide
        1.0 - 0.22 * powerOversteer
      );
    }
    // Snap down swiftly into drift, recover smoothly over ~0.28s (even crisper straight-out catch after donut)
    const straighteningOut =
      !isDonutCommand &&
      this.handbrakeLerp < 0.12 &&
      Math.abs(steerInput) < 0.12 &&
      this.donutHoldTime > 0.01;
    const rearGripRate =
      targetRearGrip < this.rearGripScale ? 7.2 : straighteningOut ? 4.8 : 2.8;
    this.rearGripScale = moveToward(this.rearGripScale, targetRearGrip, safeDt * rearGripRate);
    const hbRearGripMult = this.rearGripScale;

    // During powered donuts, release rear lock brake so rear tires spin wildly into burnout rings!
    const hbBrakeForceTotal =
      isDonutCommand && donutIntensity > 0.15
        ? 0
        : this.brakeForceMaxN * 0.28 * this.handbrakeLerp;

    // Drivetrain bias (rear-biased / pure RWD in donuts & pro drifts for whip-snappy rotation)
    const frontDriveShare =
      this.gear === -1
        ? 0.50
        : isDonutCommand && donutIntensity > 0.1
        ? 0.0
        : this.handbrakeLerp > 0.25
        ? Math.min(this.awdFrontBias, 0.06)
        : activeThrottleDrift > 0.2
        ? this.awdFrontBias * 0.35
        : isWheelspinLaunch
        ? Math.min(this.awdFrontBias, 0.10)
        : this.awdFrontBias;
    const rearDriveShare = 1.0 - frontDriveShare;

    // Impact accumulators across substeps
    let impactIntensity = this.pendingImpactIntensity;
    let impactSide = this.pendingImpactSide;
    this.pendingImpactIntensity = 0;
    this.pendingImpactSide = 0;

    let anyAbsActive = false;
    let anyTcsActive = false;
    let lastLongAccel = this.longAccelSmoothed;
    let lastLatAccel = this.latAccelSmoothed;
    let lastBrakeForceTotalUsed = 0;
    let maxSuspVelPeak = 0;

    const absPulseFreq = 14.0;
    const absWave = Math.sin(this.simTime * Math.PI * 2 * absPulseFreq);
    const absFactor = 0.88 + 0.08 * absWave; // subtle 14 Hz ABS modulation (0.80..0.96)

    const curCurvature = frame.curvature;
    const railD = frame.inTunnel
      ? Math.max(CAR_HALF_W + 0.10, frame.width * 0.5 - 0.14)
      : Math.max(
          CAR_HALF_W + 0.25,
          frame.width * 0.5 + (frame.shoulderWidth > 0 ? frame.shoulderWidth * 0.65 : 0) - 0.16
        );

    for (let stepIdx = 0; stepIdx < PHYSICS_SUBSTEPS; stepIdx++) {
      if (this.isAirborne) {
        // Ballistic air drag & subtle mid-air yaw control
        const airSpeed = Math.hypot(this.vx, this.vy);
        const dragA = (this.aeroDragK * airSpeed * airSpeed) / this.massKg;
        if (airSpeed > 0.1) {
          this.vx -= (this.vx / airSpeed) * dragA * subDt;
          this.vy -= (this.vy / airSpeed) * dragA * subDt;
        }
        this.vx += (extraPropulsionN / this.massKg) * subDt;
        this.yawRate += (this.smoothSteer * 0.25 - this.yawRate) * Math.min(1, subDt * 2.5);
        this.psi = allowFree360
          ? this.wrapAnglePi(this.psi + this.yawRate * subDt)
          : clamp(this.psi + this.yawRate * subDt, -MAX_HEADING_SLIP_RAD, MAX_HEADING_SLIP_RAD);

        const cosP = Math.cos(this.psi);
        const sinP = Math.sin(this.psi);
        const vAlong = this.vx * cosP - this.vy * sinP;
        const vAcross = this.vx * sinP + this.vy * cosP;
        this.s = this.wrapOrClampS(this.s + vAlong * subDt);
        this.d += vAcross * subDt;
        this.psi -= vAlong * curCurvature * subDt * 0.25;
        if (allowFree360) this.psi = this.wrapAnglePi(this.psi);

        lastLongAccel = 0;
        lastLatAccel = 0;
        for (let i = 0; i < 4; i++) {
          this.wFz[i] = 0;
          this.wFxReq[i] = 0;
          this.wFxAct[i] = 0;
          this.wFmax[i] = 0;
          this.wSlipAngle[i] = 0;
          this.wAbsActive[i] = 0;
          this.wTcsActive[i] = 0;
          this.wLocked[i] = 0;
          this.wSpinning[i] = 0;
        }
      } else {
        const vxAbs = Math.abs(this.vx);
        const speedSign = this.vx >= 0 ? 1 : -1;

        // STRICT REALISM: Parked car with steering turned produces ZERO sideways slide & ZERO yaw!
        const isStationaryLocked =
          !isDonutCommand &&
          vxAbs < 0.08 &&
          Math.abs(this.vy) < 0.08 &&
          Math.abs(rawDriveForceN) < 1 &&
          Math.abs(extraPropulsionN) < 1 &&
          this.externalImpulseTimer <= 0;

        if (!canDrive || isStationaryLocked) {
          if (!canDrive) {
            // Smooth halt during countdown / finish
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
            this.wFz[i] = staticWeight * (i < 2 ? this.frontWeightFrac : 1 - this.frontWeightFrac) * 0.5;
            this.wFxReq[i] = 0;
            this.wFxAct[i] = 0;
            this.wFmax[i] = this.baseTireMu * centerSurfaceMu * this.wFz[i];
            this.wSlipAngle[i] = 0;
            this.wAbsActive[i] = 0;
            this.wTcsActive[i] = 0;
            this.wLocked[i] = 0;
            this.wSpinning[i] = 0;
          }
        } else {
          // 1) Dynamic 4-wheel normal loads (static weight + aero downforce + longitudinal & lateral transfer)
          const downforceN =
            this.downforceCoeff * vxAbs * vxAbs + (frame.isLoop ? this.massKg * 18 : 0);
          const fzFrontBase = staticWeight * this.frontWeightFrac + downforceN * FRONT_DOWNFORCE_BIAS;
          const fzRearBase = staticWeight * (1 - this.frontWeightFrac) + downforceN * REAR_DOWNFORCE_BIAS;

          const dFzLong = (this.massKg * this.longAccelSmoothed * CG_HEIGHT) / this.wheelbase;
          const fzFrontAxle = clamp(fzFrontBase - dFzLong, staticWeight * 0.14, staticWeight * 1.9);
          const fzRearAxle = clamp(fzRearBase + dFzLong, staticWeight * 0.14, staticWeight * 1.9);

          // Turning right (latAccel > 0) shifts load onto LEFT (outer) tires
          const dFzLat = (this.massKg * this.latAccelSmoothed * CG_HEIGHT) / this.trackWidth;
          this.wFz[0] = clamp(fzFrontAxle * 0.5 + dFzLat * FRONT_ROLL_BIAS, minWheelFz, maxWheelFz);
          this.wFz[1] = clamp(fzFrontAxle * 0.5 - dFzLat * FRONT_ROLL_BIAS, minWheelFz, maxWheelFz);
          this.wFz[2] = clamp(fzRearAxle * 0.5 + dFzLat * REAR_ROLL_BIAS, minWheelFz, maxWheelFz);
          this.wFz[3] = clamp(fzRearAxle * 0.5 - dFzLat * REAR_ROLL_BIAS, minWheelFz, maxWheelFz);

          // 2) Per-wheel Pacejka tire forces + Kamm's Friction Circle
          let sumFxChassis = 0;
          let sumFyChassis = 0;
          let sumMz = 0;
          let stepBrakeUsed = 0;

          const perfectLaunchGrip = isPerfectLaunch ? 1.12 : 1.0;

          for (let i = 0; i < 4; i++) {
            const w = this.wheels[i];
            const wSurf = this.wSurfaceCache[i];
            const wSurfMu = wSurf === 'gap' ? 0 : SURFACE_GRIP[wSurf];
            const fz = this.wFz[i];

            // Subtle tire load sensitivity (preserves crisp front trail-braking bite)
            const loadRatio = clamp(fz / nominalWheelFz, 0.3, 2.5);
            const loadSens = clamp(1.0 - 0.04 * (loadRatio - 1.0), 0.89, 1.05);
            const launchMuBoost = !w.isFront
              ? isWheelspinLaunch
                ? 0.84
                : perfectLaunchGrip
              : 1.0;
            const muTotal = this.baseTireMu * wSurfMu * loadSens * launchMuBoost;
            const fMax = muTotal * fz;
            const rearLatScale = !w.isFront ? hbRearGripMult : 1.0;
            const fMaxLat = fMax * rearLatScale;

            this.wFmax[i] = fMax;

            // Requested longitudinal force at this wheel
            const driveFrac = w.isFront ? frontDriveShare * 0.5 : rearDriveShare * 0.5;
            let fxReq = rawDriveForceN * driveFrac;

            // Foot brake bias (65% front / 35% rear)
            const brakeFrac = w.isFront ? FRONT_BRAKE_BIAS * 0.5 : REAR_BRAKE_BIAS * 0.5;
            let wheelBrakeReq = rawFootBrakeN * brakeFrac;

            // Handbrake rear lock torque
            const isHbRear = !w.isFront && this.handbrakeLerp > 0.05 && vxAbs > 0.4;
            const hbTorqueN = isHbRear ? hbBrakeForceTotal * 0.5 : 0;

            let wheelAbs = 0;
            let wheelTcs = 0;
            let wheelLocked = 0;
            let wheelSpinning = 0;

            // ABS modulates foot braking near optimal friction peak so front wheels keep steering;
            // when ABS is disabled in Settings, exceeding tire grip causes real wheel lockup!
            if (wheelBrakeReq > 0.01 && fMax > 10) {
              if (wheelBrakeReq > fMax * 0.94) {
                if (this.absEnabled) {
                  wheelBrakeReq = fMax * absFactor;
                  wheelAbs = 1;
                  anyAbsActive = true;
                } else {
                  wheelBrakeReq = fMax * 0.86; // locked sliding tire loses ~14% grip vs peak!
                  wheelLocked = 1;
                }
              }
              stepBrakeUsed += wheelBrakeReq;
            }
            if (hbTorqueN > 0.01) {
              stepBrakeUsed += Math.min(hbTorqueN, fMax);
              if (this.handbrakeLerp > 0.45 && vxAbs > 2.2 && !(isDonutCommand && donutIntensity > 0.15)) {
                wheelLocked = 1;
              }
            }

            // Combine drive and braking opposing velocity
            const brakeSigned = vxAbs > 0.06 ? (wheelBrakeReq + hbTorqueN) * speedSign : 0;
            fxReq -= brakeSigned;

            // Traction Control (TCS): tames excess wheelspin during normal driving when enabled;
            // when disabled (or during Handbrake Drift / Donut / Over-Rev Launch), pure wheelspin occurs!
            const allowBurnout =
              !this.tcsEnabled ||
              (!w.isFront && (this.handbrakeLerp > 0.25 || isDonutCommand || activeThrottleDrift > 0.2)) ||
              (!w.isFront && isWheelspinLaunch);
            if (Math.abs(rawDriveForceN) > 1 && wheelBrakeReq < 1 && hbTorqueN < 1 && fMax > 10) {
              const tcsLimit = Math.abs(this.smoothSteer) > 0.35 ? fMax * 1.12 : fMax * 1.08;
              if (Math.abs(fxReq) > tcsLimit) {
                if (allowBurnout) {
                  wheelSpinning = 1;
                } else {
                  // Allow slight exhilarating slip while preventing wild spinout
                  fxReq = Math.sign(fxReq) * (fMax * 1.04);
                  wheelTcs = 1;
                  anyTcsActive = true;
                  if (
                    !w.isFront &&
                    (Math.abs(this.smoothSteer) > 0.48 || wSurfMu < 0.82) &&
                    Math.abs(rawDriveForceN * driveFrac) > fMax * 1.18 &&
                    vxAbs < 26
                  ) {
                    wheelSpinning = 1;
                  }
                }
              }
            }

            if (isWheelspinLaunch && !w.isFront && this.pedalThrottle > 0.25 && vxAbs < 24) {
              wheelSpinning = 1;
            }
            if (isDonutCommand && donutIntensity > 0.1 && !w.isFront) {
              wheelSpinning = 1;
              wheelLocked = 0;
            }

            this.wFxReq[i] = rawDriveForceN * driveFrac - brakeSigned;
            this.wAbsActive[i] = wheelAbs;
            this.wTcsActive[i] = wheelTcs;
            this.wLocked[i] = wheelLocked;
            this.wSpinning[i] = wheelSpinning;

            // Wheel velocity in chassis local frame (z_i positive forward, x_i positive right)
            const xI = w.isLeft ? -this.frontHalfX : this.frontHalfX;
            const zI = w.isFront ? this.lf : -this.lr;
            const vLongWheel = this.vx - this.yawRate * xI;
            const vLatWheel = this.vy + this.yawRate * zI;

            // Rotate into tire local frame (exact for both forward & reverse!)
            const dI = this.wSteerRad[i];
            const cosD = Math.cos(dI);
            const sinD = Math.sin(dI);
            const vTireLong = vLongWheel * cosD + vLatWheel * sinD;
            const vTireLat = -vLongWheel * sinD + vLatWheel * cosD;

            const alpha = Math.atan2(vTireLat, Math.max(1.5, Math.abs(vTireLong)));
            this.wSlipAngle[i] = alpha;

            // Smooth progressive Pacejka stiffness & shape (immediate predictable bite, zero twitch)
            let pB = w.isFront ? 7.6 : 8.2;
            let pC = 1.38;
            if (wSurf === 'dirt') {
              pB = w.isFront ? 5.2 : 5.6;
              pC = 1.25;
            } else if (wSurf === 'wet_asphalt') {
              pB = w.isFront ? 6.6 : 7.1;
              pC = 1.32;
            }
            const fyRaw = -fMaxLat * pacejka(alpha, pB, pC, 1.0);

            // Kamm's Friction Circle (combined longitudinal + lateral traction limit;
            // pro drift cars preserve strong wheelspin thrust while sliding sideways)
            let fxAct = fxReq;
            let fyAct = fyRaw;
            if (fMax > 1) {
              const ux = fxReq / fMax;
              const uy = fMaxLat > 1 ? fyRaw / fMaxLat : 0;
              const combMag = Math.hypot(ux, uy);
              if (combMag > 1.0) {
                const inv = 1.0 / combMag;
                const keepThrust =
                  isProDrift && !w.isFront && this.pedalThrottle > 0.35 && fxReq > 0 && !isDonutCommand
                    ? Math.min(1.0, inv * 1.24)
                    : inv;
                fxAct = fxReq * keepThrust;
                fyAct = fyRaw * inv;
              }
            } else {
              fxAct = 0;
              fyAct = 0;
            }

            this.wFxAct[i] = fxAct;

            // Transform forces from tire frame back to chassis frame
            const fxChassis = fxAct * cosD - fyAct * sinD;
            const fyChassis = fxAct * sinD + fyAct * cosD;

            sumFxChassis += fxChassis;
            sumFyChassis += fyChassis;
            sumMz += zI * fyChassis - xI * fxChassis;
          }

          // Aerodynamic drag & rolling resistance
          const aeroDragN = this.aeroDragK * vxAbs * vxAbs * speedSign;
          const rollCoeff =
            centerSurface === 'dirt' ? 0.048 : centerSurface === 'wet_asphalt' ? 0.019 : 0.015;
          const rollingResN = vxAbs < 0.05 ? 0 : rollCoeff * staticWeight * speedSign;

          let netFx = sumFxChassis + extraPropulsionN - aeroDragN - rollingResN;
          let netFy = sumFyChassis;

          // Keep instant reverse recovery responsive even on low-grip dirt shoulders
          if (this.gear === -1 && this.pedalBrake > 0.2 && this.vx > -14) {
            const minRevForce = -this.massKg * 12.8 * this.pedalBrake * (1 - clamp(Math.abs(this.vx) / 22, 0, 0.55));
            if (netFx > minRevForce) netFx = minRevForce;
          }

          // Forza-style drift momentum assist so deep 30°–65° arcs carry exhilarating speed
          const speedPreStep = Math.hypot(this.vx, this.vy);
          const betaNow = Math.atan2(this.vy, Math.max(2.0, vxAbs));
          const betaAbs = Math.abs(betaNow);
          const betaDeg = betaAbs * (180 / Math.PI);

          if (
            isProDrift &&
            !isDonutCommand &&
            this.pedalThrottle > 0.25 &&
            speedPreStep > 8 &&
            betaDeg > 14
          ) {
            const driftMomN =
              smoothstep(14, 34, betaDeg) *
              this.pedalThrottle *
              this.massKg *
              5.8 *
              Math.sin(clamp(betaAbs, 0, 1.18));
            netFx += (this.vx / speedPreStep) * driftMomN;
            netFy += (this.vy / speedPreStep) * driftMomN;
          }

          // Tighten sustained 360° donuts into smoky rings (after 0.36s so quick drift taps keep speed!)
          if (isDonutCommand && donutIntensity > 0.1) {
            const donutTargetSpeed = 7.4;
            if (this.donutHoldTime > 0.36 && speedPreStep > donutTargetSpeed + 1.0) {
              const bleed = (speedPreStep - donutTargetSpeed) * 2.15 * this.massKg;
              netFx -= (this.vx / speedPreStep) * bleed;
              netFy -= (this.vy / speedPreStep) * bleed;
            }
            // Keep donut forward momentum positive around the nose so vx never flips backwards
            if (this.vx < 5.6) {
              netFx += (5.6 - this.vx) * 2.8 * this.massKg * donutIntensity;
            }
          }

          // Authentic Yaw-Rate Damping, Forza-Style Pro Drift Angle Assist & 360° Donut Burnout Torque
          let mzAssist = 0;
          if (isDonutCommand && donutIntensity > 0.05) {
            const steerSign = Math.sign(this.smoothSteer || steerInput || 1);
            // Burnout yaw torque in steer direction (zero spin-save damper while holding HB+Throttle+Steer!)
            const donutTorque = steerSign * (9200 + this.pedalThrottle * 5500) * donutIntensity;
            const donutDamp = (3550 + vxAbs * 24) * this.yawRate;
            mzAssist = donutTorque - donutDamp;
          } else if (this.vx < -0.5) {
            // Reverse yaw stability: tame inherently unstable backward shopping-cart oversteer
            // so backing out of crashes feels effortless, crisp, and predictable!
            const dSideRev = this.d >= 0 ? 1 : -1;
            const nearWallEscaping =
              (this.wallReleaseTimer > 0 || Math.abs(this.d) > frame.width * 0.16) &&
              steerInput * (this.wallReleaseTimer > 0 ? this.lastWallSide : dSideRev) < 0 &&
              Math.sin(this.psi) * (this.wallReleaseTimer > 0 ? this.lastWallSide : dSideRev) > -0.15;
            if (nearWallEscaping) {
              const escSide = this.wallReleaseTimer > 0 ? this.lastWallSide : dSideRev;
              // Smoothly orient nose parallel/away from wall instead of whipping it back in!
              const targetYaw = -escSide * 0.75 * clamp(Math.abs(this.smoothSteer), 0.3, 1.0);
              mzAssist += (targetYaw - this.yawRate) * 7800;
            } else {
              // Clean damped reverse steering
              const desiredRevYaw = clamp((this.vx / this.wheelbase) * tanD * 0.65, -1.6, 1.6);
              mzAssist += (desiredRevYaw - this.yawRate) * 6800;
            }
            // Cancel excessive reverse lateral slide
            netFy -= this.vy * this.massKg * 3.5;
          } else if (this.vx > 2.5 || (isProDrift && this.gear >= 1 && this.donutHoldTime > 0.01 && Math.abs(this.yawRate) > 0.2)) {
            const isCounterSteering =
              betaAbs > 0.10 &&
              Math.abs(deltaCenter) > 0.03 &&
              Math.sign(deltaCenter) === Math.sign(betaNow);

            if (isProDrift) {
              // Crisp tail-out initiation whip on handbrake or aggressive power+steer
              if (this.handbrakeLerp > 0.30 && Math.abs(deltaCenter) > 0.04 && betaDeg < 32) {
                mzAssist += Math.sign(deltaCenter) * (2650 + vxAbs * 44) * this.handbrakeLerp;
              } else if (powerOversteer > 0.25 && betaDeg < 28) {
                mzAssist += Math.sign(deltaCenter) * (1550 + vxAbs * 22) * powerOversteer;
              }

              if (isCounterSteering && this.pedalThrottle > 0.22 && betaDeg > 12) {
                // Forza-style Drift Angle Assist stabilizes sweeping 28°–62° heroic arcs
                const csMag = clamp(Math.abs(this.smoothSteer), 0, 1);
                const targetBetaDeg = 56 - csMag * 18; // ~56° light CS -> ~38° full lock CS
                const errRad = (betaDeg - targetBetaDeg) * (Math.PI / 180);
                mzAssist += Math.sign(betaNow) * errRad * (22000 + vxAbs * 220);
                mzAssist -= (3650 + vxAbs * 28 + (betaDeg > 52 ? (betaDeg - 52) * 1450 : 0)) * this.yawRate;
              } else {
                const baseYawDamp = 2250 + vxAbs * 26;
                const highSlipSaveDamp = betaDeg > 54 ? (betaDeg - 54) * 1400 : 0;
                const releaseCatchDamp =
                  this.handbrakeLerp < 0.12 && Math.abs(steerInput) < 0.08 ? 4200 : 0;
                mzAssist -= (baseYawDamp + highSlipSaveDamp + releaseCatchDamp) * this.yawRate;

                // Soft catch only past 58° (leaves full 28°–58° pro drift range silky & unrestricted!)
                if (betaDeg > 58) {
                  const overRad = betaAbs - 58 * (Math.PI / 180);
                  mzAssist += Math.sign(betaNow) * overRad * (32000 + vxAbs * 280);
                }
                // Crisp self-centering catch when releasing handbrake & steering straight
                if (Math.abs(steerInput) < 0.05 && this.handbrakeLerp < 0.12 && betaDeg < 62) {
                  mzAssist += Math.sign(betaNow) * betaAbs * (3200 + vxAbs * 24);
                }
              }
            } else {
              // Grip mode: tight high-speed stability and controlled mild slides (15°–38°)
              const baseYawDamp = 2850 + vxAbs * 34;
              const mildDriftDamp = betaDeg > 20 ? (betaDeg - 20) * 420 : 0;
              const highSlipSaveDamp = betaDeg > 34 ? (betaDeg - 34) * 1450 : 0;
              const counterAssistDamp = isCounterSteering ? 3000 : 0;
              mzAssist -= (baseYawDamp + mildDriftDamp + highSlipSaveDamp + counterAssistDamp) * this.yawRate;

              if (betaDeg > 34) {
                const overRad = betaAbs - 34 * (Math.PI / 180);
                mzAssist += Math.sign(betaNow) * overRad * (28000 + vxAbs * 280);
              }

              if (Math.abs(steerInput) < 0.04 && this.handbrakeLerp < 0.15 && betaDeg < 22) {
                mzAssist += Math.sign(betaNow) * betaAbs * 1650;
              }

              if (this.handbrakeLerp > 0.35 && Math.abs(deltaCenter) > 0.04 && betaDeg < 18) {
                mzAssist += Math.sign(deltaCenter) * (1700 + vxAbs * 32) * this.handbrakeLerp;
              }
            }

            // Soft recovery torque near extreme ±55°..±72° heading ONLY in competitive grip race mode
            if (!allowFree360 && Math.abs(this.psi) > 0.96) {
              const over = Math.abs(this.psi) - 0.96;
              mzAssist -= Math.sign(this.psi) * over * 26000;
            }
          } else {
            // Low-speed yaw damping
            mzAssist -= 1100 * this.yawRate;
          }

          // Rigid-body Euler equations in rotating car frame (with Coriolis terms!)
          const ax = netFx / this.massKg + this.vy * this.yawRate;
          const ay = netFy / this.massKg - this.vx * this.yawRate;
          const alphaYaw = (sumMz + mzAssist) / this.yawInertia;

          const prevVx = this.vx;

          const vxNext = this.vx + ax * subDt;
          const vyDyn = this.vy + ay * subDt;
          const yawDyn = this.yawRate + alphaYaw * subDt;

          // Smooth blend: Ackermann kinematic bicycle at creeping speeds ->
          // Full 4-wheel dynamic Pacejka tire model at driving speeds, drifts & donuts!
          const dynBlend =
            isDonutCommand && donutIntensity > 0.08
              ? 1.0
              : Math.max(smoothstep(0.6, 8.5, vxAbs), smoothstep(10, 22, betaDeg));
          let yawKin = (this.vx / this.wheelbase) * tanD;
          const vyKin = 0;

          // Keep reverse yaw controllable (avoid shopping-cart snap-in when reversing from a crash)
          const dSide = this.d >= 0 ? 1 : -1;
          const escSide = this.wallReleaseTimer > 0 ? this.lastWallSide : dSide;
          const noseFacingWall =
            Math.abs(this.d) > frame.width * 0.16 &&
            Math.sin(this.psi) * escSide > -0.10;
          if (
            (this.wallReleaseTimer > 0 || noseFacingWall) &&
            this.vx < -0.2 &&
            steerInput * escSide < 0 &&
            speedPreStep < 18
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

          // Soft top-speed ceiling & reverse cap (-18 m/s controllable reverse)
          if (this.vx > softTopSpeed) {
            this.vx += (softTopSpeed - this.vx) * Math.min(1, subDt * 4.0);
          }
          if (this.vx < -18) {
            this.vx = -18;
          }
          if (
            this.gear >= 1 &&
            rawThrottle === 0 &&
            rawBrake > 0 &&
            Math.abs(this.vx) < 0.22 &&
            Math.abs(prevVx) <= 0.25
          ) {
            this.vx = 0;
            this.vy = 0;
            this.yawRate = 0;
          }
          // Keep centripetal momentum around 360° vertical loop
          if (frame.isLoop && this.vx < 58 && canDrive) {
            this.vx = Math.min(58, this.vx + 28 * subDt);
          }

          // Track pure tire-generated accelerations (remove Coriolis for chassis weight transfer!)
          lastLongAccel = clamp(netFx / this.massKg, -24, 24);
          lastLatAccel = clamp(netFy / this.massKg, -32, 32);
          lastBrakeForceTotalUsed = stepBrakeUsed;

          // Damp tiny numerical noise when almost stopped
          if (Math.abs(this.vx) < 0.04 && Math.abs(rawDriveForceN) < 1 && this.externalImpulseTimer <= 0) {
            this.vx = 0;
            this.vy = 0;
            this.yawRate = 0;
          }

          // Project car-frame velocity cleanly into track tangent/right frame
          const cosP = Math.cos(this.psi);
          const sinP = Math.sin(this.psi);
          const vAlongTrack = this.vx * cosP - this.vy * sinP;
          const vAcrossTrack = this.vx * sinP + this.vy * cosP;

          // Frenet-Serret curvature correction (inner lane covers shorter arc length)
          const arcFactor = clamp(1 - this.d * curCurvature, 0.6, 1.6);
          this.s = this.wrapOrClampS(this.s + (vAlongTrack / arcFactor) * subDt);
          this.d += vAcrossTrack * subDt;
          // Track bends right (curvature > 0) => nose points left relative to tangent if not steered!
          this.psi += (this.yawRate - vAlongTrack * curCurvature) * subDt;

          // Full 360° heading wrap in pro_drift & freeHeading360; soft ±72° guard only in competitive grip races
          if (allowFree360) {
            this.psi = this.wrapAnglePi(this.psi);
          } else if (Math.abs(this.psi) > MAX_HEADING_SLIP_RAD) {
            const sgn = Math.sign(this.psi);
            this.psi = sgn * MAX_HEADING_SLIP_RAD;
            if (Math.sign(this.yawRate) === sgn) {
              this.yawRate *= 0.2;
            }
          }
        }
      }

      // Exact 4-Corner Oriented Bounding Box (OBB) guardrail collision response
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
          const cornerD = this.d + sx * CAR_HALF_W * cosP + sz * CAR_HALF_L * sinP;
          const pen = Math.abs(cornerD) - railD;
          if (pen > maxPen) {
            maxPen = pen;
            worstSide = cornerD >= 0 ? 1 : -1;
            worstSx = sx;
            worstSz = sz;
            worstCornerVAcross =
              vAcross + sz * CAR_HALF_L * cosP * this.yawRate - sx * CAR_HALF_W * sinP * this.yawRate;
          }
        }

        if (maxPen > 0 && worstSide !== 0) {
          this.wallReleaseTimer = 0.45;
          this.lastWallSide = worstSide;

          // Immediately push chassis strictly inside railD - 0.08 release margin (zero next-frame re-snag!)
          const maxSafeMargin = Math.max(0, Math.min(0.08, railD - CAR_HALF_W - 0.02));
          this.d -= worstSide * (maxPen + maxSafeMargin);

          // Verify extra margin never pushed opposite side beyond -railD on ultra-narrow segments
          let oppPen = 0;
          for (let cIdx = 0; cIdx < 4; cIdx++) {
            const corner = OBB_CORNERS[cIdx];
            const cD = this.d + corner[0] * CAR_HALF_W * cosP + corner[1] * CAR_HALF_L * sinP;
            if (Math.abs(cD) > railD && Math.sign(cD) === -worstSide) {
              oppPen = Math.max(oppPen, Math.abs(cD) - railD);
            }
          }
          if (oppPen > 0) this.d += worstSide * oppPen;

          const speedPreHit = Math.hypot(vAlong, vAcross);
          const wantsRelease =
            speedPreHit < 14 && (steerInput * worstSide < 0 || rawBrake > 0.5);

          if (worstCornerVAcross * worstSide > 0 || wantsRelease) {
            const hitSpeed = Math.max(0, worstCornerVAcross * worstSide);
            const vAcrossNew =
              vAcross * worstSide > 0
                ? wantsRelease
                  ? -worstSide * 0.25
                  : -worstSide * Math.min(4.0, Math.abs(vAcross) * 0.18)
                : wantsRelease
                ? vAcross
                : vAcross - worstSide * Math.min(1.6, hitSpeed * 0.18);

            // Tangential scrape drag disabled when player is actively reversing or steering away at low speed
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

            // Realistic glancing yaw impulse valid across full 360° headings
            const rAlong = worstSz * CAR_HALF_L * cosP - worstSx * CAR_HALF_W * sinP;
            const glanceDir = Math.abs(rAlong) > 0.05 ? -Math.sign(rAlong) * worstSide : -worstSz * worstSide;
            const yawKickMag = clamp(
              hitSpeed * (0.28 + 0.35 * (Math.abs(rAlong) / CAR_HALF_L)) * 0.11,
              0.06,
              2.1
            );

            if (wantsRelease) {
              // Clean wall-release yaw assist (+2.2 rad/s away from rail)
              const releaseYaw = -worstSide * 2.2;
              this.yawRate = releaseYaw;
              this.psi += releaseYaw * Math.min(1, subDt * 6.0) * subDt;
              if (allowFree360) this.psi = this.wrapAnglePi(this.psi);
            } else {
              this.yawRate = clamp(
                this.yawRate * 0.35 + glanceDir * yawKickMag,
                -3.2,
                3.2
              );

              // Gentle anti-stick rotation only when an end is wedged into the barrier while moving
              if (
                vAlong * worstSz > 6.0 &&
                hitSpeed > 1.5 &&
                Math.sin(this.psi) * worstSide * Math.sign(vAlong) > 0.15
              ) {
                this.psi += glanceDir * Math.min(0.14, hitSpeed * 0.012) * Math.min(1, subDt * 18);
                if (allowFree360) this.psi = this.wrapAnglePi(this.psi);
              }
            }

            const cosN = Math.cos(this.psi);
            const sinN = Math.sin(this.psi);
            this.vx = vAlongNew * cosN + vAcrossNew * sinN;
            this.vy = -vAlongNew * sinN + vAcrossNew * cosN;

            // Re-verify all 4 rotated corners stay strictly <= railD after any glancing yaw nudge
            let postPen = 0;
            let postSide = 0;
            for (let cIdx = 0; cIdx < 4; cIdx++) {
              const corner = OBB_CORNERS[cIdx];
              const cD = this.d + corner[0] * CAR_HALF_W * cosN + corner[1] * CAR_HALF_L * sinN;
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

      // 4-wheel spring-damper suspension integration each substep (tight supercar travel)
      const longTransferM = clamp(
        ((lastLongAccel * CG_HEIGHT) / Math.max(1.8, this.wheelbase)) * 0.0085,
        -0.028,
        0.028
      );
      const latTransferM = clamp(
        ((lastLatAccel * CG_HEIGHT) / Math.max(1.4, this.trackWidth)) * 0.0110,
        -0.030,
        0.030
      );

      for (let i = 0; i < 4; i++) {
        const w = this.wheels[i];
        if (this.isAirborne) {
          const err = SUSP_MIN_DROOP - this.wheelCompression[i];
          this.wheelSuspVel[i] += (err * 38 - this.wheelSuspVel[i] * 8.5) * subDt;
          this.wheelCompression[i] = clamp(
            this.wheelCompression[i] + this.wheelSuspVel[i] * subDt,
            SUSP_MIN_DROOP,
            SUSP_MAX_BUMP
          );
        } else {
          const longLoad = w.isFront ? -longTransferM : longTransferM;
          const latLoad = w.isLeft ? latTransferM : -latTransferM;
          const bumpInput = clamp(this.wBumpY[i] * 0.65, -0.022, 0.022);
          const targetComp = clamp(longLoad + latLoad + bumpInput, SUSP_MIN_DROOP, SUSP_MAX_BUMP);

          const disp = this.wheelCompression[i] - targetComp;
          const force = -this.springK * disp - this.damperC * this.wheelSuspVel[i];
          this.wheelSuspVel[i] += (force / cornerMass) * subDt;
          this.wheelCompression[i] = clamp(
            this.wheelCompression[i] + this.wheelSuspVel[i] * subDt,
            SUSP_MIN_DROOP,
            SUSP_MAX_BUMP
          );
          const absVel = Math.abs(this.wheelSuspVel[i]);
          if (absVel > maxSuspVelPeak) maxSuspVelPeak = absVel;
        }
      }
    }

    // Smooth accelerations for next frame's load transfer & visuals
    this.longAccelSmoothed += (lastLongAccel - this.longAccelSmoothed) * Math.min(1, safeDt * 12);
    this.latAccelSmoothed += (lastLatAccel - this.latAccelSmoothed) * Math.min(1, safeDt * 11);

    // Track-frame velocity projection for outputs & jump detection
    const cosH = Math.cos(this.psi);
    const sinH = Math.sin(this.psi);
    const vAlongTrackOut = this.vx * cosH - this.vy * sinH;
    const vAcrossTrackOut = this.vx * sinH + this.vy * cosH;
    const speedMs = Math.hypot(this.vx, this.vy);

    // Query final track frame for jump launch / landing / basis vectors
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

    // Brake rotor thermal model (65% front / 35% rear energy split + airflow & radiative cooling)
    const speedAbs = speedMs;
    const totalBrakePowerW = lastBrakeForceTotalUsed * speedAbs;
    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const wheelPowerW = totalBrakePowerW * (isFront ? FRONT_BRAKE_BIAS * 0.5 : REAR_BRAKE_BIAS * 0.5);
      // Smaller rear rotors heat proportionally while front rotors absorb 65% of energy
      const heatCap = isFront ? 1000 : 760;
      const dTHeat = (wheelPowerW / heatCap) * safeDt;

      const tC = this.brakeTempsC[i];
      const deltaAmb = Math.max(0, tC - BRAKE_AMBIENT_C);
      const convCoeff = 0.014 + speedAbs * 0.0014;
      const radTerm = 0.35e-10 * (Math.pow(tC + 273.15, 4) - Math.pow(BRAKE_AMBIENT_C + 273.15, 4));
      const dTCool = (deltaAmb * convCoeff + radTerm) * safeDt;

      const nextTemp = clamp(tC + dTHeat - dTCool, BRAKE_AMBIENT_C, BRAKE_MAX_C);
      this.brakeTempsC[i] = nextTemp;
      this.brakeGlowOut[i] = smoothstep(380, 820, nextTemp);
    }

    // Derive body attitude from 4 suspension corners
    const cFL = this.wheelCompression[0];
    const cFR = this.wheelCompression[1];
    const cRL = this.wheelCompression[2];
    const cRR = this.wheelCompression[3];

    const avgFront = (cFL + cFR) * 0.5;
    const avgRear = (cRL + cRR) * 0.5;
    const avgLeft = (cFL + cRL) * 0.5;
    const avgRight = (cFR + cRR) * 0.5;

    this.bodyHeave = clamp(-((avgFront + avgRear) * 0.5) * 0.52, -0.020, 0.020);
    this.bodyPitch = this.isAirborne
      ? clamp(this.vh * 0.008, -0.022, 0.022)
      : clamp(-(avgFront - avgRear) * 0.45, -0.022, 0.022);
    this.bodyRoll = clamp((avgLeft - avgRight) * 0.48, -0.028, 0.028);

    // Build rotated world-space car frame basis from track frame + headingSlipRad (psi)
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

    // Drift state & sideslip angle beta
    const betaRad = speedMs > 1.5 ? Math.atan2(this.vy, Math.max(1.5, Math.abs(this.vx))) : 0;
    const driftAngleDeg = betaRad * (180 / Math.PI);
    const isDrifting =
      !this.isAirborne &&
      ((isDonutCommand && donutIntensity > 0.1) ||
        (speedMs > 8 && (this.handbrakeLerp > 0.35 || Math.abs(driftAngleDeg) > 10.5)));

    // Update per-wheel outputs strictly from physical tire slip, load, lock & spin
    const absPulseMark = 0.45 + 0.55 * (absWave > -0.15 ? 1 : 0);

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

      const radius = w.isFront ? WHEEL_RADIUS_FRONT : WHEEL_RADIUS_REAR;
      const baseSpin = (this.vx / radius) * safeDt;

      if (!wGrounded) {
        w.isLocked = false;
        w.isSpinning = this.pedalThrottle > 0.4;
        w.slipRatio = w.isSpinning ? 0.35 : 0;
        w.lateralSlip = 0;
        w.markIntensity = 0;
        w.spinDelta = w.isSpinning ? baseSpin + this.pedalThrottle * 24 * safeDt : baseSpin * 0.85;
        this.wheelSpinPhase[i] += w.spinDelta;
        continue;
      }

      const fMax = Math.max(1, this.wFmax[i]);
      const fxReq = this.wFxReq[i];
      const alpha = this.wSlipAngle[i];
      const wLocked = this.wLocked[i] === 1;
      const wAbs = this.wAbsActive[i] === 1;
      const wSpin = this.wSpinning[i] === 1;

      // Longitudinal slip ratio (-1 locked .. +1 wheelspin)
      let slipRatio = 0;
      if (wLocked) {
        slipRatio = -clamp(0.76 + 0.24 * this.handbrakeLerp, 0.7, 1.0);
      } else if (wAbs && speedMs > 3.0) {
        slipRatio = -clamp((0.12 + 0.14 * this.pedalBrake) * absFactor, 0.08, 0.28);
      } else if (wSpin) {
        const excess = Math.max(0, Math.abs(fxReq) - fMax) / fMax;
        const launchBoost = isWheelspinLaunch && !w.isFront ? 0.56 : 0;
        const donutBoost = isDonutCommand && !w.isFront ? 0.65 * donutIntensity : 0;
        slipRatio = clamp(excess * 0.65 + launchBoost + donutBoost + 0.22, 0.22, 1.0);
      } else if (this.pedalBrake > 0.2 && this.vx > 4.0) {
        slipRatio = -clamp(this.pedalBrake * 0.12, 0, 0.14);
      }

      // Lateral slip derived strictly from real tire slip angle alpha (peak ~0.19 rad)
      const lateralSlipMag = speedMs > 1.0 ? clamp(Math.abs(alpha) / 0.36, 0, 1.0) : 0;
      const lateralSlip = lateralSlipMag * Math.sign(alpha);

      w.isLocked = wLocked;
      w.isSpinning = wSpin;
      w.slipRatio = slipRatio;
      w.lateralSlip = lateralSlip;

      // Visual wheel spin delta reflecting lock / spin / rolling
      if (wLocked) {
        w.spinDelta = baseSpin * 0.06;
      } else if (wSpin) {
        w.spinDelta = baseSpin + (16 + 24 * Math.abs(slipRatio)) * safeDt;
      } else {
        w.spinDelta = baseSpin;
      }
      this.wheelSpinPhase[i] += w.spinDelta;

      // Strict Tire Marks trigger (ZERO during gentle straight cruising and smooth cornering!)
      const loadScale = clamp(this.wFz[i] / nominalWheelFz, 0.55, 1.32);
      let mark = 0;

      // 1. Handbrake rear drift / donut / lock
      if (isDonutCommand && donutIntensity > 0.08 && !w.isFront) {
        mark = Math.max(mark, clamp(0.88 + 0.12 * donutIntensity, 0.85, 1.0));
      } else if (this.handbrakeLerp > 0.25 && !w.isFront && speedMs > 3.5) {
        mark = Math.max(mark, (0.78 + 0.22 * lateralSlipMag) * this.handbrakeLerp);
      }
      // 2. Threshold / ABS heavy braking (dashed realistic streaks)
      if (wAbs && speedMs > 6.0) {
        mark = Math.max(mark, clamp(0.42 + 0.44 * this.pedalBrake, 0, 0.88) * absPulseMark * (w.isFront ? 1.06 : 0.78));
      } else if (wLocked && speedMs > 2.5) {
        mark = Math.max(mark, 0.82 * loadScale);
      }
      // 3. Real Pacejka lateral slip (only beyond ~6.2° slip angle!)
      if (lateralSlipMag > 0.30 && speedMs > 6.0) {
        const cornerNorm = clamp((lateralSlipMag - 0.30) / 0.52, 0, 1);
        mark = Math.max(mark, (0.30 + 0.65 * cornerNorm) * loadScale);
      }
      // 4. Launch / power wheelspin
      if (wSpin && (speedMs > 0.6 || isWheelspinLaunch || isDonutCommand)) {
        const spinNorm = clamp((Math.abs(slipRatio) - 0.16) / 0.54, 0.2, 1.0);
        mark = Math.max(mark, (0.45 + 0.50 * spinNorm) * (!w.isFront ? 1.05 : 0.35));
      }
      // 5. Carving grooves on dirt shoulders / offroad
      if (
        wSurf === 'dirt' &&
        speedMs > 5.0 &&
        (lateralSlipMag > 0.16 || wSpin || this.pedalBrake > 0.3)
      ) {
        const dirtFactor = clamp(Math.max(lateralSlipMag * 1.1, Math.abs(slipRatio), 0.26), 0.22, 0.90);
        mark = Math.max(mark, dirtFactor);
      }
      if (wSurf === 'wet_asphalt' && mark > 0) {
        mark *= 0.88;
      }

      w.markIntensity = clamp(mark, 0, 1);
    }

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
      !this.isAirborne && dirtWheelCount > 0
        ? clamp((0.35 + 0.65 * (dirtWheelCount * 0.25)) * smoothstep(1.5, 28, speedMs), 0, 1)
        : 0;

    return {
      s: this.s,
      d: this.d,
      h: this.h,
      speedMs,
      speedKmh: speedMs * 3.6,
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
      handlingMode: this.handlingMode
    };
  }
}
