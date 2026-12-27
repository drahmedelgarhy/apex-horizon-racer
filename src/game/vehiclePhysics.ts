import * as THREE from 'three';
import {
  computeCarStats,
  getTireDef,
  type CarBuild,
  type CarStats,
  type TireDef
} from './catalog';
import type { SurfaceType } from './tireMarks';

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
}

const GEAR_RATIOS: readonly number[] = [3.4, 2.35, 1.72, 1.32, 1.05, 0.86, 0.72];
const REVERSE_RATIO = 3.25;
const AIR_GRAVITY = 23.5;
const WEIGHT_GRAVITY = 9.81;
const AIR_DENSITY = 1.225;
const FRONTAL_AREA = 1.92;
const CG_HEIGHT = 0.48;
const SUSP_MIN_DROOP = -0.14;
const SUSP_MAX_BUMP = 0.16;
const WHEEL_RADIUS_FRONT = 0.34;
const WHEEL_RADIUS_REAR = 0.37;
const DRIVETRAIN_EFF = 0.90;

const SURFACE_GRIP: Record<SurfaceType, number> = {
  asphalt: 1.0,
  skyway: 1.03,
  orange_ramp: 1.06,
  wet_asphalt: 0.78,
  dirt: 0.62,
  gap: 0.0
};

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Simplified Pacejka Magic Formula normalized curve.
 * Peaks gently around slip ~0.22–0.32 and stays progressive past the limit.
 */
function pacejka(slip: number, stiffnessB: number, shapeC: number, peakD: number): number {
  return peakD * Math.sin(shapeC * Math.atan(stiffnessB * slip));
}

/**
 * Realistic V12 / twin-turbo torque curve (normalized 0..1 across idle..redline).
 * Peaks broadly between 65% and 88% RPM for thrilling mid-to-top powerband feel.
 */
function torqueCurve(rpmNorm: number): number {
  const x = clamp(rpmNorm, 0, 1);
  if (x < 0.65) {
    const t = x / 0.65;
    return 0.56 + 0.44 * (t * (2 - t));
  }
  if (x <= 0.88) {
    const t = (x - 0.65) / 0.23;
    return 1.0 - 0.03 * (2 * t - 1) * (2 * t - 1);
  }
  const t = (x - 0.88) / 0.12;
  return 0.97 - 0.11 * t;
}

export class VehiclePhysics {
  private readonly stats: CarStats;
  private readonly tireDef: TireDef;
  private readonly totalTrackLength: number;

  // Derived physical chassis properties
  private readonly massKg: number;
  private readonly wheelbase: number;
  private readonly trackWidth: number;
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

  // Dynamic motion state
  private s: number;
  private d: number;
  private h = 0;
  private vh = 0;
  private forwardSpeedMs = 0;
  private lateralVelMs = 0;
  private headingSlipRad = 0;
  private smoothSteer = 0;

  // Drivetrain state
  private gear = 1;
  private rpm = 1200;
  private rpmNorm = 0.02;
  private shiftTimer = 0;
  private shiftCooldown = 0;
  private nitro: number;
  private wasBoosting = false;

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

  // Pending external collision impulses (from rival bumps)
  private pendingImpactIntensity = 0;
  private pendingImpactSide = 0;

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

  constructor(car: CarBuild, startS: number, startD: number, totalTrackLength: number) {
    this.stats = computeCarStats(car);
    this.tireDef = getTireDef(car.tireId);
    this.totalTrackLength = Math.max(100, totalTrackLength);

    const u = car.upgrades;
    const cfg = car.bodyConfig;

    // Physical mass (1150–1450 kg reduced by weight upgrade)
    const baseMass =
      car.chassis === 'gt_apex'
        ? 1450
        : car.chassis === 'spyder_rs'
        ? 1350
        : car.chassis === 'valkyrie'
        ? 1290
        : 1240;
    this.massKg = clamp(baseMass - u.weight * 18, 1150, 1450);

    // Match carMesh.ts visual dimensions exactly so wheel tracks align under tires
    const widthScale = cfg.bodyWidth === 2 ? 1.07 : cfg.bodyWidth === 0 ? 0.94 : 1.0;
    const lengthScale = cfg.wheelbase === 2 ? 1.07 : cfg.wheelbase === 0 ? 0.94 : 1.0;
    const bodyLength =
      (car.chassis === 'gt_apex' ? 4.45 : car.chassis === 'spyder_rs' ? 4.55 : 4.78) * lengthScale;
    const bodyWidth = (car.chassis === 'track_proto' ? 2.12 : 2.04) * widthScale;

    const frontZ = -bodyLength * 0.29;
    const rearZ = bodyLength * 0.28;
    const frontHalfX = bodyWidth * 0.47;
    const rearHalfX = bodyWidth * 0.49;

    this.wheelbase = rearZ - frontZ;
    this.trackWidth = frontHalfX + rearHalfX;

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

    // Engine torque sized for brisk hypercar mid/top-end pull toward top speed
    const accelScale = this.stats.physAccel / 31.36; // normalized around starter Valkyrie (~1.0)
    this.peakEngineTorqueNm = (780 + u.engine * 46 + u.turbo * 52) * clamp(accelScale, 0.78, 1.52);

    // Aerodynamic drag coefficient Cd * A * 0.5 * rho grounded in stats.physTopSpeedMs
    const topDriveForce =
      (this.peakEngineTorqueNm * torqueCurve(0.95) * topGearRatio * this.finalDrive * DRIVETRAIN_EFF) /
      WHEEL_RADIUS_REAR;
    const rollingRes = 0.015 * this.massKg * WEIGHT_GRAVITY;
    const targetTopSpeed = this.stats.physTopSpeedMs;
    const physicalCd = 0.34 * this.stats.physDrag;
    const baseAeroK = 0.5 * AIR_DENSITY * physicalCd * FRONTAL_AREA;
    const neededAeroK = Math.max(
      baseAeroK,
      (topDriveForce - rollingRes) / Math.max(1, targetTopSpeed * targetTopSpeed)
    );
    this.aeroDragK = neededAeroK;

    // Downforce scales strongly with aero rating (wing, splitter, diffuser, chassis)
    this.downforceCoeff = 0.28 + (this.stats.aero / 100) * 1.05;

    // Braking & drivetrain split (mild AWD traction on front + lively RWD bias)
    this.brakeForceMaxN = this.massKg * (11.5 + this.stats.braking * 0.095);
    this.awdFrontBias = car.chassis === 'gt_apex' ? 0.20 : 0.28;
    this.shiftDurationSec = Math.max(0.04, 0.12 - u.transmission * 0.014);

    // 4-wheel spring-damper parameters scaled by suspension upgrade
    const cornerMass = this.massKg * 0.25;
    this.springK = 50000 + u.suspension * 6200;
    const dampingRatio = 0.72 + u.suspension * 0.032;
    this.damperC = dampingRatio * 2 * Math.sqrt(this.springK * cornerMass);

    this.s = clamp(startS, 0, this.totalTrackLength - 12);
    this.d = startD;
    this.nitro = this.stats.physNitroCap;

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
      createWheel(0, true, true, -frontHalfX, frontZ),
      createWheel(1, true, false, frontHalfX, frontZ),
      createWheel(2, false, true, -rearHalfX, rearZ),
      createWheel(3, false, false, rearHalfX, rearZ)
    ];
  }

  public reset(s: number, d: number): void {
    this.s = clamp(s, 0, this.totalTrackLength - 12);
    this.d = d;
    this.h = 0;
    this.vh = 0;
    this.forwardSpeedMs = 0;
    this.lateralVelMs = 0;
    this.headingSlipRad = 0;
    this.smoothSteer = 0;

    this.gear = 1;
    this.rpm = this.idleRpm;
    this.rpmNorm = 0;
    this.shiftTimer = 0;
    this.shiftCooldown = 0;
    this.nitro = this.stats.physNitroCap;
    this.wasBoosting = false;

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

    this.pendingImpactIntensity = 0;
    this.pendingImpactSide = 0;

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

  public applyRivalBump(pushD: number, speedFactor: number): void {
    const push = clamp(pushD, -16, 16);
    this.lateralVelMs += push;
    this.d += push * 0.04;
    this.forwardSpeedMs *= clamp(speedFactor, 0.55, 1.04);

    const strength = clamp(Math.abs(push) / 9 + (1 - clamp(speedFactor, 0.6, 1)) * 1.4, 0.15, 1.0);
    if (strength > this.pendingImpactIntensity) {
      this.pendingImpactIntensity = strength;
      this.pendingImpactSide = push >= 0 ? -1 : 1; // impact came from opposite side of push
    }
  }

  public step(
    dt: number,
    input: ControlInput,
    canDrive: boolean,
    drafting: boolean,
    queryTrack: (s: number, d: number) => TrackFrameQuery
  ): VehicleStepOutput {
    const safeDt = Math.max(0.001, Math.min(0.05, dt));
    const throttle = canDrive ? clamp(input.throttle, 0, 1) : 0;
    const brake = canDrive ? clamp(input.brake, 0, 1) : 0;
    const steerInput = canDrive ? clamp(input.steer, -1, 1) : 0;
    const handbrake = canDrive && input.handbrake;

    const frame = queryTrack(this.s, this.d);
    const isBoosting = canDrive && frame.isBoost && frame.surface !== 'gap';
    const justHitBoost = isBoosting && !this.wasBoosting;
    this.wasBoosting = isBoosting;

    // Nitro consumption & drift/draft recharge
    const useNitro = canDrive && input.nitro && this.nitro > 4;
    if (useNitro) {
      this.nitro = Math.max(0, this.nitro - safeDt * 26);
    } else {
      const driftBonus = Math.abs(this.headingSlipRad) > 0.14 || (handbrake && Math.abs(this.forwardSpeedMs) > 10) ? 14 : 0;
      const regen = (drafting ? 16 : 6.2) + driftBonus;
      this.nitro = Math.min(this.stats.physNitroCap, this.nitro + safeDt * regen);
    }

    // Track surface grip multiplier under chassis
    const centerSurface: SurfaceType = this.isAirborne ? 'gap' : frame.surface;
    const surfaceMu = SURFACE_GRIP[centerSurface] ?? 1.0;

    // Aerodynamic drag & downforce
    const speedAbs = Math.abs(this.forwardSpeedMs);
    const speedSign = this.forwardSpeedMs >= 0 ? 1 : -1;
    const aeroDragN = this.aeroDragK * speedAbs * speedAbs * speedSign;
    const downforceN = this.isAirborne
      ? 0
      : this.downforceCoeff * speedAbs * speedAbs + (frame.isLoop ? this.massKg * 18 : 0);
    const totalNormalN = this.massKg * WEIGHT_GRAVITY + downforceN;
    const gripFactorBase =
      surfaceMu *
      this.tireDef.gripMult *
      this.stats.physGrip *
      clamp(totalNormalN / (this.massKg * WEIGHT_GRAVITY), 0.75, 2.25);

    // Automatic 7-speed gearbox + Reverse engagement
    this.shiftCooldown = Math.max(0, this.shiftCooldown - safeDt);
    this.shiftTimer = Math.max(0, this.shiftTimer - safeDt);
    let justShiftedUp = false;

    if (!canDrive) {
      this.rpm += (this.idleRpm - this.rpm) * Math.min(1, safeDt * 8);
      this.rpmNorm = clamp((this.rpm - this.idleRpm) / (this.redlineRpm - this.idleRpm), 0, 1);
    } else if (this.gear === -1) {
      if (throttle > 0.18 && this.forwardSpeedMs >= -1.0) {
        this.gear = 1;
        this.shiftTimer = this.shiftDurationSec;
      }
    } else if (this.forwardSpeedMs <= 0.5 && brake > 0.2 && throttle < 0.1) {
      this.gear = -1;
      this.shiftTimer = this.shiftDurationSec * 0.8;
    }

    const activeRatio =
      this.gear === -1
        ? REVERSE_RATIO
        : GEAR_RATIOS[clamp(this.gear - 1, 0, GEAR_RATIOS.length - 1)];

    // Compute engine RPM from rear wheel angular velocity
    const wheelRpm = (Math.abs(this.forwardSpeedMs) / (Math.PI * 2 * WHEEL_RADIUS_REAR)) * 60;
    const coupledRpm = wheelRpm * activeRatio * this.finalDrive;
    const clutchSlipRpm =
      this.gear !== 0 && throttle > 0.05 && speedAbs < 14
        ? this.idleRpm + 2600 * throttle
        : this.idleRpm;
    const targetRpm = clamp(
      Math.max(this.idleRpm, coupledRpm, clutchSlipRpm),
      this.idleRpm,
      this.redlineRpm * 1.03
    );
    this.rpm += (targetRpm - this.rpm) * Math.min(1, safeDt * (this.shiftTimer > 0 ? 12 : 16));
    this.rpmNorm = clamp((this.rpm - this.idleRpm) / (this.redlineRpm - this.idleRpm), 0, 1);

    // Auto shift logic (only when grounded / driving forward)
    if (canDrive && this.gear >= 1 && this.shiftCooldown <= 0 && !this.isAirborne) {
      if (this.rpmNorm >= 0.94 && this.gear < GEAR_RATIOS.length && this.forwardSpeedMs > 7 && throttle > 0.1) {
        this.gear++;
        this.shiftTimer = this.shiftDurationSec;
        this.shiftCooldown = 0.24;
        justShiftedUp = true;
      } else if (this.rpmNorm <= 0.44 && this.gear > 1) {
        this.gear--;
        this.shiftTimer = this.shiftDurationSec * 0.7;
        this.shiftCooldown = 0.24;
      }
    }

    // Longitudinal drive / brake / nitro / boost / drag forces
    const shiftTorqueScale = this.shiftTimer > 0 ? 0.35 : 1.0;
    const effectiveTorque =
      this.peakEngineTorqueNm *
      torqueCurve(this.rpmNorm) *
      shiftTorqueScale *
      (drafting ? 1.16 : 1.0);

    let driveForceN = 0;
    let brakeForceN = 0;
    let isBraking = false;
    let isReversing = false;

    if (!this.isAirborne) {
      if (this.gear === -1) {
        isReversing = brake > 0.05 || this.forwardSpeedMs < -0.3;
        if (brake > 0 && this.forwardSpeedMs > -22) {
          driveForceN = -effectiveTorque * REVERSE_RATIO * this.finalDrive * DRIVETRAIN_EFF * brake * 0.55 / WHEEL_RADIUS_REAR;
        }
        if (throttle > 0 && this.forwardSpeedMs < 0) {
          brakeForceN = this.brakeForceMaxN * throttle;
          isBraking = true;
        }
      } else {
        if (throttle > 0) {
          const rawEngineForce =
            (effectiveTorque * activeRatio * this.finalDrive * DRIVETRAIN_EFF * throttle) /
            WHEEL_RADIUS_REAR;
          const tractionCapN = totalNormalN * 1.04 * surfaceMu * this.tireDef.launchTraction;
          driveForceN = Math.min(rawEngineForce, tractionCapN * 1.08);
        }
        if (brake > 0 && this.forwardSpeedMs > 0.2) {
          brakeForceN = this.brakeForceMaxN * brake * (0.72 + 0.28 * surfaceMu);
          isBraking = true;
        }
      }

      if (handbrake && speedAbs > 0.5) {
        brakeForceN += this.brakeForceMaxN * 0.42 * surfaceMu;
        isBraking = true;
      }
    }

    // Extra boost pad / nitro propulsion (even gives gentle forward punch right off ramps)
    if (isBoosting) {
      driveForceN += this.massKg * 19.5;
    }
    if (useNitro) {
      driveForceN += this.massKg * (this.stats.physNitroBoost * 0.44);
    }

    const rollingResN =
      this.isAirborne || speedAbs < 0.05
        ? 0
        : (centerSurface === 'dirt' ? 0.048 : centerSurface === 'wet_asphalt' ? 0.019 : 0.015) *
          this.massKg *
          WEIGHT_GRAVITY *
          speedSign;

    const brakeSigned = speedAbs > 0.05 ? brakeForceN * speedSign : 0;
    const netLongForceN =
      canDrive
        ? driveForceN - brakeSigned - aeroDragN - rollingResN
        : -aeroDragN - rollingResN - (speedAbs > 0.05 ? this.massKg * 8.5 * speedSign : 0);

    const longAccel = netLongForceN / this.massKg;
    this.longAccelSmoothed += (longAccel - this.longAccelSmoothed) * Math.min(1, safeDt * 12);
    this.forwardSpeedMs += longAccel * safeDt;

    // Gentle top-speed ceiling honoring upgrades + boost/nitro/drafting
    let softTopSpeed = this.stats.physTopSpeedMs;
    if (isBoosting) softTopSpeed += 25;
    if (useNitro) softTopSpeed += 17;
    if (drafting) softTopSpeed += 9;
    if (frame.isLoop) softTopSpeed = Math.max(softTopSpeed, 86);

    if (this.forwardSpeedMs > softTopSpeed) {
      this.forwardSpeedMs += (softTopSpeed - this.forwardSpeedMs) * Math.min(1, safeDt * 4);
    }
    if (this.forwardSpeedMs < -22) {
      this.forwardSpeedMs = -22;
    }
    if (this.gear !== -1 && !canDrive && Math.abs(this.forwardSpeedMs) < 0.15) {
      this.forwardSpeedMs = 0;
    }
    if (this.gear >= 1 && throttle === 0 && brake > 0 && this.forwardSpeedMs < 0.25) {
      this.forwardSpeedMs = 0;
    }

    // Keep centripetal momentum around 360° vertical loop
    if (frame.isLoop && this.forwardSpeedMs < 58 && canDrive) {
      this.forwardSpeedMs = Math.min(58, this.forwardSpeedMs + 28 * safeDt);
    }

    // Advance longitudinal spline coordinate
    this.s = clamp(this.s + this.forwardSpeedMs * safeDt, 0, this.totalTrackLength - 12);

    // Query next frame for jump launch / landing / boundary checks
    const nextFrame = queryTrack(this.s, this.d);

    // Launch into 3D ballistic flight over gaps & off orange ramps
    let justLanded = false;
    let landingIntensity = 0;

    if (!this.isAirborne && frame.jumpBoostY > 0 && nextFrame.surface === 'gap') {
      this.isAirborne = true;
      this.airTime = 0;
      this.vh = frame.jumpBoostY + Math.min(11, Math.max(0, this.forwardSpeedMs) * 0.15);
    } else if (!this.isAirborne && nextFrame.surface === 'gap' && this.forwardSpeedMs > 14) {
      this.isAirborne = true;
      this.airTime = 0;
      this.vh = Math.max(5.5, this.forwardSpeedMs * 0.085);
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
        // Inject downward suspension compression impulse on all 4 corners!
        const impactVel = 1.4 + landingIntensity * 3.8;
        for (let i = 0; i < 4; i++) {
          this.wheelSuspVel[i] += impactVel * (i < 2 ? 1.05 : 0.95);
        }
      } else if (this.h < -40) {
        // Safety recovery net after massive skyway gap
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

    // Speed-sensitive progressive steering & self-centering
    const speedRatio = clamp(speedAbs / 68, 0, 1); // ~245 km/h
    const maxSteerAngle = handbrake
      ? 0.54 - speedRatio * 0.16
      : 0.52 - speedRatio * 0.31;
    const steerRate = Math.abs(steerInput) > 0.01 ? 8.5 : 11.5; // crisper self-centering
    this.smoothSteer += (steerInput - this.smoothSteer) * Math.min(1, safeDt * steerRate);
    const wheelSteerAngle = -this.smoothSteer * maxSteerAngle; // right turn = -Y rotation

    // Pacejka-inspired lateral tire dynamics + handbrake drift + curvature load
    const driftFactor = handbrake ? this.tireDef.driftControl : 1.0;
    let latAccel = 0;
    let isDrifting = false;

    if (this.isAirborne) {
      // Subtle mid-air yaw/drift authority
      this.lateralVelMs *= Math.exp(-0.9 * safeDt);
      this.lateralVelMs += this.smoothSteer * 3.2 * safeDt;
      this.headingSlipRad += (this.smoothSteer * 0.16 - this.headingSlipRad) * Math.min(1, safeDt * 2.5);
    } else {
      const steerDir = this.forwardSpeedMs >= -0.5 ? 1 : -1;
      const targetLatSpeed =
        this.smoothSteer *
        steerDir *
        (11.8 + Math.min(13.5, speedAbs * 0.145)) *
        (handbrake ? 1.05 * driftFactor : clamp(0.86 + this.stats.physGrip * 0.16, 0.9, 1.24));

      // Centrifugal push from spline curvature so corners demand steering/braking
      const curvePush = -nextFrame.curvature * speedAbs * speedAbs * 0.18;
      const rawLatSlip = (targetLatSpeed - this.lateralVelMs + curvePush) / Math.max(8, speedAbs + 4);
      const pacejkaB = centerSurface === 'dirt' ? 4.4 : centerSurface === 'wet_asphalt' ? 5.6 : 7.2;
      const frontLatResponse = pacejka(rawLatSlip, pacejkaB, 1.45, gripFactorBase * (handbrake ? 0.92 : 1.06));
      const rearGripScale = handbrake ? 0.42 : 1.0;

      // Smooth responsive simcade tracking blended with slip physics
      const latBlendRate = handbrake
        ? clamp(2.6 * rearGripScale + 2.8, 3.4, 5.2)
        : centerSurface === 'dirt'
        ? 4.6
        : centerSurface === 'wet_asphalt'
        ? 5.8
        : 8.6;

      const prevLat = this.lateralVelMs;
      const desiredLat = targetLatSpeed + curvePush * (1 / Math.max(0.7, gripFactorBase));
      const pacejkaBoost = clamp(Math.abs(frontLatResponse) * 0.45 + 0.55, 0.55, 1.28);
      this.lateralVelMs += (desiredLat - this.lateralVelMs) * Math.min(1, safeDt * latBlendRate * pacejkaBoost);
      latAccel = (this.lateralVelMs - prevLat) / safeDt;

      // Yaw slip angle: nose points inside turn when handbrake drifting or cornering hard
      const slipFromLat =
        speedAbs > 4
          ? clamp((this.smoothSteer * (handbrake ? 0.48 : 0.12) * Math.min(1, speedAbs / 18)), -0.62, 0.62)
          : 0;
      const surfaceSlideMult = centerSurface === 'dirt' ? 1.38 : centerSurface === 'wet_asphalt' ? 1.22 : 1.0;
      const yawTarget = clamp(
        slipFromLat * surfaceSlideMult * (handbrake ? this.tireDef.driftControl : 1.0),
        -0.62,
        0.62
      );
      const yawRate = handbrake ? 6.5 : 8.2;
      this.headingSlipRad += (yawTarget - this.headingSlipRad) * Math.min(1, safeDt * yawRate);

      // Mild natural power-slide kick under hard low-speed throttle + steering
      if (throttle > 0.78 && Math.abs(this.smoothSteer) > 0.55 && speedAbs > 8 && speedAbs < 34) {
        this.headingSlipRad = clamp(
          this.headingSlipRad + Math.sign(this.smoothSteer) * 0.08 * safeDt * (2 - surfaceMu),
          -0.62,
          0.62
        );
      }

      isDrifting =
        speedAbs > 8 &&
        (handbrake || Math.abs(this.headingSlipRad) > 0.18 || Math.abs(this.lateralVelMs / Math.max(8, speedAbs)) > 0.28);
    }

    this.latAccelSmoothed += (latAccel - this.latAccelSmoothed) * Math.min(1, safeDt * 11);
    this.d += this.lateralVelMs * safeDt;

    // Boundary wall collision response + pending rival bump
    let impactIntensity = this.pendingImpactIntensity;
    let impactSide = this.pendingImpactSide;
    this.pendingImpactIntensity = 0;
    this.pendingImpactSide = 0;

    const shoulderAllowance = nextFrame.shoulderWidth > 0 ? nextFrame.shoulderWidth * 0.65 : 0;
    const maxHalfW = Math.max(1.5, nextFrame.width * 0.5 + shoulderAllowance - 1.35);

    if (Math.abs(this.d) > maxHalfW) {
      const side = Math.sign(this.d);
      const hitSpeed = Math.abs(this.lateralVelMs);
      this.d = side * maxHalfW;
      this.lateralVelMs = -this.lateralVelMs * 0.34 - side * Math.min(3.5, hitSpeed * 0.22);
      this.headingSlipRad *= 0.6;

      if (hitSpeed > 1.2 || speedAbs > 10) {
        const wallImpact = clamp(hitSpeed / 13 + (speedAbs / 90) * 0.18, 0.14, 1.0);
        if (wallImpact > impactIntensity) {
          impactIntensity = wallImpact;
          impactSide = side;
        }
      }
      if (canDrive) {
        const scrub = clamp(0.975 - hitSpeed * 0.008, 0.88, 0.975);
        this.forwardSpeedMs *= scrub;
      }
    }

    // 4-wheel spring-damper suspension integration (2 substeps for stability on low FPS)
    const subSteps = safeDt > 0.02 ? 2 : 1;
    const subDt = safeDt / subSteps;
    const cornerMass = this.massKg * 0.25;

    // Longitudinal weight transfer (positive = rear loaded / squat, negative = front loaded / dive)
    const longTransferM = clamp(
      (this.longAccelSmoothed * CG_HEIGHT) / Math.max(1.8, this.wheelbase) * 0.022,
      -0.068,
      0.068
    );
    // Lateral weight transfer (turning right => left outer wheels compress)
    const latTransferM = clamp(
      (this.latAccelSmoothed * CG_HEIGHT) / Math.max(1.4, this.trackWidth) * 0.028,
      -0.078,
      0.078
    );

    for (let sIdx = 0; sIdx < subSteps; sIdx++) {
      for (let i = 0; i < 4; i++) {
        const w = this.wheels[i];
        if (this.isAirborne) {
          // Relax cleanly toward full droop while airborne
          const target = SUSP_MIN_DROOP;
          const err = target - this.wheelCompression[i];
          this.wheelSuspVel[i] += (err * 38 - this.wheelSuspVel[i] * 8.5) * subDt;
          this.wheelCompression[i] = clamp(
            this.wheelCompression[i] + this.wheelSuspVel[i] * subDt,
            SUSP_MIN_DROOP,
            SUSP_MAX_BUMP
          );
        } else {
          const longLoad = w.isFront ? -longTransferM : longTransferM;
          const latLoad = w.isLeft ? latTransferM : -latTransferM;
          const bumpInput = clamp(nextFrame.roadBumpY * 0.7, -0.06, 0.06);
          const targetComp = clamp(longLoad + latLoad + bumpInput, SUSP_MIN_DROOP, SUSP_MAX_BUMP);

          const disp = this.wheelCompression[i] - targetComp;
          const force = -this.springK * disp - this.damperC * this.wheelSuspVel[i];
          const accel = force / cornerMass;
          this.wheelSuspVel[i] += accel * subDt;
          this.wheelCompression[i] = clamp(
            this.wheelCompression[i] + this.wheelSuspVel[i] * subDt,
            SUSP_MIN_DROOP,
            SUSP_MAX_BUMP
          );
        }
      }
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

    this.bodyHeave = clamp(-((avgFront + avgRear) * 0.5), -0.16, 0.14);
    // Front compressed > rear => nose dives (-X rotation); rear > front => squats (+X rotation)
    this.bodyPitch = clamp(-(avgFront - avgRear) * 0.58, -0.085, 0.075);
    // Left compressed > right (turning right) => body leans left (+Z rotation)
    this.bodyRoll = clamp((avgLeft - avgRight) * 0.65, -0.095, 0.095);

    // Build rotated car frame basis in world space from track frame + headingSlipRad
    this._up.copy(nextFrame.up).normalize();
    const cosH = Math.cos(this.headingSlipRad);
    const sinH = Math.sin(this.headingSlipRad);
    // Positive headingSlipRad rotates nose RIGHT (+right) relative to tangent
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

    // Per-wheel contact surface, slip ratio, lateral slip, spinDelta, and markIntensity
    const hardBrake = brake > 0.4 && this.forwardSpeedMs > 7 && this.gear >= 1;
    const launchSpin = throttle > 0.8 && speedAbs < 22 && this.rpmNorm > 0.55 && this.gear === 1;
    const nitroSlip = useNitro && speedAbs < 32 && surfaceMu < 1.02;

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.compression = this.wheelCompression[i];
      w.steerAngle = w.isFront ? wheelSteerAngle : 0;

      // Wheel contact patch world position
      const wheelS = clamp(this.s - w.localOffset.z, 0, this.totalTrackLength - 12);
      const wheelD = this.d + w.localOffset.x;
      const wheelFrame = queryTrack(wheelS, wheelD);

      let wSurface: SurfaceType = wheelFrame.surface;
      if (
        (wSurface === 'asphalt' || wSurface === 'wet_asphalt') &&
        wheelFrame.shoulderWidth > 0 &&
        Math.abs(wheelD) > wheelFrame.width * 0.5 - 0.1
      ) {
        wSurface = 'dirt';
      }

      const wGrounded = !this.isAirborne && wSurface !== 'gap';
      w.grounded = wGrounded;
      w.surface = wGrounded ? wSurface : 'gap';
      w.surfaceNormal.copy(wheelFrame.up).normalize();

      const contactLift = wGrounded
        ? wheelFrame.roadBumpY
        : this.wheelCompression[i] * 0.65;
      w.worldPos
        .copy(this._carBase)
        .addScaledVector(this._right, w.localOffset.x)
        .addScaledVector(this._fwd, -w.localOffset.z)
        .addScaledVector(this._up, contactLift);

      const radius = w.isFront ? WHEEL_RADIUS_FRONT : WHEEL_RADIUS_REAR;
      const baseSpin = (this.forwardSpeedMs / radius) * safeDt;

      if (!wGrounded) {
        w.isLocked = false;
        w.isSpinning = throttle > 0.4;
        w.slipRatio = w.isSpinning ? 0.35 : 0;
        w.lateralSlip = 0;
        w.markIntensity = 0;
        w.spinDelta = w.isSpinning ? baseSpin + throttle * 24 * safeDt : baseSpin * 0.85;
        this.wheelSpinPhase[i] += w.spinDelta;
        continue;
      }

      // Compute wheel-specific load ratio (outer / loaded wheels draw crisper marks)
      const isOuter = (this.latAccelSmoothed >= 0 && w.isLeft) || (this.latAccelSmoothed < 0 && !w.isLeft);
      const loadBias = isOuter ? 1.18 : 0.86;
      const lsdBias = !w.isFront && isOuter ? 1.12 : 1.0;

      // Wheel lock & spin states
      const wLocked =
        (handbrake && !w.isFront && speedAbs > 3.0) ||
        (hardBrake && (w.isFront ? brake > 0.44 : brake > 0.56));
      const wSpinning =
        (launchSpin && (!w.isFront || this.awdFrontBias > 0.24)) ||
        (nitroSlip && !w.isFront);

      w.isLocked = wLocked;
      w.isSpinning = wSpinning;

      // Longitudinal slip ratio (-1 locked .. +1 wheelspin)
      let slipRatio = 0;
      if (wLocked) {
        slipRatio = -clamp((brake > 0 ? brake : 1) * 0.92 * (w.isFront ? 1.0 : 0.9), 0.35, 1.0);
      } else if (wSpinning) {
        const spinStrength = (throttle * 0.65 + (useNitro ? 0.35 : 0)) * (!w.isFront ? 1.0 : 0.42);
        slipRatio = clamp(spinStrength * lsdBias, 0.25, 1.0);
      } else if (brake > 0.25 && this.forwardSpeedMs > 5) {
        slipRatio = -clamp((brake - 0.2) * 0.35, 0, 0.22);
      }

      // Lateral slip (0 during straight driving, spikes on hard cornering / drift / dirt slide)
      const latRatio = speedAbs > 3 ? Math.abs(this.lateralVelMs) / Math.max(8, speedAbs) : 0;
      const yawLatComponent = Math.abs(this.headingSlipRad) * (!w.isFront && handbrake ? 2.1 : 1.25);
      const lateralSlipMag = clamp(latRatio * 0.95 + yawLatComponent, 0, 1.0);
      const lateralSign =
        this.lateralVelMs !== 0 ? Math.sign(this.lateralVelMs) : Math.sign(this.smoothSteer);
      const lateralSlip = lateralSlipMag * lateralSign;

      w.slipRatio = slipRatio;
      w.lateralSlip = lateralSlip;

      // Wheel angular displacement reflecting lock / spin
      if (wLocked) {
        w.spinDelta = baseSpin * 0.08;
      } else if (wSpinning) {
        w.spinDelta = baseSpin + (16 + 18 * slipRatio) * safeDt;
      } else {
        w.spinDelta = baseSpin;
      }
      this.wheelSpinPhase[i] += w.spinDelta;

      // Strict Tire Marks trigger (ZERO during normal gentle straight driving!)
      let mark = 0;

      // 1. Handbrake drift
      if (handbrake && speedAbs > 8) {
        mark = Math.max(mark, !w.isFront ? 0.82 + 0.18 * lateralSlipMag : 0.28 + 0.26 * lateralSlipMag);
      }
      // 2. Hard braking / wheel lock
      if (hardBrake) {
        const brakeIntensity = clamp((brake - 0.4) / 0.6, 0, 1);
        mark = Math.max(
          mark,
          (0.40 + 0.52 * brakeIntensity) * (w.isFront ? 1.08 : 0.78) * (wSurface === 'dirt' ? 0.9 : 1.0)
        );
      }
      // 3. Hard high-speed cornering
      if (Math.abs(lateralSlip) > 0.26 && speedAbs > 8) {
        const cornerNorm = clamp((Math.abs(lateralSlip) - 0.26) / 0.54, 0, 1);
        mark = Math.max(mark, (0.36 + 0.58 * cornerNorm) * loadBias);
      }
      // 4. Launch wheel spin
      if (launchSpin) {
        const launchNorm = clamp((throttle - 0.8) / 0.2, 0.25, 1);
        mark = Math.max(
          mark,
          !w.isFront ? (0.48 + 0.44 * launchNorm) * lsdBias : 0.16 * launchNorm
        );
      }
      // 5. Sliding / carving grooves on dirt shoulders
      if (
        wSurface === 'dirt' &&
        speedAbs > 5 &&
        (Math.abs(lateralSlip) > 0.14 || throttle > 0.65 || brake > 0.3)
      ) {
        const dirtFactor = clamp(Math.max(Math.abs(lateralSlip), (speedAbs - 5) / 35), 0.2, 1.0);
        mark = Math.max(mark, 0.36 + 0.48 * dirtFactor);
      }
      // Wet asphalt leaves slightly more subtle streaks unless drifting/braking hard
      if (wSurface === 'wet_asphalt' && mark > 0) {
        mark *= 0.86;
      }

      w.markIntensity = clamp(mark, 0, 1);
    }

    const gearLabel = this.gear === -1 ? 'R' : this.gear === 0 ? 'N' : String(this.gear);
    const speedMs = Math.hypot(this.forwardSpeedMs, this.lateralVelMs);

    return {
      s: this.s,
      d: this.d,
      h: this.h,
      speedMs,
      speedKmh: speedMs * 3.6,
      forwardSpeedMs: this.forwardSpeedMs,
      lateralVelMs: this.lateralVelMs,
      headingSlipRad: this.headingSlipRad,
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
      steerAngle: wheelSteerAngle,
      impactIntensity,
      impactSide,
      justLanded,
      landingIntensity,
      justShiftedUp,
      justHitBoost,
      wheels: this.wheels
    };
  }
}
