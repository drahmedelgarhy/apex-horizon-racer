import * as THREE from 'three';
import { GameAudio, type EngineFamily } from './audio';
import { buildCarMesh, type BuiltCarRig } from './carMesh';
import {
  computeCarStats,
  createAICarForPI,
  createPresetCarForChassis,
  getChassisDef,
  getTrackDef,
  type CarBuild,
  type ChassisId,
  type TrackId
} from './catalog';
import { DebugTelemetryOverlay } from './debugTelemetry';
import type { DriverSettings } from './driverProfile';
import { DynamicDrivingLine } from './drivingLine';
import {
  DRIVING_FEEL_PROFILES,
  getVehicleHandlingProfile,
  type DrivingFeelProfileId,
  type GearboxType
} from './handlingProfiles';
import {
  UnifiedInputManager,
  type SyntheticGamepadState,
  type UnifiedInputFrame
} from './inputManager';
import {
  configureRendererColor,
  configureSunShadow,
  createDaytimeEnvMap,
  createPostPipeline,
  getTimeOfDayLighting,
  setupAtmosphere,
  type TimeOfDay,
  type TimeOfDayLighting,
  type WeatherMode
} from './pbrMaterials';
import {
  AtmosphericRainSystem,
  createVolumetricLightCone,
  PlanarRoadReflector
} from './planarReflection';
import {
  getQualityConfig,
  PerformanceMonitor,
  type PerformanceSnapshot,
  type QualityConfig
} from './quality';
import { TireMarksSystem, type SurfaceType } from './tireMarks';
import { buildTrack, type BuiltTrack } from './trackBuilder';
import { VehiclePhysics, type HandlingMode, type VehicleStepOutput } from './vehiclePhysics';
import { DrivingVFX } from './vfx';

export type CameraMode = 'chase' | 'close' | 'hood' | 'cockpit' | 'showcase';
export type DriveMode = 'race' | 'freeroam';
export type AIPersonalityId = 'balanced' | 'aggressive' | 'defensive' | 'technical' | 'high_speed';

const AI_PERSONALITY_POOL: Array<{
  id: AIPersonalityId;
  labelAr: string;
  cornerFactor: number;
  paceBias: number;
  laneInterval: number;
  nitroChance: number;
}> = [
  { id: 'balanced', labelAr: 'متوازن', cornerFactor: 1.0, paceBias: 0.89, laneInterval: 2.6, nitroChance: 0.005 },
  { id: 'aggressive', labelAr: 'هجومي', cornerFactor: 1.07, paceBias: 0.93, laneInterval: 1.6, nitroChance: 0.011 },
  { id: 'defensive', labelAr: 'دفاعي', cornerFactor: 0.96, paceBias: 0.87, laneInterval: 3.6, nitroChance: 0.004 },
  { id: 'technical', labelAr: 'تقني', cornerFactor: 1.12, paceBias: 0.91, laneInterval: 2.2, nitroChance: 0.006 },
  { id: 'high_speed', labelAr: 'سرعة قصوى', cornerFactor: 0.94, paceBias: 0.95, laneInterval: 2.8, nitroChance: 0.013 }
];

export interface WorldEventNotification {
  type: 'speed_trap' | 'drift_zone' | 'clean_sector' | 'perfect_launch';
  value: number;
  target?: number;
  titleAr: string;
  collisionsDelta?: number;
  drivenKmDelta?: number;
}

export const CAMERA_MODE_LABELS: Record<CameraMode, string> = {
  chase: 'خلفية',
  close: 'قريبة',
  hood: 'الكبوت',
  cockpit: 'المقصورة',
  showcase: 'سينمائية'
};

export interface OnlinePeerSpec {
  uid: string;
  displayName: string;
  pi: number;
  tier: string;
  slot: number;
  carSnapshot?: CarBuild;
}

export interface AISpec {
  id: string;
  displayName: string;
  pi: number;
  tier: string;
  slot: number;
  seed: number;
  personality?: AIPersonalityId;
}

export interface PeerTelemetry {
  uid: string;
  s: number;
  progressS?: number;
  d: number;
  h: number;
  speed: number;
  yaw: number;
  pitch: number;
  roll: number;
  nitro: boolean;
  boost: boolean;
  finished: boolean;
  finishTimeMs: number;
}

export interface RaceHUDState {
  mode: DriveMode;
  timeOfDay: TimeOfDay;
  weather: WeatherMode;
  phase: 'countdown' | 'racing' | 'finished';
  countdownNum: number;
  lightsLit: number; // 0..5 red F1 start lights; 6 = GO green
  launchRpmNorm: number;
  launchInSweetSpot: boolean;
  launchOverRev: boolean;
  launchResult: 'none' | 'perfect' | 'wheelspin' | 'bog';
  launchBannerActive: boolean;
  speedKmh: number;
  gear: number;
  gearLabel: string;
  rpm: number;
  rpmNorm: number;
  turboBoost: number;
  nitroPct: number;
  absActive: boolean;
  tcsActive: boolean;
  escActive: boolean;
  driftAngleDeg: number;
  inTunnel: boolean;
  position: number;
  totalRacers: number;
  currentLap: number;
  totalLaps: number;
  distanceLeftM: number;
  progressPct: number;
  elapsedMs: number;
  skillScore: number;
  skillMult: number;
  skillLabel: string;
  skillActive: boolean;
  totalSkillBanked: number;
  maxMultiplier: number;
  isDrafting: boolean;
  isDrifting: boolean;
  isReversing: boolean;
  isAirborne: boolean;
  isBoosting: boolean;
  isLooping: boolean;
  surface: SurfaceType;
  cameraMode: CameraMode;
  handlingMode: HandlingMode;
  feelProfile: DrivingFeelProfileId;
  virtualWheelDeg: number;
  activeTireMarks: number;
  activeParticles: number;
  worldEventBanner: string;
  worldEventActive: boolean;
  driftZoneActive: boolean;
  driftZoneScore: number;
  lastSpeedTrapKmh: number;
  perf: PerformanceSnapshot;
  rivals: Array<{
    id: string;
    name: string;
    s: number;
    isOnline: boolean;
    finished: boolean;
    finishTimeMs: number;
  }>;
}

export interface RaceFinishSummary {
  trackId: TrackId;
  finishTimeMs: number;
  position: number;
  totalRacers: number;
  skillScore: number;
  maxMultiplier: number;
  creditsEarned: number;
  xpEarned: number;
  isOnline: boolean;
  cleanRace: boolean;
  collisionsCount: number;
  standings: Array<{
    name: string;
    isPlayer: boolean;
    isOnline: boolean;
    finishTimeMs: number;
    pi: number;
    tier: string;
  }>;
}

interface RivalActor {
  id: string;
  name: string;
  isOnline: boolean;
  personality: AIPersonalityId;
  personalityLabelAr: string;
  cornerFactor: number;
  laneInterval: number;
  nitroChance: number;
  pi: number;
  tier: string;
  carBuild: CarBuild;
  rig: BuiltCarRig;
  s: number;
  progressS: number;
  d: number;
  h: number;
  speed: number;
  latVel: number;
  yawVel: number;
  psi: number;
  massKg: number;
  yawInertia: number;
  halfL: number;
  halfW: number;
  hitRecoveryTimer: number;
  targetSpeed: number;
  laneTarget: number;
  laneTimer: number;
  yaw: number;
  pitch: number;
  roll: number;
  nitro: boolean;
  boost: boolean;
  finished: boolean;
  finishTimeMs: number;
  labelEl: HTMLDivElement;
}

interface AmbientTrafficActor {
  rig: BuiltCarRig;
  s: number;
  d: number;
  speedMs: number;
  beamL: ReturnType<typeof createVolumetricLightCone>;
  beamR: ReturnType<typeof createVolumetricLightCone>;
  tailGlow: THREE.PointLight;
}

export interface RaceStartConfig {
  mode?: DriveMode;
  timeOfDay?: TimeOfDay;
  weather?: WeatherMode;
  driverSettings?: DriverSettings;
  trackId: TrackId;
  laps?: number;
  playerCar: CarBuild;
  playerName: string;
  isOnline: boolean;
  startAtMs?: number;
  quality?: QualityConfig;
  onlinePeers: OnlinePeerSpec[];
  aiSpecs: AISpec[];
  playerSlot: number;
  onHUD: (state: RaceHUDState) => void;
  onFinish: (summary: RaceFinishSummary) => void;
  onWorldEvent?: (evt: WorldEventNotification) => void;
  onSendTelemetry?: (tel: Omit<PeerTelemetry, 'uid'>) => void;
}

const CAMERA_ORDER: CameraMode[] = ['chase', 'close', 'hood', 'cockpit', 'showcase'];
const FIXED_DT = 1 / 120; // 120Hz deterministic physics step
const MAX_SUBSTEPS_PER_FRAME = 8; // Up to 66ms/frame real-time parity without slow-mo or spiral-of-death
const COUNTDOWN_TOTAL_MS = 3400;

export class RaceEngine {
  private container: HTMLElement;
  private labelsLayer: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private envMap: THREE.Texture;
  private readonly envMapCache = new Map<string, THREE.Texture>();
  private atmosphere: ReturnType<typeof setupAtmosphere>;
  private post: ReturnType<typeof createPostPipeline>;
  private planarReflector: PlanarRoadReflector;
  private rainSystem: AtmosphericRainSystem;
  private track: BuiltTrack;
  private playerRig: BuiltCarRig;
  private physics: VehiclePhysics;
  private tireMarks: TireMarksSystem;
  private vfx: DrivingVFX;
  private perfMon: PerformanceMonitor;
  private quality: QualityConfig;
  private rivals: RivalActor[] = [];
  private ambientTraffic: AmbientTrafficActor[] = [];
  private audio: GameAudio;
  private config: RaceStartConfig;
  private mode: DriveMode;
  private handlingMode: HandlingMode = 'grip';
  private feelProfile: DrivingFeelProfileId = 'sport';
  private gearboxType: GearboxType = 'dual_clutch';
  private engineFamily: EngineFamily = 'v12';
  private inputMgr: UnifiedInputManager;
  private telemetryOverlay: DebugTelemetryOverlay;
  private drivingLineMesh!: DynamicDrivingLine;
  private lastInputFrame: UnifiedInputFrame = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
    nitro: false,
    shiftUp: false,
    shiftDown: false,
    source: 'keyboard',
    virtualWheelDeg: 0
  };
  private timeOfDay: TimeOfDay;
  private weather: WeatherMode = 'clear';
  private roadWetness = 0;
  private lighting: TimeOfDayLighting;
  private visualStage = 6;
  private steerSensitivity = 1.0;
  private reduceMotion = false;
  private stageCameraLock: { pos: THREE.Vector3; look: THREE.Vector3; fov: number } | null = null;
  private rafId = 0;
  private lastTs = 0;
  private accumulator = 0;
  private disposed = false;
  private qaLoopPaused = false;
  private cameraMode: CameraMode = 'chase';
  private camBlendTimer = 0;
  private camPitchInertia = 0;
  private camSuspOffset = 0;
  private camRollInertia = 0;
  private time = 0;
  private finishS = 9600;
  private totalLaps = 1;
  private currentLap = 1;
  private raceProgressS = 38;
  private carCollisionAudioCooldown = 0;

  // Race, Launch Control, World Events & Finish Slow-Mo state
  private phase: 'countdown' | 'racing' | 'finished' = 'countdown';
  private startAtMs = 0;
  private countdownStartedAtMs = 0;
  private lastLightsLit = 0;
  private launchRpmNorm = 0;
  private launchInSweetSpot = false;
  private launchOverRev = false;
  private launchResult: 'none' | 'perfect' | 'wheelspin' | 'bog' = 'none';
  private launchBannerTimer = 0;
  private finishSlowMoTimer = 0;
  private finishModalSent = false;
  private raceElapsedMs = 0;
  private finishTimeMs = 0;
  private finishNotified = false;
  private lastTelemetryAt = 0;
  private lastHudAt = 0;
  private drafting = false;
  private cleanTimer = 0;
  private collisionsCount = 0;
  private speedTrapPassed = false;
  private lastSpeedTrapKmh = 0;
  private driftZoneActive = false;
  private driftZoneDone = false;
  private driftZoneScore = 0;
  private worldEventBanner = '';
  private worldEventTimer = 0;
  private passedSet = new Set<string>();
  private skillScore = 0;
  private skillMult = 1.0;
  private skillTimer = 0;
  private skillLabel = '';
  private totalSkillBanked = 0;
  private maxMultiplier = 1.0;
  private shakeIntensity = 0;
  private lastPhysOut: VehicleStepOutput | null = null;
  private rivalBumpCooldown = 0;
  private inTunnel = false;
  private headlightL!: THREE.SpotLight;
  private headlightR!: THREE.SpotLight;
  private headlightBeamL!: ReturnType<typeof createVolumetricLightCone>;
  private headlightBeamR!: ReturnType<typeof createVolumetricLightCone>;
  private tailGlowLight!: THREE.PointLight;
  private headlightLevel = 0.35;

  // Interpolation states (prev -> curr) for silky 60/120Hz motion
  private prevPose = { s: 38, d: 0, h: 0, yaw: 0 };
  private currPose = { s: 38, d: 0, h: 0, yaw: 0 };

  // Inputs
  private keys = new Set<string>();
  private touchState = {
    left: false,
    right: false,
    brake: false,
    nitro: false,
    drift: false,
    gas: true
  };
  private stats;

  // Reusable scratch math objects (zero GC per frame!)
  private scratchPos = new THREE.Vector3();
  private scratchQuat = new THREE.Quaternion();
  private scratchMat = new THREE.Matrix4();
  private scratchEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private scratchExtraQ = new THREE.Quaternion();
  private scratchNegTan = new THREE.Vector3();
  private scratchCarFwd = new THREE.Vector3();
  private scratchCarUp = new THREE.Vector3();
  private scratchCarRight = new THREE.Vector3();
  private scratchCarVel = new THREE.Vector3();
  private scratchSparkPos = new THREE.Vector3();
  private scratchSparkNorm = new THREE.Vector3();
  private scratchWorldLabel = new THREE.Vector3();
  private scratchCamOffset = new THREE.Vector3();
  private camSmoothPos = new THREE.Vector3();
  private camSmoothLook = new THREE.Vector3();
  private camDesiredPos = new THREE.Vector3();
  private camDesiredLook = new THREE.Vector3();
  private camHeadingDir = new THREE.Vector3(0, 0, -1);
  private camHeadingInit = false;
  private camInitialized = false;

  constructor(container: HTMLElement, labelsLayer: HTMLElement, audio: GameAudio, config: RaceStartConfig) {
    this.container = container;
    this.labelsLayer = labelsLayer;
    this.audio = audio;
    this.config = config;
    this.mode = config.mode || 'race';
    this.feelProfile = config.isOnline ? 'sport' : (config.driverSettings?.feelProfile ?? 'sport');
    this.handlingMode = this.feelProfile === 'pro' ? 'pro_drift' : 'grip';
    const vehProfile = getVehicleHandlingProfile(config.playerCar.chassis);
    this.gearboxType = vehProfile.gearboxType;
    this.engineFamily = getChassisDef(config.playerCar.chassis).engineFamily || 'v12';
    this.inputMgr = new UnifiedInputManager();
    this.telemetryOverlay = new DebugTelemetryOverlay(document.body);
    this.timeOfDay = config.timeOfDay || config.driverSettings?.timeOfDay || 'day';
    this.weather = config.weather || config.driverSettings?.weather || 'clear';
    this.roadWetness = this.weather === 'rain' ? 1.0 : 0.0;
    this.quality = config.quality || getQualityConfig('medium');
    this.stats = computeCarStats(config.playerCar);
    this.perfMon = new PerformanceMonitor(this.quality.preset);
    this.labelsLayer.innerHTML = '';

    const trackDef = getTrackDef(config.trackId);
    this.lighting = getTimeOfDayLighting(this.timeOfDay, trackDef, this.weather);
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.quality.antialias,
      powerPreference: 'high-performance'
    });
    this.renderer.setSize(width, height);
    configureRendererColor(this.renderer, this.quality);
    this.renderer.toneMappingExposure = this.lighting.exposure;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    // Technique 05 & 07: HDR PMREM reflections (day, golden hour, night skyline, rain overcast)
    this.envMap = createDaytimeEnvMap(this.renderer, {
      skyTop: this.lighting.skyTop,
      skyHorizon: this.lighting.skyHorizon,
      groundColor: trackDef.terrainColor,
      sunColor: this.lighting.sunColor,
      sunDir: this.lighting.sunDir,
      size: this.quality.envMapSize,
      timeOfDay: this.timeOfDay,
      weather: this.weather,
      cloudDensity: this.lighting.cloudDensity,
      cloudTintTop: this.lighting.cloudTintTop,
      cloudTintBottom: this.lighting.cloudTintBottom
    });
    this.scene.environment = this.envMap;

    this.camera = new THREE.PerspectiveCamera(62, width / height, 0.16, this.quality.drawDistance + 950);

    // Technique 10: Analytic Rayleigh/Mie sky + animated volumetric clouds + clear-night stars
    const sunPos = this.lighting.sunDir.clone().multiplyScalar(1400);
    this.atmosphere = setupAtmosphere(this.scene, {
      skyTop: this.lighting.skyTop,
      skyHorizon: this.lighting.skyHorizon,
      fogColor: this.lighting.fogColor,
      sunPos,
      quality: this.quality,
      timeOfDay: this.timeOfDay,
      weather: this.weather
    });
    this.atmosphere.setTimeOfDay(this.lighting);

    // Natural lighting balance driven by TimeOfDay + Weather
    this.hemi = new THREE.HemisphereLight(
      this.lighting.hemiSkyColor,
      this.lighting.hemiGroundColor,
      this.lighting.hemiIntensity
    );
    this.scene.add(this.hemi);

    // Technique 06: Soft Directional Shadows tracking player vehicle along active sun/moon vector
    this.sun = new THREE.DirectionalLight(this.lighting.sunColor, this.lighting.sunIntensity);
    configureSunShadow(this.sun, this.quality, 46);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    // Technique 07: Real-Time Planar Reflection render target for wet asphalt & standing puddles
    this.planarReflector = new PlanarRoadReflector(this.quality.planarReflectionScale);
    this.planarReflector.uniforms.uRoadWetness.value = this.roadWetness;
    this.planarReflector.uniforms.uRainIntensity.value = this.weather === 'rain' ? 1.0 : 0.0;

    // Technique 09: 3D GPU-wrapped velocity-slanted rain streaks
    this.rainSystem = new AtmosphericRainSystem(2200);
    this.scene.add(this.rainSystem.points);

    // Build continuous realistic 4-lane highway track, architectural urban blocks, wave ocean & world event gates
    this.track = buildTrack(config.trackId, this.quality, this.planarReflector.uniforms);
    this.totalLaps =
      this.mode === 'freeroam'
        ? 1
        : Math.max(1, config.laps ?? (this.track.isClosedLoop ? (trackDef.defaultLaps ?? 2) : 1));
    this.currentLap = 1;
    this.finishS =
      this.track.isClosedLoop && this.mode === 'race'
        ? Math.round(this.track.totalLength * this.totalLaps - 38)
        : this.track.finishS;
    this.track.setTimeOfDay?.(
      this.lighting.sunDir,
      this.lighting.sunColor,
      this.lighting.skyHorizon,
      this.lighting.fogColor,
      this.timeOfDay,
      this.weather
    );
    this.scene.add(this.track.group);

    // Pooled dynamic Tire Marks, Driving VFX & optional 3D Dynamic Driving Line systems
    this.tireMarks = new TireMarksSystem(this.scene, this.quality.maxTireMarkSegments);
    this.vfx = new DrivingVFX(this.scene, this.quality.maxParticles);
    this.drivingLineMesh = new DynamicDrivingLine(this.scene);

    // 4-Lane Staggered Starting Grid (Free Roam starts clean on open road without countdown)
    const laneOffsets = [-7.8, -2.6, 2.6, 7.8, -7.8, -2.6, 2.6, 7.8, -7.8, -2.6, 2.6, 7.8];
    const slot = config.playerSlot % laneOffsets.length;
    const startS = this.mode === 'freeroam' ? 40 : 40 - Math.floor(slot / 4) * 11 - (slot % 2) * 2.4;
    const startD = this.mode === 'freeroam' ? 0 : laneOffsets[slot];

    this.prevPose = { s: startS, d: startD, h: 0, yaw: 0 };
    this.currPose = { s: startS, d: startD, h: 0, yaw: 0 };
    this.raceProgressS = startS;

    this.physics = new VehiclePhysics(config.playerCar, startS, startD, this.track.totalLength, {
      isClosedLoop: this.track.isClosedLoop,
      freeHeading360: true,
      handlingMode: this.handlingMode
    });
    this.physics.setFeelProfile(this.feelProfile);
    if (config.driverSettings) {
      this.setDriverSettings(config.driverSettings);
    }
    if (config.isOnline) {
      // Standardized fair competitive assist policy for ranked online races (Section 10 & 11)
      this.feelProfile = 'sport';
      this.physics.setFeelProfile('sport');
      this.physics.setAssists({ abs: true, tcs: true, esc: true, steerAssist: true });
    }

    this.playerRig = buildCarMesh(config.playerCar, {
      fresnelEnabled: this.quality.fresnelRim,
      contactAO: this.quality.contactAO,
      detailLevel: 'high'
    });
    const hlTint = config.playerCar.bodyConfig.headlightTint;
    const hlHex = hlTint === 'ice_blue' ? 0xd4f1ff : hlTint === 'warm_gt' ? 0xffefd2 : 0xf0f7ff;
    this.headlightL = new THREE.SpotLight(hlHex, 10, 84, 0.44, 0.64, 1.35);
    this.headlightL.position.set(-0.72, 0.68, -2.05);
    this.headlightL.target.position.set(-0.88, -0.18, -36);
    this.headlightR = new THREE.SpotLight(hlHex, 10, 84, 0.44, 0.64, 1.35);
    this.headlightR.position.set(0.72, 0.68, -2.05);
    this.headlightR.target.position.set(0.88, -0.18, -36);

    // Technique 10: Volumetric 3D scattered headlight cones interacting with fog, night & rain
    this.headlightBeamL = createVolumetricLightCone(hlHex, 26, 3.6);
    this.headlightBeamL.mesh.position.set(-0.72, 0.66, -2.08);
    this.headlightBeamL.mesh.rotation.x = -0.032;
    this.headlightBeamR = createVolumetricLightCone(hlHex, 26, 3.6);
    this.headlightBeamR.mesh.position.set(0.72, 0.66, -2.08);
    this.headlightBeamR.mesh.rotation.x = -0.032;

    this.tailGlowLight = new THREE.PointLight(0xff1828, 1.4, 8.5, 1.65);
    this.tailGlowLight.position.set(0, 0.50, 2.28);
    this.playerRig.root.add(
      this.headlightL,
      this.headlightL.target,
      this.headlightR,
      this.headlightR.target,
      this.headlightBeamL.mesh,
      this.headlightBeamR.mesh,
      this.tailGlowLight
    );
    this.scene.add(this.playerRig.root);

    // Spawn online peers & circuit rivals in Race mode, or sculpted ambient traffic in Free Roam
    if (this.mode === 'race') {
      for (const peer of config.onlinePeers) {
        const carBuild =
          peer.carSnapshot && peer.carSnapshot.chassis
            ? { ...peer.carSnapshot, id: peer.uid, pi: peer.pi, tier: peer.tier as CarBuild['tier'] }
            : createAICarForPI(peer.pi, peer.slot * 31);
        this.spawnRival(peer.uid, peer.displayName, true, peer.pi, peer.tier, carBuild, peer.slot);
      }

      for (const ai of config.aiSpecs) {
        const carBuild = createAICarForPI(ai.pi, ai.seed);
        this.spawnRival(ai.id, ai.displayName, false, ai.pi, ai.tier, carBuild, ai.slot, ai.personality);
      }
    } else if (this.quality.preset !== 'low') {
      this.spawnAmbientTraffic();
    }

    // Technique 11 & 12: Post-processing pipeline (selective Bloom + Velocity Motion Blur + Color Grading + ACES)
    this.post = createPostPipeline(this.renderer, this.scene, this.camera, this.quality);
    this.post.setMotionState?.(0, 0, this.timeOfDay, this.weather, this.reduceMotion);

    this.countdownStartedAtMs = Date.now();
    if (this.mode === 'freeroam') {
      this.phase = 'racing';
      this.startAtMs = this.countdownStartedAtMs - 10;
      this.lastLightsLit = 6;
      this.triggerWorldBanner('جولة العالم المفتوح — اختبر رادار السرعة ومنطقة الانزلاق بحرية', 4.0);
    } else {
      this.phase = 'countdown';
      this.startAtMs = config.startAtMs || this.countdownStartedAtMs + COUNTDOWN_TOTAL_MS;
      if (config.isOnline) {
        this.triggerWorldBanner('سباق تنافسي موحّد — نمط الاستجابة القياسي (SPORT · ABS / TCS / ESC)', 4.0);
      }
    }
    this.audio.unlock();
    this.audio.setVehicleProfile(config.playerCar.chassis);

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);

    // Initial placement + shader pre-compilation (zero first-corner shader stutter!)
    this.positionCarOnTrack(this.playerRig.root, startS, startD, 0, 0, 0, 0);
    for (const r of this.rivals) {
      this.positionCarOnTrack(r.rig.root, r.s, r.d, r.h, r.yaw, r.pitch, r.roll);
    }
    for (const tr of this.ambientTraffic) {
      this.positionCarOnTrack(tr.rig.root, tr.s, tr.d, 0, 0, 0, 0);
    }
    this.syncVolumetricHeadlights(0);
    this.updateCamera(1, true, 0);
    try {
      this.renderer.compile(this.scene, this.camera);
    } catch {
      // ignore if software driver skips compile
    }
    this.exposeQAHook();

    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private triggerWorldBanner(text: string, durationSec = 3.2): void {
    this.worldEventBanner = text;
    this.worldEventTimer = durationSec;
  }

  public getTimeOfDay(): TimeOfDay {
    return this.timeOfDay;
  }

  public getWeather(): WeatherMode {
    return this.weather;
  }

  private applyEnvironmentLighting(): void {
    const trackDef = getTrackDef(this.config.trackId);
    this.lighting = getTimeOfDayLighting(this.timeOfDay, trackDef, this.weather);

    this.hemi.color.setHex(this.lighting.hemiSkyColor);
    this.hemi.groundColor.setHex(this.lighting.hemiGroundColor);
    this.hemi.intensity = this.lighting.hemiIntensity;

    this.sun.color.setHex(this.lighting.sunColor);
    this.sun.intensity = this.lighting.sunIntensity;
    this.renderer.toneMappingExposure = this.lighting.exposure;

    const cacheKey = `${this.timeOfDay}_${this.weather}_${this.quality.envMapSize}`;
    let nextEnv = this.envMapCache.get(cacheKey);
    if (!nextEnv) {
      nextEnv = createDaytimeEnvMap(this.renderer, {
        skyTop: this.lighting.skyTop,
        skyHorizon: this.lighting.skyHorizon,
        groundColor: trackDef.terrainColor,
        sunColor: this.lighting.sunColor,
        sunDir: this.lighting.sunDir,
        size: this.quality.envMapSize,
        timeOfDay: this.timeOfDay,
        weather: this.weather,
        cloudDensity: this.lighting.cloudDensity,
        cloudTintTop: this.lighting.cloudTintTop,
        cloudTintBottom: this.lighting.cloudTintBottom
      });
      this.envMapCache.set(cacheKey, nextEnv);
    }
    this.envMap = nextEnv;
    this.scene.environment = this.envMap;

    this.atmosphere.setTimeOfDay(this.lighting);
    this.track.setTimeOfDay?.(
      this.lighting.sunDir,
      this.lighting.sunColor,
      this.lighting.skyHorizon,
      this.lighting.fogColor,
      this.timeOfDay,
      this.weather
    );
    if (this.scene.fog && (this.scene.fog as THREE.FogExp2).isFogExp2) {
      const fog = this.scene.fog as THREE.FogExp2;
      const baseFog = this.quality.volumetricFog ? 0.00052 : 0.00038;
      fog.color.setHex(this.lighting.fogColor);
      fog.density = baseFog * this.lighting.fogDensityScale;
    }
    this.syncVolumetricHeadlights(0);
    this.post.setMotionState?.(
      this.lastPhysOut?.speedKmh ?? 0,
      (this.lastPhysOut?.yawRateDegS ?? 0) * (Math.PI / 180),
      this.timeOfDay,
      this.weather,
      this.reduceMotion
    );
  }

  public setTimeOfDay(tod: TimeOfDay): void {
    if (this.disposed || this.timeOfDay === tod) return;
    this.timeOfDay = tod;
    this.applyEnvironmentLighting();
  }

  public setWeather(weather: WeatherMode, instantWet = true): void {
    if (this.disposed) return;
    if (this.weather === weather) {
      if (instantWet) {
        this.roadWetness = weather === 'rain' ? 1.0 : 0.0;
        this.planarReflector.uniforms.uRoadWetness.value = this.roadWetness;
      }
      return;
    }
    this.weather = weather;
    if (instantWet) {
      this.roadWetness = weather === 'rain' ? 1.0 : 0.0;
    }
    this.planarReflector.uniforms.uRoadWetness.value = this.roadWetness;
    this.planarReflector.uniforms.uRainIntensity.value = weather === 'rain' ? 1.0 : 0.0;
    this.track.setWeather?.(weather);
    this.applyEnvironmentLighting();
  }

  private syncVolumetricHeadlights(steerAngleRad: number): void {
    const isNight = this.timeOfDay === 'night';
    const isDusk = this.timeOfDay === 'sunset' || this.timeOfDay === 'sunrise';
    const isRain = this.weather === 'rain';
    const isInterior = this.cameraMode === 'cockpit' || this.cameraMode === 'hood';
    const showBeams = this.quality.volumetricBeams && !isInterior;

    const beamAlpha = !showBeams
      ? 0.0
      : this.inTunnel
        ? 0.92
        : isNight
          ? isRain
            ? 0.96
            : 0.76
          : isDusk
            ? isRain
              ? 0.48
              : 0.28
            : isRain
              ? 0.22
              : 0.0;

    this.headlightBeamL.setOpacity(beamAlpha);
    this.headlightBeamR.setOpacity(beamAlpha);
    const yawPan = THREE.MathUtils.clamp(-steerAngleRad * 0.42, -0.22, 0.22);
    this.headlightBeamL.mesh.rotation.y = yawPan;
    this.headlightBeamR.mesh.rotation.y = yawPan;

    const trafficAlpha = this.quality.volumetricBeams ? beamAlpha * 0.72 : 0.0;
    for (const tr of this.ambientTraffic) {
      tr.beamL.setOpacity(trafficAlpha);
      tr.beamR.setOpacity(trafficAlpha);
      tr.tailGlow.intensity = isNight ? 2.4 : isDusk || isRain ? 1.4 : 0.45;
    }
  }

  public setVisualStage(stage: number): void {
    if (this.disposed) return;
    this.visualStage = Math.max(0, Math.min(6, Math.round(stage)));
    this.track.setVisualStage?.(this.visualStage);
    this.atmosphere.setVisualStage(this.visualStage);

    // Stage 0-3: disable shadows & bloom so Stage 4 Lighting Transformation shows exact real shadow/scattering gain!
    const enableShadows = this.visualStage >= 4 && this.quality.shadowEnabled;
    this.renderer.shadowMap.enabled = enableShadows;
    this.sun.castShadow = enableShadows;
    this.sun.shadow.needsUpdate = true;

    const stageQuality: QualityConfig = {
      ...this.quality,
      bloomEnabled: this.visualStage >= 4 && this.quality.bloomEnabled
    };
    this.post.setQuality(stageQuality);

    if (this.scene.fog && (this.scene.fog as THREE.FogExp2).isFogExp2) {
      const fog = this.scene.fog as THREE.FogExp2;
      const baseFog = this.quality.volumetricFog ? 0.00052 : 0.00038;
      fog.density =
        this.visualStage >= 4
          ? baseFog * this.lighting.fogDensityScale
          : baseFog * 0.22;
    }
  }

  public setDriverSettings(settings: DriverSettings): void {
    if (!this.config.isOnline) {
      this.feelProfile = settings.feelProfile;
      this.handlingMode = this.feelProfile === 'pro' ? 'pro_drift' : 'grip';
      this.physics.setFeelProfile(this.feelProfile);
      this.physics.setAssists({
        abs: settings.abs,
        tcs: settings.tcs,
        esc: settings.esc,
        steerAssist: settings.steerAssist,
        autoTransmission: settings.autoTransmission
      });
    } else {
      // Competitive online races enforce fair standardized assists while keeping user's auto/manual preference
      this.physics.setAssists({
        abs: true,
        tcs: true,
        esc: true,
        steerAssist: true,
        autoTransmission: settings.autoTransmission
      });
    }
    this.physics.setInputTuning({ steerResponse: settings.steerResponse });
    this.inputMgr.applySettings(settings);
    this.drivingLineMesh.setEnabled(settings.drivingLine);
    this.telemetryOverlay.setVisible(settings.debugTelemetry);
    this.steerSensitivity = settings.steerSensitivity;
    this.reduceMotion = settings.reduceMotion;
    this.audio.setVolumes(settings.volumes);
    if (settings.timeOfDay && settings.timeOfDay !== this.timeOfDay) {
      this.setTimeOfDay(settings.timeOfDay);
    }
    if (settings.weather && settings.weather !== this.weather) {
      this.setWeather(settings.weather, true);
    }
  }

  private exposeQAHook(): void {
    (window as unknown as { __APEX_QA__?: Record<string, unknown> }).__APEX_QA__ = {
      setCamera: (mode: CameraMode) => {
        if (CAMERA_ORDER.includes(mode)) {
          this.stageCameraLock = null;
          this.cameraMode = mode;
          this.camBlendTimer = 0;
        }
      },
      setQuality: (preset: QualityConfig['preset']) => {
        this.setQuality(getQualityConfig(preset));
      },
      setTimeOfDay: (tod: TimeOfDay) => {
        this.setTimeOfDay(tod);
      },
      setWeather: (weather: WeatherMode) => {
        this.setWeather(weather, true);
      },
      setVisualStage: (stage: number) => {
        this.setVisualStage(stage);
      },
      setStageCamera: (s = 2760, tod: TimeOfDay = 'day', stage = 6, weather?: WeatherMode) => {
        this.phase = 'racing';
        this.startAtMs = Date.now() - 10;
        this.physics.reset(s, 1.4);
        this.prevPose = { s, d: 1.4, h: 0, yaw: 0 };
        this.currPose = { s, d: 1.4, h: 0, yaw: 0 };
        this.positionCarOnTrack(this.playerRig.root, s, 1.4, 0, 0, 0, 0);
        const nextWeather = weather ?? this.weather;
        const envChanged = tod !== this.timeOfDay || nextWeather !== this.weather;
        this.timeOfDay = tod;
        this.weather = nextWeather;
        this.roadWetness = nextWeather === 'rain' ? 1.0 : 0.0;
        this.planarReflector.uniforms.uRoadWetness.value = this.roadWetness;
        this.planarReflector.uniforms.uRainIntensity.value = nextWeather === 'rain' ? 1.0 : 0.0;
        this.track.setWeather?.(nextWeather);
        if (envChanged) {
          this.applyEnvironmentLighting();
        }
        this.setVisualStage(stage);

        // Pose ambient traffic vehicles naturally ahead in outer lanes for realistic street depth & wet reflections
        if (this.ambientTraffic.length >= 2) {
          this.ambientTraffic[0].s = s + 44;
          this.ambientTraffic[0].d = -5.8;
          this.positionCarOnTrack(this.ambientTraffic[0].rig.root, s + 44, -5.8, 0, 0, 0, 0);
          this.ambientTraffic[1].s = s + 88;
          this.ambientTraffic[1].d = 6.4;
          this.positionCarOnTrack(this.ambientTraffic[1].rig.root, s + 88, 6.4, 0, 0, 0, 0);
        }

        const smp = this.track.sampleAt(s);
        const carPos = this.playerRig.root.position.clone();
        const camPos = carPos
          .clone()
          .addScaledVector(smp.tangent, -11.8)
          .addScaledVector(smp.right, 6.8)
          .addScaledVector(smp.up, 5.4);
        const camLook = carPos
          .clone()
          .addScaledVector(smp.tangent, 32.0)
          .addScaledVector(smp.right, -12.5)
          .addScaledVector(smp.up, 0.8);

        this.stageCameraLock = { pos: camPos, look: camLook, fov: 64 };
        this.camera.position.copy(camPos);
        this.camera.up.set(0, 1, 0);
        this.camera.fov = 64;
        this.camera.lookAt(camLook);
        this.camera.updateProjectionMatrix();

        const sunOffset = this.lighting.sunDir.clone().multiplyScalar(115);
        this.sun.position.copy(carPos).add(sunOffset);
        this.sun.target.position.copy(carPos);
        this.syncVolumetricHeadlights(0);
        this.atmosphere.update(camPos, this.time);
        this.track.updateDecor(this.time, 0.016);
        this.rainSystem.update(
          0.016,
          camPos,
          this.scratchCarVel.set(0, 0, 0),
          this.weather === 'rain' ? this.quality.rainDensityScale : 0
        );
        this.planarReflector.updateEnvironmentState(
          this.roadWetness,
          this.weather === 'rain' ? 1.0 : 0.0,
          this.time
        );
        if (this.roadWetness > 0.015 && this.quality.planarReflectionScale > 0) {
          const reflSmp = this.track.sampleAt(s + 14);
          this.planarReflector.render(
            this.renderer,
            this.scene,
            this.camera,
            reflSmp.pos,
            reflSmp.up,
            this.track.roadMeshes
          );
        }
        this.post.setMotionState?.(0, 0, this.timeOfDay, this.weather, this.reduceMotion);
        this.post.render();
      },
      releaseStageCamera: () => {
        this.stageCameraLock = null;
      },
      teleportTo: (s: number, d = 0) => {
        this.stageCameraLock = null;
        this.phase = 'racing';
        this.startAtMs = Date.now() - 10;
        const wrappedS = this.track.isClosedLoop
          ? ((s % this.track.totalLength) + this.track.totalLength) % this.track.totalLength
          : s;
        this.physics.reset(wrappedS, d);
        this.prevPose = { s: wrappedS, d, h: 0, yaw: 0 };
        this.currPose = { s: wrappedS, d, h: 0, yaw: 0 };
        this.raceProgressS = wrappedS;
        this.positionCarOnTrack(this.playerRig.root, wrappedS, d, 0, 0, 0, 0);
        this.camInitialized = false;
        this.camHeadingInit = false;
      },
      setHandlingMode: (mode: HandlingMode) => {
        this.setHandlingMode(mode);
      },
      setFeelProfile: (profile: DrivingFeelProfileId) => {
        this.setFeelProfile(profile, true);
      },
      setAssists: (opts: {
        abs?: boolean;
        tcs?: boolean;
        esc?: boolean;
        steerAssist?: boolean;
        autoTransmission?: boolean;
      }) => {
        this.physics.setAssists(opts);
      },
      setTelemetryVisible: (visible: boolean) => {
        this.telemetryOverlay.setVisible(visible);
      },
      setDrivingLine: (enabled: boolean) => {
        this.drivingLineMesh.setEnabled(enabled);
      },
      setSyntheticGamepad: (pad: SyntheticGamepadState | null) => {
        this.inputMgr.setSyntheticGamepad(pad);
      },
      setVirtualWheel: (norm: number, active: boolean) => {
        this.inputMgr.setVirtualWheelSteer(norm, active);
      },
      setTiltDeg: (deg: number) => {
        this.inputMgr.setTiltAngleDeg(deg);
      },
      manualShift: (dir: 1 | -1) => {
        if (dir > 0) this.physics.shiftUp();
        else this.physics.shiftDown();
      },
      getAudioDiagnostics: () => this.audio.getAudioDiagnostics(),
      recoverToRoad: () => {
        this.recoverToRoad();
      },
      skipCountdown: () => {
        this.startAtMs = Date.now() - 10;
      },
      setPausedLoop: (paused: boolean) => {
        this.qaLoopPaused = paused;
        if (paused) {
          cancelAnimationFrame(this.rafId);
        } else if (!this.disposed) {
          this.lastTs = performance.now();
          this.rafId = requestAnimationFrame(this.loop);
        }
      },
      /** Advances real 120Hz physics, tire marks, VFX, telemetry & camera deterministically for QA capture */
      simulate: (
        steps: number,
        input?: Partial<{
          throttle: number;
          brake: number;
          steer: number;
          nitro: boolean;
          handbrake: boolean;
          useUnifiedInput: boolean;
        }>
      ) => {
        const useLiveInput = Boolean(input?.useUnifiedInput);
        let ctrl: UnifiedInputFrame = useLiveInput
          ? this.readControls(FIXED_DT)
          : {
              throttle: input?.throttle ?? 0,
              brake: input?.brake ?? 0,
              steer: input?.steer ?? 0,
              nitro: Boolean(input?.nitro),
              handbrake: Boolean(input?.handbrake),
              shiftUp: false,
              shiftDown: false,
              source: 'keyboard',
              virtualWheelDeg: (input?.steer ?? 0) * 115
            };
        const n = Math.max(1, Math.min(900, Math.round(steps)));
        for (let i = 0; i < n; i++) {
          if (useLiveInput && i > 0) {
            ctrl = this.readControls(FIXED_DT);
          }
          this.time += FIXED_DT;
          this.stepFixedPhysics(FIXED_DT, ctrl);
          ctrl.shiftUp = false;
          ctrl.shiftDown = false;
          if (i % 4 === 3) {
            this.tireMarks.update(FIXED_DT * 4);
            this.vfx.update(FIXED_DT * 4);
            if (this.lastPhysOut) {
              this.telemetryOverlay.update(this.lastPhysOut, ctrl);
            }
          }
        }
        if (this.lastPhysOut) {
          const out = this.lastPhysOut;
          const curFrame = this.track.queryTrack(out.s, out.d);
          this.positionCarOnTrack(
            this.playerRig.root,
            out.s,
            out.d,
            Math.max(0, out.h) + curFrame.roadBumpY,
            -out.headingSlipRad,
            out.isAirborne ? THREE.MathUtils.clamp(out.bodyPitch, -0.32, 0.32) : 0,
            0
          );
          this.playerRig.setBrakeHeat?.(out.brakeTemps);
          this.playerRig.setExhaustState(
            ctrl.throttle > 0.15 || out.justShiftedUp,
            out.isNitro,
            out.isBoosting,
            out.isBraking,
            this.time,
            out.isReversing
          );
          for (const r of this.rivals) {
            this.positionCarOnTrack(r.rig.root, r.s, r.d, r.h, r.yaw, r.pitch, r.roll);
          }
          const sunOffset = this.lighting.sunDir;
          this.sun.position.copy(this.playerRig.root.position).addScaledVector(sunOffset, 115);
          this.sun.target.position.copy(this.playerRig.root.position);
          this.drivingLineMesh.update(this.track, out.s, out.speedMs);
          this.telemetryOverlay.update(out, ctrl);
          this.updateCamera(Math.min(0.25, n * FIXED_DT), false, out.speedMs);
          this.atmosphere.update(this.camera.position, this.time);
          this.updateRivalLabels();

          let peakSlip = 0;
          let onDirt = false;
          let onWet = false;
          let domSurf: SurfaceType = curFrame.surface;
          for (let wIdx = 0; wIdx < 4; wIdx++) {
            const w = out.wheels[wIdx];
            peakSlip = Math.max(peakSlip, w.markIntensity, w.isLocked || w.isSpinning ? 0.72 : 0);
            if (w.surface === 'dirt' || w.surface === 'gravel' || w.surface === 'sand') {
              onDirt = true;
              domSurf = w.surface;
            }
            if (w.surface === 'wet_asphalt') {
              onWet = true;
              domSurf = 'wet_asphalt';
            }
          }
          this.audio.updateEngine(
            out.speedKmh,
            out.rpmNorm,
            ctrl.throttle > 0.1,
            out.isNitro || out.isBoosting,
            true,
            peakSlip,
            onDirt,
            {
              chassisId: this.config.playerCar.chassis,
              gearboxType: this.gearboxType,
              gear: out.gear,
              rpmActual: out.rpm,
              engineLoad: ctrl.throttle,
              turboBoost: out.turboBoost,
              isWet: onWet,
              inTunnel: this.inTunnel,
              inCockpit: this.cameraMode === 'cockpit',
              redlineLimiter: false,
              throttleLevel: ctrl.throttle,
              engineFamily: this.engineFamily,
              surfaceType: domSurf,
              onKerb: out.onKerb,
              kerbIntensity: out.kerbIntensity,
              brakeScrub: out.brakeScrub,
              gravelIntensity: out.gravelIntensity
            }
          );

          this.syncVolumetricHeadlights(out.steerAngle);
          this.track.updateDecor(this.time, Math.min(0.25, n * FIXED_DT));
          this.scratchCarFwd.set(0, 0, -1).applyQuaternion(this.playerRig.root.quaternion);
          this.scratchCarVel.copy(this.scratchCarFwd).multiplyScalar(out.speedMs);
          this.rainSystem.update(
            Math.min(0.25, n * FIXED_DT),
            this.camera.position,
            this.scratchCarVel,
            this.weather === 'rain' && !this.inTunnel ? this.quality.rainDensityScale : 0
          );
          this.planarReflector.updateEnvironmentState(
            this.roadWetness,
            this.weather === 'rain' ? 1.0 : 0.0,
            this.time
          );
          if (this.roadWetness > 0.015 && this.quality.planarReflectionScale > 0 && !this.inTunnel) {
            const reflSmp = this.track.sampleAt(out.s + 14);
            this.planarReflector.render(
              this.renderer,
              this.scene,
              this.camera,
              reflSmp.pos,
              reflSmp.up,
              this.track.roadMeshes
            );
          }
          this.post.setMotionState?.(
            out.speedKmh,
            out.yawRateDegS * (Math.PI / 180),
            this.timeOfDay,
            this.weather,
            this.reduceMotion
          );

          this.post.render();
          this.lastTs = performance.now();
          this.accumulator = 0;
          const hudProgressS = this.mode === 'freeroam' ? out.s : Math.max(0, this.raceProgressS);

          this.config.onHUD({
            mode: this.mode,
            timeOfDay: this.timeOfDay,
            weather: this.weather,
            phase: this.phase,
            countdownNum: 0,
            lightsLit: 6,
            launchRpmNorm: this.launchRpmNorm,
            launchInSweetSpot: this.launchInSweetSpot,
            launchOverRev: this.launchOverRev,
            launchResult: this.launchResult,
            launchBannerActive: false,
            speedKmh: Math.round(out.speedKmh),
            gear: out.gear,
            gearLabel: out.gearLabel,
            rpm: Math.round(out.rpm),
            rpmNorm: out.rpmNorm,
            turboBoost: out.turboBoost,
            nitroPct: (out.nitro / out.nitroCap) * 100,
            absActive: out.absActive,
            tcsActive: out.tcsActive,
            escActive: out.escActive,
            driftAngleDeg: Math.round(Math.abs(out.driftAngleDeg)),
            inTunnel: this.inTunnel,
            position: this.getCurrentPosition(),
            totalRacers: this.rivals.length + 1,
            currentLap: this.currentLap,
            totalLaps: this.totalLaps,
            distanceLeftM: Math.max(0, Math.round(this.finishS - hudProgressS)),
            progressPct: Math.max(0, Math.min(100, (hudProgressS / this.finishS) * 100)),
            elapsedMs: Math.round(this.time * 1000),
            skillScore: this.skillScore,
            skillMult: this.skillMult,
            skillLabel: this.skillLabel,
            skillActive: this.skillScore > 0 && this.skillTimer > 0,
            totalSkillBanked: this.totalSkillBanked,
            maxMultiplier: this.maxMultiplier,
            isDrafting: this.drafting,
            isDrifting: out.isDrifting,
            isReversing: out.isReversing,
            isAirborne: out.isAirborne,
            isBoosting: out.isBoosting,
            isLooping: curFrame.isLoop,
            surface: curFrame.surface,
            cameraMode: this.cameraMode,
            handlingMode: this.handlingMode,
            feelProfile: this.feelProfile,
            virtualWheelDeg: ctrl.virtualWheelDeg,
            activeTireMarks: this.tireMarks.getActiveCount(),
            activeParticles: this.vfx.getActiveCount(),
            worldEventBanner: this.worldEventBanner,
            worldEventActive: this.worldEventTimer > 0 && this.worldEventBanner.length > 0,
            driftZoneActive: this.driftZoneActive,
            driftZoneScore: Math.round(this.driftZoneScore),
            lastSpeedTrapKmh: this.lastSpeedTrapKmh,
            perf: this.perfMon.getSnapshot(),
            rivals: this.rivals.map((r) => ({
              id: r.id,
              name: r.name,
              s: r.progressS,
              isOnline: r.isOnline,
              finished: r.finished,
              finishTimeMs: r.finishTimeMs
            }))
          });
        }
      },
      placeRival: (index: number, s: number, d: number, speedMs = 35, psi = 0) => {
        const r = this.rivals[index];
        if (!r) return false;
        r.s = this.track.isClosedLoop
          ? ((s % this.track.totalLength) + this.track.totalLength) % this.track.totalLength
          : s;
        r.progressS = s;
        r.d = d;
        r.speed = speedMs;
        r.targetSpeed = speedMs;
        r.laneTarget = d;
        r.latVel = 0;
        r.yawVel = 0;
        r.psi = psi;
        r.yaw = -psi;
        this.positionCarOnTrack(r.rig.root, r.s, r.d, r.h, r.yaw, r.pitch, r.roll);
        return true;
      },
      getState: () => ({
        mode: this.mode,
        handlingMode: this.handlingMode,
        feelProfile: this.feelProfile,
        timeOfDay: this.timeOfDay,
        weather: this.weather,
        roadWetness: Number(this.roadWetness.toFixed(3)),
        visualStage: this.visualStage,
        isClosedLoop: this.track.isClosedLoop,
        totalLength: Number(this.track.totalLength.toFixed(1)),
        trackWidthM: Number((this.track.samples[0]?.width ?? 25).toFixed(2)),
        currentLap: this.currentLap,
        totalLaps: this.totalLaps,
        collisionsCount: this.collisionsCount,
        raceProgressS: Number(this.raceProgressS.toFixed(2)),
        worldEvents: this.track.worldEvents,
        lastSpeedTrapKmh: this.lastSpeedTrapKmh,
        driftZoneScore: Math.round(this.driftZoneScore),
        phase: this.phase,
        cameraMode: this.cameraMode,
        quality: this.quality.preset,
        finishS: this.finishS,
        lightsLit: this.lastLightsLit,
        launchResult: this.launchResult,
        inTunnel: this.inTunnel,
        tireMarksCount: this.tireMarks.getActiveCount(),
        vfxParticlesCount: this.vfx.getActiveCount(),
        rivals: this.rivals.map((r) => ({
          id: r.id,
          name: r.name,
          s: Number(r.s.toFixed(2)),
          progressS: Number(r.progressS.toFixed(2)),
          d: Number(r.d.toFixed(2)),
          speedMs: Number(r.speed.toFixed(2)),
          latVelMs: Number(r.latVel.toFixed(2)),
          psi: Number(r.psi.toFixed(3))
        })),
        input: { ...this.lastInputFrame },
        physics: this.lastPhysOut
          ? {
              s: Number(this.lastPhysOut.s.toFixed(2)),
              d: Number(this.lastPhysOut.d.toFixed(2)),
              h: Number(this.lastPhysOut.h.toFixed(2)),
              speedKmh: Math.round(this.lastPhysOut.speedKmh),
              speedMs: Number(this.lastPhysOut.speedMs.toFixed(2)),
              gear: this.lastPhysOut.gearLabel,
              rpm: Math.round(this.lastPhysOut.rpm),
              rpmNorm: Number(this.lastPhysOut.rpmNorm.toFixed(3)),
              turboBoost: Number(this.lastPhysOut.turboBoost.toFixed(2)),
              feelProfile: this.lastPhysOut.feelProfile,
              drivetrain: this.lastPhysOut.drivetrain,
              steerInputRaw: Number(this.lastPhysOut.steerInputRaw.toFixed(3)),
              frontWheelAngleDeg: Number(this.lastPhysOut.frontWheelAngleDeg.toFixed(2)),
              maxSteerAngleDeg: Number(this.lastPhysOut.maxSteerAngleDeg.toFixed(2)),
              yawRateDegS: Number(this.lastPhysOut.yawRateDegS.toFixed(2)),
              longitudinalG: Number(this.lastPhysOut.longitudinalG.toFixed(3)),
              lateralG: Number(this.lastPhysOut.lateralG.toFixed(3)),
              driftAngleDeg: Number(this.lastPhysOut.driftAngleDeg.toFixed(2)),
              absActive: this.lastPhysOut.absActive,
              tcsActive: this.lastPhysOut.tcsActive,
              escActive: this.lastPhysOut.escActive,
              stabilityState: this.lastPhysOut.stabilityState,
              tireGripUtilization: this.lastPhysOut.tireGripUtilization.map((u) => Number(u.toFixed(3))),
              wheelNormalLoadsN: this.lastPhysOut.wheelNormalLoadsN.map((n) => Math.round(n)),
              suspensionTravelMm: this.lastPhysOut.suspensionTravelMm.map((m) => Number(m.toFixed(1))),
              driftQuality: this.lastPhysOut.driftQuality,
              brakeTemps: this.lastPhysOut.brakeTemps.map((t) => Number(t.toFixed(2))),
              steeringWheelAngle: Number(this.lastPhysOut.steeringWheelAngle.toFixed(3)),
              isDrifting: this.lastPhysOut.isDrifting,
              isBraking: this.lastPhysOut.isBraking,
              isReversing: this.lastPhysOut.isReversing,
              isAirborne: this.lastPhysOut.isAirborne,
              onKerb: this.lastPhysOut.onKerb,
              kerbIntensity: Number(this.lastPhysOut.kerbIntensity.toFixed(2)),
              suspBumpImpulse: Number(this.lastPhysOut.suspBumpImpulse.toFixed(2)),
              brakeScrub: Number(this.lastPhysOut.brakeScrub.toFixed(2)),
              gravelIntensity: Number(this.lastPhysOut.gravelIntensity.toFixed(2)),
              impactIntensity: Number(this.lastPhysOut.impactIntensity.toFixed(2)),
              bodyPitch: Number(this.lastPhysOut.bodyPitch.toFixed(4)),
              bodyRoll: Number(this.lastPhysOut.bodyRoll.toFixed(4)),
              bodyHeave: Number(this.lastPhysOut.bodyHeave.toFixed(4)),
              wheelCompressions: this.lastPhysOut.wheels.map((w) => Number(w.compression.toFixed(4))),
              wheelMarks: this.lastPhysOut.wheels.map((w) => Number(w.markIntensity.toFixed(2))),
              wheelLocked: this.lastPhysOut.wheels.map((w) => w.isLocked),
              surfaces: this.lastPhysOut.wheels.map((w) => w.surface)
            }
          : null,
        perf: this.perfMon.getSnapshot()
      })
    };
  }

  private spawnRival(
    id: string,
    name: string,
    isOnline: boolean,
    pi: number,
    tier: string,
    carBuild: CarBuild,
    slot: number,
    personalityOverride?: AIPersonalityId
  ): void {
    const laneOffsets = [-7.8, -2.6, 2.6, 7.8, -7.8, -2.6, 2.6, 7.8, -7.8, -2.6, 2.6, 7.8];
    const startS = 40 - Math.floor(slot / 4) * 11 - (slot % 2) * 2.4;
    const startD = laneOffsets[slot % laneOffsets.length];
    const pSpec =
      AI_PERSONALITY_POOL.find((p) => p.id === personalityOverride) ||
      AI_PERSONALITY_POOL[slot % AI_PERSONALITY_POOL.length];

    const rig = buildCarMesh(carBuild, {
      fresnelEnabled: this.quality.fresnelRim,
      contactAO: this.quality.contactAO,
      detailLevel: 'low'
    });
    rig.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        const pos = m.geometry?.attributes?.position;
        if (m.castShadow && pos && pos.count < 180) {
          m.castShadow = false;
        }
      }
    });
    this.scene.add(rig.root);

    const labelEl = document.createElement('div');
    labelEl.className = `rival-tag ${isOnline ? 'online' : 'circuit'}`;
    const safeName = name.replace(/[<>&"]/g, '');
    labelEl.innerHTML = isOnline
      ? `<span class="rtag-live">LIVE</span><span class="rtag-name">${safeName}</span><span class="rtag-pi">${tier}${pi}</span>`
      : `<span class="rtag-pi">${tier}${pi}</span><span class="rtag-name">${safeName}</span>`;
    labelEl.style.display = 'none';
    this.labelsLayer.appendChild(labelEl);

    const aiStats = computeCarStats(carBuild);
    const aiProfile = getVehicleHandlingProfile(carBuild.chassis);
    const minMass = Math.round(aiProfile.massKg * 0.85);
    const massKg = Math.max(minMass, aiProfile.massKg - carBuild.upgrades.weight * 22);
    const widthScale =
      carBuild.bodyConfig.bodyWidth === 2 ? 1.06 : carBuild.bodyConfig.bodyWidth === 0 ? 0.95 : 1.0;
    const lengthScale =
      carBuild.bodyConfig.wheelbase === 2 ? 1.06 : carBuild.bodyConfig.wheelbase === 0 ? 0.95 : 1.0;
    const halfL = aiProfile.bodyLengthM * lengthScale * 0.5;
    const halfW = aiProfile.bodyWidthM * widthScale * 0.5;
    const yawInertia =
      ((massKg * (4 * halfL * halfL + 4 * halfW * halfW)) / 12) * aiProfile.yawInertiaFactor;

    this.rivals.push({
      id,
      name,
      isOnline,
      personality: pSpec.id,
      personalityLabelAr: pSpec.labelAr,
      cornerFactor: pSpec.cornerFactor,
      laneInterval: pSpec.laneInterval,
      nitroChance: pSpec.nitroChance,
      pi,
      tier,
      carBuild,
      rig,
      s: startS,
      progressS: startS,
      d: startD,
      h: 0,
      speed: 0,
      latVel: 0,
      yawVel: 0,
      psi: 0,
      massKg,
      yawInertia,
      halfL,
      halfW,
      hitRecoveryTimer: 0,
      targetSpeed: aiStats.physTopSpeedMs * pSpec.paceBias,
      laneTarget: startD,
      laneTimer: pSpec.laneInterval * (0.6 + Math.random() * 0.6),
      yaw: 0,
      pitch: 0,
      roll: 0,
      nitro: false,
      boost: false,
      finished: false,
      finishTimeMs: 0,
      labelEl
    });
  }

  private spawnAmbientTraffic(): void {
    const specs: Array<{ chassis: ChassisId; paint: string; s: number; d: number; speedMs: number }> = [
      { chassis: 'monarch_lux', paint: '#1e293b', s: 135, d: -6.2, speedMs: 22 },
      { chassis: 'titan_e_suv', paint: '#334155', s: 310, d: 6.4, speedMs: 24 },
      { chassis: 'stuttgart_99x', paint: '#e2e8f0', s: 486, d: -5.8, speedMs: 26 },
      { chassis: 'gt_apex', paint: '#475569', s: 690, d: 6.2, speedMs: 23 }
    ];
    for (const sp of specs) {
      const carBuild = createPresetCarForChassis(sp.chassis);
      carBuild.bodyConfig = { ...carBuild.bodyConfig, paintColor: sp.paint };
      const rig = buildCarMesh(carBuild, {
        fresnelEnabled: false,
        contactAO: this.quality.contactAO,
        detailLevel: 'low'
      });
      rig.setExhaustState(false, false, false, false, 0, false);

      const beamL = createVolumetricLightCone(0xfff1d6, 18, 2.5);
      beamL.mesh.position.set(-0.68, 0.62, -2.02);
      beamL.mesh.rotation.x = -0.035;
      const beamR = createVolumetricLightCone(0xfff1d6, 18, 2.5);
      beamR.mesh.position.set(0.68, 0.62, -2.02);
      beamR.mesh.rotation.x = -0.035;

      const tailGlow = new THREE.PointLight(0xff1e2d, 1.4, 6.5, 1.7);
      tailGlow.position.set(0, 0.52, 2.22);

      rig.root.add(beamL.mesh, beamR.mesh, tailGlow);
      this.scene.add(rig.root);
      this.ambientTraffic.push({
        rig,
        s: sp.s,
        d: sp.d,
        speedMs: sp.speedMs,
        beamL,
        beamR,
        tailGlow
      });
    }
  }

  public setQuality(q: QualityConfig): void {
    this.quality = q;
    this.perfMon.setPreset(q.preset);
    configureSunShadow(this.sun, q, 46);
    this.post.setQuality(q);
    this.planarReflector.setScale(q.planarReflectionScale);
    this.tireMarks.setMaxSegments(q.maxTireMarkSegments);
    this.camera.far = q.drawDistance + 950;
    this.camera.updateProjectionMatrix();
    this.syncVolumetricHeadlights(this.lastPhysOut?.steerAngle ?? 0);
    if (this.scene.fog && (this.scene.fog as THREE.FogExp2).isFogExp2) {
      const baseFog = q.volumetricFog ? 0.00052 : 0.00038;
      (this.scene.fog as THREE.FogExp2).density = baseFog * this.lighting.fogDensityScale;
    }
  }

  public setTouchControl(control: keyof RaceEngine['touchState'], active: boolean): void {
    this.touchState[control] = active;
    this.inputMgr.setTouchButton(control, active);
  }

  public resetTouchControls(): void {
    this.touchState.left = false;
    this.touchState.right = false;
    this.touchState.gas = false;
    this.touchState.brake = false;
    this.touchState.nitro = false;
    this.touchState.drift = false;
    this.inputMgr.resetTouchControls();
  }

  public setVirtualWheelSteer(norm: number, active: boolean): void {
    this.inputMgr.setVirtualWheelSteer(norm, active);
  }

  public setTiltAngleDeg(deg: number): void {
    this.inputMgr.setTiltAngleDeg(deg);
  }

  public manualShift(dir: 1 | -1): void {
    this.inputMgr.requestManualShift(dir);
  }

  public toggleDebugTelemetry(): boolean {
    return this.telemetryOverlay.toggle();
  }

  public applyPeerTelemetry(tel: PeerTelemetry): void {
    const rival = this.rivals.find((r) => r.id === tel.uid);
    if (!rival) return;
    if (typeof tel.progressS === 'number' && Number.isFinite(tel.progressS)) {
      rival.progressS = tel.progressS;
    } else if (this.track.isClosedLoop) {
      let ds = tel.s - rival.s;
      const halfL = this.track.totalLength * 0.5;
      if (ds < -halfL) ds += this.track.totalLength;
      else if (ds > halfL) ds -= this.track.totalLength;
      rival.progressS += ds;
    } else {
      rival.progressS = tel.s;
    }
    rival.s = tel.s;
    rival.d = tel.d;
    rival.h = Math.max(0, tel.h);
    rival.speed = tel.speed;
    rival.yaw = tel.yaw;
    rival.psi = -tel.yaw;
    rival.pitch = tel.pitch;
    rival.roll = tel.roll;
    rival.nitro = tel.nitro;
    rival.boost = tel.boost;
    rival.finished = tel.finished;
    rival.finishTimeMs = tel.finishTimeMs;
  }

  public removeOnlinePeer(uid: string): void {
    const idx = this.rivals.findIndex((r) => r.id === uid);
    if (idx >= 0) {
      const [rem] = this.rivals.splice(idx, 1);
      this.scene.remove(rem.rig.root);
      rem.rig.dispose();
      rem.labelEl.remove();
    }
  }

  public toggleCamera(): CameraMode {
    const idx = CAMERA_ORDER.indexOf(this.cameraMode);
    this.cameraMode = CAMERA_ORDER[(idx + 1) % CAMERA_ORDER.length];
    this.camBlendTimer = 0.24;
    return this.cameraMode;
  }

  public getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    this.camBlendTimer = 0.24;
  }

  public getFeelProfile(): DrivingFeelProfileId {
    return this.feelProfile;
  }

  public setFeelProfile(profile: DrivingFeelProfileId, silent = false): DrivingFeelProfileId {
    if (this.config.isOnline) {
      this.triggerWorldBanner('نمط الاستجابة موحّد على SPORT في السباقات التنافسية أونلاين', 2.4);
      return this.feelProfile;
    }
    this.feelProfile = profile;
    this.handlingMode = profile === 'pro' ? 'pro_drift' : 'grip';
    this.physics.setFeelProfile(profile);
    if (!silent) {
      const pDef = DRIVING_FEEL_PROFILES[profile];
      this.triggerWorldBanner(`نمط القيادة: ${pDef.nameAr} — ${pDef.descAr}`, 3.0);
    }
    return this.feelProfile;
  }

  public cycleFeelProfile(): DrivingFeelProfileId {
    const order: DrivingFeelProfileId[] = ['comfort', 'sport', 'pro'];
    const next = order[(order.indexOf(this.feelProfile) + 1) % order.length];
    return this.setFeelProfile(next);
  }

  public getHandlingMode(): HandlingMode {
    return this.handlingMode;
  }

  public setHandlingMode(mode: HandlingMode): void {
    this.setFeelProfile(mode === 'pro_drift' ? 'pro' : 'sport');
  }

  public toggleHandlingMode(): HandlingMode {
    this.cycleFeelProfile();
    return this.handlingMode;
  }

  public recoverToRoad(): void {
    if (this.phase !== 'racing') return;
    this.physics.recoverToRoad();
    this.lastPhysOut = this.physics.step(
      FIXED_DT,
      { throttle: 0, brake: 0, steer: 0, nitro: false, handbrake: false },
      true,
      false,
      (s, d) => this.track.queryTrack(s, d)
    );
    this.prevPose = { s: this.lastPhysOut.s, d: 0, h: 0, yaw: 0 };
    this.currPose = { s: this.lastPhysOut.s, d: 0, h: 0, yaw: 0 };
    this.positionCarOnTrack(this.playerRig.root, this.lastPhysOut.s, 0, 0, 0, 0, 0);
    this.camInitialized = false;
    this.camHeadingInit = false;
    this.triggerWorldBanner('تمت إعادة السيارة إلى منتصف المسار', 2.0);
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    if (!e.repeat) {
      if (e.code === 'KeyC') {
        this.toggleCamera();
        return;
      }
      if (e.code === 'KeyR') {
        this.recoverToRoad();
        return;
      }
      if (e.code === 'KeyM') {
        this.cycleFeelProfile();
        return;
      }
      if (e.code === 'KeyT') {
        const on = this.toggleDebugTelemetry();
        this.triggerWorldBanner(on ? 'تم تفعيل شاشة القياسات الهندسية الحية' : 'تم إخفاء شاشة القياسات الهندسية', 1.8);
        return;
      }
      if (e.code === 'KeyL') {
        const next = !this.drivingLineMesh.isEnabled();
        this.drivingLineMesh.setEnabled(next);
        this.triggerWorldBanner(next ? 'تم تفعيل مسار التسابق المثالي ونقاط الفرملة' : 'تم إخفاء مسار التسابق', 1.8);
        return;
      }
    }
    this.keys.add(e.code);
    this.inputMgr.handleKeyDown(e.code, e.repeat);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
    this.inputMgr.handleKeyUp(e.code);
  };

  public onResize = () => {
    if (this.disposed) return;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.post.resize(w, h);
  };

  private addSkill(label: string, points: number, multGain: number): void {
    if (this.phase !== 'racing') return;
    this.skillScore += Math.round(points);
    this.skillMult = Math.min(6.0, Number((this.skillMult + multGain).toFixed(1)));
    if (this.skillMult > this.maxMultiplier) this.maxMultiplier = this.skillMult;
    this.skillLabel = label;
    this.skillTimer = 3.2;
  }

  private readControls(dt = FIXED_DT): UnifiedInputFrame {
    const frame = this.inputMgr.sample(dt, this.phase === 'racing');
    this.lastInputFrame = frame;
    return frame;
  }

  private positionCarOnTrack(
    obj: THREE.Object3D,
    s: number,
    d: number,
    h: number,
    yaw: number,
    pitch: number,
    roll: number
  ): void {
    const smp = this.track.sampleAt(s);
    this.scratchPos.copy(smp.pos).addScaledVector(smp.right, d).addScaledVector(smp.up, Math.max(0, h));
    obj.position.copy(this.scratchPos);

    this.scratchNegTan.copy(smp.tangent).negate();
    this.scratchMat.makeBasis(smp.right, smp.up, this.scratchNegTan);
    this.scratchQuat.setFromRotationMatrix(this.scratchMat);

    this.scratchEuler.set(pitch, yaw, roll, 'YXZ');
    this.scratchExtraQ.setFromEuler(this.scratchEuler);
    obj.quaternion.copy(this.scratchQuat).multiply(this.scratchExtraQ);
  }

  private stepFixedPhysics(fixedDt: number, ctrl: ReturnType<RaceEngine['readControls']>): void {
    // Save previous interpolated pose before advancing physics
    this.prevPose.s = this.currPose.s;
    this.prevPose.d = this.currPose.d;
    this.prevPose.h = this.currPose.h;
    this.prevPose.yaw = this.currPose.yaw;

    if (this.worldEventTimer > 0) {
      this.worldEventTimer = Math.max(0, this.worldEventTimer - fixedDt);
    }

    const canDrive = this.phase === 'racing';

    // F1/GT 5-Light Countdown + Interactive Launch Control
    if (this.phase === 'countdown') {
      const nowMs = Date.now();
      const leftMs = this.startAtMs - nowMs;
      const elapsedFrac = THREE.MathUtils.clamp(1 - leftMs / COUNTDOWN_TOTAL_MS, 0, 1);
      const lights = Math.min(5, Math.floor(elapsedFrac * 5.2) + 1);
      if (lights > this.lastLightsLit) {
        this.lastLightsLit = lights;
        this.audio.playCountdownBeep(false);
      }

      const rev = this.physics.stepLaunchRev(fixedDt, ctrl.throttle);
      this.launchRpmNorm = rev.rpmNorm;
      this.launchInSweetSpot = rev.inSweetSpot;
      this.launchOverRev = rev.overRev;

      if (leftMs <= 0) {
        this.phase = 'racing';
        this.raceElapsedMs = 0;
        this.lastLightsLit = 6; // GO green!
        this.audio.playCountdownBeep(true);
        const launchRes = this.physics.releaseLaunch();
        this.launchResult = launchRes;
        this.launchBannerTimer = 2.4;
        if (launchRes === 'perfect') {
          this.audio.playBoost();
          this.addSkill('PERFECT LAUNCH', 500, 0.3);
          this.config.onWorldEvent?.({
            type: 'perfect_launch',
            value: 1,
            titleAr: 'انطلاقة مثالية — PERFECT LAUNCH'
          });
        } else if (launchRes === 'wheelspin') {
          this.audio.playExhaustCrackle(1.0);
        }
      }
    } else if (this.phase === 'racing') {
      this.raceElapsedMs += fixedDt * 1000;
      if (this.launchBannerTimer > 0) {
        this.launchBannerTimer = Math.max(0, this.launchBannerTimer - fixedDt);
      }
    } else if (this.phase === 'finished') {
      if (this.finishSlowMoTimer > 0) {
        this.finishSlowMoTimer = Math.max(0, this.finishSlowMoTimer - fixedDt);
        if (this.finishSlowMoTimer <= 0 && !this.finishModalSent) {
          this.finishModalSent = true;
          this.config.onFinish(this.buildFinishSummary());
        }
      }
    }

    const prevS = this.lastPhysOut?.s ?? this.currPose.s;
    const prevD = this.lastPhysOut?.d ?? this.currPose.d;
    const prevProgressS = this.raceProgressS;

    // Check aerodynamic slipstream drafting behind rivals (wrap-aware on closed circuits)
    this.drafting = false;
    for (const r of this.rivals) {
      let ds = r.s - prevS;
      if (this.track.isClosedLoop) {
        const halfL = this.track.totalLength * 0.5;
        if (ds > halfL) ds -= this.track.totalLength;
        else if (ds < -halfL) ds += this.track.totalLength;
      }
      if (ds > 7 && ds < 38 && Math.abs(r.d - prevD) < 3.2) {
        this.drafting = true;
        break;
      }
    }

    // Manual paddle/key gear shift triggers (consumed cleanly once per press!)
    if (canDrive && !this.stageCameraLock) {
      if (ctrl.shiftUp) {
        if (this.physics.shiftUp()) {
          this.audio.playShiftPop(this.gearboxType, this.lastPhysOut?.rpmNorm ?? 0.8);
        }
      } else if (ctrl.shiftDown) {
        if (this.physics.shiftDown()) {
          this.audio.playDownshiftBlip(this.gearboxType, this.lastPhysOut?.rpmNorm ?? 0.6);
        }
      }
    }

    // Step authoritative 120Hz vehicle physics (freeze pose if fixed stage camera locked)
    const driveInput = this.stageCameraLock
      ? { throttle: 0, brake: 1, steer: 0, handbrake: false, nitro: false }
      : this.phase === 'finished'
      ? { throttle: 0, brake: 0.35, steer: 0, handbrake: false, nitro: false }
      : ctrl;
    const out = this.physics.step(
      fixedDt,
      driveInput,
      canDrive && !this.stageCameraLock,
      this.drafting,
      (s, d) => this.track.queryTrack(s, d)
    );
    this.lastPhysOut = out;

    this.currPose.s = out.s;
    this.currPose.d = out.d;
    this.currPose.h = Math.max(0, out.h);
    this.currPose.yaw = -out.headingSlipRad;

    // Cumulative progress across 360° closed loops (prevents reversing across s=0 from triggering finish!)
    let deltaS = out.s - prevS;
    if (this.track.isClosedLoop) {
      const halfL = this.track.totalLength * 0.5;
      if (deltaS < -halfL) deltaS += this.track.totalLength;
      else if (deltaS > halfL) deltaS -= this.track.totalLength;
    }
    this.raceProgressS += deltaS;

    // Multi-Lap Circuit Progression & Per-Lap World Event Reset
    if (this.mode === 'race' && this.track.isClosedLoop && canDrive && !this.finishNotified) {
      const computedLap = Math.min(
        this.totalLaps,
        Math.max(1, Math.floor(Math.max(0, this.raceProgressS) / this.track.totalLength) + 1)
      );
      if (computedLap > this.currentLap) {
        this.currentLap = computedLap;
        this.speedTrapPassed = false;
        this.driftZoneActive = false;
        this.driftZoneDone = false;
        this.driftZoneScore = 0;
        const lapMsg =
          computedLap === this.totalLaps
            ? `اللفة الأخيرة (${computedLap} / ${this.totalLaps}) — انطلق بأقصى قوة`
            : `اللفة ${computedLap} / ${this.totalLaps} — رادار السرعة ومنطقة الانزلاق متجددة`;
        this.triggerWorldBanner(lapMsg, 3.6);
        this.audio.playSkillChime();
      }
    }

    // Audio & event triggers (gearbox-synchronized shift acoustics!)
    if (out.justHitBoost) {
      this.audio.playBoost();
      this.addSkill('BOOST SURGE', 350, 0.2);
    }
    if (out.justShiftedUp) {
      this.audio.playShiftPop(this.gearboxType, out.rpmNorm);
      if (out.turboBoost > 0.45) {
        this.audio.playBlowOffValve(out.turboBoost);
      }
    }
    if (out.justShiftedDown) {
      this.audio.playDownshiftBlip(this.gearboxType, out.rpmNorm);
    }
    if (out.justLiftedThrottle) {
      if (out.turboBoost > 0.35) this.audio.playBlowOffValve(out.turboBoost);
      if (out.rpmNorm > 0.52) this.audio.playExhaustCrackle(out.rpmNorm);
    }
    if (out.justLanded) {
      this.audio.playLanding(out.landingIntensity);
      this.shakeIntensity = Math.max(this.shakeIntensity, out.landingIntensity * 0.32);
      if (out.airTime > 0.8) {
        this.addSkill('AIRBORNE', Math.round(out.airTime * 380), 0.3);
      }
    } else if (out.suspBumpImpulse > 0.16 && !out.isAirborne) {
      this.audio.playSuspensionBump(out.suspBumpImpulse);
      if (out.suspBumpImpulse > 0.48 && !this.reduceMotion) {
        this.shakeIntensity = Math.max(this.shakeIntensity, out.suspBumpImpulse * 0.12);
      }
    }

    // Track surface query & off-road clean-racing guard
    const curFrame = this.track.queryTrack(out.s, out.d);
    this.inTunnel = Boolean(curFrame.inTunnel);
    const isLooseSurface = (surf: SurfaceType) =>
      surf === 'dirt' || surf === 'gravel' || surf === 'sand';
    const onDirtRoad = isLooseSurface(curFrame.surface) || out.wheels.some((w) => isLooseSurface(w.surface));

    if (out.impactIntensity > 0.08 && !out.isAirborne) {
      this.shakeIntensity = Math.max(this.shakeIntensity, out.impactIntensity * 0.42);
      this.audio.playImpact(out.impactIntensity);
      this.cleanTimer = 0;
      if (out.impactIntensity > 0.24) {
        this.collisionsCount += 1;
      }
      this.scratchSparkPos
        .copy(curFrame.pos)
        .addScaledVector(curFrame.right, out.d + out.impactSide * 1.05)
        .addScaledVector(curFrame.up, 0.55);
      this.scratchSparkNorm.copy(curFrame.right).multiplyScalar(-out.impactSide);
      this.vfx.emitCollisionSparks(this.scratchSparkPos, this.scratchSparkNorm, out.impactIntensity);
    } else if (canDrive) {
      if (onDirtRoad) {
        this.cleanTimer = 0;
      } else if (out.speedKmh > 65) {
        this.cleanTimer += fixedDt;
      }
    }

    // Open-World & Circuit Live World Events (Speed Trap Radar Gate + Coastal Drift Zone)
    if (canDrive && !this.stageCameraLock) {
      const we = this.track.worldEvents;
      const crossedForwardNormal = Math.abs(out.s - prevS) < 80;
      if (!this.speedTrapPassed && crossedForwardNormal && prevS < we.speedTrapS && out.s >= we.speedTrapS) {
        this.speedTrapPassed = true;
        const trapKmh = Math.round(out.speedKmh);
        this.lastSpeedTrapKmh = Math.max(this.lastSpeedTrapKmh, trapKmh);
        const passedTarget = trapKmh >= we.speedTrapTargetKmh;
        const msg = passedTarget
          ? `رادار السرعة: ${trapKmh} كم/س — تجاوزت الهدف (${we.speedTrapTargetKmh} كم/س)`
          : `رادار السرعة: ${trapKmh} كم/س (الهدف ${we.speedTrapTargetKmh} كم/س)`;
        this.triggerWorldBanner(msg, 3.8);
        this.addSkill('SPEED TRAP', Math.round(trapKmh * 3.5), passedTarget ? 0.4 : 0.2);
        this.audio.playSkillChime();
        this.config.onWorldEvent?.({
          type: 'speed_trap',
          value: trapKmh,
          target: we.speedTrapTargetKmh,
          titleAr: msg
        });
      }

      if (!this.driftZoneDone) {
        if (!this.driftZoneActive && out.s >= we.driftZoneStartS && out.s < we.driftZoneEndS) {
          this.driftZoneActive = true;
          this.driftZoneScore = 0;
          this.triggerWorldBanner('منطقة الانزلاق الاحترافي — حافظ على زاوية دريفت نظيفة ومتوازنة', 2.4);
        }
        if (this.driftZoneActive) {
          if (!onDirtRoad && out.driftQuality.active && out.impactIntensity < 0.08) {
            this.driftZoneScore += out.driftQuality.scoreRatePerSec * fixedDt;
          }
          if (out.s >= we.driftZoneEndS) {
            this.driftZoneActive = false;
            this.driftZoneDone = true;
            const finalDrift = Math.round(this.driftZoneScore);
            if (finalDrift > 120) {
              const msg = `منطقة الانزلاق مكتملة — ${finalDrift.toLocaleString()} نقطة`;
              this.triggerWorldBanner(msg, 3.8);
              this.addSkill('DRIFT ZONE', Math.min(2500, finalDrift), 0.4);
              this.audio.playSkillChime();
              this.config.onWorldEvent?.({
                type: 'drift_zone',
                value: finalDrift,
                titleAr: msg
              });
            }
          }
        }
      }
    }

    // Apply 4-wheel suspension spin incrementally per substep for exact wheel sync
    this.playerRig.applySuspension(
      [out.wheels[0].compression, out.wheels[1].compression, out.wheels[2].compression, out.wheels[3].compression],
      [out.wheels[0].steerAngle, out.wheels[1].steerAngle, out.wheels[2].steerAngle, out.wheels[3].steerAngle],
      [out.wheels[0].spinDelta, out.wheels[1].spinDelta, out.wheels[2].spinDelta, out.wheels[3].spinDelta],
      out.isAirborne ? 0 : out.bodyPitch,
      out.isAirborne ? 0 : out.bodyRoll,
      out.isAirborne ? 0 : out.bodyHeave,
      [out.wheels[0].grounded, out.wheels[1].grounded, out.wheels[2].grounded, out.wheels[3].grounded]
    );

    // Emit dynamic tire marks & surface-aware driving VFX for all 4 wheels!
    this.scratchCarVel
      .copy(curFrame.tangent)
      .multiplyScalar(out.forwardSpeedMs)
      .addScaledVector(curFrame.right, out.lateralVelMs);

    for (let i = 0; i < 4; i++) {
      const w = out.wheels[i];
      this.tireMarks.pushWheel({
        wheelIndex: i,
        worldPos: w.worldPos,
        normal: w.surfaceNormal,
        right: curFrame.right,
        width: w.isFront ? 0.28 : 0.34,
        intensity: w.markIntensity,
        surface: w.surface,
        grounded: w.grounded
      });

      if (w.grounded && (out.speedMs > 2.5 || w.isSpinning)) {
        this.vfx.emitWheelEffect(
          w.worldPos,
          this.scratchCarVel,
          w.surfaceNormal,
          w.surface,
          Math.max(w.markIntensity, Math.abs(w.lateralSlip)),
          Math.max(out.speedMs, w.isSpinning ? 14 : 0),
          fixedDt
        );
      }
    }

    // Smashable roadside wooden posts ("Landscaping")
    for (const prop of this.track.smashables) {
      if (prop.smashed) continue;
      if (Math.abs(prop.s - out.s) < 3.2 && Math.abs(prop.d - out.d) < 2.2 && out.h < 2) {
        prop.smashed = true;
        prop.vel.set((Math.random() - 0.5) * 16, 10 + Math.random() * 8, -Math.abs(out.forwardSpeedMs) * 0.4);
        prop.rotVel.set(6, 0, (Math.random() - 0.5) * 10);
        this.addSkill('LANDSCAPING', 350, 0.2);
      }
    }

    // Skill Chain triggers
    if (canDrive) {
      if (out.speedKmh > 250 && Math.random() < fixedDt * 1.2) {
        this.addSkill(out.speedKmh > 305 ? 'ULTIMATE SPEED' : 'AWESOME SPEED', out.speedKmh > 305 ? 500 : 250, 0.2);
      }
      if (this.drafting && Math.random() < fixedDt * 1.6) {
        this.addSkill('GREAT DRAFTING', 200, 0.2);
      }
      if (out.driftQuality.active && out.driftQuality.smoothness > 0.35 && Math.random() < fixedDt * 2.1) {
        const pts = Math.round(180 + out.driftQuality.scoreRatePerSec * 0.42);
        this.addSkill('CONTROLLED DRIFT', pts, 0.25);
      }
      if (this.cleanTimer > 7.5 && !onDirtRoad) {
        this.cleanTimer = 0;
        this.addSkill('CLEAN RACING', 500, 0.3);
        this.config.onWorldEvent?.({
          type: 'clean_sector',
          value: 1,
          titleAr: 'قطاع قيادة نظيفة +500',
          drivenKmDelta: 0.45
        });
      }
    }

    if (this.skillTimer > 0) {
      this.skillTimer -= fixedDt;
      if (this.skillTimer <= 0) {
        this.totalSkillBanked += Math.round(this.skillScore * this.skillMult);
        this.skillScore = 0;
        this.skillMult = 1.0;
        this.skillLabel = '';
      }
    }

    // Step Smart 4-Lane Circuit Rivals (multi-lap wrap, traffic overtaking, clean wheel-to-wheel spacing)
    const trackLen = this.track.totalLength;
    const FOUR_LANES = [-8.2, -2.75, 2.75, 8.2];
    for (let rIdx = 0; rIdx < this.rivals.length; rIdx++) {
      const r = this.rivals[rIdx];
      const prevRProgress = r.progressS;

      if (!r.isOnline && (this.phase === 'racing' || this.phase === 'finished')) {
        r.hitRecoveryTimer = Math.max(0, r.hitRecoveryTimer - fixedDt);
        const rsmp = this.track.sampleAt(r.s);
        const maxLaneD = Math.max(5.5, rsmp.width * 0.5 - r.halfW - 1.05);

        r.laneTimer -= fixedDt;
        // Proactive lookahead traffic overtake across the 4 spacious highway lanes
        let blockedAhead = false;
        const checkBlocker = (otherS: number, otherD: number, otherSpeed: number) => {
          let ds = otherS - r.s;
          if (this.track.isClosedLoop) {
            if (ds > trackLen * 0.5) ds -= trackLen;
            else if (ds < -trackLen * 0.5) ds += trackLen;
          }
          if (ds > 2.0 && ds < 25.0 && Math.abs(otherD - r.d) < 2.55 && otherSpeed < r.speed + 3.5) {
            blockedAhead = true;
          }
        };
        checkBlocker(out.s, out.d, out.forwardSpeedMs);
        for (let j = 0; j < this.rivals.length; j++) {
          if (j === rIdx) continue;
          checkBlocker(this.rivals[j].s, this.rivals[j].d, this.rivals[j].speed);
        }

        const longDeltaToPlayer = r.progressS - this.raceProgressS;
        if (r.laneTimer <= 0 || (blockedAhead && r.hitRecoveryTimer <= 0.05)) {
          r.laneTimer = (blockedAhead ? 0.85 : r.laneInterval) * (0.75 + Math.random() * 0.55);
          if (blockedAhead) {
            // Pick the clearest of the 4 highway lanes closest to current lateral offset
            let bestLane = r.laneTarget;
            let bestScore = -1e9;
            for (const cand of FOUR_LANES) {
              const clampedCand = THREE.MathUtils.clamp(cand, -maxLaneD, maxLaneD);
              let minClear = 42.0;
              const evalClear = (os: number, od: number) => {
                let ds = os - r.s;
                if (this.track.isClosedLoop) {
                  if (ds > trackLen * 0.5) ds -= trackLen;
                  else if (ds < -trackLen * 0.5) ds += trackLen;
                }
                if (ds > -4.0 && ds < 30.0 && Math.abs(od - clampedCand) < 2.6) {
                  minClear = Math.min(minClear, Math.max(0, ds + 4.0));
                }
              };
              evalClear(out.s, out.d);
              for (let j = 0; j < this.rivals.length; j++) {
                if (j !== rIdx) evalClear(this.rivals[j].s, this.rivals[j].d);
              }
              const score = minClear * 2.4 - Math.abs(clampedCand - r.d) * 0.65;
              if (score > bestScore) {
                bestScore = score;
                bestLane = clampedCand;
              }
            }
            r.laneTarget = bestLane;
          } else if (r.personality === 'defensive' && longDeltaToPlayer > 11.5 && longDeltaToPlayer < 36) {
            r.laneTarget = THREE.MathUtils.clamp(out.d * 0.72, -maxLaneD, maxLaneD);
          } else if (r.personality === 'aggressive' && Math.abs(longDeltaToPlayer) > 10.5 && Math.abs(longDeltaToPlayer) < 28) {
            r.laneTarget = THREE.MathUtils.clamp(out.d + (out.d >= 0 ? -3.8 : 3.8), -maxLaneD, maxLaneD);
          } else {
            const pick = FOUR_LANES[Math.floor(Math.random() * FOUR_LANES.length)];
            r.laneTarget = THREE.MathUtils.clamp(pick + (Math.random() - 0.5) * 1.4, -maxLaneD, maxLaneD);
          }
        }

        // Prevent side-slamming into the player's door when racing side-by-side (|ds| < 11.5m)
        if (Math.abs(longDeltaToPlayer) < 11.5 && Math.abs(r.laneTarget - out.d) < 3.25) {
          const sideSign = r.d >= out.d ? 1 : -1;
          let safeLane = out.d + sideSign * 3.65;
          if (Math.abs(safeLane) > maxLaneD) {
            safeLane = out.d - sideSign * 3.65;
          }
          r.laneTarget = THREE.MathUtils.clamp(safeLane, -maxLaneD, maxLaneD);
        }

        const gap = this.raceProgressS - r.progressS;
        const rubber = THREE.MathUtils.clamp(gap * 0.045, -8.5, 11.5);
        const curveSlow = Math.max(0.74, 1 - Math.abs(rsmp.curvature) * (18 / r.cornerFactor));
        const nitroBoost = r.nitro ? 7.0 : 0;
        const goal = Math.min((r.targetSpeed + rubber + nitroBoost) * curveSlow + (rsmp.isBoost ? 16 : 0), 106);
        r.speed = Math.max(6, r.speed + (goal - r.speed) * Math.min(1, fixedDt * 1.45));

        // Spring-damper lateral steering + post-collision tire scrub damping
        const steerAuthority = r.hitRecoveryTimer > 0 ? 0.42 : 1.0;
        const latErr = THREE.MathUtils.clamp(r.laneTarget, -maxLaneD, maxLaneD) - r.d;
        const desiredLatVel = THREE.MathUtils.clamp(latErr * 1.85, -8.5, 8.5) * steerAuthority;
        r.latVel += (desiredLatVel - r.latVel) * (1 - Math.exp(-5.8 * fixedDt));
        r.d += r.latVel * fixedDt;

        // Guardrail containment for rivals so bumped cars rebound off barriers realistically
        const aiRailLimit = rsmp.width * 0.5 + (rsmp.shoulderWidth > 0 ? 2.1 : 0.45) - r.halfW;
        if (r.d > aiRailLimit) {
          r.d = aiRailLimit;
          if (r.latVel > 0) r.latVel = -r.latVel * 0.25;
        } else if (r.d < -aiRailLimit) {
          r.d = -aiRailLimit;
          if (r.latVel < 0) r.latVel = -r.latVel * 0.25;
        }

        // Yaw dynamics: blend natural lane-change heading with external collision yaw impulse
        const targetPsi = THREE.MathUtils.clamp(Math.atan2(r.latVel, Math.max(8, r.speed)), -0.34, 0.34);
        const yawSpring = (targetPsi - r.psi) * 14.0 - r.yawVel * 5.6;
        r.yawVel += yawSpring * fixedDt;
        r.psi = THREE.MathUtils.clamp(r.psi + r.yawVel * fixedDt, -0.78, 0.78);
        r.yaw = -r.psi;
        r.roll = THREE.MathUtils.clamp(-r.latVel * 0.008, -0.04, 0.04);

        const forwardStep = r.speed * Math.cos(r.psi) * fixedDt;
        r.progressS += forwardStep;
        if (this.track.isClosedLoop) {
          r.s = ((r.progressS % trackLen) + trackLen) % trackLen;
        } else {
          r.progressS = Math.min(trackLen - 12, r.progressS);
          r.s = r.progressS;
        }

        r.h = 0;
        r.boost = rsmp.isBoost;
        r.nitro = Math.random() < r.nitroChance ? !r.nitro : r.nitro;
        if (!r.finished && r.progressS >= this.finishS) {
          r.finished = true;
          r.finishTimeMs = this.raceElapsedMs;
        }
      }

      if (canDrive && !this.passedSet.has(r.id) && prevProgressS < prevRProgress && this.raceProgressS >= r.progressS) {
        this.passedSet.add(r.id);
        this.addSkill('GREAT PASS', 300, 0.3);
        this.audio.playSkillChime();
      }

      r.rig.spinWheels(r.speed * fixedDt, 0);
    }

    // Authoritative 120Hz 2D Oriented-Bounding-Box (OBB / SAT) Rigid-Body Car-to-Car Collision Solver
    this.carCollisionAudioCooldown = Math.max(0, this.carCollisionAudioCooldown - fixedDt);
    this.rivalBumpCooldown = Math.max(0, this.rivalBumpCooldown - fixedDt);
    if (this.mode === 'race' && this.rivals.length > 0 && (canDrive || this.phase === 'finished')) {
      this.resolveCarToCarCollisions(fixedDt, canDrive);
    }

    // End-of-region handling: Closed-loop Free Roam drives continuously 360° with ZERO teleport!
    if (this.mode === 'freeroam') {
      if (this.track.isClosedLoop) {
        if (canDrive && prevS > this.track.totalLength - 90 && out.s < 90) {
          this.speedTrapPassed = false;
          this.driftZoneActive = false;
          this.driftZoneDone = false;
          this.driftZoneScore = 0;
          this.triggerWorldBanner('لفة جديدة في العالم المفتوح — تحديات الرادار والانزلاق جاهزة', 3.2);
        }
      } else if (canDrive && out.s >= this.finishS - 20) {
        this.physics.reset(40, 0);
        this.prevPose = { s: 40, d: 0, h: 0, yaw: 0 };
        this.currPose = { s: 40, d: 0, h: 0, yaw: 0 };
        this.raceProgressS = 40;
        this.speedTrapPassed = false;
        this.driftZoneActive = false;
        this.driftZoneDone = false;
        this.driftZoneScore = 0;
        this.camInitialized = false;
        this.triggerWorldBanner('جولة جديدة في العالم المفتوح — تحديات الرادار والانزلاق جاهزة', 3.2);
      }
    } else if (canDrive && this.raceProgressS >= this.finishS && !this.finishNotified) {
      this.finishNotified = true;
      this.phase = 'finished';
      this.finishSlowMoTimer = 1.35;
      this.finishModalSent = false;
      this.finishTimeMs = Math.round(this.raceElapsedMs);
      if (this.skillScore > 0) {
        this.totalSkillBanked += Math.round(this.skillScore * this.skillMult);
        this.skillScore = 0;
        this.skillMult = 1.0;
      }
      this.audio.playFinish();
    }
  }

  /**
   * Exact 2D Separating Axis Theorem (SAT) Oriented Bounding Box test + Rigid-Body Impulse Solver
   * in curvilinear track coordinates (s, d) for Player <-> Rivals and AI <-> AI Rivals.
   * Guarantees zero car-through-car mesh clipping and realistic momentum & yaw transfer.
   */
  private testObbOverlap2D(
    ds: number,
    dd: number,
    psiA: number,
    halfLA: number,
    halfWA: number,
    psiB: number,
    halfLB: number,
    halfWB: number
  ): { pen: number; ns: number; nd: number; cs: number; cd: number } | null {
    return RaceEngine.computeObbOverlap2D(ds, dd, psiA, halfLA, halfWA, psiB, halfLB, halfWB);
  }

  public static computeObbOverlap2D(
    ds: number,
    dd: number,
    psiA: number,
    halfLA: number,
    halfWA: number,
    psiB: number,
    halfLB: number,
    halfWB: number
  ): { pen: number; ns: number; nd: number; cs: number; cd: number } | null {
    const fAs = Math.cos(psiA);
    const fAd = Math.sin(psiA);
    const rAs = -fAd;
    const rAd = fAs;

    const fBs = Math.cos(psiB);
    const fBd = Math.sin(psiB);
    const rBs = -fBd;
    const rBd = fBs;

    let minPen = Infinity;
    let bestNs = 1;
    let bestNd = 0;
    let bestRA = halfLA;
    let bestRB = halfLB;

    const axes: ReadonlyArray<readonly [number, number]> = [
      [fAs, fAd],
      [rAs, rAd],
      [fBs, fBd],
      [rBs, rBd]
    ];

    for (let i = 0; i < 4; i++) {
      const us = axes[i][0];
      const ud = axes[i][1];
      const projA = halfLA * Math.abs(fAs * us + fAd * ud) + halfWA * Math.abs(rAs * us + rAd * ud);
      const projB = halfLB * Math.abs(fBs * us + fBd * ud) + halfWB * Math.abs(rBs * us + rBd * ud);
      const centerProj = ds * us + dd * ud;
      const overlap = projA + projB - Math.abs(centerProj);
      if (!Number.isFinite(overlap) || overlap <= 0) {
        return null;
      }
      if (overlap < minPen) {
        minPen = overlap;
        const sign = centerProj >= 0 ? 1 : -1;
        bestNs = us * sign;
        bestNd = ud * sign;
        bestRA = projA;
        bestRB = projB;
      }
    }

    const cs = ds * 0.5 + bestNs * (bestRA - bestRB) * 0.5;
    const cd = dd * 0.5 + bestNd * (bestRA - bestRB) * 0.5;
    return { pen: minPen, ns: bestNs, nd: bestNd, cs, cd };
  }

  private resolveCarToCarCollisions(_fixedDt: number, canDrive: boolean): void {
    const trackLen = this.track.totalLength;
    const halfTrack = trackLen * 0.5;
    const rotFactor = 0.44; // Tire-ground scrub damping on rotational impulse

    // 1) Player <-> Every Rival (AI & Online Peers)
    if (canDrive) {
      for (let i = 0; i < this.rivals.length; i++) {
        const r = this.rivals[i];
        const p = this.physics.getCollisionBodyState();
        if (Math.abs(r.h - p.h) > 1.75) continue;

        let ds = r.s - p.s;
        if (this.track.isClosedLoop) {
          if (ds > halfTrack) ds -= trackLen;
          else if (ds < -halfTrack) ds += trackLen;
        }
        const dd = r.d - p.d;
        if (Math.abs(ds) > 6.2 || Math.abs(dd) > 5.0) continue;

        const hit = this.testObbOverlap2D(ds, dd, p.psi, p.halfL, p.halfW, r.psi, r.halfL, r.halfW);
        if (!hit) continue;

        const invMP = 1 / p.massKg;
        const invMR = r.isOnline ? 0 : 1 / r.massKg;
        const invMSum = invMP + invMR;
        if (invMSum <= 0) continue;

        const frame = this.track.queryTrack(p.s, p.d);
        const maxAbsD = frame.width * 0.5 + (frame.shoulderWidth > 0 ? 2.45 : 0.72);

        // Exact Minimum-Translation-Vector (MTV) positional separation (0 mesh overlap!)
        const corr = (Math.max(0, hit.pen - 0.003) * 1.02) / invMSum;
        const depenPS = -hit.ns * corr * invMP;
        const depenPD = -hit.nd * corr * invMP;
        const depenRS = hit.ns * corr * invMR;
        const depenRD = hit.nd * corr * invMR;

        // Contact-point velocities v + w x r
        const rAs = hit.cs;
        const rAd = hit.cd;
        const rBs = hit.cs - ds;
        const rBd = hit.cd - dd;

        const vAs = p.vAlong - p.yawRate * rAd;
        const vAd = p.vAcross + p.yawRate * rAs;
        const rVAlong = r.speed * Math.cos(r.psi);
        const rVAcross = r.latVel;
        const vBs = rVAlong - r.yawVel * rBd;
        const vBd = rVAcross + r.yawVel * rBs;

        const rvs = vBs - vAs;
        const rvd = vBd - vAd;
        const velNorm = rvs * hit.ns + rvd * hit.nd;
        const ts = -hit.nd;
        const td = hit.ns;
        const velTan = rvs * ts + rvd * td;

        let dvAlongP = 0;
        let dvAcrossP = 0;
        let dYawP = 0;
        let dvAlongR = 0;
        let dvAcrossR = 0;
        let dYawR = 0;
        let impactSpeed = 0;

        if (velNorm < 0) {
          impactSpeed = -velNorm;
          const restitution = impactSpeed > 3.2 ? 0.26 : 0.14;
          const invIP = 1 / p.yawInertia;
          const invIR = r.isOnline ? 0 : 1 / r.yawInertia;
          const rnA = rAs * hit.nd - rAd * hit.ns;
          const rnB = rBs * hit.nd - rBd * hit.ns;
          const denom = invMSum + rotFactor * (rnA * rnA * invIP + rnB * rnB * invIR);

          const j = (-(1 + restitution) * velNorm) / Math.max(1e-5, denom);
          const jt = THREE.MathUtils.clamp(-velTan / Math.max(1e-5, denom), -j * 0.18, j * 0.18);
          const Js = j * hit.ns + jt * ts;
          const Jd = j * hit.nd + jt * td;

          dvAlongP = -Js * invMP;
          dvAcrossP = -Jd * invMP;
          dYawP = -(rAs * Jd - rAd * Js) * invIP * rotFactor;

          dvAlongR = Js * invMR;
          dvAcrossR = Jd * invMR;
          dYawR = (rBs * Jd - rBd * Js) * invIR * rotFactor;
        }

        const cosP = Math.cos(p.psi);
        const sinP = Math.sin(p.psi);
        const localZ = rAs * cosP + rAd * sinP;
        const localX = -rAs * sinP + rAd * cosP;
        const impactStrength = THREE.MathUtils.clamp(impactSpeed / 14.0 + Math.abs(velTan) / 38.0, 0.08, 1.0);

        const prevPS = p.s;
        const updatedP = this.physics.applyCarCollision({
          depenS: depenPS,
          depenD: depenPD,
          dvAlong: dvAlongP,
          dvAcross: dvAcrossP,
          dYawRate: dYawP,
          maxAbsD,
          impactStrength,
          contactLocalX: localX,
          contactLocalZ: localZ
        });

        let appliedDS = updatedP.s - prevPS;
        if (this.track.isClosedLoop) {
          if (appliedDS > halfTrack) appliedDS -= trackLen;
          else if (appliedDS < -halfTrack) appliedDS += trackLen;
        }
        this.raceProgressS += appliedDS;
        this.currPose.s = updatedP.s;
        this.currPose.d = updatedP.d;
        if (this.lastPhysOut) {
          this.lastPhysOut.s = updatedP.s;
          this.lastPhysOut.d = updatedP.d;
        }

        if (!r.isOnline) {
          r.progressS += depenRS;
          r.s = this.track.isClosedLoop
            ? ((r.progressS % trackLen) + trackLen) % trackLen
            : THREE.MathUtils.clamp(r.progressS, 0, trackLen - 12);
          const rLimitD = Math.max(2.0, maxAbsD - r.halfW - 0.1);
          r.d = THREE.MathUtils.clamp(r.d + depenRD, -rLimitD, rLimitD);
          r.speed = THREE.MathUtils.clamp(r.speed + dvAlongR, 3, 118);
          r.latVel = THREE.MathUtils.clamp(r.latVel + dvAcrossR, -16, 16);
          r.yawVel = THREE.MathUtils.clamp(r.yawVel + THREE.MathUtils.clamp(dYawR, -1.1, 1.1), -2.4, 2.4);
          if (impactSpeed > 1.8) {
            r.hitRecoveryTimer = Math.max(r.hitRecoveryTimer, 0.48);
          }
        }

        // Visual sparks, camera jolt & natural stereo-panned sheet-metal/bumper collision audio
        if (impactSpeed > 1.1 || (Math.abs(velTan) > 4.0 && this.carCollisionAudioCooldown <= 0)) {
          if (impactSpeed > 2.6 && this.rivalBumpCooldown <= 0) {
            this.collisionsCount += 1;
            this.cleanTimer = 0;
            this.rivalBumpCooldown = 0.45;
          }
          if (!this.reduceMotion) {
            this.shakeIntensity = Math.max(this.shakeIntensity, Math.min(0.44, impactStrength * 0.42));
          }
          if (this.carCollisionAudioCooldown <= 0) {
            const panSign = THREE.MathUtils.clamp(localX / Math.max(0.5, p.halfW), -1, 1);
            this.audio.playCarCollision(Math.max(1.2, impactSpeed), Math.abs(velTan), panSign);
            this.carCollisionAudioCooldown = impactSpeed > 3.0 ? 0.085 : 0.13;
          }
          this.scratchSparkPos
            .copy(frame.pos)
            .addScaledVector(frame.tangent, rAs)
            .addScaledVector(frame.right, p.d + rAd)
            .addScaledVector(frame.up, 0.58);
          this.scratchSparkNorm
            .copy(frame.tangent)
            .multiplyScalar(-hit.ns)
            .addScaledVector(frame.right, -hit.nd)
            .normalize();
          this.vfx.emitCollisionSparks(this.scratchSparkPos, this.scratchSparkNorm, impactStrength);
        }
      }
    }

    // 2) AI Rival <-> AI Rival rigid-body collisions (prevents AI cars from stacking/ghosting inside each other!)
    for (let i = 0; i < this.rivals.length; i++) {
      const a = this.rivals[i];
      for (let j = i + 1; j < this.rivals.length; j++) {
        const b = this.rivals[j];
        if (a.isOnline && b.isOnline) continue;
        if (Math.abs(b.h - a.h) > 1.75) continue;

        let ds = b.s - a.s;
        if (this.track.isClosedLoop) {
          if (ds > halfTrack) ds -= trackLen;
          else if (ds < -halfTrack) ds += trackLen;
        }
        const dd = b.d - a.d;
        if (Math.abs(ds) > 6.0 || Math.abs(dd) > 4.8) continue;

        const hit = this.testObbOverlap2D(ds, dd, a.psi, a.halfL, a.halfW, b.psi, b.halfL, b.halfW);
        if (!hit) continue;

        const invMA = a.isOnline ? 0 : 1 / a.massKg;
        const invMB = b.isOnline ? 0 : 1 / b.massKg;
        const invMSum = invMA + invMB;
        if (invMSum <= 0) continue;

        const corr = (Math.max(0, hit.pen - 0.004) * 1.01) / invMSum;
        if (!a.isOnline) {
          a.progressS -= hit.ns * corr * invMA;
          a.s = this.track.isClosedLoop
            ? ((a.progressS % trackLen) + trackLen) % trackLen
            : THREE.MathUtils.clamp(a.progressS, 0, trackLen - 12);
          a.d -= hit.nd * corr * invMA;
        }
        if (!b.isOnline) {
          b.progressS += hit.ns * corr * invMB;
          b.s = this.track.isClosedLoop
            ? ((b.progressS % trackLen) + trackLen) % trackLen
            : THREE.MathUtils.clamp(b.progressS, 0, trackLen - 12);
          b.d += hit.nd * corr * invMB;
        }

        const rvs = b.speed * Math.cos(b.psi) - a.speed * Math.cos(a.psi);
        const rvd = b.latVel - a.latVel;
        const velNorm = rvs * hit.ns + rvd * hit.nd;
        if (velNorm < 0) {
          const jImp = (-(1 + 0.22) * velNorm) / invMSum;
          const Js = jImp * hit.ns;
          const Jd = jImp * hit.nd;
          if (!a.isOnline) {
            a.speed = THREE.MathUtils.clamp(a.speed - Js * invMA, 4, 118);
            a.latVel = THREE.MathUtils.clamp(a.latVel - Jd * invMA, -14, 14);
            a.hitRecoveryTimer = Math.max(a.hitRecoveryTimer, 0.35);
          }
          if (!b.isOnline) {
            b.speed = THREE.MathUtils.clamp(b.speed + Js * invMB, 4, 118);
            b.latVel = THREE.MathUtils.clamp(b.latVel + Jd * invMB, -14, 14);
            b.hitRecoveryTimer = Math.max(b.hitRecoveryTimer, 0.35);
          }
        }
      }
    }
  }

  private getCurrentPosition(): number {
    const myS = this.raceProgressS;
    let pos = 1;
    for (const r of this.rivals) {
      if (r.progressS > myS) pos++;
    }
    return pos;
  }

  private buildFinishSummary(): RaceFinishSummary {
    const pos = this.getCurrentPosition();
    const totalRacers = this.rivals.length + 1;
    const baseReward = [9500, 7200, 5600, 4400, 3500, 2900, 2500, 2200][pos - 1] || 2200;
    const skillBonus = Math.min(10000, Math.round(this.totalSkillBanked * 0.14));
    const onlineBonus = this.config.isOnline ? 2000 : 0;
    const creditsEarned = baseReward + skillBonus + onlineBonus;
    const xpEarned = Math.min(
      6000,
      Math.round(Math.max(1, 9 - pos) * 165 + this.totalSkillBanked * 0.03 + (this.config.isOnline ? 220 : 0))
    );

    const standings = [
      {
        name: this.config.playerName,
        isPlayer: true,
        isOnline: this.config.isOnline,
        finishTimeMs: this.finishTimeMs,
        pi: this.stats.pi,
        tier: this.stats.tier
      },
      ...this.rivals.map((r) => {
        const estRemainingMs = r.finished
          ? 0
          : Math.round((Math.max(0, this.finishS - r.progressS) / Math.max(20, r.speed || 55)) * 1000);
        return {
          name: r.name,
          isPlayer: false,
          isOnline: r.isOnline,
          finishTimeMs: r.finished ? r.finishTimeMs : this.finishTimeMs + estRemainingMs,
          pi: r.pi,
          tier: r.tier
        };
      })
    ].sort((a, b) => a.finishTimeMs - b.finishTimeMs);

    return {
      trackId: this.config.trackId,
      finishTimeMs: this.finishTimeMs,
      position: standings.findIndex((x) => x.isPlayer) + 1,
      totalRacers,
      skillScore: this.totalSkillBanked,
      maxMultiplier: this.maxMultiplier,
      creditsEarned,
      xpEarned,
      isOnline: this.config.isOnline,
      cleanRace: this.collisionsCount <= 2,
      collisionsCount: this.collisionsCount,
      standings
    };
  }

  private updateCamera(dt: number, instant = false, speedMs = 0): void {
    if (this.stageCameraLock) {
      this.camera.position.copy(this.stageCameraLock.pos);
      this.camera.up.set(0, 1, 0);
      this.camera.fov = this.stageCameraLock.fov;
      this.camera.lookAt(this.stageCameraLock.look);
      this.camera.updateProjectionMatrix();
      return;
    }

    const s = this.currPose.s;
    const smp = this.track.sampleAt(s);
    const carPos = this.playerRig.root.position;
    const carQuat = this.playerRig.root.quaternion;
    const isAirborne = this.lastPhysOut?.isAirborne ?? false;
    const isBoosting = this.lastPhysOut?.isBoosting ?? false;

    this.scratchCarRight.set(1, 0, 0).applyQuaternion(carQuat).normalize();
    this.scratchCarUp.set(0, 1, 0).applyQuaternion(carQuat).normalize();
    this.scratchCarFwd.set(0, 0, -1).applyQuaternion(carQuat).normalize();

    if (this.phase === 'countdown' && !this.reduceMotion) {
      const elapsedMs = Date.now() - this.countdownStartedAtMs;
      const flyT = THREE.MathUtils.clamp(elapsedMs / 1650, 0, 1);
      if (flyT < 1 && this.cameraMode !== 'cockpit' && this.cameraMode !== 'hood') {
        const ease = 1 - Math.pow(1 - flyT, 3);
        const startPos = smp.pos
          .clone()
          .addScaledVector(smp.tangent, 18)
          .addScaledVector(smp.right, 6.2)
          .addScaledVector(smp.up, 4.4);
        const endPos = carPos
          .clone()
          .addScaledVector(smp.tangent, -8.4)
          .addScaledVector(smp.up, 2.95);
        this.camDesiredPos.lerpVectors(startPos, endPos, ease);
        this.camDesiredLook.copy(carPos).addScaledVector(smp.tangent, 8 * ease + 2).addScaledVector(smp.up, 1.05);
        this.camSmoothPos.copy(this.camDesiredPos);
        this.camSmoothLook.copy(this.camDesiredLook);
        this.camInitialized = true;
        this.camera.position.copy(this.camSmoothPos);
        this.camera.up.copy(smp.up);
        this.camera.lookAt(this.camSmoothLook);
        this.camera.fov = 60;
        this.camera.updateProjectionMatrix();
        return;
      }
    }

    if (this.phase === 'finished') {
      const ang = this.time * 0.95;
      this.camDesiredPos
        .copy(carPos)
        .addScaledVector(smp.right, Math.sin(ang) * 7.8)
        .addScaledVector(smp.tangent, Math.cos(ang) * 7.8)
        .addScaledVector(smp.up, 2.75);
      this.camDesiredLook.copy(carPos).addScaledVector(smp.up, 0.95);
      this.camSmoothPos.lerp(this.camDesiredPos, Math.min(1, dt * 5.0));
      this.camSmoothLook.lerp(this.camDesiredLook, Math.min(1, dt * 7.0));
      this.camera.position.copy(this.camSmoothPos);
      this.camera.up.lerp(smp.up, Math.min(1, dt * 6));
      this.camera.lookAt(this.camSmoothLook);
      return;
    }

    // Smooth physically-driven camera inertia from longitudinal braking/accel G, suspension bumps & lateral G
    const longG = this.reduceMotion ? 0 : (this.lastPhysOut?.longitudinalG ?? 0);
    const latG = this.reduceMotion ? 0 : (this.lastPhysOut?.lateralG ?? 0);
    const suspBump = this.reduceMotion
      ? 0
      : (this.lastPhysOut?.suspBumpImpulse ?? 0) * 0.045 + (this.lastPhysOut?.kerbIntensity ?? 0) * 0.022;
    const inertiaBlend = Math.min(1, dt * 8.5);
    this.camPitchInertia += (THREE.MathUtils.clamp(-longG * 0.22, -0.28, 0.34) - this.camPitchInertia) * inertiaBlend;
    this.camSuspOffset += (THREE.MathUtils.clamp(suspBump, -0.08, 0.12) - this.camSuspOffset) * Math.min(1, dt * 14);
    this.camRollInertia += (THREE.MathUtils.clamp(latG * 0.016, -0.035, 0.035) - this.camRollInertia) * inertiaBlend;

    let distBack = 0;
    if (this.cameraMode === 'cockpit') {
      this.scratchCamOffset.set(-0.26, 0.98 + this.camSuspOffset * 0.45, 0.14).applyQuaternion(carQuat);
      this.camDesiredPos.copy(carPos).add(this.scratchCamOffset);
      this.camDesiredLook
        .copy(this.camDesiredPos)
        .addScaledVector(this.scratchCarFwd, 40)
        .addScaledVector(this.scratchCarUp, -0.06 - this.camPitchInertia * 1.4);
    } else if (this.cameraMode === 'hood') {
      this.scratchCamOffset.set(0, 1.18 + this.camSuspOffset * 0.5, -0.58).applyQuaternion(carQuat);
      this.camDesiredPos.copy(carPos).add(this.scratchCamOffset);
      this.camDesiredLook
        .copy(this.camDesiredPos)
        .addScaledVector(this.scratchCarFwd, 45)
        .addScaledVector(this.scratchCarUp, -0.10 - this.camPitchInertia * 1.5);
    } else if (this.cameraMode === 'showcase') {
      const orbitAng = this.time * 0.38;
      const maxOrbitLat = Math.max(4.2, smp.width * 0.5 + 1.8);
      const rawSide = Math.sin(orbitAng) * 6.6;
      const clampedSide = THREE.MathUtils.clamp(this.currPose.d + rawSide, -maxOrbitLat, maxOrbitLat) - this.currPose.d;
      const alongOff = Math.cos(orbitAng) * 6.9;
      this.camDesiredPos
        .copy(carPos)
        .addScaledVector(smp.right, clampedSide)
        .addScaledVector(smp.tangent, alongOff)
        .addScaledVector(smp.up, 1.68 + Math.sin(this.time * 0.7) * 0.22);
      this.camDesiredLook
        .copy(carPos)
        .addScaledVector(this.scratchCarFwd, 1.2)
        .addScaledVector(smp.up, 0.76);
    } else {
      const isClose = this.cameraMode === 'close';
      const absDrift = Math.abs(this.lastPhysOut?.driftAngleDeg ?? 0);
      const isSpinningDonut = absDrift > 52;
      const boostPull = (this.lastPhysOut?.isNitro ? 1.05 : isBoosting ? 0.8 : 0) + (isSpinningDonut ? 1.45 : 0);
      const brakePush = THREE.MathUtils.clamp(this.camPitchInertia * 0.85, -0.25, 0.38);
      distBack = (isClose ? 5.85 : 8.15) + Math.min(isClose ? 1.35 : 2.25, speedMs * 0.02) + boostPull - brakePush;
      const lift =
        (isClose ? 1.96 : 2.82) +
        (isAirborne ? 0.4 : 0) +
        (isSpinningDonut ? 0.45 : 0) +
        this.camSuspOffset +
        this.camPitchInertia * 0.28;

      const headingDot = this.scratchCarFwd.dot(smp.tangent);
      const turnBlend = THREE.MathUtils.clamp((0.68 - headingDot) / 0.55, 0, 1);
      const carW = THREE.MathUtils.lerp(0.44, 1.0, turnBlend);
      const tanW = 1 - carW;
      const targetDir = this.scratchNegTan
        .copy(smp.tangent)
        .multiplyScalar(tanW)
        .addScaledVector(this.scratchCarFwd, carW);
      if (targetDir.lengthSq() < 1e-4) {
        targetDir.copy(this.scratchCarFwd);
      } else {
        targetDir.normalize();
      }

      if (instant || !this.camHeadingInit) {
        this.camHeadingDir.copy(targetDir);
        this.camHeadingInit = true;
      } else {
        const headingRate = isSpinningDonut ? 1.35 : 7.5;
        const ht = 1 - Math.exp(-headingRate * Math.min(0.1, dt));
        this.camHeadingDir.lerp(targetDir, ht);
        if (this.camHeadingDir.lengthSq() < 1e-4) {
          this.camHeadingDir.copy(targetDir);
        } else {
          this.camHeadingDir.normalize();
        }
      }
      const followDir = this.camHeadingDir;

      this.camDesiredPos
        .copy(carPos)
        .addScaledVector(followDir, -distBack)
        .addScaledVector(smp.up, lift);
      this.camDesiredLook
        .copy(carPos)
        .addScaledVector(followDir, isSpinningDonut ? 6 : 18)
        .addScaledVector(smp.up, (isClose ? 1.0 : 1.12) - this.camPitchInertia * 0.55);

      const alongDot = followDir.dot(smp.tangent);
      const rawCamS = s - distBack * alongDot;
      const camS = this.track.isClosedLoop ? rawCamS : Math.max(0, rawCamS);
      const camSmp = this.track.sampleAt(camS);
      const offsetAtCam = this.scratchCamOffset.copy(this.camDesiredPos).sub(camSmp.pos);
      const latDist = offsetAtCam.dot(camSmp.right);
      const maxCamLat = camSmp.width * 0.5 + 2.6;
      if (Math.abs(latDist) > maxCamLat) {
        this.camDesiredPos.addScaledVector(camSmp.right, Math.sign(latDist) * maxCamLat - latDist);
      }
      const upDist = offsetAtCam.dot(camSmp.up);
      const minUp = 1.45;
      const maxUp = camSmp.inTunnel ? 5.6 : 18.0;
      if (upDist < minUp) {
        this.camDesiredPos.addScaledVector(camSmp.up, minUp - upDist);
      } else if (upDist > maxUp) {
        this.camDesiredPos.addScaledVector(camSmp.up, maxUp - upDist);
      }
    }

    const isInterior = this.cameraMode === 'cockpit' || this.cameraMode === 'hood';
    if (this.camBlendTimer > 0) {
      this.camBlendTimer = Math.max(0, this.camBlendTimer - dt);
    }

    if (instant || !this.camInitialized) {
      this.camSmoothPos.copy(this.camDesiredPos);
      this.camSmoothLook.copy(this.camDesiredLook);
      this.camInitialized = true;
    } else if (isInterior && this.camBlendTimer <= 0) {
      this.camSmoothPos.copy(this.camDesiredPos);
      this.camSmoothLook.copy(this.camDesiredLook);
    } else {
      const followRate = this.cameraMode === 'showcase' ? 6.5 : this.camBlendTimer > 0 ? 14 : 10.5;
      const t = 1 - Math.exp(-followRate * dt);
      this.camSmoothPos.lerp(this.camDesiredPos, t);
      this.camSmoothLook.lerp(this.camDesiredLook, t);
    }

    this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 2.1);
    this.camera.position.copy(this.camSmoothPos);
    if (!this.reduceMotion && this.shakeIntensity > 0.01) {
      const mag = this.shakeIntensity * 0.22;
      this.camera.position.x += Math.sin(this.time * 58) * mag;
      this.camera.position.y += Math.cos(this.time * 67) * mag * 0.8;
    }

    const targetUp = isInterior
      ? this.scratchCarUp
      : this.scratchCamOffset.copy(smp.up).addScaledVector(smp.right, this.camRollInertia).normalize();
    this.camera.up.lerp(targetUp, instant ? 1 : Math.min(1, dt * 10));
    this.camera.lookAt(this.camSmoothLook);

    const portraitFactor = this.camera.aspect < 1.05 ? THREE.MathUtils.clamp(1.05 - this.camera.aspect, 0, 0.6) : 0;
    const baseFov =
      (this.cameraMode === 'cockpit'
        ? 68
        : this.cameraMode === 'close'
          ? 63
          : this.cameraMode === 'showcase'
            ? 53
            : 59) +
      portraitFactor * 18;
    const fovMotionScale = this.reduceMotion || this.cameraMode === 'showcase' ? 0.35 : 1.0;
    const boostFov = ((this.lastPhysOut?.isNitro ? 5.0 : 0) + (isBoosting ? 4.0 : 0)) * fovMotionScale;
    const targetFov = baseFov + Math.min(14, (speedMs / 95) * 13) * fovMotionScale + boostFov;
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 6);
    this.camera.updateProjectionMatrix();
  }

  private updateRivalLabels(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    for (const r of this.rivals) {
      this.scratchWorldLabel.copy(r.rig.root.position);
      this.scratchWorldLabel.y += 2.35;
      const dist = this.scratchWorldLabel.distanceTo(this.camera.position);
      this.scratchWorldLabel.project(this.camera);
      const x = (this.scratchWorldLabel.x * 0.5 + 0.5) * w;
      const y = (-this.scratchWorldLabel.y * 0.5 + 0.5) * h;

      if (
        this.scratchWorldLabel.z < -1 ||
        this.scratchWorldLabel.z > 1 ||
        dist > 175 ||
        x < -60 ||
        x > w + 60 ||
        y < -40 ||
        y > h + 40
      ) {
        r.labelEl.style.display = 'none';
      } else {
        r.labelEl.style.display = 'block';
        r.labelEl.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      }
    }
  }

  private loop = (ts: number) => {
    if (this.disposed || this.qaLoopPaused) return;
    this.rafId = requestAnimationFrame(this.loop);

    const rawDtMs = ts - this.lastTs;
    this.lastTs = ts;
    const rawDtSec = Math.min(0.066, Math.max(0.001, rawDtMs / 1000));
    const timeScale = this.phase === 'finished' && this.finishSlowMoTimer > 0 ? 0.35 : 1.0;
    const simDt = rawDtSec * timeScale;
    this.time += simDt;

    // Smooth road wetness accumulation & post-storm evaporation
    const targetWet = this.weather === 'rain' ? 1.0 : 0.0;
    const wetRate = this.weather === 'rain' ? 0.45 : 0.16;
    this.roadWetness += (targetWet - this.roadWetness) * Math.min(1, rawDtSec * wetRate);
    this.planarReflector.uniforms.uRoadWetness.value = this.roadWetness;
    this.planarReflector.uniforms.uRainIntensity.value = this.weather === 'rain' ? 1.0 : 0.0;
    this.planarReflector.uniforms.uRoadTime.value = this.time;

    const ctrl = this.readControls(rawDtSec);

    // 120Hz Fixed-Timestep Accumulator (deterministic physics regardless of monitor 30/60/120Hz!)
    this.accumulator += simDt;
    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS_PER_FRAME) {
      this.stepFixedPhysics(FIXED_DT, ctrl);
      // Edge-triggered manual shifts execute once on the first fixed physics step
      ctrl.shiftUp = false;
      ctrl.shiftDown = false;
      this.accumulator -= FIXED_DT;
      steps++;
    }
    if (steps === MAX_SUBSTEPS_PER_FRAME && this.accumulator > FIXED_DT) {
      this.accumulator = FIXED_DT * 0.5;
    }

    // Advance sculpted ambient traffic smoothly in Free Roam when stage camera is unlocked
    if (!this.stageCameraLock && this.ambientTraffic.length > 0) {
      for (const tr of this.ambientTraffic) {
        tr.s += tr.speedMs * simDt;
        if (this.track.isClosedLoop) {
          tr.s = ((tr.s % this.track.totalLength) + this.track.totalLength) % this.track.totalLength;
        } else if (tr.s > this.track.totalLength - 40) {
          tr.s = 25;
        }
        this.positionCarOnTrack(tr.rig.root, tr.s, tr.d, 0, 0, 0, 0);
        tr.rig.spinWheels(tr.speedMs * simDt, 0);
      }
    }

    const alpha = THREE.MathUtils.clamp(this.accumulator / FIXED_DT, 0, 1);
    const out = this.lastPhysOut;
    if (out) {
      let visS: number;
      if (this.track.isClosedLoop) {
        const L = this.track.totalLength;
        let ds = this.currPose.s - this.prevPose.s;
        if (ds < -L * 0.5) ds += L;
        else if (ds > L * 0.5) ds -= L;
        visS = (((this.prevPose.s + ds * alpha) % L) + L) % L;
      } else {
        visS = THREE.MathUtils.lerp(this.prevPose.s, this.currPose.s, alpha);
      }
      const visD = THREE.MathUtils.lerp(this.prevPose.d, this.currPose.d, alpha);
      const visH = THREE.MathUtils.lerp(this.prevPose.h, this.currPose.h, alpha);
      let dyaw = this.currPose.yaw - this.prevPose.yaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      const visYaw = this.prevPose.yaw + dyaw * alpha;
      const curFrame = this.track.queryTrack(visS, visD);
      const airPitch = out.isAirborne ? THREE.MathUtils.clamp(out.bodyPitch, -0.32, 0.32) : 0;

      this.positionCarOnTrack(
        this.playerRig.root,
        visS,
        visD,
        Math.max(0, visH) + curFrame.roadBumpY,
        visYaw,
        airPitch,
        0
      );

      this.playerRig.setBrakeHeat?.(out.brakeTemps);
      this.playerRig.setCockpitTelemetry?.(
        out.steeringWheelAngle,
        this.phase === 'countdown' ? 'N' : out.gearLabel,
        Math.round(out.speedKmh),
        this.phase === 'countdown' ? this.launchRpmNorm : out.rpmNorm,
        out.turboBoost
      );
      this.playerRig.setExhaustState(
        ctrl.throttle > 0.15 || out.justShiftedUp || (this.phase === 'countdown' && this.launchOverRev),
        out.isNitro,
        out.isBoosting,
        out.isBraking,
        this.time,
        out.isReversing
      );

      for (const r of this.rivals) {
        this.positionCarOnTrack(r.rig.root, r.s, r.d, r.h, r.yaw, r.pitch, r.roll);
        const rawGap = Math.abs(r.s - visS);
        const effGap = this.track.isClosedLoop ? Math.min(rawGap, this.track.totalLength - rawGap) : rawGap;
        const closeEnough = effGap < 105;
        r.rig.setExhaustState(closeEnough && this.phase === 'racing', closeEnough && r.nitro, closeEnough && r.boost, false, this.time, false);
      }

      const carWorld = this.playerRig.root.position;
      this.sun.position.copy(carWorld).addScaledVector(this.lighting.sunDir, 115);
      this.sun.target.position.copy(carWorld);

      // Dynamic 3D forward headlight beam, volumetric scatter cones & rear brake-light asphalt reflection
      const targetHlIntensity = this.inTunnel
        ? 34.0
        : this.timeOfDay === 'night'
          ? 32.0
          : this.timeOfDay === 'sunset'
            ? 22.0
            : this.weather === 'rain'
              ? 18.0
              : this.timeOfDay === 'sunrise'
                ? 14.5
                : 6.5;
      this.headlightLevel += (targetHlIntensity - this.headlightLevel) * Math.min(1, rawDtSec * 5.5);
      this.headlightL.intensity = this.headlightLevel;
      this.headlightR.intensity = this.headlightLevel;
      const cornerBeamShift = THREE.MathUtils.clamp(-out.steerAngle * 14.0, -4.5, 4.5);
      this.headlightL.target.position.x = -0.88 + cornerBeamShift;
      this.headlightR.target.position.x = 0.88 + cornerBeamShift;
      this.tailGlowLight.intensity = out.isBraking ? 5.6 : this.timeOfDay === 'night' ? 2.2 : 1.35;
      this.syncVolumetricHeadlights(out.steerAngle);

      // Update optional 3D Dynamic Driving Line & Live Debug Telemetry Overlay
      this.drivingLineMesh.update(this.track, visS, out.speedMs);
      this.telemetryOverlay.update(out, ctrl);

      // Update physical-combustion engine, tire rolling, kerb, brake scrub, gravel/sand/wet & cockpit audio
      let peakSlip = 0;
      let onDirt = false;
      let onWet = false;
      let dominantSurface: SurfaceType = curFrame.surface;
      for (let i = 0; i < 4; i++) {
        const w = out.wheels[i];
        const slipMag = Math.max(w.markIntensity, w.isLocked || w.isSpinning ? 0.72 : 0);
        if (slipMag > peakSlip) peakSlip = slipMag;
        if (w.surface === 'dirt' || w.surface === 'gravel' || w.surface === 'sand') {
          onDirt = true;
          dominantSurface = w.surface;
        }
        if (w.surface === 'wet_asphalt') {
          onWet = true;
          dominantSurface = 'wet_asphalt';
        }
      }

      this.audio.updateEngine(
        out.speedKmh,
        this.phase === 'countdown' ? this.launchRpmNorm : out.rpmNorm,
        ctrl.throttle > 0.1,
        out.isNitro || out.isBoosting,
        (this.phase === 'countdown' || this.phase === 'racing') && !this.stageCameraLock,
        peakSlip,
        onDirt,
        {
          chassisId: this.config.playerCar.chassis,
          gearboxType: this.gearboxType,
          gear: out.gear,
          rpmActual: out.rpm,
          engineLoad: ctrl.throttle,
          turboBoost: out.turboBoost,
          isWet: onWet,
          inTunnel: this.inTunnel,
          inCockpit: this.cameraMode === 'cockpit',
          redlineLimiter: this.phase === 'countdown' && this.launchOverRev,
          throttleLevel: ctrl.throttle,
          engineFamily: this.engineFamily,
          surfaceType: dominantSurface,
          onKerb: out.onKerb,
          kerbIntensity: out.kerbIntensity,
          brakeScrub: out.brakeScrub,
          gravelIntensity: out.gravelIntensity
        }
      );

      if (this.config.isOnline && this.config.onSendTelemetry && performance.now() - this.lastTelemetryAt > 70) {
        this.lastTelemetryAt = performance.now();
        this.config.onSendTelemetry({
          s: out.s,
          progressS: this.raceProgressS,
          d: out.d,
          h: out.h,
          speed: out.speedMs,
          yaw: -out.headingSlipRad,
          pitch: out.bodyPitch,
          roll: out.bodyRoll,
          nitro: out.isNitro,
          boost: out.isBoosting,
          finished: this.phase === 'finished',
          finishTimeMs: this.finishTimeMs
        });
      }
    }

    this.tireMarks.update(simDt);
    this.vfx.update(simDt);
    this.track.updateDecor(this.time, simDt);
    this.updateCamera(rawDtSec, false, this.lastPhysOut?.speedMs ?? 0);
    this.atmosphere.update(this.camera.position, this.time);

    // Update 3D GPU rain streaks slanted by car velocity (auto-hidden inside tunnels & clear weather)
    const carSpeedMs = this.stageCameraLock ? 0 : (this.lastPhysOut?.speedMs ?? 0);
    this.scratchCarFwd.set(0, 0, -1).applyQuaternion(this.playerRig.root.quaternion);
    this.scratchCarVel.copy(this.scratchCarFwd).multiplyScalar(carSpeedMs);
    this.rainSystem.update(
      rawDtSec,
      this.camera.position,
      this.scratchCarVel,
      this.weather === 'rain' && !this.inTunnel ? this.quality.rainDensityScale : 0
    );

    this.updateRivalLabels();

    // Render live Planar Road Reflection pass whenever wet asphalt / puddles are visible!
    this.planarReflector.updateEnvironmentState(
      this.roadWetness,
      this.weather === 'rain' && !this.inTunnel ? 1.0 : 0.0,
      this.time
    );
    if (this.roadWetness > 0.015 && this.quality.planarReflectionScale > 0 && !this.inTunnel) {
      const reflSmp = this.track.sampleAt(this.currPose.s + 14);
      this.planarReflector.render(
        this.renderer,
        this.scene,
        this.camera,
        reflSmp.pos,
        reflSmp.up,
        this.track.roadMeshes
      );
    }

    // Update controlled high-speed peripheral velocity motion blur & cinematic color grading
    this.post.setMotionState?.(
      this.stageCameraLock ? 0 : (this.lastPhysOut?.speedKmh ?? 0),
      (this.lastPhysOut?.yawRateDegS ?? 0) * (Math.PI / 180),
      this.timeOfDay,
      this.weather,
      this.reduceMotion
    );

    this.post.render();
    const perfSnap = this.perfMon.recordFrame(rawDtMs, this.renderer);

    // Dynamic resolution scaling safety floor when frame-times exceed budget on mobile/integrated GPUs
    if (perfSnap.dynamicResScale < 0.995) {
      const w = this.container.clientWidth || window.innerWidth;
      const h = this.container.clientHeight || window.innerHeight;
      const targetPr = Math.min(window.devicePixelRatio || 1, this.quality.pixelRatioCap) * perfSnap.dynamicResScale;
      if (Math.abs(this.renderer.getPixelRatio() - targetPr) > 0.06) {
        this.renderer.setPixelRatio(targetPr);
        this.renderer.setSize(w, h);
      }
    }

    if (ts - this.lastHudAt > 45 && this.lastPhysOut) {
      this.lastHudAt = ts;
      const o = this.lastPhysOut;
      const countdownNum = Math.max(0, Math.ceil((this.startAtMs - Date.now()) / 1000));
      const curFrame = this.track.queryTrack(o.s, o.d);
      const hudProgressS = this.mode === 'freeroam' ? o.s : Math.max(0, this.raceProgressS);

      this.config.onHUD({
        mode: this.mode,
        timeOfDay: this.timeOfDay,
        weather: this.weather,
        phase: this.phase,
        countdownNum,
        lightsLit: this.lastLightsLit,
        launchRpmNorm: this.launchRpmNorm,
        launchInSweetSpot: this.launchInSweetSpot,
        launchOverRev: this.launchOverRev,
        launchResult: this.launchResult,
        launchBannerActive: this.launchBannerTimer > 0 && this.launchResult !== 'none',
        speedKmh: Math.round(o.speedKmh),
        gear: o.gear,
        gearLabel: this.phase === 'countdown' ? 'N' : o.gearLabel,
        rpm: Math.round(o.rpm),
        rpmNorm: this.phase === 'countdown' ? this.launchRpmNorm : o.rpmNorm,
        turboBoost: o.turboBoost,
        nitroPct: (o.nitro / o.nitroCap) * 100,
        absActive: o.absActive,
        tcsActive: o.tcsActive,
        escActive: o.escActive,
        driftAngleDeg: Math.round(Math.abs(o.driftAngleDeg)),
        inTunnel: this.inTunnel,
        position: this.getCurrentPosition(),
        totalRacers: this.rivals.length + 1,
        currentLap: this.currentLap,
        totalLaps: this.totalLaps,
        distanceLeftM: Math.max(0, Math.round(this.finishS - hudProgressS)),
        progressPct: Math.max(0, Math.min(100, (hudProgressS / this.finishS) * 100)),
        elapsedMs: this.raceElapsedMs,
        skillScore: this.skillScore,
        skillMult: this.skillMult,
        skillLabel: this.skillLabel,
        skillActive: this.skillScore > 0 && this.skillTimer > 0,
        totalSkillBanked: this.totalSkillBanked,
        maxMultiplier: this.maxMultiplier,
        isDrafting: this.drafting,
        isDrifting: o.isDrifting,
        isReversing: o.isReversing,
        isAirborne: o.isAirborne,
        isBoosting: o.isBoosting,
        isLooping: curFrame.isLoop,
        surface: curFrame.surface,
        cameraMode: this.cameraMode,
        handlingMode: this.handlingMode,
        feelProfile: this.feelProfile,
        virtualWheelDeg: this.lastInputFrame.virtualWheelDeg,
        activeTireMarks: this.tireMarks.getActiveCount(),
        activeParticles: this.vfx.getActiveCount(),
        worldEventBanner: this.worldEventBanner,
        worldEventActive: this.worldEventTimer > 0 && this.worldEventBanner.length > 0,
        driftZoneActive: this.driftZoneActive,
        driftZoneScore: Math.round(this.driftZoneScore),
        lastSpeedTrapKmh: this.lastSpeedTrapKmh,
        perf: perfSnap,
        rivals: this.rivals.map((r) => ({
          id: r.id,
          name: r.name,
          s: r.progressS,
          isOnline: r.isOnline,
          finished: r.finished,
          finishTimeMs: r.finishTimeMs
        }))
      });
    }
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('resize', this.onResize);
    this.inputMgr.dispose();
    this.telemetryOverlay.dispose();
    this.drivingLineMesh.dispose(this.scene);
    this.audio.updateEngine(0, 0, false, false, false, 0, false);

    this.headlightBeamL.dispose();
    this.headlightBeamR.dispose();
    this.playerRig.dispose();
    for (const r of this.rivals) {
      r.rig.dispose();
      r.labelEl.remove();
    }
    for (const tr of this.ambientTraffic) {
      tr.beamL.dispose();
      tr.beamR.dispose();
      tr.rig.dispose();
    }
    this.planarReflector.dispose();
    this.rainSystem.dispose();
    this.tireMarks.dispose();
    this.vfx.dispose();
    this.track.dispose();
    this.post.dispose();
    const disposedSet = new Set<THREE.Texture>();
    for (const tex of this.envMapCache.values()) {
      tex.dispose();
      disposedSet.add(tex);
    }
    this.envMapCache.clear();
    if (!disposedSet.has(this.envMap)) {
      this.envMap.dispose();
    }
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelsLayer.innerHTML = '';

    delete (window as unknown as { __APEX_QA__?: unknown }).__APEX_QA__;
  }
}
