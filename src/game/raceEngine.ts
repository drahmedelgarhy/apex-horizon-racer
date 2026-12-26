import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GameAudio } from './audio';
import { buildCarMesh, type BuiltCarRig } from './carMesh';
import {
  computeCarStats,
  createAICarForPI,
  getTrackDef,
  type CarBuild,
  type TrackId
} from './catalog';
import { buildTrack, type BuiltTrack } from './trackBuilder';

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
  isAirborne: boolean;
  isBoosting: boolean;
  isLooping: boolean;
  rivals: Array<{ id: string; name: string; s: number; isOnline: boolean; finished: boolean; finishTimeMs: number }>;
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
  standings: Array<{ name: string; isPlayer: boolean; isOnline: boolean; finishTimeMs: number; pi: number; tier: string }>;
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
  onlinePeers: OnlinePeerSpec[];
  aiSpecs: AISpec[];
  playerSlot: number;
  onHUD: (state: RaceHUDState) => void;
  onFinish: (summary: RaceFinishSummary) => void;
  onSendTelemetry?: (tel: Omit<PeerTelemetry, 'uid'>) => void;
}

export class RaceEngine {
  private container: HTMLElement;
  private labelsLayer: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private sun: THREE.DirectionalLight;
  private track: BuiltTrack;
  private playerRig: BuiltCarRig;
  private rivals: RivalActor[] = [];
  private audio: GameAudio;
  private config: RaceStartConfig;
  private rafId = 0;
  private lastTs = 0;
  private disposed = false;
  private cameraMode: 'chase' | 'hood' = 'chase';
  private time = 0;
  private finishS = 3060;

  // Player physics state
  private s = 18;
  private d = 0;
  private h = 0;
  private vh = 0;
  private speed = 0;
  private lateralVel = 0;
  private steerAngle = 0;
  private nitro = 100;
  private boostTimer = 0;
  private airborne = false;
  private airTime = 0;
  private drafting = false;
  private cleanTimer = 0;
  private lastLandBump = 0;
  private passedSet = new Set<string>();

  // Skill Chain state
  private skillScore = 0;
  private skillMult = 1.0;
  private skillTimer = 0;
  private skillLabel = '';
  private totalSkillBanked = 0;
  private maxMultiplier = 1.0;

  // Race timing state
  private phase: 'countdown' | 'racing' | 'finished' = 'countdown';
  private startAtMs = 0;
  private raceElapsedMs = 0;
  private finishTimeMs = 0;
  private finishNotified = false;
  private lastTelemetryAt = 0;
  private lastHudAt = 0;

  // Inputs
  private keys = new Set<string>();
  private touchState = { left: false, right: false, brake: false, nitro: false, drift: false, gas: true };
  private stats;
  private scratchPos = new THREE.Vector3();
  private scratchQuat = new THREE.Quaternion();
  private scratchMat = new THREE.Matrix4();
  private camSmoothPos = new THREE.Vector3();
  private camSmoothLook = new THREE.Vector3();
  private camInitialized = false;

  constructor(container: HTMLElement, labelsLayer: HTMLElement, audio: GameAudio, config: RaceStartConfig) {
    this.container = container;
    this.labelsLayer = labelsLayer;
    this.audio = audio;
    this.config = config;
    this.stats = computeCarStats(config.playerCar);
    this.nitro = this.stats.physNitroCap;
    this.labelsLayer.innerHTML = '';

    const trackDef = getTrackDef(config.trackId);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(trackDef.skyHorizon);
    this.scene.fog = new THREE.Fog(trackDef.fogColor, 120, 960);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    // Sky dome gradient for natural daytime atmosphere
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 4;
    skyCanvas.height = 256;
    const sctx = skyCanvas.getContext('2d')!;
    const grad = sctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, `#${new THREE.Color(trackDef.skyTop).getHexString()}`);
    grad.addColorStop(0.55, `#${new THREE.Color(trackDef.skyHorizon).getHexString()}`);
    grad.addColorStop(1, '#e8eef5');
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 4, 256);
    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    const skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(2400, 20, 12),
      new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false })
    );
    this.scene.add(skyDome);

    // Bright daytime sun disc
    const sunDisc = new THREE.Mesh(
      new THREE.CircleGeometry(65, 24),
      new THREE.MeshBasicMaterial({ color: 0xfffbeb, fog: false })
    );
    sunDisc.position.set(480, 620, -1400);
    sunDisc.lookAt(0, 0, 0);
    this.scene.add(sunDisc);

    // Soft clouds floating above the canyon & ocean
    const cloudMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.72, fog: false });
    for (let i = 0; i < 24; i++) {
      const c = new THREE.Mesh(new THREE.SphereGeometry(32 + Math.random() * 28, 10, 8), cloudMat);
      c.scale.set(2.4, 0.48, 1.3);
      c.position.set((Math.random() - 0.5) * 2000, 240 + Math.random() * 140, -300 - Math.random() * 2200);
      this.scene.add(c);
    }

    this.camera = new THREE.PerspectiveCamera(
      64,
      (container.clientWidth || window.innerWidth) / (container.clientHeight || window.innerHeight),
      0.2,
      3000
    );

    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x627354, 1.0);
    this.scene.add(hemi);

    this.sun = new THREE.DirectionalLight(0xfff5e0, 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const sd = 48;
    this.sun.shadow.camera.left = -sd;
    this.sun.shadow.camera.right = sd;
    this.sun.shadow.camera.top = sd;
    this.sun.shadow.camera.bottom = -sd;
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 220;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    this.track = buildTrack(config.trackId);
    this.scene.add(this.track.group);

    // Player grid slot
    const laneOffsets = [-4.2, 0, 4.2, -4.2, 0, 4.2];
    const slot = config.playerSlot % 6;
    this.s = 28 - Math.floor(slot / 3) * 11;
    this.d = laneOffsets[slot];

    this.playerRig = buildCarMesh(config.playerCar);
    this.scene.add(this.playerRig.root);

    // Spawn online human peers
    for (const peer of config.onlinePeers) {
      const carBuild = peer.carSnapshot && peer.carSnapshot.chassis
        ? { ...peer.carSnapshot, id: peer.uid, pi: peer.pi, tier: peer.tier as CarBuild['tier'] }
        : createAICarForPI(peer.pi, peer.slot * 31);
      this.spawnRival(peer.uid, peer.displayName, true, peer.pi, peer.tier, carBuild, peer.slot);
    }

    // Spawn AI bots scaled around room PI
    for (const ai of config.aiSpecs) {
      const carBuild = createAICarForPI(ai.pi, ai.seed);
      this.spawnRival(ai.id, ai.displayName, false, ai.pi, ai.tier, carBuild, ai.slot);
    }

    this.startAtMs = config.startAtMs || Date.now() + 2600;
    this.audio.unlock();

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);

    this.positionCarOnTrack(this.playerRig.root, this.s, this.d, 0, 0, 0, 0);
    this.updateCamera(1, true);
    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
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
    const rig = buildCarMesh(carBuild);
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
      targetSpeed: aiStats.physTopSpeedMs * (0.86 + (slot % 3) * 0.045),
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
    rv.labelEl.remove();
    this.rivals.splice(idx, 1);
  }

  public setTouchControl(key: keyof typeof this.touchState, pressed: boolean): void {
    this.touchState[key] = pressed;
  }

  public toggleCamera(): void {
    this.cameraMode = this.cameraMode === 'chase' ? 'hood' : 'chase';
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
    let throttle = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    let brake = this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.touchState.brake;
    let left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.touchState.left;
    let right = this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.touchState.right;
    let nitro = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchState.nitro;
    let drift = this.keys.has('Space') || this.touchState.drift;
    let steerAxis = (right ? 1 : 0) - (left ? 1 : 0);

    // On touch devices keep auto-gas when not braking
    const isTouch = window.matchMedia('(pointer: coarse)').matches;
    if (isTouch && this.touchState.gas && !brake) {
      throttle = true;
    }

    // Gamepad / Steering Wheel API support (e.g., Logitech G29/G923, Xbox/PS controllers)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads.find((p) => p && p.connected);
    if (gp) {
      const ax = gp.axes[0] || 0;
      if (Math.abs(ax) > 0.08) steerAxis = ax;
      if (gp.buttons[7]?.value > 0.1) throttle = true;
      if (gp.buttons[6]?.value > 0.1) brake = true;
      if (gp.buttons[0]?.pressed) nitro = true;
      if (gp.buttons[1]?.pressed || gp.buttons[4]?.pressed) drift = true;
    }

    return { throttle, brake, steerAxis, nitro, drift };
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

    this.scratchMat.makeBasis(smp.right, smp.up, smp.tangent.clone().negate());
    this.scratchQuat.setFromRotationMatrix(this.scratchMat);

    const extra = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ'));
    obj.quaternion.copy(this.scratchQuat).multiply(extra);
  }

  private stepPhysics(dt: number): void {
    const ctrl = this.readControls();
    const smp = this.track.sampleAt(this.s);

    if (this.phase === 'countdown') {
      const left = this.startAtMs - Date.now();
      this.audio.updateEngine(0, 0.28 + (ctrl.throttle ? 0.35 : 0), ctrl.throttle, false, true);
      if (left <= 0) {
        this.phase = 'racing';
        this.raceElapsedMs = 0;
      }
      return;
    }

    if (this.phase === 'racing') {
      this.raceElapsedMs += dt * 1000;
    }

    // Check boost pads
    if (smp.isBoost && !this.airborne) {
      if (this.boostTimer <= 0.1) {
        this.audio.playBoost();
        this.addSkill('BOOST SURGE', 350, 0.2);
      }
      this.boostTimer = 1.65;
    }
    const isBoosting = this.boostTimer > 0;
    if (isBoosting) this.boostTimer -= dt;

    // Check Drafting / Slipstream behind rivals
    this.drafting = false;
    for (const r of this.rivals) {
      const ds = r.s - this.s;
      if (ds > 7 && ds < 36 && Math.abs(r.d - this.d) < 3.4 && Math.abs(r.h - this.h) < 3.5) {
        this.drafting = true;
        break;
      }
    }

    const useNitro = ctrl.nitro && this.nitro > 4 && this.phase === 'racing';
    if (useNitro) {
      this.nitro = Math.max(0, this.nitro - dt * 28);
    } else {
      const regen = (this.drafting ? 16 : 6) + (ctrl.drift && Math.abs(ctrl.steerAxis) > 0.2 ? 14 : 0);
      this.nitro = Math.min(this.stats.physNitroCap, this.nitro + dt * regen);
    }

    // Speed & acceleration
    let maxSpd = this.stats.physTopSpeedMs;
    if (isBoosting) maxSpd += 24;
    if (useNitro) maxSpd += 16;
    if (this.drafting) maxSpd += 9;
    if (smp.isLoop) maxSpd = Math.max(maxSpd, 86); // Magnetic loop assist!

    const accelForce = this.stats.physAccel * (isBoosting ? 1.7 : useNitro ? 1.45 : this.drafting ? 1.18 : 1.0);
    if (this.phase === 'racing') {
      if (ctrl.throttle || isBoosting || smp.isLoop) {
        this.speed += accelForce * dt;
      } else if (ctrl.brake) {
        this.speed -= this.stats.physBrake * dt;
      } else {
        this.speed -= 9.5 * this.stats.physDrag * dt;
      }
    } else {
      // Gentle coasting after finish
      this.speed = Math.max(0, this.speed - 28 * dt);
    }

    this.speed = Math.max(0, Math.min(maxSpd, this.speed));
    if (smp.isLoop && this.speed < 62) {
      this.speed = 62; // Keep momentum cleanly around 360° loop
    }

    // Advance along spline
    const prevS = this.s;
    this.s = Math.min(this.track.totalLength - 12, this.s + this.speed * dt);

    // Detect jump launch at end of orange ramps or into gaps
    const nextSmp = this.track.sampleAt(this.s);
    if (!this.airborne && (smp.jumpBoostY > 0 && nextSmp.surface === 'gap')) {
      this.airborne = true;
      this.airTime = 0;
      this.vh = smp.jumpBoostY + Math.min(10, this.speed * 0.14);
      this.audio.playBoost();
    } else if (!this.airborne && nextSmp.surface === 'gap' && this.speed > 20) {
      this.airborne = true;
      this.airTime = 0;
      this.vh = 6;
    }

    if (this.airborne) {
      this.airTime += dt;
      this.vh -= 24 * dt; // Gravity
      this.h += this.vh * dt;
      if (nextSmp.surface !== 'gap' && this.h <= 0) {
        this.h = 0;
        const impact = Math.min(1, Math.abs(this.vh) / 22);
        this.vh = 0;
        this.airborne = false;
        this.lastLandBump = impact * 0.35;
        this.audio.playLanding(impact);
        if (this.airTime > 1.2) {
          this.addSkill('ULTIMATE AIR', Math.round(this.airTime * 420), 0.4);
        }
        if (Math.abs(this.steerAngle) > 0.12) {
          this.addSkill('TWO WHEELS', 220, 0.2);
        }
      }
      // Safety net so car lands smoothly on coastal deck after giant balloon jump
      if (this.h < -38) {
        this.h = 0;
        this.vh = 0;
        this.airborne = false;
      }
    } else {
      this.h = 0;
      this.vh = 0;
    }

    // Steering & tire-driven lateral physics
    const targetSteer = -ctrl.steerAxis * (ctrl.drift ? 0.44 : 0.3);
    this.steerAngle += (targetSteer - this.steerAngle) * Math.min(1, dt * 10);

    const gripFactor = ctrl.drift ? this.stats.physDriftGrip * 1.15 : this.stats.physGrip;
    const latSpeed = ctrl.steerAxis * (12.5 + Math.min(12, this.speed * 0.14)) * gripFactor;
    this.lateralVel += (latSpeed - this.lateralVel) * Math.min(1, dt * (ctrl.drift ? 4.5 : 8.5));
    this.d += this.lateralVel * dt;

    const maxHalfW = nextSmp.width * 0.5 - 1.45;
    if (Math.abs(this.d) > maxHalfW) {
      this.d = Math.sign(this.d) * maxHalfW;
      this.lateralVel *= -0.2;
      if (this.phase === 'racing') {
        this.speed *= 0.96;
        this.cleanTimer = 0;
      }
    } else {
      this.cleanTimer += dt;
    }

    // Smashable roadside posts ("Landscaping"!)
    for (const prop of this.track.smashables) {
      if (prop.smashed) continue;
      if (Math.abs(prop.s - this.s) < 3.2 && Math.abs(prop.d - this.d) < 2.1 && this.h < 2) {
        prop.smashed = true;
        prop.vel.set((Math.random() - 0.5) * 16, 10 + Math.random() * 8, -this.speed * 0.4);
        prop.rotVel.set(6, 0, (Math.random() - 0.5) * 10);
        this.addSkill('LANDSCAPING', 350, 0.2);
      }
    }

    // Skill triggers
    const speedKmh = this.speed * 3.6;
    if (this.phase === 'racing') {
      if (speedKmh > 255 && Math.random() < dt * 1.2) {
        this.addSkill(speedKmh > 310 ? 'ULTIMATE SPEED' : 'AWESOME SPEED', speedKmh > 310 ? 500 : 250, 0.2);
      }
      if (this.drafting && Math.random() < dt * 1.6) {
        this.addSkill('GREAT DRAFTING', 200, 0.2);
      }
      if (ctrl.drift && Math.abs(ctrl.steerAxis) > 0.35 && speedKmh > 120 && !this.airborne && Math.random() < dt * 1.8) {
        this.addSkill('DRIFT KING', 260, 0.2);
      }
      if (this.cleanTimer > 7.5) {
        this.cleanTimer = 0;
        this.addSkill('CLEAN RACING', 500, 0.3);
      }
      // Great Pass detection
      for (const r of this.rivals) {
        if (!this.passedSet.has(r.id) && prevS < r.s && this.s >= r.s) {
          this.passedSet.add(r.id);
          this.addSkill('GREAT PASS', 300, 0.3);
          this.audio.playSkillChime();
        }
      }
    }

    // Skill Chain decay / banking
    if (this.skillTimer > 0) {
      this.skillTimer -= dt;
      if (this.skillTimer <= 0) {
        this.totalSkillBanked += Math.round(this.skillScore * this.skillMult);
        this.skillScore = 0;
        this.skillMult = 1.0;
        this.skillLabel = '';
      }
    }

    // Update rival AI racers
    for (const r of this.rivals) {
      if (!r.isOnline) {
        r.laneTimer -= dt;
        if (r.laneTimer <= 0) {
          r.laneTimer = 2 + Math.random() * 2.5;
          r.laneTarget = (Math.random() - 0.5) * 9.5;
        }
        const rsmp = this.track.sampleAt(r.s);
        // Subtle rubberbanding to keep packs competitive and exciting!
        const gap = this.s - r.s;
        const rubber = THREE.MathUtils.clamp(gap * 0.09, -10, 12);
        const goal = Math.min(r.targetSpeed + rubber + (rsmp.isBoost ? 22 : 0), rsmp.isLoop ? 92 : 108);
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
      this.positionCarOnTrack(r.rig.root, r.s, r.d, r.h, r.yaw, r.pitch, r.roll);
      r.rig.spinWheels(r.speed * dt, 0);
      r.rig.setExhaustState(true, r.nitro, r.boost, false, this.time);
    }

    // Update player visual car rig
    const bodyYaw = -ctrl.steerAxis * (ctrl.drift ? 0.24 : 0.08);
    const bodyPitch = this.airborne ? THREE.MathUtils.clamp(this.vh * 0.025, -0.35, 0.35) : (useNitro || isBoosting ? 0.035 : ctrl.brake ? -0.04 : 0);
    const bodyRoll = ctrl.steerAxis * (ctrl.drift ? 0.085 : 0.045);
    this.lastLandBump = Math.max(0, this.lastLandBump - dt * 1.6);

    this.positionCarOnTrack(
      this.playerRig.root,
      this.s,
      this.d,
      Math.max(0, this.h) - this.lastLandBump,
      bodyYaw,
      bodyPitch,
      bodyRoll
    );
    this.playerRig.spinWheels(this.speed * dt, this.steerAngle);
    this.playerRig.setExhaustState(ctrl.throttle, useNitro, isBoosting, ctrl.brake, this.time);

    // Move sun shadow frustum smoothly with player
    const carWorld = this.playerRig.root.position;
    this.sun.position.set(carWorld.x + 48, carWorld.y + 82, carWorld.z + 36);
    this.sun.target.position.copy(carWorld);

    // Engine audio
    const maxKmh = Math.max(260, this.stats.topSpeedKmh);
    const gear = Math.min(7, Math.max(1, Math.ceil((speedKmh / maxKmh) * 7)));
    const rpmNorm = Math.min(1, ((speedKmh % (maxKmh / 7)) / (maxKmh / 7)) * 0.72 + 0.28);
    this.audio.updateEngine(speedKmh, rpmNorm, ctrl.throttle, useNitro || isBoosting, this.phase === 'racing');

    // Finish detection
    if (this.phase === 'racing' && this.s >= this.finishS && !this.finishNotified) {
      this.finishNotified = true;
      this.phase = 'finished';
      this.finishTimeMs = Math.round(this.raceElapsedMs);
      if (this.skillScore > 0) {
        this.totalSkillBanked += Math.round(this.skillScore * this.skillMult);
        this.skillScore = 0;
        this.skillMult = 1.0;
      }
      this.audio.playFinish();
      const summary = this.buildFinishSummary();
      this.config.onFinish(summary);
    }

    // Send online telemetry at ~14Hz
    if (this.config.isOnline && this.config.onSendTelemetry && performance.now() - this.lastTelemetryAt > 70) {
      this.lastTelemetryAt = performance.now();
      this.config.onSendTelemetry({
        s: this.s,
        d: this.d,
        h: this.h,
        speed: this.speed,
        yaw: bodyYaw,
        pitch: bodyPitch,
        roll: bodyRoll,
        nitro: useNitro,
        boost: isBoosting,
        finished: this.phase === 'finished',
        finishTimeMs: this.finishTimeMs
      });
    }
  }

  private getCurrentPosition(): number {
    let pos = 1;
    for (const r of this.rivals) {
      if (r.s > this.s) pos++;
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
    const xpEarned = Math.round((7 - pos) * 140 + this.totalSkillBanked * 0.03 + (this.config.isOnline ? 180 : 0));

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

  private updateCamera(dt: number, instant = false): void {
    const smp = this.track.sampleAt(this.s);
    const carPos = this.playerRig.root.position;
    const isLoop = smp.isLoop;

    let desiredPos: THREE.Vector3;
    let desiredLook: THREE.Vector3;

    if (this.cameraMode === 'hood') {
      desiredPos = carPos.clone().addScaledVector(smp.up, 1.32).addScaledVector(smp.tangent, 0.35);
      desiredLook = carPos.clone().addScaledVector(smp.tangent, 36).addScaledVector(smp.up, 0.9);
    } else {
      const distBack = isLoop ? 11.2 : 9.4 + Math.min(2.8, this.speed * 0.025);
      const lift = isLoop ? 4.1 : 3.25 + (this.airborne ? 0.6 : 0);
      desiredPos = carPos.clone().addScaledVector(smp.tangent, -distBack).addScaledVector(smp.up, lift);
      desiredLook = carPos.clone().addScaledVector(smp.tangent, 16).addScaledVector(smp.up, 1.25);
    }

    if (instant || !this.camInitialized) {
      this.camSmoothPos.copy(desiredPos);
      this.camSmoothLook.copy(desiredLook);
      this.camInitialized = true;
    } else {
      const t = Math.min(1, dt * (isLoop ? 12 : 8.5));
      this.camSmoothPos.lerp(desiredPos, t);
      this.camSmoothLook.lerp(desiredLook, t);
    }

    this.camera.position.copy(this.camSmoothPos);
    this.camera.up.lerp(smp.up, instant ? 1 : Math.min(1, dt * 8));
    this.camera.lookAt(this.camSmoothLook);

    // Dynamic FOV for thrilling speed sense
    const targetFov = 62 + Math.min(22, (this.speed / 100) * 20) + (this.boostTimer > 0 ? 7 : 0);
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 5);
    this.camera.updateProjectionMatrix();
  }

  private updateRivalLabels(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    for (const r of this.rivals) {
      const worldPos = r.rig.root.position.clone().add(new THREE.Vector3(0, 2.5, 0));
      const dist = worldPos.distanceTo(this.camera.position);
      worldPos.project(this.camera);
      if (worldPos.z < -1 || worldPos.z > 1 || dist > 180) {
        r.labelEl.style.display = 'none';
      } else {
        const x = (worldPos.x * 0.5 + 0.5) * w;
        const y = (-worldPos.y * 0.5 + 0.5) * h;
        r.labelEl.style.display = 'block';
        r.labelEl.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
      }
    }
  }

  private loop = (ts: number) => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, (ts - this.lastTs) / 1000);
    this.lastTs = ts;
    this.time += dt;

    this.stepPhysics(dt);
    this.track.updateDecor(this.time, dt);
    this.updateCamera(dt);
    this.updateRivalLabels();
    this.renderer.render(this.scene, this.camera);

    if (ts - this.lastHudAt > 50) {
      this.lastHudAt = ts;
      const speedKmh = Math.round(this.speed * 3.6);
      const maxKmh = Math.max(260, this.stats.topSpeedKmh);
      const gear = Math.min(7, Math.max(1, Math.ceil((speedKmh / maxKmh) * 7)));
      const rpmNorm = Math.min(1, ((speedKmh % (maxKmh / 7)) / (maxKmh / 7)) * 0.72 + 0.28);
      const countdownNum = Math.max(0, Math.ceil((this.startAtMs - Date.now()) / 1000));
      this.config.onHUD({
        phase: this.phase,
        countdownNum,
        speedKmh,
        gear,
        rpmNorm,
        nitroPct: (this.nitro / this.stats.physNitroCap) * 100,
        position: this.getCurrentPosition(),
        totalRacers: this.rivals.length + 1,
        distanceLeftM: Math.max(0, Math.round(this.finishS - this.s)),
        progressPct: Math.min(100, (this.s / this.finishS) * 100),
        elapsedMs: this.raceElapsedMs,
        skillScore: this.skillScore,
        skillMult: this.skillMult,
        skillLabel: this.skillLabel,
        skillActive: this.skillScore > 0 && this.skillTimer > 0,
        totalSkillBanked: this.totalSkillBanked,
        maxMultiplier: this.maxMultiplier,
        isDrafting: this.drafting,
        isAirborne: this.airborne,
        isBoosting: this.boostTimer > 0,
        isLooping: this.track.sampleAt(this.s).isLoop,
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
    this.audio.updateEngine(0, 0, false, false, false);
    this.labelsLayer.innerHTML = '';
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
