import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  getChassisDef,
  getTireDef,
  HEADLIGHT_TINT_OPTIONS,
  WINDOW_TINT_OPTIONS,
  type BumperStyleId,
  type CarBuild,
  type ChassisId,
  type ExhaustStyleId,
  type HeadlightTintId,
  type RimStyleId,
  type WindowTintId
} from './catalog';
import {
  applyAutomotiveCarPaint,
  applyAutomotiveFresnel,
  createAutomotivePaintTextures,
  getBrakeRotorTextures,
  getBrushedMetalTextures,
  getContactAOTexture,
  getTireSidewallTextures,
  getTireTreadTextures
} from './pbrMaterials';

// ---------------------------------------------------------------------------
// Public Rig Interfaces
// ---------------------------------------------------------------------------

export interface WheelRig {
  knuckle: THREE.Group;       // moves vertically with suspension & steers (front); holds stationary brake caliper!
  rollGroup: THREE.Group;     // spins around X axis; holds tire, rim, hub, lug nuts, brake rotor!
  basePos: THREE.Vector3;
  radius: number;
  isFront: boolean;
  isLeft: boolean;
  contactShadow: THREE.Mesh;
}

export interface BuiltCarRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;     // chassis & cabin — pitches, rolls, heaves on suspension independently of wheel vertical travel!
  wheels: THREE.Group[];      // legacy alias = wheelRigs.map(w => w.knuckle)
  wheelRigs: [WheelRig, WheelRig, WheelRig, WheelRig]; // FL, FR, RL, RR
  contactAO: THREE.Mesh;
  flameLeft: THREE.Mesh;
  flameRight: THREE.Mesh;
  tailLightMat: THREE.MeshStandardMaterial;
  reverseLightMat: THREE.MeshStandardMaterial;
  nitroGlow: THREE.PointLight;
  setExhaustState: (
    throttle: boolean,
    nitro: boolean,
    boost: boolean,
    braking: boolean,
    time: number,
    reversing?: boolean
  ) => void;
  spinWheels: (distanceDelta: number, steerAngle: number) => void;
  applySuspension: (
    wheelCompressions: [number, number, number, number],
    wheelSteerAngles: [number, number, number, number],
    wheelSpinDeltas: [number, number, number, number],
    bodyPitch: number,
    bodyRoll: number,
    bodyHeave: number,
    groundedMask?: [boolean, boolean, boolean, boolean]
  ) => void;
  setBrakeHeat: (temps: [number, number, number, number]) => void;
  setCockpitTelemetry: (
    steerWheelRad: number,
    gearLabel: string,
    speedKmh: number,
    rpmNorm: number,
    turboBoost?: number
  ) => void;
  dispose: () => void;
}

export interface BuildCarOptions {
  fresnelEnabled?: boolean;
  contactAO?: boolean;
  detailLevel?: 'high' | 'low';
}

// ---------------------------------------------------------------------------
// Math & Geometry Utilities
// ---------------------------------------------------------------------------

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Smooth bell pulse peaking at `center` with half-width `radius`. */
function bell(x: number, center: number, radius: number): number {
  const d = (x - center) / Math.max(1e-5, radius);
  if (Math.abs(d) >= 1) return 0;
  const t = 1 - d * d;
  return t * t;
}

/** Tracks created per-car GPU resources for leak-free disposal without touching shared caches. */
class DisposableRegistry {
  public geometries: THREE.BufferGeometry[] = [];
  public materials: THREE.Material[] = [];
  public textures: THREE.Texture[] = [];

  public geo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  public mat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  public tex<T extends THREE.Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  public disposeAll(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
  }
}

/**
 * Normalizes vertex normals and replaces any degenerate zero-length or NaN normal
 * with a clean unit up-vector so UnrealBloomPass never propagates NaN blackouts.
 */
function sanitizeGeometryNormals(geo: THREE.BufferGeometry): void {
  const n = geo.attributes.normal as THREE.BufferAttribute | undefined;
  if (!n) return;
  for (let i = 0; i < n.count; i++) {
    const nx = n.getX(i);
    const ny = n.getY(i);
    const nz = n.getZ(i);
    const lenSq = nx * nx + ny * ny + nz * nz;
    if (!Number.isFinite(lenSq) || lenSq < 1e-6) {
      n.setXYZ(i, 0, 1, 0);
    } else {
      const inv = 1 / Math.sqrt(lenSq);
      n.setXYZ(i, nx * inv, ny * inv, nz * inv);
    }
  }
  n.needsUpdate = true;
}

/** Computes normals and immediately sanitizes them for safe PBR/bloom rendering. */
function finalizeGeometry<T extends THREE.BufferGeometry>(geo: T): T {
  geo.computeVertexNormals();
  sanitizeGeometryNormals(geo);
  return geo;
}

/** Rescales UV coordinates on a non-shared geometry (e.g., ExtrudeGeometry) for fine weave density. */
function scaleGeometryUVs<T extends THREE.BufferGeometry>(geo: T, su: number, sv = su): T {
  const uv = geo.attributes.uv as THREE.BufferAttribute | undefined;
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  }
  uv.needsUpdate = true;
  return geo;
}

// ---------------------------------------------------------------------------
// Cached Auxiliary Procedural Textures (Grille, Tire Shadow, Dash, Plate, Carbon)
// ---------------------------------------------------------------------------

interface GrilleTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
}

interface SatinCarbonTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

let cachedWheelShadowTex: THREE.CanvasTexture | null = null;
let cachedGrilleTex: GrilleTextures | null = null;
let cachedDashTex: THREE.CanvasTexture | null = null;
let cachedHeatBlueTex: THREE.CanvasTexture | null = null;
let cachedPlateTex: THREE.CanvasTexture | null = null;
let cachedSatinCarbonTex: SatinCarbonTextures | null = null;

/**
 * Generates a subtle normalized 2x2 micro-twill texture set meant to be tinted
 * by material `color: 0x262a32` for deep matte-satin motorsport carbon fiber.
 */
function getSatinCarbonTextures(): SatinCarbonTextures {
  if (cachedSatinCarbonTex) return cachedSatinCarbonTex;
  const size = 128;
  const mapCanvas = document.createElement('canvas');
  mapCanvas.width = size;
  mapCanvas.height = size;
  const mapCtx = mapCanvas.getContext('2d')!;
  const mapImg = mapCtx.createImageData(size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext('2d')!;
  const roughImg = roughCtx.createImageData(size, size);

  const normCanvas = document.createElement('canvas');
  normCanvas.width = size;
  normCanvas.height = size;
  const normCtx = normCanvas.getContext('2d')!;
  const normImg = normCtx.createImageData(size, size);

  const cells = 16;
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells;
      const fy = (y / size) * cells;
      const gx = Math.floor(fx);
      const gy = Math.floor(fy);
      const lx = fx - gx;
      const ly = fy - gy;
      const isWarp = ((gx + gy) & 3) < 2;
      const across = isWarp ? lx : ly;
      const along = isWarp ? ly : lx;
      const arch = Math.sin(across * Math.PI) * (0.86 + 0.14 * Math.sin(along * Math.PI));
      const h = clamp01(arch);
      heights[y * size + x] = h;

      const idx = (y * size + x) * 4;
      const lum = Math.round(clamp(192 + h * 54 + (isWarp ? 12 : -8), 175, 255));
      mapImg.data[idx] = lum;
      mapImg.data[idx + 1] = lum;
      mapImg.data[idx + 2] = Math.min(255, lum + 3);
      mapImg.data[idx + 3] = 255;

      // High multiplier so roughness=0.65 yields rich satin 0.54..0.68 without silver sheen
      const rv = Math.round(clamp((isWarp ? 214 : 236) + (1 - h) * 18, 205, 255));
      roughImg.data[idx] = rv;
      roughImg.data[idx + 1] = rv;
      roughImg.data[idx + 2] = rv;
      roughImg.data[idx + 3] = 255;
    }
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const ym = (y - 1 + size) % size;
      const yp = (y + 1) % size;
      const dx = (heights[y * size + xp] - heights[y * size + xm]) * 1.1;
      const dy = (heights[yp * size + x] - heights[ym * size + x]) * 1.1;
      const invLen = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const idx = (y * size + x) * 4;
      normImg.data[idx] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      normImg.data[idx + 1] = Math.round((dy * invLen * 0.5 + 0.5) * 255);
      normImg.data[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      normImg.data[idx + 3] = 255;
    }
  }

  mapCtx.putImageData(mapImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  normCtx.putImageData(normImg, 0, 0);

  const setup = (canvas: HTMLCanvasElement, isSRGB: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  cachedSatinCarbonTex = {
    map: setup(mapCanvas, true),
    normalMap: setup(normCanvas, false),
    roughnessMap: setup(roughCanvas, false)
  };
  return cachedSatinCarbonTex;
}

function getWheelContactAOTexture(): THREE.CanvasTexture {
  if (cachedWheelShadowTex) return cachedWheelShadowTex;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.49);
  g.addColorStop(0.0, 'rgba(6, 9, 14, 0.88)');
  g.addColorStop(0.45, 'rgba(6, 9, 14, 0.56)');
  g.addColorStop(0.78, 'rgba(6, 9, 14, 0.16)');
  g.addColorStop(1.0, 'rgba(6, 9, 14, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedWheelShadowTex = tex;
  return tex;
}

function getGrilleTextures(): GrilleTextures {
  if (cachedGrilleTex) return cachedGrilleTex;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#07090c';
  ctx.fillRect(0, 0, size, size);

  const nCanvas = document.createElement('canvas');
  nCanvas.width = size;
  nCanvas.height = size;
  const nCtx = nCanvas.getContext('2d')!;
  nCtx.fillStyle = 'rgb(128,128,255)';
  nCtx.fillRect(0, 0, size, size);

  const drawHexGrid = (target: CanvasRenderingContext2D, strokeCol: string, lineW: number) => {
    target.strokeStyle = strokeCol;
    target.lineWidth = lineW;
    const r = 9;
    const dx = r * 1.5;
    const dy = r * Math.sqrt(3);
    for (let row = -1; row < size / dy + 2; row++) {
      for (let col = -1; col < size / dx + 2; col++) {
        const cx = col * dx;
        const cy = row * dy + (col % 2 === 0 ? 0 : dy * 0.5);
        target.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          if (k === 0) target.moveTo(px, py);
          else target.lineTo(px, py);
        }
        target.closePath();
        target.stroke();
      }
    }
  };

  drawHexGrid(ctx, '#22262e', 2.4);
  drawHexGrid(nCtx, 'rgb(165,165,245)', 3.0);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3.2, 1.4);

  const normalMap = new THREE.CanvasTexture(nCanvas);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(3.2, 1.4);

  cachedGrilleTex = { map, normalMap };
  return cachedGrilleTex;
}

function getDashboardTexture(): THREE.CanvasTexture {
  if (cachedDashTex) return cachedDashTex;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#060a10';
  ctx.fillRect(0, 0, 256, 96);

  // Subtle motorsport RPM bar
  const bars = 22;
  for (let i = 0; i < bars; i++) {
    const t = i / (bars - 1);
    const x = 20 + i * 9.8;
    const h = 10 + Math.sin(t * Math.PI) * 14;
    ctx.fillStyle = t > 0.8 ? '#ef4444' : t > 0.58 ? '#f59e0b' : '#38bdf8';
    ctx.fillRect(x, 28 - h * 0.5, 6.5, h);
  }

  // Left/right telemetry arcs
  ctx.strokeStyle = '#1e3a5f';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(54, 62, 22, Math.PI * 0.75, Math.PI * 2.25);
  ctx.stroke();

  ctx.strokeStyle = '#22d3ee';
  ctx.beginPath();
  ctx.arc(54, 62, 22, Math.PI * 0.75, Math.PI * 1.65);
  ctx.stroke();

  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 26px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('N', 128, 72);

  ctx.fillStyle = '#38bdf8';
  ctx.font = 'bold 13px monospace';
  ctx.fillText('APEX GT', 198, 66);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedDashTex = tex;
  return tex;
}

interface CockpitTelemetryHandle {
  texture: THREE.CanvasTexture;
  update: (gearLabel: string, speedKmh: number, rpmNorm: number, turboBoost: number) => void;
}

/**
 * Dedicated live motorsport OLED instrument cluster (`256×128`), throttled to ~15 Hz
 * and dirty-checked so parked cars incur zero canvas redraw overhead.
 */
function createLiveCockpitCluster(reg: DisposableRegistry): CockpitTelemetryHandle {
  const width = 256;
  const height = 128;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const texture = reg.tex(new THREE.CanvasTexture(canvas));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;

  let lastDrawMs = -1000;
  let lastGear = '';
  let lastSpeed = -1;
  let lastRpmStep = -1;
  let lastBoostStep = -1;
  let lastFlashOn = false;

  const drawFrame = (
    gearLabel: string,
    speedInt: number,
    rpm: number,
    boost: number,
    flashOn: boolean
  ): void => {
    // Deep OLED background
    ctx.fillStyle = '#05080f';
    ctx.fillRect(0, 0, width, height);

    // Subtle carbon telemetry header strip & crisp bezel frame
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, width, 34);
    ctx.strokeStyle = flashOn ? '#ef4444' : 'rgba(56, 189, 248, 0.42)';
    ctx.lineWidth = flashOn ? 4 : 2;
    ctx.strokeRect(2, 2, width - 4, height - 4);

    // Top LED RPM shift light array (18 segments: green -> yellow -> red shift flash)
    const ledCount = 18;
    const ledLitCount = Math.round(rpm * ledCount);
    const gap = 3;
    const ledStartX = 12;
    const ledW = (width - ledStartX * 2 - gap * (ledCount - 1)) / ledCount;
    for (let i = 0; i < ledCount; i++) {
      const frac = i / (ledCount - 1);
      const isLit = i < ledLitCount || (rpm >= 0.93 && flashOn);
      if (!isLit) {
        ctx.fillStyle = '#162032';
      } else if (rpm >= 0.93 && flashOn) {
        ctx.fillStyle = i % 2 === 0 ? '#ffffff' : '#ff2e4c';
      } else if (frac < 0.52) {
        ctx.fillStyle = '#22c55e';
      } else if (frac < 0.78) {
        ctx.fillStyle = '#facc15';
      } else {
        ctx.fillStyle = '#ef4444';
      }
      ctx.fillRect(ledStartX + i * (ledW + gap), 9, ledW, 18);
    }

    // Thin RPM sweep underline
    const rpmFillW = (width - 24) * rpm;
    ctx.fillStyle = '#111827';
    ctx.fillRect(12, 31, width - 24, 3);
    ctx.fillStyle = rpm > 0.85 ? '#ef4444' : rpm > 0.6 ? '#facc15' : '#38bdf8';
    ctx.fillRect(12, 31, rpmFillW, 3);

    // Subtle column dividers
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(92, 42);
    ctx.lineTo(92, 118);
    ctx.moveTo(164, 42);
    ctx.lineTo(164, 118);
    ctx.stroke();

    // Left panel: Turbo BOOST bar & BAR readout
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('BOOST', 14, 46);

    const bSegs = 8;
    const bLit = Math.round(boost * bSegs);
    for (let i = 0; i < bSegs; i++) {
      const bx = 14 + i * 9;
      ctx.fillStyle = i < bLit ? (i >= 6 ? '#f59e0b' : '#22d3ee') : '#172133';
      ctx.fillRect(bx, 66, 7, 22);
    }
    ctx.fillStyle = boost > 0.72 ? '#fbbf24' : '#38bdf8';
    ctx.font = 'bold 16px monospace';
    ctx.fillText(`${(boost * 1.8).toFixed(1)} BAR`, 14, 96);

    // Center panel: Bold live Gear indicator
    ctx.fillStyle = '#64748b';
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('GEAR', 128, 43);

    ctx.fillStyle = flashOn
      ? '#ff3b3b'
      : gearLabel === 'R'
        ? '#f59e0b'
        : gearLabel === 'N'
          ? '#38bdf8'
          : '#f8fafc';
    ctx.font = 'bold 58px sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(gearLabel, 128, 86);

    // Right panel: Digital KM/H speed readout
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText('SPEED', 242, 46);

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 34px monospace';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(speedInt), 242, 81);

    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 12px monospace';
    ctx.textBaseline = 'top';
    ctx.fillText('KM/H', 242, 102);

    texture.needsUpdate = true;
  };

  const update = (gearLabel: string, speedKmh: number, rpmNorm: number, turboBoost: number): void => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastDrawMs < 66) return; // ~15 Hz cap

    const cleanGear = (gearLabel || 'N').slice(0, 2);
    const speedInt = Number.isFinite(speedKmh) ? Math.max(0, Math.round(speedKmh)) : 0;
    const rpm = Number.isFinite(rpmNorm) ? clamp01(rpmNorm) : 0;
    const boost = Number.isFinite(turboBoost) ? clamp01(turboBoost) : 0;
    const rpmStep = Math.round(rpm * 18);
    const boostStep = Math.round(boost * 8);
    const flashOn = rpm >= 0.93 && Math.floor(now / 85) % 2 === 0;

    if (
      cleanGear === lastGear &&
      speedInt === lastSpeed &&
      rpmStep === lastRpmStep &&
      boostStep === lastBoostStep &&
      flashOn === lastFlashOn
    ) {
      return;
    }

    lastDrawMs = now;
    lastGear = cleanGear;
    lastSpeed = speedInt;
    lastRpmStep = rpmStep;
    lastBoostStep = boostStep;
    lastFlashOn = flashOn;
    drawFrame(cleanGear, speedInt, rpm, boost, flashOn);
  };

  // Paint crisp initial readout immediately before first telemetry frame
  drawFrame('N', 0, 0.12, 0, false);
  lastGear = 'N';
  lastSpeed = 0;
  lastRpmStep = Math.round(0.12 * 18);
  lastBoostStep = 0;
  lastFlashOn = false;

  return { texture, update };
}

function getHeatBlueTitaniumTexture(): THREE.CanvasTexture {
  if (cachedHeatBlueTex) return cachedHeatBlueTex;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0.0, '#3b82f6');
  grad.addColorStop(0.22, '#6366f1');
  grad.addColorStop(0.45, '#d97706');
  grad.addColorStop(0.70, '#c0c5cf');
  grad.addColorStop(1.0, '#8d94a0');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedHeatBlueTex = tex;
  return tex;
}

function getPlateTexture(): THREE.CanvasTexture {
  if (cachedPlateTex) return cachedPlateTex;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 26, 64);
  ctx.fillStyle = '#f97316';
  ctx.fillRect(26, 0, 6, 64);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, 252, 60);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('APEX-01', 144, 34);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedPlateTex = tex;
  return tex;
}

const cachedBrandCrests = new Map<string, THREE.CanvasTexture>();
const cachedBrandWordmarks = new Map<string, THREE.CanvasTexture>();

const BRAND_CREST_PALETTES: Record<string, { bgTop: string; bgBot: string; rim: string; motif: string }> = {
  APEX: { bgTop: '#181c24', bgBot: '#090b10', rim: '#f59e0b', motif: '#f97316' },
  SOLARIS: { bgTop: '#1a140c', bgBot: '#0a0805', rim: '#facc15', motif: '#eab308' },
  MARANELLO: { bgTop: '#b91c1c', bgBot: '#7f1d1d', rim: '#fde047', motif: '#fef08a' },
  STUTTGART: { bgTop: '#1f1912', bgBot: '#0c0a08', rim: '#e5c158', motif: '#dc2626' },
  AETHER: { bgTop: '#0f2547', bgBot: '#081326', rim: '#e2e8f0', motif: '#cbd5e1' },
  NORDIC: { bgTop: '#0f172a', bgBot: '#050811', rim: '#e2c792', motif: '#38bdf8' },
  KURO: { bgTop: '#18181b', bgBot: '#09090b', rim: '#e4e4e7', motif: '#ef4444' },
  TITAN: { bgTop: '#14201c', bgBot: '#09100e', rim: '#d4b483', motif: '#10b981' },
  MONARCH: { bgTop: '#121826', bgBot: '#070a12', rim: '#e8c686', motif: '#f8fafc' },
  CYBER: { bgTop: '#082032', bgBot: '#040d17', rim: '#38bdf8', motif: '#22d3ee' },
  PHANTOM: { bgTop: '#082032', bgBot: '#040d17', rim: '#38bdf8', motif: '#67e8f9' },
  DETROIT: { bgTop: '#1c1917', bgBot: '#0c0a09', rim: '#cbd5e1', motif: '#ef4444' },
  IRONCLAD: { bgTop: '#1c1917', bgBot: '#0c0a09', rim: '#cbd5e1', motif: '#f97316' }
};

/**
 * Generates a crisp metallic-rimmed enamel manufacturer shield crest texture (wholly owned APEX HORIZON brands).
 */
function getBrandCrestTexture(brandRaw: string): THREE.CanvasTexture {
  const brand = (brandRaw || 'APEX').toUpperCase();
  const hit = cachedBrandCrests.get(brand);
  if (hit) return hit;

  const pal = BRAND_CREST_PALETTES[brand] ?? BRAND_CREST_PALETTES.APEX;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 160);

  // Heraldic supercar shield silhouette
  const traceShield = (inset: number): void => {
    ctx.beginPath();
    ctx.moveTo(64, 10 + inset);
    ctx.lineTo(114 - inset, 22 + inset * 0.6);
    ctx.quadraticCurveTo(112 - inset, 98, 64, 150 - inset);
    ctx.quadraticCurveTo(16 + inset, 98, 14 + inset, 22 + inset * 0.6);
    ctx.closePath();
  };

  // Outer metallic gold/platinum bezel
  traceShield(0);
  ctx.fillStyle = pal.rim;
  ctx.fill();

  // Deep enamel inner field
  traceShield(7);
  const grad = ctx.createLinearGradient(0, 14, 0, 146);
  grad.addColorStop(0.0, pal.bgTop);
  grad.addColorStop(1.0, pal.bgBot);
  ctx.fillStyle = grad;
  ctx.fill();

  // Top header band with brand name
  ctx.fillStyle = pal.rim;
  ctx.fillRect(22, 24, 84, 20);
  ctx.fillStyle = '#090b10';
  ctx.font = 'bold 13px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(brand.slice(0, 9), 64, 34);

  // Stylized aerodynamic wing chevron emblem in center of shield
  ctx.fillStyle = pal.motif;
  ctx.beginPath();
  ctx.moveTo(64, 54);
  ctx.lineTo(96, 84);
  ctx.lineTo(82, 92);
  ctx.lineTo(64, 74);
  ctx.lineTo(46, 92);
  ctx.lineTo(32, 84);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(64, 84);
  ctx.lineTo(86, 106);
  ctx.lineTo(64, 128);
  ctx.lineTo(42, 106);
  ctx.closePath();
  ctx.fillStyle = pal.rim;
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedBrandCrests.set(brand, tex);
  return tex;
}

/**
 * Generates a wide brushed-chrome/champagne rear manufacturer script lettering texture.
 */
function getBrandWordmarkTexture(brandRaw: string): THREE.CanvasTexture {
  const brand = (brandRaw || 'APEX').toUpperCase();
  const hit = cachedBrandWordmarks.get(brand);
  if (hit) return hit;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 48;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 48);

  const spaced = brand.split('').join(' ');
  const grad = ctx.createLinearGradient(0, 8, 0, 40);
  grad.addColorStop(0.0, '#ffffff');
  grad.addColorStop(0.48, '#e2e8f0');
  grad.addColorStop(0.55, '#94a3b8');
  grad.addColorStop(1.0, '#f1f5f9');

  ctx.fillStyle = 'rgba(8, 10, 15, 0.72)';
  ctx.fillRect(10, 10, 236, 28);
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, 236, 28);

  ctx.fillStyle = grad;
  ctx.font = 'bold 20px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(spaced, 128, 25);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedBrandWordmarks.set(brand, tex);
  return tex;
}

// ---------------------------------------------------------------------------
// Chassis Parametric Specifications & Lofted Cross-Section Curves
// ---------------------------------------------------------------------------

type HeadlightStyle =
  | 'default'
  | 'y_blade'
  | 'c_line_quad'
  | 'katana'
  | 'split_suv'
  | 'crystal_eyebrow'
  | 'teardrop_dot'
  | 'oval_4dot'
  | 'boomerang'
  | 'plasma_bar'
  | 'quad_halo';

type TaillightStyle =
  | 'default'
  | 'y_blade'
  | 'full_laser'
  | 'twin_ring'
  | 'split_suv_bar'
  | 'ruby_vertical'
  | 'twin_vertical_blade'
  | 'porsche_bar'
  | 'quad_square'
  | 'plasma_bar'
  | 'racetrack';

type GrilleStyle =
  | 'default'
  | 'hex_aggressive'
  | 'horseshoe'
  | 'jdm_intercooler'
  | 'suv_wide'
  | 'pantheon'
  | 'megacar_aero'
  | 'gt_slat'
  | 'berlinetta'
  | 'concept_bar'
  | 'muscle_mouth';

type CanopyStyle =
  | 'default'
  | 'jet_teardrop'
  | 'suv_wagon'
  | 'coupe_fastback'
  | 'lux_executive'
  | 'concept_monolith';

interface ChassisSpec {
  id: ChassisId;
  baseLength: number;
  baseHalfWidthFront: number;
  baseHalfWidthMid: number;
  baseHalfWidthRear: number;
  wheelbase: number;
  frontTrackHalf: number;
  rearTrackHalf: number;
  frontRadius: number;
  rearRadius: number;
  frontTireW: number;
  rearTireW: number;
  floorClearance: number;
  noseY: number;
  noseDeckY: number;
  frontFenderPeakY: number;
  frontCenterValleyDepth: number; // >0 dips center hood below sculpted fenders
  centerPowerBulge: number;       // >0 raises center hood bulge (GT coupe / muscle)
  beltY: number;
  rearHaunchPeakY: number;
  rearCenterDeckY: number;
  rearTailY: number;
  sideScallopDepth: number;
  waistPinch: number;
  // Greenhouse coordinates (normalized fraction along length, 0 = nose, 1 = tail)
  wsBaseT: number;
  wsTopT: number;
  roofEndT: number;
  rearDeckEndT: number;
  wsBaseHalfW: number;
  roofHalfW: number;
  roofPeakY: number;
  openTop: boolean;
  hasSharkFin: boolean;
  hasRoofScoop: boolean;
  hasRearVanes: boolean;
  isLmp: boolean;
  // Extended v6 Luxury & Silhouette traits
  headlightStyle?: HeadlightStyle;
  taillightStyle?: TaillightStyle;
  grilleStyle?: GrilleStyle;
  canopyStyle?: CanopyStyle;
  roofRearDrop?: number;
  rimRadiusRatio?: number;
  wheelArchGapFront?: number;
  wheelArchGapRear?: number;
  noseBowScale?: number;
  noseMinWFrac?: number;
  tailMinWFrac?: number;
  tumblehomeFactor?: number;
  hasTwinFins?: boolean;
  hasRoofRails?: boolean;
  hasArchCladding?: boolean;
  hasCSideArch?: boolean;
  hasHoodVents?: boolean;
  hasFenderLouvers?: boolean;
  hasFlyingButtresses?: boolean;
  hasDeckHexVents?: boolean;
  hasHoodOrnament?: boolean;
  hasDucktail?: boolean;
  hasUnderSillGlow?: boolean;
  hasFrontDivePlanes?: boolean;
  isSuv?: boolean;
  isYokeWheel?: boolean;
  defaultExhaust?: ExhaustStyleId;
  exhaustHeightOffset?: number;
  roofMaterialType?: 'paint' | 'carbon' | 'glass';
}

const CHASSIS_SPECS: Record<ChassisId, ChassisSpec> = {
  valkyrie: {
    id: 'valkyrie',
    baseLength: 4.82,
    baseHalfWidthFront: 1.055,
    baseHalfWidthMid: 0.985,
    baseHalfWidthRear: 1.095,
    wheelbase: 2.74,
    frontTrackHalf: 0.90,
    rearTrackHalf: 0.92,
    frontRadius: 0.345,
    rearRadius: 0.37,
    frontTireW: 0.28,
    rearTireW: 0.34,
    floorClearance: 0.125,
    noseY: 0.22,
    noseDeckY: 0.45,
    frontFenderPeakY: 0.80,
    frontCenterValleyDepth: 0.065,
    centerPowerBulge: 0.0,
    beltY: 0.78,
    rearHaunchPeakY: 0.87,
    rearCenterDeckY: 0.77,
    rearTailY: 0.66,
    sideScallopDepth: 0.085,
    waistPinch: 0.095,
    wsBaseT: 0.28,
    wsTopT: 0.44,
    roofEndT: 0.60,
    rearDeckEndT: 0.91,
    wsBaseHalfW: 0.69,
    roofHalfW: 0.50,
    roofPeakY: 1.12,
    openTop: false,
    hasSharkFin: true,
    hasRoofScoop: true,
    hasRearVanes: true,
    isLmp: false
  },
  gt_apex: {
    id: 'gt_apex',
    baseLength: 4.56,
    baseHalfWidthFront: 1.02,
    baseHalfWidthMid: 0.985,
    baseHalfWidthRear: 1.06,
    wheelbase: 2.68,
    frontTrackHalf: 0.87,
    rearTrackHalf: 0.89,
    frontRadius: 0.345,
    rearRadius: 0.365,
    frontTireW: 0.27,
    rearTireW: 0.32,
    floorClearance: 0.145,
    noseY: 0.25,
    noseDeckY: 0.55,
    frontFenderPeakY: 0.82,
    frontCenterValleyDepth: 0.03,
    centerPowerBulge: 0.04,
    beltY: 0.86,
    rearHaunchPeakY: 0.91,
    rearCenterDeckY: 0.86,
    rearTailY: 0.76,
    sideScallopDepth: 0.055,
    waistPinch: 0.045,
    wsBaseT: 0.36,
    wsTopT: 0.51,
    roofEndT: 0.68,
    rearDeckEndT: 0.90,
    wsBaseHalfW: 0.78,
    roofHalfW: 0.64,
    roofPeakY: 1.25,
    openTop: false,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false
  },
  spyder_rs: {
    id: 'spyder_rs',
    baseLength: 4.62,
    baseHalfWidthFront: 1.04,
    baseHalfWidthMid: 0.975,
    baseHalfWidthRear: 1.08,
    wheelbase: 2.70,
    frontTrackHalf: 0.89,
    rearTrackHalf: 0.91,
    frontRadius: 0.345,
    rearRadius: 0.37,
    frontTireW: 0.28,
    rearTireW: 0.33,
    floorClearance: 0.135,
    noseY: 0.23,
    noseDeckY: 0.46,
    frontFenderPeakY: 0.79,
    frontCenterValleyDepth: 0.055,
    centerPowerBulge: 0.015,
    beltY: 0.79,
    rearHaunchPeakY: 0.86,
    rearCenterDeckY: 0.79,
    rearTailY: 0.68,
    sideScallopDepth: 0.075,
    waistPinch: 0.07,
    wsBaseT: 0.31,
    wsTopT: 0.45,
    roofEndT: 0.60,
    rearDeckEndT: 0.92,
    wsBaseHalfW: 0.73,
    roofHalfW: 0.60,
    roofPeakY: 1.07,
    openTop: true,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false
  },
  track_proto: {
    id: 'track_proto',
    baseLength: 4.88,
    baseHalfWidthFront: 1.065,
    baseHalfWidthMid: 1.015,
    baseHalfWidthRear: 1.095,
    wheelbase: 2.82,
    frontTrackHalf: 0.91,
    rearTrackHalf: 0.92,
    frontRadius: 0.345,
    rearRadius: 0.37,
    frontTireW: 0.30,
    rearTireW: 0.35,
    floorClearance: 0.12,
    noseY: 0.20,
    noseDeckY: 0.40,
    frontFenderPeakY: 0.83,
    frontCenterValleyDepth: 0.08,
    centerPowerBulge: 0.0,
    beltY: 0.79,
    rearHaunchPeakY: 0.87,
    rearCenterDeckY: 0.75,
    rearTailY: 0.63,
    sideScallopDepth: 0.075,
    waistPinch: 0.065,
    wsBaseT: 0.26,
    wsTopT: 0.42,
    roofEndT: 0.57,
    rearDeckEndT: 0.92,
    wsBaseHalfW: 0.54,
    roofHalfW: 0.40,
    roofPeakY: 1.13,
    openTop: false,
    hasSharkFin: true,
    hasRoofScoop: true,
    hasRearVanes: true,
    isLmp: true,
    roofMaterialType: 'paint',
    isYokeWheel: true,
    defaultExhaust: 'dual'
  },
  solaris_v12: {
    id: 'solaris_v12',
    baseLength: 4.92,
    baseHalfWidthFront: 1.05,
    baseHalfWidthMid: 1.01,
    baseHalfWidthRear: 1.09,
    wheelbase: 2.72,
    frontTrackHalf: 0.90,
    rearTrackHalf: 0.92,
    frontRadius: 0.34,
    rearRadius: 0.365,
    frontTireW: 0.28,
    rearTireW: 0.34,
    floorClearance: 0.12,
    noseY: 0.21,
    noseDeckY: 0.42,
    frontFenderPeakY: 0.80,
    frontCenterValleyDepth: 0.068,
    centerPowerBulge: 0.0,
    beltY: 0.78,
    rearHaunchPeakY: 0.87,
    rearCenterDeckY: 0.78,
    rearTailY: 0.68,
    sideScallopDepth: 0.095,
    waistPinch: 0.088,
    wsBaseT: 0.26,
    wsTopT: 0.45,
    roofEndT: 0.60,
    rearDeckEndT: 0.92,
    wsBaseHalfW: 0.70,
    roofHalfW: 0.51,
    roofPeakY: 1.09,
    openTop: false,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false,
    headlightStyle: 'y_blade',
    taillightStyle: 'y_blade',
    grilleStyle: 'hex_aggressive',
    canopyStyle: 'coupe_fastback',
    noseBowScale: 1.48,
    tumblehomeFactor: 1.12,
    hasDeckHexVents: true,
    hasFrontDivePlanes: true,
    isYokeWheel: true,
    defaultExhaust: 'center_titanium',
    exhaustHeightOffset: 0.13,
    roofMaterialType: 'carbon'
  },
  aether_gt: {
    id: 'aether_gt',
    baseLength: 4.68,
    baseHalfWidthFront: 1.06,
    baseHalfWidthMid: 1.03,
    baseHalfWidthRear: 1.09,
    wheelbase: 2.72,
    frontTrackHalf: 0.90,
    rearTrackHalf: 0.92,
    frontRadius: 0.35,
    rearRadius: 0.375,
    frontTireW: 0.28,
    rearTireW: 0.35,
    floorClearance: 0.13,
    noseY: 0.24,
    noseDeckY: 0.50,
    frontFenderPeakY: 0.84,
    frontCenterValleyDepth: 0.042,
    centerPowerBulge: 0.025,
    beltY: 0.83,
    rearHaunchPeakY: 0.91,
    rearCenterDeckY: 0.82,
    rearTailY: 0.72,
    sideScallopDepth: 0.072,
    waistPinch: 0.055,
    wsBaseT: 0.30,
    wsTopT: 0.46,
    roofEndT: 0.63,
    rearDeckEndT: 0.93,
    wsBaseHalfW: 0.74,
    roofHalfW: 0.56,
    roofPeakY: 1.18,
    openTop: false,
    hasSharkFin: true,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false,
    headlightStyle: 'c_line_quad',
    taillightStyle: 'full_laser',
    grilleStyle: 'horseshoe',
    canopyStyle: 'default',
    noseBowScale: 1.25,
    tumblehomeFactor: 0.92,
    hasCSideArch: true,
    defaultExhaust: 'quad',
    roofMaterialType: 'carbon'
  },
  kuro_drift: {
    id: 'kuro_drift',
    baseLength: 4.52,
    baseHalfWidthFront: 1.05,
    baseHalfWidthMid: 0.99,
    baseHalfWidthRear: 1.08,
    wheelbase: 2.62,
    frontTrackHalf: 0.92,
    rearTrackHalf: 0.94,
    frontRadius: 0.34,
    rearRadius: 0.355,
    frontTireW: 0.28,
    rearTireW: 0.32,
    floorClearance: 0.13,
    noseY: 0.23,
    noseDeckY: 0.52,
    frontFenderPeakY: 0.81,
    frontCenterValleyDepth: 0.032,
    centerPowerBulge: 0.038,
    beltY: 0.84,
    rearHaunchPeakY: 0.88,
    rearCenterDeckY: 0.84,
    rearTailY: 0.75,
    sideScallopDepth: 0.068,
    waistPinch: 0.06,
    wsBaseT: 0.35,
    wsTopT: 0.50,
    roofEndT: 0.66,
    rearDeckEndT: 0.91,
    wsBaseHalfW: 0.76,
    roofHalfW: 0.62,
    roofPeakY: 1.22,
    openTop: false,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false,
    headlightStyle: 'katana',
    taillightStyle: 'twin_ring',
    grilleStyle: 'jdm_intercooler',
    canopyStyle: 'coupe_fastback',
    roofRearDrop: 0.08,
    noseBowScale: 0.85,
    tumblehomeFactor: 0.82,
    hasDucktail: true,
    defaultExhaust: 'dual',
    roofMaterialType: 'paint'
  },
  titan_e_suv: {
    id: 'titan_e_suv',
    baseLength: 5.02,
    baseHalfWidthFront: 1.04,
    baseHalfWidthMid: 1.03,
    baseHalfWidthRear: 1.06,
    wheelbase: 3.00,
    frontTrackHalf: 0.89,
    rearTrackHalf: 0.90,
    frontRadius: 0.42,
    rearRadius: 0.43,
    frontTireW: 0.29,
    rearTireW: 0.32,
    floorClearance: 0.24,
    noseY: 0.34,
    noseDeckY: 0.90,
    frontFenderPeakY: 1.06,
    frontCenterValleyDepth: 0.025,
    centerPowerBulge: 0.042,
    beltY: 1.08,
    rearHaunchPeakY: 1.12,
    rearCenterDeckY: 1.06,
    rearTailY: 1.02,
    sideScallopDepth: 0.045,
    waistPinch: 0.022,
    wsBaseT: 0.35,
    wsTopT: 0.48,
    roofEndT: 0.82,
    rearDeckEndT: 0.96,
    wsBaseHalfW: 0.84,
    roofHalfW: 0.72,
    roofPeakY: 1.56,
    openTop: false,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false,
    isSuv: true,
    headlightStyle: 'split_suv',
    taillightStyle: 'split_suv_bar',
    grilleStyle: 'suv_wide',
    canopyStyle: 'suv_wagon',
    roofRearDrop: 0.03,
    rimRadiusRatio: 0.64,
    wheelArchGapFront: 0.070,
    wheelArchGapRear: 0.072,
    noseBowScale: 0.45,
    noseMinWFrac: 0.86,
    tailMinWFrac: 0.88,
    tumblehomeFactor: 0.48,
    hasRoofRails: true,
    hasArchCladding: true,
    defaultExhaust: 'quad',
    roofMaterialType: 'paint'
  },
  monarch_lux: {
    id: 'monarch_lux',
    baseLength: 5.12,
    baseHalfWidthFront: 1.02,
    baseHalfWidthMid: 1.00,
    baseHalfWidthRear: 1.03,
    wheelbase: 3.12,
    frontTrackHalf: 0.86,
    rearTrackHalf: 0.87,
    frontRadius: 0.375,
    rearRadius: 0.38,
    frontTireW: 0.26,
    rearTireW: 0.29,
    floorClearance: 0.165,
    noseY: 0.26,
    noseDeckY: 0.72,
    frontFenderPeakY: 0.91,
    frontCenterValleyDepth: 0.015,
    centerPowerBulge: 0.025,
    beltY: 0.93,
    rearHaunchPeakY: 0.95,
    rearCenterDeckY: 0.90,
    rearTailY: 0.82,
    sideScallopDepth: 0.028,
    waistPinch: 0.018,
    wsBaseT: 0.42,
    wsTopT: 0.56,
    roofEndT: 0.74,
    rearDeckEndT: 0.94,
    wsBaseHalfW: 0.79,
    roofHalfW: 0.67,
    roofPeakY: 1.32,
    openTop: false,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false,
    headlightStyle: 'crystal_eyebrow',
    taillightStyle: 'ruby_vertical',
    grilleStyle: 'pantheon',
    canopyStyle: 'lux_executive',
    roofRearDrop: 0.05,
    rimRadiusRatio: 0.66,
    wheelArchGapFront: 0.052,
    wheelArchGapRear: 0.054,
    noseBowScale: 0.32,
    noseMinWFrac: 0.88,
    tailMinWFrac: 0.84,
    tumblehomeFactor: 0.55,
    hasHoodOrnament: true,
    defaultExhaust: 'dual',
    roofMaterialType: 'paint'
  },
  nordic_jesko: {
    id: 'nordic_jesko',
    baseLength: 4.78,
    baseHalfWidthFront: 1.05,
    baseHalfWidthMid: 0.99,
    baseHalfWidthRear: 1.08,
    wheelbase: 2.74,
    frontTrackHalf: 0.90,
    rearTrackHalf: 0.92,
    frontRadius: 0.345,
    rearRadius: 0.37,
    frontTireW: 0.28,
    rearTireW: 0.34,
    floorClearance: 0.12,
    noseY: 0.21,
    noseDeckY: 0.44,
    frontFenderPeakY: 0.81,
    frontCenterValleyDepth: 0.068,
    centerPowerBulge: 0.0,
    beltY: 0.79,
    rearHaunchPeakY: 0.88,
    rearCenterDeckY: 0.78,
    rearTailY: 0.67,
    sideScallopDepth: 0.088,
    waistPinch: 0.09,
    wsBaseT: 0.27,
    wsTopT: 0.44,
    roofEndT: 0.58,
    rearDeckEndT: 0.92,
    wsBaseHalfW: 0.66,
    roofHalfW: 0.48,
    roofPeakY: 1.13,
    openTop: false,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false,
    headlightStyle: 'teardrop_dot',
    taillightStyle: 'twin_vertical_blade',
    grilleStyle: 'megacar_aero',
    canopyStyle: 'jet_teardrop',
    roofRearDrop: 0.06,
    noseBowScale: 1.42,
    tumblehomeFactor: 1.08,
    hasTwinFins: true,
    hasFrontDivePlanes: true,
    isYokeWheel: true,
    defaultExhaust: 'center_titanium',
    exhaustHeightOffset: 0.05,
    roofMaterialType: 'glass'
  },
  stuttgart_99x: {
    id: 'stuttgart_99x',
    baseLength: 4.58,
    baseHalfWidthFront: 1.01,
    baseHalfWidthMid: 0.96,
    baseHalfWidthRear: 1.07,
    wheelbase: 2.52,
    frontTrackHalf: 0.87,
    rearTrackHalf: 0.91,
    frontRadius: 0.345,
    rearRadius: 0.365,
    frontTireW: 0.27,
    rearTireW: 0.33,
    floorClearance: 0.13,
    noseY: 0.24,
    noseDeckY: 0.49,
    frontFenderPeakY: 0.84,
    frontCenterValleyDepth: 0.095,
    centerPowerBulge: 0.0,
    beltY: 0.82,
    rearHaunchPeakY: 0.90,
    rearCenterDeckY: 0.81,
    rearTailY: 0.72,
    sideScallopDepth: 0.055,
    waistPinch: 0.072,
    wsBaseT: 0.33,
    wsTopT: 0.47,
    roofEndT: 0.62,
    rearDeckEndT: 0.93,
    wsBaseHalfW: 0.74,
    roofHalfW: 0.59,
    roofPeakY: 1.24,
    openTop: false,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false,
    headlightStyle: 'oval_4dot',
    taillightStyle: 'porsche_bar',
    grilleStyle: 'gt_slat',
    canopyStyle: 'coupe_fastback',
    roofRearDrop: 0.14,
    noseBowScale: 0.92,
    tumblehomeFactor: 0.98,
    hasFenderLouvers: true,
    defaultExhaust: 'dual',
    roofMaterialType: 'carbon'
  },
  maranello_sf: {
    id: 'maranello_sf',
    baseLength: 4.74,
    baseHalfWidthFront: 1.03,
    baseHalfWidthMid: 0.99,
    baseHalfWidthRear: 1.07,
    wheelbase: 2.68,
    frontTrackHalf: 0.88,
    rearTrackHalf: 0.90,
    frontRadius: 0.345,
    rearRadius: 0.37,
    frontTireW: 0.27,
    rearTireW: 0.33,
    floorClearance: 0.125,
    noseY: 0.22,
    noseDeckY: 0.47,
    frontFenderPeakY: 0.81,
    frontCenterValleyDepth: 0.06,
    centerPowerBulge: 0.015,
    beltY: 0.80,
    rearHaunchPeakY: 0.88,
    rearCenterDeckY: 0.80,
    rearTailY: 0.70,
    sideScallopDepth: 0.082,
    waistPinch: 0.075,
    wsBaseT: 0.30,
    wsTopT: 0.46,
    roofEndT: 0.62,
    rearDeckEndT: 0.92,
    wsBaseHalfW: 0.72,
    roofHalfW: 0.54,
    roofPeakY: 1.15,
    openTop: false,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false,
    headlightStyle: 'boomerang',
    taillightStyle: 'quad_square',
    grilleStyle: 'berlinetta',
    canopyStyle: 'default',
    noseBowScale: 1.18,
    tumblehomeFactor: 1.05,
    hasFlyingButtresses: true,
    defaultExhaust: 'center_titanium',
    exhaustHeightOffset: 0.14,
    roofMaterialType: 'paint'
  },
  cyber_phantom: {
    id: 'cyber_phantom',
    baseLength: 4.94,
    baseHalfWidthFront: 1.04,
    baseHalfWidthMid: 1.02,
    baseHalfWidthRear: 1.05,
    wheelbase: 2.92,
    frontTrackHalf: 0.90,
    rearTrackHalf: 0.91,
    frontRadius: 0.35,
    rearRadius: 0.365,
    frontTireW: 0.28,
    rearTireW: 0.32,
    floorClearance: 0.12,
    noseY: 0.22,
    noseDeckY: 0.46,
    frontFenderPeakY: 0.82,
    frontCenterValleyDepth: 0.025,
    centerPowerBulge: 0.0,
    beltY: 0.78,
    rearHaunchPeakY: 0.86,
    rearCenterDeckY: 0.77,
    rearTailY: 0.69,
    sideScallopDepth: 0.032,
    waistPinch: 0.035,
    wsBaseT: 0.25,
    wsTopT: 0.44,
    roofEndT: 0.62,
    rearDeckEndT: 0.96,
    wsBaseHalfW: 0.70,
    roofHalfW: 0.54,
    roofPeakY: 1.07,
    openTop: false,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false,
    headlightStyle: 'plasma_bar',
    taillightStyle: 'plasma_bar',
    grilleStyle: 'concept_bar',
    canopyStyle: 'concept_monolith',
    roofRearDrop: 0.08,
    noseBowScale: 1.38,
    tumblehomeFactor: 1.18,
    hasUnderSillGlow: true,
    isYokeWheel: true,
    defaultExhaust: 'dual',
    roofMaterialType: 'glass'
  },
  detroit_viper: {
    id: 'detroit_viper',
    baseLength: 4.88,
    baseHalfWidthFront: 1.05,
    baseHalfWidthMid: 1.02,
    baseHalfWidthRear: 1.08,
    wheelbase: 2.86,
    frontTrackHalf: 0.90,
    rearTrackHalf: 0.92,
    frontRadius: 0.36,
    rearRadius: 0.37,
    frontTireW: 0.29,
    rearTireW: 0.34,
    floorClearance: 0.15,
    noseY: 0.26,
    noseDeckY: 0.68,
    frontFenderPeakY: 0.89,
    frontCenterValleyDepth: 0.015,
    centerPowerBulge: 0.085,
    beltY: 0.93,
    rearHaunchPeakY: 0.97,
    rearCenterDeckY: 0.90,
    rearTailY: 0.84,
    sideScallopDepth: 0.042,
    waistPinch: 0.025,
    wsBaseT: 0.38,
    wsTopT: 0.52,
    roofEndT: 0.69,
    rearDeckEndT: 0.93,
    wsBaseHalfW: 0.80,
    roofHalfW: 0.67,
    roofPeakY: 1.29,
    openTop: false,
    hasSharkFin: false,
    hasRoofScoop: false,
    hasRearVanes: false,
    isLmp: false,
    headlightStyle: 'quad_halo',
    taillightStyle: 'racetrack',
    grilleStyle: 'muscle_mouth',
    canopyStyle: 'default',
    roofRearDrop: 0.06,
    rimRadiusRatio: 0.67,
    noseBowScale: 0.42,
    noseMinWFrac: 0.87,
    tailMinWFrac: 0.86,
    tumblehomeFactor: 0.52,
    hasHoodVents: true,
    defaultExhaust: 'quad',
    roofMaterialType: 'paint'
  }
};

interface ComputedDims {
  spec: ChassisSpec;
  length: number;
  halfLen: number;
  zMin: number;
  zMax: number;
  zFrontAxle: number;
  zRearAxle: number;
  widthScale: number;
  lengthScale: number;
  rideOffset: number;
  frontTrackHalf: number;
  rearTrackHalf: number;
  halfWidthFront: number;
  halfWidthMid: number;
  halfWidthRear: number;
  maxHalfWidth: number;
}

interface BodyStation {
  z: number;
  t: number;                 // 0 (front nose) .. 1 (rear tail)
  halfWidthLow: number;      // bottom outer sill width
  halfWidthMid: number;      // widest fender/body bulge
  halfWidthDeck: number;     // upper deck shoulder edge width
  yFloor: number;            // flat center underbody height
  yRocker: number;           // outer bottom edge height (curves smoothly over wheel arches)
  yWaist: number;            // height of maximum body width
  yShoulder: number;         // outer fender/beltline crest height
  yCenterDeck: number;       // hood / cockpit floor / engine deck center height
  fenderCrown: number;       // gentle height rise of outer fender crest above center valley
  powerBulge: number;        // central hood/deck bulge height
  sideScallop: number;       // subtle concave aero air-curtain indent along mid flanks
  cockpitDip: number;        // recessed cabin opening depth inside center deck
  archLipFlare: number;      // subtle outward flare along wheel-arch lips
  archActive: number;        // 0..1 proximity inside wheel arch opening
}

function computeBodyDims(car: CarBuild): ComputedDims {
  const spec = CHASSIS_SPECS[car.chassis] ?? CHASSIS_SPECS.valkyrie;
  const cfg = car.bodyConfig;
  const widthScale = cfg.bodyWidth === 2 ? 1.06 : cfg.bodyWidth === 0 ? 0.94 : 1.0;
  const lengthScale = cfg.wheelbase === 2 ? 1.06 : cfg.wheelbase === 0 ? 0.94 : 1.0;
  const rideOffset = cfg.rideHeight === 0 ? 0 : cfg.rideHeight === 1 ? 0.055 : 0.11;

  const length = spec.baseLength * lengthScale;
  const halfLen = length * 0.5;
  const wheelbase = spec.wheelbase * lengthScale;
  const zFrontAxle = -wheelbase * 0.5;
  const zRearAxle = wheelbase * 0.5;

  const halfWidthFront = spec.baseHalfWidthFront * widthScale;
  const halfWidthMid = spec.baseHalfWidthMid * widthScale;
  const halfWidthRear = spec.baseHalfWidthRear * widthScale;

  return {
    spec,
    length,
    halfLen,
    zMin: -halfLen,
    zMax: halfLen,
    zFrontAxle,
    zRearAxle,
    widthScale,
    lengthScale,
    rideOffset,
    frontTrackHalf: spec.frontTrackHalf * widthScale,
    rearTrackHalf: spec.rearTrackHalf * widthScale,
    halfWidthFront,
    halfWidthMid,
    halfWidthRear,
    maxHalfWidth: Math.max(halfWidthFront, halfWidthMid, halfWidthRear)
  };
}

/** Plan-view Z bow so the front nose and rear fascia wrap smoothly backward/forward at outer corners. */
function computePlanBowZ(t: number, xFracAbs: number, bowScale = 1.0): number {
  const noseWeight = Math.pow(1 - smoothstep(0.0, 0.22, t), 1.6);
  const tailWeight = Math.pow(smoothstep(0.78, 1.0, t), 1.6);
  const bow = Math.min(1, xFracAbs * xFracAbs);
  return (noseWeight * bow * 0.18 - tailWeight * bow * 0.10) * bowScale;
}

/** Smooth wheel-arch elliptical clearance curve along the lower rocker edge. */
function computeWheelArchLift(
  z: number,
  yRockerBase: number,
  dims: ComputedDims
): { archY: number; flare: number; active: number } {
  const { spec, zFrontAxle, zRearAxle, rideOffset } = dims;

  let archY = yRockerBase;
  let flare = 0;
  let active = 0;

  // Front arch cutout (tight supercar gap or generous SUV gap with clearance for clamped bump + roll)
  const gapF = spec.wheelArchGapFront ?? 0.048;
  const rFz = spec.frontRadius + gapF;
  const rFy = spec.frontRadius + gapF + rideOffset * 0.28;
  const dFz = (z - zFrontAxle) / rFz;
  if (Math.abs(dFz) < 1.0) {
    const h = Math.sqrt(Math.max(0, 1 - dFz * dFz));
    const yCut = spec.frontRadius + h * rFy - 0.012;
    if (yCut > archY) {
      archY = yCut;
      active = Math.max(active, h);
      flare = Math.max(flare, smoothstep(0.0, 0.85, h) * (spec.hasArchCladding ? 0.028 : 0.012));
    }
  } else if (Math.abs(dFz) < 1.32) {
    const lip = 1 - smoothstep(1.0, 1.32, Math.abs(dFz));
    flare = Math.max(flare, lip * (spec.hasArchCladding ? 0.018 : 0.008));
  }

  // Rear arch cutout
  const gapR = spec.wheelArchGapRear ?? 0.052;
  const rRz = spec.rearRadius + gapR;
  const rRy = spec.rearRadius + gapR + rideOffset * 0.28;
  const dRz = (z - zRearAxle) / rRz;
  if (Math.abs(dRz) < 1.0) {
    const h = Math.sqrt(Math.max(0, 1 - dRz * dRz));
    const yCut = spec.rearRadius + h * rRy - 0.012;
    if (yCut > archY) {
      archY = yCut;
      active = Math.max(active, h);
      flare = Math.max(flare, smoothstep(0.0, 0.85, h) * (spec.hasArchCladding ? 0.030 : 0.014));
    }
  } else if (Math.abs(dRz) < 1.32) {
    const lip = 1 - smoothstep(1.0, 1.32, Math.abs(dRz));
    flare = Math.max(flare, lip * (spec.hasArchCladding ? 0.020 : 0.010));
  }

  return { archY, flare, active };
}

/** Smooth C2 parametric evaluation of the automotive cross-section at longitudinal coordinate z. */
function evaluateBodyStation(z: number, dims: ComputedDims): BodyStation {
  const { spec, zMin, length, zFrontAxle, zRearAxle, rideOffset, widthScale } = dims;
  const t = clamp01((z - zMin) / length);
  const tF = (zFrontAxle - zMin) / length;
  const tR = (zRearAxle - zMin) / length;

  // Silky smooth rounded nose & tail planform (no sharp kinks, never degenerate!)
  const noseBlend = smoothstep(0.0, 0.14, t);
  const tailBlend = smoothstep(1.0, 0.86, t);
  const planMask = noseBlend * tailBlend;

  // Smooth coke-bottle width profile tucked neatly over front & rear track widths
  const frontFlare = bell(t, tF, 0.19);
  const rearFlare = bell(t, tR, 0.23);
  const midWaist = bell(t, (tF + tR) * 0.5, 0.21);

  let halfWidthMid = lerp(dims.halfWidthMid, dims.halfWidthFront, frontFlare * 0.88);
  halfWidthMid = lerp(halfWidthMid, dims.halfWidthRear, rearFlare * 0.94);
  halfWidthMid *= 1 - midWaist * spec.waistPinch * 0.28;

  // Guarantee tires fit cleanly tucked inside fenders across both axles
  const minFrontClear = dims.frontTrackHalf + spec.frontTireW * 0.5 + 0.018;
  const minRearClear = dims.rearTrackHalf + spec.rearTireW * 0.5 + 0.018;
  halfWidthMid = Math.max(halfWidthMid, lerp(halfWidthMid, minFrontClear, bell(t, tF, 0.14)));
  halfWidthMid = Math.max(halfWidthMid, lerp(halfWidthMid, minRearClear, bell(t, tR, 0.14)));

  // Smooth bumper corner taper (minimum non-degenerate nose width >= 0.58m!)
  const noseMinW = Math.max(0.58, dims.halfWidthFront * (spec.noseMinWFrac ?? 0.70));
  const tailMinW = Math.max(0.66, dims.halfWidthRear * (spec.tailMinWFrac ?? 0.78));
  if (t < 0.12) {
    halfWidthMid = lerp(noseMinW, halfWidthMid, smoothstep(0.0, 0.12, t));
  }
  if (t > 0.88) {
    halfWidthMid = lerp(halfWidthMid, tailMinW, smoothstep(0.88, 1.0, t));
  }

  // Longitudinal elevation curves (strictly C2 continuous — no piecewise jumps!)
  const yFloor = spec.floorClearance + rideOffset;
  const noseLift = (1 - smoothstep(0.0, 0.11, t)) * (spec.isSuv ? 0.065 : 0.045);
  const rearDiffuserKick = smoothstep(0.84, 1.0, t) * (spec.isSuv ? 0.14 : 0.12);
  const yRockerBase = yFloor + noseLift + rearDiffuserKick;

  const { archY, flare, active } = computeWheelArchLift(z, yRockerBase, dims);

  // Under-tuck fades smoothly to flush inside wheel-arch lips so the arch never collapses into the tire
  const tumble = spec.tumblehomeFactor ?? 1.0;
  const underTuck = (spec.isLmp ? 0.032 : 0.052 * clamp(tumble, 0.45, 1.2)) * (0.55 + 0.45 * planMask) * (1 - active * 0.85);
  const halfWidthLow = Math.max(0.42, halfWidthMid - underTuck);
  const shoulderInset = lerp(0.085, 0.14, midWaist) * widthScale * clamp(tumble, 0.45, 1.15) * (0.55 + 0.45 * planMask);
  const halfWidthDeck = Math.max(0.36, halfWidthMid - shoulderInset);

  // Silky flowing shoulder line: low nose -> gently arched front fender -> sleek waist -> muscular haunch -> tail
  const noseDrop = (1 - smoothstep(0.0, tF, t)) * (spec.frontFenderPeakY - (spec.noseDeckY - 0.02));
  const frontToBelt = smoothstep(tF, tF + 0.18, t) * (spec.frontFenderPeakY - spec.beltY);
  const haunchRise = smoothstep(tF + 0.10, tR, t) * (spec.rearHaunchPeakY - spec.beltY);
  const tailDrop = smoothstep(tR + 0.04, 1.0, t) * (spec.rearHaunchPeakY - spec.rearTailY);
  const midFlow = bell(t, (tF + tR) * 0.48, 0.22) * (spec.isLmp ? 0.04 : 0.025);
  const yShoulder =
    spec.frontFenderPeakY - noseDrop - frontToBelt - midFlow + haunchRise - tailDrop + rideOffset;

  // Smooth continuous center deck line (no sharp if/else seam at windshield cowl!)
  const hoodT = smoothstep(0.0, spec.wsBaseT, t);
  const frontHoodY = lerp(spec.noseDeckY, spec.beltY - (spec.isLmp ? 0.06 : 0.02), Math.pow(hoodT, 0.82));
  const rearSlopeT = smoothstep(spec.roofEndT - 0.06, 1.0, t);
  const rearDeckY = lerp(spec.rearCenterDeckY + 0.02, spec.rearTailY - 0.025, Math.pow(rearSlopeT, 1.15));
  const deckBlend = smoothstep(spec.wsBaseT - 0.04, spec.roofEndT - 0.02, t);
  const yCenterDeck = lerp(frontHoodY, rearDeckY, deckBlend) + rideOffset;

  // Gentle, silky automotive fender crown (fades cleanly to zero at nose tip so bumper stays smooth!)
  const noseFade = smoothstep(0.0, 0.09, t);
  const frontCrownW = bell(t, tF, 0.24) * noseFade;
  const rearCrownW = bell(t, tR, 0.24) * (1 - smoothstep(0.94, 1.0, t) * 0.55);
  const fenderCrown =
    frontCrownW * spec.frontCenterValleyDepth +
    rearCrownW * Math.min(0.065, Math.max(0.025, (spec.rearHaunchPeakY - spec.rearCenterDeckY) * 0.6));

  // Classic front-mid GT center power bulge on hood
  const powerBulge = spec.centerPowerBulge * bell(t, 0.21, 0.14);

  // Subtle side aero scallop behind front wheel arch
  const scallopZone = smoothstep(tF + 0.09, tF + 0.22, t) * (1 - smoothstep(tR - 0.20, tR - 0.04, t));
  const sideScallop = spec.sideScallopDepth * widthScale * scallopZone;

  // Recessed cockpit tub opening so interior seats/dash never clip through body shell
  const cabinStart = spec.wsBaseT + 0.02;
  const cabinEnd = spec.openTop ? spec.roofEndT + 0.02 : spec.roofEndT - 0.03;
  const cockpitDip =
    smoothstep(cabinStart - 0.03, cabinStart + 0.05, t) *
    (1 - smoothstep(cabinEnd - 0.05, cabinEnd + 0.03, t)) *
    (spec.openTop ? 0.34 : spec.isSuv ? 0.22 : 0.26);

  // Keep a smooth painted fender brow >= 0.060m thick above every wheel arch!
  const yRocker = Math.min(archY, yShoulder - 0.060);
  const yWaist = lerp(yFloor + 0.08, yShoulder - 0.05, 0.48);

  return {
    z,
    t,
    halfWidthLow,
    halfWidthMid: halfWidthMid + flare * 0.35,
    halfWidthDeck: halfWidthDeck + flare * 0.12,
    yFloor,
    yRocker,
    yWaist,
    yShoulder,
    yCenterDeck,
    fenderCrown,
    powerBulge,
    sideScallop,
    cockpitDip,
    archLipFlare: flare,
    archActive: active
  };
}

/**
 * Evaluates outer side-flank X coordinate strictly as a function of ABSOLUTE elevation y
 * (NOT normalized rocker->shoulder fraction) so horizontal reflection lines flow straight and
 * silky-smooth right over wheel arches with zero pinched shading!
 */
function evalFlankX(st: BodyStation, y: number, dims: ComputedDims): number {
  const yBase = st.yFloor;
  const yTop = Math.max(yBase + 0.08, st.yShoulder);
  const uH = clamp01((y - yBase) / (yTop - yBase));

  // Smooth C1 automotive tumblehome & lower rocker curve
  const swell = Math.sin(uH * Math.PI * 0.80);
  const rawX = lerp(st.halfWidthLow, st.halfWidthMid, swell);
  const topRounded = lerp(rawX, st.halfWidthDeck, Math.pow(smoothstep(0.62, 1.0, uH), 1.35));

  // Subtle side aero scallop channel centered cleanly at constant body elevation
  const scallopShape = Math.sin(uH * Math.PI) * Math.max(0, 1 - Math.abs(uH - 0.48) * 1.45);
  const flareBias = st.archActive * smoothstep(0.25, 0.75, uH) * st.archLipFlare * 0.4;
  return Math.max(
    dims.spec.isLmp ? 0.34 : 0.38,
    topRounded - st.sideScallop * scallopShape * 0.82 + flareBias
  );
}

/**
 * Evaluates a point on the upper deck surface of a station given `uFrac` in [-1, 1]
 * (0 = center, ±1 = outer deck shoulder). Used for flush lights, mirrors, seams & glass!
 */
function sampleDeckHeight(st: BodyStation, uFrac: number, spec: ChassisSpec): number {
  const a = Math.abs(uFrac); // 0 center .. 1 outer shoulder
  // Subtle, silky valley-to-fender sculptural contour (never a jagged mountain peak!)
  const fenderProfile = bell(a, 0.70, 0.46) * st.fenderCrown;
  const bulge = (1 - smoothstep(0.0, 0.40, a)) * st.powerBulge;
  const baseY = lerp(st.yCenterDeck, st.yShoulder, Math.pow(a, spec.isLmp ? 2.0 : 1.7));

  // Recessed cockpit trough inside center width
  let recess = 0;
  if (st.cockpitDip > 0.001) {
    const innerEdge = spec.openTop ? 0.74 : spec.isLmp ? 0.56 : 0.70;
    const inCockpit = 1 - smoothstep(innerEdge - 0.08, innerEdge + 0.06, a);
    recess = st.cockpitDip * inCockpit;
  }

  return baseY + fenderProfile + bulge - recess;
}

/** Returns world point (x, y, z) on the sculpted upper deck at longitudinal t ∈ [0,1] and lateral uFrac ∈ [-1,1]. */
function sampleSurfacePoint(dims: ComputedDims, t: number, uFrac: number, normalOffset = 0): THREE.Vector3 {
  const tc = clamp01(t);
  const zBase = dims.zMin + tc * dims.length;
  const st = evaluateBodyStation(zBase, dims);
  const x = uFrac * st.halfWidthDeck;
  const y = sampleDeckHeight(st, uFrac, dims.spec) + normalOffset;
  const z = zBase + computePlanBowZ(tc, Math.abs(uFrac), dims.spec.noseBowScale ?? 1.0);
  return new THREE.Vector3(x, y, z);
}

/** Returns world point (x, y, z) on the sculpted outer side flank at t ∈ [0,1] and vertical v ∈ [0,1] (0=rocker, 1=shoulder). */
function sampleSidePoint(dims: ComputedDims, t: number, side: -1 | 1, v: number, outwardOffset = 0): THREE.Vector3 {
  const tc = clamp01(t);
  const zBase = dims.zMin + tc * dims.length;
  const st = evaluateBodyStation(zBase, dims);
  const sv = clamp01(v);
  const y = lerp(st.yRocker, st.yShoulder, sv);
  const xAbs = evalFlankX(st, y, dims) + outwardOffset;
  const z = zBase + computePlanBowZ(tc, 1.0, dims.spec.noseBowScale ?? 1.0);
  return new THREE.Vector3(side * xAbs, y, z);
}

/**
 * Generates smooth, evenly spaced longitudinal z stations with gentle cosine rounding
 * right inside the nose and tail bumper tips for silky-smooth clearcoat reflections.
 */
function generateBodyZStations(dims: ComputedDims, highDetail: boolean): number[] {
  const n = highDetail ? 48 : 30;
  const zs: number[] = [];
  for (let i = 0; i <= n; i++) {
    // Subtle cosine bias gives gently denser spacing at nose & tail rounding without abrupt jumps!
    const u = i / n;
    const t = lerp(u, 0.5 - 0.5 * Math.cos(u * Math.PI), 0.32);
    zs.push(dims.zMin + t * dims.length);
  }
  return zs;
}

/**
 * Builds the closed sculpted multi-section lofted automotive body shell.
 * Ring vertex count is captured directly from the emitted point array (zero off-by-one twist risk!).
 * Separate non-shared front/rear domed bumper caps guarantee clean outward normals & zero black walls.
 */
function buildLoftedBodyShell(dims: ComputedDims, highDetail: boolean): THREE.BufferGeometry {
  const zStations = generateBodyZStations(dims, highDetail);
  const nZ = zStations.length;
  const nWallSide = highDetail ? 8 : 5;
  const nDeckHalf = highDetail ? 10 : 6;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const innerArchHalfW = Math.min(dims.frontTrackHalf, dims.rearTrackHalf) - 0.22;
  const uvHalfSpan = dims.maxHalfWidth * 1.12;

  interface RingPt {
    x: number;
    y: number;
    z: number;
    u: number;
    v: number;
  }

  const rings: RingPt[][] = [];

  for (let i = 0; i < nZ; i++) {
    const zBase = zStations[i];
    const st = evaluateBodyStation(zBase, dims);
    const archEdgeX = Math.min(st.halfWidthLow * 0.84, Math.max(0.42, innerArchHalfW));

    const makePt = (x: number, y: number, uFracAbs: number, uOverride?: number): RingPt => {
      const z = zBase + computePlanBowZ(st.t, uFracAbs, dims.spec.noseBowScale ?? 1.0);
      const u = uOverride !== undefined ? uOverride : clamp01(0.5 + x / (uvHalfSpan * 2));
      return { x, y, z, u, v: st.t };
    };

    const ring: RingPt[] = [];

    // 0: bottom center
    ring.push(makePt(0, st.yFloor, 0.0, 0.5));

    // Right bottom floor -> outer rocker edge
    ring.push(makePt(archEdgeX, st.yFloor, archEdgeX / Math.max(0.1, st.halfWidthMid)));
    ring.push(makePt(evalFlankX(st, st.yRocker, dims), st.yRocker, 1.0));

    // Right outer flank rising smoothly from rocker -> shoulder (constant-elevation bulge!)
    for (let k = 1; k <= nWallSide; k++) {
      const sv = k / nWallSide;
      const y = lerp(st.yRocker, st.yShoulder, sv);
      const x = k === nWallSide ? st.halfWidthDeck : evalFlankX(st, y, dims);
      ring.push(makePt(x, y, k === nWallSide ? 1.0 : Math.min(1, x / Math.max(0.1, st.halfWidthMid))));
    }

    // Upper sculpted deck sweeping across from just inside right shoulder -> center -> left shoulder
    for (let k = 1; k <= nDeckHalf * 2; k++) {
      const uFrac = 1 - k / nDeckHalf; // < 1 down to -1 (ends at left shoulder)
      const x = uFrac * st.halfWidthDeck;
      const y = sampleDeckHeight(st, uFrac, dims.spec);
      ring.push(makePt(x, y, Math.abs(uFrac)));
    }

    // Left outer flank descending from shoulder -> rocker
    for (let k = nWallSide - 1; k >= 1; k--) {
      const sv = k / nWallSide;
      const y = lerp(st.yRocker, st.yShoulder, sv);
      const xAbs = evalFlankX(st, y, dims);
      ring.push(makePt(-xAbs, y, Math.min(1, xAbs / Math.max(0.1, st.halfWidthMid))));
    }

    // Left bottom return: outer rocker -> inner floor edge
    ring.push(makePt(-evalFlankX(st, st.yRocker, dims), st.yRocker, 1.0));
    ring.push(makePt(-archEdgeX, st.yFloor, archEdgeX / Math.max(0.1, st.halfWidthMid)));

    rings.push(ring);
  }

  const ringPts = rings[0].length;
  for (let i = 0; i < nZ; i++) {
    const ring = rings[i];
    for (let j = 0; j < ringPts; j++) {
      const p = ring[j];
      positions.push(p.x, p.y, p.z);
      uvs.push(p.u, p.v);
    }
  }

  // Side quads with verified outward winding: (a, d, c), (a, c, b)
  for (let i = 0; i < nZ - 1; i++) {
    const r0 = i * ringPts;
    const r1 = (i + 1) * ringPts;
    for (let j = 0; j < ringPts; j++) {
      const jn = (j + 1) % ringPts;
      const a = r0 + j;
      const b = r1 + j;
      const c = r1 + jn;
      const d = r0 + jn;
      indices.push(a, d, c, a, c, b);
    }
  }

  // Separate non-shared rounded domed front nose bumper cap (clean outward -Z normals, never dark walls!)
  const frontRing = rings[0];
  let fySum = 0;
  for (const p of frontRing) fySum += p.y;
  const fCenterY = fySum / ringPts;
  const fBaseIdx = positions.length / 3;
  const fBowZ = dims.zMin - 0.045;
  positions.push(0, fCenterY, fBowZ);
  uvs.push(0.5, 0.0);
  for (let j = 0; j < ringPts; j++) {
    const p = frontRing[j];
    positions.push(p.x, p.y, p.z);
    uvs.push(p.u, p.v);
  }
  for (let j = 0; j < ringPts; j++) {
    const jn = (j + 1) % ringPts;
    indices.push(fBaseIdx, fBaseIdx + 1 + jn, fBaseIdx + 1 + j);
  }

  // Separate non-shared rounded domed rear tail fascia cap (clean outward +Z normals!)
  const rearRing = rings[nZ - 1];
  let rySum = 0;
  for (const p of rearRing) rySum += p.y;
  const rCenterY = rySum / ringPts;
  const rBaseIdx = positions.length / 3;
  const rBowZ = dims.zMax + 0.032;
  positions.push(0, rCenterY, rBowZ);
  uvs.push(0.5, 1.0);
  for (let j = 0; j < ringPts; j++) {
    const p = rearRing[j];
    positions.push(p.x, p.y, p.z);
    uvs.push(p.u, p.v);
  }
  for (let j = 0; j < ringPts; j++) {
    const jn = (j + 1) % ringPts;
    indices.push(rBaseIdx, rBaseIdx + 1 + j, rBaseIdx + 1 + jn);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return finalizeGeometry(geo);
}

/**
 * Builds a clean double-sided curved surface patch from a 2D grid of world points
 * (rows = v from 0..nV, cols = u from 0..nU). Winding faces +normal when u increases left->right and v goes front->rear.
 */
function buildPatchGeometry(grid: THREE.Vector3[][], flipWinding = false): THREE.BufferGeometry {
  const nV = grid.length;
  const nU = grid[0].length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < nV; r++) {
    const v = r / Math.max(1, nV - 1);
    for (let c = 0; c < nU; c++) {
      const u = c / Math.max(1, nU - 1);
      const p = grid[r][c];
      positions.push(p.x, p.y, p.z);
      uvs.push(u, v);
    }
  }

  for (let r = 0; r < nV - 1; r++) {
    for (let c = 0; c < nU - 1; c++) {
      const a = r * nU + c;
      const b = (r + 1) * nU + c;
      const d = r * nU + (c + 1);
      const e = (r + 1) * nU + (c + 1);
      if (flipWinding) {
        indices.push(a, d, e, a, e, b);
      } else {
        indices.push(a, b, e, a, e, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return finalizeGeometry(geo);
}

// ---------------------------------------------------------------------------
// Wheel Well Liners & Sleek Flush Fender Arch Lips (Strictly Inboard!)
// ---------------------------------------------------------------------------

function buildWheelWellsAndLips(
  bodyGroup: THREE.Group,
  dims: ComputedDims,
  linerMat: THREE.Material,
  trimMat: THREE.Material,
  reg: DisposableRegistry,
  highDetail: boolean
): void {
  const segs = highDetail ? 22 : 14;
  const axles: [number, number, number, number, number][] = [
    [dims.zFrontAxle, dims.spec.frontRadius, dims.spec.frontTireW, dims.frontTrackHalf, dims.spec.wheelArchGapFront ?? 0.048],
    [dims.zRearAxle, dims.spec.rearRadius, dims.spec.rearTireW, dims.rearTrackHalf, dims.spec.wheelArchGapRear ?? 0.052]
  ];

  for (const [za, radius, tireW, trackHalf, archGap] of axles) {
    // Tight supercar or generous SUV arch radii strictly matching body arch cutout (never poking above fenders!)
    const rArchZ = radius + archGap;
    const rArchY = radius + archGap - 0.001 + dims.rideOffset * 0.28;
    const innerAbsX = Math.max(0.36, trackHalf - tireW * 0.55 - 0.14);

    for (const side of [-1, 1] as const) {
      const arcPositions: number[] = [];
      const arcUvs: number[] = [];
      const arcIndices: number[] = [];
      const wallPts: THREE.Vector2[] = [];

      for (let i = 0; i <= segs; i++) {
        const u = i / segs;
        const a = Math.PI * u; // 0 (front -Z) .. pi (rear +Z)
        const pz = za - Math.cos(a) * rArchZ;
        const st = evaluateBodyStation(pz, dims);
        const pyRaw = radius + Math.sin(a) * rArchY - 0.012;
        const py = Math.min(pyRaw, st.yShoulder - 0.056);
        const bodyOuterAbsX = evalFlankX(st, py, dims);

        // Liner outer edge strictly recessed INSIDE painted fender (never protruding!)
        const outerAbsX = Math.max(innerAbsX + 0.08, Math.min(bodyOuterAbsX - 0.075, trackHalf + tireW * 0.34));
        const innerX = side * innerAbsX;
        const outerX = side * outerAbsX;

        arcPositions.push(innerX, py, pz);
        arcUvs.push(u, 0);
        arcPositions.push(outerX, py, pz);
        arcUvs.push(u, 1);

        wallPts.push(new THREE.Vector2(-Math.cos(a) * rArchZ, py - radius));
      }
      for (let i = 0; i < segs; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        arcIndices.push(a, c, d, a, d, b);
      }
      const arcGeo = reg.geo(new THREE.BufferGeometry());
      arcGeo.setAttribute('position', new THREE.Float32BufferAttribute(arcPositions, 3));
      arcGeo.setAttribute('uv', new THREE.Float32BufferAttribute(arcUvs, 2));
      arcGeo.setIndex(arcIndices);
      finalizeGeometry(arcGeo);
      const archMesh = new THREE.Mesh(arcGeo, linerMat);
      bodyGroup.add(archMesh);

      // Solid inner bulkhead backing disc so you never see daylight across the chassis
      const wallShape = new THREE.Shape(wallPts);
      const wallGeo = reg.geo(new THREE.ShapeGeometry(wallShape));
      wallGeo.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
      finalizeGeometry(wallGeo);
      const wallMesh = new THREE.Mesh(wallGeo, linerMat);
      wallMesh.position.set(side * innerAbsX, radius, za);
      bodyGroup.add(wallMesh);

      // Delicate sleek 1.8cm flush outer fender lip rim (or bold sculpted SUV cladding flare!)
      if (highDetail || dims.spec.hasArchCladding) {
        const lipPts: THREE.Vector3[] = [];
        for (let i = 0; i <= segs; i++) {
          const a = (i / segs) * Math.PI;
          const pz = za - Math.cos(a) * (rArchZ + (dims.spec.hasArchCladding ? 0.012 : 0.002));
          const st = evaluateBodyStation(pz, dims);
          const py = Math.min(radius + Math.sin(a) * (rArchY + (dims.spec.hasArchCladding ? 0.014 : 0.004)) - 0.008, st.yShoulder - 0.048);
          const px = side * (evalFlankX(st, py, dims) + (dims.spec.hasArchCladding ? 0.014 : -0.004));
          lipPts.push(new THREE.Vector3(px, py, pz));
        }
        const lipCurve = new THREE.CatmullRomCurve3(lipPts);
        const lipGeo = reg.geo(
          new THREE.TubeGeometry(lipCurve, segs, dims.spec.hasArchCladding ? 0.036 : 0.016, 7, false)
        );
        sanitizeGeometryNormals(lipGeo);
        const lipMesh = new THREE.Mesh(lipGeo, dims.spec.hasArchCladding ? linerMat : trimMat);
        bodyGroup.add(lipMesh);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Greenhouse, Pillars, Curved Glass, Roadster Buttresses & Visible Interior
// ---------------------------------------------------------------------------

interface CockpitRig {
  steerWheelPivot: THREE.Group | null;
  telemetryCluster: CockpitTelemetryHandle | null;
}

function buildGreenhouseAndInterior(
  bodyGroup: THREE.Group,
  dims: ComputedDims,
  car: CarBuild,
  paintMat: THREE.Material,
  carbonMat: THREE.Material,
  glassMat: THREE.Material,
  accentMat: THREE.Material,
  metalMat: THREE.Material,
  reg: DisposableRegistry,
  highDetail: boolean
): CockpitRig {
  let steerWheelPivot: THREE.Group | null = null;
  let telemetryCluster: CockpitTelemetryHandle | null = null;
  const { spec, zMin, length, rideOffset, widthScale } = dims;
  const zWsBase = zMin + spec.wsBaseT * length;
  const zWsTop = zMin + spec.wsTopT * length;
  const zRoofEnd = zMin + spec.roofEndT * length;
  const zRearEnd = zMin + spec.rearDeckEndT * length;

  const yBeltBase = sampleDeckHeight(evaluateBodyStation(zWsBase, dims), 0.72, spec) - 0.025;
  const yRoof = spec.roofPeakY + rideOffset;
  const yRoofRear = spec.roofPeakY + rideOffset - (spec.roofRearDrop ?? (spec.id === 'gt_apex' ? 0.07 : 0.05));

  const wWsBase = spec.wsBaseHalfW * widthScale;
  const wRoof = spec.roofHalfW * widthScale;
  const wRearBase = wRoof + (spec.isSuv ? 0.12 : 0.16) * widthScale;

  // Windshield curved lofted surface wrapping seamlessly into the A-pillars
  const wsRows = highDetail ? 8 : 5;
  const wsCols = highDetail ? 14 : 8;
  const wsGrid: THREE.Vector3[][] = [];
  for (let r = 0; r <= wsRows; r++) {
    const v = r / wsRows; // 0 = cowl base, 1 = roof header
    const zLine = lerp(zWsBase, zWsTop, v);
    const wLine = lerp(wWsBase, wRoof, Math.pow(v, 0.92));
    const yLine = lerp(yBeltBase, yRoof - 0.015, Math.pow(v, 0.88));
    const row: THREE.Vector3[] = [];
    for (let c = 0; c <= wsCols; c++) {
      const u = (c / wsCols) * 2 - 1; // -1 left .. +1 right
      const bowZ = -(1 - u * u) * lerp(0.14, 0.075, v); // wrap-around aerodynamic windshield curve
      const camberY = (1 - u * u) * lerp(0.032, 0.048, v);
      row.push(new THREE.Vector3(u * wLine, yLine + camberY, zLine + bowZ));
    }
    wsGrid.push(row);
  }
  const wsGeo = reg.geo(buildPatchGeometry(wsGrid, false));
  const wsMesh = new THREE.Mesh(wsGeo, glassMat);
  wsMesh.renderOrder = 3;
  bodyGroup.add(wsMesh);

  // Slim painted/carbon A-pillars tracing exact outer edges of curved windshield
  const pillarMat = spec.isLmp ? carbonMat : paintMat;
  for (const side of [-1, 1] as const) {
    const aPts: THREE.Vector3[] = [];
    for (let r = 0; r <= wsRows; r++) {
      const colIdx = side < 0 ? 0 : wsCols;
      aPts.push(wsGrid[r][colIdx].clone().add(new THREE.Vector3(side * 0.012, 0.008, 0.012)));
    }
    const aGeo = reg.geo(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(aPts), highDetail ? 12 : 7, spec.isLmp ? 0.026 : 0.03, 7, false)
    );
    sanitizeGeometryNormals(aGeo);
    const aMesh = new THREE.Mesh(aGeo, pillarMat);
    aMesh.castShadow = true;
    bodyGroup.add(aMesh);
  }

  // Windshield top frame header rail
  const headerPts = wsGrid[wsRows].map((p) => p.clone().add(new THREE.Vector3(0, 0.01, 0.01)));
  const headerGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(headerPts), wsCols, 0.022, 6, false));
  sanitizeGeometryNormals(headerGeo);
  bodyGroup.add(new THREE.Mesh(headerGeo, spec.openTop ? carbonMat : pillarMat));

  // OEM satin-black ceramic-frit windshield base cowl seal + twin sculpted aero-blade wipers
  const cowlPts = wsGrid[0].map((p) => p.clone().add(new THREE.Vector3(0, 0.006, -0.012)));
  const cowlGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cowlPts), wsCols, 0.018, 6, false));
  sanitizeGeometryNormals(cowlGeo);
  bodyGroup.add(new THREE.Mesh(cowlGeo, carbonMat));

  if (highDetail && !spec.isLmp) {
    for (const [startFrac, endFrac, riseRow] of [
      [0.14, 0.54, 1],
      [0.52, 0.88, 1]
    ] as const) {
      const c0 = Math.round(startFrac * wsCols);
      const c1 = Math.round(endFrac * wsCols);
      const cMid = Math.round((c0 + c1) * 0.5);
      const wPts = [
        wsGrid[0][c0].clone().add(new THREE.Vector3(0, 0.016, -0.012)),
        wsGrid[riseRow][cMid].clone().add(new THREE.Vector3(0, 0.016, -0.006)),
        wsGrid[0][c1].clone().add(new THREE.Vector3(0, 0.018, -0.008))
      ];
      const wiperGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(wPts), 10, 0.0075, 5, false));
      sanitizeGeometryNormals(wiperGeo);
      bodyGroup.add(new THREE.Mesh(wiperGeo, carbonMat));
    }
  }

  // Shared cabin materials for interior tub & dark backing
  const darkAlcantaraMat = reg.mat(
    new THREE.MeshStandardMaterial({
      color: 0x111419,
      roughness: 0.92,
      metalness: 0.04
    })
  );

  // Always add a sleek recessed dark cockpit floor tub so you never see through the chassis
  const tubW = wWsBase * 1.65;
  const tubL = (spec.openTop ? zRoofEnd + 0.14 : zRearEnd - 0.15) - zWsBase;
  const tubGeo = reg.geo(new THREE.BoxGeometry(tubW, 0.05, tubL * 0.78));
  const tubFloor = new THREE.Mesh(tubGeo, darkAlcantaraMat);
  tubFloor.position.set(0, spec.floorClearance + rideOffset + 0.24, zWsBase + tubL * 0.36);
  bodyGroup.add(tubFloor);

  // Side door inner cards lining left & right edges of open cockpit
  const doorCardGeo = reg.geo(new THREE.BoxGeometry(0.06, 0.28, tubL * 0.65));
  for (const side of [-1, 1] as const) {
    const dc = new THREE.Mesh(doorCardGeo, darkAlcantaraMat);
    dc.position.set(side * (tubW * 0.48), spec.floorClearance + rideOffset + 0.39, zWsBase + tubL * 0.34);
    bodyGroup.add(dc);
  }

  // Visible sculpted interior cabin (full detail on high, compact dark silhouette on low!)
  if (highDetail) {
    const dashMat = reg.mat(
      new THREE.MeshStandardMaterial({
        color: 0x181c24,
        roughness: 0.78,
        metalness: 0.12
      })
    );
    const accentTrimMat = reg.mat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(car.bodyConfig.accentColor),
        roughness: 0.45,
        metalness: 0.35
      })
    );

    // Sculpted dashboard cowl spanning cockpit front under windshield base
    const dashShape = new THREE.Shape();
    dashShape.moveTo(-wWsBase * 0.86, 0);
    dashShape.quadraticCurveTo(0, 0.11, wWsBase * 0.86, 0);
    dashShape.lineTo(wWsBase * 0.80, -0.18);
    dashShape.lineTo(-wWsBase * 0.80, -0.18);
    dashShape.closePath();
    const dashGeo = reg.geo(
      new THREE.ExtrudeGeometry(dashShape, { depth: 0.32, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.02, bevelSegments: 2 })
    );
    dashGeo.rotateX(Math.PI / 2);
    const dashMesh = new THREE.Mesh(dashGeo, dashMat);
    dashMesh.position.set(0, yBeltBase + 0.02, zWsBase + 0.06);
    bodyGroup.add(dashMesh);

    // Live dynamic digital instrument cluster facing driver (x = -0.29 in LHD)
    const driverX = -wWsBase * 0.41;
    telemetryCluster = createLiveCockpitCluster(reg);
    const liveClusterMat = reg.mat(
      new THREE.MeshStandardMaterial({
        map: telemetryCluster.texture,
        emissiveMap: telemetryCluster.texture,
        emissive: 0xffffff,
        emissiveIntensity: 1.05,
        roughness: 0.16,
        metalness: 0.08
      })
    );
    const clusterBezelGeo = reg.geo(new THREE.BoxGeometry(0.30, 0.145, 0.016));
    const clusterBezel = new THREE.Mesh(clusterBezelGeo, carbonMat);
    clusterBezel.position.set(driverX, yBeltBase + 0.028, zWsBase + 0.332);
    clusterBezel.rotation.x = -0.22;
    bodyGroup.add(clusterBezel);

    const clusterGeo = reg.geo(new THREE.PlaneGeometry(0.275, 0.125));
    const cluster = new THREE.Mesh(clusterGeo, liveClusterMat);
    cluster.position.set(driverX, yBeltBase + 0.028, zWsBase + 0.342);
    cluster.rotation.x = -0.22;
    bodyGroup.add(cluster);

    // Center console spine & angled secondary telemetry screen
    const consoleGeo = reg.geo(new THREE.BoxGeometry(0.20, 0.24, tubL * 0.62));
    const consoleMesh = new THREE.Mesh(consoleGeo, carbonMat);
    consoleMesh.position.set(0, spec.floorClearance + rideOffset + 0.36, zWsBase + tubL * 0.38);
    bodyGroup.add(consoleMesh);

    const staticDashMat = reg.mat(
      new THREE.MeshStandardMaterial({
        map: getDashboardTexture(),
        emissiveMap: getDashboardTexture(),
        emissive: 0xffffff,
        emissiveIntensity: 0.72,
        roughness: 0.2
      })
    );
    const screenGeo = reg.geo(new THREE.PlaneGeometry(0.14, 0.11));
    const screen = new THREE.Mesh(screenGeo, staticDashMat);
    screen.position.set(0, yBeltBase - 0.08, zWsBase + 0.38);
    screen.rotation.x = -0.45;
    bodyGroup.add(screen);

    // Racing steering wheel: stationary column + rotating wheel pivot (excluded from static batching!)
    const steerGroup = new THREE.Group();
    steerGroup.position.set(driverX, yBeltBase - 0.042, zWsBase + 0.49);
    steerGroup.rotation.x = -0.34;
    const colGeo = reg.geo(new THREE.CylinderGeometry(0.024, 0.032, 0.24, 10));
    colGeo.rotateX(Math.PI / 2);
    const colMesh = new THREE.Mesh(colGeo, metalMat);
    colMesh.position.z = -0.10;
    steerGroup.add(colMesh);

    steerWheelPivot = new THREE.Group();
    steerGroup.add(steerWheelPivot);

    const rimRadius = 0.122;
    const isYoke = Boolean(spec.isYokeWheel) || spec.id === 'valkyrie' || spec.isLmp;
    const wheelRimGeo = reg.geo(
      isYoke
        ? new THREE.TorusGeometry(rimRadius, 0.0155, 8, 22, Math.PI * 1.45)
        : new THREE.TorusGeometry(rimRadius, 0.0155, 8, 22)
    );
    const wheelRim = new THREE.Mesh(wheelRimGeo, darkAlcantaraMat);
    if (isYoke) {
      wheelRim.rotation.z = -Math.PI * 0.225;
    }
    steerWheelPivot.add(wheelRim);

    const topMarker = new THREE.Mesh(reg.geo(new THREE.TorusGeometry(rimRadius, 0.0175, 6, 6, 0.24)), accentTrimMat);
    topMarker.rotation.z = Math.PI * 0.5 - 0.12;
    steerWheelPivot.add(topMarker);

    const hubMesh = new THREE.Mesh(reg.geo(new THREE.CylinderGeometry(0.042, 0.042, 0.026, 12)), carbonMat);
    hubMesh.rotation.x = Math.PI / 2;
    steerWheelPivot.add(hubMesh);

    const hubRing = new THREE.Mesh(reg.geo(new THREE.TorusGeometry(0.028, 0.004, 6, 16)), accentTrimMat);
    hubRing.position.z = 0.014;
    steerWheelPivot.add(hubRing);

    for (const a of [0, Math.PI, Math.PI * 1.5]) {
      const sp = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.018, rimRadius * 0.85, 0.012)), metalMat);
      sp.position.set(Math.cos(a) * rimRadius * 0.42, Math.sin(a) * rimRadius * 0.42, 0);
      sp.rotation.z = a - Math.PI / 2;
      steerWheelPivot.add(sp);
    }
    bodyGroup.add(steerGroup);

    // Twin sculpted racing bucket seats with side bolsters & accent shoulder harnesses
    const seatBaseGeo = reg.geo(new THREE.BoxGeometry(0.38, 0.08, 0.42));
    const bolsterGeo = reg.geo(new THREE.BoxGeometry(0.07, 0.14, 0.42));
    const seatBackShape = new THREE.Shape();
    seatBackShape.moveTo(-0.18, 0);
    seatBackShape.lineTo(0.18, 0);
    seatBackShape.quadraticCurveTo(0.21, 0.36, 0.16, 0.52);
    seatBackShape.quadraticCurveTo(0.12, 0.68, 0.09, 0.72);
    seatBackShape.lineTo(-0.09, 0.72);
    seatBackShape.quadraticCurveTo(-0.12, 0.68, -0.16, 0.52);
    seatBackShape.quadraticCurveTo(-0.21, 0.36, -0.18, 0);
    const seatBackGeo = reg.geo(
      new THREE.ExtrudeGeometry(seatBackShape, { depth: 0.07, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.016, bevelSegments: 2 })
    );
    const seatHarnessGeo = reg.geo(new THREE.BoxGeometry(0.042, 0.42, 0.02));
    const seatZ = zWsBase + (spec.isSuv ? 0.88 : 0.82);
    const seatOffsetX = spec.isLmp ? 0.24 : (spec.isSuv ? 0.40 : 0.33) * widthScale;
    const seatBaseY = spec.floorClearance + rideOffset + (spec.isSuv ? 0.36 : 0.28);
    const seatScaleY = clamp((yRoof - seatBaseY - 0.14) / 0.72, 0.72, 1.12);

    for (const side of [-1, 1] as const) {
      const seat = new THREE.Group();
      seat.position.set(side * seatOffsetX, seatBaseY, seatZ);
      seat.scale.set(1, seatScaleY, 1);

      const cushion = new THREE.Mesh(seatBaseGeo, darkAlcantaraMat);
      cushion.rotation.x = -0.14;
      seat.add(cushion);

      for (const bSide of [-1, 1] as const) {
        const b = new THREE.Mesh(bolsterGeo, dashMat);
        b.position.set(bSide * 0.17, 0.05, 0.0);
        b.rotation.z = bSide * -0.22;
        seat.add(b);
      }

      const back = new THREE.Mesh(seatBackGeo, dashMat);
      back.position.set(0, 0.02, 0.14);
      back.rotation.x = spec.isSuv ? 0.18 : 0.28;
      seat.add(back);

      for (const hSide of [-1, 1] as const) {
        const belt = new THREE.Mesh(seatHarnessGeo, accentTrimMat);
        belt.position.set(hSide * 0.068, 0.34, 0.195);
        belt.rotation.x = spec.isSuv ? 0.18 : 0.28;
        seat.add(belt);
      }

      bodyGroup.add(seat);
    }

    // Interior rearview mirror hanging from windshield header
    const mirrorStem = new THREE.Mesh(reg.geo(new THREE.CylinderGeometry(0.008, 0.008, 0.08, 6)), metalMat);
    mirrorStem.position.set(0, yRoof - 0.06, zWsTop + 0.02);
    bodyGroup.add(mirrorStem);
    const rvMirror = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.16, 0.042, 0.025)), darkAlcantaraMat);
    rvMirror.position.set(0, yRoof - 0.095, zWsTop + 0.04);
    bodyGroup.add(rvMirror);
  }

  // Open-top roadster ('spyder_rs'): dual roll-hoops & sculpted twin aerodynamic rear buttresses!
  if (spec.openTop) {
    const rollHoopZ = zWsBase + 1.06;
    const hoopX = 0.34 * widthScale;
    for (const side of [-1, 1] as const) {
      // Brushed-titanium roll hoop arch behind each headrest
      const hoop = new THREE.Mesh(
        reg.geo(new THREE.TorusGeometry(0.145, 0.022, 10, 20, Math.PI)),
        metalMat
      );
      hoop.position.set(side * hoopX, yBeltBase + 0.04, rollHoopZ);
      bodyGroup.add(hoop);

      // Sculpted aerodynamic rear buttress fairing tapering cleanly down toward the rear deck
      const bRows = 10;
      const bCols = 8;
      const buttressGrid: THREE.Vector3[][] = [];
      for (let r = 0; r <= bRows; r++) {
        const v = r / bRows;
        const bz = lerp(rollHoopZ - 0.04, zRearEnd - 0.14, v);
        const halfW = lerp(0.17, 0.045, Math.pow(v, 0.85)) * widthScale;
        const deckBase = sampleDeckHeight(evaluateBodyStation(bz, dims), 0.42, spec);
        const crestH = lerp(yBeltBase + 0.18, deckBase + 0.015, Math.pow(v, 0.92));
        const row: THREE.Vector3[] = [];
        for (let c = 0; c <= bCols; c++) {
          const u = (c / bCols) * 2 - 1;
          const bx = side * hoopX + u * halfW;
          const by = lerp(deckBase - 0.03, crestH, Math.sqrt(Math.max(0, 1 - u * u)));
          row.push(new THREE.Vector3(bx, by, bz));
        }
        buttressGrid.push(row);
      }
      const bMesh = new THREE.Mesh(reg.geo(buildPatchGeometry(buttressGrid, false)), paintMat);
      bMesh.castShadow = true;
      bodyGroup.add(bMesh);
    }

    // Small frameless quarter glass triangles aft of A-pillars
    for (const side of [-1, 1] as const) {
      const qGrid: THREE.Vector3[][] = [
        [
          new THREE.Vector3(side * wWsBase, yBeltBase, zWsBase + 0.02),
          new THREE.Vector3(side * (wWsBase + 0.03), yBeltBase + 0.01, zWsBase + 0.46)
        ],
        [
          new THREE.Vector3(side * wRoof, yRoof - 0.02, zWsTop),
          new THREE.Vector3(side * (wRoof + 0.08), yBeltBase + 0.09, zWsBase + 0.48)
        ]
      ];
      const qMesh = new THREE.Mesh(reg.geo(buildPatchGeometry(qGrid, side < 0)), glassMat);
      qMesh.renderOrder = 3;
      bodyGroup.add(qMesh);
    }

    // Louvered glass engine vent tucked between the twin buttresses
    const engZ0 = rollHoopZ + 0.24;
    const engZ1 = zRearEnd - 0.24;
    const engW = 0.42 * widthScale;
    const engDeckY = sampleDeckHeight(evaluateBodyStation((engZ0 + engZ1) * 0.5, dims), 0.0, spec) + 0.025;
    const ventGlass = new THREE.Mesh(reg.geo(new THREE.PlaneGeometry(engW, engZ1 - engZ0)), glassMat);
    ventGlass.rotation.x = -Math.PI / 2 + 0.06;
    ventGlass.position.set(0, engDeckY, (engZ0 + engZ1) * 0.5);
    bodyGroup.add(ventGlass);

    for (let i = 0; i < 5; i++) {
      const lvZ = lerp(engZ0 + 0.1, engZ1 - 0.1, i / 4);
      const lv = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(engW * 0.94, 0.018, 0.045)), carbonMat);
      lv.position.set(0, engDeckY + 0.018 - i * 0.008, lvZ);
      lv.rotation.x = -0.35;
      bodyGroup.add(lv);
    }
    return { steerWheelPivot, telemetryCluster };
  }

  // CLOSED COUPES ('valkyrie', 'gt_apex', 'track_proto'): smooth curved roof, side glass, C-pillars & engine bay!
  const canopy = spec.canopyStyle ?? 'default';
  const roofRows = highDetail ? 9 : 6;
  const roofCols = highDetail ? 14 : 8;
  const roofGrid: THREE.Vector3[][] = [];
  for (let r = 0; r <= roofRows; r++) {
    const v = r / roofRows; // 0 = windshield header, 1 = rear roof end
    const rz = lerp(zWsTop - 0.01, zRoofEnd, v);
    const widthTaper =
      canopy === 'jet_teardrop'
        ? lerp(1.0, 0.72, Math.pow(v, 1.35))
        : canopy === 'concept_monolith'
        ? lerp(1.0, 0.80, v)
        : canopy === 'suv_wagon'
        ? lerp(1.0, 0.96, v)
        : lerp(1.0, spec.isLmp ? 0.84 : 0.96, v);
    const rw = wRoof * widthTaper;
    const archPeak =
      canopy === 'jet_teardrop' || canopy === 'concept_monolith'
        ? Math.sin(v * Math.PI) * 0.045
        : canopy === 'suv_wagon'
        ? Math.sin(v * Math.PI) * 0.018
        : Math.sin(v * Math.PI) * 0.03;
    const ry = lerp(yRoof, yRoofRear, Math.pow(v, canopy === 'suv_wagon' ? 1.8 : 1.3)) + archPeak;
    const row: THREE.Vector3[] = [];
    for (let c = 0; c <= roofCols; c++) {
      const u = (c / roofCols) * 2 - 1;
      // Subtle hypercar double-bubble roof contour or sleek jet-fighter teardrop dome!
      const bubble = spec.isLmp || canopy === 'suv_wagon' || canopy === 'jet_teardrop' || canopy === 'concept_monolith'
        ? 0
        : Math.sin(Math.abs(u) * Math.PI) * 0.016;
      const camberH = canopy === 'jet_teardrop' ? 0.072 : canopy === 'suv_wagon' ? 0.028 : 0.048;
      const camber = (1 - u * u) * camberH + bubble;
      const bowAmt = canopy === 'jet_teardrop' ? 0.10 : 0.06;
      row.push(new THREE.Vector3(u * rw, ry + camber, rz - (1 - u * u) * bowAmt * (1 - v)));
    }
    roofGrid.push(row);
  }
  const roofMat =
    spec.roofMaterialType === 'glass'
      ? glassMat
      : spec.roofMaterialType === 'carbon' || spec.id === 'valkyrie'
      ? carbonMat
      : paintMat;
  const roofGeo = reg.geo(buildPatchGeometry(roofGrid, false));
  const roofMesh = new THREE.Mesh(roofGeo, roofMat);
  roofMesh.castShadow = spec.roofMaterialType !== 'glass';
  roofMesh.receiveShadow = true;
  if (spec.roofMaterialType === 'glass') roofMesh.renderOrder = 3;
  bodyGroup.add(roofMesh);

  // Subtle solid underside headliner so glass edges never look paper-thin
  const linerGeo = reg.geo(buildPatchGeometry(roofGrid, true));
  const linerMesh = new THREE.Mesh(linerGeo, darkAlcantaraMat);
  linerMesh.position.y = -0.02;
  bodyGroup.add(linerMesh);

  // Fastback rear engine glass / rear window curving down to rear deck
  const rearWinRows = highDetail ? 7 : 5;
  const rearWinCols = highDetail ? 12 : 8;
  const rearWinGrid: THREE.Vector3[][] = [];
  const yRearDeck = sampleDeckHeight(evaluateBodyStation(zRearEnd, dims), 0, spec);
  for (let r = 0; r <= rearWinRows; r++) {
    const v = r / rearWinRows;
    const rz = lerp(zRoofEnd, zRearEnd - 0.16, v);
    const rw = lerp(wRoof * (spec.isLmp ? 0.80 : 0.90), wRearBase * 0.68, v);
    const ry = lerp(yRoofRear + 0.005, yRearDeck + 0.015, Math.pow(v, 0.95));
    const row: THREE.Vector3[] = [];
    for (let c = 0; c <= rearWinCols; c++) {
      const u = (c / rearWinCols) * 2 - 1;
      row.push(new THREE.Vector3(u * rw, ry + (1 - u * u) * 0.032 * (1 - v * 0.4), rz));
    }
    rearWinGrid.push(row);
  }
  const rearWinMesh = new THREE.Mesh(reg.geo(buildPatchGeometry(rearWinGrid, false)), glassMat);
  rearWinMesh.renderOrder = 3;
  bodyGroup.add(rearWinMesh);

  // Subtle visible V12 intake plenum & cross-brace beneath the rear engine glass!
  if (highDetail && !spec.isLmp) {
    const bayZ = lerp(zRoofEnd, zRearEnd - 0.16, 0.56);
    const bayY = lerp(yRoofRear, yRearDeck, 0.62) - 0.11;
    const plenum = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.46, 0.09, 0.62)), carbonMat);
    plenum.position.set(0, bayY, bayZ);
    bodyGroup.add(plenum);
    for (const side of [-1, 1] as const) {
      for (let k = 0; k < 4; k++) {
        const runner = new THREE.Mesh(reg.geo(new THREE.CylinderGeometry(0.022, 0.026, 0.16, 8)), metalMat);
        runner.rotation.z = side * 0.65;
        runner.position.set(side * 0.18, bayY + 0.05, bayZ - 0.21 + k * 0.14);
        bodyGroup.add(runner);
      }
      // Subtle anodized red/accent valve cover strip
      const cover = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.075, 0.04, 0.56)), accentMat);
      cover.position.set(side * 0.26, bayY + 0.02, bayZ);
      bodyGroup.add(cover);
    }
    // Engine deck louver slats over rear hatch window
    for (let i = 0; i < 4; i++) {
      const f = (i + 1) / 5.5;
      const lvZ = lerp(zRoofEnd, zRearEnd - 0.16, f);
      const lvY = lerp(yRoofRear, yRearDeck, f) + 0.032;
      const lvW = lerp(wRoof * 1.48, wRearBase * 1.18, f);
      const louver = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(lvW, 0.015, 0.05)), carbonMat);
      louver.position.set(0, lvY, lvZ);
      louver.rotation.x = -0.32;
      bodyGroup.add(louver);
    }
  }

  // Sculpted C-pillars / flying buttresses sweeping down into rear haunches + curved Side Windows + B-pillars!
  for (const side of [-1, 1] as const) {
    const colOuter = side < 0 ? 0 : roofCols;
    const rearColOuter = side < 0 ? 0 : rearWinCols;

    // C-pillar sweeping gracefully from rear roof edge down to rear deck shoulder
    const cPts: THREE.Vector3[] = [];
    for (let r = 0; r <= rearWinRows; r++) {
      const v = r / rearWinRows;
      const basePt = rearWinGrid[r][rearColOuter].clone();
      basePt.x += side * lerp(0.015, 0.075 * widthScale, v);
      basePt.y += lerp(0.005, -0.02, v);
      cPts.push(basePt);
    }
    const cCurve = new THREE.CatmullRomCurve3(cPts);
    const cGeo = reg.geo(new THREE.TubeGeometry(cCurve, highDetail ? 12 : 7, spec.isLmp ? 0.026 : 0.044, 7, false));
    sanitizeGeometryNormals(cGeo);
    const cMesh = new THREE.Mesh(cGeo, paintMat);
    cMesh.castShadow = true;
    bodyGroup.add(cMesh);

    // Roof rail molding connecting A-pillar top to C-pillar top
    const railPts = roofGrid.map((row) => row[colOuter].clone().add(new THREE.Vector3(side * 0.008, 0, 0)));
    const railGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(railPts), 10, 0.022, 6, false));
    sanitizeGeometryNormals(railGeo);
    bodyGroup.add(new THREE.Mesh(railGeo, pillarMat));

    // Curved Side Window panel spanning seamlessly between beltline & roof/A-pillar/C-pillar
    const swCols = highDetail ? 12 : 7;
    const swRows = 4;
    const swGrid: THREE.Vector3[][] = [];
    for (let r = 0; r <= swRows; r++) {
      const vr = r / swRows; // 0 = lower beltline, 1 = upper window header
      const row: THREE.Vector3[] = [];
      for (let c = 0; c <= swCols; c++) {
        const vc = c / swCols; // 0 = front A-pillar foot, 1 = rear quarter tip
        const tailExtend =
          canopy === 'suv_wagon'
            ? 0.22
            : canopy === 'lux_executive'
            ? 0.18
            : spec.id === 'gt_apex' || canopy === 'coupe_fastback'
            ? 0.16
            : 0.08;
        const zTop = lerp(zWsTop, zRoofEnd + tailExtend, vc);
        const botInset = spec.isSuv ? 0.14 : spec.isLmp ? 0.52 : 0.44;
        const zBot = lerp(zWsBase + 0.03, zRearEnd - botInset, vc);
        const z = lerp(zBot, zTop, vr);

        const st = evaluateBodyStation(z, dims);
        const yBot = sampleDeckHeight(st, 0.80, spec) - 0.015;
        const yTop = lerp(yRoof, yRoofRear, vc) + Math.sin(vc * Math.PI) * 0.025 - 0.01;
        const xBot = side * Math.min(st.halfWidthDeck * 0.88, wWsBase + 0.10 * widthScale);
        const xTop = side * lerp(wRoof, wRoof * (canopy === 'jet_teardrop' ? 0.72 : 0.90), vc);
        const tumbleBow = Math.sin(vr * Math.PI) * (spec.isSuv ? 0.014 : 0.026);
        row.push(new THREE.Vector3(lerp(xBot, xTop, Math.pow(vr, 0.82)) + side * tumbleBow, lerp(yBot, yTop, vr), z));
      }
      swGrid.push(row);
    }
    const swMesh = new THREE.Mesh(reg.geo(buildPatchGeometry(swGrid, side > 0)), glassMat);
    swMesh.renderOrder = 3;
    bodyGroup.add(swMesh);

    // Slim glossy black B-pillar mullion dividing side door window & quarter glass
    const bColIdx = Math.round(swCols * 0.58);
    const bPts = swGrid.map((row) => row[bColIdx].clone().add(new THREE.Vector3(side * 0.008, 0, 0)));
    const bGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(bPts), 6, 0.015, 5, false));
    sanitizeGeometryNormals(bGeo);
    bodyGroup.add(new THREE.Mesh(bGeo, carbonMat));

    // Crisp OEM satin-black door beltline window weatherstrip molding
    const beltPts = swGrid[0].map((p) => p.clone().add(new THREE.Vector3(side * 0.009, 0.004, 0)));
    const beltGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(beltPts), swCols, 0.013, 5, false));
    sanitizeGeometryNormals(beltGeo);
    bodyGroup.add(new THREE.Mesh(beltGeo, carbonMat));
  }

  // Signature Roof Air Intake Scoop & Dorsal Shark Fin ('valkyrie' & 'track_proto')
  if (spec.hasRoofScoop) {
    const scoopShape = new THREE.Shape();
    scoopShape.moveTo(-0.11, 0);
    scoopShape.quadraticCurveTo(0, 0.14, 0.11, 0);
    scoopShape.closePath();
    const scoopGeo = reg.geo(
      new THREE.ExtrudeGeometry(scoopShape, {
        depth: spec.isLmp ? 0.62 : 0.48,
        bevelEnabled: true,
        bevelThickness: 0.025,
        bevelSize: 0.015,
        bevelSegments: 2
      })
    );
    scaleGeometryUVs(scoopGeo, 2.5);
    sanitizeGeometryNormals(scoopGeo);
    const scoop = new THREE.Mesh(scoopGeo, carbonMat);
    scoop.position.set(0, yRoof + 0.01, zWsTop + 0.08);
    scoop.castShadow = true;
    bodyGroup.add(scoop);

    // Dark intake mouth recess inside front of roof scoop
    const mouth = new THREE.Mesh(reg.geo(new THREE.CircleGeometry(0.072, 12, 0, Math.PI)), darkAlcantaraMat);
    mouth.position.set(0, yRoof + 0.032, zWsTop + 0.052);
    mouth.rotation.y = Math.PI;
    bodyGroup.add(mouth);
  }

  if (spec.hasSharkFin) {
    const finStartZ = zRoofEnd - 0.12;
    const finEndZ = zRearEnd + 0.04;
    const finShape = new THREE.Shape();
    finShape.moveTo(0, yRoofRear + 0.04);
    finShape.lineTo(finEndZ - finStartZ, yRearDeck + 0.24);
    finShape.lineTo(finEndZ - finStartZ, yRearDeck - 0.04);
    finShape.lineTo(0, yRoofRear - 0.16);
    finShape.closePath();

    const finGeo = reg.geo(
      new THREE.ExtrudeGeometry(finShape, {
        depth: 0.024,
        bevelEnabled: true,
        bevelThickness: 0.008,
        bevelSize: 0.008,
        bevelSegments: 2
      })
    );
    finGeo.translate(0, 0, -0.012);
    finGeo.rotateY(-Math.PI / 2); // +X of 2D shape -> +Z rear!
    sanitizeGeometryNormals(finGeo);
    const finMesh = new THREE.Mesh(finGeo, paintMat);
    finMesh.position.set(0, 0, finStartZ);
    finMesh.castShadow = true;
    bodyGroup.add(finMesh);

    // Thin accent stripe tracing dorsal fin trailing edge
    const finEdge = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.032, 0.26, 0.045)), accentMat);
    finEdge.position.set(0, yRearDeck + 0.11, finEndZ - 0.01);
    bodyGroup.add(finEdge);
  }

  // Sculpted brushed aluminum SUV roof rails ('titan_e_suv')
  if (spec.hasRoofRails) {
    for (const side of [-1, 1] as const) {
      const rPts: THREE.Vector3[] = [];
      for (let i = 0; i <= 6; i++) {
        const v = i / 6;
        const rz = lerp(zWsTop + 0.08, zRoofEnd - 0.08, v);
        const rx = side * (wRoof * 0.82);
        const ry = lerp(yRoof, yRoofRear, Math.pow(v, 1.8)) + Math.sin(v * Math.PI) * 0.018 + 0.056;
        rPts.push(new THREE.Vector3(rx, ry, rz));
      }
      const railGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rPts), 14, 0.018, 7, false));
      sanitizeGeometryNormals(railGeo);
      bodyGroup.add(new THREE.Mesh(railGeo, metalMat));

      // Front/mid/rear roof rail stanchion feet
      for (const idx of [0, 3, 6]) {
        const p = rPts[idx];
        const foot = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.032, 0.056, 0.075)), carbonMat);
        foot.position.set(p.x, p.y - 0.028, p.z);
        bodyGroup.add(foot);
      }
    }
    // Subtle sporty SUV tailgate roof spoiler lip
    const hatchLip = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(wRoof * 1.86, 0.045, 0.22)), paintMat);
    hatchLip.position.set(0, yRoofRear + 0.01, zRoofEnd + 0.09);
    hatchLip.rotation.x = 0.14;
    hatchLip.castShadow = true;
    bodyGroup.add(hatchLip);
  }

  // Sculpted Italian Berlinetta flying buttresses ('maranello_sf')
  if (spec.hasFlyingButtresses) {
    for (const side of [-1, 1] as const) {
      const fPts = [
        new THREE.Vector3(side * (wRoof * 0.96), yRoofRear + 0.01, zRoofEnd - 0.05),
        new THREE.Vector3(side * (wRoof * 1.06), lerp(yRoofRear, yRearDeck, 0.42) + 0.06, lerp(zRoofEnd, zRearEnd, 0.42)),
        new THREE.Vector3(side * (wRearBase * 0.88), yRearDeck + 0.02, zRearEnd - 0.14)
      ];
      const fShape = new THREE.Shape();
      fShape.moveTo(0, 0);
      fShape.quadraticCurveTo(0.45, 0.22, 0.92, 0.08);
      fShape.lineTo(0.92, -0.02);
      fShape.lineTo(0.0, -0.06);
      fShape.closePath();
      const fGeo = reg.geo(
        new THREE.ExtrudeGeometry(fShape, { depth: 0.048, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.010, bevelSegments: 2 })
      );
      fGeo.translate(0, 0, -0.024);
      fGeo.rotateY(-Math.PI / 2);
      sanitizeGeometryNormals(fGeo);
      const buttress = new THREE.Mesh(fGeo, paintMat);
      buttress.position.set(fPts[1].x, yRearDeck + 0.01, zRoofEnd - 0.04);
      buttress.rotation.z = side * -0.18;
      buttress.castShadow = true;
      bodyGroup.add(buttress);
    }
  }

  // Hexagonal upper engine deck vents ('solaris_v12')
  if (spec.hasDeckHexVents) {
    const hexGeo = reg.geo(new THREE.CylinderGeometry(0.075, 0.082, 0.022, 6));
    const hexRimGeo = reg.geo(new THREE.TorusGeometry(0.078, 0.008, 6, 6));
    hexRimGeo.rotateX(Math.PI / 2);
    for (const side of [-1, 1] as const) {
      for (let i = 0; i < 3; i++) {
        const vt = lerp(spec.roofEndT + 0.06, spec.rearDeckEndT - 0.10, i / 2);
        const vp = sampleSurfacePoint(dims, vt, side * 0.42, 0.014);
        const vent = new THREE.Mesh(hexGeo, darkAlcantaraMat);
        vent.position.copy(vp);
        vent.rotation.x = 0.12;
        bodyGroup.add(vent);
        const rim = new THREE.Mesh(hexRimGeo, carbonMat);
        rim.position.copy(vp).add(new THREE.Vector3(0, 0.008, 0));
        rim.rotation.x = 0.12;
        bodyGroup.add(rim);
      }
    }
  }

  // Sculptural twin vertical rear aero stabilizer fins ('nordic_jesko')
  if (spec.hasTwinFins) {
    const finStartZ = zRoofEnd - 0.04;
    const finLen = zRearEnd - finStartZ + 0.06;
    const tfShape = new THREE.Shape();
    tfShape.moveTo(0, 0);
    tfShape.quadraticCurveTo(finLen * 0.55, 0.22, finLen, 0.24);
    tfShape.lineTo(finLen * 0.94, 0.02);
    tfShape.lineTo(0, -0.02);
    tfShape.closePath();
    const tfGeo = reg.geo(
      new THREE.ExtrudeGeometry(tfShape, { depth: 0.022, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.005, bevelSegments: 2 })
    );
    tfGeo.translate(0, 0, -0.011);
    tfGeo.rotateY(-Math.PI / 2);
    scaleGeometryUVs(tfGeo, 2.2);
    sanitizeGeometryNormals(tfGeo);

    for (const side of [-1, 1] as const) {
      const fin = new THREE.Mesh(tfGeo, carbonMat);
      fin.position.set(side * (wRoof * 0.72), yRearDeck + 0.02, finStartZ);
      fin.rotation.z = side * -0.10;
      fin.castShadow = true;
      bodyGroup.add(fin);

      const trim = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.028, 0.20, 0.036)), accentMat);
      trim.position.set(side * (wRoof * 0.74), yRearDeck + 0.12, finStartZ + finLen * 0.96);
      bodyGroup.add(trim);
    }
  }

  return { steerWheelPivot, telemetryCluster };
}

// ---------------------------------------------------------------------------
// Front Fascia, Honeycomb Grille, Bumper Styles, Splitter, Canards & Headlights
// ---------------------------------------------------------------------------

interface LuxuryMats {
  champagneMat: THREE.Material;
  plasmaMat: THREE.Material;
  sillGlowMat: THREE.Material;
  pantheonGlowMat: THREE.Material;
}

function buildFrontFasciaAndLights(
  bodyGroup: THREE.Group,
  dims: ComputedDims,
  car: CarBuild,
  carbonMat: THREE.Material,
  accentMat: THREE.Material,
  grilleMat: THREE.Material,
  darkPodMat: THREE.Material,
  lensGlassMat: THREE.Material,
  luxMats: LuxuryMats,
  reg: DisposableRegistry,
  highDetail: boolean
): void {
  const { spec, zMin, rideOffset, widthScale } = dims;
  const bumperStyle: BumperStyleId = car.bodyConfig.bumperStyle ?? 'sport';
  const hlTintId: HeadlightTintId = car.bodyConfig.headlightTint ?? 'xenon';
  const hlHex = HEADLIGHT_TINT_OPTIONS.find((h) => h.id === hlTintId)?.hex ?? 0xf0f9ff;
  const bowScale = spec.noseBowScale ?? 1.0;
  const grilleStyle: GrilleStyle = spec.grilleStyle ?? 'default';
  const hlStyle: HeadlightStyle = spec.headlightStyle ?? 'default';

  const noseSt = evaluateBodyStation(zMin, dims);
  const yFloor = spec.floorClearance + rideOffset;

  // Helper evaluating curved front bumper Z surface matching the lofted domed nose cap!
  const noseFrontZ = (uFrac: number, yNorm: number): number => {
    const a = Math.abs(uFrac);
    const planZ = zMin + computePlanBowZ(0.0, a, bowScale);
    const domeZ = -0.045 * Math.max(0, 1 - a * a) * Math.max(0, 1 - Math.pow(yNorm * 2 - 1, 2) * 0.65);
    return planZ + domeZ;
  };

  // Sculpted brand-signature front grille architecture!
  if (grilleStyle === 'pantheon') {
    // Tall illuminated vertical-slat Pantheon luxury grille ('monarch_lux')
    const pHalfW = noseSt.halfWidthLow * 0.34;
    const pY0 = yFloor + 0.11;
    const pY1 = noseSt.yCenterDeck - 0.03;
    const pZ = noseFrontZ(0, 0.5) - 0.022;
    const back = new THREE.Mesh(reg.geo(new THREE.PlaneGeometry(pHalfW * 1.94, pY1 - pY0)), luxMats.pantheonGlowMat);
    back.position.set(0, (pY0 + pY1) * 0.5, pZ + 0.008);
    back.rotation.y = Math.PI;
    bodyGroup.add(back);

    const framePts = [
      new THREE.Vector3(-pHalfW, pY0, pZ),
      new THREE.Vector3(pHalfW, pY0, pZ),
      new THREE.Vector3(pHalfW * 0.94, pY1, pZ + 0.015),
      new THREE.Vector3(-pHalfW * 0.94, pY1, pZ + 0.015)
    ];
    bodyGroup.add(
      new THREE.Mesh(reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(framePts, true), 28, 0.018, 7, true)), luxMats.champagneMat)
    );
    const slatN = highDetail ? 11 : 7;
    for (let i = 0; i < slatN; i++) {
      const f = (i / (slatN - 1)) * 2 - 1;
      const sx = f * pHalfW * 0.84;
      const slat = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.014, pY1 - pY0 - 0.02, 0.028)), luxMats.champagneMat);
      slat.position.set(sx, (pY0 + pY1) * 0.5, pZ - 0.002 + Math.abs(f) * 0.008);
      bodyGroup.add(slat);
    }
    // Lower intake slit below Pantheon grille
    const lowerBar = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(noseSt.halfWidthLow * 1.48, 0.075, 0.03)), grilleMat);
    lowerBar.position.set(0, yFloor + 0.055, pZ + 0.018);
    bodyGroup.add(lowerBar);
  } else if (grilleStyle === 'horseshoe') {
    // Iconic brushed champagne horseshoe arch front grille ('aether_gt')
    const hW = noseSt.halfWidthLow * 0.24;
    const hY0 = yFloor + 0.06;
    const hY1 = Math.min(noseSt.yCenterDeck - 0.05, yFloor + 0.31);
    const hPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 14; i++) {
      const a = -0.15 + (i / 14) * (Math.PI + 0.3);
      const px = Math.cos(a) * hW;
      const py = lerp(hY0, hY1, Math.max(0, Math.sin(a) * 0.92 + 0.08));
      const pz = noseFrontZ(px / noseSt.halfWidthLow, (py - hY0) / (hY1 - hY0)) - 0.018;
      hPts.push(new THREE.Vector3(px, py, pz));
    }
    bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hPts), 22, 0.016, 7, false)), luxMats.champagneMat));
    const hShape = new THREE.Shape();
    hShape.absarc(0, (hY1 - hY0) * 0.45, hW * 0.92, -Math.PI * 0.12, Math.PI * 1.12, false);
    hShape.lineTo(-hW * 0.85, 0);
    hShape.lineTo(hW * 0.85, 0);
    hShape.closePath();
    const hBackGeo = reg.geo(new THREE.ShapeGeometry(hShape));
    hBackGeo.rotateY(Math.PI);
    const hBack = new THREE.Mesh(hBackGeo, grilleMat);
    hBack.position.set(0, hY0, noseFrontZ(0, 0.4) - 0.012);
    bodyGroup.add(hBack);
    // Flanking lower intake wings
    for (const side of [-1, 1] as const) {
      const wMesh = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(noseSt.halfWidthLow * 0.56, 0.13, 0.04)), grilleMat);
      wMesh.position.set(side * noseSt.halfWidthLow * 0.58, yFloor + 0.12, noseFrontZ(0.58, 0.4) - 0.008);
      wMesh.rotation.y = side * -0.22;
      bodyGroup.add(wMesh);
    }
  } else if (grilleStyle === 'concept_bar') {
    // Minimalist seamless futuristic lower chin intake ('cyber_phantom')
    const slitW = noseSt.halfWidthLow * 1.38;
    const slit = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(slitW, 0.068, 0.04)), darkPodMat);
    slit.position.set(0, yFloor + 0.065, noseFrontZ(0, 0.2) - 0.008);
    bodyGroup.add(slit);
    const chinGlow = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(slitW * 0.96, 0.012, 0.025)), luxMats.sillGlowMat);
    chinGlow.position.set(0, yFloor + 0.042, noseFrontZ(0, 0.1) - 0.016);
    bodyGroup.add(chinGlow);
  } else {
    // Sculpted curved recessed lower honeycomb grille framed cleanly INSIDE the painted bumper
    const grilleFrac =
      grilleStyle === 'suv_wide' || grilleStyle === 'muscle_mouth' || grilleStyle === 'jdm_intercooler'
        ? 0.68
        : bumperStyle === 'gt_aero'
        ? 0.62
        : bumperStyle === 'sport'
        ? 0.56
        : 0.46;
    const grilleH =
      grilleStyle === 'suv_wide'
        ? 0.34
        : grilleStyle === 'muscle_mouth'
        ? 0.24
        : spec.isLmp
        ? 0.12
        : bumperStyle === 'stock'
        ? 0.13
        : 0.16;
    const grilleY0 = grilleStyle === 'suv_wide' ? yFloor + 0.14 : yFloor + 0.045;
    const grilleY1 = Math.min(grilleY0 + grilleH, noseSt.yCenterDeck - 0.06);
    const gCols = highDetail ? 12 : 8;
    const gRows = 3;
    const grilleGrid: THREE.Vector3[][] = [];

    for (let r = 0; r <= gRows; r++) {
      const vr = r / gRows;
      const py = lerp(grilleY0, grilleY1, vr);
      const row: THREE.Vector3[] = [];
      for (let c = 0; c <= gCols; c++) {
        const uc = (c / gCols) * 2 - 1;
        const uFrac = uc * grilleFrac;
        const px = uFrac * noseSt.halfWidthLow;
        const edgeTuck = Math.pow(Math.abs(uc), 3) * 0.012;
        const pz = noseFrontZ(uFrac, vr) - 0.012 + edgeTuck;
        row.push(new THREE.Vector3(px, py, pz));
      }
      grilleGrid.push(row);
    }
    const grilleGeo = reg.geo(buildPatchGeometry(grilleGrid, false));
    bodyGroup.add(new THREE.Mesh(grilleGeo, grilleMat));

    // Crisp slim dark carbon perimeter frame around the lower intake aperture
    const gPerimeter = [
      ...grilleGrid[0],
      ...grilleGrid.slice(1).map((row) => row[gCols]),
      ...[...grilleGrid[gRows]].reverse().slice(1),
      ...[...grilleGrid].reverse().slice(1, gRows).map((row) => row[0])
    ];
    const gFrameGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(gPerimeter, true), highDetail ? 32 : 20, 0.013, 6, true));
    sanitizeGeometryNormals(gFrameGeo);
    bodyGroup.add(new THREE.Mesh(gFrameGeo, grilleStyle === 'suv_wide' ? darkPodMat : carbonMat));

    // Slim curved horizontal aero slats inside lower grille intake
    const slatCount = grilleStyle === 'suv_wide' ? 3 : bumperStyle === 'stock' ? 1 : 2;
    for (let i = 0; i < slatCount; i++) {
      const vf = (i + 1) / (slatCount + 1);
      const sPts = grilleGrid[0].map((p, idx) => {
        const uc = (idx / gCols) * 2 - 1;
        const uFrac = uc * grilleFrac;
        return new THREE.Vector3(p.x, lerp(grilleY0, grilleY1, vf), noseFrontZ(uFrac, vf) - 0.016);
      });
      const slatGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(sPts), 14, grilleStyle === 'suv_wide' ? 0.012 : 0.008, 5, false));
      sanitizeGeometryNormals(slatGeo);
      bodyGroup.add(new THREE.Mesh(slatGeo, carbonMat));
    }

    // Exposed brushed aluminum intercooler core inside JDM drift mouth ('kuro_drift')
    if (grilleStyle === 'jdm_intercooler') {
      const icMat = reg.mat(new THREE.MeshStandardMaterial({ color: 0xbac4cf, metalness: 0.92, roughness: 0.34 }));
      const icCore = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(noseSt.halfWidthLow * 0.86, Math.max(0.08, (grilleY1 - grilleY0) * 0.72), 0.025)), icMat);
      icCore.position.set(0, (grilleY0 + grilleY1) * 0.5, noseFrontZ(0, 0.5) - 0.006);
      bodyGroup.add(icCore);
    }

    // Center vertical intake divider strut for GT / angular wedges / megacars
    if (spec.id === 'gt_apex' || bumperStyle === 'gt_aero' || grilleStyle === 'hex_aggressive' || grilleStyle === 'megacar_aero') {
      const midCol = Math.floor(gCols / 2);
      const vPts = [
        grilleGrid[0][midCol].clone().add(new THREE.Vector3(0, 0, -0.006)),
        grilleGrid[gRows][midCol].clone().add(new THREE.Vector3(0, 0, -0.006))
      ];
      const strutGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(vPts), 4, 0.016, 6, false));
      sanitizeGeometryNormals(strutGeo);
      bodyGroup.add(new THREE.Mesh(strutGeo, carbonMat));
    }

    // SUV brushed front skid plate trim lip ('titan_e_suv')
    if (grilleStyle === 'suv_wide') {
      const skid = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(noseSt.halfWidthLow * 1.15, 0.075, 0.09)), luxMats.champagneMat);
      skid.position.set(0, yFloor + 0.075, noseFrontZ(0, 0.1) - 0.012);
      skid.rotation.x = 0.28;
      bodyGroup.add(skid);
    }

    // Muscle upper dark wide-mouth headlamp recess band ('detroit_viper')
    if (grilleStyle === 'muscle_mouth') {
      const upperBand = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(noseSt.halfWidthLow * 1.82, 0.125, 0.05)), darkPodMat);
      upperBand.position.set(0, noseSt.yCenterDeck - 0.10, noseFrontZ(0, 0.85) - 0.012);
      bodyGroup.add(upperBand);
    }
  }

  // Sculpted corner side brake-cooling air-curtain ducts tucked flush along outer bumper cheeks
  if (grilleStyle !== 'concept_bar') {
    for (const side of [-1, 1] as const) {
      const dCols = 4;
      const dRows = 2;
      const ductGrid: THREE.Vector3[][] = [];
      for (let r = 0; r <= dRows; r++) {
        const vr = r / dRows;
        const py = lerp(yFloor + 0.06, Math.min(yFloor + (spec.isSuv ? 0.34 : 0.20), noseSt.yCenterDeck - 0.06), vr);
        const row: THREE.Vector3[] = [];
        for (let c = 0; c <= dCols; c++) {
          const vc = c / dCols;
          const uAbs = lerp(0.68, 0.94, vc);
          const px = side * uAbs * noseSt.halfWidthLow;
          const pz = noseFrontZ(uAbs, vr) - 0.008;
          row.push(new THREE.Vector3(px, py, pz));
        }
        ductGrid.push(row);
      }
      const ductGeo = reg.geo(buildPatchGeometry(ductGrid, side < 0));
      bodyGroup.add(new THREE.Mesh(ductGeo, grilleMat));

      // Sleek corner aero splitter vane bisecting each side intake
      const vanePts = [
        new THREE.Vector3(side * 0.69 * noseSt.halfWidthLow, lerp(yFloor + 0.06, yFloor + 0.20, 0.48), noseFrontZ(0.69, 0.5) - 0.018),
        new THREE.Vector3(side * 0.93 * noseSt.halfWidthLow, lerp(yFloor + 0.06, yFloor + 0.20, 0.52), noseFrontZ(0.93, 0.5) - 0.018)
      ];
      const vaneGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(vanePts), 6, 0.010, 5, false));
      sanitizeGeometryNormals(vaneGeo);
      bodyGroup.add(new THREE.Mesh(vaneGeo, bumperStyle === 'gt_aero' ? accentMat : carbonMat));
    }
  }

  // Sleek thin dark satin-carbon front aerodynamic splitter blade neatly hugging the nose bumper!
  const spMode = car.bodyConfig.frontSplitter;
  const spExtend = spMode === 'race' ? 0.19 : spMode === 'street' ? 0.11 : 0.04;
  const spHalfW = noseSt.halfWidthMid * (spMode === 'race' ? 1.01 : 0.97);
  const spRearY = 0.36;

  const spShape = new THREE.Shape();
  spShape.moveTo(-spHalfW, spRearY);
  spShape.quadraticCurveTo(-spHalfW * 0.88, 0.02, -spHalfW * 0.42, -spExtend * 0.82);
  spShape.quadraticCurveTo(0, -spExtend - 0.035, spHalfW * 0.42, -spExtend * 0.82);
  spShape.quadraticCurveTo(spHalfW * 0.88, 0.02, spHalfW, spRearY);
  spShape.lineTo(spHalfW * 0.92, spRearY + 0.12);
  spShape.lineTo(-spHalfW * 0.92, spRearY + 0.12);
  spShape.closePath();

  const spGeo = reg.geo(
    new THREE.ExtrudeGeometry(spShape, {
      depth: spMode === 'race' ? 0.026 : 0.020,
      bevelEnabled: true,
      bevelThickness: 0.005,
      bevelSize: 0.008,
      bevelSegments: 2
    })
  );
  spGeo.rotateX(Math.PI / 2); // XY shape -> XZ flat splitter, -Y becomes -Z forward!
  scaleGeometryUVs(spGeo, 2.2);
  sanitizeGeometryNormals(spGeo);
  const splitterMesh = new THREE.Mesh(spGeo, carbonMat);
  splitterMesh.position.set(0, yFloor + 0.024, zMin - 0.01);
  splitterMesh.castShadow = true;
  bodyGroup.add(splitterMesh);

  if (spMode === 'race') {
    // Thin crisp accent pinstripe tracing leading blade edge
    const edgePts = [
      new THREE.Vector3(-spHalfW * 0.92, yFloor + 0.012, zMin + 0.14),
      new THREE.Vector3(-spHalfW * 0.42, yFloor + 0.012, zMin - spExtend * 0.82 - 0.006),
      new THREE.Vector3(0, yFloor + 0.012, zMin - spExtend - 0.044),
      new THREE.Vector3(spHalfW * 0.42, yFloor + 0.012, zMin - spExtend * 0.82 - 0.006),
      new THREE.Vector3(spHalfW * 0.92, yFloor + 0.012, zMin + 0.14)
    ];
    const edgeGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(edgePts), 22, 0.008, 6, false));
    sanitizeGeometryNormals(edgeGeo);
    bodyGroup.add(new THREE.Mesh(edgeGeo, accentMat));

    if (highDetail) {
      const rodMat = reg.mat(new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.88, roughness: 0.28 }));
      for (const side of [-1, 1] as const) {
        const rod = new THREE.Mesh(reg.geo(new THREE.CylinderGeometry(0.005, 0.005, 0.10, 6)), rodMat);
        rod.position.set(side * 0.26, yFloor + 0.068, zMin - 0.075);
        rod.rotation.x = 0.42;
        bodyGroup.add(rod);
      }
    }
  }

  // Subtle swept front bumper dive-plane canards ('gt_aero', track_proto, nordic_jesko, solaris_v12!)
  if (bumperStyle === 'gt_aero' || spec.isLmp || spec.hasFrontDivePlanes) {
    const canardShape = new THREE.Shape();
    canardShape.moveTo(0, 0);
    canardShape.quadraticCurveTo(0.085, 0.02, 0.115, 0.12);
    canardShape.lineTo(0.0, 0.28);
    canardShape.closePath();
    const canardGeo = reg.geo(
      new THREE.ExtrudeGeometry(canardShape, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 1 })
    );
    canardGeo.rotateX(Math.PI / 2);
    scaleGeometryUVs(canardGeo, 2.5);
    sanitizeGeometryNormals(canardGeo);

    for (const side of [-1, 1] as const) {
      const canard = new THREE.Mesh(canardGeo, carbonMat);
      canard.position.set(side * (noseSt.halfWidthMid * 0.90), yFloor + 0.20, zMin + 0.24);
      canard.scale.x = side;
      canard.rotation.x = -0.25;
      canard.rotation.z = side * 0.14;
      bodyGroup.add(canard);
    }
  }

  // Champagne-gold Spirit-style hood emblem ornament ('monarch_lux')
  if (spec.hasHoodOrnament) {
    const ornPt = sampleSurfacePoint(dims, 0.022, 0, 0.012);
    const plinth = new THREE.Mesh(reg.geo(new THREE.CylinderGeometry(0.022, 0.028, 0.018, 12)), luxMats.champagneMat);
    plinth.position.copy(ornPt);
    bodyGroup.add(plinth);
    const figure = new THREE.Mesh(reg.geo(new THREE.ConeGeometry(0.012, 0.085, 8)), luxMats.champagneMat);
    figure.position.copy(ornPt).add(new THREE.Vector3(0, 0.048, -0.005));
    figure.rotation.x = 0.22;
    bodyGroup.add(figure);
    for (const side of [-1, 1] as const) {
      const wing = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.006, 0.028, 0.068)), luxMats.champagneMat);
      wing.position.copy(ornPt).add(new THREE.Vector3(side * 0.014, 0.056, 0.022));
      wing.rotation.y = side * -0.28;
      wing.rotation.x = 0.35;
      bodyGroup.add(wing);
    }
  }

  // Brand-signature headlights!
  const projMat = reg.mat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(hlHex),
      emissiveIntensity: 1.75,
      roughness: 0.10,
      metalness: 0.25
    })
  );
  const drlMat = reg.mat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(hlHex),
      emissiveIntensity: 1.45,
      roughness: 0.14
    })
  );

  // Surface-conforming curved 3D smoked headlamp housing + bezel seal + Bi-LED projectors + clear polycarbonate cover
  const addCurvedHeadlightPod = (
    side: -1 | 1,
    t0: number,
    t1: number,
    u0: number,
    u1: number,
    halfSpanMax: number,
    projCount: number
  ): void => {
    const pRows = highDetail ? 6 : 4;
    const pCols = highDetail ? 5 : 4;
    const bucketGrid: THREE.Vector3[][] = [];
    const lensGrid: THREE.Vector3[][] = [];

    for (let r = 0; r <= pRows; r++) {
      const vr = r / pRows;
      const tCenter = lerp(t0, t1, Math.pow(vr, 0.92));
      const tHalfSpan = lerp(halfSpanMax * 0.48, halfSpanMax, Math.sin(vr * Math.PI * 0.86)) * (1 - vr * 0.25);
      const uVal = side * lerp(u0, u1, vr);
      const bRow: THREE.Vector3[] = [];
      const lRow: THREE.Vector3[] = [];
      for (let c = 0; c <= pCols; c++) {
        const vc = c / pCols;
        const t = tCenter + (vc - 0.5) * 2 * tHalfSpan;
        const dome = Math.sin(vr * Math.PI) * Math.sin(vc * Math.PI);
        bRow.push(sampleSurfacePoint(dims, t, uVal, 0.0055 + dome * 0.003));
        lRow.push(sampleSurfacePoint(dims, t, uVal, 0.021 + dome * 0.011));
      }
      bucketGrid.push(bRow);
      lensGrid.push(lRow);
    }

    const bucketGeo = reg.geo(buildPatchGeometry(bucketGrid, side > 0));
    bodyGroup.add(new THREE.Mesh(bucketGeo, darkPodMat));

    const sealPts = [
      ...bucketGrid.map((row) => row[0]),
      ...[...bucketGrid].reverse().map((row) => row[pCols]),
      bucketGrid[0][0].clone()
    ];
    const sealGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(sealPts), 20, 0.0085, 5, false));
    sanitizeGeometryNormals(sealGeo);
    bodyGroup.add(new THREE.Mesh(sealGeo, carbonMat));

    if (projCount > 0) {
      const projGeo = reg.geo(new THREE.SphereGeometry(0.024, 10, 8));
      const bezelGeo = reg.geo(new THREE.TorusGeometry(0.026, 0.005, 6, 14));
      for (let k = 0; k < projCount; k++) {
        const f = (k + 0.55) / (projCount + 0.2);
        const pt = lerp(t0, t1, f);
        const pu = lerp(u0, u1, f);
        const pPos = sampleSurfacePoint(dims, pt, side * pu, 0.013);
        const proj = new THREE.Mesh(projGeo, projMat);
        proj.scale.set(1.15, 0.55, 1.32);
        proj.position.copy(pPos);
        proj.rotation.y = side * -0.42;
        proj.rotation.x = 0.24;
        bodyGroup.add(proj);

        const bzl = new THREE.Mesh(bezelGeo, carbonMat);
        bzl.position.copy(pPos).add(new THREE.Vector3(0, 0.002, -0.004));
        bzl.rotation.x = Math.PI * 0.36;
        bzl.rotation.y = side * -0.35;
        bodyGroup.add(bzl);
      }
    }

    const lensGeo = reg.geo(buildPatchGeometry(lensGrid, side > 0));
    const lensMesh = new THREE.Mesh(lensGeo, lensGlassMat);
    lensMesh.renderOrder = 4;
    bodyGroup.add(lensMesh);
  };

  if (hlStyle === 'plasma_bar') {
    // Full-width futuristic cyan-champagne horizon plasma LED lightbar ('cyber_phantom')
    for (const side of [-1, 1] as const) {
      addCurvedHeadlightPod(side, 0.026, 0.084, 0.38, 0.94, 0.022, 2);
    }
    const barPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 16; i++) {
      const u = (i / 16) * 2 - 1;
      barPts.push(sampleSurfacePoint(dims, 0.026 + Math.abs(u) * 0.055, u * 0.94, 0.015));
    }
    const barCurve = new THREE.CatmullRomCurve3(barPts);
    bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(barCurve, 28, 0.020, 6, false)), darkPodMat));
    bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(barCurve, 28, 0.011, 8, false)), luxMats.plasmaMat));
    const pLens = new THREE.Mesh(reg.geo(new THREE.TubeGeometry(barCurve, 24, 0.023, 6, false)), lensGlassMat);
    pLens.renderOrder = 4;
    bodyGroup.add(pLens);
  } else if (hlStyle === 'y_blade') {
    // Sharp angular Y-shaped DRL blades inside recessed smoked polycarbonate housing ('solaris_v12')
    for (const side of [-1, 1] as const) {
      addCurvedHeadlightPod(side, 0.026, 0.124, 0.44, 0.94, 0.034, 2);

      const p0 = sampleSurfacePoint(dims, 0.030, side * 0.47, 0.016);
      const pFork = sampleSurfacePoint(dims, 0.068, side * 0.68, 0.017);
      const pTop = sampleSurfacePoint(dims, 0.116, side * 0.79, 0.016);
      const pOut = sampleSurfacePoint(dims, 0.094, side * 0.92, 0.015);

      for (const seg of [[p0, pFork], [pFork, pTop], [pFork, pOut]]) {
        const g = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(seg), 8, 0.0095, 6, false));
        sanitizeGeometryNormals(g);
        bodyGroup.add(new THREE.Mesh(g, drlMat));
      }
    }
  } else if (hlStyle === 'katana') {
    // Slanted aggressive katana-blade LEDs inside smoked JDM projector housing ('kuro_drift')
    for (const side of [-1, 1] as const) {
      addCurvedHeadlightPod(side, 0.024, 0.104, 0.42, 0.94, 0.030, 2);
      const bladePts = [
        sampleSurfacePoint(dims, 0.026, side * 0.44, 0.016),
        sampleSurfacePoint(dims, 0.056, side * 0.68, 0.017),
        sampleSurfacePoint(dims, 0.098, side * 0.93, 0.016)
      ];
      const bCurve = new THREE.CatmullRomCurve3(bladePts);
      const bGeo = reg.geo(new THREE.TubeGeometry(bCurve, 14, 0.0105, 6, false));
      sanitizeGeometryNormals(bGeo);
      bodyGroup.add(new THREE.Mesh(bGeo, drlMat));
    }
  } else if (hlStyle === 'split_suv') {
    // Split-tier luxury SUV upper smoked DRL housing + lower matrix projector pods ('titan_e_suv')
    for (const side of [-1, 1] as const) {
      addCurvedHeadlightPod(side, 0.020, 0.076, 0.40, 0.94, 0.024, 2);
      const browPts = [
        sampleSurfacePoint(dims, 0.022, side * 0.42, 0.015),
        sampleSurfacePoint(dims, 0.042, side * 0.72, 0.016),
        sampleSurfacePoint(dims, 0.072, side * 0.93, 0.014)
      ];
      const bCurve = new THREE.CatmullRomCurve3(browPts);
      bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(bCurve, 12, 0.0105, 6, false)), drlMat));
      // Lower matrix bumper projector pods
      const podX = side * noseSt.halfWidthLow * 0.78;
      const podY = noseSt.yCenterDeck - 0.24;
      const podZ = noseFrontZ(0.78, 0.65) - 0.014;
      const pod = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.18, 0.085, 0.045)), darkPodMat);
      pod.position.set(podX, podY, podZ);
      pod.rotation.y = side * -0.20;
      bodyGroup.add(pod);
      for (const k of [-0.042, 0.042]) {
        const lamp = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.055, 0.045, 0.032)), projMat);
        lamp.position.set(podX + k, podY, podZ - 0.014);
        lamp.rotation.y = side * -0.20;
        bodyGroup.add(lamp);
      }
    }
  } else if (hlStyle === 'crystal_eyebrow') {
    // Aristocratic slim crystal LED housings flanking Pantheon grille ('monarch_lux')
    for (const side of [-1, 1] as const) {
      addCurvedHeadlightPod(side, 0.018, 0.062, 0.40, 0.91, 0.022, 2);
      const browPts = [
        sampleSurfacePoint(dims, 0.019, side * 0.42, 0.015),
        sampleSurfacePoint(dims, 0.033, side * 0.68, 0.016),
        sampleSurfacePoint(dims, 0.056, side * 0.90, 0.013)
      ];
      const bCurve = new THREE.CatmullRomCurve3(browPts);
      bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(bCurve, 12, 0.010, 6, false)), drlMat));
      const trim = new THREE.Mesh(reg.geo(new THREE.TubeGeometry(bCurve, 12, 0.007, 5, false)), luxMats.champagneMat);
      trim.position.y = -0.014;
      bodyGroup.add(trim);
    }
  } else if (hlStyle === 'oval_4dot') {
    // Signature tilted oval 4-dot matrix LED headlights ('stuttgart_99x')
    for (const side of [-1, 1] as const) {
      const centerPt = sampleSurfacePoint(dims, 0.072, side * 0.72, 0.014);
      const ovGroup = new THREE.Group();
      ovGroup.position.copy(centerPt);
      ovGroup.rotation.x = 0.46;
      ovGroup.rotation.y = side * -0.24;
      ovGroup.rotation.z = side * 0.14;

      const rim = new THREE.Mesh(reg.geo(new THREE.TorusGeometry(0.095, 0.014, 8, 22)), carbonMat);
      rim.scale.set(0.82, 1.24, 1);
      rim.rotation.x = Math.PI / 2;
      ovGroup.add(rim);

      const back = new THREE.Mesh(reg.geo(new THREE.CircleGeometry(0.092, 20)), darkPodMat);
      back.scale.set(0.82, 1.24, 1);
      back.rotation.x = -Math.PI / 2;
      ovGroup.add(back);

      for (const [dx, dz] of [[-0.032, -0.044], [0.032, -0.044], [-0.032, 0.044], [0.032, 0.044]]) {
        const dot = new THREE.Mesh(reg.geo(new THREE.SphereGeometry(0.018, 8, 8)), projMat);
        dot.position.set(dx, 0.012, dz);
        ovGroup.add(dot);
      }
      const ovLens = new THREE.Mesh(reg.geo(new THREE.SphereGeometry(0.095, 16, 12)), lensGlassMat);
      ovLens.scale.set(0.80, 0.24, 1.22);
      ovLens.position.y = 0.018;
      ovLens.renderOrder = 4;
      ovGroup.add(ovLens);
      bodyGroup.add(ovGroup);
    }
  } else if (hlStyle === 'quad_halo') {
    // Menacing quad-halo angel-eye headlamps tucked inside muscle dark wide-mouth ('detroit_viper')
    const hy = noseSt.yCenterDeck - 0.10;
    const hz = noseFrontZ(0.72, 0.85) - 0.034;
    for (const side of [-1, 1] as const) {
      for (const offset of [0.56, 0.78]) {
        const hx = side * noseSt.halfWidthLow * offset;
        const halo = new THREE.Mesh(reg.geo(new THREE.TorusGeometry(0.042, 0.0085, 8, 22)), drlMat);
        halo.position.set(hx, hy, hz);
        halo.rotation.y = Math.PI;
        bodyGroup.add(halo);
        const core = new THREE.Mesh(reg.geo(new THREE.CircleGeometry(0.022, 12)), projMat);
        core.position.set(hx, hy, hz + 0.004);
        core.rotation.y = Math.PI;
        bodyGroup.add(core);
      }
    }
  } else if (hlStyle === 'c_line_quad') {
    // Slim horizontal quad-LED crystalline headlights inside smoked glass bezel ('aether_gt')
    for (const side of [-1, 1] as const) {
      addCurvedHeadlightPod(side, 0.026, 0.064, 0.38, 0.92, 0.024, 0);
      for (let k = 0; k < 4; k++) {
        const f = (k + 0.5) / 4;
        const qPt = sampleSurfacePoint(dims, lerp(0.028, 0.060, f), side * lerp(0.42, 0.88, f), 0.015);
        const cube = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.034, 0.022, 0.036)), projMat);
        cube.position.copy(qPt);
        cube.rotation.y = side * -0.25;
        bodyGroup.add(cube);
      }
    }
  } else if (hlStyle === 'boomerang') {
    // Slim C-clamp boomerang headlamps inside smoked Italian supercar pod ('maranello_sf')
    for (const side of [-1, 1] as const) {
      addCurvedHeadlightPod(side, 0.026, 0.126, 0.42, 0.93, 0.032, 2);
      const bPts = [
        sampleSurfacePoint(dims, 0.028, side * 0.44, 0.016),
        sampleSurfacePoint(dims, 0.045, side * 0.78, 0.017),
        sampleSurfacePoint(dims, 0.095, side * 0.92, 0.016),
        sampleSurfacePoint(dims, 0.124, side * 0.82, 0.014)
      ];
      const bCurve = new THREE.CatmullRomCurve3(bPts);
      const bGeo = reg.geo(new THREE.TubeGeometry(bCurve, 18, 0.0095, 6, false));
      sanitizeGeometryNormals(bGeo);
      bodyGroup.add(new THREE.Mesh(bGeo, drlMat));
    }
  } else {
    // Default / 'teardrop_dot': Swept-Back Crystal Glass Headlight Pods hugging sculpted front fenders!
    for (const side of [-1, 1] as const) {
      // Swept aerodynamic teardrop pod patch along t=[0.025..0.145], u=[0.42..0.92]
      const pRows = highDetail ? 6 : 4;
      const pCols = highDetail ? 6 : 4;
      const bucketGrid: THREE.Vector3[][] = [];
      const lensGrid: THREE.Vector3[][] = [];

      for (let r = 0; r <= pRows; r++) {
        const vr = r / pRows; // 0 = inner nose tip, 1 = outer swept wing tip
        const tCenter = lerp(0.036, 0.132, Math.pow(vr, 0.92));
        const tHalfSpan = lerp(0.015, 0.036, Math.sin(vr * Math.PI * 0.85)) * (1 - vr * 0.35);
        const uVal = side * lerp(0.42, 0.91, vr);
        const bucketRow: THREE.Vector3[] = [];
        const lensRow: THREE.Vector3[] = [];
        for (let c = 0; c <= pCols; c++) {
          const vc = c / pCols; // 0 = front leading edge, 1 = rear trailing edge
          const t = tCenter + (vc - 0.5) * 2 * tHalfSpan;
          const dome = Math.sin(vr * Math.PI) * Math.sin(vc * Math.PI);
          bucketRow.push(sampleSurfacePoint(dims, t, uVal, 0.004 + dome * 0.003));
          lensRow.push(sampleSurfacePoint(dims, t, uVal, 0.016 + dome * 0.014));
        }
        bucketGrid.push(bucketRow);
        lensGrid.push(lensRow);
      }

      // Recessed glossy black headlight housing bucket
      const bucketGeo = reg.geo(buildPatchGeometry(bucketGrid, side > 0));
      bodyGroup.add(new THREE.Mesh(bucketGeo, darkPodMat));

      // Crisp perimeter dark rubber housing seal
      const hlSealPts = [
        ...bucketGrid.map((row) => row[0]),
        ...[...bucketGrid].reverse().map((row) => row[pCols]),
        bucketGrid[0][0].clone()
      ];
      const sealGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hlSealPts), 22, 0.009, 5, false));
      sanitizeGeometryNormals(sealGeo);
      bodyGroup.add(new THREE.Mesh(sealGeo, carbonMat));

      // Twin/triple glowing crystalline LED projector optics nested cleanly inside pod
      const projGeo = reg.geo(new THREE.SphereGeometry(0.030, 12, 10));
      const projCoords: [number, number][] = [
        [0.056, 0.55],
        [0.084, 0.69],
        [0.108, 0.80]
      ];
      for (const [pt, pu] of projCoords) {
        const pPos = sampleSurfacePoint(dims, pt, side * pu, 0.012);
        const proj = new THREE.Mesh(projGeo, projMat);
        proj.scale.set(1.15, 0.56, 1.38);
        proj.position.copy(pPos);
        proj.rotation.y = side * -0.45;
        proj.rotation.x = 0.24;
        bodyGroup.add(proj);
      }

      // Bold razor-sharp angular boomerang DRL light-blade signature hugging lower/front edge!
      const drlPts: THREE.Vector3[] = [];
      for (let r = 0; r <= pRows; r++) {
        drlPts.push(bucketGrid[r][0].clone().add(new THREE.Vector3(0, 0.009, 0)));
      }
      drlPts.push(bucketGrid[pRows][Math.floor(pCols * 0.65)].clone().add(new THREE.Vector3(0, 0.010, 0)));
      const drlGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(drlPts), 18, 0.011, 6, false));
      sanitizeGeometryNormals(drlGeo);
      bodyGroup.add(new THREE.Mesh(drlGeo, drlMat));

      // Flush crystal clear aerodynamic curved headlight glass lens cover
      const lensGeo = reg.geo(buildPatchGeometry(lensGrid, side > 0));
      const lensMesh = new THREE.Mesh(lensGeo, lensGlassMat);
      lensMesh.renderOrder = 4;
      bodyGroup.add(lensMesh);
    }
  }
}

// ---------------------------------------------------------------------------
// Rear Fascia, Wrap-around Taillights, Venturi Diffuser, Exhaust & Airfoil Wing
// ---------------------------------------------------------------------------

function buildHollowExhaustPipe(
  outerR: number,
  innerR: number,
  length: number,
  barrelMat: THREE.Material,
  boreMat: THREE.Material,
  tipMat: THREE.Material,
  reg: DisposableRegistry,
  segs = 18
): THREE.Group {
  const g = new THREE.Group();
  // Hollow chamfered barrel via LatheGeometry (aligned around Z pointing rearward +Z!)
  const pts = [
    new THREE.Vector2(innerR, 0),
    new THREE.Vector2(outerR, 0),
    new THREE.Vector2(outerR, length - 0.02),
    new THREE.Vector2(outerR * 0.96, length),
    new THREE.Vector2(innerR * 1.02, length),
    new THREE.Vector2(innerR, length - 0.015)
  ];
  const pipeGeo = reg.geo(new THREE.LatheGeometry(pts, segs));
  pipeGeo.rotateX(Math.PI / 2);
  g.add(new THREE.Mesh(pipeGeo, barrelMat));

  // Heat-blued titanium tip collar ring on the outer rear lip
  const tipRingGeo = reg.geo(new THREE.CylinderGeometry(outerR * 1.015, outerR * 1.015, 0.065, segs, 1, true));
  tipRingGeo.rotateX(Math.PI / 2);
  const tipRing = new THREE.Mesh(tipRingGeo, tipMat);
  tipRing.position.z = length - 0.032;
  g.add(tipRing);

  // Dark soot inner bore backing plug deep inside pipe
  const bore = new THREE.Mesh(reg.geo(new THREE.CircleGeometry(innerR * 0.99, segs)), boreMat);
  bore.position.z = 0.03;
  g.add(bore);

  return g;
}

function buildRearFasciaAndAero(
  bodyGroup: THREE.Group,
  dims: ComputedDims,
  car: CarBuild,
  carbonMat: THREE.Material,
  accentMat: THREE.Material,
  grilleMat: THREE.Material,
  metalMat: THREE.Material,
  darkPodMat: THREE.Material,
  lensGlassMat: THREE.Material,
  tailLightMat: THREE.MeshStandardMaterial,
  reverseLightMat: THREE.MeshStandardMaterial,
  luxMats: LuxuryMats,
  reg: DisposableRegistry,
  highDetail: boolean
): {
  flameLeft: THREE.Mesh;
  flameRight: THREE.Mesh;
  extraFlames: THREE.Mesh[];
  nitroGlow: THREE.PointLight;
} {
  const { spec, zMax, rideOffset, widthScale } = dims;
  const tailSt = evaluateBodyStation(zMax - 0.08, dims);
  const yFloor = spec.floorClearance + rideOffset;
  const bowScale = spec.noseBowScale ?? 1.0;
  const tlStyle: TaillightStyle = spec.taillightStyle ?? 'default';
  const exhaustStyle: ExhaustStyleId =
    car.bodyConfig.exhaustStyle ??
    spec.defaultExhaust ??
    (spec.id === 'valkyrie' ? 'center_titanium' : spec.id === 'gt_apex' ? 'quad' : 'dual');

  // Contoured curved recessed honeycomb rear heat-extractor fascia mesh matching tail bow
  const fasciaW = tailSt.halfWidthMid * 1.52;
  const fasciaH = spec.isSuv ? 0.28 : 0.22;
  const fasciaY = yFloor + (spec.isSuv ? 0.44 : 0.34);
  const rgCols = 10;
  const rgGrid: THREE.Vector3[][] = [];
  for (let r = 0; r <= 2; r++) {
    const py = fasciaY + (r / 2 - 0.5) * fasciaH;
    const row: THREE.Vector3[] = [];
    for (let c = 0; c <= rgCols; c++) {
      const uc = (c / rgCols) * 2 - 1;
      const px = uc * fasciaW * 0.5;
      const pz = zMax + computePlanBowZ(1.0, Math.abs(uc), bowScale) + 0.032 * (1 - uc * uc) + 0.008;
      row.push(new THREE.Vector3(px, py, pz));
    }
    rgGrid.push(row);
  }
  const rearGrille = new THREE.Mesh(reg.geo(buildPatchGeometry(rgGrid, true)), grilleMat);
  bodyGroup.add(rearGrille);

  // Clean recessed rear license plate detail + 3D brushed-metallic manufacturer wordmark
  if (highDetail) {
    const plateMat = reg.mat(
      new THREE.MeshStandardMaterial({ map: getPlateTexture(), roughness: 0.42, metalness: 0.1 })
    );
    const plate = new THREE.Mesh(reg.geo(new THREE.PlaneGeometry(0.42, 0.105)), plateMat);
    plate.position.set(0, yFloor + (spec.isSuv ? 0.44 : 0.27), zMax + 0.044);
    bodyGroup.add(plate);

    const chassisDef = getChassisDef(car.chassis);
    const wordmarkMat = reg.mat(
      new THREE.MeshStandardMaterial({
        map: getBrandWordmarkTexture(chassisDef.brand),
        transparent: true,
        alphaTest: 0.12,
        roughness: 0.22,
        metalness: 0.86
      })
    );
    const wordmark = new THREE.Mesh(reg.geo(new THREE.PlaneGeometry(0.36, 0.068)), wordmarkMat);
    const tlBaseY = spec.rearTailY + rideOffset - 0.055;
    wordmark.position.set(0, tlBaseY + (spec.isSuv ? 0.052 : 0.038), zMax + 0.036);
    bodyGroup.add(wordmark);
  }

  // Brand-signature taillights (all primary crimson brake lights share tailLightMat!)
  const tlY = spec.rearTailY + rideOffset - 0.055;
  const barHalfW = tailSt.halfWidthMid * 0.88;
  const tlPts = [
    new THREE.Vector3(-barHalfW, tlY - 0.01, zMax - 0.16 * bowScale),
    new THREE.Vector3(-barHalfW * 0.72, tlY, zMax + 0.002),
    new THREE.Vector3(0, tlY + 0.008, zMax + 0.015),
    new THREE.Vector3(barHalfW * 0.72, tlY, zMax + 0.002),
    new THREE.Vector3(barHalfW, tlY - 0.01, zMax - 0.16 * bowScale)
  ];
  const tlCurve = new THREE.CatmullRomCurve3(tlPts);

  if (tlStyle === 'y_blade') {
    // Razor-sharp Y-blade taillights ('solaris_v12')
    for (const side of [-1, 1] as const) {
      const pInner = new THREE.Vector3(side * barHalfW * 0.36, tlY, zMax + 0.022);
      const pFork = new THREE.Vector3(side * barHalfW * 0.68, tlY + 0.006, zMax + 0.010);
      const pTop = new THREE.Vector3(side * barHalfW * 0.96, tlY + 0.045, zMax - 0.06 * bowScale);
      const pBot = new THREE.Vector3(side * barHalfW * 0.94, tlY - 0.042, zMax - 0.055 * bowScale);
      bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.46, 0.11, 0.04)), darkPodMat).translateX(side * barHalfW * 0.66).translateY(tlY).translateZ(zMax - 0.012));
      for (const seg of [[pInner, pFork], [pFork, pTop], [pFork, pBot]]) {
        bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(seg), 8, 0.012, 6, false)), tailLightMat));
      }
      const rev = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.14, 0.018, 0.025)), reverseLightMat);
      rev.position.set(side * barHalfW * 0.34, tlY - 0.044, zMax + 0.018);
      bodyGroup.add(rev);
    }
  } else if (tlStyle === 'full_laser') {
    // Full-width floating crimson laser blade ('aether_gt')
    const trough = new THREE.Mesh(reg.geo(new THREE.TubeGeometry(tlCurve, 28, 0.042, 6, false)), darkPodMat);
    trough.position.z = -0.012;
    bodyGroup.add(trough);
    bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(tlCurve, 32, 0.014, 8, false)), tailLightMat));
    for (const side of [-1, 1] as const) {
      const rev = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.16, 0.018, 0.028)), reverseLightMat);
      rev.position.set(side * barHalfW * 0.25, tlY - 0.048, zMax + 0.014);
      bodyGroup.add(rev);
    }
  } else if (tlStyle === 'twin_ring') {
    // Twin round-ring JDM taillights per side ('kuro_drift')
    const recess = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(barHalfW * 1.9, 0.13, 0.04)), darkPodMat);
    recess.position.set(0, tlY, zMax - 0.008);
    bodyGroup.add(recess);
    for (const side of [-1, 1] as const) {
      for (const frac of [0.56, 0.78]) {
        const ring = new THREE.Mesh(reg.geo(new THREE.TorusGeometry(0.044, 0.010, 8, 22)), tailLightMat);
        ring.position.set(side * barHalfW * frac, tlY, zMax + 0.018);
        bodyGroup.add(ring);
        if (frac < 0.65) {
          const rev = new THREE.Mesh(reg.geo(new THREE.CircleGeometry(0.018, 12)), reverseLightMat);
          rev.position.set(side * barHalfW * frac, tlY, zMax + 0.014);
          bodyGroup.add(rev);
        }
      }
    }
  } else if (tlStyle === 'ruby_vertical') {
    // Aristocratic vertical ruby crystal tail jewels with champagne chrome bezels ('monarch_lux')
    for (const side of [-1, 1] as const) {
      const tx = side * barHalfW * 0.88;
      const bezel = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.095, 0.22, 0.042)), luxMats.champagneMat);
      bezel.position.set(tx, tlY - 0.06, zMax + 0.002);
      bodyGroup.add(bezel);
      const jewel = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.056, 0.18, 0.036)), tailLightMat);
      jewel.position.set(tx, tlY - 0.06, zMax + 0.014);
      bodyGroup.add(jewel);
      const rev = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.022, 0.08, 0.032)), reverseLightMat);
      rev.position.set(tx - side * 0.026, tlY - 0.06, zMax + 0.018);
      bodyGroup.add(rev);
    }
  } else if (tlStyle === 'twin_vertical_blade') {
    // Sharp vertical twin-blade rear LEDs ('nordic_jesko')
    for (const side of [-1, 1] as const) {
      for (const offset of [0.68, 0.84]) {
        const blade = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.022, 0.16, 0.036)), tailLightMat);
        blade.position.set(side * barHalfW * offset, tlY - 0.02, zMax + 0.008 - (offset - 0.68) * 0.14);
        blade.rotation.z = side * -0.18;
        bodyGroup.add(blade);
      }
      const rev = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.12, 0.018, 0.024)), reverseLightMat);
      rev.position.set(side * barHalfW * 0.42, tlY - 0.04, zMax + 0.018);
      bodyGroup.add(rev);
    }
  } else if (tlStyle === 'porsche_bar') {
    // Full-width crimson lightbar with illuminated rear lettering bar ('stuttgart_99x')
    const trough = new THREE.Mesh(reg.geo(new THREE.TubeGeometry(tlCurve, 28, 0.032, 6, false)), darkPodMat);
    trough.position.z = -0.012;
    bodyGroup.add(trough);
    bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(tlCurve, 30, 0.013, 8, false)), tailLightMat));
    const scriptBar = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(barHalfW * 0.72, 0.012, 0.024)), luxMats.champagneMat);
    scriptBar.position.set(0, tlY - 0.034, zMax + 0.018);
    bodyGroup.add(scriptBar);
    for (const side of [-1, 1] as const) {
      const rev = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.14, 0.018, 0.024)), reverseLightMat);
      rev.position.set(side * barHalfW * 0.56, tlY - 0.034, zMax + 0.012);
      bodyGroup.add(rev);
    }
  } else if (tlStyle === 'quad_square') {
    // Quad square-ring red LED taillights ('maranello_sf')
    for (const side of [-1, 1] as const) {
      for (const frac of [0.56, 0.79]) {
        const sx = side * barHalfW * frac;
        const sqPts = [
          new THREE.Vector3(sx - 0.042, tlY - 0.032, zMax + 0.014),
          new THREE.Vector3(sx + 0.042, tlY - 0.032, zMax + 0.014),
          new THREE.Vector3(sx + 0.042, tlY + 0.032, zMax + 0.014),
          new THREE.Vector3(sx - 0.042, tlY + 0.032, zMax + 0.014)
        ];
        bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(sqPts, true), 16, 0.010, 6, true)), tailLightMat));
      }
      const rev = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.12, 0.018, 0.024)), reverseLightMat);
      rev.position.set(side * barHalfW * 0.34, tlY - 0.038, zMax + 0.016);
      bodyGroup.add(rev);
    }
  } else if (tlStyle === 'plasma_bar') {
    // Full-width cyan-champagne plasma horizon bar + crimson brake strip ('cyber_phantom')
    const trough = new THREE.Mesh(reg.geo(new THREE.TubeGeometry(tlCurve, 28, 0.036, 6, false)), darkPodMat);
    trough.position.z = -0.012;
    bodyGroup.add(trough);
    bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(tlCurve, 28, 0.011, 8, false)), luxMats.plasmaMat));
    const brakeBlade = new THREE.Mesh(reg.geo(new THREE.TubeGeometry(tlCurve, 28, 0.009, 6, false)), tailLightMat);
    brakeBlade.position.y = 0.024;
    bodyGroup.add(brakeBlade);
    for (const side of [-1, 1] as const) {
      const rev = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.14, 0.018, 0.024)), reverseLightMat);
      rev.position.set(side * barHalfW * 0.36, tlY - 0.034, zMax + 0.018);
      bodyGroup.add(rev);
    }
  } else if (tlStyle === 'racetrack') {
    // Full-width twin-racetrack rounded rectangular loops ('detroit_viper')
    const panel = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(barHalfW * 1.92, 0.16, 0.045)), darkPodMat);
    panel.position.set(0, tlY, zMax - 0.004);
    bodyGroup.add(panel);
    for (const [rw, rh] of [[barHalfW * 0.88, 0.056], [barHalfW * 0.72, 0.026]] as const) {
      const rPts = [
        new THREE.Vector3(-rw, tlY - rh, zMax + 0.022),
        new THREE.Vector3(rw, tlY - rh, zMax + 0.022),
        new THREE.Vector3(rw, tlY + rh, zMax + 0.022),
        new THREE.Vector3(-rw, tlY + rh, zMax + 0.022)
      ];
      bodyGroup.add(new THREE.Mesh(reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rPts, true), 28, 0.010, 6, true)), tailLightMat));
    }
    const rev = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.28, 0.02, 0.026)), reverseLightMat);
    rev.position.set(0, tlY, zMax + 0.020);
    bodyGroup.add(rev);
  } else {
    // Default & 'split_suv_bar': Full-width wrap-around 3D LED taillight bar + segmented modules!
    const troughGeo = reg.geo(new THREE.TubeGeometry(tlCurve, 26, tlStyle === 'split_suv_bar' ? 0.040 : 0.032, 6, false));
    const trough = new THREE.Mesh(troughGeo, darkPodMat);
    trough.position.z = -0.012;
    bodyGroup.add(trough);

    const barGeo = reg.geo(new THREE.TubeGeometry(tlCurve, 28, tlStyle === 'split_suv_bar' ? 0.016 : 0.012, 8, false));
    bodyGroup.add(new THREE.Mesh(barGeo, tailLightMat));

    for (const side of [-1, 1] as const) {
      for (let s = 0; s < 3; s++) {
        const seg = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.085, tlStyle === 'split_suv_bar' ? 0.044 : 0.032, 0.03)), tailLightMat);
        seg.position.set(
          side * (barHalfW * 0.44 + s * 0.115 * widthScale),
          tlY + 0.002 - s * 0.004,
          zMax + 0.005 - s * 0.025 * bowScale
        );
        seg.rotation.y = side * -(0.08 + s * 0.12);
        bodyGroup.add(seg);
      }

      const rev = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.16, 0.02, 0.028)), reverseLightMat);
      rev.position.set(side * (barHalfW * 0.34), tlY - 0.044, zMax + 0.01);
      bodyGroup.add(rev);
    }

    const tlLensGeo = reg.geo(new THREE.TubeGeometry(tlCurve, 24, 0.028, 6, false));
    const tlLens = new THREE.Mesh(tlLensGeo, lensGlassMat);
    tlLens.position.z = 0.012;
    tlLens.renderOrder = 4;
    bodyGroup.add(tlLens);
  }

  // Integrated sculpted carbon Venturi Diffuser tucked cleanly UNDER rear bumper!
  const diffMode = car.bodyConfig.diffuser;
  const diffW = dims.halfWidthRear * (diffMode === 'extreme' ? 1.72 : 1.56);
  const diffRise = diffMode === 'extreme' ? 0.28 : diffMode === 'aero' ? 0.22 : 0.15;
  const diffDepth = diffMode === 'extreme' ? 0.48 : diffMode === 'aero' ? 0.40 : 0.30;

  const trayShape = new THREE.Shape();
  trayShape.moveTo(-diffDepth, 0.0);
  trayShape.quadraticCurveTo(-diffDepth * 0.35, 0.01, 0.06, diffRise * 0.85);
  trayShape.lineTo(0.06, diffRise);
  trayShape.lineTo(-diffDepth, 0.055);
  trayShape.closePath();

  const trayGeo = reg.geo(new THREE.ExtrudeGeometry(trayShape, { depth: diffW, bevelEnabled: false }));
  trayGeo.translate(0, 0, -diffW * 0.5);
  trayGeo.rotateY(-Math.PI / 2); // +X -> +Z rear!
  scaleGeometryUVs(trayGeo, 2.2);
  sanitizeGeometryNormals(trayGeo);
  const diffTray = new THREE.Mesh(trayGeo, carbonMat);
  diffTray.position.set(0, yFloor + 0.015, zMax - 0.06);
  diffTray.castShadow = true;
  bodyGroup.add(diffTray);

  // Sleek tapered vertical Venturi diffuser strake fins (properly tucked, never blocky!)
  const finCount = diffMode === 'extreme' ? 6 : diffMode === 'aero' ? 4 : 2;
  const finShape = new THREE.Shape();
  finShape.moveTo(-diffDepth + 0.04, 0.0);
  finShape.lineTo(0.05, 0.02);
  finShape.quadraticCurveTo(0.08, diffRise * 0.55, 0.03, diffRise * 0.92);
  finShape.lineTo(-diffDepth + 0.08, 0.075);
  finShape.closePath();
  const finGeo = reg.geo(
    new THREE.ExtrudeGeometry(finShape, { depth: 0.018, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1 })
  );
  finGeo.translate(0, 0, -0.009);
  finGeo.rotateY(-Math.PI / 2);
  scaleGeometryUVs(finGeo, 2.5);
  sanitizeGeometryNormals(finGeo);

  for (let i = 0; i < finCount; i++) {
    const f = (i / (finCount - 1)) * 2 - 1;
    const fin = new THREE.Mesh(finGeo, carbonMat);
    fin.position.set(f * diffW * 0.42, yFloor + 0.012, zMax - 0.04);
    bodyGroup.add(fin);

    // Subtle accent edge pinstripe on outer strakes for 'extreme' diffuser
    if (diffMode === 'extreme' && (i === 0 || i === finCount - 1)) {
      const strip = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.022, 0.022, diffDepth * 0.68)), accentMat);
      strip.position.set(f * diffW * 0.42, yFloor + 0.025, zMax - diffDepth * 0.42);
      strip.rotation.x = -0.14;
      bodyGroup.add(strip);
    }
  }

  // Central F1-style LED rain/brake light module nested between inner diffuser fins
  const rainLight = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.042, 0.085, 0.028)), tailLightMat);
  rainLight.position.set(0, yFloor + 0.14, zMax + 0.008);
  bodyGroup.add(rainLight);

  // Exhaust System ('dual' | 'quad' | 'center_titanium') with hollow Lathe barrels & heat-blued tips!
  const boreMat = reg.mat(new THREE.MeshBasicMaterial({ color: 0x050608 }));
  const tipMat = reg.mat(
    new THREE.MeshStandardMaterial({
      map: getHeatBlueTitaniumTexture(),
      metalness: 0.92,
      roughness: 0.22
    })
  );

  const pipePositions: THREE.Vector3[] = [];
  const pipeOuterR = exhaustStyle === 'center_titanium' ? 0.062 : exhaustStyle === 'quad' ? 0.048 : 0.058;
  if (exhaustStyle === 'center_titanium') {
    const exOffset = spec.exhaustHeightOffset ?? (spec.id === 'valkyrie' ? 0.14 : 0.0);
    const exY = yFloor + 0.26 + exOffset;
    pipePositions.push(new THREE.Vector3(-0.075, exY, zMax - 0.12));
    pipePositions.push(new THREE.Vector3(0.075, exY, zMax - 0.12));
    if (highDetail) {
      pipePositions.push(new THREE.Vector3(0, exY + 0.06, zMax - 0.12));
    }
  } else if (exhaustStyle === 'quad') {
    const exY = yFloor + 0.24;
    for (const side of [-1, 1] as const) {
      pipePositions.push(new THREE.Vector3(side * 0.44 * widthScale, exY, zMax - 0.13));
      pipePositions.push(new THREE.Vector3(side * 0.56 * widthScale, exY, zMax - 0.14));
    }
  } else {
    const exY = yFloor + 0.25;
    pipePositions.push(new THREE.Vector3(-0.34 * widthScale, exY, zMax - 0.13));
    pipePositions.push(new THREE.Vector3(0.34 * widthScale, exY, zMax - 0.13));
  }

  for (const pp of pipePositions) {
    const pipe = buildHollowExhaustPipe(
      pipeOuterR,
      pipeOuterR * 0.80,
      0.19,
      metalMat,
      boreMat,
      tipMat,
      reg,
      highDetail ? 18 : 12
    );
    pipe.position.copy(pp);
    bodyGroup.add(pipe);
  }

  // Clean conical dynamic exhaust/nitro flames anchored cleanly to active pipe exits
  const flameGeo = reg.geo(new THREE.ConeGeometry(pipeOuterR * 1.15, 0.72, 10));
  flameGeo.rotateX(Math.PI / 2);
  flameGeo.translate(0, 0, 0.36);

  const makeFlame = (pos: THREE.Vector3): THREE.Mesh => {
    const fMat = reg.mat(
      new THREE.MeshBasicMaterial({
        color: 0x60a5fa,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    const fm = new THREE.Mesh(flameGeo, fMat);
    fm.position.copy(pos).add(new THREE.Vector3(0, 0, 0.19));
    fm.visible = false;
    bodyGroup.add(fm);
    return fm;
  };

  const flameLeft = makeFlame(pipePositions[0]);
  const flameRight = makeFlame(pipePositions[1] ?? pipePositions[0]);
  const extraFlames: THREE.Mesh[] = [];
  for (let i = 2; i < pipePositions.length; i++) {
    extraFlames.push(makeFlame(pipePositions[i]));
  }

  const nitroGlow = new THREE.PointLight(0x60a5fa, 0, 6.5);
  nitroGlow.position.set(0, pipePositions[0].y + 0.05, zMax + 0.36);
  bodyGroup.add(nitroGlow);

  // Sculpted integrated rear ducktail spoiler ('kuro_drift')!
  const spoiler = car.bodyConfig.spoiler;
  const rearDeckSurfaceY = sampleDeckHeight(evaluateBodyStation(zMax - 0.32, dims), 0.25, spec);
  if (spec.hasDucktail) {
    const dtHalfW = dims.halfWidthRear * 0.84;
    const dtShape = new THREE.Shape();
    dtShape.moveTo(-0.08, 0.0);
    dtShape.quadraticCurveTo(0.08, 0.04, 0.24, 0.13);
    dtShape.lineTo(0.26, 0.08);
    dtShape.lineTo(0.04, -0.02);
    dtShape.closePath();
    const dtGeo = reg.geo(new THREE.ExtrudeGeometry(dtShape, { depth: dtHalfW * 2, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.008, bevelSegments: 2 }));
    dtGeo.translate(0, 0, -dtHalfW);
    dtGeo.rotateY(-Math.PI / 2);
    const dt = new THREE.Mesh(dtGeo, carbonMat);
    dt.position.set(0, rearDeckSurfaceY - 0.01, zMax - 0.24);
    dt.castShadow = true;
    bodyGroup.add(dt);
  }

  if (spoiler === 'lip' && !spec.hasDucktail) {
    const lipHalfW = dims.halfWidthRear * 0.78;
    const lipShape = new THREE.Shape();
    lipShape.moveTo(0, 0);
    lipShape.quadraticCurveTo(0.14, 0.015, 0.21, 0.095);
    lipShape.lineTo(0.17, 0.105);
    lipShape.quadraticCurveTo(0.08, 0.04, 0, 0.025);
    lipShape.closePath();

    const lipGeo = reg.geo(
      new THREE.ExtrudeGeometry(lipShape, {
        depth: lipHalfW * 2,
        bevelEnabled: true,
        bevelThickness: 0.012,
        bevelSize: 0.008,
        bevelSegments: 2
      })
    );
    lipGeo.translate(0, 0, -lipHalfW);
    lipGeo.rotateY(-Math.PI / 2);
    const lip = new THREE.Mesh(lipGeo, accentMat);
    lip.position.set(0, rearDeckSurfaceY - 0.005, zMax - 0.28);
    lip.castShadow = true;
    bodyGroup.add(lip);
  } else if (spoiler === 'gt_wing' || spoiler === 'swan_neck') {
    const isSwan = spoiler === 'swan_neck';
    const wingW = dims.halfWidthRear * (isSwan ? 2.18 : 1.98);
    const wingY = isSwan ? spec.roofPeakY + rideOffset - 0.12 : rearDeckSurfaceY + 0.34;
    const wingZ = zMax - (isSwan ? 0.22 : 0.26);
    const chord = isSwan ? 0.36 : 0.31;

    // Real inverted cambered NACA-style airfoil cross-section extruded across width!
    const airfoil = new THREE.Shape();
    airfoil.moveTo(-chord * 0.45, 0.015);
    airfoil.quadraticCurveTo(0.0, 0.042, chord * 0.55, 0.068);   // upper flatter pressure surface
    airfoil.quadraticCurveTo(chord * 0.58, 0.052, chord * 0.52, 0.042);
    airfoil.quadraticCurveTo(0.02, -0.026, -chord * 0.45, -0.006); // lower curved suction camber
    airfoil.quadraticCurveTo(-chord * 0.52, 0.006, -chord * 0.45, 0.015);

    const wingGeo = reg.geo(
      new THREE.ExtrudeGeometry(airfoil, {
        depth: wingW,
        bevelEnabled: true,
        bevelThickness: 0.012,
        bevelSize: 0.006,
        bevelSegments: 2
      })
    );
    wingGeo.translate(0, 0, -wingW * 0.5);
    wingGeo.rotateY(-Math.PI / 2); // +X chord -> +Z rear!
    scaleGeometryUVs(wingGeo, 2.2);
    sanitizeGeometryNormals(wingGeo);
    const wingMesh = new THREE.Mesh(wingGeo, carbonMat);
    wingMesh.position.set(0, wingY, wingZ);
    wingMesh.castShadow = true;
    bodyGroup.add(wingMesh);

    // Optional upper DRS actuator pod on swan_neck!
    if (isSwan && highDetail) {
      const drs = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.06, 0.08, 0.18)), carbonMat);
      drs.position.set(0, wingY + 0.055, wingZ + 0.03);
      bodyGroup.add(drs);
    }

    // Beveled chamfered side endplates
    const epShape = new THREE.Shape();
    epShape.moveTo(-chord * 0.58, -0.08);
    epShape.lineTo(chord * 0.68, -0.05);
    epShape.lineTo(chord * 0.62, 0.19);
    epShape.lineTo(-chord * 0.46, 0.13);
    epShape.closePath();
    const epGeo = reg.geo(
      new THREE.ExtrudeGeometry(epShape, {
        depth: 0.018,
        bevelEnabled: true,
        bevelThickness: 0.005,
        bevelSize: 0.005,
        bevelSegments: 2
      })
    );
    epGeo.translate(0, 0, -0.009);
    epGeo.rotateY(-Math.PI / 2);
    scaleGeometryUVs(epGeo, 2.4);
    sanitizeGeometryNormals(epGeo);

    const pylonHalfX = isSwan ? 0.36 * widthScale : 0.44 * widthScale;

    for (const side of [-1, 1] as const) {
      const ep = new THREE.Mesh(epGeo, carbonMat);
      ep.position.set(side * (wingW * 0.5 + 0.008), wingY - 0.035, wingZ);
      ep.castShadow = true;
      bodyGroup.add(ep);

      const epTrim = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.026, 0.026, chord * 0.98)), accentMat);
      epTrim.position.set(side * (wingW * 0.5 + 0.008), wingY + 0.105, wingZ + 0.01);
      epTrim.rotation.x = -0.14;
      bodyGroup.add(epTrim);

      if (isSwan) {
        // Sculpted OVER-THE-TOP swan-neck carbon pylons sweeping forward from deck and clamping onto wing top!
        const snShape = new THREE.Shape();
        const wingTopRelY = wingY - rearDeckSurfaceY + 0.04;
        const archPeakY = wingTopRelY + 0.13;
        snShape.moveTo(-0.24, -0.04);
        snShape.lineTo(-0.11, -0.04);
        snShape.quadraticCurveTo(-0.04, archPeakY * 0.78, 0.10, archPeakY);
        snShape.quadraticCurveTo(0.20, archPeakY * 0.94, 0.21, wingTopRelY - 0.01);
        snShape.lineTo(0.11, wingTopRelY - 0.015);
        snShape.quadraticCurveTo(0.08, archPeakY * 0.80, -0.09, archPeakY * 0.45);
        snShape.lineTo(-0.24, -0.04);

        const snGeo = reg.geo(
          new THREE.ExtrudeGeometry(snShape, { depth: 0.032, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 2 })
        );
        snGeo.translate(0, 0, -0.016);
        snGeo.rotateY(-Math.PI / 2);
        scaleGeometryUVs(snGeo, 2.4);
        sanitizeGeometryNormals(snGeo);
        const pylon = new THREE.Mesh(snGeo, carbonMat);
        pylon.position.set(side * pylonHalfX, rearDeckSurfaceY, wingZ - 0.10);
        pylon.castShadow = true;
        bodyGroup.add(pylon);
      } else {
        // Under-mounted angled GT racing pylons
        const pH = wingY - rearDeckSurfaceY + 0.04;
        const pyShape = new THREE.Shape();
        pyShape.moveTo(-0.14, 0);
        pyShape.lineTo(0.06, 0);
        pyShape.lineTo(0.16, pH);
        pyShape.lineTo(-0.02, pH);
        pyShape.closePath();
        const pyGeo = reg.geo(
          new THREE.ExtrudeGeometry(pyShape, { depth: 0.028, bevelEnabled: true, bevelThickness: 0.005, bevelSize: 0.005, bevelSegments: 1 })
        );
        pyGeo.translate(0, 0, -0.014);
        pyGeo.rotateY(-Math.PI / 2);
        scaleGeometryUVs(pyGeo, 2.4);
        sanitizeGeometryNormals(pyGeo);
        const pylon = new THREE.Mesh(pyGeo, carbonMat);
        pylon.position.set(side * pylonHalfX, rearDeckSurfaceY - 0.02, wingZ - 0.06);
        pylon.castShadow = true;
        bodyGroup.add(pylon);
      }
    }
  }

  return { flameLeft, flameRight, extraFlames, nitroGlow };
}

// ---------------------------------------------------------------------------
// Side Skirts, Mirrors, Recessed Door Handles, Aero Vanes & Crisp Panel Gaps
// ---------------------------------------------------------------------------

function buildBodyDetails(
  bodyGroup: THREE.Group,
  dims: ComputedDims,
  car: CarBuild,
  paintMat: THREE.Material,
  carbonMat: THREE.Material,
  accentMat: THREE.Material,
  grilleMat: THREE.Material,
  linerMat: THREE.Material,
  metalMat: THREE.Material,
  seamMat: THREE.Material,
  luxMats: LuxuryMats,
  reg: DisposableRegistry,
  highDetail: boolean
): void {
  const { spec, zMin, length, zFrontAxle, zRearAxle, rideOffset, widthScale } = dims;
  const yFloor = spec.floorClearance + rideOffset;
  const isFrontEngineOrGrandTourer =
    spec.isSuv ||
    spec.id === 'gt_apex' ||
    spec.id === 'kuro_drift' ||
    spec.id === 'monarch_lux' ||
    spec.id === 'detroit_viper' ||
    spec.id === 'cyber_phantom';

  // Sculpted carbon side rocker skirts spanning cleanly between front & rear wheel arches
  const skirtStartZ = zFrontAxle + spec.frontRadius + 0.075;
  const skirtEndZ = zRearAxle - spec.rearRadius - 0.08;
  const skirtLen = skirtEndZ - skirtStartZ;
  const skirtZ = (skirtStartZ + skirtEndZ) * 0.5;
  const midSt = evaluateBodyStation(skirtZ, dims);

  for (const side of [-1, 1] as const) {
    // Lower horizontal aero rocker lip
    const skirt = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.14 * widthScale, 0.036, skirtLen)), carbonMat);
    skirt.position.set(side * (midSt.halfWidthLow + 0.055), yFloor + 0.025, skirtZ);
    skirt.castShadow = true;
    bodyGroup.add(skirt);

    // Subtle ambient luxury under-sill glowing accent strip ('cyber_phantom') or pinstripe
    const skirtAccent = new THREE.Mesh(
      reg.geo(new THREE.BoxGeometry(0.022, 0.018, skirtLen * 0.96)),
      spec.hasUnderSillGlow ? luxMats.sillGlowMat : accentMat
    );
    skirtAccent.position.set(side * (midSt.halfWidthLow + 0.125), yFloor + 0.028, skirtZ);
    bodyGroup.add(skirtAccent);

    // Upward-swept aero finlet right ahead of rear wheel arch!
    const vaneShape = new THREE.Shape();
    vaneShape.moveTo(0, 0);
    vaneShape.lineTo(0.32, 0);
    vaneShape.quadraticCurveTo(0.34, 0.18, 0.24, 0.23);
    vaneShape.lineTo(0.04, 0.05);
    vaneShape.closePath();
    const vaneGeo = reg.geo(
      new THREE.ExtrudeGeometry(vaneShape, { depth: 0.018, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1 })
    );
    vaneGeo.translate(0, 0, -0.009);
    vaneGeo.rotateY(-Math.PI / 2);
    scaleGeometryUVs(vaneGeo, 2.5);
    sanitizeGeometryNormals(vaneGeo);
    const finlet = new THREE.Mesh(vaneGeo, carbonMat);
    finlet.position.set(side * (midSt.halfWidthLow + 0.115), yFloor + 0.03, skirtEndZ - 0.34);
    bodyGroup.add(finlet);

    // OEM 3D Side Radiator Air-Intake Scoops (Mid/Rear-Engine Supercars) OR Front Fender Aero Breather Gills (Front-Engine GTs/SUVs)
    if (!isFrontEngineOrGrandTourer) {
      const tIn0 = spec.roofEndT - 0.012;
      const tIn1 = Math.min(0.84, spec.roofEndT + 0.135);
      const inRows = 4;
      const inCols = 4;
      const mouthGrid: THREE.Vector3[][] = [];
      const throatGrid: THREE.Vector3[][] = [];
      for (let r = 0; r <= inRows; r++) {
        const vr = r / inRows;
        const vBody = lerp(0.28, 0.80, vr);
        const mRow: THREE.Vector3[] = [];
        const thRow: THREE.Vector3[] = [];
        for (let c = 0; c <= inCols; c++) {
          const vc = c / inCols;
          const t = lerp(tIn0, tIn1, vc);
          const scoopFlare = Math.sin(vr * Math.PI) * Math.sin(Math.pow(vc, 0.65) * Math.PI) * 0.038;
          mRow.push(sampleSidePoint(dims, t, side, vBody, 0.007 + scoopFlare));
          thRow.push(sampleSidePoint(dims, t, side, vBody, 0.003 + scoopFlare * 0.32));
        }
        mouthGrid.push(mRow);
        throatGrid.push(thRow);
      }
      bodyGroup.add(new THREE.Mesh(reg.geo(buildPatchGeometry(throatGrid, side > 0)), linerMat));
      bodyGroup.add(new THREE.Mesh(reg.geo(buildPatchGeometry(mouthGrid, side > 0)), grilleMat));

      // Sculpted protruding satin-carbon outer aero scoop cowl lip wrapping trailing C-mouth
      const cowlPts = [
        mouthGrid[0][0].clone(),
        mouthGrid[0][2].clone().add(new THREE.Vector3(side * 0.014, -0.004, 0)),
        mouthGrid[2][2].clone().add(new THREE.Vector3(side * 0.024, 0, -0.01)),
        mouthGrid[inRows][2].clone().add(new THREE.Vector3(side * 0.014, 0.004, 0)),
        mouthGrid[inRows][0].clone()
      ];
      const scoopCowlGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cowlPts), 16, 0.015, 6, false));
      sanitizeGeometryNormals(scoopCowlGeo);
      bodyGroup.add(new THREE.Mesh(scoopCowlGeo, carbonMat));

      if (highDetail) {
        for (const [vStrake, matUse] of [
          [0.46, carbonMat],
          [0.62, accentMat]
        ] as const) {
          const sp0 = sampleSidePoint(dims, tIn0 + 0.005, side, vStrake, 0.016);
          const sp1 = sampleSidePoint(dims, lerp(tIn0, tIn1, 0.68), side, vStrake + 0.03, 0.034);
          const strakeGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([sp0, sp1]), 6, 0.0065, 5, false));
          sanitizeGeometryNormals(strakeGeo);
          bodyGroup.add(new THREE.Mesh(strakeGeo, matUse));
        }
      }
    } else {
      // Sculpted Front Fender Aero Breather Gill behind front wheel arch
      const tGill0 = (zFrontAxle - zMin) / length + 0.095;
      const tGill1 = tGill0 + 0.072;
      const gillGrid: THREE.Vector3[][] = [];
      for (let r = 0; r <= 3; r++) {
        const vBody = lerp(0.35, 0.75, r / 3);
        const row: THREE.Vector3[] = [];
        for (let c = 0; c <= 2; c++) {
          const vc = c / 2;
          row.push(sampleSidePoint(dims, lerp(tGill0, tGill1, vc), side, vBody, 0.006 + (1 - vc) * 0.012));
        }
        gillGrid.push(row);
      }
      bodyGroup.add(new THREE.Mesh(reg.geo(buildPatchGeometry(gillGrid, side > 0)), grilleMat));

      const gillTrimMat = spec.hasHoodOrnament ? luxMats.champagneMat : carbonMat;
      const gillBorderPts = [gillGrid[0][0], gillGrid[1][0], gillGrid[2][0], gillGrid[3][0]];
      const gillLipGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(gillBorderPts), 8, 0.010, 5, false));
      sanitizeGeometryNormals(gillLipGeo);
      bodyGroup.add(new THREE.Mesh(gillLipGeo, gillTrimMat));

      if (highDetail) {
        for (const [vFrac, matUse] of [
          [0.48, gillTrimMat],
          [0.62, accentMat]
        ] as const) {
          const gp0 = sampleSidePoint(dims, tGill0, side, vFrac, 0.017);
          const gp1 = sampleSidePoint(dims, tGill1 + 0.015, side, vFrac + 0.03, 0.009);
          const gStrake = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([gp0, gp1]), 5, 0.0055, 5, false));
          sanitizeGeometryNormals(gStrake);
          bodyGroup.add(new THREE.Mesh(gStrake, matUse));
        }
      }
    }

    // Sculpted side mirrors (curved stalk + teardrop aerodynamic cap + mirror glass + LED blinker)
    const mirrorT = spec.wsBaseT + 0.055;
    const mAnchor = sampleSidePoint(dims, mirrorT, side, 0.92, -0.01);
    const stalkPts = [
      mAnchor.clone(),
      mAnchor.clone().add(new THREE.Vector3(side * 0.09, 0.05, 0.02)),
      mAnchor.clone().add(new THREE.Vector3(side * 0.155, 0.085, 0.04))
    ];
    const stalkGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stalkPts), 8, 0.014, 6, false));
    bodyGroup.add(new THREE.Mesh(stalkGeo, carbonMat));

    const capGroup = new THREE.Group();
    capGroup.position.copy(stalkPts[2]).add(new THREE.Vector3(side * 0.03, 0.01, 0.0));
    const capGeo = reg.geo(new THREE.SphereGeometry(0.068, 14, 10));
    capGeo.scale(1.42, 0.62, 0.88);
    const cap = new THREE.Mesh(capGeo, spec.isLmp ? carbonMat : paintMat);
    cap.castShadow = true;
    capGroup.add(cap);

    const glassMatRef = reg.mat(
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.98, roughness: 0.06 })
    );
    const mGlass = new THREE.Mesh(reg.geo(new THREE.CircleGeometry(0.052, 12)), glassMatRef);
    mGlass.scale.set(1.45, 0.68, 1);
    mGlass.position.set(side * 0.008, 0, 0.062);
    capGroup.add(mGlass);

    if (highDetail) {
      const amberMat = reg.mat(
        new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 0.9, roughness: 0.2 })
      );
      const blink = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.09, 0.01, 0.012)), amberMat);
      blink.position.set(side * 0.01, 0.004, -0.058);
      capGroup.add(blink);
    }
    bodyGroup.add(capGroup);

    // Flush recessed aerodynamic door handle pocket + pull bar
    const handleT = spec.roofEndT - 0.06;
    const hPt = sampleSidePoint(dims, handleT, side, 0.80, 0.002);
    const hPocket = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.014, 0.032, 0.145)), seamMat);
    hPocket.position.copy(hPt);
    bodyGroup.add(hPocket);

    const hBar = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.016, 0.014, 0.115)), paintMat);
    hBar.position.copy(hPt).add(new THREE.Vector3(side * 0.004, 0.002, 0));
    bodyGroup.add(hBar);

    // Front fender pressure-relief louver vents on Valkyrie / Track Proto!
    if (spec.hasRearVanes) {
      for (let v = 0; v < 3; v++) {
        const lt = (zFrontAxle - zMin) / length + 0.02 + v * 0.016;
        const lPt = sampleSurfacePoint(dims, lt, side * 0.72, 0.008);
        const slat = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.18, 0.014, 0.034)), seamMat);
        slat.position.copy(lPt);
        slat.rotation.y = side * -0.18;
        slat.rotation.x = 0.25;
        bodyGroup.add(slat);
      }

      // Signature Valkyrie swan outer rear-deck aero fins
      const rvShape = new THREE.Shape();
      rvShape.moveTo(0, 0);
      rvShape.quadraticCurveTo(0.28, 0.24, 0.68, 0.30);
      rvShape.lineTo(0.64, 0.06);
      rvShape.lineTo(0.0, 0.0);
      const rvGeo = reg.geo(
        new THREE.ExtrudeGeometry(rvShape, { depth: 0.022, bevelEnabled: true, bevelThickness: 0.005, bevelSize: 0.005, bevelSegments: 1 })
      );
      rvGeo.translate(0, 0, -0.011);
      rvGeo.rotateY(-Math.PI / 2);
      scaleGeometryUVs(rvGeo, 2.4);
      sanitizeGeometryNormals(rvGeo);
      const rearVane = new THREE.Mesh(rvGeo, carbonMat);
      rearVane.position.set(side * (dims.halfWidthRear * 0.94), yFloor + 0.44, zRearAxle + 0.08);
      rearVane.rotation.z = side * 0.14;
      bodyGroup.add(rearVane);
    }

    // Iconic brushed champagne C-line side intake arch sweeping behind doors ('aether_gt')
    if (spec.hasCSideArch) {
      const cPts: THREE.Vector3[] = [
        sampleSidePoint(dims, spec.roofEndT - 0.18, side, 0.18, 0.018),
        sampleSidePoint(dims, spec.roofEndT + 0.05, side, 0.42, 0.024),
        sampleSidePoint(dims, spec.roofEndT + 0.07, side, 0.78, 0.020),
        sampleSidePoint(dims, spec.roofEndT - 0.06, side, 0.98, 0.016),
        sampleSidePoint(dims, spec.wsTopT + 0.02, side, 0.99, 0.012)
      ];
      const cGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cPts), 22, 0.018, 7, false));
      sanitizeGeometryNormals(cGeo);
      bodyGroup.add(new THREE.Mesh(cGeo, luxMats.champagneMat));
    }

    // Twin recessed hood air-extractor vents flanking towering muscle power bulge ('detroit_viper')
    if (spec.hasHoodVents) {
      for (let v = 0; v < 2; v++) {
        const vt = lerp(0.14, 0.25, v);
        const vp = sampleSurfacePoint(dims, vt, side * 0.44, 0.012);
        const vent = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.16, 0.018, 0.24)), seamMat);
        vent.position.copy(vp);
        vent.rotation.x = 0.06;
        bodyGroup.add(vent);
        const lip = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.16, 0.012, 0.025)), carbonMat);
        lip.position.copy(vp).add(new THREE.Vector3(0, 0.009, -0.10));
        bodyGroup.add(lip);
      }
    }

    // Prominent GT front fender pressure louvers ('stuttgart_99x')
    if (spec.hasFenderLouvers) {
      for (let v = 0; v < 4; v++) {
        const lt = (zFrontAxle - zMin) / length - 0.01 + v * 0.015;
        const lp = sampleSurfacePoint(dims, lt, side * 0.78, 0.010);
        const slat = new THREE.Mesh(reg.geo(new THREE.BoxGeometry(0.16, 0.016, 0.032)), carbonMat);
        slat.position.copy(lp);
        slat.rotation.y = side * -0.12;
        slat.rotation.x = 0.28;
        bodyGroup.add(slat);
      }
    }

    // Champagne luxury beltline spear trim ('monarch_lux')
    if (spec.hasHoodOrnament) {
      const spearPts = [0.22, 0.42, 0.62, 0.80].map((t) => sampleSidePoint(dims, t, side, 0.94, 0.009));
      const spGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(spearPts), 14, 0.009, 6, false));
      bodyGroup.add(new THREE.Mesh(spGeo, luxMats.champagneMat));
    }

    // Crisp 3D recessed panel gap shut-lines (hood seams, door outlines, rear engine deck!)
    if (highDetail) {
      // Door leading vertical seam behind front wheel arch
      const dLeadPts = [0.16, 0.38, 0.62, 0.85, 1.0].map((v) =>
        sampleSidePoint(dims, spec.wsBaseT - 0.015 + v * 0.012, side, v, 0.005)
      );
      bodyGroup.add(
        new THREE.Mesh(reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(dLeadPts), 10, 0.0045, 4, false)), seamMat)
      );

      // Door trailing seam just ahead of rear wheel haunch
      const dTrailPts = [0.18, 0.44, 0.70, 0.95].map((v) =>
        sampleSidePoint(dims, spec.roofEndT + 0.02 - v * 0.028, side, v, 0.005)
      );
      bodyGroup.add(
        new THREE.Mesh(reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(dTrailPts), 10, 0.0045, 4, false)), seamMat)
      );

      // Hood shut-line hugging sculpted upper fender valley from nose to windshield base
      const hoodPts: THREE.Vector3[] = [];
      for (let k = 0; k <= 8; k++) {
        const f = k / 8;
        const ht = lerp(0.06, spec.wsBaseT, f);
        hoodPts.push(sampleSurfacePoint(dims, ht, side * lerp(0.46, 0.62, f), 0.005));
      }
      bodyGroup.add(
        new THREE.Mesh(reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hoodPts), 14, 0.0045, 4, false)), seamMat)
      );

      // Rear engine deck clamshell seam line
      const deckPts: THREE.Vector3[] = [];
      for (let k = 0; k <= 8; k++) {
        const f = k / 8;
        const dt = lerp(spec.roofEndT + 0.02, 0.94, f);
        deckPts.push(sampleSurfacePoint(dims, dt, side * lerp(0.56, 0.66, f), 0.005));
      }
      bodyGroup.add(
        new THREE.Mesh(reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(deckPts), 14, 0.0045, 4, false)), seamMat)
      );
    }
  }

  // Fuel filler cap ring detail on rear left quarter shoulder
  if (highDetail) {
    const capPt = sampleSurfacePoint(dims, spec.roofEndT + 0.09, -0.78, 0.006);
    const fuelRing = new THREE.Mesh(reg.geo(new THREE.TorusGeometry(0.044, 0.005, 6, 18)), metalMat);
    fuelRing.rotation.x = Math.PI / 2;
    fuelRing.position.copy(capPt);
    bodyGroup.add(fuelRing);
  }

  // Front Hood Aero S-Duct Extractor (low-slung supercars) + 3D Enamel Manufacturer Shield Crest Emblem
  if (highDetail) {
    const nosePts = [-0.46, -0.22, 0, 0.22, 0.46].map((u) => sampleSurfacePoint(dims, 0.058, u, 0.005));
    bodyGroup.add(
      new THREE.Mesh(reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(nosePts), 14, 0.0045, 4, false)), seamMat)
    );

    if (!spec.isSuv && !spec.hasHoodOrnament && (spec.centerPowerBulge ?? 0) < 0.015) {
      const sDuctGrid: THREE.Vector3[][] = [];
      for (let r = 0; r <= 2; r++) {
        const vr = r / 2;
        const tVal = lerp(0.112, 0.178, vr);
        const halfSpanU = lerp(0.18, 0.27, vr);
        const row: THREE.Vector3[] = [];
        for (let c = 0; c <= 4; c++) {
          const uVal = ((c / 4) * 2 - 1) * halfSpanU;
          row.push(sampleSurfacePoint(dims, tVal, uVal, 0.006 + vr * 0.004));
        }
        sDuctGrid.push(row);
      }
      bodyGroup.add(new THREE.Mesh(reg.geo(buildPatchGeometry(sDuctGrid, true)), grilleMat));

      const sDuctLipGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(sDuctGrid[0]), 10, 0.009, 5, false));
      sanitizeGeometryNormals(sDuctLipGeo);
      bodyGroup.add(new THREE.Mesh(sDuctLipGeo, carbonMat));

      const sDuctSpinePts = [sDuctGrid[0][2], sDuctGrid[1][2], sDuctGrid[2][2]];
      const sDuctSpineGeo = reg.geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(sDuctSpinePts), 6, 0.007, 5, false));
      sanitizeGeometryNormals(sDuctSpineGeo);
      bodyGroup.add(new THREE.Mesh(sDuctSpineGeo, carbonMat));
    }

    const chassisDef = getChassisDef(car.chassis);
    const pNose0 = sampleSurfacePoint(dims, 0.028, 0, 0.008);
    const pNose1 = sampleSurfacePoint(dims, 0.048, 0, 0.008);
    const badgePt = sampleSurfacePoint(dims, 0.038, 0, 0.010);
    const dzNose = Math.max(1e-4, pNose1.z - pNose0.z);
    const slopeAngle = Math.atan2(pNose1.y - pNose0.y, dzNose);

    // Beveled metallic shield plinth + high-resolution enamel heraldic manufacturer shield crest facing forward-upward
    const plinthGeo = reg.geo(new THREE.CylinderGeometry(0.036, 0.040, 0.006, 6));
    const plinth = new THREE.Mesh(plinthGeo, spec.hasHoodOrnament ? luxMats.champagneMat : metalMat);
    plinth.position.copy(badgePt);
    plinth.rotation.x = -slopeAngle;
    bodyGroup.add(plinth);

    const crestMat = reg.mat(
      new THREE.MeshStandardMaterial({
        map: getBrandCrestTexture(chassisDef.brand),
        transparent: true,
        alphaTest: 0.15,
        metalness: 0.55,
        roughness: 0.20,
        side: THREE.DoubleSide
      })
    );
    const crestGeo = reg.geo(new THREE.PlaneGeometry(0.072, 0.090));
    // Orient shield flush onto hood slope with upright emblem facing forward-upward (-Z, +Y)
    crestGeo.rotateY(Math.PI);
    crestGeo.rotateX(Math.PI / 2 - slopeAngle);
    const crest = new THREE.Mesh(crestGeo, crestMat);
    crest.position.copy(badgePt).add(new THREE.Vector3(0, 0.0045, -0.0015));
    bodyGroup.add(crest);
  }
}

// ---------------------------------------------------------------------------
// TRUE 3D Wheels: Contoured Lathe Tires, Stepped Rims, Lug Nuts, Rotor & Caliper
// ---------------------------------------------------------------------------

/**
 * Builds a contoured radial tire with flat contact crown, rounded shoulders, bulged sidewalls
 * and remapped UVs aligned exactly to `getTireTreadTextures(tireId)` (u=across width, v=around circumference)!
 */
function buildContouredTireGeometry(
  radius: number,
  width: number,
  rimBeadR: number,
  radialSegs: number
): THREE.BufferGeometry {
  const hw = width * 0.5;
  const sideBulge = width * 0.055;
  const shR = radius * 0.962;

  // Profile in (r, y) around Y axis: y goes inner (-hw) -> outer (+hw)
  const profile: { r: number; y: number; uWidth: number }[] = [
    { r: rimBeadR, y: -hw * 0.90, uWidth: 0.0 },
    { r: rimBeadR + 0.015, y: -hw * 0.98, uWidth: 0.03 },
    { r: lerp(rimBeadR, shR, 0.42), y: -(hw + sideBulge), uWidth: 0.06 },
    { r: shR - 0.01, y: -(hw + sideBulge * 0.55), uWidth: 0.10 },
    { r: shR + 0.012, y: -hw * 0.92, uWidth: 0.14 },
    { r: radius, y: -hw * 0.78, uWidth: 0.18 },
    { r: radius + 0.002, y: -hw * 0.36, uWidth: 0.36 },
    { r: radius + 0.003, y: 0.0, uWidth: 0.50 },
    { r: radius + 0.002, y: hw * 0.36, uWidth: 0.64 },
    { r: radius, y: hw * 0.78, uWidth: 0.82 },
    { r: shR + 0.012, y: hw * 0.92, uWidth: 0.86 },
    { r: shR - 0.01, y: hw + sideBulge * 0.55, uWidth: 0.90 },
    { r: lerp(rimBeadR, shR, 0.42), y: hw + sideBulge, uWidth: 0.94 },
    { r: rimBeadR + 0.015, y: hw * 0.98, uWidth: 0.97 },
    { r: rimBeadR, y: hw * 0.90, uWidth: 1.0 }
  ];

  const latPts = profile.map((p) => new THREE.Vector2(p.r, p.y));
  const geo = new THREE.LatheGeometry(latPts, radialSegs);

  // Remap UVs directly on geometry (NEVER mutate cached texture.repeat!):
  // LatheGeometry creates (radialSegs + 1) columns x profile.length rows
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  const rows = profile.length;
  for (let i = 0; i <= radialSegs; i++) {
    const circT = (i / radialSegs) * 3.0; // crisp 3x tread repeat around tire circumference
    for (let j = 0; j < rows; j++) {
      const idx = i * rows + j;
      uv.setXY(idx, profile[j].uWidth, circT);
    }
  }
  uv.needsUpdate = true;

  // Align axle along X axis so local +Y is outer wheel face (becomes +X right side!)
  geo.rotateZ(-Math.PI / 2);
  return finalizeGeometry(geo);
}

/**
 * Evaluates the exact outer sidewall axial X coordinate matching `buildContouredTireGeometry`
 * segment-by-segment so sculpted sidewall rings and compound stripes sit flush with zero clipping.
 */
function evalTireSidewallX(r: number, radius: number, width: number, rimBeadR: number): number {
  const hw = width * 0.5;
  const sideBulge = width * 0.055;
  const shR = radius * 0.962;
  const pts: [number, number][] = [
    [rimBeadR, hw * 0.90],
    [rimBeadR + 0.015, hw * 0.98],
    [lerp(rimBeadR, shR, 0.42), hw + sideBulge],
    [shR - 0.01, hw + sideBulge * 0.55],
    [shR + 0.012, hw * 0.92]
  ];
  if (r <= pts[0][0]) return pts[0][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [r0, x0] = pts[i];
    const [r1, x1] = pts[i + 1];
    if (r <= r1) {
      return lerp(x0, x1, (r - r0) / Math.max(1e-6, r1 - r0));
    }
  }
  return pts[pts.length - 1][1];
}

/**
 * Builds snug circular contoured Sidewall Ring Discs (outer +X and inner -X faces) aligned
 * directly to `getTireSidewallTextures()` radial UVs (`rUV = 0.555..0.985`).
 */
function buildTireSidewallRingGeometry(
  radius: number,
  width: number,
  rimBeadR: number,
  radialSegs: number
): THREE.BufferGeometry {
  const shR = radius * 0.962;
  const outerR = Math.min(radius * 0.992, shR + 0.010);
  const spanR = Math.max(1e-5, outerR - rimBeadR);

  // Include exact Lathe profile break radii plus intermediate lettering/rib rings for seamless contour fit
  const ringRadii = [
    rimBeadR,
    rimBeadR + 0.015,
    lerp(rimBeadR, outerR, (0.670 - 0.555) / (0.985 - 0.555)),
    lerp(rimBeadR, shR, 0.42),
    lerp(rimBeadR, outerR, (0.772 - 0.555) / (0.985 - 0.555)),
    shR - 0.01,
    outerR
  ].sort((a, b) => a - b);

  // Deduplicate any very close radii
  const uniqueRadii: number[] = [];
  for (const r of ringRadii) {
    if (uniqueRadii.length === 0 || r - uniqueRadii[uniqueRadii.length - 1] > 0.002) {
      uniqueRadii.push(r);
    }
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const nR = uniqueRadii.length;
  const axialOffset = 0.0026;

  for (const side of [1, -1] as const) {
    const baseVertex = positions.length / 3;
    for (let k = 0; k < nR; k++) {
      const r = uniqueRadii[k];
      const frac = clamp01((r - rimBeadR) / spanR);
      const rUV = lerp(0.555, 0.985, frac);
      const px = side * (evalTireSidewallX(r, radius, width, rimBeadR) + axialOffset);

      for (let i = 0; i <= radialSegs; i++) {
        const theta = (i / radialSegs) * Math.PI * 2;
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        positions.push(px, st * r, ct * r);
        // Orient U so embossed lettering reads cleanly left-to-right from outside on both sides
        uvs.push(0.5 - side * ct * 0.5 * rUV, 0.5 + st * 0.5 * rUV);
      }
    }

    const rowStride = radialSegs + 1;
    for (let k = 0; k < nR - 1; k++) {
      for (let i = 0; i < radialSegs; i++) {
        const a = baseVertex + k * rowStride + i;
        const b = baseVertex + (k + 1) * rowStride + i;
        const c = b + 1;
        const d = a + 1;
        if (side > 0) {
          indices.push(a, d, c, a, c, b); // +X outward normal
        } else {
          indices.push(a, c, d, a, b, c); // -X outward normal
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return finalizeGeometry(geo);
}

interface TireSquishUniforms {
  uTireSquish: { value: number };
  uTireRollX: { value: number };
  uTireRadius: { value: number };
}

/**
 * Installs a subtle, physically accurate vertex-shader contact-patch squish on a per-wheel
 * tire / sidewall / stripe material. Rotates local vertices into knuckle space via `uTireRollX`,
 * gently flattens the bottom contact zone (`ky < -0.82 * R`, max `1.8cm` lift) with a slight
 * outward sidewall bulge (`±1.5%`), and rotates cleanly back with zero NaN risk.
 */
function applyTireSquishShader(
  mat: THREE.MeshStandardMaterial,
  radius: number
): TireSquishUniforms {
  const uniforms: TireSquishUniforms = {
    uTireSquish: { value: 0.25 },
    uTireRollX: { value: 0.0 },
    uTireRadius: { value: Math.max(0.05, radius) }
  };

  mat.customProgramCacheKey = () => 'apex_tire_squish_v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTireSquish = uniforms.uTireSquish;
    shader.uniforms.uTireRollX = uniforms.uTireRollX;
    shader.uniforms.uTireRadius = uniforms.uTireRadius;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTireSquish;
uniform float uTireRollX;
uniform float uTireRadius;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
float _sqLoad = clamp( uTireSquish, 0.0, 1.0 );
if ( _sqLoad > 0.001 ) {
  float _sqC = cos( uTireRollX );
  float _sqS = sin( uTireRollX );
  float _sqKy = transformed.y * _sqC - transformed.z * _sqS;
  float _sqKz = transformed.y * _sqS + transformed.z * _sqC;
  float _sqThresh = -uTireRadius * 0.82;
  if ( _sqKy < _sqThresh ) {
    float _sqSpan = max( uTireRadius * 0.18, 0.001 );
    float _sqT = clamp( ( _sqThresh - _sqKy ) / _sqSpan, 0.0, 1.0 );
    float _sqSmooth = _sqT * _sqT * ( 3.0 - 2.0 * _sqT );
    float _sqMaxLift = min( 0.018 * _sqLoad, uTireRadius * 0.055 );
    _sqKy += _sqMaxLift * _sqSmooth;
    float _sqSideMask = smoothstep( 0.0, 0.08, abs( transformed.x ) );
    transformed.x *= 1.0 + 0.015 * _sqLoad * _sqSmooth * _sqSideMask;
    transformed.y = _sqKy * _sqC + _sqKz * _sqS;
    transformed.z = -_sqKy * _sqS + _sqKz * _sqC;
  }
}`
      );
  };
  mat.needsUpdate = true;
  return uniforms;
}

/** Builds a deep stepped motorsport alloy rim barrel using LatheGeometry (outer face points +X). */
function buildRimBarrelGeometry(rimR: number, width: number, radialSegs: number): THREE.BufferGeometry {
  const hw = width * 0.46;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(rimR - 0.025, -hw),
    new THREE.Vector2(rimR + 0.008, -hw),
    new THREE.Vector2(rimR + 0.008, -hw + 0.022),
    new THREE.Vector2(rimR - 0.014, -hw + 0.036),
    new THREE.Vector2(rimR - 0.020, hw - 0.068),
    new THREE.Vector2(rimR - 0.010, hw - 0.044),
    new THREE.Vector2(rimR + 0.008, hw - 0.020),
    new THREE.Vector2(rimR + 0.008, hw + 0.012),
    new THREE.Vector2(rimR - 0.012, hw + 0.012),
    new THREE.Vector2(rimR - 0.022, hw - 0.012),
    new THREE.Vector2(rimR - 0.032, hw - 0.068),
    new THREE.Vector2(rimR - 0.030, -hw + 0.02)
  ];
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  geo.rotateZ(-Math.PI / 2);
  return finalizeGeometry(geo);
}

function buildRimSpokes(
  style: RimStyleId,
  rimR: number,
  width: number,
  rimMat: THREE.Material,
  carbonMat: THREE.Material,
  accentMat: THREE.Material,
  metalMat: THREE.Material,
  wheelCrestMat: THREE.Material | null,
  reg: DisposableRegistry,
  highDetail: boolean
): THREE.Group {
  const g = new THREE.Group();
  const innerR = rimR - 0.02;
  const hubX = width * 0.25;
  const lipX = width * 0.425;

  // Forged center hub pad
  const hubGeo = reg.geo(new THREE.CylinderGeometry(0.082, 0.088, 0.08, highDetail ? 20 : 12));
  hubGeo.rotateZ(Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, rimMat);
  hub.position.x = hubX;
  g.add(hub);

  // Center cap medallion + accent lock ring + manufacturer shield crest
  const capRing = new THREE.Mesh(reg.geo(new THREE.TorusGeometry(0.038, 0.006, 6, 18)), accentMat);
  capRing.rotation.y = Math.PI / 2;
  capRing.position.x = hubX + 0.042;
  g.add(capRing);

  const capGeo = reg.geo(new THREE.CylinderGeometry(0.034, 0.036, 0.02, 14));
  capGeo.rotateZ(Math.PI / 2);
  const cap = new THREE.Mesh(capGeo, carbonMat);
  cap.position.x = hubX + 0.038;
  g.add(cap);

  if (highDetail && wheelCrestMat) {
    const capEmblemGeo = reg.geo(new THREE.PlaneGeometry(0.040, 0.050));
    capEmblemGeo.rotateY(Math.PI / 2);
    const capEmblem = new THREE.Mesh(capEmblemGeo, wheelCrestMat);
    capEmblem.position.x = hubX + 0.049;
    g.add(capEmblem);
  }

  // 5 distinct metallic hexagonal lug nuts on bolt circle (high detail)
  if (highDetail) {
    const lugGeo = reg.geo(new THREE.CylinderGeometry(0.0115, 0.0115, 0.026, 6));
    lugGeo.rotateZ(Math.PI / 2);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const lug = new THREE.Mesh(lugGeo, metalMat);
      lug.position.set(hubX + 0.041, Math.cos(a) * 0.062, Math.sin(a) * 0.062);
      g.add(lug);
    }
  }

  const spokeLen = innerR - 0.062;
  const concaveAngle = -Math.atan2(lipX - (hubX + 0.025), spokeLen); // angles spokes smoothly outward toward rim lip!

  if (style === 'five_spoke') {
    // 5 sculpted split Y-spokes with concave motorsport profile!
    const armGeo = reg.geo(new THREE.BoxGeometry(0.024, spokeLen, 0.024));
    for (let i = 0; i < 5; i++) {
      const baseA = (i / 5) * Math.PI * 2;
      for (const branch of [-1, 1] as const) {
        const pivot = new THREE.Group();
        pivot.rotation.x = baseA + branch * 0.14;
        const arm = new THREE.Mesh(armGeo, rimMat);
        arm.position.set((hubX + lipX) * 0.52, 0.064 + spokeLen * 0.5, branch * 0.02);
        arm.rotation.z = concaveAngle;
        arm.rotation.x = branch * 0.18;
        pivot.add(arm);
        g.add(pivot);
      }
    }
  } else if (style === 'mesh') {
    // Intricate 10-pair cross-woven forged GT Y-mesh spokes!
    const armGeo = reg.geo(new THREE.BoxGeometry(0.02, spokeLen * 1.04, 0.015));
    for (let i = 0; i < 10; i++) {
      const baseA = (i / 10) * Math.PI * 2;
      for (const branch of [-1, 1] as const) {
        const pivot = new THREE.Group();
        pivot.rotation.x = baseA + branch * 0.08;
        const arm = new THREE.Mesh(armGeo, rimMat);
        arm.position.set((hubX + lipX) * 0.52, 0.062 + spokeLen * 0.5, branch * 0.018);
        arm.rotation.z = concaveAngle;
        arm.rotation.x = branch * 0.34;
        pivot.add(arm);
        g.add(pivot);
      }
    }
  } else if (style === 'turbofan') {
    // 14 directional aero cooling fan blades + recessed outer cooling shroud ring!
    const bladeGeo = reg.geo(new THREE.BoxGeometry(0.032, spokeLen * 0.96, 0.024));
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const pivot = new THREE.Group();
      pivot.rotation.x = a;
      const blade = new THREE.Mesh(bladeGeo, i % 2 === 0 ? rimMat : carbonMat);
      blade.position.set((hubX + lipX) * 0.54, 0.06 + spokeLen * 0.48, 0);
      blade.rotation.z = concaveAngle * 0.7;
      blade.rotation.y = 0.52;
      pivot.add(blade);
      g.add(pivot);
    }
    const shroud = new THREE.Mesh(reg.geo(new THREE.TorusGeometry(innerR * 0.78, 0.016, 8, 28)), rimMat);
    shroud.rotation.y = Math.PI / 2;
    shroud.position.x = lipX - 0.01;
    g.add(shroud);
  } else {
    // 'aero_disc': sculpted convex carbon/alloy endurance aero cover with cooling vents!
    const discPts = [
      new THREE.Vector2(0.065, lipX - 0.004),
      new THREE.Vector2(innerR * 0.56, lipX + 0.008),
      new THREE.Vector2(innerR * 0.88, lipX - 0.002),
      new THREE.Vector2(innerR, lipX - 0.022),
      new THREE.Vector2(innerR, lipX - 0.042),
      new THREE.Vector2(0.065, hubX)
    ];
    const discGeo = reg.geo(new THREE.LatheGeometry(discPts, highDetail ? 28 : 18));
    discGeo.rotateZ(-Math.PI / 2);
    g.add(new THREE.Mesh(discGeo, rimMat));

    const outerRing = new THREE.Mesh(reg.geo(new THREE.TorusGeometry(innerR * 0.92, 0.012, 8, 28)), accentMat);
    outerRing.rotation.y = Math.PI / 2;
    outerRing.position.x = lipX - 0.002;
    g.add(outerRing);

    const slotGeo = reg.geo(new THREE.BoxGeometry(0.02, 0.045, 0.018));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const slot = new THREE.Mesh(slotGeo, carbonMat);
      slot.position.set(lipX + 0.004, Math.cos(a) * innerR * 0.72, Math.sin(a) * innerR * 0.72);
      slot.rotation.x = a + 0.35;
      g.add(slot);
    }
  }

  return g;
}

/** Builds a massive cross-drilled ventilated brake rotor spinning inside `rollGroup`. */
function buildBrakeRotor(
  rotorRadius: number,
  rotorMat: THREE.Material,
  edgeMat: THREE.Material,
  reg: DisposableRegistry,
  segs = 28
): THREE.Group {
  const g = new THREE.Group();
  const faceGeo = reg.geo(new THREE.CircleGeometry(rotorRadius, segs));
  // CircleGeometry has center UV (0.5, 0.5) mapping seamlessly to getBrakeRotorTextures()!
  faceGeo.rotateY(Math.PI / 2);
  const outerFace = new THREE.Mesh(faceGeo, rotorMat);
  outerFace.position.x = 0.016;
  g.add(outerFace);

  const innerFace = new THREE.Mesh(faceGeo, rotorMat);
  innerFace.rotation.y = Math.PI;
  innerFace.position.x = -0.016;
  g.add(innerFace);

  const bandGeo = reg.geo(new THREE.CylinderGeometry(rotorRadius, rotorRadius, 0.032, segs, 1, true));
  bandGeo.rotateZ(Math.PI / 2);
  g.add(new THREE.Mesh(bandGeo, edgeMat));
  return g;
}

/** Builds a non-rotating 6-piston monobloc painted brake caliper anchored to `knuckle`! */
function buildBrakeCaliper(
  rotorRadius: number,
  isFront: boolean,
  caliperMat: THREE.Material,
  metalMat: THREE.Material,
  reg: DisposableRegistry
): THREE.Group {
  const g = new THREE.Group();
  const rIn = rotorRadius * 0.64;
  const rOut = rotorRadius * 1.13;
  // Mount trailing on front axle (+Z) & leading on rear axle (-Z) — real race car packaging!
  const arcSpan = Math.PI * 0.36;
  const startA = isFront ? -arcSpan * 0.5 : Math.PI - arcSpan * 0.5;
  const endA = startA + arcSpan;

  const shape = new THREE.Shape();
  shape.absarc(0, 0, rOut, startA, endA, false);
  shape.absarc(0, 0, rIn, endA, startA, true);
  shape.closePath();

  const calGeo = reg.geo(
    new THREE.ExtrudeGeometry(shape, {
      depth: 0.082,
      bevelEnabled: true,
      bevelThickness: 0.010,
      bevelSize: 0.008,
      bevelSegments: 2
    })
  );
  calGeo.translate(0, 0, -0.041);
  // Rotate so 2D XY caliper arc sits cleanly around X axle facing ±Z!
  calGeo.rotateY(-Math.PI / 2);
  g.add(new THREE.Mesh(calGeo, caliperMat));

  // Brushed piston bridge bolts along outer caliper face
  const midA = (startA + endA) * 0.5;
  const boltGeo = reg.geo(new THREE.CylinderGeometry(0.008, 0.008, 0.02, 6));
  boltGeo.rotateZ(Math.PI / 2);
  for (const offset of [-0.18, 0.18]) {
    const a = midA + offset;
    const bolt = new THREE.Mesh(boltGeo, metalMat);
    bolt.position.set(0.046, Math.sin(a) * ((rIn + rOut) * 0.52), Math.cos(a) * ((rIn + rOut) * 0.52));
    g.add(bolt);
  }
  return g;
}

// ---------------------------------------------------------------------------
// Main Car Mesh Builder
// ---------------------------------------------------------------------------

export function buildCarMesh(car: CarBuild, opts?: BuildCarOptions): BuiltCarRig {
  const fresnelEnabled = opts?.fresnelEnabled ?? true;
  const contactAOEnabled = opts?.contactAO ?? true;
  const detailLevel = opts?.detailLevel ?? 'high';
  const highDetail = detailLevel === 'high';

  const reg = new DisposableRegistry();
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const cfg = car.bodyConfig;
  const dims = computeBodyDims(car);
  const tireDef = getTireDef(car.tireId);

  // Per-car procedural automotive paint textures (tracked for disposal!)
  const paintTex = createAutomotivePaintTextures(cfg.paintColor, cfg.accentColor, cfg.finish, cfg.livery);
  reg.tex(paintTex.map);
  reg.tex(paintTex.roughnessMap);
  reg.tex(paintTex.normalMap);

  const isMatte = cfg.finish === 'matte';
  const isCarbon = cfg.finish === 'carbon';
  const isPearl = cfg.finish === 'pearl';

  // True 3-layer photorealistic automotive paint (mirror-smooth clearcoat + flop & metallic flake underneath)
  const paintMat = reg.mat(
    new THREE.MeshPhysicalMaterial({
      map: paintTex.map,
      roughnessMap: isMatte ? undefined : paintTex.roughnessMap,
      normalMap: isCarbon || isMatte ? paintTex.normalMap : undefined,
      normalScale: new THREE.Vector2(isCarbon ? 0.14 : isMatte ? 0.04 : 0.0, isCarbon ? 0.14 : isMatte ? 0.04 : 0.0),
      color: 0xffffff,
      metalness: isMatte ? 0.22 : isCarbon ? 0.42 : isPearl ? 0.78 : 0.70,
      roughness: isMatte ? 0.62 : 1.0,
      clearcoat: isMatte ? 0.08 : isCarbon ? 0.85 : 1.0,
      clearcoatRoughness: isMatte ? 0.62 : isCarbon ? 0.12 : 0.03,
      iridescence: isPearl ? 0.35 : 0.0,
      iridescenceIOR: 1.38,
      envMapIntensity: isMatte ? 0.72 : isCarbon ? 1.15 : 1.35
    })
  );
  applyAutomotiveFresnel(paintMat, fresnelEnabled, isMatte ? 0.12 : 0.20, 0xdbeafe);
  applyAutomotiveCarPaint(paintMat, {
    enabled: fresnelEnabled,
    flopStrength: isCarbon ? 0.32 : isMatte ? 0.42 : isPearl ? 0.88 : 0.68,
    flakeStrength: isCarbon ? 0.0 : isMatte ? 0.06 : isPearl ? 0.52 : 0.44
  });

  // Shared cached PBR texture sets (DO NOT register shared cached textures in reg.disposeAll!)
  const carbonTex = getSatinCarbonTextures();
  const brushedTex = getBrushedMetalTextures();
  const tireTex = getTireTreadTextures(car.tireId);
  const sidewallTex = getTireSidewallTextures();
  const rotorTex = getBrakeRotorTextures();
  const grilleTex = getGrilleTextures();

  // Rich deep matte-satin dark motorsport carbon fiber (never bright silver-grey checkerboard!)
  const carbonMat = reg.mat(
    new THREE.MeshPhysicalMaterial({
      map: carbonTex.map,
      normalMap: carbonTex.normalMap,
      normalScale: new THREE.Vector2(0.24, 0.24),
      roughnessMap: carbonTex.roughnessMap,
      color: 0x262a32,
      metalness: 0.22,
      roughness: 0.65,
      clearcoat: 0.16,
      clearcoatRoughness: 0.45
    })
  );
  applyAutomotiveFresnel(carbonMat, fresnelEnabled, 0.06, 0xcbd5e1);

  const accentMat = reg.mat(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg.accentColor),
      metalness: 0.58,
      roughness: 0.22,
      clearcoat: 0.9,
      clearcoatRoughness: 0.08
    })
  );

  const metalMat = reg.mat(
    new THREE.MeshStandardMaterial({
      map: brushedTex.map,
      normalMap: brushedTex.normalMap,
      normalScale: new THREE.Vector2(0.5, 0.5),
      roughnessMap: brushedTex.roughnessMap,
      color: 0xd8dee6,
      metalness: 0.94,
      roughness: 1.0
    })
  );

  const rimMat = reg.mat(
    new THREE.MeshStandardMaterial({
      map: brushedTex.map,
      normalMap: brushedTex.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: brushedTex.roughnessMap,
      color: new THREE.Color(cfg.rimColor),
      metalness: 0.92,
      roughness: 1.0
    })
  );

  const windowTintId: WindowTintId = cfg.windowTint ?? 'smoked';
  const glassOpacity = WINDOW_TINT_OPTIONS.find((w) => w.id === windowTintId)?.opacity ?? 0.58;
  const glassMat = reg.mat(
    new THREE.MeshPhysicalMaterial({
      color: 0x0b1524,
      metalness: 0.12,
      roughness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      reflectivity: 1.0,
      envMapIntensity: 1.45,
      transparent: true,
      opacity: highDetail ? glassOpacity : Math.min(0.92, glassOpacity + 0.25),
      depthWrite: false,
      side: THREE.DoubleSide
    })
  );

  const lensGlassMat = reg.mat(
    new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      roughness: 0.03,
      metalness: 0.10,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      envMapIntensity: 1.45,
      transparent: true,
      opacity: 0.30,
      depthWrite: false,
      side: THREE.DoubleSide
    })
  );

  const grilleMat = reg.mat(
    new THREE.MeshStandardMaterial({
      map: grilleTex.map,
      normalMap: grilleTex.normalMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
      color: 0xffffff,
      roughness: 0.65,
      metalness: 0.35
    })
  );

  const linerMat = reg.mat(
    new THREE.MeshStandardMaterial({
      color: 0x0b0d11,
      roughness: 0.92,
      metalness: 0.06,
      side: THREE.DoubleSide
    })
  );

  const seamMat = reg.mat(
    new THREE.MeshStandardMaterial({
      color: 0x07090c,
      roughness: 0.88,
      metalness: 0.08
    })
  );

  const tailLightMat = reg.mat(
    new THREE.MeshStandardMaterial({
      color: 0xff2222,
      emissive: 0xff1616,
      emissiveIntensity: 1.4,
      roughness: 0.16,
      metalness: 0.1
    })
  );

  const reverseLightMat = reg.mat(
    new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      emissive: 0xf8fafc,
      emissiveIntensity: 0.0,
      roughness: 0.16,
      metalness: 0.1
    })
  );

  const caliperMat = reg.mat(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg.caliperColor || '#ef4444'),
      metalness: 0.35,
      roughness: 0.24,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08
    })
  );

  const tireMat = reg.mat(
    new THREE.MeshStandardMaterial({
      map: tireTex.map,
      normalMap: tireTex.normalMap,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: tireTex.roughnessMap,
      aoMap: tireTex.aoMap,
      aoMapIntensity: 0.85,
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.05
    })
  );

  const sidewallMat = reg.mat(
    new THREE.MeshStandardMaterial({
      map: sidewallTex.map,
      normalMap: sidewallTex.normalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughnessMap: sidewallTex.roughnessMap,
      aoMap: sidewallTex.aoMap,
      aoMapIntensity: 0.9,
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.03
    })
  );

  const stripeMat = reg.mat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(tireDef.stripeColor),
      roughness: 0.55,
      metalness: 0.05
    })
  );

  const createRotorMat = (): THREE.MeshStandardMaterial =>
    reg.mat(
      new THREE.MeshStandardMaterial({
        map: rotorTex.map,
        normalMap: rotorTex.normalMap,
        normalScale: new THREE.Vector2(1.2, 1.2),
        roughnessMap: rotorTex.roughnessMap,
        aoMap: rotorTex.aoMap,
        aoMapIntensity: 0.85,
        color: 0xffffff,
        metalness: 0.88,
        roughness: 1.0
      })
    );
  const sharedLowRotorMat = highDetail ? null : createRotorMat();

  // 1. Sculpted multi-section lofted automotive body shell
  const bodyGeo = reg.geo(buildLoftedBodyShell(dims, highDetail));
  const bodyShell = new THREE.Mesh(bodyGeo, paintMat);
  bodyShell.castShadow = true;
  bodyShell.receiveShadow = true;
  bodyGroup.add(bodyShell);

  // 2. Dark curved wheel-well liners + outer fender lip trim
  buildWheelWellsAndLips(bodyGroup, dims, linerMat, carbonMat, reg, highDetail);

  // 3. Full curved glasshouse, pillars, roadster buttresses & live visible interior cabin
  const cockpitRig = buildGreenhouseAndInterior(
    bodyGroup,
    dims,
    car,
    paintMat,
    carbonMat,
    glassMat,
    accentMat,
    metalMat,
    reg,
    highDetail
  );

  // Luxury bespoke showcase materials (shared across brand signature details!)
  const luxMats: LuxuryMats = {
    champagneMat: reg.mat(
      new THREE.MeshStandardMaterial({
        color: 0xd9bf8c,
        metalness: 0.95,
        roughness: 0.22
      })
    ),
    plasmaMat: reg.mat(
      new THREE.MeshStandardMaterial({
        color: 0xd9fbff,
        emissive: 0x67e8f9,
        emissiveIntensity: 2.1,
        roughness: 0.12,
        metalness: 0.18
      })
    ),
    sillGlowMat: reg.mat(
      new THREE.MeshStandardMaterial({
        color: 0xf4e3bd,
        emissive: 0x93c5fd,
        emissiveIntensity: 1.05,
        roughness: 0.25
      })
    ),
    pantheonGlowMat: reg.mat(
      new THREE.MeshStandardMaterial({
        color: 0x161b26,
        emissive: 0xf5deb3,
        emissiveIntensity: 0.55,
        roughness: 0.42,
        metalness: 0.25
      })
    )
  };

  // 4. Front fascia, honeycomb grille, splitter, canards & multi-element recessed headlights
  buildFrontFasciaAndLights(
    bodyGroup,
    dims,
    car,
    carbonMat,
    accentMat,
    grilleMat,
    linerMat,
    lensGlassMat,
    luxMats,
    reg,
    highDetail
  );

  // 5. Rear fascia, LED light bar, reverse lights, venturi diffuser, hollow exhausts & airfoil wing
  const { flameLeft, flameRight, extraFlames, nitroGlow } = buildRearFasciaAndAero(
    bodyGroup,
    dims,
    car,
    carbonMat,
    accentMat,
    grilleMat,
    metalMat,
    linerMat,
    lensGlassMat,
    tailLightMat,
    reverseLightMat,
    luxMats,
    reg,
    highDetail
  );

  // 6. Side skirts, 3D side radiator intakes/gills, hood S-duct, mirrors, door handles, manufacturer crest & shut-lines
  buildBodyDetails(
    bodyGroup,
    dims,
    car,
    paintMat,
    carbonMat,
    accentMat,
    grilleMat,
    linerMat,
    metalMat,
    seamMat,
    luxMats,
    reg,
    highDetail
  );

  // 7. Grounded soft chassis Contact AO oval at y = 0.025
  const contactAOMat = reg.mat(
    new THREE.MeshBasicMaterial({
      map: getContactAOTexture(),
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    })
  );
  const contactAOGeo = reg.geo(new THREE.PlaneGeometry(dims.maxHalfWidth * 2.75, dims.length * 1.18));
  contactAOGeo.rotateX(-Math.PI / 2);
  const contactAO = new THREE.Mesh(contactAOGeo, contactAOMat);
  contactAO.position.set(0, 0.025, 0);
  contactAO.visible = contactAOEnabled;
  contactAO.renderOrder = -1;
  root.add(contactAO);

  // 8. TRUE 3D Wheels [FL, FR, RL, RR] with contoured Lathe tires, stepped rims, lug nuts, rotors & NON-ROTATING calipers!
  const wheelSegs = highDetail ? 36 : 24;
  const barrelSegs = highDetail ? 32 : 20;

  const rimRatio = dims.spec.rimRadiusRatio ?? 0.70;
  const frontTireGeo = reg.geo(buildContouredTireGeometry(dims.spec.frontRadius, dims.spec.frontTireW, dims.spec.frontRadius * rimRatio, wheelSegs));
  const rearTireGeo = reg.geo(buildContouredTireGeometry(dims.spec.rearRadius, dims.spec.rearTireW, dims.spec.rearRadius * rimRatio, wheelSegs));
  const frontSidewallGeo = reg.geo(buildTireSidewallRingGeometry(dims.spec.frontRadius, dims.spec.frontTireW, dims.spec.frontRadius * rimRatio, wheelSegs));
  const rearSidewallGeo = reg.geo(buildTireSidewallRingGeometry(dims.spec.rearRadius, dims.spec.rearTireW, dims.spec.rearRadius * rimRatio, wheelSegs));
  const frontBarrelGeo = reg.geo(buildRimBarrelGeometry(dims.spec.frontRadius * rimRatio, dims.spec.frontTireW, barrelSegs));
  const rearBarrelGeo = reg.geo(buildRimBarrelGeometry(dims.spec.rearRadius * rimRatio, dims.spec.rearTireW, barrelSegs));

  const wheelDefs: { isFront: boolean; isLeft: boolean; x: number; z: number; r: number; w: number }[] = [
    { isFront: true, isLeft: true, x: -dims.frontTrackHalf, z: dims.zFrontAxle, r: dims.spec.frontRadius, w: dims.spec.frontTireW },
    { isFront: true, isLeft: false, x: dims.frontTrackHalf, z: dims.zFrontAxle, r: dims.spec.frontRadius, w: dims.spec.frontTireW },
    { isFront: false, isLeft: true, x: -dims.rearTrackHalf, z: dims.zRearAxle, r: dims.spec.rearRadius, w: dims.spec.rearTireW },
    { isFront: false, isLeft: false, x: dims.rearTrackHalf, z: dims.zRearAxle, r: dims.spec.rearRadius, w: dims.spec.rearTireW }
  ];

  const wheelShadowTex = getWheelContactAOTexture();
  const rotorEdgeMat = reg.mat(new THREE.MeshStandardMaterial({ color: 0x262930, roughness: 0.7, metalness: 0.65 }));
  const wheelCrestMat = highDetail
    ? reg.mat(
        new THREE.MeshStandardMaterial({
          map: getBrandCrestTexture(getChassisDef(car.chassis).brand),
          transparent: true,
          alphaTest: 0.15,
          metalness: 0.55,
          roughness: 0.22
        })
      )
    : null;
  const wheelRotorMats: THREE.MeshStandardMaterial[] = [];
  const wheelSquishGroups: TireSquishUniforms[][] = [];

  const builtWheelRigs: WheelRig[] = wheelDefs.map((wd) => {
    const basePos = new THREE.Vector3(wd.x, wd.r, wd.z);
    const knuckle = new THREE.Group();
    knuckle.position.copy(basePos);

    const rollGroup = new THREE.Group();
    // Mirror left-side hardware cleanly via a child facing group so outward face points away from car
    // while keeping rollGroup.rotation.x consistent forward spin on all 4 wheels!
    const faceAlign = new THREE.Group();
    if (wd.isLeft) faceAlign.rotation.y = Math.PI;

    const rimR = wd.r * rimRatio;
    const wTireMat = highDetail ? reg.mat(tireMat.clone()) : tireMat;
    const wSidewallMat = highDetail ? reg.mat(sidewallMat.clone()) : sidewallMat;
    const wStripeMat = highDetail ? reg.mat(stripeMat.clone()) : stripeMat;
    const wRotorMat = highDetail ? createRotorMat() : sharedLowRotorMat!;
    wheelRotorMats.push(wRotorMat);

    const squishList: TireSquishUniforms[] = [];
    if (highDetail) {
      squishList.push(
        applyTireSquishShader(wTireMat, wd.r),
        applyTireSquishShader(wSidewallMat, wd.r),
        applyTireSquishShader(wStripeMat, wd.r)
      );
    }
    wheelSquishGroups.push(squishList);

    // Tire tread crown (inside rollGroup -> spins!)
    const tireMesh = new THREE.Mesh(wd.isFront ? frontTireGeo : rearTireGeo, wTireMat);
    tireMesh.castShadow = true;
    tireMesh.receiveShadow = true;
    faceAlign.add(tireMesh);

    // Sculpted circular engraved sidewall discs (outer & inner faces, razor-sharp lettering & ribs!)
    const sidewallMesh = new THREE.Mesh(wd.isFront ? frontSidewallGeo : rearSidewallGeo, wSidewallMat);
    sidewallMesh.castShadow = false;
    sidewallMesh.receiveShadow = true;
    faceAlign.add(sidewallMesh);

    // Sleek motorsport compound stripe baked into geometry coordinates so vertex-squish stays aligned!
    const swOuterR = Math.min(wd.r * 0.992, wd.r * 0.962 + 0.010);
    const stripeR = lerp(rimR, swOuterR, (0.867 - 0.555) / (0.985 - 0.555));
    const stripeX = evalTireSidewallX(stripeR, wd.r, wd.w, rimR) + 0.0045;
    const stripeGeo = reg.geo(new THREE.TorusGeometry(stripeR, 0.0055, 6, wheelSegs));
    stripeGeo.rotateY(Math.PI / 2);
    stripeGeo.translate(stripeX, 0, 0);
    const stripeMesh = new THREE.Mesh(stripeGeo, wStripeMat);
    faceAlign.add(stripeMesh);

    // Stepped alloy rim barrel + concave spokes + hub cap + 5 lug nuts
    const barrelMesh = new THREE.Mesh(wd.isFront ? frontBarrelGeo : rearBarrelGeo, rimMat);
    barrelMesh.castShadow = true;
    faceAlign.add(barrelMesh);

    const spokes = buildRimSpokes(
      cfg.rimStyle,
      rimR,
      wd.w,
      rimMat,
      carbonMat,
      accentMat,
      metalMat,
      wheelCrestMat,
      reg,
      highDetail
    );
    faceAlign.add(spokes);

    // Cross-drilled ventilated brake rotor spinning with the wheel!
    const rotorR = rimR * 0.80;
    const rotor = buildBrakeRotor(rotorR, wRotorMat, rotorEdgeMat, reg, highDetail ? 28 : 18);
    rotor.position.x = 0.024;
    faceAlign.add(rotor);

    rollGroup.add(faceAlign);
    knuckle.add(rollGroup);

    // NON-ROTATING 6-piston painted brake caliper mounted directly on `knuckle` (NOT `rollGroup`!)
    // Steers with front wheels & moves vertically with suspension, never spins!
    const calAlign = new THREE.Group();
    if (wd.isLeft) {
      calAlign.rotation.y = Math.PI;
      // Flip Z placement so front calipers stay trailing (+Z) & rear stay leading (-Z) after Y=PI rotation!
      const cal = buildBrakeCaliper(rotorR, !wd.isFront, caliperMat, metalMat, reg);
      cal.position.x = 0.028;
      calAlign.add(cal);
    } else {
      const cal = buildBrakeCaliper(rotorR, wd.isFront, caliperMat, metalMat, reg);
      cal.position.x = 0.028;
      calAlign.add(cal);
    }
    knuckle.add(calAlign);

    root.add(knuckle);

    // Per-wheel contact shadow grounded flat at y = 0.022
    const wShadowMat = reg.mat(
      new THREE.MeshBasicMaterial({
        map: wheelShadowTex,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3
      })
    );
    const wShadowGeo = reg.geo(new THREE.PlaneGeometry(wd.w * 2.15, wd.r * 2.15));
    wShadowGeo.rotateX(-Math.PI / 2);
    const contactShadow = new THREE.Mesh(wShadowGeo, wShadowMat);
    contactShadow.position.set(wd.x, 0.022, wd.z);
    contactShadow.visible = contactAOEnabled;
    contactShadow.renderOrder = -1;
    root.add(contactShadow);

    return {
      knuckle,
      rollGroup,
      basePos,
      radius: wd.r,
      isFront: wd.isFront,
      isLeft: wd.isLeft,
      contactShadow
    };
  });

  const wheelRigs = builtWheelRigs as [WheelRig, WheelRig, WheelRig, WheelRig];
  const wheels = wheelRigs.map((w) => w.knuckle);

  // 9. Runtime Suspension, Lighting & Exhaust State Controls
  const allFlames = [flameLeft, flameRight, ...extraFlames];

  const setExhaustState = (
    throttle: boolean,
    nitro: boolean,
    boost: boolean,
    braking: boolean,
    time: number,
    reversing = false
  ): void => {
    tailLightMat.emissiveIntensity = braking ? 4.8 : 1.4;
    reverseLightMat.emissiveIntensity = reversing ? 3.8 : 0.0;
    reverseLightMat.color.setHex(reversing ? 0xffffff : 0xcbd5e1);

    const showFlame = nitro || boost || (throttle && Math.sin(time * 28) > 0.74);
    for (const fm of allFlames) fm.visible = showFlame;

    if (showFlame) {
      const flicker = 0.82 + Math.sin(time * 52) * 0.24;
      const len = nitro || boost ? 2.15 * flicker : 0.82 * flicker;
      const col = boost ? 0x22d3ee : nitro ? 0x60a5fa : 0xf97316;
      const rad = nitro || boost ? 1.18 : 0.72;
      for (const fm of allFlames) {
        const fMat = fm.material as THREE.MeshBasicMaterial;
        fMat.color.setHex(col);
        fm.scale.set(rad, rad, len);
      }
      nitroGlow.color.setHex(col);
      nitroGlow.intensity = nitro || boost ? 3.8 : 0.85;
    } else {
      nitroGlow.intensity = 0;
    }
  };

  const spinWheels = (distanceDelta: number, steerAngle: number): void => {
    const clampedSteer = clamp(steerAngle, -0.40, 0.40);
    for (let i = 0; i < wheelRigs.length; i++) {
      const w = wheelRigs[i];
      // Negative X rotation moves tire top forward toward -Z
      w.rollGroup.rotation.x -= distanceDelta / w.radius;
      if (w.isFront) {
        w.knuckle.rotation.y = clampedSteer;
      }
      const sqList = wheelSquishGroups[i];
      if (sqList.length > 0) {
        const localRollX = w.isLeft ? -w.rollGroup.rotation.x : w.rollGroup.rotation.x;
        for (const u of sqList) u.uTireRollX.value = localRollX;
      }
    }
  };

  const applySuspension = (
    wheelCompressions: [number, number, number, number],
    wheelSteerAngles: [number, number, number, number],
    wheelSpinDeltas: [number, number, number, number], // radians per wheel step
    bodyPitch: number,
    bodyRoll: number,
    bodyHeave: number,
    groundedMask?: [boolean, boolean, boolean, boolean]
  ): void => {
    const clampedPitch = clamp(bodyPitch, -0.022, 0.022);
    const clampedRoll = clamp(bodyRoll, -0.030, 0.030);
    const clampedHeave = clamp(bodyHeave, -0.022, 0.018);

    bodyGroup.rotation.x = clampedPitch;
    bodyGroup.rotation.z = clampedRoll;
    bodyGroup.position.y = clampedHeave;

    const maxKnuckleRise = 0.034 - Math.abs(clampedRoll) * 0.45;
    let bumpStopLift = 0;

    for (let i = 0; i < 4; i++) {
      const w = wheelRigs[i];
      const rawComp = clamp(wheelCompressions[i], -0.042, 0.036);
      const knuckleY = Math.min(w.basePos.y + rawComp, w.basePos.y + maxKnuckleRise);
      const effectiveComp = knuckleY - w.basePos.y;
      w.knuckle.position.y = knuckleY;
      w.knuckle.rotation.y = clamp(wheelSteerAngles[i], -0.40, 0.40);
      w.rollGroup.rotation.x -= wheelSpinDeltas[i];

      // Guard against body heave + roll + pitch ever dropping a painted fender into the tire crown
      const fenderDeltaY =
        clampedHeave +
        w.basePos.x * Math.sin(clampedRoll) -
        w.basePos.z * Math.sin(clampedPitch);
      const staticArchGap =
        (w.isFront ? (dims.spec.wheelArchGapFront ?? 0.048) : (dims.spec.wheelArchGapRear ?? 0.052)) - 0.012;
      const neededLift = effectiveComp - (fenderDeltaY + staticArchGap - 0.006);
      if (neededLift > bumpStopLift) {
        bumpStopLift = neededLift;
      }

      const grounded = groundedMask ? groundedMask[i] : true;
      const wMat = w.contactShadow.material as THREE.MeshBasicMaterial;
      w.contactShadow.visible = contactAOEnabled && grounded;
      if (grounded) {
        const squeeze = clamp(1 - effectiveComp * 1.4, 0.85, 1.12);
        w.contactShadow.scale.set(squeeze, 1, squeeze);
        wMat.opacity = clamp(0.78 + effectiveComp * 1.6, 0.45, 0.90);
      }

      const sqList = wheelSquishGroups[i];
      if (sqList.length > 0) {
        const localRollX = w.isLeft ? -w.rollGroup.rotation.x : w.rollGroup.rotation.x;
        const loadSquish = grounded ? clamp(0.25 + effectiveComp * 5.2, 0.12, 1.0) : 0.0;
        for (const u of sqList) {
          u.uTireRollX.value = localRollX;
          u.uTireSquish.value = loadSquish;
        }
      }
    }

    if (bumpStopLift > 0) {
      bodyGroup.position.y = clampedHeave + Math.min(bumpStopLift, 0.055);
    }
  };

  const brakeCherryCol = new THREE.Color('#8a1204');
  const brakeAmberCol = new THREE.Color('#ff5a0a');
  const setBrakeHeat = (temps: [number, number, number, number]): void => {
    if (!highDetail) return;
    for (let i = 0; i < 4; i++) {
      const temp = Number.isFinite(temps[i]) ? clamp01(temps[i]) : 0;
      const rMat = wheelRotorMats[i];
      if (temp <= 0.05) {
        rMat.emissive.setHex(0x000000);
        rMat.emissiveIntensity = 0;
      } else {
        const heatT = clamp01((temp - 0.05) / 0.95);
        rMat.emissive.copy(brakeCherryCol).lerp(brakeAmberCol, heatT);
        rMat.emissiveIntensity = temp * temp * 3.2;
      }
    }
  };

  const setCockpitTelemetry = (
    steerWheelRad: number,
    gearLabel: string,
    speedKmh: number,
    rpmNorm: number,
    turboBoost = 0
  ): void => {
    if (cockpitRig.steerWheelPivot && Number.isFinite(steerWheelRad)) {
      cockpitRig.steerWheelPivot.rotation.z = steerWheelRad;
    }
    if (cockpitRig.telemetryCluster) {
      cockpitRig.telemetryCluster.update(gearLabel, speedKmh, rpmNorm, turboBoost);
    }
  };

  // Static per-material geometry batching: cuts per-car draw calls ~8x (1650+ DC -> ~220 DC in 6-car races)
  // while preserving independent body suspension, spinning wheels, stationary calipers, brake/reverse lights & flames.
  const batchStaticGroup = (
    container: THREE.Object3D,
    skipRoots: Set<THREE.Object3D>
  ): void => {
    container.updateMatrixWorld(true);
    const invContainer = container.matrixWorld.clone().invert();
    const isSkipped = (obj: THREE.Object3D): boolean => {
      let cur: THREE.Object3D | null = obj;
      while (cur && cur !== container) {
        if (skipRoots.has(cur)) return true;
        cur = cur.parent;
      }
      return false;
    };

    const buckets = new Map<
      string,
      { mat: THREE.Material; castShadow: boolean; receiveShadow: boolean; renderOrder: number; meshes: THREE.Mesh[] }
    >();

    container.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh || isSkipped(obj)) return;
      const mesh = obj as THREE.Mesh;
      if (Array.isArray(mesh.material) || !mesh.geometry?.attributes?.position) return;
      const mat = mesh.material;
      const key = `${mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}`;
      let b = buckets.get(key);
      if (!b) {
        b = {
          mat,
          castShadow: mesh.castShadow,
          receiveShadow: mesh.receiveShadow,
          renderOrder: mesh.renderOrder,
          meshes: []
        };
        buckets.set(key, b);
      }
      b.meshes.push(mesh);
    });

    const relMat = new THREE.Matrix4();
    for (const bucket of buckets.values()) {
      if (bucket.meshes.length < 2) continue;
      const allHaveUv1 = bucket.meshes.every((m) => Boolean(m.geometry.attributes.uv1));
      const parts: THREE.BufferGeometry[] = [];

      for (const mesh of bucket.meshes) {
        const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
        // Strip unmatched attributes so mergeGeometries never fails on partial metadata
        for (const attrName of Object.keys(g.attributes)) {
          if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv' && !(allHaveUv1 && attrName === 'uv1')) {
            g.deleteAttribute(attrName);
          }
        }
        const vCount = g.attributes.position.count;
        if (!g.attributes.normal) g.computeVertexNormals();
        if (!g.attributes.uv) {
          g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(vCount * 2), 2));
        }

        relMat.multiplyMatrices(invContainer, mesh.matrixWorld);
        g.applyMatrix4(relMat);

        // Preserve outward triangle winding when a mesh uses a mirrored negative scale
        if (relMat.determinant() < 0) {
          for (const attrName of Object.keys(g.attributes)) {
            const attr = g.attributes[attrName] as THREE.BufferAttribute;
            const itemSize = attr.itemSize;
            const arr = attr.array as Float32Array;
            for (let i = 0; i + 2 < vCount; i += 3) {
              const b1 = (i + 1) * itemSize;
              const b2 = (i + 2) * itemSize;
              for (let k = 0; k < itemSize; k++) {
                const tmp = arr[b1 + k];
                arr[b1 + k] = arr[b2 + k];
                arr[b2 + k] = tmp;
              }
            }
          }
        }

        parts.push(g);
      }

      const merged = mergeGeometries(parts, false);
      for (const p of parts) p.dispose();
      if (!merged) continue;

      sanitizeGeometryNormals(merged);
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      reg.geo(merged);
      const mergedMesh = new THREE.Mesh(merged, bucket.mat);
      mergedMesh.castShadow = bucket.castShadow;
      mergedMesh.receiveShadow = bucket.receiveShadow;
      mergedMesh.renderOrder = bucket.renderOrder;
      container.add(mergedMesh);

      for (const oldMesh of bucket.meshes) {
        oldMesh.parent?.remove(oldMesh);
      }
    }
  };

  root.updateMatrixWorld(true);
  const bodySkipRoots = new Set<THREE.Object3D>(allFlames);
  if (cockpitRig.steerWheelPivot) bodySkipRoots.add(cockpitRig.steerWheelPivot);
  batchStaticGroup(bodyGroup, bodySkipRoots);
  for (const w of wheelRigs) {
    batchStaticGroup(w.rollGroup, new Set<THREE.Object3D>());
    batchStaticGroup(w.knuckle, new Set<THREE.Object3D>([w.rollGroup]));
  }

  // Guarantee zero NaN or degenerate zero-length normals across every per-car geometry for UnrealBloomPass safety
  for (const g of reg.geometries) {
    sanitizeGeometryNormals(g);
  }

  // Guarantee player car meshes can never be falsely frustum-culled on hills, bridges, or sharp bends
  if (highDetail) {
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.frustumCulled = false;
      }
    });
  }

  const dispose = (): void => {
    reg.disposeAll();
  };

  return {
    root,
    bodyGroup,
    wheels,
    wheelRigs,
    contactAO,
    flameLeft,
    flameRight,
    tailLightMat,
    reverseLightMat,
    nitroGlow,
    setExhaustState,
    spinWheels,
    applySuspension,
    setBrakeHeat,
    setCockpitTelemetry,
    dispose
  };
}
