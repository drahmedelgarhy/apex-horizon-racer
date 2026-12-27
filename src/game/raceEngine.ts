import * as THREE from 'three';
import { GameAudio } from './audio';
import { buildCarMesh, type BuiltCarRig } from './carMesh';
import {
  computeCarStats,
  createAICarForPI,
  getTrackDef,
  type CarBuild,
  type TrackId
} from './catalog';
import {
  configureRendererColor,
  configureSunShadow,
  createDaytimeEnvMap,
  createPostPipeline,
  setupAtmosphere
} from './pbrMaterials';
import {
  getQualityConfig,
  PerformanceMonitor,
  type PerformanceSnapshot,
  type QualityConfig
} from './quality';
import { TireMarksSystem, type SurfaceType } from './tireMarks';
import { buildTrack, type BuiltTrack } from './trackBuilder';
import { VehiclePhysics, type VehicleStepOutput } from './vehiclePhysics';
import { DrivingVFX } from './vfx';

export type CameraMode = 'chase' | 'close' | 'hood' | 'cockpit';

export const CAMERA_MODE_LABELS: Record<CameraMode, string> = {
  chase: 'خلفية',
  close: 'قريبة',
  hood: 'الكبوت',
  cockpit: 'المقصورة'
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
}

export interface PeerTelemetry {
  uid: string;
  s: number;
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
  driftAngleDeg: number;
  inTunnel: boolean;
  position: number;
  totalRacers: number;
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
  activeTireMarks: number;
  activeParticles: number;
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
  pi: number;
  tier: string;
  carBuild: CarBuild;
  rig: BuiltCarRig;
  s: number;
  d: number;
  h: number;
  speed: number;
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

export interface RaceStartConfig {
  trackId: TrackId;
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
  onSendTelemetry?: (tel: Omit<PeerTelemetry, 'uid'>) => void;
}

const CAMERA_ORDER: CameraMode[] = ['chase', 'close', 'hood', 'cockpit'];
const FIXED_DT = 1 / 120; // 120Hz deterministic physics step
const MAX_SUBSTEPS_PER_FRAME = 8; // Up to 66ms/frame real-time parity without slow-mo or spiral-of-death
const COUNTDOWN_TOTAL_MS = 3400;

export class RaceEngine {
  private container: HTMLElement;
  private labelsLayer: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private sun: THREE.DirectionalLight;
  private envMap: THREE.Texture;
  private atmosphere: ReturnType<typeof setupAtmosphere>;
  private post: ReturnType<typeof createPostPipeline>;
  private track: BuiltTrack;
  private playerRig: BuiltCarRig;
  private physics: VehiclePhysics;
  private tireMarks: TireMarksSystem;
  private vfx: DrivingVFX;
  private perfMon: PerformanceMonitor;
  private quality: QualityConfig;
  private rivals: RivalActor[] = [];
  private audio: GameAudio;
  private config: RaceStartConfig;
  private rafId = 0;
  private lastTs = 0;
  private accumulator = 0;
  private disposed = false;
  private cameraMode: CameraMode = 'chase';
  private camBlendTimer = 0;
  private time = 0;
  private finishS = 3600;

  // Race, Launch Control & Finish Slow-Mo state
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

  // Interpolation states (prev -> curr) for silky 60/120Hz motion
  private prevPose = { s: 28, d: 0, h: 0, yaw: 0 };
  private currPose = { s: 28, d: 0, h: 0, yaw: 0 };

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
  private camInitialized = false;

  constructor(container: HTMLElement, labelsLayer: HTMLElement, audio: GameAudio, config: RaceStartConfig) {
    this.container = container;
    this.labelsLayer = labelsLayer;
    this.audio = audio;
    this.config = config;
    this.quality = config.quality || getQualityConfig('balanced');
    this.stats = computeCarStats(config.playerCar);
    this.perfMon = new PerformanceMonitor(this.quality.preset);
    this.labelsLayer.innerHTML = '';

    const trackDef = getTrackDef(config.trackId);
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.quality.antialias,
      powerPreference: 'high-performance'
    });
    this.renderer.setSize(width, height);
    configureRendererColor(this.renderer, this.quality);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    // Technique 07: Photographic sunlit mountain-coast HDR PMREM reflections
    const sunDir = new THREE.Vector3(0.42, 0.56, -0.71).normalize();
    this.envMap = createDaytimeEnvMap(this.renderer, {
      skyTop: trackDef.skyTop,
      skyHorizon: trackDef.skyHorizon,
      groundColor: trackDef.terrainColor,
      sunDir,
      size: this.quality.envMapSize
    });
    this.scene.environment = this.envMap;

    this.camera = new THREE.PerspectiveCamera(62, width / height, 0.16, this.quality.drawDistance + 950);

    // Technique 10: Atmospheric Rayleigh/Mie sky dome + volumetric mountain horizon haze
    const sunPos = sunDir.clone().multiplyScalar(1400);
    this.atmosphere = setupAtmosphere(this.scene, {
      skyTop: trackDef.skyTop,
      skyHorizon: trackDef.skyHorizon,
      fogColor: trackDef.fogColor,
      sunPos,
      quality: this.quality
    });

    // Natural sunlit lighting balance
    const hemi = new THREE.HemisphereLight(0xdbeafe, trackDef.terrainColor, 0.96);
    this.scene.add(hemi);

    // Technique 05: Soft Directional Shadows tracking player vehicle
    this.sun = new THREE.DirectionalLight(0xfff5e0, 2.38);
    configureSunShadow(this.sun, this.quality, 46);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    // Build continuous realistic highway track & scenery (exact length sync!)
    this.track = buildTrack(config.trackId, this.quality);
    this.finishS = this.track.finishS;
    this.scene.add(this.track.group);

    // Pooled dynamic Tire Marks & Driving VFX systems
    this.tireMarks = new TireMarksSystem(this.scene, this.quality.maxTireMarkSegments);
    this.vfx = new DrivingVFX(this.scene, this.quality.maxParticles);

    // Grid slot & physics initialization (start near s=28 so full 3.6/3.8/3.5 km distance is accurate)
    const laneOffsets = [-4.2, 0, 4.2, -4.2, 0, 4.2];
    const slot = config.playerSlot % 6;
    const startS = 28 - Math.floor(slot / 3) * 11;
    const startD = laneOffsets[slot];

    this.prevPose = { s: startS, d: startD, h: 0, yaw: 0 };
    this.currPose = { s: startS, d: startD, h: 0, yaw: 0 };

    this.physics = new VehiclePhysics(config.playerCar, startS, startD, this.track.totalLength);

    this.playerRig = buildCarMesh(config.playerCar, {
      fresnelEnabled: this.quality.fresnelRim,
      contactAO: this.quality.contactAO,
      detailLevel: 'high'
    });
    this.scene.add(this.playerRig.root);

    // Spawn online human peers & AI rivals ('low' LOD + reduced shadow casters for mobile FPS)
    for (const peer of config.onlinePeers) {
      const carBuild =
        peer.carSnapshot && peer.carSnapshot.chassis
          ? { ...peer.carSnapshot, id: peer.uid, pi: peer.pi, tier: peer.tier as CarBuild['tier'] }
          : createAICarForPI(peer.pi, peer.slot * 31);
      this.spawnRival(peer.uid, peer.displayName, true, peer.pi, peer.tier, carBuild, peer.slot);
    }

    for (const ai of config.aiSpecs) {
      const carBuild = createAICarForPI(ai.pi, ai.seed);
      this.spawnRival(ai.id, ai.displayName, false, ai.pi, ai.tier, carBuild, ai.slot);
    }

    // Technique 11 & 12: Post-processing pipeline (subtle selective UnrealBloom + ACES OutputPass)
    this.post = createPostPipeline(this.renderer, this.scene, this.camera, this.quality);

    this.countdownStartedAtMs = Date.now();
    this.startAtMs = config.startAtMs || this.countdownStartedAtMs + COUNTDOWN_TOTAL_MS;
    this.audio.unlock();

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);

    // Initial placement + shader pre-compilation (zero first-corner shader stutter!)
    this.positionCarOnTrack(this.playerRig.root, startS, startD, 0, 0, 0, 0);
    for (const r of this.rivals) {
      this.positionCarOnTrack(r.rig.root, r.s, r.d, r.h, r.yaw, r.pitch, r.roll);
    }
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

  private exposeQAHook(): void {
    (window as unknown as { __APEX_QA__?: Record<string, unknown> }).__APEX_QA__ = {
      setCamera: (mode: CameraMode) => {
        if (CAMERA_ORDER.includes(mode)) {
          this.cameraMode = mode;
          this.camBlendTimer = 0;
        }
      },
      setQuality: (preset: QualityConfig['preset']) => {
        this.setQuality(getQualityConfig(preset));
      },
      skipCountdown: () => {
        this.startAtMs = Date.now() - 10;
      },
      getState: () => ({
        phase: this.phase,
        cameraMode: this.cameraMode,
        quality: this.quality.preset,
        finishS: this.finishS,
        lightsLit: this.lastLightsLit,
        launchResult: this.launchResult,
        inTunnel: this.inTunnel,
        tireMarksCount: this.tireMarks.getActiveCount(),
        vfxParticlesCount: this.vfx.getActiveCount(),
        physics: this.lastPhysOut
          ? {
              s: Number(this.lastPhysOut.s.toFixed(2)),
              d: Number(this.lastPhysOut.d.toFixed(2)),
              h: Number(this.lastPhysOut.h.toFixed(2)),
              speedKmh: Math.round(this.lastPhysOut.speedKmh),
              gear: this.lastPhysOut.gearLabel,
              rpm: Math.round(this.lastPhysOut.rpm),
              turboBoost: Number(this.lastPhysOut.turboBoost.toFixed(2)),
              driftAngleDeg: Number(this.lastPhysOut.driftAngleDeg.toFixed(1)),
              absActive: this.lastPhysOut.absActive,
              tcsActive: this.lastPhysOut.tcsActive,
              brakeTemps: this.lastPhysOut.brakeTemps.map((t) => Number(t.toFixed(2))),
              steeringWheelAngle: Number(this.lastPhysOut.steeringWheelAngle.toFixed(3)),
              isDrifting: this.lastPhysOut.isDrifting,
              isBraking: this.lastPhysOut.isBraking,
              isReversing: this.lastPhysOut.isReversing,
              isAirborne: this.lastPhysOut.isAirborne,
              bodyPitch: Number(this.lastPhysOut.bodyPitch.toFixed(4)),
              bodyRoll: Number(this.lastPhysOut.bodyRoll.toFixed(4)),
              bodyHeave: Number(this.lastPhysOut.bodyHeave.toFixed(4)),
              wheelCompressions: this.lastPhysOut.wheels.map((w) => Number(w.compression.toFixed(4))),
              wheelMarks: this.lastPhysOut.wheels.map((w) => Number(w.markIntensity.toFixed(2))),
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
    slot: number
  ): void {
    const laneOffsets = [-4.2, 0, 4.2, -4.2, 0, 4.2];
    const startS = 28 - Math.floor(slot / 3) * 11;
    const startD = laneOffsets[slot % 6];
    const rig = buildCarMesh(carBuild, {
      fresnelEnabled: this.quality.fresnelRim,
      contactAO: this.quality.contactAO,
      detailLevel: 'low'
    });
    // Mobile/WebGL shadow-pass optimization: rivals cast shadows via primary sculpted body & tires only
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
    labelEl.className = `rival-tag ${isOnline ? 'online' : 'ai'}`;
    labelEl.textContent = `${isOnline ? 'LIVE' : 'AI'} · ${name} (${tier}${pi})`;
    labelEl.style.display = 'none';
    this.labelsLayer.appendChild(labelEl);

    const aiStats = computeCarStats(carBuild);
    this.rivals.push({
      id,
      name,
      isOnline,
      pi,
      tier,
      carBuild,
      rig,
      s: startS,
      d: startD,
      h: 0,
      speed: 0,
      targetSpeed: aiStats.physTopSpeedMs * (0.85 + (slot % 3) * 0.045),
      laneTarget: startD,
      laneTimer: 1.5 + Math.random() * 2,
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

  public setQuality(q: QualityConfig): void {
    this.quality = q;
    this.perfMon.setPreset(q.preset);
    configureSunShadow(this.sun, q, 46);
    this.post.setQuality(q);
    this.tireMarks.setMaxSegments(q.maxTireMarkSegments);
    this.camera.far = q.drawDistance + 950;
    this.camera.updateProjectionMatrix();
  }

  public setTouchControl(control: keyof RaceEngine['touchState'], active: boolean): void {
    this.touchState[control] = active;
  }

  public applyPeerTelemetry(tel: PeerTelemetry): void {
    const rival = this.rivals.find((r) => r.id === tel.uid);
    if (!rival) return;
    rival.s = tel.s;
    rival.d = tel.d;
    rival.h = Math.max(0, tel.h);
    rival.speed = tel.speed;
    rival.yaw = tel.yaw;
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

  private onKeyDown = (e: KeyboardEvent) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    if (e.code === 'KeyC') {
      this.toggleCamera();
      return;
    }
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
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

  private readControls() {
    let throttle = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    let brake = this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.touchState.brake ? 1 : 0;
    let left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.touchState.left;
    let right = this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.touchState.right;
    let nitro = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchState.nitro;
    let handbrake = this.keys.has('Space') || this.touchState.drift;
    let steer = (right ? 1 : 0) - (left ? 1 : 0);

    const isTouch = window.matchMedia('(pointer: coarse)').matches;
    if (isTouch && this.touchState.gas && brake === 0 && this.phase === 'racing') {
      throttle = 1;
    }

    // Steering Wheel / Gamepad support (Logitech G29/G923, Xbox/PS controllers)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads.find((p) => p && p.connected);
    if (gp) {
      const ax = gp.axes[0] || 0;
      if (Math.abs(ax) > 0.06) steer = THREE.MathUtils.clamp(ax, -1, 1);
      if (gp.buttons[7]?.value > 0.08) throttle = Math.max(throttle, gp.buttons[7].value);
      if (gp.buttons[6]?.value > 0.08) brake = Math.max(brake, gp.buttons[6].value);
      if (gp.buttons[0]?.pressed) nitro = true;
      if (gp.buttons[1]?.pressed || gp.buttons[4]?.pressed) handbrake = true;
    }

    return { throttle, brake, steer, nitro, handbrake };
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

    // Check drafting behind rivals
    this.drafting = false;
    for (const r of this.rivals) {
      const ds = r.s - prevS;
      if (ds > 7 && ds < 36 && Math.abs(r.d - prevD) < 3.4) {
        this.drafting = true;
        break;
      }
    }

    // Step authoritative 120Hz vehicle physics (slow down gently during post-finish coast)
    const driveInput =
      this.phase === 'finished'
        ? { throttle: 0, brake: 0.35, steer: 0, handbrake: false, nitro: false }
        : ctrl;
    const out = this.physics.step(
      fixedDt,
      driveInput,
      canDrive,
      this.drafting,
      (s, d) => this.track.queryTrack(s, d)
    );
    this.lastPhysOut = out;

    this.currPose.s = out.s;
    this.currPose.d = out.d;
    this.currPose.h = Math.max(0, out.h);
    this.currPose.yaw = -out.headingSlipRad;

    // Audio & event triggers
    if (out.justHitBoost) {
      this.audio.playBoost();
      this.addSkill('BOOST SURGE', 350, 0.2);
    }
    if (out.justShiftedUp) {
      this.audio.playShiftPop();
      if (out.turboBoost > 0.45) {
        this.audio.playBlowOffValve(out.turboBoost);
      }
    }
    if (out.justShiftedDown) {
      this.audio.playDownshiftBlip();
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
    }

    // Track surface query & off-road clean-racing guard
    const curFrame = this.track.queryTrack(out.s, out.d);
    this.inTunnel = Boolean(curFrame.inTunnel);
    const onDirtRoad = curFrame.surface === 'dirt' || out.wheels.some((w) => w.surface === 'dirt');

    if (out.impactIntensity > 0.08 && !out.isAirborne) {
      this.shakeIntensity = Math.max(this.shakeIntensity, out.impactIntensity * 0.42);
      this.audio.playImpact(out.impactIntensity);
      this.cleanTimer = 0;
      this.scratchSparkPos
        .copy(curFrame.pos)
        .addScaledVector(curFrame.right, out.d + out.impactSide * 1.05)
        .addScaledVector(curFrame.up, 0.55);
      this.scratchSparkNorm.copy(curFrame.right).multiplyScalar(-out.impactSide);
      this.vfx.emitCollisionSparks(this.scratchSparkPos, this.scratchSparkNorm, out.impactIntensity);
    } else if (canDrive) {
      // Only award Clean Racing while strictly ON paved asphalt (NOT off-road on dirt/gravel!)
      if (onDirtRoad) {
        this.cleanTimer = 0;
      } else if (out.speedKmh > 65) {
        this.cleanTimer += fixedDt;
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
      if (out.isDrifting && out.speedKmh > 65 && Math.abs(out.driftAngleDeg) > 10 && Math.random() < fixedDt * 2.1) {
        this.addSkill('DRIFT KING', 280, 0.25);
      }
      if (this.cleanTimer > 7.5 && !onDirtRoad) {
        this.cleanTimer = 0;
        this.addSkill('CLEAN RACING', 500, 0.3);
      }
      for (const r of this.rivals) {
        if (!this.passedSet.has(r.id) && prevS < r.s && out.s >= r.s) {
          this.passedSet.add(r.id);
          this.addSkill('GREAT PASS', 300, 0.3);
          this.audio.playSkillChime();
        }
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

    // Update AI rivals smoothly on continuous highway + elastic car-to-car contact
    this.rivalBumpCooldown = Math.max(0, this.rivalBumpCooldown - fixedDt);
    for (const r of this.rivals) {
      if (!r.isOnline) {
        if (this.phase === 'racing' || this.phase === 'finished') {
          r.laneTimer -= fixedDt;
          if (r.laneTimer <= 0) {
            r.laneTimer = 2.2 + Math.random() * 2.5;
            r.laneTarget = (Math.random() - 0.5) * 9.0;
          }
          const rsmp = this.track.sampleAt(r.s);
          const gap = out.s - r.s;
          const rubber = THREE.MathUtils.clamp(gap * 0.08, -10, 12);
          const curveSlow = Math.max(0.76, 1 - Math.abs(rsmp.curvature) * 18);
          const goal = Math.min((r.targetSpeed + rubber) * curveSlow + (rsmp.isBoost ? 18 : 0), 104);
          r.speed += (goal - r.speed) * Math.min(1, fixedDt * 1.45);
          r.s = Math.min(this.track.totalLength - 18, r.s + r.speed * fixedDt);
          const prevRD = r.d;
          r.d += (r.laneTarget - r.d) * Math.min(1, fixedDt * 2.0);
          r.yaw = THREE.MathUtils.clamp(-(r.d - prevRD) / Math.max(0.05, r.speed * fixedDt) * 0.6, -0.22, 0.22);
          r.h = 0;
          r.boost = rsmp.isBoost;
          r.nitro = Math.random() < 0.006 ? !r.nitro : r.nitro;
          if (!r.finished && r.s >= this.finishS) {
            r.finished = true;
            r.finishTimeMs = this.raceElapsedMs;
          }
        }
      }

      // Elastic car-to-car contact response
      if (
        canDrive &&
        this.rivalBumpCooldown <= 0 &&
        Math.abs(r.s - out.s) < 4.4 &&
        Math.abs(r.d - out.d) < 2.2 &&
        Math.abs(r.h - out.h) < 1.8
      ) {
        const pushSign = out.d >= r.d ? 1 : -1;
        this.physics.applyRivalBump(pushSign * 3.8, 0.92);
        this.rivalBumpCooldown = 0.45;
        this.shakeIntensity = Math.max(this.shakeIntensity, 0.38);
        this.audio.playImpact(0.75);
        this.scratchSparkPos.copy(this.playerRig.root.position).lerp(r.rig.root.position, 0.5);
        this.scratchSparkPos.y += 0.65;
        this.scratchSparkNorm.copy(curFrame.right).multiplyScalar(pushSign);
        this.vfx.emitCollisionSparks(this.scratchSparkPos, this.scratchSparkNorm, 0.75);
      }

      r.rig.spinWheels(r.speed * fixedDt, 0);
    }

    // Finish line detection -> 1.35s cinematic Slow-Mo Finish Flyby before results modal!
    if (canDrive && out.s >= this.finishS && !this.finishNotified) {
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

  private getCurrentPosition(): number {
    const myS = this.lastPhysOut?.s ?? 0;
    let pos = 1;
    for (const r of this.rivals) {
      if (r.s > myS) pos++;
    }
    return pos;
  }

  private buildFinishSummary(): RaceFinishSummary {
    const pos = this.getCurrentPosition();
    const totalRacers = this.rivals.length + 1;
    const baseReward = [6500, 4800, 3600, 2600, 2000, 1500][pos - 1] || 1500;
    const skillBonus = Math.min(8000, Math.round(this.totalSkillBanked * 0.14));
    const onlineBonus = this.config.isOnline ? 1500 : 0;
    const creditsEarned = baseReward + skillBonus + onlineBonus;
    const xpEarned = Math.min(
      4800,
      Math.round((7 - pos) * 140 + this.totalSkillBanked * 0.03 + (this.config.isOnline ? 180 : 0))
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
          : Math.round(((this.finishS - r.s) / Math.max(20, r.speed || 55)) * 1000);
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
      standings
    };
  }

  private updateCamera(dt: number, instant = false, speedMs = 0): void {
    const s = this.currPose.s;
    const smp = this.track.sampleAt(s);
    const carPos = this.playerRig.root.position;
    const carQuat = this.playerRig.root.quaternion;
    const isAirborne = this.lastPhysOut?.isAirborne ?? false;
    const isBoosting = this.lastPhysOut?.isBoosting ?? false;

    // Extract actual car world basis vectors (crucial so cockpit/hood & chase align with true car heading!)
    this.scratchCarRight.set(1, 0, 0).applyQuaternion(carQuat).normalize();
    this.scratchCarUp.set(0, 1, 0).applyQuaternion(carQuat).normalize();
    this.scratchCarFwd.set(0, 0, -1).applyQuaternion(carQuat).normalize();

    // 1) Cinematic Grid Flyover during first 1.5s of countdown!
    if (this.phase === 'countdown') {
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

    // 2) Cinematic Finish Line Slow-Mo Orbit!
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

    // 3) Live Driving Cameras (Cockpit / Hood strictly car-aligned; Chase/Close drift-aware & anti-occluded!)
    let distBack = 0;
    if (this.cameraMode === 'cockpit') {
      this.scratchCamOffset.set(-0.26, 0.98, 0.14).applyQuaternion(carQuat);
      this.camDesiredPos.copy(carPos).add(this.scratchCamOffset);
      this.camDesiredLook
        .copy(this.camDesiredPos)
        .addScaledVector(this.scratchCarFwd, 40)
        .addScaledVector(this.scratchCarUp, -0.06);
    } else if (this.cameraMode === 'hood') {
      this.scratchCamOffset.set(0, 1.18, -0.58).applyQuaternion(carQuat);
      this.camDesiredPos.copy(carPos).add(this.scratchCamOffset);
      this.camDesiredLook
        .copy(this.camDesiredPos)
        .addScaledVector(this.scratchCarFwd, 45)
        .addScaledVector(this.scratchCarUp, -0.10);
    } else {
      const isClose = this.cameraMode === 'close';
      const boostPull = this.lastPhysOut?.isNitro ? 1.05 : isBoosting ? 0.8 : 0;
      distBack = (isClose ? 5.9 : 8.2) + Math.min(isClose ? 1.4 : 2.3, speedMs * 0.02) + boostPull;
      const lift = (isClose ? 1.98 : 2.85) + (isAirborne ? 0.4 : 0);

      // Blend 65% road direction + 35% true car heading so drifts look dramatic yet road ahead stays clear!
      const followDir = this.scratchNegTan
        .copy(smp.tangent)
        .multiplyScalar(0.65)
        .addScaledVector(this.scratchCarFwd, 0.35)
        .normalize();

      this.camDesiredPos
        .copy(carPos)
        .addScaledVector(followDir, -distBack)
        .addScaledVector(smp.up, lift);
      this.camDesiredLook
        .copy(carPos)
        .addScaledVector(followDir, 18)
        .addScaledVector(smp.up, isClose ? 1.0 : 1.12);

      // ANTI-OCCLUSION: Check track corridor & elevation AT THE CAMERA'S OWN ARC POSITION (s - distBack)!
      const camSmp = this.track.sampleAt(Math.max(0, s - distBack));
      const offsetAtCam = this.scratchCamOffset.copy(this.camDesiredPos).sub(camSmp.pos);
      const latDist = offsetAtCam.dot(camSmp.right);
      const maxCamLat = camSmp.width * 0.5 + 2.6;
      if (Math.abs(latDist) > maxCamLat) {
        this.camDesiredPos.addScaledVector(camSmp.right, Math.sign(latDist) * maxCamLat - latDist);
      }
      // Strictly keep camera above road surface behind crests & below tunnel ceiling inside canyon galleries
      const upDist = offsetAtCam.dot(camSmp.up);
      const minUp = 1.45;
      const maxUp = camSmp.inTunnel ? 5.6 : 18.0;
      if (upDist < minUp) {
        this.camDesiredPos.addScaledVector(camSmp.up, minUp - upDist);
      } else if (upDist > maxUp) {
        this.camDesiredPos.addScaledVector(camSmp.up, maxUp - upDist);
      }
    }

    // Smooth camera switch transition (0.24s) vs locked crisp Cockpit/Hood tracking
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
      const followRate = this.camBlendTimer > 0 ? 14 : 10.5;
      const t = 1 - Math.exp(-followRate * dt);
      this.camSmoothPos.lerp(this.camDesiredPos, t);
      this.camSmoothLook.lerp(this.camDesiredLook, t);
    }

    // Damped collision/landing camera shake + subtle high-speed engine micro-rumble
    this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 2.1);
    this.camera.position.copy(this.camSmoothPos);
    if (this.shakeIntensity > 0.01) {
      const mag = this.shakeIntensity * 0.22;
      this.camera.position.x += Math.sin(this.time * 58) * mag;
      this.camera.position.y += Math.cos(this.time * 67) * mag * 0.8;
    }

    const targetUp = isInterior ? this.scratchCarUp : smp.up;
    this.camera.up.lerp(targetUp, instant ? 1 : Math.min(1, dt * 10));
    this.camera.lookAt(this.camSmoothLook);

    const baseFov = this.cameraMode === 'cockpit' ? 68 : this.cameraMode === 'close' ? 63 : 59;
    const boostFov = (this.lastPhysOut?.isNitro ? 5.5 : 0) + (isBoosting ? 4.5 : 0);
    const targetFov = baseFov + Math.min(17, (speedMs / 95) * 16) + boostFov;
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

      // Strict viewport culling — NEVER leave DOM labels lingering off-screen!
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
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const rawDtMs = ts - this.lastTs;
    this.lastTs = ts;
    // Allow up to 66ms per frame so slow machines stay real-time instead of sluggish slow-motion!
    const rawDtSec = Math.min(0.066, Math.max(0.001, rawDtMs / 1000));
    const timeScale = this.phase === 'finished' && this.finishSlowMoTimer > 0 ? 0.35 : 1.0;
    const simDt = rawDtSec * timeScale;
    this.time += simDt;

    const ctrl = this.readControls();

    // 120Hz Fixed-Timestep Accumulator (deterministic physics regardless of monitor 30/60/120Hz!)
    this.accumulator += simDt;
    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS_PER_FRAME) {
      this.stepFixedPhysics(FIXED_DT, ctrl);
      this.accumulator -= FIXED_DT;
      steps++;
    }
    if (steps === MAX_SUBSTEPS_PER_FRAME && this.accumulator > FIXED_DT) {
      this.accumulator = FIXED_DT * 0.5;
    }

    // Smoothly interpolate visual car pose between previous & current physics step
    const alpha = THREE.MathUtils.clamp(this.accumulator / FIXED_DT, 0, 1);
    const out = this.lastPhysOut;
    if (out) {
      const visS = THREE.MathUtils.lerp(this.prevPose.s, this.currPose.s, alpha);
      const visD = THREE.MathUtils.lerp(this.prevPose.d, this.currPose.d, alpha);
      const visH = THREE.MathUtils.lerp(this.prevPose.h, this.currPose.h, alpha);
      const visYaw = THREE.MathUtils.lerp(this.prevPose.yaw, this.currPose.yaw, alpha);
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

      // Update thermal glowing brake rotors, exhaust flames, and live animated cockpit!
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

      // Place rival cars & update rival exhausts
      for (const r of this.rivals) {
        this.positionCarOnTrack(r.rig.root, r.s, r.d, r.h, r.yaw, r.pitch, r.roll);
        const closeEnough = Math.abs(r.s - visS) < 95;
        r.rig.setExhaustState(closeEnough && this.phase === 'racing', closeEnough && r.nitro, closeEnough && r.boost, false, this.time, false);
      }

      // Track sun shadows smoothly with player car
      const carWorld = this.playerRig.root.position;
      this.sun.position.set(carWorld.x + 48, carWorld.y + 84, carWorld.z - 52);
      this.sun.target.position.copy(carWorld);

      // Update multi-layer engine, tire screech, dirt/wet surface & canyon/tunnel audio
      let peakSlip = 0;
      let onDirt = false;
      let onWet = false;
      for (let i = 0; i < 4; i++) {
        const w = out.wheels[i];
        const slipMag = Math.max(Math.abs(w.slipRatio), Math.abs(w.lateralSlip), w.markIntensity);
        if (slipMag > peakSlip) peakSlip = slipMag;
        if (w.surface === 'dirt') onDirt = true;
        if (w.surface === 'wet_asphalt') onWet = true;
      }

      this.audio.updateEngine(
        out.speedKmh,
        this.phase === 'countdown' ? this.launchRpmNorm : out.rpmNorm,
        ctrl.throttle > 0.1,
        out.isNitro || out.isBoosting,
        this.phase === 'countdown' || this.phase === 'racing',
        peakSlip,
        onDirt,
        {
          gear: out.gear,
          turboBoost: out.turboBoost,
          isWet: onWet,
          inTunnel: this.inTunnel,
          redlineLimiter: this.phase === 'countdown' && this.launchOverRev,
          throttleLevel: ctrl.throttle
        }
      );

      // Online telemetry ~14Hz
      if (this.config.isOnline && this.config.onSendTelemetry && performance.now() - this.lastTelemetryAt > 70) {
        this.lastTelemetryAt = performance.now();
        this.config.onSendTelemetry({
          s: out.s,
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
    this.updateRivalLabels();

    this.post.render();
    const perfSnap = this.perfMon.recordFrame(rawDtMs, this.renderer);

    if (ts - this.lastHudAt > 45 && this.lastPhysOut) {
      this.lastHudAt = ts;
      const o = this.lastPhysOut;
      const countdownNum = Math.max(0, Math.ceil((this.startAtMs - Date.now()) / 1000));
      const curFrame = this.track.queryTrack(o.s, o.d);

      this.config.onHUD({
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
        driftAngleDeg: Math.round(Math.abs(o.driftAngleDeg)),
        inTunnel: this.inTunnel,
        position: this.getCurrentPosition(),
        totalRacers: this.rivals.length + 1,
        distanceLeftM: Math.max(0, Math.round(this.finishS - o.s)),
        progressPct: Math.min(100, (o.s / this.finishS) * 100),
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
        activeTireMarks: this.tireMarks.getActiveCount(),
        activeParticles: this.vfx.getActiveCount(),
        perf: perfSnap,
        rivals: this.rivals.map((r) => ({
          id: r.id,
          name: r.name,
          s: r.s,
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
    this.audio.updateEngine(0, 0, false, false, false, 0, false);

    this.playerRig.dispose();
    for (const r of this.rivals) {
      r.rig.dispose();
      r.labelEl.remove();
    }
    this.tireMarks.dispose();
    this.vfx.dispose();
    this.track.dispose();
    this.post.dispose();
    this.envMap.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelsLayer.innerHTML = '';

    delete (window as unknown as { __APEX_QA__?: unknown }).__APEX_QA__;
  }
}
