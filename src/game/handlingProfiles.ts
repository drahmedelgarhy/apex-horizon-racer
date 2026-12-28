/**
 * APEX HORIZON v7 — Per-Vehicle Simcade Handling Profiles, Driving Feel Profiles & Engine Audio Profiles.
 *
 * Architectural guarantees:
 * 1. Every vehicle (14/14) has an independent VehicleHandlingProfile derived from its real
 *    drivetrain (RWD / FWD / AWD), engine layout, mass, CG height, F/R weight distribution,
 *    staggered F/R tire widths, suspension spring/damper/anti-roll rates, differential,
 *    brake bias, steering ratio, caster trail, and aerodynamics.
 * 2. Comfort / Sport (default) / Pro adjust driver assistance & control filtering on ONE
 *    unified physics core — never altering top speed, engine power, or hidden grip buffs.
 * 3. Every vehicle (14/14) has a unique multi-layer EngineAudioProfile matched to its exact
 *    cylinder layout, firing order, aspiration, and transmission type (100% original procedural
 *    physical-modeling WebAudio synthesis — zero unlicensed recordings, zero whistles).
 */

import type { ChassisId } from './catalog';

export type DrivingFeelProfileId = 'comfort' | 'sport' | 'pro';

export type DrivetrainType = 'RWD' | 'FWD' | 'AWD';

export type DifferentialType =
  | 'torsen_front'
  | 'torsen_lsd'
  | 'clutch_2way'
  | 'active_awd'
  | 'active_e_diff'
  | 'ev_vectoring'
  | 'open_comfort';

export type GearboxType = 'manual' | 'automatic' | 'dual_clutch' | 'sequential' | 'direct_ev';

export type TorqueCurveShape =
  | 'na_screamer'
  | 'turbo_mid'
  | 'biturbo_broad'
  | 'supercharged_linear'
  | 'ev_instant';

export type AspirationType = 'na' | 'turbo' | 'biturbo' | 'quad_turbo' | 'supercharged' | 'electric';

export type EngineAudioProfileId =
  | 'i4_turbo_tcr'
  | 'i6_twinturbo_jdm'
  | 'flat6_na_gt'
  | 'v6_tt_lmp'
  | 'v8_supercharged_muscle'
  | 'v8_biturbo_suv'
  | 'v8_flatplane_nordic'
  | 'v8_flatplane_maranello'
  | 'v10_na_spyder'
  | 'v12_na_solaris'
  | 'v12_na_valkyrie_10k'
  | 'v12_biturbo_monarch'
  | 'w16_quadturbo_aether'
  | 'ev_quadmotor_phantom';

export interface DrivingFeelProfileConfig {
  id: DrivingFeelProfileId;
  nameAr: string;
  nameEn: string;
  descAr: string;
  descEn: string;
  /** Steering input interpolation bandwidth (Hz, dt-independent) */
  steerRiseHz: number;
  /** Steering return-to-center bandwidth (Hz, combined with physical caster self-aligning torque) */
  steerReturnHz: number;
  /** Speed-sensitive front slip envelope factor (0.90 forgiving .. 1.10 razor-direct) */
  speedSteerAuthority: number;
  /** Subtle physical caster counter-steer alignment assist (0..0.42 — never auto-drives) */
  casterCounterAssist: number;
  /** Longitudinal wheel slip ratio threshold before progressive TCS trims excess drive torque */
  tcsSlipThreshold: number;
  /** TCS torque trim gain (0..1) */
  tcsStrength: number;
  /** Chassis sideslip angle (deg) before gradual ESC differential wheel braking begins */
  escSlipThresholdDeg: number;
  /** Yaw-rate tracking error (rad/s) before gradual ESC differential wheel braking begins */
  escYawErrorThreshold: number;
  /** Progressive ESC differential-brake authority (0..1 of available wheel friction circle) */
  escAuthority: number;
  /** Handbrake rear lateral release smoothness & drift angle ceiling (deg) before soft ESC guard */
  driftSoftGuardDeg: number;
}

export const DEFAULT_DRIVING_FEEL_PROFILE: DrivingFeelProfileId = 'sport';

export const DRIVING_FEEL_PROFILES: Record<DrivingFeelProfileId, DrivingFeelProfileConfig> = {
  comfort: {
    id: 'comfort',
    nameAr: 'مريح (COMFORT)',
    nameEn: 'COMFORT',
    descAr: 'للمبتدئين — توجيه ناعم وسلس وتدخل ثبات إلكتروني (ESC) أعلى لقيادة مريحة واستعادة فورية للتوازن.',
    descEn: 'Silky-smooth steering response, stronger ESC & TCS stability net, and effortless balance recovery.',
    steerRiseHz: 16.5,
    steerReturnHz: 22.5,
    speedSteerAuthority: 1.10,
    casterCounterAssist: 0.28,
    tcsSlipThreshold: 0.12,
    tcsStrength: 0.92,
    escSlipThresholdDeg: 6.0,
    escYawErrorThreshold: 0.16,
    escAuthority: 0.88,
    driftSoftGuardDeg: 46
  },
  sport: {
    id: 'sport',
    nameAr: 'رياضي (SPORT)',
    nameEn: 'SPORT',
    descAr: 'الإعداد الافتراضي الموصى به — توجيه سلس ومباشر، استجابة طبيعية للمنعطفات، وتوقف تدريجي سلس عند رفع اليد عن البنزين.',
    descEn: 'Recommended balanced Simcade feel: smooth direct steering, natural corner carving, and progressive engine braking.',
    steerRiseHz: 20.5,
    steerReturnHz: 26.0,
    speedSteerAuthority: 1.16,
    casterCounterAssist: 0.18,
    tcsSlipThreshold: 0.19,
    tcsStrength: 0.72,
    escSlipThresholdDeg: 11.5,
    escYawErrorThreshold: 0.26,
    escAuthority: 0.62,
    driftSoftGuardDeg: 58
  },
  pro: {
    id: 'pro',
    nameAr: 'احترافي (PRO)',
    nameEn: 'PRO',
    descAr: 'للمحترفين — ارتباط فوري بالدركسيون، تدخل مساعدات محدود جداً، وتحكم كامل بالانزلاق وعزم المحرك.',
    descEn: 'Immediate steering coupling, minimal ESC/TCS intervention, and full driver authority at the tire limit.',
    steerRiseHz: 25.0,
    steerReturnHz: 30.0,
    speedSteerAuthority: 1.22,
    casterCounterAssist: 0.08,
    tcsSlipThreshold: 0.36,
    tcsStrength: 0.26,
    escSlipThresholdDeg: 26.0,
    escYawErrorThreshold: 0.52,
    escAuthority: 0.18,
    driftSoftGuardDeg: 74
  }
};

export interface VehicleHandlingProfile {
  chassisId: ChassisId;
  drivetrain: DrivetrainType;
  /** Front axle drive torque share (1.0 for FWD, 0.0 for RWD, 0.28..0.40 for AWD) */
  awdFrontTorqueBias: number;
  massKg: number;
  bodyLengthM: number;
  bodyWidthM: number;
  cgHeightM: number;
  /** Static front axle weight fraction (0.39 rear-engine .. 0.61 FWD front-engine) */
  frontWeightFrac: number;
  /** Polar yaw moment of inertia multiplier relative to uniform rectangular slab */
  yawInertiaFactor: number;
  /** Steering rack ratio (lower = quicker track turn-in, higher = calmer GT cruising) */
  steeringRatio: number;
  /** Maximum low-speed physical front road-wheel lock in degrees */
  maxSteerDeg: number;
  /** Mechanical + pneumatic caster trail (m) generating natural self-aligning torque */
  casterTrailM: number;
  frontTireWidthMm: number;
  rearTireWidthMm: number;
  /** Pacejka cornering stiffness factor B for front & rear tires on dry asphalt */
  corneringStiffnessFront: number;
  corneringStiffnessRear: number;
  /** Pacejka shape factor C (controls sharpness of peak & progressive post-peak falloff) */
  pacejkaShapeC: number;
  /** Tire load sensitivity coefficient (reduction in effective mu per unit overload) */
  loadSensitivityK: number;
  frontSpringRateNm: number;
  rearSpringRateNm: number;
  dampingRatioFront: number;
  dampingRatioRear: number;
  /** Fraction of lateral roll-moment resisted by front anti-roll bar (0.50..0.61) */
  antiRollFrontBias: number;
  suspTravelBumpM: number;
  suspTravelDroopM: number;
  diffType: DifferentialType;
  /** Differential locking coefficient under drive acceleration (0..1) */
  diffLockAccel: number;
  /** Differential locking coefficient under coast/braking (0..1) */
  diffLockCoast: number;
  /** Front hydraulic brake balance fraction (0.58..0.69) */
  brakeBiasFront: number;
  aeroCd: number;
  downforceCl: number;
  /** Fraction of aerodynamic downforce acting on front axle (< frontWeightFrac => high-speed stability!) */
  aeroFrontBias: number;
  gearboxType: GearboxType;
  gearRatios: readonly number[];
  idleRpm: number;
  redlineRpm: number;
  basePeakTorqueNm: number;
  torqueCurveShape: TorqueCurveShape;
  audioProfileId: EngineAudioProfileId;
}

export interface EngineAudioProfile {
  id: EngineAudioProfileId;
  labelEn: string;
  labelAr: string;
  cylinders: number;
  /** Fundamental firing orders per crankshaft revolution (I4=2, I6/F6/V6=3, V8=4, V10=5, V12=6, W16=8, EV=10) */
  ordersPerRev: number;
  aspiration: AspirationType;
  gearboxType: GearboxType;
  idleRpm: number;
  redlineRpm: number;
  /** 13-harmonic Fourier sine amplitudes defining unique cylinder bank firing timbre */
  harmonics: readonly number[];
  /** Cross-plane / uneven-firing sub-harmonic rumble ratio (e.g. 0.5 for American V8, 0.75 for V10/Flat-6) */
  subHarmonicRatio: number;
  subHarmonicLevel: number;
  /** Exhaust bark harmonic multiplier & intensity */
  barkRatio: number;
  barkLevel: number;
  /** High-RPM scream/howl harmonic multiplier & crossfade onset */
  highRpmRatio: number;
  highRpmLevel: number;
  /** Intake induction resonance center Hz [idle -> redline] */
  intakeFormantHz: [number, number];
  intakeLevel: number;
  /** Forced induction broadband air rush / low-mid Roots supercharger lobe level (strictly low-Q whistle-free) */
  forcedInductionLevel: number;
  /** Straight-cut / helical transmission gear-mesh level (stronger in cockpit & race dog-boxes) */
  transmissionMeshLevel: number;
  /** Exhaust lowpass ceiling Hz [idle, redline] */
  exhaustCutoffHz: [number, number];
  /** Overrun deceleration burble/crackle intensity (0 for EV / luxury coupe, high for race/JDM/supercars) */
  overrunCrackle: number;
  /** Shift transient duration in seconds matched to gearbox physics */
  shiftCutSec: number;
}

export const ENGINE_AUDIO_PROFILES: Record<EngineAudioProfileId, EngineAudioProfile> = {
  i4_turbo_tcr: {
    id: 'i4_turbo_tcr',
    labelEn: '2.0L Turbo Inline-4 TCR (Sequential)',
    labelAr: 'محرك 4 سلندر خطي تيربو سباقي TCR',
    cylinders: 4,
    ordersPerRev: 2,
    aspiration: 'turbo',
    gearboxType: 'sequential',
    idleRpm: 1050,
    redlineRpm: 7300,
    harmonics: [0, 1.0, 0.86, 0.42, 0.58, 0.24, 0.28, 0.12, 0.15, 0.06, 0.07, 0.03, 0.02],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.34,
    barkRatio: 2.0,
    barkLevel: 0.46,
    highRpmRatio: 4.0,
    highRpmLevel: 0.28,
    intakeFormantHz: [320, 1180],
    intakeLevel: 0.28,
    forcedInductionLevel: 0.52,
    transmissionMeshLevel: 0.38,
    exhaustCutoffHz: [420, 2950],
    overrunCrackle: 0.78,
    shiftCutSec: 0.048
  },
  i6_twinturbo_jdm: {
    id: 'i6_twinturbo_jdm',
    labelEn: '3.0L Twin-Turbo Inline-6 JDM (6MT)',
    labelAr: 'محرك 6 سلندر خطي توين تيربو JDM',
    cylinders: 6,
    ordersPerRev: 3,
    aspiration: 'biturbo',
    gearboxType: 'manual',
    idleRpm: 950,
    redlineRpm: 7500,
    harmonics: [0, 0.92, 0.74, 1.0, 0.38, 0.26, 0.52, 0.16, 0.11, 0.22, 0.06, 0.04, 0.08],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.40,
    barkRatio: 1.5,
    barkLevel: 0.50,
    highRpmRatio: 3.0,
    highRpmLevel: 0.36,
    intakeFormantHz: [340, 1320],
    intakeLevel: 0.32,
    forcedInductionLevel: 0.62,
    transmissionMeshLevel: 0.22,
    exhaustCutoffHz: [440, 3350],
    overrunCrackle: 0.85,
    shiftCutSec: 0.115
  },
  flat6_na_gt: {
    id: 'flat6_na_gt',
    labelEn: '4.0L Naturally Aspirated Flat-6 Boxer (PDK)',
    labelAr: 'محرك 6 سلندر بوكسر تنفس طبيعي 9000 RPM',
    cylinders: 6,
    ordersPerRev: 3,
    aspiration: 'na',
    gearboxType: 'dual_clutch',
    idleRpm: 1080,
    redlineRpm: 9000,
    harmonics: [0, 0.85, 0.62, 1.0, 0.48, 0.44, 0.64, 0.26, 0.18, 0.30, 0.12, 0.09, 0.11],
    subHarmonicRatio: 0.667,
    subHarmonicLevel: 0.42,
    barkRatio: 1.667,
    barkLevel: 0.54,
    highRpmRatio: 3.333,
    highRpmLevel: 0.48,
    intakeFormantHz: [420, 1680],
    intakeLevel: 0.44,
    forcedInductionLevel: 0.0,
    transmissionMeshLevel: 0.32,
    exhaustCutoffHz: [480, 3850],
    overrunCrackle: 0.72,
    shiftCutSec: 0.048
  },
  v6_tt_lmp: {
    id: 'v6_tt_lmp',
    labelEn: '3.5L Twin-Turbo V6 LMP Hybrid (Sequential)',
    labelAr: 'محرك V6 توين تيربو هجين لومان LMP',
    cylinders: 6,
    ordersPerRev: 3,
    aspiration: 'biturbo',
    gearboxType: 'sequential',
    idleRpm: 1250,
    redlineRpm: 8800,
    harmonics: [0, 0.96, 0.55, 0.92, 0.60, 0.34, 0.48, 0.24, 0.16, 0.20, 0.10, 0.06, 0.05],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.36,
    barkRatio: 1.5,
    barkLevel: 0.48,
    highRpmRatio: 3.0,
    highRpmLevel: 0.42,
    intakeFormantHz: [390, 1520],
    intakeLevel: 0.34,
    forcedInductionLevel: 0.54,
    transmissionMeshLevel: 0.48,
    exhaustCutoffHz: [460, 3650],
    overrunCrackle: 0.80,
    shiftCutSec: 0.042
  },
  v8_supercharged_muscle: {
    id: 'v8_supercharged_muscle',
    labelEn: '6.2L Cross-Plane Supercharged V8 (6MT)',
    labelAr: 'محرك V8 أمريكي سوبرتشارج كروس-بلين',
    cylinders: 8,
    ordersPerRev: 4,
    aspiration: 'supercharged',
    gearboxType: 'manual',
    idleRpm: 820,
    redlineRpm: 6500,
    harmonics: [0, 1.0, 0.94, 0.68, 0.82, 0.36, 0.28, 0.18, 0.22, 0.08, 0.06, 0.03, 0.02],
    subHarmonicRatio: 0.375,
    subHarmonicLevel: 0.82,
    barkRatio: 1.25,
    barkLevel: 0.56,
    highRpmRatio: 2.5,
    highRpmLevel: 0.24,
    intakeFormantHz: [240, 960],
    intakeLevel: 0.30,
    forcedInductionLevel: 0.46,
    transmissionMeshLevel: 0.20,
    exhaustCutoffHz: [310, 2450],
    overrunCrackle: 0.82,
    shiftCutSec: 0.110
  },
  v8_biturbo_suv: {
    id: 'v8_biturbo_suv',
    labelEn: '4.0L Bi-Turbo V8 Performance SUV (8AT)',
    labelAr: 'محرك V8 باي-تيربو فاخر عالي العزم',
    cylinders: 8,
    ordersPerRev: 4,
    aspiration: 'biturbo',
    gearboxType: 'automatic',
    idleRpm: 850,
    redlineRpm: 6800,
    harmonics: [0, 1.0, 0.88, 0.54, 0.64, 0.28, 0.22, 0.12, 0.14, 0.05, 0.04, 0.02, 0.01],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.72,
    barkRatio: 1.333,
    barkLevel: 0.42,
    highRpmRatio: 2.5,
    highRpmLevel: 0.20,
    intakeFormantHz: [230, 880],
    intakeLevel: 0.22,
    forcedInductionLevel: 0.44,
    transmissionMeshLevel: 0.10,
    exhaustCutoffHz: [290, 2250],
    overrunCrackle: 0.48,
    shiftCutSec: 0.088
  },
  v8_flatplane_nordic: {
    id: 'v8_flatplane_nordic',
    labelEn: '5.0L Twin-Turbo Flat-Plane V8 Megacar (9-DCT)',
    labelAr: 'محرك V8 فلات-بلين توين تيربو ميجاكار',
    cylinders: 8,
    ordersPerRev: 4,
    aspiration: 'biturbo',
    gearboxType: 'dual_clutch',
    idleRpm: 1120,
    redlineRpm: 8500,
    harmonics: [0, 0.88, 1.0, 0.46, 0.84, 0.28, 0.44, 0.18, 0.34, 0.10, 0.14, 0.05, 0.06],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.46,
    barkRatio: 1.5,
    barkLevel: 0.56,
    highRpmRatio: 3.0,
    highRpmLevel: 0.44,
    intakeFormantHz: [360, 1480],
    intakeLevel: 0.36,
    forcedInductionLevel: 0.58,
    transmissionMeshLevel: 0.28,
    exhaustCutoffHz: [420, 3650],
    overrunCrackle: 0.86,
    shiftCutSec: 0.044
  },
  v8_flatplane_maranello: {
    id: 'v8_flatplane_maranello',
    labelEn: '4.0L Twin-Turbo Flat-Plane V8 Berlinetta (8-DCT)',
    labelAr: 'محرك V8 إيطالي فلات-بلين توين تيربو',
    cylinders: 8,
    ordersPerRev: 4,
    aspiration: 'biturbo',
    gearboxType: 'dual_clutch',
    idleRpm: 1080,
    redlineRpm: 8200,
    harmonics: [0, 0.82, 1.0, 0.52, 0.88, 0.32, 0.50, 0.20, 0.36, 0.12, 0.15, 0.06, 0.07],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.40,
    barkRatio: 1.5,
    barkLevel: 0.52,
    highRpmRatio: 3.2,
    highRpmLevel: 0.46,
    intakeFormantHz: [380, 1540],
    intakeLevel: 0.38,
    forcedInductionLevel: 0.48,
    transmissionMeshLevel: 0.24,
    exhaustCutoffHz: [440, 3720],
    overrunCrackle: 0.74,
    shiftCutSec: 0.046
  },
  v10_na_spyder: {
    id: 'v10_na_spyder',
    labelEn: '5.2L Naturally Aspirated V10 Spyder (7-DCT)',
    labelAr: 'محرك V10 تنفس طبيعي 8600 RPM',
    cylinders: 10,
    ordersPerRev: 5,
    aspiration: 'na',
    gearboxType: 'dual_clutch',
    idleRpm: 1100,
    redlineRpm: 8600,
    harmonics: [0, 0.86, 0.70, 0.58, 0.48, 1.0, 0.34, 0.28, 0.22, 0.18, 0.46, 0.10, 0.08],
    subHarmonicRatio: 0.6,
    subHarmonicLevel: 0.44,
    barkRatio: 1.4,
    barkLevel: 0.54,
    highRpmRatio: 2.8,
    highRpmLevel: 0.52,
    intakeFormantHz: [440, 1780],
    intakeLevel: 0.46,
    forcedInductionLevel: 0.0,
    transmissionMeshLevel: 0.24,
    exhaustCutoffHz: [480, 3950],
    overrunCrackle: 0.76,
    shiftCutSec: 0.050
  },
  v12_na_solaris: {
    id: 'v12_na_solaris',
    labelEn: '6.5L Naturally Aspirated V12 Supercar (7-DCT)',
    labelAr: 'محرك V12 إيطالي تنفس طبيعي 8700 RPM',
    cylinders: 12,
    ordersPerRev: 6,
    aspiration: 'na',
    gearboxType: 'dual_clutch',
    idleRpm: 1150,
    redlineRpm: 8700,
    harmonics: [0, 0.78, 0.68, 0.88, 0.42, 0.30, 1.0, 0.22, 0.18, 0.36, 0.14, 0.09, 0.40],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.42,
    barkRatio: 1.5,
    barkLevel: 0.58,
    highRpmRatio: 3.0,
    highRpmLevel: 0.58,
    intakeFormantHz: [480, 1920],
    intakeLevel: 0.48,
    forcedInductionLevel: 0.0,
    transmissionMeshLevel: 0.25,
    exhaustCutoffHz: [520, 4150],
    overrunCrackle: 0.80,
    shiftCutSec: 0.052
  },
  v12_na_valkyrie_10k: {
    id: 'v12_na_valkyrie_10k',
    labelEn: '6.5L Cosworth-Style NA V12 Hypercar 10,500 RPM (Sequential)',
    labelAr: 'محرك V12 سباقي تنفس طبيعي 10,500 RPM',
    cylinders: 12,
    ordersPerRev: 6,
    aspiration: 'na',
    gearboxType: 'sequential',
    idleRpm: 1350,
    redlineRpm: 10500,
    harmonics: [0, 0.70, 0.62, 0.92, 0.38, 0.32, 1.0, 0.26, 0.22, 0.44, 0.18, 0.12, 0.48],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.34,
    barkRatio: 1.5,
    barkLevel: 0.62,
    highRpmRatio: 3.0,
    highRpmLevel: 0.68,
    intakeFormantHz: [540, 2240],
    intakeLevel: 0.54,
    forcedInductionLevel: 0.0,
    transmissionMeshLevel: 0.44,
    exhaustCutoffHz: [560, 4350],
    overrunCrackle: 0.84,
    shiftCutSec: 0.042
  },
  v12_biturbo_monarch: {
    id: 'v12_biturbo_monarch',
    labelEn: '6.75L Twin-Turbo Luxury V12 Grand Tourer (8AT)',
    labelAr: 'محرك V12 ملكي مزدوج التيربو فائق النعومة',
    cylinders: 12,
    ordersPerRev: 6,
    aspiration: 'biturbo',
    gearboxType: 'automatic',
    idleRpm: 720,
    redlineRpm: 6000,
    harmonics: [0, 1.0, 0.76, 0.64, 0.32, 0.18, 0.44, 0.10, 0.06, 0.12, 0.04, 0.02, 0.05],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.68,
    barkRatio: 1.5,
    barkLevel: 0.26,
    highRpmRatio: 2.0,
    highRpmLevel: 0.14,
    intakeFormantHz: [210, 760],
    intakeLevel: 0.16,
    forcedInductionLevel: 0.26,
    transmissionMeshLevel: 0.06,
    exhaustCutoffHz: [240, 1850],
    overrunCrackle: 0.08,
    shiftCutSec: 0.095
  },
  w16_quadturbo_aether: {
    id: 'w16_quadturbo_aether',
    labelEn: '8.0L Quad-Turbo W16 Hyper-GT (7-DCT)',
    labelAr: 'محرك W16 رباعي التيربو عملاق العزم',
    cylinders: 16,
    ordersPerRev: 8,
    aspiration: 'quad_turbo',
    gearboxType: 'dual_clutch',
    idleRpm: 920,
    redlineRpm: 6900,
    harmonics: [0, 1.0, 0.88, 0.72, 0.86, 0.40, 0.38, 0.22, 0.54, 0.14, 0.12, 0.08, 0.16],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.76,
    barkRatio: 1.5,
    barkLevel: 0.48,
    highRpmRatio: 2.5,
    highRpmLevel: 0.32,
    intakeFormantHz: [280, 1140],
    intakeLevel: 0.34,
    forcedInductionLevel: 0.66,
    transmissionMeshLevel: 0.20,
    exhaustCutoffHz: [340, 2850],
    overrunCrackle: 0.56,
    shiftCutSec: 0.052
  },
  ev_quadmotor_phantom: {
    id: 'ev_quadmotor_phantom',
    labelEn: 'Quad-Motor Performance Electric Hypercar (Direct Torque-Vectoring)',
    labelAr: 'منظومة دفع كهربائية رباعية المحركات بتوجيه عزم فوري',
    cylinders: 0,
    ordersPerRev: 10,
    aspiration: 'electric',
    gearboxType: 'direct_ev',
    idleRpm: 0,
    redlineRpm: 16000,
    harmonics: [0, 1.0, 0.42, 0.24, 0.14, 0.18, 0.08, 0.04, 0.05, 0.02, 0.03, 0.01, 0.01],
    subHarmonicRatio: 0.5,
    subHarmonicLevel: 0.52,
    barkRatio: 1.5,
    barkLevel: 0.18,
    highRpmRatio: 2.0,
    highRpmLevel: 0.22,
    intakeFormantHz: [180, 740],
    intakeLevel: 0.12,
    forcedInductionLevel: 0.20,
    transmissionMeshLevel: 0.34,
    exhaustCutoffHz: [220, 1380],
    overrunCrackle: 0.0,
    shiftCutSec: 0.0
  }
};

const RATIOS_6MT: readonly number[] = [3.36, 2.24, 1.62, 1.24, 1.0, 0.82];
const RATIOS_6SEQ_TCR: readonly number[] = [3.18, 2.18, 1.64, 1.29, 1.05, 0.88];
const RATIOS_7DCT: readonly number[] = [3.4, 2.35, 1.72, 1.32, 1.05, 0.86, 0.72];
const RATIOS_7SEQ_RACE: readonly number[] = [3.22, 2.28, 1.72, 1.36, 1.11, 0.93, 0.79];
const RATIOS_8AT: readonly number[] = [4.1, 2.72, 1.92, 1.45, 1.15, 0.94, 0.78, 0.66];
const RATIOS_8DCT: readonly number[] = [3.55, 2.48, 1.84, 1.42, 1.14, 0.94, 0.79, 0.67];
const RATIOS_9LST: readonly number[] = [3.75, 2.68, 2.02, 1.58, 1.27, 1.04, 0.87, 0.74, 0.64];
const RATIOS_EV_2SPD: readonly number[] = [2.15, 1.08];

export const VEHICLE_HANDLING_PROFILES: Record<ChassisId, VehicleHandlingProfile> = {
  // ─── PROTOTYPE 1 (RWD): KURO RX-Zero — JDM Twin-Turbo I6 Widebody Drift/Sport Coupé ───
  kuro_drift: {
    chassisId: 'kuro_drift',
    drivetrain: 'RWD',
    awdFrontTorqueBias: 0.0,
    massKg: 1340,
    bodyLengthM: 4.58,
    bodyWidthM: 2.02,
    cgHeightM: 0.46,
    frontWeightFrac: 0.52,
    yawInertiaFactor: 0.82,
    steeringRatio: 13.0,
    maxSteerDeg: 34,
    casterTrailM: 0.044,
    frontTireWidthMm: 255,
    rearTireWidthMm: 275,
    corneringStiffnessFront: 8.2,
    corneringStiffnessRear: 9.0,
    pacejkaShapeC: 1.35,
    loadSensitivityK: 0.052,
    frontSpringRateNm: 54000,
    rearSpringRateNm: 50000,
    dampingRatioFront: 0.78,
    dampingRatioRear: 0.76,
    antiRollFrontBias: 0.55,
    suspTravelBumpM: 0.042,
    suspTravelDroopM: 0.048,
    diffType: 'clutch_2way',
    diffLockAccel: 0.78,
    diffLockCoast: 0.48,
    brakeBiasFront: 0.63,
    aeroCd: 0.32,
    downforceCl: 0.52,
    aeroFrontBias: 0.42,
    gearboxType: 'manual',
    gearRatios: RATIOS_6MT,
    idleRpm: 950,
    redlineRpm: 7500,
    basePeakTorqueNm: 690,
    torqueCurveShape: 'turbo_mid',
    audioProfileId: 'i6_twinturbo_jdm'
  },

  // ─── PROTOTYPE 2 (FWD): Apex GT-R TCR — 2.0T Front-Wheel-Drive Touring Cup Car ───
  gt_apex: {
    chassisId: 'gt_apex',
    drivetrain: 'FWD',
    awdFrontTorqueBias: 1.0,
    massKg: 1280,
    bodyLengthM: 4.46,
    bodyWidthM: 1.98,
    cgHeightM: 0.47,
    frontWeightFrac: 0.61,
    yawInertiaFactor: 0.88,
    steeringRatio: 13.6,
    maxSteerDeg: 31,
    casterTrailM: 0.046,
    frontTireWidthMm: 255,
    rearTireWidthMm: 235,
    corneringStiffnessFront: 8.4,
    corneringStiffnessRear: 8.8,
    pacejkaShapeC: 1.36,
    loadSensitivityK: 0.056,
    frontSpringRateNm: 58000,
    rearSpringRateNm: 54000,
    dampingRatioFront: 0.80,
    dampingRatioRear: 0.79,
    antiRollFrontBias: 0.52,
    suspTravelBumpM: 0.040,
    suspTravelDroopM: 0.046,
    diffType: 'torsen_front',
    diffLockAccel: 0.58,
    diffLockCoast: 0.22,
    brakeBiasFront: 0.68,
    aeroCd: 0.31,
    downforceCl: 0.58,
    aeroFrontBias: 0.41,
    gearboxType: 'sequential',
    gearRatios: RATIOS_6SEQ_TCR,
    idleRpm: 1050,
    redlineRpm: 7300,
    basePeakTorqueNm: 540,
    torqueCurveShape: 'turbo_mid',
    audioProfileId: 'i4_turbo_tcr'
  },

  // ─── PROTOTYPE 3 (AWD): SOLARIS Centenario V12 — Rear-Biased Active AWD Italian Supercar ───
  solaris_v12: {
    chassisId: 'solaris_v12',
    drivetrain: 'AWD',
    awdFrontTorqueBias: 0.30,
    massKg: 1525,
    bodyLengthM: 4.86,
    bodyWidthM: 2.08,
    cgHeightM: 0.43,
    frontWeightFrac: 0.43,
    yawInertiaFactor: 0.84,
    steeringRatio: 12.6,
    maxSteerDeg: 31,
    casterTrailM: 0.042,
    frontTireWidthMm: 265,
    rearTireWidthMm: 345,
    corneringStiffnessFront: 8.9,
    corneringStiffnessRear: 10.8,
    pacejkaShapeC: 1.38,
    loadSensitivityK: 0.044,
    frontSpringRateNm: 68000,
    rearSpringRateNm: 74000,
    dampingRatioFront: 0.82,
    dampingRatioRear: 0.83,
    antiRollFrontBias: 0.58,
    suspTravelBumpM: 0.036,
    suspTravelDroopM: 0.042,
    diffType: 'active_awd',
    diffLockAccel: 0.64,
    diffLockCoast: 0.34,
    brakeBiasFront: 0.62,
    aeroCd: 0.30,
    downforceCl: 1.04,
    aeroFrontBias: 0.39,
    gearboxType: 'dual_clutch',
    gearRatios: RATIOS_7DCT,
    idleRpm: 1150,
    redlineRpm: 8700,
    basePeakTorqueNm: 760,
    torqueCurveShape: 'na_screamer',
    audioProfileId: 'v12_na_solaris'
  },

  // ─── 4. Valkyrie AMR Pro — Ultra-Light Extreme-Downforce RWD NA V12 Hypercar ───
  valkyrie: {
    chassisId: 'valkyrie',
    drivetrain: 'RWD',
    awdFrontTorqueBias: 0.0,
    massKg: 1160,
    bodyLengthM: 4.78,
    bodyWidthM: 2.06,
    cgHeightM: 0.38,
    frontWeightFrac: 0.44,
    yawInertiaFactor: 0.78,
    steeringRatio: 12.2,
    maxSteerDeg: 29,
    casterTrailM: 0.040,
    frontTireWidthMm: 265,
    rearTireWidthMm: 345,
    corneringStiffnessFront: 9.0,
    corneringStiffnessRear: 11.2,
    pacejkaShapeC: 1.40,
    loadSensitivityK: 0.040,
    frontSpringRateNm: 82000,
    rearSpringRateNm: 88000,
    dampingRatioFront: 0.86,
    dampingRatioRear: 0.86,
    antiRollFrontBias: 0.57,
    suspTravelBumpM: 0.032,
    suspTravelDroopM: 0.038,
    diffType: 'torsen_lsd',
    diffLockAccel: 0.62,
    diffLockCoast: 0.36,
    brakeBiasFront: 0.60,
    aeroCd: 0.29,
    downforceCl: 1.28,
    aeroFrontBias: 0.39,
    gearboxType: 'sequential',
    gearRatios: RATIOS_7SEQ_RACE,
    idleRpm: 1350,
    redlineRpm: 10500,
    basePeakTorqueNm: 740,
    torqueCurveShape: 'na_screamer',
    audioProfileId: 'v12_na_valkyrie_10k'
  },

  // ─── 5. Horizon Spyder RS — Mid-Engine RWD NA V10 Open Roadster ───
  spyder_rs: {
    chassisId: 'spyder_rs',
    drivetrain: 'RWD',
    awdFrontTorqueBias: 0.0,
    massKg: 1380,
    bodyLengthM: 4.55,
    bodyWidthM: 2.02,
    cgHeightM: 0.43,
    frontWeightFrac: 0.43,
    yawInertiaFactor: 0.81,
    steeringRatio: 13.0,
    maxSteerDeg: 31,
    casterTrailM: 0.042,
    frontTireWidthMm: 245,
    rearTireWidthMm: 305,
    corneringStiffnessFront: 8.7,
    corneringStiffnessRear: 10.5,
    pacejkaShapeC: 1.38,
    loadSensitivityK: 0.046,
    frontSpringRateNm: 60000,
    rearSpringRateNm: 64000,
    dampingRatioFront: 0.80,
    dampingRatioRear: 0.81,
    antiRollFrontBias: 0.57,
    suspTravelBumpM: 0.037,
    suspTravelDroopM: 0.043,
    diffType: 'torsen_lsd',
    diffLockAccel: 0.60,
    diffLockCoast: 0.32,
    brakeBiasFront: 0.62,
    aeroCd: 0.31,
    downforceCl: 0.86,
    aeroFrontBias: 0.39,
    gearboxType: 'dual_clutch',
    gearRatios: RATIOS_7DCT,
    idleRpm: 1100,
    redlineRpm: 8600,
    basePeakTorqueNm: 650,
    torqueCurveShape: 'na_screamer',
    audioProfileId: 'v10_na_spyder'
  },

  // ─── 6. Track Proto X — Le Mans LMP Hybrid AWD Prototype ───
  track_proto: {
    chassisId: 'track_proto',
    drivetrain: 'AWD',
    awdFrontTorqueBias: 0.32,
    massKg: 1060,
    bodyLengthM: 4.88,
    bodyWidthM: 2.10,
    cgHeightM: 0.35,
    frontWeightFrac: 0.45,
    yawInertiaFactor: 0.77,
    steeringRatio: 11.8,
    maxSteerDeg: 28,
    casterTrailM: 0.038,
    frontTireWidthMm: 285,
    rearTireWidthMm: 345,
    corneringStiffnessFront: 9.4,
    corneringStiffnessRear: 11.4,
    pacejkaShapeC: 1.41,
    loadSensitivityK: 0.036,
    frontSpringRateNm: 92000,
    rearSpringRateNm: 98000,
    dampingRatioFront: 0.88,
    dampingRatioRear: 0.88,
    antiRollFrontBias: 0.57,
    suspTravelBumpM: 0.030,
    suspTravelDroopM: 0.035,
    diffType: 'active_awd',
    diffLockAccel: 0.70,
    diffLockCoast: 0.42,
    brakeBiasFront: 0.59,
    aeroCd: 0.28,
    downforceCl: 1.45,
    aeroFrontBias: 0.40,
    gearboxType: 'sequential',
    gearRatios: RATIOS_7SEQ_RACE,
    idleRpm: 1250,
    redlineRpm: 8800,
    basePeakTorqueNm: 780,
    torqueCurveShape: 'biturbo_broad',
    audioProfileId: 'v6_tt_lmp'
  },

  // ─── 7. AETHER Veyra W16 — Quad-Turbo W16 French Ultra-High-Speed AWD Hyper-GT ───
  aether_gt: {
    chassisId: 'aether_gt',
    drivetrain: 'AWD',
    awdFrontTorqueBias: 0.34,
    massKg: 1890,
    bodyLengthM: 4.66,
    bodyWidthM: 2.06,
    cgHeightM: 0.45,
    frontWeightFrac: 0.45,
    yawInertiaFactor: 0.87,
    steeringRatio: 12.9,
    maxSteerDeg: 31,
    casterTrailM: 0.044,
    frontTireWidthMm: 285,
    rearTireWidthMm: 355,
    corneringStiffnessFront: 9.0,
    corneringStiffnessRear: 11.0,
    pacejkaShapeC: 1.38,
    loadSensitivityK: 0.044,
    frontSpringRateNm: 72000,
    rearSpringRateNm: 78000,
    dampingRatioFront: 0.83,
    dampingRatioRear: 0.84,
    antiRollFrontBias: 0.58,
    suspTravelBumpM: 0.038,
    suspTravelDroopM: 0.044,
    diffType: 'active_awd',
    diffLockAccel: 0.68,
    diffLockCoast: 0.36,
    brakeBiasFront: 0.64,
    aeroCd: 0.27,
    downforceCl: 1.12,
    aeroFrontBias: 0.40,
    gearboxType: 'dual_clutch',
    gearRatios: RATIOS_7DCT,
    idleRpm: 920,
    redlineRpm: 6900,
    basePeakTorqueNm: 1180,
    torqueCurveShape: 'biturbo_broad',
    audioProfileId: 'w16_quadturbo_aether'
  },

  // ─── 8. TITAN Urus-X — High-CG Luxury Bi-Turbo V8 Performance AWD Super-SUV ───
  titan_e_suv: {
    chassisId: 'titan_e_suv',
    drivetrain: 'AWD',
    awdFrontTorqueBias: 0.40,
    massKg: 2160,
    bodyLengthM: 5.06,
    bodyWidthM: 2.08,
    cgHeightM: 0.58,
    frontWeightFrac: 0.54,
    yawInertiaFactor: 0.90,
    steeringRatio: 13.5,
    maxSteerDeg: 33,
    casterTrailM: 0.045,
    frontTireWidthMm: 285,
    rearTireWidthMm: 325,
    corneringStiffnessFront: 8.4,
    corneringStiffnessRear: 9.6,
    pacejkaShapeC: 1.35,
    loadSensitivityK: 0.050,
    frontSpringRateNm: 66000,
    rearSpringRateNm: 64000,
    dampingRatioFront: 0.80,
    dampingRatioRear: 0.80,
    antiRollFrontBias: 0.58,
    suspTravelBumpM: 0.050,
    suspTravelDroopM: 0.056,
    diffType: 'active_awd',
    diffLockAccel: 0.60,
    diffLockCoast: 0.30,
    brakeBiasFront: 0.66,
    aeroCd: 0.35,
    downforceCl: 0.64,
    aeroFrontBias: 0.43,
    gearboxType: 'automatic',
    gearRatios: RATIOS_8AT,
    idleRpm: 850,
    redlineRpm: 6800,
    basePeakTorqueNm: 890,
    torqueCurveShape: 'biturbo_broad',
    audioProfileId: 'v8_biturbo_suv'
  },

  // ─── 9. MONARCH Spectre GT — Stately British Twin-Turbo V12 RWD Ultra-Luxury Grand Tourer ───
  monarch_lux: {
    chassisId: 'monarch_lux',
    drivetrain: 'RWD',
    awdFrontTorqueBias: 0.0,
    massKg: 2280,
    bodyLengthM: 5.26,
    bodyWidthM: 2.04,
    cgHeightM: 0.50,
    frontWeightFrac: 0.52,
    yawInertiaFactor: 0.90,
    steeringRatio: 13.3,
    maxSteerDeg: 33,
    casterTrailM: 0.046,
    frontTireWidthMm: 275,
    rearTireWidthMm: 305,
    corneringStiffnessFront: 8.4,
    corneringStiffnessRear: 9.8,
    pacejkaShapeC: 1.36,
    loadSensitivityK: 0.048,
    frontSpringRateNm: 54000,
    rearSpringRateNm: 52000,
    dampingRatioFront: 0.78,
    dampingRatioRear: 0.78,
    antiRollFrontBias: 0.57,
    suspTravelBumpM: 0.048,
    suspTravelDroopM: 0.054,
    diffType: 'open_comfort',
    diffLockAccel: 0.34,
    diffLockCoast: 0.20,
    brakeBiasFront: 0.65,
    aeroCd: 0.30,
    downforceCl: 0.74,
    aeroFrontBias: 0.43,
    gearboxType: 'automatic',
    gearRatios: RATIOS_8AT,
    idleRpm: 720,
    redlineRpm: 6000,
    basePeakTorqueNm: 920,
    torqueCurveShape: 'biturbo_broad',
    audioProfileId: 'v12_biturbo_monarch'
  },

  // ─── 10. NORDIC Agera-X — Swedish RWD Twin-Turbo V8 Megacar (9-Speed LST) ───
  nordic_jesko: {
    chassisId: 'nordic_jesko',
    drivetrain: 'RWD',
    awdFrontTorqueBias: 0.0,
    massKg: 1390,
    bodyLengthM: 4.76,
    bodyWidthM: 2.06,
    cgHeightM: 0.40,
    frontWeightFrac: 0.44,
    yawInertiaFactor: 0.79,
    steeringRatio: 12.6,
    maxSteerDeg: 29,
    casterTrailM: 0.041,
    frontTireWidthMm: 265,
    rearTireWidthMm: 345,
    corneringStiffnessFront: 8.9,
    corneringStiffnessRear: 11.0,
    pacejkaShapeC: 1.39,
    loadSensitivityK: 0.042,
    frontSpringRateNm: 76000,
    rearSpringRateNm: 82000,
    dampingRatioFront: 0.85,
    dampingRatioRear: 0.85,
    antiRollFrontBias: 0.57,
    suspTravelBumpM: 0.034,
    suspTravelDroopM: 0.040,
    diffType: 'active_e_diff',
    diffLockAccel: 0.70,
    diffLockCoast: 0.38,
    brakeBiasFront: 0.61,
    aeroCd: 0.28,
    downforceCl: 1.24,
    aeroFrontBias: 0.39,
    gearboxType: 'dual_clutch',
    gearRatios: RATIOS_9LST,
    idleRpm: 1120,
    redlineRpm: 8500,
    basePeakTorqueNm: 1080,
    torqueCurveShape: 'turbo_mid',
    audioProfileId: 'v8_flatplane_nordic'
  },

  // ─── 11. STUTTGART 99X RS — Rear-Engine 39/61 RWD 4.0L Flat-6 Track Weapon ───
  stuttgart_99x: {
    chassisId: 'stuttgart_99x',
    drivetrain: 'RWD',
    awdFrontTorqueBias: 0.0,
    massKg: 1435,
    bodyLengthM: 4.57,
    bodyWidthM: 2.00,
    cgHeightM: 0.42,
    frontWeightFrac: 0.39,
    yawInertiaFactor: 0.82,
    steeringRatio: 12.5,
    maxSteerDeg: 30,
    casterTrailM: 0.041,
    frontTireWidthMm: 275,
    rearTireWidthMm: 335,
    corneringStiffnessFront: 9.1,
    corneringStiffnessRear: 11.5,
    pacejkaShapeC: 1.40,
    loadSensitivityK: 0.041,
    frontSpringRateNm: 72000,
    rearSpringRateNm: 86000,
    dampingRatioFront: 0.85,
    dampingRatioRear: 0.87,
    antiRollFrontBias: 0.60,
    suspTravelBumpM: 0.034,
    suspTravelDroopM: 0.040,
    diffType: 'torsen_lsd',
    diffLockAccel: 0.64,
    diffLockCoast: 0.40,
    brakeBiasFront: 0.60,
    aeroCd: 0.31,
    downforceCl: 1.12,
    aeroFrontBias: 0.36,
    gearboxType: 'dual_clutch',
    gearRatios: RATIOS_7DCT,
    idleRpm: 1080,
    redlineRpm: 9000,
    basePeakTorqueNm: 560,
    torqueCurveShape: 'na_screamer',
    audioProfileId: 'flat6_na_gt'
  },

  // ─── 12. MARANELLO F90 Stradale — Agile AWD Twin-Turbo V8 Hybrid Berlinetta ───
  maranello_sf: {
    chassisId: 'maranello_sf',
    drivetrain: 'AWD',
    awdFrontTorqueBias: 0.28,
    massKg: 1570,
    bodyLengthM: 4.71,
    bodyWidthM: 2.02,
    cgHeightM: 0.42,
    frontWeightFrac: 0.44,
    yawInertiaFactor: 0.81,
    steeringRatio: 12.4,
    maxSteerDeg: 30,
    casterTrailM: 0.040,
    frontTireWidthMm: 255,
    rearTireWidthMm: 315,
    corneringStiffnessFront: 8.8,
    corneringStiffnessRear: 10.7,
    pacejkaShapeC: 1.39,
    loadSensitivityK: 0.044,
    frontSpringRateNm: 68000,
    rearSpringRateNm: 74000,
    dampingRatioFront: 0.83,
    dampingRatioRear: 0.84,
    antiRollFrontBias: 0.57,
    suspTravelBumpM: 0.036,
    suspTravelDroopM: 0.042,
    diffType: 'active_awd',
    diffLockAccel: 0.66,
    diffLockCoast: 0.35,
    brakeBiasFront: 0.62,
    aeroCd: 0.30,
    downforceCl: 0.88,
    aeroFrontBias: 0.39,
    gearboxType: 'dual_clutch',
    gearRatios: RATIOS_8DCT,
    idleRpm: 1080,
    redlineRpm: 8200,
    basePeakTorqueNm: 840,
    torqueCurveShape: 'biturbo_broad',
    audioProfileId: 'v8_flatplane_maranello'
  },

  // ─── 13. PHANTOM Vision-01 — Low-CG Quad-Motor Torque-Vectoring Electric Concept ───
  cyber_phantom: {
    chassisId: 'cyber_phantom',
    drivetrain: 'AWD',
    awdFrontTorqueBias: 0.38,
    massKg: 1940,
    bodyLengthM: 4.84,
    bodyWidthM: 2.08,
    cgHeightM: 0.37,
    frontWeightFrac: 0.48,
    yawInertiaFactor: 0.83,
    steeringRatio: 13.0,
    maxSteerDeg: 30,
    casterTrailM: 0.043,
    frontTireWidthMm: 275,
    rearTireWidthMm: 325,
    corneringStiffnessFront: 8.7,
    corneringStiffnessRear: 10.2,
    pacejkaShapeC: 1.38,
    loadSensitivityK: 0.045,
    frontSpringRateNm: 76000,
    rearSpringRateNm: 78000,
    dampingRatioFront: 0.84,
    dampingRatioRear: 0.84,
    antiRollFrontBias: 0.56,
    suspTravelBumpM: 0.035,
    suspTravelDroopM: 0.040,
    diffType: 'ev_vectoring',
    diffLockAccel: 0.82,
    diffLockCoast: 0.45,
    brakeBiasFront: 0.63,
    aeroCd: 0.24,
    downforceCl: 1.06,
    aeroFrontBias: 0.43,
    gearboxType: 'direct_ev',
    gearRatios: RATIOS_EV_2SPD,
    idleRpm: 0,
    redlineRpm: 16000,
    basePeakTorqueNm: 1320,
    torqueCurveShape: 'ev_instant',
    audioProfileId: 'ev_quadmotor_phantom'
  },

  // ─── 14. IRONCLAD Hellcat-GT — Front-Heavy Supercharged V8 RWD American Muscle Beast ───
  detroit_viper: {
    chassisId: 'detroit_viper',
    drivetrain: 'RWD',
    awdFrontTorqueBias: 0.0,
    massKg: 1840,
    bodyLengthM: 4.88,
    bodyWidthM: 2.04,
    cgHeightM: 0.49,
    frontWeightFrac: 0.55,
    yawInertiaFactor: 0.88,
    steeringRatio: 13.2,
    maxSteerDeg: 33,
    casterTrailM: 0.045,
    frontTireWidthMm: 275,
    rearTireWidthMm: 315,
    corneringStiffnessFront: 8.4,
    corneringStiffnessRear: 9.4,
    pacejkaShapeC: 1.35,
    loadSensitivityK: 0.050,
    frontSpringRateNm: 58000,
    rearSpringRateNm: 54000,
    dampingRatioFront: 0.78,
    dampingRatioRear: 0.76,
    antiRollFrontBias: 0.56,
    suspTravelBumpM: 0.044,
    suspTravelDroopM: 0.050,
    diffType: 'clutch_2way',
    diffLockAccel: 0.76,
    diffLockCoast: 0.44,
    brakeBiasFront: 0.66,
    aeroCd: 0.35,
    downforceCl: 0.64,
    aeroFrontBias: 0.44,
    gearboxType: 'manual',
    gearRatios: RATIOS_6MT,
    idleRpm: 820,
    redlineRpm: 6500,
    basePeakTorqueNm: 940,
    torqueCurveShape: 'supercharged_linear',
    audioProfileId: 'v8_supercharged_muscle'
  }
};

export function getVehicleHandlingProfile(chassisId: ChassisId): VehicleHandlingProfile {
  return VEHICLE_HANDLING_PROFILES[chassisId] ?? VEHICLE_HANDLING_PROFILES.solaris_v12;
}

export function getEngineAudioProfile(profileId: EngineAudioProfileId): EngineAudioProfile {
  return ENGINE_AUDIO_PROFILES[profileId] ?? ENGINE_AUDIO_PROFILES.v12_na_solaris;
}

export function getEngineAudioProfileForChassis(chassisId: ChassisId): EngineAudioProfile {
  const hp = getVehicleHandlingProfile(chassisId);
  return getEngineAudioProfile(hp.audioProfileId);
}

export function getDrivingFeelProfile(id?: DrivingFeelProfileId): DrivingFeelProfileConfig {
  if (id && id in DRIVING_FEEL_PROFILES) {
    return DRIVING_FEEL_PROFILES[id];
  }
  return DRIVING_FEEL_PROFILES[DEFAULT_DRIVING_FEEL_PROFILE];
}
