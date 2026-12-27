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
  speedKmh: number;
  gear: number;
  gearLabel: string;
  rpm: number;
  rpmNorm: number;
  nitroPct: number;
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
  private disposed = false;
  private cameraMode: CameraMode = 'chase';
  private time = 0;
  private finishS = 3060;

  // Race & Skill Chain state
  private phase: 'countdown' | 'racing' | 'finished' = 'countdown';
  private startAtMs = 0;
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
  private scratchCarVel = new THREE.Vector3();
  private scratchSparkPos = new THREE.Vector3();
  private scratchSparkNorm = new THREE.Vector3();
  private scratchWorldLabel = new THREE.Vector3();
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

    // Technique 07: Custom outdoor daytime sky/coastal HDR PMREM reflections
    const sunDir = new THREE.Vector3(0.42, 0.56, -0.71).normalize();
    this.envMap = createDaytimeEnvMap(this.renderer, {
      skyTop: trackDef.skyTop,
      skyHorizon: trackDef.skyHorizon,
      groundColor: trackDef.terrainColor,
      sunDir,
      size: this.quality.envMapSize
    });
    this.scene.environment = this.envMap;

    this.camera = new THREE.PerspectiveCamera(62, width / height, 0.18, this.quality.drawDistance + 900);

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
    this.sun = new THREE.DirectionalLight(0xfff5e0, 2.35);
    configureSunShadow(this.sun, this.quality, 46);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    // Build upgraded PBR track & scenery
    this.track = buildTrack(config.trackId, this.quality);
    this.scene.add(this.track.group);

    // Pooled dynamic Tire Marks & Driving VFX systems
    this.tireMarks = new TireMarksSystem(this.scene, this.quality.maxTireMarkSegments);
    this.vfx = new DrivingVFX(this.scene, this.quality.maxParticles);

    // Grid slot & physics initialization
    const laneOffsets = [-4.2, 0, 4.2, -4.2, 0, 4.2];
    const slot = config.playerSlot % 6;
    const startS = 28 - Math.floor(slot / 3) * 11;
    const startD = laneOffsets[slot];

    this.physics = new VehiclePhysics(config.playerCar, startS, startD, this.track.totalLength);

    this.playerRig = buildCarMesh(config.playerCar, {
      fresnelEnabled: this.quality.fresnelRim,
      contactAO: this.quality.contactAO,
      detailLevel: 'high'
    });
    this.scene.add(this.playerRig.root);

    // Spawn online human peers & AI rivals (use 'low' LOD for rival micro-details to boost mobile FPS)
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

    this.startAtMs = config.startAtMs || Date.now() + 2500;
    this.audio.unlock();

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);

    // Initial placement
    this.positionCarOnTrack(this.playerRig.root, startS, startD, 0, 0, 0, 0);
    this.updateCamera(1, true, 0);
    this.exposeQAHook();

    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private exposeQAHook(): void {
    (window as unknown as { __APEX_QA__?: Record<string, unknown> }).__APEX_QA__ = {
      setCamera: (mode: CameraMode) => {
        if (CAMERA_ORDER.includes(mode)) this.cameraMode = mode;
      },
      setQuality: (preset: QualityConfig['preset']) => {
        this.setQuality(getQualityConfig(preset));
      },
      getState: () => ({
        phase: this.phase,
        cameraMode: this.cameraMode,
        quality: this.quality.preset,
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
    configureRendererColor(this.renderer, q);
    configureSunShadow(this.sun, q, 46);
    this.post.setQuality(q);
    this.tireMarks.setMaxSegments(q.maxTireMarkSegments);
    this.camera.far = q.drawDistance + 900;
    this.camera.updateProjectionMatrix();
    this.onResize();
  }

  public applyPeerTelemetry(tel: PeerTelemetry): void {
    const r = this.rivals.find((rv) => rv.id === tel.uid && rv.isOnline);
    if (!r) return;
    r.s = tel.s;
    r.d = tel.d;
    r.h = tel.h;
    r.speed = tel.speed;
    r.yaw = tel.yaw;
    r.pitch = tel.pitch;
    r.roll = tel.roll;
    r.nitro = tel.nitro;
    r.boost = tel.boost;
    if (tel.finished && !r.finished) {
      r.finished = true;
      r.finishTimeMs = tel.finishTimeMs;
    }
  }

  public removeOnlinePeer(uid: string): void {
    const idx = this.rivals.findIndex((rv) => rv.id === uid);
    if (idx === -1) return;
    const rv = this.rivals[idx];
    this.scene.remove(rv.rig.root);
    rv.rig.dispose();
    rv.labelEl.remove();
    this.rivals.splice(idx, 1);
  }

  public setTouchControl(key: keyof typeof this.touchState, pressed: boolean): void {
    this.touchState[key] = pressed;
  }

  public toggleCamera(): CameraMode {
    const idx = CAMERA_ORDER.indexOf(this.cameraMode);
    this.cameraMode = CAMERA_ORDER[(idx + 1) % CAMERA_ORDER.length];
    return this.cameraMode;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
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
    if (isTouch && this.touchState.gas && brake === 0) {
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
    this.scratchPos.copy(smp.pos).addScaledVector(smp.right, d).addScaledVector(smp.up, h);
    obj.position.copy(this.scratchPos);

    this.scratchNegTan.copy(smp.tangent).negate();
    this.scratchMat.makeBasis(smp.right, smp.up, this.scratchNegTan);
    this.scratchQuat.setFromRotationMatrix(this.scratchMat);

    this.scratchEuler.set(pitch, yaw, roll, 'YXZ');
    this.scratchExtraQ.setFromEuler(this.scratchEuler);
    obj.quaternion.copy(this.scratchQuat).multiply(this.scratchExtraQ);
  }

  private stepSimulation(dt: number): void {
    const ctrl = this.readControls();
    const canDrive = this.phase === 'racing';

    if (this.phase === 'countdown') {
      const left = this.startAtMs - Date.now();
      this.audio.updateEngine(0, 0.25 + ctrl.throttle * 0.38, ctrl.throttle > 0.1, false, true, 0, false);
      if (left <= 0) {
        this.phase = 'racing';
        this.raceElapsedMs = 0;
      }
    } else if (this.phase === 'racing') {
      this.raceElapsedMs += dt * 1000;
    }

    const prevS = this.lastPhysOut?.s ?? 28;
    const prevD = this.lastPhysOut?.d ?? 0;

    // Check drafting behind rivals
    this.drafting = false;
    for (const r of this.rivals) {
      const ds = r.s - prevS;
      if (ds > 7 && ds < 36 && Math.abs(r.d - prevD) < 3.4 && Math.abs(r.h - (this.lastPhysOut?.h ?? 0)) < 3.5) {
        this.drafting = true;
        break;
      }
    }

    // Step authoritative vehicle physics + 4-wheel spring-damper suspension
    const out = this.physics.step(dt, ctrl, canDrive, this.drafting, (s, d) => this.track.queryTrack(s, d));
    this.lastPhysOut = out;

    // Audio & event triggers
    if (out.justHitBoost) {
      this.audio.playBoost();
      this.addSkill('BOOST SURGE', 350, 0.2);
    }
    if (out.justShiftedUp) {
      this.audio.playShiftPop();
    }
    if (out.justLanded) {
      this.audio.playLanding(out.landingIntensity);
      this.shakeIntensity = Math.max(this.shakeIntensity, out.landingIntensity * 0.35);
      if (out.airTime > 1.0) {
        this.addSkill('ULTIMATE AIR', Math.round(out.airTime * 420), 0.4);
      }
    }

    // Wall impact sparks & subtle camera shake
    const curFrame = this.track.queryTrack(out.s, out.d);
    if (out.impactIntensity > 0.08 && !out.isAirborne) {
      this.shakeIntensity = Math.max(this.shakeIntensity, out.impactIntensity * 0.45);
      this.cleanTimer = 0;
      this.scratchSparkPos
        .copy(curFrame.pos)
        .addScaledVector(curFrame.right, out.d + out.impactSide * 1.05)
        .addScaledVector(curFrame.up, 0.55);
      this.scratchSparkNorm.copy(curFrame.right).multiplyScalar(-out.impactSide);
      this.vfx.emitCollisionSparks(this.scratchSparkPos, this.scratchSparkNorm, out.impactIntensity);
    } else if (canDrive) {
      this.cleanTimer += dt;
    }

    // Position car root on track spline with slip yaw (suspension pitch/roll/heave are applied to bodyGroup!)
    const airPitch = out.isAirborne ? THREE.MathUtils.clamp(out.bodyPitch, -0.32, 0.32) : 0;
    this.positionCarOnTrack(
      this.playerRig.root,
      out.s,
      out.d,
      Math.max(0, out.h) + curFrame.roadBumpY,
      -out.headingSlipRad,
      airPitch,
      0
    );

    // Apply 4-wheel independent suspension compression, steering, spin, and chassis weight transfer!
    this.playerRig.applySuspension(
      [out.wheels[0].compression, out.wheels[1].compression, out.wheels[2].compression, out.wheels[3].compression],
      [out.wheels[0].steerAngle, out.wheels[1].steerAngle, out.wheels[2].steerAngle, out.wheels[3].steerAngle],
      [out.wheels[0].spinDelta, out.wheels[1].spinDelta, out.wheels[2].spinDelta, out.wheels[3].spinDelta],
      out.isAirborne ? 0 : out.bodyPitch,
      out.isAirborne ? 0 : out.bodyRoll,
      out.isAirborne ? 0 : out.bodyHeave,
      [out.wheels[0].grounded, out.wheels[1].grounded, out.wheels[2].grounded, out.wheels[3].grounded]
    );

    this.playerRig.setExhaustState(
      ctrl.throttle > 0.15 || out.justShiftedUp,
      out.isNitro,
      out.isBoosting,
      out.isBraking,
      this.time,
      out.isReversing
    );

    // Emit dynamic tire marks & surface-aware driving VFX for all 4 wheels!
    this.scratchCarVel
      .copy(curFrame.tangent)
      .multiplyScalar(out.forwardSpeedMs)
      .addScaledVector(curFrame.right, out.lateralVelMs);

    let peakSlip = 0;
    let onDirt = false;
    for (let i = 0; i < 4; i++) {
      const w = out.wheels[i];
      const slipMag = Math.max(Math.abs(w.slipRatio), Math.abs(w.lateralSlip), w.markIntensity);
      if (slipMag > peakSlip) peakSlip = slipMag;
      if (w.surface === 'dirt') onDirt = true;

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

      if (w.grounded && out.speedMs > 2.5) {
        this.vfx.emitWheelEffect(
          w.worldPos,
          this.scratchCarVel,
          w.surfaceNormal,
          w.surface,
          Math.max(w.markIntensity, Math.abs(w.lateralSlip)),
          out.speedMs,
          dt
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
      if (out.speedKmh > 250 && Math.random() < dt * 1.2) {
        this.addSkill(out.speedKmh > 305 ? 'ULTIMATE SPEED' : 'AWESOME SPEED', out.speedKmh > 305 ? 500 : 250, 0.2);
      }
      if (this.drafting && Math.random() < dt * 1.6) {
        this.addSkill('GREAT DRAFTING', 200, 0.2);
      }
      if (out.isDrifting && out.speedKmh > 80 && Math.random() < dt * 2.1) {
        this.addSkill('DRIFT KING', 280, 0.25);
      }
      if (this.cleanTimer > 7.5) {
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
      this.skillTimer -= dt;
      if (this.skillTimer <= 0) {
        this.totalSkillBanked += Math.round(this.skillScore * this.skillMult);
        this.skillScore = 0;
        this.skillMult = 1.0;
        this.skillLabel = '';
      }
    }

    // Update rivals + elastic car-to-car collision response
    this.rivalBumpCooldown = Math.max(0, this.rivalBumpCooldown - dt);
    for (const r of this.rivals) {
      if (!r.isOnline) {
        if (this.phase === 'racing') {
          r.laneTimer -= dt;
          if (r.laneTimer <= 0) {
            r.laneTimer = 2 + Math.random() * 2.5;
            r.laneTarget = (Math.random() - 0.5) * 9.5;
          }
          const rsmp = this.track.sampleAt(r.s);
          const gap = out.s - r.s;
          const rubber = THREE.MathUtils.clamp(gap * 0.09, -10, 12);
          const goal = Math.min(r.targetSpeed + rubber + (rsmp.isBoost ? 22 : 0), rsmp.isLoop ? 90 : 108);
          r.speed += (goal - r.speed) * Math.min(1, dt * 1.4);
          r.s = Math.min(this.track.totalLength - 14, r.s + r.speed * dt);
          r.d += (r.laneTarget - r.d) * Math.min(1, dt * 2.2);
          r.h = rsmp.surface === 'gap' ? Math.sin(((r.s % 120) / 120) * Math.PI) * 14 : 0;
          r.boost = rsmp.isBoost;
          r.nitro = Math.random() < 0.015 ? !r.nitro : r.nitro;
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
        this.shakeIntensity = Math.max(this.shakeIntensity, 0.4);
        this.scratchSparkPos.copy(this.playerRig.root.position).lerp(r.rig.root.position, 0.5);
        this.scratchSparkPos.y += 0.65;
        this.scratchSparkNorm.copy(curFrame.right).multiplyScalar(pushSign);
        this.vfx.emitCollisionSparks(this.scratchSparkPos, this.scratchSparkNorm, 0.75);
      }

      this.positionCarOnTrack(r.rig.root, r.s, r.d, r.h, r.yaw, r.pitch, r.roll);
      r.rig.spinWheels(r.speed * dt, 0);
      r.rig.setExhaustState(this.phase === 'racing', r.nitro, r.boost, false, this.time, false);
    }

    // Track sun shadows smoothly with player car
    const carWorld = this.playerRig.root.position;
    this.sun.position.set(carWorld.x + 48, carWorld.y + 84, carWorld.z - 52);
    this.sun.target.position.copy(carWorld);

    // Update engine + tire screech audio
    if (this.phase !== 'countdown') {
      this.audio.updateEngine(
        out.speedKmh,
        out.rpmNorm,
        ctrl.throttle > 0.1,
        out.isNitro || out.isBoosting,
        this.phase === 'racing',
        peakSlip,
        onDirt
      );
    }

    // Finish line detection
    if (canDrive && out.s >= this.finishS && !this.finishNotified) {
      this.finishNotified = true;
      this.phase = 'finished';
      this.finishTimeMs = Math.round(this.raceElapsedMs);
      if (this.skillScore > 0) {
        this.totalSkillBanked += Math.round(this.skillScore * this.skillMult);
        this.skillScore = 0;
        this.skillMult = 1.0;
      }
      this.audio.playFinish();
      this.config.onFinish(this.buildFinishSummary());
    }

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
    const s = this.lastPhysOut?.s ?? 28;
    const smp = this.track.sampleAt(s);
    const carPos = this.playerRig.root.position;
    const isLoop = smp.isLoop;
    const isAirborne = this.lastPhysOut?.isAirborne ?? false;
    const isBoosting = this.lastPhysOut?.isBoosting ?? false;

    if (this.cameraMode === 'cockpit') {
      this.camDesiredPos
        .copy(carPos)
        .addScaledVector(smp.up, 1.02)
        .addScaledVector(smp.tangent, -0.18)
        .addScaledVector(smp.right, -0.26);
      this.camDesiredLook.copy(carPos).addScaledVector(smp.tangent, 38).addScaledVector(smp.up, 0.92);
    } else if (this.cameraMode === 'hood') {
      this.camDesiredPos.copy(carPos).addScaledVector(smp.up, 1.24).addScaledVector(smp.tangent, 0.55);
      this.camDesiredLook.copy(carPos).addScaledVector(smp.tangent, 42).addScaledVector(smp.up, 0.92);
    } else if (this.cameraMode === 'close') {
      const distBack = isLoop ? 8.0 : 6.1 + Math.min(1.6, speedMs * 0.015);
      const lift = isLoop ? 2.75 : 2.05 + (isAirborne ? 0.35 : 0);
      this.camDesiredPos
        .copy(carPos)
        .addScaledVector(smp.tangent, -distBack)
        .addScaledVector(smp.up, lift);
      this.camDesiredLook.copy(carPos).addScaledVector(smp.tangent, 16).addScaledVector(smp.up, 1.05);
    } else {
      const distBack = isLoop ? 10.6 : 8.5 + Math.min(2.6, speedMs * 0.022);
      const lift = isLoop ? 3.85 : 2.95 + (isAirborne ? 0.55 : 0);
      this.camDesiredPos
        .copy(carPos)
        .addScaledVector(smp.tangent, -distBack)
        .addScaledVector(smp.up, lift);
      this.camDesiredLook.copy(carPos).addScaledVector(smp.tangent, 18).addScaledVector(smp.up, 1.15);
    }

    // Clamp camera lateral clearance inside corridor to prevent clipping into cliffs/barriers
    if (!isLoop && this.cameraMode !== 'cockpit' && this.cameraMode !== 'hood') {
      const roadOffset = this.camDesiredPos.clone().sub(smp.pos);
      const latDist = roadOffset.dot(smp.right);
      const maxCamLat = smp.width * 0.5 + 3.2;
      if (Math.abs(latDist) > maxCamLat) {
        this.camDesiredPos.addScaledVector(smp.right, Math.sign(latDist) * maxCamLat - latDist);
      }
      // Keep camera above road deck surface
      const upDist = roadOffset.dot(smp.up);
      if (upDist < 1.25) {
        this.camDesiredPos.addScaledVector(smp.up, 1.25 - upDist);
      }
    }

    if (instant || !this.camInitialized || this.cameraMode === 'cockpit' || this.cameraMode === 'hood') {
      this.camSmoothPos.copy(this.camDesiredPos);
      this.camSmoothLook.copy(this.camDesiredLook);
      this.camInitialized = true;
    } else {
      const t = Math.min(1, dt * (isLoop ? 12 : 9.0));
      this.camSmoothPos.lerp(this.camDesiredPos, t);
      this.camSmoothLook.lerp(this.camDesiredLook, t);
    }

    // Subtle damped collision/landing camera shake (zero jitter during smooth driving!)
    this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 1.9);
    this.camera.position.copy(this.camSmoothPos);
    if (this.shakeIntensity > 0.01) {
      const mag = this.shakeIntensity * 0.24;
      this.camera.position.x += Math.sin(this.time * 58) * mag;
      this.camera.position.y += Math.cos(this.time * 67) * mag * 0.8;
    }

    this.camera.up.lerp(smp.up, instant ? 1 : Math.min(1, dt * 8.5));
    this.camera.lookAt(this.camSmoothLook);

    const baseFov = this.cameraMode === 'cockpit' ? 68 : this.cameraMode === 'close' ? 64 : 60;
    const targetFov = baseFov + Math.min(19, (speedMs / 98) * 17) + (isBoosting ? 6 : 0);
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 5);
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
      if (this.scratchWorldLabel.z < -1 || this.scratchWorldLabel.z > 1 || dist > 180) {
        r.labelEl.style.display = 'none';
      } else {
        const x = (this.scratchWorldLabel.x * 0.5 + 0.5) * w;
        const y = (-this.scratchWorldLabel.y * 0.5 + 0.5) * h;
        r.labelEl.style.display = 'block';
        r.labelEl.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
      }
    }
  }

  private loop = (ts: number) => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);
    const dtMs = ts - this.lastTs;
    const dt = Math.min(0.05, Math.max(0.001, dtMs / 1000));
    this.lastTs = ts;
    this.time += dt;

    this.stepSimulation(dt);
    this.tireMarks.update(dt);
    this.vfx.update(dt);
    this.track.updateDecor(this.time, dt);
    this.updateCamera(dt, false, this.lastPhysOut?.speedMs ?? 0);
    this.atmosphere.update(this.camera.position, this.time);
    this.updateRivalLabels();

    this.post.render();
    const perfSnap = this.perfMon.recordFrame(dtMs, this.renderer);

    if (ts - this.lastHudAt > 50 && this.lastPhysOut) {
      this.lastHudAt = ts;
      const out = this.lastPhysOut;
      const countdownNum = Math.max(0, Math.ceil((this.startAtMs - Date.now()) / 1000));
      const curFrame = this.track.queryTrack(out.s, out.d);

      this.config.onHUD({
        phase: this.phase,
        countdownNum,
        speedKmh: Math.round(out.speedKmh),
        gear: out.gear,
        gearLabel: out.gearLabel,
        rpm: Math.round(out.rpm),
        rpmNorm: out.rpmNorm,
        nitroPct: (out.nitro / out.nitroCap) * 100,
        position: this.getCurrentPosition(),
        totalRacers: this.rivals.length + 1,
        distanceLeftM: Math.max(0, Math.round(this.finishS - out.s)),
        progressPct: Math.min(100, (out.s / this.finishS) * 100),
        elapsedMs: this.raceElapsedMs,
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
    this.tireMarks.dispose();
    this.vfx.dispose();
    this.playerRig.dispose();
    for (const r of this.rivals) {
      r.rig.dispose();
      r.labelEl.remove();
    }
    this.track.dispose();
    this.post.dispose();
    this.envMap.dispose();
    this.labelsLayer.innerHTML = '';
    this.renderer.dispose();
    this.renderer.domElement.remove();
    delete (window as unknown as { __APEX_QA__?: unknown }).__APEX_QA__;
  }
}
