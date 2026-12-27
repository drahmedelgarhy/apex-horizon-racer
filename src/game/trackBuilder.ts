import * as THREE from 'three';
import { getTrackDef, type TrackId } from './catalog';
import {
  applyFoliageSSS,
  applyVolumetricHaze,
  createCausticOceanMaterial,
  createNormalMapFromHeight,
  fbm2D,
  getAsphaltTextures,
  getBrushedMetalTextures,
  getCliffRockTextures,
  getDirtShoulderTextures,
  getOrangeRampTextures,
  seededHash2D,
  type CausticOceanHandle
} from './pbrMaterials';
import { getQualityConfig, type QualityConfig } from './quality';
import type { SurfaceType } from './tireMarks';
import type { TrackFrameQuery } from './vehiclePhysics';

export interface TrackSample {
  s: number;
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  width: number;
  shoulderWidth: number;
  surface: 'asphalt' | 'orange_ramp' | 'skyway' | 'gap';
  isBoost: boolean;
  isLoop: boolean;
  jumpBoostY: number;
  curvature: number;
}

export interface SmashableProp {
  mesh: THREE.Object3D;
  s: number;
  d: number;
  smashed: boolean;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
}

export interface BuiltTrack {
  id: TrackId;
  group: THREE.Group;
  totalLength: number;
  samples: TrackSample[];
  sampleAt: (s: number) => TrackSample;
  queryTrack: (s: number, d: number) => TrackFrameQuery;
  smashables: SmashableProp[];
  smokeParticles: Array<{ mesh: THREE.Mesh; basePos: THREE.Vector3; phase: number; speed: number }>;
  balloons: Array<{ group: THREE.Group; baseY: number; phase: number }>;
  updateDecor: (time: number, dt: number) => void;
  dispose: () => void;
}

const SAMPLE_STEP = 4.0;
const TOTAL_TRACK_LENGTH = 3320;
const SHOULDER_WIDTH_ROAD = 4.5;
const KERB_CURVATURE_THRESHOLD = 0.0025;
const CHEVRON_CURVATURE_THRESHOLD = 0.0029;
const WET_ZONE_START = 2955;
const WET_ZONE_END = 3055;
const WET_VISUAL_START = 2942;
const WET_VISUAL_END = 3118;
const FINISH_S = 3060;
const SUN_DIR_DEFAULT = new THREE.Vector3(0.42, 0.56, -0.71).normalize();

interface LocalResources {
  textures: THREE.Texture[];
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
}

function createResourceTracker(): LocalResources {
  return { textures: [], geometries: [], materials: [] };
}

function trackTex<T extends THREE.Texture>(res: LocalResources, tex: T): T {
  res.textures.push(tex);
  return tex;
}

function trackGeo<T extends THREE.BufferGeometry>(res: LocalResources, geo: T): T {
  res.geometries.push(geo);
  return geo;
}

function trackMat<T extends THREE.Material>(res: LocalResources, mat: T): T {
  res.materials.push(mat);
  return mat;
}

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return { canvas, ctx };
}

// ---------------------------------------------------------------------------
// Track-local procedural signage & architectural textures (disposed per track)
// ---------------------------------------------------------------------------

function makeBannerTexture(
  res: LocalResources,
  text: string,
  bg: string,
  fg: string,
  accentLine: string
): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(512, 128);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 128);

  // Subtle architectural brushed sheen bands
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fillRect(0, 0, 512, 30);
  ctx.fillStyle = accentLine;
  ctx.fillRect(0, 0, 512, 8);
  ctx.fillRect(0, 120, 512, 8);

  // Subtle diagonal motorsport corner stripes
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(52, 0);
  ctx.lineTo(28, 128);
  ctx.lineTo(0, 128);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(512, 0);
  ctx.lineTo(460, 0);
  ctx.lineTo(484, 128);
  ctx.lineTo(512, 128);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = fg;
  ctx.font = '900 70px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 67);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return trackTex(res, tex);
}

function makeChevronSignTexture(res: LocalResources): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 128);
  ctx.fillStyle = '#18181b';
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, 248, 120);

  // High-contrast reflective amber chevron arrows pointing right (flipped via scale when needed)
  ctx.fillStyle = '#facc15';
  const offsets = [22, 108, 194];
  for (const ox of offsets) {
    ctx.beginPath();
    ctx.moveTo(ox, 16);
    ctx.lineTo(ox + 42, 16);
    ctx.lineTo(ox + 72, 64);
    ctx.lineTo(ox + 42, 112);
    ctx.lineTo(ox, 112);
    ctx.lineTo(ox + 30, 64);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return trackTex(res, tex);
}

function makeDistanceBoardTexture(res: LocalResources, label: string, bg: string, fg: string): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 128);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 240, 112);
  ctx.fillStyle = fg;
  ctx.font = '900 66px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 128, 66);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return trackTex(res, tex);
}

function makeKerbTextures(res: LocalResources): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const heights = new Float32Array(size * size);
  const { canvas: rCanvas, ctx: rCtx } = makeCanvas(size, size);

  const img = ctx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const isRed = Math.floor(v * 2) % 2 === 0;
    const rib = Math.sin(v * Math.PI * 16) * 0.5 + 0.5;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const grit = seededHash2D(x, y, 7121);
      const scuff = fbm2D(u * 6, v * 12, 3, 7211);
      const edgeWear = u < 0.25 ? (0.25 - u) * 2.2 : 0;
      const darkMark = Math.max(0, (scuff - 0.55) * 1.1) + edgeWear * 0.35;

      let r = isRed ? 196 : 228;
      let g = isRed ? 38 : 228;
      let b = isRed ? 38 : 224;
      const shade = 0.88 + rib * 0.14 + (grit - 0.5) * 0.08;
      r = Math.max(24, r * shade - darkMark * 90);
      g = Math.max(24, g * shade - darkMark * 85);
      b = Math.max(24, b * shade - darkMark * 80);

      const idx = (y * size + x) * 4;
      img.data[idx] = r;
      img.data[idx + 1] = g;
      img.data[idx + 2] = b;
      img.data[idx + 3] = 255;

      heights[y * size + x] = rib * 0.72 + grit * 0.16;
      const rough = Math.min(255, Math.max(120, Math.round((0.72 + darkMark * 0.14 + (grit - 0.5) * 0.1) * 255)));
      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const normalMap = createNormalMapFromHeight(heights, size, 3.8);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.colorSpace = THREE.NoColorSpace;

  return {
    map: trackTex(res, map),
    normalMap: trackTex(res, normalMap),
    roughnessMap: trackTex(res, roughnessMap)
  };
}

function makeCheckeredLineTexture(res: LocalResources, cols = 20, rows = 4): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(512, 128);
  const cw = 512 / cols;
  const ch = 128 / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#f1f5f9' : '#0f172a';
      ctx.fillRect(c * cw, r * ch, cw, ch);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return trackTex(res, tex);
}

function makeArrowTexture(res: LocalResources): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(128, 256);
  ctx.clearRect(0, 0, 128, 256);
  ctx.fillStyle = 'rgba(235, 240, 245, 0.85)';
  ctx.beginPath();
  ctx.moveTo(64, 18);
  ctx.lineTo(114, 108);
  ctx.lineTo(82, 108);
  ctx.lineTo(82, 236);
  ctx.lineTo(46, 236);
  ctx.lineTo(46, 108);
  ctx.lineTo(14, 108);
  ctx.closePath();
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return trackTex(res, tex);
}

function makeBoostChevronTexture(res: LocalResources): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);
  const grad = ctx.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0, 'rgba(14,165,233,0.0)');
  grad.addColorStop(0.18, 'rgba(34,211,238,0.65)');
  grad.addColorStop(0.5, 'rgba(186,230,253,0.92)');
  grad.addColorStop(0.82, 'rgba(34,211,238,0.65)');
  grad.addColorStop(1, 'rgba(14,165,233,0.0)');

  for (let i = 0; i < 2; i++) {
    const oy = i * 128;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(128, oy + 14);
    ctx.lineTo(240, oy + 84);
    ctx.lineTo(212, oy + 114);
    ctx.lineTo(128, oy + 58);
    ctx.lineTo(44, oy + 114);
    ctx.lineTo(16, oy + 84);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return trackTex(res, tex);
}

function makeConcreteTextures(res: LocalResources): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const { canvas: rCanvas, ctx: rCtx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const n = fbm2D(u * 6, v * 6, 4, 8821);
      const fine = seededHash2D(x, y, 8837);
      const seam = u < 0.015 || v < 0.015 ? 0.25 : 0;
      const base = 158 + (n - 0.5) * 32 + (fine - 0.5) * 14 - seam * 120;
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.max(40, Math.min(230, base));
      img.data[idx + 1] = Math.max(40, Math.min(232, base + 2));
      img.data[idx + 2] = Math.max(44, Math.min(236, base + 6));
      img.data[idx + 3] = 255;

      heights[y * size + x] = 0.5 + n * 0.35 + fine * 0.15 - seam * 0.8;
      const rough = Math.round(Math.min(255, Math.max(150, (0.76 + (1 - n) * 0.15 + seam * 0.2) * 255)));
      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const normalMap = createNormalMapFromHeight(heights, size, 2.2);
  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.colorSpace = THREE.NoColorSpace;

  return {
    map: trackTex(res, map),
    normalMap: trackTex(res, normalMap),
    roughnessMap: trackTex(res, roughnessMap)
  };
}

function makeGuardrailTexture(res: LocalResources): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
} {
  const { canvas, ctx } = makeCanvas(128, 128);
  const heights = new Float32Array(128 * 128);
  for (let y = 0; y < 128; y++) {
    const v = y / 128;
    // W-beam dual horizontal corrugations
    const wave = Math.cos(v * Math.PI * 4) * 0.5 + 0.5;
    for (let x = 0; x < 128; x++) {
      const fine = seededHash2D(x, y, 5011);
      const streak = fbm2D(x / 18, v * 4, 2, 5021);
      const lum = Math.round(145 + wave * 42 + (streak - 0.5) * 20 + (fine - 0.5) * 12);
      ctx.fillStyle = `rgb(${lum},${lum + 4},${lum + 10})`;
      ctx.fillRect(x, y, 1, 1);
      heights[y * 128 + x] = wave * 0.85 + fine * 0.15;
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const normalMap = createNormalMapFromHeight(heights, 128, 4.5);
  return { map: trackTex(res, map), normalMap: trackTex(res, normalMap) };
}

function makeBarkTexture(res: LocalResources): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(128, 128);
  const img = ctx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const ridge = fbm2D(x / 10, y / 38, 3, 6101);
      const fine = seededHash2D(x, y, 6133);
      const s = 0.65 + ridge * 0.55 + (fine - 0.5) * 0.15;
      const idx = (y * 128 + x) * 4;
      img.data[idx] = Math.min(255, Math.round(92 * s));
      img.data[idx + 1] = Math.min(255, Math.round(62 * s));
      img.data[idx + 2] = Math.min(255, Math.round(42 * s));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return trackTex(res, tex);
}

function makeBalloonTexture(res: LocalResources): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(512, 256);
  const stripes = 12;
  const palette = ['#dc2626', '#f8fafc', '#1e3a8a', '#f8fafc'];
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = palette[i % palette.length];
    ctx.fillRect((i * 512) / stripes, 0, 512 / stripes + 1, 256);
  }
  // Decorative gold equatorial & chevron trim bands
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 110, 512, 14);
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 124, 512, 6);
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 130, 512, 10);

  // Subtle fabric panel stitching seams
  ctx.strokeStyle = 'rgba(0,0,0,0.16)';
  ctx.lineWidth = 2;
  for (let i = 0; i < stripes; i++) {
    const sx = (i * 512) / stripes;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, 256);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return trackTex(res, tex);
}

function makeSoftSmokeTexture(res: LocalResources): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    const ny = (y / (size - 1)) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const dist = Math.hypot(nx, ny);
      const base = Math.max(0, 1 - Math.min(1, dist));
      const soft = base * base * (3 - 2 * base);
      const wisp = fbm2D(nx * 2.2 + 3.1, ny * 2.2 + 1.4, 3, 9403);
      const alpha = Math.max(0, Math.min(1, soft * (0.45 + 0.72 * wisp)));
      const shade = 0.85 + 0.15 * (1 - ny * 0.5);
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(252 * shade);
      img.data[idx + 1] = Math.round(126 * shade);
      img.data[idx + 2] = Math.round(192 * shade);
      img.data[idx + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return trackTex(res, tex);
}

// ---------------------------------------------------------------------------
// Spline generation (preserves all 3 signature daytime tracks + curvature)
// ---------------------------------------------------------------------------

function generateSamples(trackId: TrackId): { samples: TrackSample[]; totalLength: number } {
  const samples: TrackSample[] = [];
  const step = SAMPLE_STEP;
  const pos = new THREE.Vector3(0, 0, 0);

  const headingCurve =
    trackId === 'red_rock_volcano'
      ? (u: number) => Math.sin(u * 0.014) * 0.55 + Math.cos(u * 0.008) * 0.35
      : trackId === 'pacific_horizon'
      ? (u: number) => Math.sin(u * 0.011) * 0.44 + Math.cos(u * 0.022) * 0.14
      : (u: number) => Math.sin(u * 0.012) * 0.52 + Math.sin(u * 0.025) * 0.24;

  const totalLength = TOTAL_TRACK_LENGTH;
  let yaw = 0;
  const loopCenterStart = 1540;
  const loopLen = 340;
  const loopRadius = loopLen / (Math.PI * 2);
  const loopStartPos = new THREE.Vector3();
  let loopCaptured = false;
  let loopExited = false;

  const boostZones: Array<[number, number]> = [
    [1095, 1140],
    [1400, 1445],
    [1890, 1935],
    [2190, 2235],
    [2495, 2550],
    [2615, 2665]
  ];

  const count = Math.floor(totalLength / step);
  for (let i = 0; i <= count; i++) {
    const s = i * step;
    const isLoop = s >= loopCenterStart && s <= loopCenterStart + loopLen;
    const p = new THREE.Vector3();
    const tan = new THREE.Vector3(0, 0, -1);
    const up = new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3(1, 0, 0);
    let surface: TrackSample['surface'] = 'asphalt';
    let width = 16;
    let shoulderWidth = 0;
    let jumpBoostY = 0;

    if (!isLoop) {
      if (s < 1080) {
        yaw = headingCurve(s) * 0.65;
        const slope = Math.sin(s * 0.008) * 0.06;
        tan.set(Math.sin(yaw), slope, -Math.cos(yaw)).normalize();
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = 'asphalt';
        width = 16;
        shoulderWidth = SHOULDER_WIDTH_ROAD;
      } else if (s < 1240) {
        const t = (s - 1080) / 160;
        yaw *= 0.94;
        const pitch = 0.06 + t * 0.24;
        tan.set(Math.sin(yaw), Math.sin(pitch), -Math.cos(yaw)).normalize();
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = 'orange_ramp';
        width = 15;
        if (s > 1220) jumpBoostY = 14;
      } else if (s < 1360) {
        yaw = 0;
        tan.set(0, -0.02, -1).normalize();
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = 'gap';
        width = 15;
      } else if (s < loopCenterStart) {
        yaw = 0;
        tan.set(0, 0, -1);
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = 'skyway';
        width = 17;
      } else if (s < 2480) {
        if (!loopExited) {
          loopExited = true;
          pos.copy(loopStartPos).add(new THREE.Vector3(24, 0, -step));
        }
        yaw = 0;
        const isGap2 = s >= 2060 && s < 2140;
        const isGap3 = s >= 2320 && s < 2395;
        const dropSlope = isGap2 || isGap3 ? -0.04 : 0;
        tan.set(0, dropSlope, -1).normalize();
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = isGap2 || isGap3 ? 'gap' : 'skyway';
        width = 17;
        if (s >= 2040 && s < 2060) jumpBoostY = 12;
        if (s >= 2300 && s < 2320) jumpBoostY = 12;
      } else if (s < 2680) {
        const t = (s - 2480) / 200;
        const pitch = t * 0.25;
        tan.set(0, Math.sin(pitch), -Math.cos(pitch)).normalize();
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = 'orange_ramp';
        width = 16;
        if (s > 2660) jumpBoostY = 20;
      } else if (s < 2940) {
        const t = (s - 2680) / 260;
        const targetY = 0;
        const dy = (targetY - pos.y) / Math.max(1, (2940 - s) / step);
        tan.set(0, Math.max(-0.34, Math.min(0.0, dy * 1.15 - (1 - t) * 0.04)), -1).normalize();
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = 'gap';
        width = 17;
      } else {
        yaw = Math.sin((s - 2940) * 0.008) * 0.12;
        tan.set(Math.sin(yaw), 0, -Math.cos(yaw)).normalize();
        pos.y = THREE.MathUtils.lerp(pos.y, 0, 0.25);
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = 'asphalt';
        width = 18;
        shoulderWidth = SHOULDER_WIDTH_ROAD;
      }

      right.crossVectors(tan, up).normalize();
      up.crossVectors(right, tan).normalize();
    } else {
      if (!loopCaptured) {
        loopCaptured = true;
        loopStartPos.copy(pos);
      }
      const u = (s - loopCenterStart) / loopLen;
      const theta = u * Math.PI * 2;
      const helixOffset = u * 24;
      const localZ = -Math.sin(theta) * loopRadius;
      const localY = (1 - Math.cos(theta)) * loopRadius;
      p.set(loopStartPos.x + helixOffset, loopStartPos.y + localY, loopStartPos.z + localZ);

      tan
        .set(
          24 / loopLen,
          (Math.sin(theta) * loopRadius * 2 * Math.PI) / loopLen,
          (-Math.cos(theta) * loopRadius * 2 * Math.PI) / loopLen
        )
        .normalize();
      up.set(0, Math.cos(theta), Math.sin(theta)).normalize();
      right.crossVectors(tan, up).normalize();
      up.crossVectors(right, tan).normalize();
      surface = 'orange_ramp';
      width = 16;
    }

    const isBoost = boostZones.some(([a, b]) => s >= a && s <= b);
    samples.push({
      s,
      pos: p,
      tangent: tan,
      right,
      up,
      width,
      shoulderWidth,
      surface,
      isBoost,
      isLoop,
      jumpBoostY,
      curvature: 0
    });
  }

  // Compute signed lateral curvature from adjacent tangents (positive = bending right)
  const dTan = new THREE.Vector3();
  for (let i = 0; i < samples.length; i++) {
    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(samples.length - 1, i + 1)];
    const cur = samples[i];
    if (cur.isLoop || prev.isLoop || next.isLoop || cur.surface === 'gap') {
      cur.curvature = 0;
      continue;
    }
    const span = Math.max(step, next.s - prev.s);
    dTan.subVectors(next.tangent, prev.tangent);
    cur.curvature = THREE.MathUtils.clamp(dTan.dot(cur.right) / span, -0.025, 0.025);
  }

  return { samples, totalLength };
}

// ---------------------------------------------------------------------------
// Ribbon & geometry helpers
// ---------------------------------------------------------------------------

function buildRibbonMesh(
  res: LocalResources,
  samples: TrackSample[],
  filter: (smp: TrackSample) => boolean,
  material: THREE.Material,
  yOffset = 0,
  widthScale = 1.0,
  uvScale = 0.055,
  receiveShadow = true,
  castShadow = false
): THREE.Group {
  const group = new THREE.Group();
  let run: TrackSample[] = [];
  const left = new THREE.Vector3();
  const rgt = new THREE.Vector3();

  const flush = () => {
    if (run.length < 2) {
      run = [];
      return;
    }
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i < run.length; i++) {
      const smp = run[i];
      const hw = smp.width * 0.5 * widthScale;
      left.copy(smp.pos).addScaledVector(smp.right, -hw).addScaledVector(smp.up, yOffset);
      rgt.copy(smp.pos).addScaledVector(smp.right, hw).addScaledVector(smp.up, yOffset);

      positions.push(left.x, left.y, left.z, rgt.x, rgt.y, rgt.z);
      normals.push(smp.up.x, smp.up.y, smp.up.z, smp.up.x, smp.up.y, smp.up.z);
      uvs.push(0, smp.s * uvScale, 1, smp.s * uvScale);

      if (i < run.length - 1) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = trackGeo(res, new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, material);
    mesh.receiveShadow = receiveShadow;
    mesh.castShadow = castShadow;
    group.add(mesh);
    run = [];
  };

  for (const smp of samples) {
    if (filter(smp)) run.push(smp);
    else flush();
  }
  flush();
  return group;
}

function buildOffsetRibbon(
  res: LocalResources,
  samples: TrackSample[],
  filter: (smp: TrackSample) => boolean,
  side: -1 | 1,
  innerFromHalfW: number,
  outerFromHalfW: number,
  innerYOffset: number,
  outerYOffset: number,
  material: THREE.Material,
  uvScaleU = 1.0,
  uvScaleV = 0.14,
  receiveShadow = true
): THREE.Group {
  const group = new THREE.Group();
  let run: TrackSample[] = [];
  const pA = new THREE.Vector3();
  const pB = new THREE.Vector3();

  const flush = () => {
    if (run.length < 2) {
      run = [];
      return;
    }
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i < run.length; i++) {
      const smp = run[i];
      const hw = smp.width * 0.5;
      const dInner = side * (hw + innerFromHalfW);
      const dOuter = side * (hw + outerFromHalfW);
      pA.copy(smp.pos).addScaledVector(smp.right, dInner).addScaledVector(smp.up, innerYOffset);
      pB.copy(smp.pos).addScaledVector(smp.right, dOuter).addScaledVector(smp.up, outerYOffset);

      if (side === -1) {
        positions.push(pB.x, pB.y, pB.z, pA.x, pA.y, pA.z);
        uvs.push(0, smp.s * uvScaleV, uvScaleU, smp.s * uvScaleV);
      } else {
        positions.push(pA.x, pA.y, pA.z, pB.x, pB.y, pB.z);
        uvs.push(0, smp.s * uvScaleV, uvScaleU, smp.s * uvScaleV);
      }

      if (i < run.length - 1) {
        const a = i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }

    const geo = trackGeo(res, new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.receiveShadow = receiveShadow;
    group.add(mesh);
    run = [];
  };

  for (const smp of samples) {
    if (filter(smp)) run.push(smp);
    else flush();
  }
  flush();
  return group;
}

function buildProfileExtrusionRibbon(
  res: LocalResources,
  samples: TrackSample[],
  filter: (smp: TrackSample) => boolean,
  side: -1 | 1,
  baseFromHalfW: number,
  profile: Array<[number, number]>,
  material: THREE.Material,
  uvScaleV = 0.12,
  castShadow = false
): THREE.Group {
  const group = new THREE.Group();
  let run: TrackSample[] = [];
  const pt = new THREE.Vector3();

  const flush = () => {
    if (run.length < 2) {
      run = [];
      return;
    }
    const ringLen = profile.length;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i < run.length; i++) {
      const smp = run[i];
      const hw = smp.width * 0.5;
      for (let j = 0; j < ringLen; j++) {
        const [ox, oy] = profile[j];
        pt.copy(smp.pos)
          .addScaledVector(smp.right, side * (hw + baseFromHalfW + ox))
          .addScaledVector(smp.up, oy);
        positions.push(pt.x, pt.y, pt.z);
        uvs.push(j / Math.max(1, ringLen - 1), smp.s * uvScaleV);
      }

      if (i < run.length - 1) {
        const r0 = i * ringLen;
        const r1 = (i + 1) * ringLen;
        for (let j = 0; j < ringLen - 1; j++) {
          const a = r0 + j;
          const b = r0 + j + 1;
          const c = r1 + j;
          const d = r1 + j + 1;
          if (side > 0) indices.push(a, b, c, b, d, c);
          else indices.push(a, c, b, b, c, d);
        }
      }
    }

    const geo = trackGeo(res, new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.receiveShadow = true;
    mesh.castShadow = castShadow;
    group.add(mesh);
    run = [];
  };

  for (const smp of samples) {
    if (filter(smp)) run.push(smp);
    else flush();
  }
  flush();
  return group;
}

/**
 * Merges an array of non-indexed BufferGeometries (all sharing position/normal/color/uv layout)
 * so multi-tier foliage crowns & stratified rock outcrops render in a single instanced draw call.
 */
function mergeSimpleGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  let hasColor = false;
  const nonIndexed = parts.map((p) => {
    const ni = p.index ? p.toNonIndexed() : p.clone();
    if (!ni.attributes.normal) ni.computeVertexNormals();
    if (ni.attributes.color) hasColor = true;
    totalVerts += ni.attributes.position.count;
    return ni;
  });

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const col = hasColor ? new Float32Array(totalVerts * 3) : null;

  let offset = 0;
  for (const ni of nonIndexed) {
    const count = ni.attributes.position.count;
    pos.set(ni.attributes.position.array as Float32Array, offset * 3);
    norm.set(ni.attributes.normal.array as Float32Array, offset * 3);
    if (ni.attributes.uv) {
      uv.set(ni.attributes.uv.array as Float32Array, offset * 2);
    }
    if (col) {
      if (ni.attributes.color) {
        col.set(ni.attributes.color.array as Float32Array, offset * 3);
      } else {
        col.fill(1, offset * 3, (offset + count) * 3);
      }
    }
    offset += count;
    ni.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}

/**
 * Multi-tier sculpted conifer crown geometry with organic vertex variation & subtle
 * vertical ambient occlusion baked into vertex colors (dark inner base -> sunlit upper tips).
 */
function createPineCrownGeometry(res: LocalResources): THREE.BufferGeometry {
  const tiers: Array<{ r: number; h: number; y: number; rot: number; segs: number; shade: number }> = [
    { r: 4.5, h: 6.4, y: 4.8, rot: 0.0, segs: 9, shade: 0.80 },
    { r: 3.6, h: 5.9, y: 8.2, rot: 0.65, segs: 8, shade: 0.94 },
    { r: 2.5, h: 5.5, y: 11.4, rot: 1.35, segs: 8, shade: 1.06 }
  ];

  const parts: THREE.BufferGeometry[] = [];
  for (let t = 0; t < tiers.length; t++) {
    const spec = tiers[t];
    const cone = new THREE.ConeGeometry(spec.r, spec.h, spec.segs, 2);
    const pAttr = cone.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pAttr.count * 3);

    for (let i = 0; i < pAttr.count; i++) {
      let x = pAttr.getX(i);
      let y = pAttr.getY(i);
      let z = pAttr.getZ(i);
      const normY = (y + spec.h * 0.5) / spec.h; // 0 bottom .. 1 tip
      const rad = Math.hypot(x, z);
      if (rad > 0.05) {
        const ang = Math.atan2(z, x);
        // Subtle bough droop & irregular silhouette breakup
        const droop = (1 - normY) * Math.sin(ang * 4 + t * 2.1) * 0.35;
        const flare = 0.88 + 0.20 * seededHash2D(Math.round((ang + 4) * 5), t * 13 + Math.round(normY * 4), 4111);
        x *= flare;
        z *= flare;
        y -= Math.abs(droop) * 0.45;
      }
      pAttr.setXYZ(i, x, y, z);

      const brightness = spec.shade * (0.68 + 0.42 * normY);
      colors[i * 3] = Math.min(1.1, brightness * 0.94);
      colors[i * 3 + 1] = Math.min(1.15, brightness * 1.04);
      colors[i * 3 + 2] = Math.min(1.0, brightness * 0.86);
    }

    cone.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    cone.rotateY(spec.rot);
    cone.translate(0, spec.y, 0);
    cone.computeVertexNormals();
    parts.push(cone);
  }

  const merged = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();
  return trackGeo(res, merged);
}

/**
 * Multi-tiered stratified canyon rock/mesa geometry (smooth ledges + organic erosion,
 * never a raw faceted dodecahedron).
 */
function createStratifiedCliffGeometry(res: LocalResources, seed: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const layers = [
    { rx: 1.0, rz: 0.88, h: 0.38, y: 0.14, twist: 0.0 },
    { rx: 0.84, rz: 0.72, h: 0.34, y: 0.44, twist: 0.25 },
    { rx: 0.64, rz: 0.56, h: 0.28, y: 0.72, twist: -0.18 }
  ];

  for (let l = 0; l < layers.length; l++) {
    const spec = layers[l];
    const cyl = new THREE.CylinderGeometry(spec.rx * 0.88, spec.rx, spec.h, 14, 2);
    const pAttr = cyl.attributes.position as THREE.BufferAttribute;
    const uvAttr = cyl.attributes.uv as THREE.BufferAttribute;

    for (let i = 0; i < pAttr.count; i++) {
      const x = pAttr.getX(i);
      const y = pAttr.getY(i);
      const z = pAttr.getZ(i);
      const ang = Math.atan2(z, x);
      const rad = Math.hypot(x, z);
      if (rad > 0.02) {
        const ledgeNoise = fbm2D(Math.cos(ang) * 1.8 + seed * 3.1, Math.sin(ang) * 1.8 + l * 1.7, 3, 5501 + seed * 17);
        const strataStep = Math.sin((y + spec.y) * 18.0) * 0.04;
        const scaleR = 0.78 + ledgeNoise * 0.38 + strataStep;
        pAttr.setXYZ(
          i,
          x * scaleR,
          y + (ledgeNoise - 0.5) * 0.055,
          z * (spec.rz / spec.rx) * scaleR
        );
      } else if (y > 0) {
        // Subtle mesa crown undulation
        pAttr.setY(i, y + (seededHash2D(l, seed, 5623) - 0.5) * 0.06);
      }
      // World-proportional strata UVs
      uvAttr.setXY(i, (ang / (Math.PI * 2) + 0.5) * 2.2, (y + spec.y) * 1.35);
    }

    cyl.rotateY(spec.twist + seed * 0.7);
    cyl.translate((seededHash2D(l, 1, 5711 + seed) - 0.5) * 0.08, spec.y, (seededHash2D(l, 2, 5717 + seed) - 0.5) * 0.08);
    cyl.computeVertexNormals();
    parts.push(cyl);
  }

  const merged = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();
  return trackGeo(res, merged);
}

function createBoulderGeometry(res: LocalResources): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 10, 8);
  const pAttr = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pAttr.count; i++) {
    const x = pAttr.getX(i);
    const y = pAttr.getY(i);
    const z = pAttr.getZ(i);
    const n = fbm2D(x * 1.7 + 2.3, z * 1.7 + y * 1.3 + 4.1, 3, 6619);
    const scale = 0.76 + n * 0.42;
    pAttr.setXYZ(i, x * scale, y * scale * 0.72, z * scale * 0.92);
  }
  geo.computeVertexNormals();
  return trackGeo(res, geo);
}

// ---------------------------------------------------------------------------
// Architecture: Gantries, Paddock Buildings, Viewing Grandstands, Timing Tower
// ---------------------------------------------------------------------------

function buildGantry(
  res: LocalResources,
  smp: TrackSample,
  text: string,
  bgColor: string,
  accentHex: number,
  aluminumMat: THREE.Material,
  darkSteelMat: THREE.Material,
  castShadow: boolean
): THREE.Group {
  const g = new THREE.Group();
  g.position.copy(smp.pos);
  const basis = new THREE.Matrix4().makeBasis(smp.right, smp.up, smp.tangent.clone().negate());
  g.quaternion.setFromRotationMatrix(basis);

  const hw = smp.width * 0.5 + (smp.shoulderWidth > 0 ? 3.55 : 0.95);
  const height = 8.9;
  const glowMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: 1.35,
    roughness: 0.25,
    metalness: 0.2
  }));

  const colGeo = trackGeo(res, new THREE.BoxGeometry(0.95, height, 1.35));
  const collarGeo = trackGeo(res, new THREE.BoxGeometry(1.35, 0.55, 1.75));
  const stripGeo = trackGeo(res, new THREE.BoxGeometry(0.18, height - 1.4, 1.46));

  for (const side of [-1, 1]) {
    const col = new THREE.Mesh(colGeo, darkSteelMat);
    col.position.set(side * hw, height * 0.5, 0);
    col.castShadow = castShadow;
    col.receiveShadow = true;
    g.add(col);

    const base = new THREE.Mesh(collarGeo, aluminumMat);
    base.position.set(side * hw, 0.275, 0);
    g.add(base);

    const strip = new THREE.Mesh(stripGeo, glowMat);
    strip.position.set(side * (hw - 0.5), height * 0.5 + 0.1, 0);
    g.add(strip);
  }

  // Main brushed aluminum truss housing
  const beamW = hw * 2 + 1.4;
  const housing = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(beamW, 2.25, 1.15)), darkSteelMat);
  housing.position.set(0, height - 0.4, 0);
  housing.castShadow = castShadow;
  g.add(housing);

  const cap = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(beamW + 0.6, 0.28, 1.45)), aluminumMat);
  cap.position.set(0, height + 0.85, 0);
  g.add(cap);

  // Double-sided high-contrast motorsport banner faces
  const bannerTex = makeBannerTexture(res, text, bgColor, '#f8fafc', `#${new THREE.Color(accentHex).getHexString()}`);
  const faceMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: bannerTex,
    roughness: 0.42,
    metalness: 0.15,
    emissiveMap: bannerTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.22
  }));
  const faceGeo = trackGeo(res, new THREE.PlaneGeometry(beamW - 0.6, 1.9));
  const frontFace = new THREE.Mesh(faceGeo, faceMat);
  frontFace.position.set(0, height - 0.4, 0.59);
  g.add(frontFace);
  const backFace = new THREE.Mesh(faceGeo, faceMat);
  backFace.position.set(0, height - 0.4, -0.59);
  backFace.rotation.y = Math.PI;
  g.add(backFace);

  return g;
}

function buildPitPavilion(
  res: LocalResources,
  smp: TrackSample,
  side: -1 | 1,
  distFromCenter: number,
  lengthZ: number,
  concreteMat: THREE.Material,
  darkSteelMat: THREE.Material,
  aluminumMat: THREE.Material,
  glassMat: THREE.Material,
  castShadow: boolean
): THREE.Group {
  const g = new THREE.Group();
  const basePos = smp.pos.clone().addScaledVector(smp.right, side * distFromCenter);
  g.position.set(basePos.x, basePos.y - 0.15, basePos.z);
  const rightAxis = smp.right.clone().multiplyScalar(side);
  const basis = new THREE.Matrix4().makeBasis(rightAxis, new THREE.Vector3(0, 1, 0), smp.tangent.clone().negate().multiplyScalar(side));
  g.quaternion.setFromRotationMatrix(basis);

  const depth = 11.0;
  const h1 = 4.6;
  const h2 = 3.4;

  // Ground foundation plinth
  const plinth = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(depth + 2.2, 0.45, lengthZ + 2)), concreteMat);
  plinth.position.set(0, 0.225, 0);
  plinth.receiveShadow = true;
  g.add(plinth);

  // Lower recessed garage mass (front faces -X toward the road!)
  const garageCore = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(depth - 1.4, h1, lengthZ)), concreteMat);
  garageCore.position.set(0.9, 0.45 + h1 * 0.5, 0);
  garageCore.castShadow = castShadow;
  garageCore.receiveShadow = true;
  g.add(garageCore);

  // Dark tinted glass garage bays facing road (-X)
  const bayCount = Math.max(3, Math.floor(lengthZ / 10));
  const baySpacing = (lengthZ - 3) / bayCount;
  const glassBayGeo = trackGeo(res, new THREE.BoxGeometry(0.18, h1 - 0.9, baySpacing - 1.1));
  const mullionGeo = trackGeo(res, new THREE.BoxGeometry(0.32, h1 - 0.6, 0.45));
  for (let i = 0; i < bayCount; i++) {
    const bz = -lengthZ * 0.5 + 1.5 + baySpacing * (i + 0.5);
    const gl = new THREE.Mesh(glassBayGeo, glassMat);
    gl.position.set(-depth * 0.5 + 1.55, 0.45 + (h1 - 0.6) * 0.5, bz);
    g.add(gl);

    const mul = new THREE.Mesh(mullionGeo, darkSteelMat);
    mul.position.set(-depth * 0.5 + 1.5, 0.45 + h1 * 0.5, bz - baySpacing * 0.5);
    g.add(mul);
  }

  // Cantilevered brushed-aluminum mid slab overhang
  const overhang = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(depth + 4.4, 0.55, lengthZ + 2.6)), aluminumMat);
  overhang.position.set(-1.1, 0.45 + h1 + 0.275, 0);
  overhang.castShadow = castShadow;
  overhang.receiveShadow = true;
  g.add(overhang);

  // Upper hospitality suite box
  const upperSuite = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(depth - 2.6, h2, lengthZ * 0.86)), darkSteelMat);
  upperSuite.position.set(1.2, 0.45 + h1 + 0.55 + h2 * 0.5, 0);
  upperSuite.castShadow = castShadow;
  g.add(upperSuite);

  const upperGlass = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(0.22, h2 - 0.7, lengthZ * 0.82)), glassMat);
  upperGlass.position.set(-depth * 0.5 + 2.4, 0.45 + h1 + 0.55 + h2 * 0.5, 0);
  g.add(upperGlass);

  // Roofline brushed aluminum blade
  const roof = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(depth + 2.8, 0.42, lengthZ * 0.94)), aluminumMat);
  roof.position.set(-0.4, 0.45 + h1 + 0.55 + h2 + 0.21, 0);
  roof.castShadow = castShadow;
  g.add(roof);

  // Fascia signage panel
  const fasciaTex = makeBannerTexture(res, 'APEX HORIZON', '#0f172a', '#f8fafc', '#f97316');
  const fasciaMat = trackMat(res, new THREE.MeshStandardMaterial({ map: fasciaTex, roughness: 0.4, metalness: 0.2 }));
  const fascia = new THREE.Mesh(trackGeo(res, new THREE.PlaneGeometry(Math.min(18, lengthZ * 0.55), 1.45)), fasciaMat);
  fascia.rotation.y = -Math.PI / 2;
  fascia.position.set(-depth * 0.5 - 1.12, 0.45 + h1 + 0.275, 0);
  g.add(fascia);

  // Warm architectural soffit strip
  const soffitMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0xffedd5,
    emissive: 0xfdba74,
    emissiveIntensity: 0.95,
    roughness: 0.4
  }));
  const soffit = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(0.18, 0.1, lengthZ + 0.4)), soffitMat);
  soffit.position.set(-depth * 0.5 - 0.15, 0.45 + h1 - 0.02, 0);
  g.add(soffit);

  return g;
}

function buildGrandstand(
  res: LocalResources,
  smp: TrackSample,
  side: -1 | 1,
  distFromCenter: number,
  lengthZ: number,
  concreteMat: THREE.Material,
  darkSteelMat: THREE.Material,
  aluminumMat: THREE.Material,
  castShadow: boolean
): THREE.Group {
  const g = new THREE.Group();
  const basePos = smp.pos.clone().addScaledVector(smp.right, side * distFromCenter);
  g.position.set(basePos.x, basePos.y - 0.15, basePos.z);
  const rightAxis = smp.right.clone().multiplyScalar(side);
  const basis = new THREE.Matrix4().makeBasis(rightAxis, new THREE.Vector3(0, 1, 0), smp.tangent.clone().negate().multiplyScalar(side));
  g.quaternion.setFromRotationMatrix(basis);

  const seatColors = [0xdc2626, 0xe2e8f0, 0x1e3a8a, 0xdc2626, 0xf8fafc];
  for (let row = 0; row < 5; row++) {
    const stepH = 0.72;
    const stepD = 1.45;
    const riser = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(stepD, (row + 1) * stepH, lengthZ)), concreteMat);
    riser.position.set(row * stepD - 2.2, ((row + 1) * stepH) * 0.5, 0);
    riser.receiveShadow = true;
    riser.castShadow = castShadow && row === 4;
    g.add(riser);

    const seatMat = trackMat(res, new THREE.MeshStandardMaterial({ color: seatColors[row], roughness: 0.65, metalness: 0.1 }));
    const seats = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(0.65, 0.25, lengthZ - 1.2)), seatMat);
    seats.position.set(row * stepD - 2.2, (row + 1) * stepH + 0.125, 0);
    g.add(seats);
  }

  // Slender cantilevered steel canopy roof
  const colGeo = trackGeo(res, new THREE.CylinderGeometry(0.22, 0.26, 8.2, 8));
  const colPositions = [-lengthZ * 0.44, 0, lengthZ * 0.44];
  for (const cz of colPositions) {
    const col = new THREE.Mesh(colGeo, darkSteelMat);
    col.position.set(4.5, 4.1, cz);
    col.castShadow = castShadow;
    g.add(col);
  }
  const canopy = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(10.6, 0.36, lengthZ + 1.4)), aluminumMat);
  canopy.position.set(0.7, 8.25, 0);
  canopy.rotation.z = -0.11;
  canopy.castShadow = castShadow;
  g.add(canopy);

  return g;
}

function buildTimingTower(
  res: LocalResources,
  smp: TrackSample,
  side: -1 | 1,
  distFromCenter: number,
  concreteMat: THREE.Material,
  darkSteelMat: THREE.Material,
  aluminumMat: THREE.Material,
  glassMat: THREE.Material,
  castShadow: boolean
): THREE.Group {
  const g = new THREE.Group();
  const basePos = smp.pos.clone().addScaledVector(smp.right, side * distFromCenter);
  g.position.set(basePos.x, basePos.y - 0.15, basePos.z);
  const rightAxis = smp.right.clone().multiplyScalar(side);
  const basis = new THREE.Matrix4().makeBasis(rightAxis, new THREE.Vector3(0, 1, 0), smp.tangent.clone().negate().multiplyScalar(side));
  g.quaternion.setFromRotationMatrix(basis);

  const core = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(6.2, 16.5, 9.4)), concreteMat);
  core.position.set(0, 8.25, 0);
  core.castShadow = castShadow;
  core.receiveShadow = true;
  g.add(core);

  for (let fl = 0; fl < 3; fl++) {
    const fy = 4.5 + fl * 4.4;
    const deck = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(8.8, 0.45, 11.2)), aluminumMat);
    deck.position.set(-1.1, fy, 0);
    g.add(deck);

    const glass = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(0.24, 3.0, 10.2)), glassMat);
    glass.position.set(-5.0, fy + 1.75, 0);
    g.add(glass);

    const mullion = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(0.42, 3.1, 0.45)), darkSteelMat);
    for (const mz of [-4.6, 0, 4.6]) {
      const m = mullion.clone();
      m.position.set(-5.0, fy + 1.75, mz);
      g.add(m);
    }
  }

  const labelTex = makeBannerTexture(res, 'RACE CONTROL', '#be185d', '#f8fafc', '#facc15');
  const labelMat = trackMat(res, new THREE.MeshStandardMaterial({ map: labelTex, roughness: 0.35 }));
  const sign = new THREE.Mesh(trackGeo(res, new THREE.PlaneGeometry(8.6, 1.9)), labelMat);
  sign.rotation.y = -Math.PI / 2;
  sign.position.set(-3.2, 16.5 - 1.3, 0);
  g.add(sign);

  return g;
}

// ---------------------------------------------------------------------------
// Fast terrain heightfield helper anchored around actual winding spline corridor
// ---------------------------------------------------------------------------

function createTerrainHeightEvaluator(samples: TrackSample[]) {
  // Pre-collect ground corridor samples (mountain + coastal asphalt) for accurate clearance carving
  const corridor = samples.filter((s) => s.surface === 'asphalt' || s.surface === 'orange_ramp');
  const stride = 2; // every 8m along road for fast lookup
  const pts: Array<{ x: number; z: number; y: number; s: number }> = [];
  for (let i = 0; i < corridor.length; i += stride) {
    const c = corridor[i];
    if (c.isLoop) continue;
    pts.push({ x: c.pos.x, z: c.pos.z, y: c.pos.y, s: c.s });
  }

  return (x: number, z: number): { h: number; coastMask: number; roadDist: number } => {
    let minDistSq = Infinity;
    let nearestY = 0;
    let nearestS = 0;

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const dx = x - p.x;
      const dz = z - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDistSq) {
        minDistSq = dSq;
        nearestY = p.y;
        nearestS = p.s;
      }
    }

    const roadDist = Math.sqrt(minDistSq);

    // Coastal bay opens dramatically beyond the stunt jumps to the left (-X) and around finish
    const bayZ = THREE.MathUtils.smoothstep(-z, 1950, 2550);
    const bayX = THREE.MathUtils.smoothstep(-x, 38, 195);
    const finishCoast = THREE.MathUtils.smoothstep(-z, 2550, 2950) * THREE.MathUtils.smoothstep(x, -260, 12);
    const coastMask = Math.max(bayZ * bayX, finishCoast * 0.72);

    // Low terrain along the skyway sea crossing so bridge viaduct piers stand in open air/water
    const inSkywaySeaZone = z < -1180 && z > -2650;
    const ridgeNoise = fbm2D(x * 0.0042 + 4.1, z * 0.0042 + 1.9, 4, 3307);
    const detailNoise = fbm2D(x * 0.017 + 7.2, z * 0.017 + 3.3, 3, 3371);

    let baseH = -1.6 + nearestY * (nearestS < 1080 ? 0.6 : 0.1);
    if (inSkywaySeaZone && coastMask > 0.35) {
      baseH = THREE.MathUtils.lerp(baseH, -22, coastMask);
    } else if (roadDist > 16) {
      const riseFactor = THREE.MathUtils.smoothstep(roadDist, 16, 175);
      const ridgeH = (riseFactor * 88 + (ridgeNoise - 0.32) * 72 + (detailNoise - 0.5) * 14);
      const sideValley = inSkywaySeaZone ? 0.45 : 1.0;
      baseH = THREE.MathUtils.lerp(nearestY - 0.75, nearestY - 0.75 + ridgeH * sideValley, riseFactor);
      if (coastMask > 0.02) {
        const seaDepth = -20 - detailNoise * 6;
        baseH = THREE.MathUtils.lerp(baseH, seaDepth, Math.min(1, coastMask * 1.15));
      }
    } else {
      // Strictly keep roadbed below asphalt & shoulders everywhere!
      baseH = Math.min(nearestY - 0.52, -0.52 + nearestY);
      if (nearestS >= 1080 && nearestS < 2940) {
        baseH = Math.min(baseH, -4.5);
      }
    }

    // Clamp below ocean floor west of finish line
    if (z < -2150 && x < -42) {
      baseH = Math.min(baseH, -15 - ridgeNoise * 8);
    }

    return { h: baseH, coastMask, roadDist };
  };
}

// ---------------------------------------------------------------------------
// Main builder
// ---------------------------------------------------------------------------

export function buildTrack(
  trackId: TrackId,
  quality: QualityConfig = getQualityConfig('balanced')
): BuiltTrack {
  const def = getTrackDef(trackId);
  const res = createResourceTracker();
  const group = new THREE.Group();
  group.name = `ApexTrack_${trackId}`;

  const { samples, totalLength } = generateSamples(trackId);
  const castShadow = quality.shadowEnabled;
  const density = quality.roadsideDensity;

  // Fast clamped sample accessor (preserved API)
  const sampleAt = (s: number): TrackSample => {
    const clamped = Math.max(0, Math.min(totalLength, s));
    const idx = Math.min(samples.length - 1, Math.floor(clamped / SAMPLE_STEP));
    return samples[idx];
  };

  // Scratch vectors reused inside queryTrack (zero GC pressure per physics step!)
  const _qPos = new THREE.Vector3();
  const _qTan = new THREE.Vector3();
  const _qRight = new THREE.Vector3();
  const _qUp = new THREE.Vector3();

  const queryTrack = (s: number, d: number): TrackFrameQuery => {
    const clamped = Math.max(0, Math.min(totalLength, s));
    const fIdx = clamped / SAMPLE_STEP;
    const i0 = Math.min(samples.length - 1, Math.floor(fIdx));
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const t = fIdx - i0;
    const a = samples[i0];
    const b = samples[i1];

    _qPos.lerpVectors(a.pos, b.pos, t);
    _qTan.lerpVectors(a.tangent, b.tangent, t).normalize();
    _qRight.lerpVectors(a.right, b.right, t).normalize();
    _qUp.lerpVectors(a.up, b.up, t).normalize();

    const width = THREE.MathUtils.lerp(a.width, b.width, t);
    const shoulderWidth = THREE.MathUtils.lerp(a.shoulderWidth, b.shoulderWidth, t);
    const curvature = THREE.MathUtils.lerp(a.curvature, b.curvature, t);
    const jumpBoostY = Math.max(a.jumpBoostY, b.jumpBoostY);
    const isLoop = a.isLoop || b.isLoop;
    const isBoost = a.isBoost || b.isBoost;
    const baseSurface = t < 0.5 ? a.surface : b.surface;

    const absD = Math.abs(d);
    const halfW = width * 0.5;
    let surface: SurfaceType = baseSurface;

    if (baseSurface === 'asphalt') {
      if (absD > halfW - 0.3) {
        surface = 'dirt';
      } else if (clamped >= WET_ZONE_START && clamped <= WET_ZONE_END && absD <= halfW) {
        surface = 'wet_asphalt';
      }
    }

    // Subtle realistic road elevation micro-undulation + kerb rumble strips + dirt roughness
    let roadBumpY = 0;
    if (baseSurface === 'asphalt') {
      roadBumpY = (Math.sin(clamped * 0.42) * 0.008 + Math.sin(clamped * 1.15 + d * 0.7) * 0.005);
      const onKerb =
        Math.abs(curvature) > KERB_CURVATURE_THRESHOLD &&
        absD >= halfW - 0.42 &&
        absD <= halfW + 0.55;
      if (onKerb) {
        roadBumpY += Math.sin(clamped * 6.5) * 0.032;
      } else if (surface === 'dirt') {
        roadBumpY += Math.sin(clamped * 2.1 + d * 3.4) * 0.022 + Math.cos(clamped * 4.8) * 0.014;
      }
    } else if (baseSurface === 'skyway') {
      // Subtle concrete deck expansion joint tick every ~9m
      const joint = Math.abs(((clamped % 9) / 9) - 0.5);
      roadBumpY = joint > 0.47 ? -0.01 : 0;
    }

    return {
      pos: _qPos,
      tangent: _qTan,
      right: _qRight,
      up: _qUp,
      width,
      shoulderWidth,
      surface,
      isBoost,
      isLoop,
      jumpBoostY,
      roadBumpY,
      curvature
    };
  };

  // Shared cached PBR texture sets from pbrMaterials.ts
  const roadTex = getAsphaltTextures('road');
  const skywayTex = getAsphaltTextures('skyway');
  const wetTex = getAsphaltTextures('wet');
  const rampTex = getOrangeRampTextures(def.accentRamp);
  const dirtTex = getDirtShoulderTextures();
  const cliffTex = getCliffRockTextures(def.cliffColor);
  const brushedMetalTex = getBrushedMetalTextures();

  // Track-local bespoke textures
  const concreteTex = makeConcreteTextures(res);
  const guardrailTex = makeGuardrailTexture(res);
  const kerbTex = makeKerbTextures(res);
  const checkeredTex = makeCheckeredLineTexture(res, 20, 4);
  const arrowTex = makeArrowTexture(res);
  const boostChevTex = makeBoostChevronTexture(res);
  const chevronSignTex = makeChevronSignTexture(res);
  const barkTex = makeBarkTexture(res);
  const balloonTex = makeBalloonTexture(res);
  const smokeTex = makeSoftSmokeTexture(res);

  // Calibrated PBR Materials (roughness: 1.0 wherever roughnessMap drives physical response!)
  const asphaltMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: roadTex.map,
    normalMap: roadTex.normalMap,
    normalScale: new THREE.Vector2(0.32, 0.32),
    roughnessMap: roadTex.roughnessMap,
    roughness: 1.0,
    aoMap: roadTex.aoMap,
    aoMapIntensity: 0.55,
    metalness: 0.02,
    envMapIntensity: 0.30,
    side: THREE.DoubleSide
  }));

  const skywayMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: skywayTex.map,
    normalMap: skywayTex.normalMap,
    normalScale: new THREE.Vector2(0.35, 0.35),
    roughnessMap: skywayTex.roughnessMap,
    roughness: 1.0,
    aoMap: skywayTex.aoMap,
    aoMapIntensity: 0.65,
    metalness: 0.06,
    envMapIntensity: 0.42,
    side: THREE.DoubleSide
  }));

  const wetMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: wetTex.map,
    normalMap: wetTex.normalMap,
    normalScale: new THREE.Vector2(0.28, 0.28),
    roughnessMap: wetTex.roughnessMap,
    roughness: 1.0,
    aoMap: wetTex.aoMap,
    aoMapIntensity: 0.72,
    metalness: 0.14,
    envMapIntensity: 1.65,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1
  }));

  const orangeMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: rampTex.map,
    normalMap: rampTex.normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: rampTex.roughnessMap,
    roughness: 1.0,
    aoMap: rampTex.aoMap,
    aoMapIntensity: 0.75,
    metalness: 0.20,
    envMapIntensity: 0.55,
    side: THREE.DoubleSide
  }));

  const dirtMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: dirtTex.map,
    normalMap: dirtTex.normalMap,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughnessMap: dirtTex.roughnessMap,
    roughness: 1.0,
    aoMap: dirtTex.aoMap,
    aoMapIntensity: 0.62,
    metalness: 0.01,
    envMapIntensity: 0.24,
    side: THREE.DoubleSide
  }));

  const kerbMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: kerbTex.map,
    normalMap: kerbTex.normalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: kerbTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.05,
    side: THREE.DoubleSide
  }));

  const concreteMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: concreteTex.map,
    normalMap: concreteTex.normalMap,
    roughnessMap: concreteTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.05,
    side: THREE.DoubleSide
  }));

  const aluminumMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: brushedMetalTex.map,
    normalMap: brushedMetalTex.normalMap,
    roughnessMap: brushedMetalTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.85
  }));

  const darkSteelMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0x1e2530,
    metalness: 0.78,
    roughness: 0.34
  }));

  const guardrailMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: guardrailTex.map,
    normalMap: guardrailTex.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    metalness: 0.76,
    roughness: 0.36,
    side: THREE.DoubleSide
  }));

  const stuntRailMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0x0ea5e9,
    metalness: 0.52,
    roughness: 0.32,
    side: THREE.DoubleSide
  }));

  const glassMat = trackMat(res, new THREE.MeshPhysicalMaterial({
    color: 0x162435,
    metalness: 0.15,
    roughness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    reflectivity: 1.0
  }));

  const boostMat = trackMat(res, new THREE.MeshBasicMaterial({
    map: boostChevTex,
    transparent: true,
    opacity: 0.86,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  }));

  // 1) Core PBR Roadway Ribbons
  group.add(buildRibbonMesh(res, samples, (s) => s.surface === 'asphalt', asphaltMat, 0, 1.0, 0.055));
  group.add(buildRibbonMesh(res, samples, (s) => s.surface === 'skyway', skywayMat, 0, 1.0, 0.048));
  group.add(buildRibbonMesh(res, samples, (s) => s.surface === 'orange_ramp', orangeMat, 0, 1.0, 0.095));

  // Wet coastal mist patch overlay along landing straight (s = 2942..3118)
  group.add(
    buildRibbonMesh(
      res,
      samples,
      (s) => s.surface === 'asphalt' && s.s >= WET_VISUAL_START && s.s <= WET_VISUAL_END,
      wetMat,
      0.015,
      0.995,
      0.055
    )
  );

  // Animated cyan boost chevron pads
  group.add(buildRibbonMesh(res, samples, (s) => s.isBoost, boostMat, 0.045, 0.56, 0.16, false));

  // Underside structural concrete box-girder deck on skyways & orange ramps
  const deckProfile: Array<[number, number]> = [
    [-0.45, -0.05],
    [-0.45, -1.25],
    [0.0, -1.45]
  ];
  group.add(buildRibbonMesh(res, samples, (s) => s.surface === 'skyway' || s.surface === 'orange_ramp', concreteMat, -1.15, 0.98, 0.05, true, castShadow));
  for (const side of [-1, 1] as const) {
    group.add(buildProfileExtrusionRibbon(res, samples, (s) => s.surface === 'skyway' || s.surface === 'orange_ramp', side, 0.28, deckProfile, concreteMat, 0.06, castShadow));
  }

  // 2) Dirt / Gravel Shoulders (4.5m wide on both sides of mountain & coastal asphalt!)
  for (const side of [-1, 1] as const) {
    group.add(
      buildOffsetRibbon(
        res,
        samples,
        (s) => s.surface === 'asphalt',
        side,
        -0.18,
        SHOULDER_WIDTH_ROAD,
        -0.025,
        -0.16,
        dirtMat,
        1.15,
        0.13
      )
    );
  }

  // 3) FIA Red/White Apex Kerbs on curved mountain corners (|curvature| > 0.0025)
  const kerbFilter = (s: TrackSample) => s.surface === 'asphalt' && Math.abs(s.curvature) > KERB_CURVATURE_THRESHOLD;
  for (const side of [-1, 1] as const) {
    group.add(buildOffsetRibbon(res, samples, kerbFilter, side, -0.22, 0.72, 0.085, 0.02, kerbMat, 1.0, 0.26));
  }

  // 4) Start Grid Checkered Line, Grid Boxes, Finish Stripe & Directional Lane Arrows
  const checkMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: checkeredTex,
    roughness: 0.62,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  }));

  const placeFlatStrip = (smp: TrackSample, width: number, length: number, yOff: number, mat: THREE.Material) => {
    const geo = trackGeo(res, new THREE.PlaneGeometry(width, length));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(smp.pos).addScaledVector(smp.up, yOff);
    const basis = new THREE.Matrix4().makeBasis(smp.right, smp.tangent, smp.up);
    mesh.quaternion.setFromRotationMatrix(basis);
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  placeFlatStrip(sampleAt(28), 14.8, 2.8, 0.024, checkMat);
  placeFlatStrip(sampleAt(FINISH_S), 16.6, 3.2, 0.024, checkMat);

  // Staggered motorsport start grid boxes behind s = 28
  const gridPaintMat = trackMat(res, new THREE.MeshBasicMaterial({
    color: 0xe2e8f0,
    transparent: true,
    opacity: 0.85,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  }));
  const gridBarGeo = trackGeo(res, new THREE.PlaneGeometry(3.2, 0.24));
  const gridSideGeo = trackGeo(res, new THREE.PlaneGeometry(0.22, 2.2));
  for (let slot = 0; slot < 6; slot++) {
    const gs = 23 - slot * 5.2;
    const gd = slot % 2 === 0 ? -3.1 : 3.1;
    const smp = sampleAt(gs);
    const box = new THREE.Group();
    box.position.copy(smp.pos).addScaledVector(smp.right, gd).addScaledVector(smp.up, 0.022);
    const basis = new THREE.Matrix4().makeBasis(smp.right, smp.tangent, smp.up);
    box.quaternion.setFromRotationMatrix(basis);
    const frontBar = new THREE.Mesh(gridBarGeo, gridPaintMat);
    frontBar.position.y = 1.1;
    const leftSide = new THREE.Mesh(gridSideGeo, gridPaintMat);
    leftSide.position.x = -1.5;
    const rightSide = new THREE.Mesh(gridSideGeo, gridPaintMat);
    rightSide.position.x = 1.5;
    box.add(frontBar, leftSide, rightSide);
    group.add(box);
  }

  // Instanced painted directional lane arrows
  const arrowPositions: TrackSample[] = [];
  for (let s = 80; s < totalLength - 80; s += 88) {
    const smp = sampleAt(s);
    if (smp.surface === 'asphalt' || smp.surface === 'skyway') {
      arrowPositions.push(smp);
    }
  }
  if (arrowPositions.length > 0) {
    const arrowMat = trackMat(res, new THREE.MeshBasicMaterial({
      map: arrowTex,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    }));
    const arrowGeo = trackGeo(res, new THREE.PlaneGeometry(1.9, 4.4));
    const arrowInst = new THREE.InstancedMesh(arrowGeo, arrowMat, arrowPositions.length * 2);
    const dummy = new THREE.Object3D();
    const basis = new THREE.Matrix4();
    let idx = 0;
    for (const smp of arrowPositions) {
      basis.makeBasis(smp.right, smp.tangent, smp.up);
      dummy.quaternion.setFromRotationMatrix(basis);
      dummy.scale.set(1, 1, 1);
      for (const lane of [-1, 1]) {
        dummy.position.copy(smp.pos).addScaledVector(smp.right, lane * (smp.width * 0.24)).addScaledVector(smp.up, 0.022);
        dummy.updateMatrix();
        arrowInst.setMatrixAt(idx++, dummy.matrix);
      }
    }
    arrowInst.instanceMatrix.needsUpdate = true;
    group.add(arrowInst);
  }

  // 5) W-Beam Steel Guardrails + I-Beam Posts, Concrete Jersey Barriers & Stunt Rails
  const wBeamProfile: Array<[number, number]> = [
    [0, 0.42],
    [-0.12, 0.56],
    [0.02, 0.66],
    [-0.12, 0.78],
    [0, 0.90]
  ];
  const jerseyProfile: Array<[number, number]> = [
    [0.0, 0.0],
    [0.14, 0.28],
    [0.24, 0.88],
    [0.44, 0.88],
    [0.54, 0.0]
  ];
  const stuntProfile: Array<[number, number]> = [
    [0.0, 0.05],
    [0.12, 0.62],
    [0.0, 1.15],
    [0.24, 1.15],
    [0.24, 0.05]
  ];

  const isAsphalt = (s: TrackSample) => s.surface === 'asphalt';
  const isSkyway = (s: TrackSample) => s.surface === 'skyway';
  const isRamp = (s: TrackSample) => s.surface === 'orange_ramp';

  for (const side of [-1, 1] as const) {
    // Guardrail at outer edge of dirt shoulder (car width clearance!)
    group.add(buildProfileExtrusionRibbon(res, samples, isAsphalt, side, 3.25, wBeamProfile, guardrailMat, 0.28, castShadow));
    group.add(buildProfileExtrusionRibbon(res, samples, isSkyway, side, 0.08, jerseyProfile, concreteMat, 0.08, castShadow));
    group.add(buildProfileExtrusionRibbon(res, samples, isRamp, side, 0.16, stuntProfile, stuntRailMat, 0.16, castShadow));
  }

  // Instanced galvanized steel guardrail posts along asphalt shoulders
  const postSampleStep = density < 0.7 ? 12 : 8;
  const guardrailPosts: Array<{ smp: TrackSample; side: -1 | 1 }> = [];
  for (let s = 0; s < totalLength; s += postSampleStep) {
    const smp = sampleAt(s);
    if (smp.surface === 'asphalt') {
      guardrailPosts.push({ smp, side: -1 }, { smp, side: 1 });
    }
  }
  if (guardrailPosts.length > 0) {
    const iPostGeo = trackGeo(res, new THREE.BoxGeometry(0.14, 1.05, 0.18));
    const iPostInst = new THREE.InstancedMesh(iPostGeo, darkSteelMat, guardrailPosts.length);
    const dummy = new THREE.Object3D();
    const basis = new THREE.Matrix4();
    guardrailPosts.forEach(({ smp, side }, i) => {
      dummy.position.copy(smp.pos)
        .addScaledVector(smp.right, side * (smp.width * 0.5 + 3.42))
        .addScaledVector(smp.up, 0.36);
      basis.makeBasis(smp.right, smp.up, smp.tangent.clone().negate());
      dummy.quaternion.setFromRotationMatrix(basis);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      iPostInst.setMatrixAt(i, dummy.matrix);
    });
    iPostInst.instanceMatrix.needsUpdate = true;
    group.add(iPostInst);
  }

  // 6) Reflective Road Studs (Cat's-Eyes) instanced cleanly
  const studStep = density < 0.7 ? 20 : 12;
  const amberStuds: THREE.Vector3[] = [];
  const whiteStuds: THREE.Vector3[] = [];
  const studUps: THREE.Vector3[] = [];
  const whiteStudUps: THREE.Vector3[] = [];
  for (let s = 40; s < totalLength - 60; s += studStep) {
    const smp = sampleAt(s);
    if (smp.surface === 'asphalt' || smp.surface === 'skyway') {
      amberStuds.push(smp.pos.clone().addScaledVector(smp.up, 0.035));
      studUps.push(smp.up);
      for (const side of [-1, 1]) {
        whiteStuds.push(smp.pos.clone().addScaledVector(smp.right, side * (smp.width * 0.45)).addScaledVector(smp.up, 0.035));
        whiteStudUps.push(smp.up);
      }
    }
  }
  const studGeo = trackGeo(res, new THREE.BoxGeometry(0.18, 0.06, 0.22));
  if (amberStuds.length > 0) {
    const amberMat = trackMat(res, new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xfbbf24,
      emissiveIntensity: 0.95,
      roughness: 0.2,
      metalness: 0.5
    }));
    const inst = new THREE.InstancedMesh(studGeo, amberMat, amberStuds.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < amberStuds.length; i++) {
      dummy.position.copy(amberStuds[i]);
      dummy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), studUps[i]);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }
  if (whiteStuds.length > 0) {
    const whiteMat = trackMat(res, new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: 0xbae6fd,
      emissiveIntensity: 0.75,
      roughness: 0.2,
      metalness: 0.5
    }));
    const inst = new THREE.InstancedMesh(studGeo, whiteMat, whiteStuds.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < whiteStuds.length; i++) {
      dummy.position.copy(whiteStuds[i]);
      dummy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), whiteStudUps[i]);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }

  // 7) Terrain & Caustic Coastal Ocean
  const evalTerrain = createTerrainHeightEvaluator(samples);
  const segX = density < 0.7 ? 64 : 92;
  const segZ = density < 0.7 ? 88 : 124;
  const terrainGeo = trackGeo(res, new THREE.PlaneGeometry(3800, 5000, segX, segZ));
  terrainGeo.rotateX(-Math.PI / 2);
  const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
  const tUv = terrainGeo.attributes.uv as THREE.BufferAttribute;
  const tColors = new Float32Array(posAttr.count * 3);

  const grassCol = new THREE.Color(def.terrainColor);
  const cliffCol = new THREE.Color(def.cliffColor).multiplyScalar(0.95);
  const sandCol = new THREE.Color(0xcab693);
  const dryCol = new THREE.Color(def.terrainColor).lerp(cliffCol, 0.55);
  const tempCol = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const zWorld = posAttr.getZ(i) - 1650;
    const { h, coastMask, roadDist } = evalTerrain(x, zWorld);
    posAttr.setY(i, h);
    tUv.setXY(i, x * 0.045, zWorld * 0.045);

    // Organic altitude & coastal sand/rock color blending
    if (h < -5.5 && coastMask > 0.2) {
      tempCol.copy(sandCol).multiplyScalar(0.88);
    } else if (h > 22) {
      tempCol.copy(grassCol).lerp(cliffCol, THREE.MathUtils.clamp((h - 22) / 36, 0, 0.92));
    } else if (roadDist < 24) {
      tempCol.copy(dryCol);
    } else {
      const m = fbm2D(x * 0.012, zWorld * 0.012, 3, 2207);
      tempCol.copy(grassCol).lerp(dryCol, m * 0.45);
    }
    tColors[i * 3] = tempCol.r;
    tColors[i * 3 + 1] = tempCol.g;
    tColors[i * 3 + 2] = tempCol.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(tColors, 3));
  terrainGeo.computeVertexNormals();

  const groundMat = trackMat(res, new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: dirtTex.map,
    normalMap: dirtTex.normalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: dirtTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.02
  }));
  applyVolumetricHaze(groundMat, quality.volumetricFog, def.fogColor, SUN_DIR_DEFAULT);

  const terrain = new THREE.Mesh(terrainGeo, groundMat);
  terrain.position.set(0, 0, -1650);
  terrain.receiveShadow = true;
  group.add(terrain);

  // Coastal Ocean with animated Voronoi water caustics
  const oceanHandle: CausticOceanHandle = createCausticOceanMaterial({
    waterColor: def.waterColor,
    sunDir: SUN_DIR_DEFAULT,
    enabled: quality.waterCaustics
  });
  trackMat(res, oceanHandle.material);
  if (oceanHandle.material.normalMap) {
    trackTex(res, oceanHandle.material.normalMap);
  }
  const oceanGeo = trackGeo(res, new THREE.PlaneGeometry(5400, 6200));
  oceanGeo.rotateX(-Math.PI / 2);
  const ocean = new THREE.Mesh(oceanGeo, oceanHandle.material);
  ocean.position.set(-450, -11.5, -2050);
  group.add(ocean);

  // 8) Concrete Viaduct Bridge Piers anchoring elevated skyway & approach ramps
  const pierCols: Array<{ x: number; z: number; topY: number; footY: number; rotY: number; spanW: number }> = [];
  for (let s = 1140; s < 2670; s += 56) {
    const smp = sampleAt(s);
    if (smp.isLoop || smp.surface === 'gap' || smp.surface === 'asphalt') continue;
    const { h: terrainY } = evalTerrain(smp.pos.x, smp.pos.z);
    const floorY = Math.min(terrainY - 2.0, -14.0);
    if (smp.pos.y - floorY > 5.0) {
      const rotY = Math.atan2(smp.right.z, -smp.right.x);
      pierCols.push({
        x: smp.pos.x,
        z: smp.pos.z,
        topY: smp.pos.y - 1.35,
        footY: floorY,
        rotY,
        spanW: smp.width * 0.92
      });
    }
  }
  if (pierCols.length > 0) {
    const capGeo = trackGeo(res, new THREE.BoxGeometry(1, 1.55, 2.8));
    const colGeo = trackGeo(res, new THREE.CylinderGeometry(1.15, 1.55, 1, 10));
    const footGeo = trackGeo(res, new THREE.BoxGeometry(3.8, 2.6, 3.8));

    const capInst = new THREE.InstancedMesh(capGeo, concreteMat, pierCols.length);
    const colInst = new THREE.InstancedMesh(colGeo, concreteMat, pierCols.length * 2);
    const footInst = new THREE.InstancedMesh(footGeo, concreteMat, pierCols.length * 2);
    const dummy = new THREE.Object3D();

    let cIdx = 0;
    for (let i = 0; i < pierCols.length; i++) {
      const pc = pierCols[i];
      const h = Math.max(4, pc.topY - pc.footY);
      const midY = pc.footY + h * 0.5;
      dummy.position.set(pc.x, pc.topY - 0.6, pc.z);
      dummy.rotation.set(0, -pc.rotY, 0);
      dummy.scale.set(pc.spanW, 1, 1);
      dummy.updateMatrix();
      capInst.setMatrixAt(i, dummy.matrix);

      const dx = Math.cos(pc.rotY) * (pc.spanW * 0.34);
      const dz = Math.sin(pc.rotY) * (pc.spanW * 0.34);
      for (const side of [-1, 1]) {
        dummy.position.set(pc.x + dx * side, midY, pc.z + dz * side);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, h, 1);
        dummy.updateMatrix();
        colInst.setMatrixAt(cIdx, dummy.matrix);

        dummy.position.set(pc.x + dx * side, Math.max(-13.5, pc.footY + 2.0), pc.z + dz * side);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        footInst.setMatrixAt(cIdx, dummy.matrix);
        cIdx++;
      }
    }
    capInst.receiveShadow = true;
    colInst.receiveShadow = true;
    colInst.castShadow = castShadow;
    capInst.instanceMatrix.needsUpdate = true;
    colInst.instanceMatrix.needsUpdate = true;
    footInst.instanceMatrix.needsUpdate = true;
    group.add(capInst, colInst, footInst);
  }

  // 9) Architectural Gantries, Start Paddock & Finish Timing Tower / Grandstands
  group.add(buildGantry(res, sampleAt(1088), 'STUNT RAMP', '#9a3412', 0x38bdf8, aluminumMat, darkSteelMat, castShadow));
  group.add(buildGantry(res, sampleAt(1368), 'APEX LOOP', '#0f172a', 0x22d3ee, aluminumMat, darkSteelMat, castShadow));
  group.add(buildGantry(res, sampleAt(1900), 'BOOST ZONE', '#0369a1', 0x22d3ee, aluminumMat, darkSteelMat, castShadow));
  group.add(buildGantry(res, sampleAt(2200), 'APEX', '#0f172a', 0x22d3ee, aluminumMat, darkSteelMat, castShadow));
  group.add(buildGantry(res, sampleAt(2490), 'MEGA JUMP', '#9a3412', 0xfacc15, aluminumMat, darkSteelMat, castShadow));
  const finishSample = sampleAt(FINISH_S);
  group.add(buildGantry(res, finishSample, 'FINISH', '#be185d', 0xf472b6, aluminumMat, darkSteelMat, castShadow));

  // Start paddock garages & grandstand (s = 0..80)
  const startPaddockSmp = sampleAt(42);
  group.add(buildPitPavilion(res, startPaddockSmp, 1, startPaddockSmp.width * 0.5 + 11.8, 54, concreteMat, darkSteelMat, aluminumMat, glassMat, castShadow));
  group.add(buildGrandstand(res, startPaddockSmp, -1, startPaddockSmp.width * 0.5 + 10.2, 48, concreteMat, darkSteelMat, aluminumMat, castShadow));

  // Finish timing tower & coastal grandstand (s = 3040..3140)
  const finTowerSmp = sampleAt(3082);
  group.add(buildTimingTower(res, finTowerSmp, 1, finTowerSmp.width * 0.5 + 11.5, concreteMat, darkSteelMat, aluminumMat, glassMat, castShadow));
  group.add(buildGrandstand(res, sampleAt(3076), -1, finTowerSmp.width * 0.5 + 10.6, 52, concreteMat, darkSteelMat, aluminumMat, castShadow));

  // 10) Roadside Street Lamps along start paddock & finish boulevard (skip under pavilion/tower canopies)
  const lampSites: Array<{ smp: TrackSample; side: -1 | 1 }> = [];
  for (let s = 10; s <= 118; s += 26) {
    const smp = sampleAt(s);
    if (s < 14 || s > 74) lampSites.push({ smp, side: 1 });
    lampSites.push({ smp, side: -1 });
  }
  for (let s = 2948; s <= 3180; s += 28) {
    const smp = sampleAt(s);
    if (s < 3052 || s > 3112) lampSites.push({ smp, side: 1 });
    lampSites.push({ smp, side: -1 });
  }
  if (lampSites.length > 0) {
    const lampPoleGeo = trackGeo(res, new THREE.CylinderGeometry(0.11, 0.16, 7.2, 7));
    const lampArmGeo = trackGeo(res, new THREE.BoxGeometry(2.6, 0.12, 0.14));
    const lampHeadGeo = trackGeo(res, new THREE.BoxGeometry(0.95, 0.14, 0.36));
    const lampEmissiveMat = trackMat(res, new THREE.MeshStandardMaterial({
      color: 0xfffbeb,
      emissive: 0xfde68a,
      emissiveIntensity: 1.25,
      roughness: 0.2
    }));

    const poles = new THREE.InstancedMesh(lampPoleGeo, darkSteelMat, lampSites.length);
    const arms = new THREE.InstancedMesh(lampArmGeo, darkSteelMat, lampSites.length);
    const heads = new THREE.InstancedMesh(lampHeadGeo, lampEmissiveMat, lampSites.length);
    const dummy = new THREE.Object3D();
    const basis = new THREE.Matrix4();

    lampSites.forEach(({ smp, side }, i) => {
      const baseX = smp.width * 0.5 + 4.15;
      basis.makeBasis(smp.right, smp.up, smp.tangent.clone().negate());
      dummy.quaternion.setFromRotationMatrix(basis);

      dummy.position.copy(smp.pos).addScaledVector(smp.right, side * baseX).addScaledVector(smp.up, 3.6);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poles.setMatrixAt(i, dummy.matrix);

      dummy.position.copy(smp.pos).addScaledVector(smp.right, side * (baseX - 1.25)).addScaledVector(smp.up, 7.15);
      dummy.updateMatrix();
      arms.setMatrixAt(i, dummy.matrix);

      dummy.position.copy(smp.pos).addScaledVector(smp.right, side * (baseX - 2.35)).addScaledVector(smp.up, 7.02);
      dummy.updateMatrix();
      heads.setMatrixAt(i, dummy.matrix);
    });
    poles.instanceMatrix.needsUpdate = true;
    arms.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    group.add(poles, arms, heads);
  }

  // 11) Chevron Curve Warning Signs (>>>) & Distance Boards (300M, 150M, FINISH)
  const chevronSites: Array<{ smp: TrackSample; side: -1 | 1 }> = [];
  for (let s = 120; s < 1040; s += 20) {
    const smp = sampleAt(s);
    if (Math.abs(smp.curvature) > CHEVRON_CURVATURE_THRESHOLD) {
      // Place chevrons on the OUTSIDE of the bend!
      const outside: -1 | 1 = smp.curvature > 0 ? -1 : 1;
      chevronSites.push({ smp, side: outside });
    }
  }
  if (chevronSites.length > 0) {
    const cPostGeo = trackGeo(res, new THREE.CylinderGeometry(0.06, 0.06, 1.85, 6));
    const cBoardGeo = trackGeo(res, new THREE.BoxGeometry(1.75, 0.88, 0.08));
    const cBoardMat = trackMat(res, new THREE.MeshStandardMaterial({
      map: chevronSignTex,
      roughness: 0.45,
      metalness: 0.15
    }));
    const cPosts = new THREE.InstancedMesh(cPostGeo, aluminumMat, chevronSites.length);
    const cBoards = new THREE.InstancedMesh(cBoardGeo, cBoardMat, chevronSites.length);
    const dummy = new THREE.Object3D();
    const basis = new THREE.Matrix4();

    chevronSites.forEach(({ smp, side }, i) => {
      const dist = smp.width * 0.5 + 3.95;
      dummy.position.copy(smp.pos).addScaledVector(smp.right, side * dist).addScaledVector(smp.up, 0.9);
      basis.makeBasis(smp.right, smp.up, smp.tangent.clone().negate());
      dummy.quaternion.setFromRotationMatrix(basis);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      cPosts.setMatrixAt(i, dummy.matrix);

      dummy.position.copy(smp.pos).addScaledVector(smp.right, side * dist).addScaledVector(smp.up, 1.65);
      // Orient arrows in bend direction (right turn => arrows point right +X; left => flipped)
      dummy.scale.set(side > 0 ? -1 : 1, 1, 1);
      dummy.updateMatrix();
      cBoards.setMatrixAt(i, dummy.matrix);
    });
    cPosts.instanceMatrix.needsUpdate = true;
    cBoards.instanceMatrix.needsUpdate = true;
    group.add(cPosts, cBoards);
  }

  // Distance boards (300M, 150M, FINISH)
  const addDistanceBoard = (s: number, label: string, bg: string, fg: string, side: -1 | 1) => {
    const smp = sampleAt(s);
    const bgGrp = new THREE.Group();
    const dist = smp.width * 0.5 + (smp.shoulderWidth > 0 ? 4.3 : 1.15);
    bgGrp.position.copy(smp.pos).addScaledVector(smp.right, side * dist);
    const basis = new THREE.Matrix4().makeBasis(smp.right, smp.up, smp.tangent.clone().negate());
    bgGrp.quaternion.setFromRotationMatrix(basis);

    const post = new THREE.Mesh(trackGeo(res, new THREE.CylinderGeometry(0.08, 0.08, 2.5, 6)), aluminumMat);
    post.position.y = 1.25;
    bgGrp.add(post);

    const tex = makeDistanceBoardTexture(res, label, bg, fg);
    const mat = trackMat(res, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4 }));
    const panel = new THREE.Mesh(trackGeo(res, new THREE.BoxGeometry(2.3, 1.15, 0.12)), mat);
    panel.position.y = 2.45;
    bgGrp.add(panel);
    group.add(bgGrp);
  };
  addDistanceBoard(780, '300M', '#0f172a', '#f8fafc', -1);
  addDistanceBoard(930, '150M', '#c2410c', '#ffffff', -1);
  addDistanceBoard(2190, '300M', '#0f172a', '#f8fafc', 1);
  addDistanceBoard(2340, '150M', '#c2410c', '#ffffff', 1);
  addDistanceBoard(2975, 'FINISH', '#be185d', '#f8fafc', 1);
  addDistanceBoard(2975, 'FINISH', '#be185d', '#f8fafc', -1);

  // 12) Stratified Layered Canyon Cliffs & Roadside Boulders
  const cliffMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: cliffTex.map,
    normalMap: cliffTex.normalMap,
    normalScale: new THREE.Vector2(0.58, 0.58),
    roughnessMap: cliffTex.roughnessMap,
    roughness: 1.0,
    aoMap: cliffTex.aoMap,
    aoMapIntensity: 0.65,
    metalness: 0.02,
    envMapIntensity: 0.28
  }));
  applyVolumetricHaze(cliffMat, quality.volumetricFog, def.fogColor, SUN_DIR_DEFAULT);

  const cliffGeoA = createStratifiedCliffGeometry(res, 1);
  const cliffGeoB = createStratifiedCliffGeometry(res, 2);
  const cliffCountTotal = Math.round(136 * density);
  const countA = Math.ceil(cliffCountTotal * 0.55);
  const countB = cliffCountTotal - countA;

  const cliffInstA = new THREE.InstancedMesh(cliffGeoA, cliffMat, Math.max(1, countA));
  const cliffInstB = new THREE.InstancedMesh(cliffGeoB, cliffMat, Math.max(1, countB));
  const dummy = new THREE.Object3D();

  const placeCliff = (inst: THREE.InstancedMesh, slot: number, idxGlobal: number) => {
    const t = idxGlobal / Math.max(1, cliffCountTotal);
    const sPos = t < 0.86 ? (t / 0.86) * 1120 : 2920 + ((t - 0.86) / 0.14) * 340;
    const smp = sampleAt(sPos);
    const side = idxGlobal % 2 === 0 ? 1 : -1;
    // Keep start paddock clear
    const minDist = sPos < 95 ? 42 : 29;
    const r1 = seededHash2D(idxGlobal, 1, 7703);
    const r2 = seededHash2D(idxGlobal, 2, 7717);
    const r3 = seededHash2D(idxGlobal, 3, 7723);
    const dist = minDist + r1 * 76;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const { h: terrY } = evalTerrain(p.x, p.z);
    dummy.position.set(p.x, Math.max(terrY - 4, smp.pos.y - 6), p.z);
    dummy.scale.set(16 + r2 * 26, 18 + r3 * 34, 16 + r1 * 24);
    dummy.rotation.set(0, r2 * Math.PI * 2, 0);
    dummy.updateMatrix();
    inst.setMatrixAt(slot, dummy.matrix);
  };

  for (let i = 0; i < countA; i++) placeCliff(cliffInstA, i, i);
  for (let i = 0; i < countB; i++) placeCliff(cliffInstB, i, countA + i);
  cliffInstA.receiveShadow = true;
  cliffInstB.receiveShadow = true;
  cliffInstA.instanceMatrix.needsUpdate = true;
  cliffInstB.instanceMatrix.needsUpdate = true;
  group.add(cliffInstA, cliffInstB);

  // Roadside boulders hugging shoulder verges
  const boulderGeo = createBoulderGeometry(res);
  const boulderCount = Math.round(92 * density);
  const boulderInst = new THREE.InstancedMesh(boulderGeo, cliffMat, Math.max(1, boulderCount));
  for (let i = 0; i < boulderCount; i++) {
    const r1 = seededHash2D(i, 1, 7841);
    const r2 = seededHash2D(i, 2, 7853);
    const r3 = seededHash2D(i, 3, 7867);
    const sPos = i < boulderCount * 0.8 ? 95 + r1 * 980 : 2930 + r1 * 340;
    const smp = sampleAt(sPos);
    const side = i % 2 === 0 ? 1 : -1;
    const dist = smp.width * 0.5 + 5.6 + r2 * 10;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const sc = 0.85 + r3 * 2.1;
    dummy.position.set(p.x, p.y - 0.1 + sc * 0.25, p.z);
    dummy.scale.set(sc * (0.9 + r1 * 0.5), sc * 0.78, sc * (0.85 + r2 * 0.5));
    dummy.rotation.set(r1 * 0.4, r2 * Math.PI * 2, r3 * 0.4);
    dummy.updateMatrix();
    boulderInst.setMatrixAt(i, dummy.matrix);
  }
  boulderInst.receiveShadow = true;
  boulderInst.instanceMatrix.needsUpdate = true;
  group.add(boulderInst);

  // 13) Multi-Tier Sculpted Pine Forest with Backlit Foliage SSS
  const trunkGeo = trackGeo(res, new THREE.CylinderGeometry(0.32, 0.62, 6.2, 7));
  const trunkMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: barkTex,
    roughness: 0.94,
    metalness: 0.01
  }));
  const crownGeo = createPineCrownGeometry(res);
  const leavesMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: trackId === 'red_rock_volcano' ? 0x3f5e36 : 0x2d5e37,
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.02
  }));
  applyFoliageSSS(leavesMat, quality.foliageSSS, 0xa7d96c);
  applyVolumetricHaze(leavesMat, quality.volumetricFog, def.fogColor, SUN_DIR_DEFAULT);

  const treeCount = Math.round(420 * density);
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, Math.max(1, treeCount));
  const leaves = new THREE.InstancedMesh(crownGeo, leavesMat, Math.max(1, treeCount));

  let placedTrees = 0;
  for (let i = 0; i < treeCount * 2 && placedTrees < treeCount; i++) {
    const r1 = seededHash2D(i, 1, 8009);
    const r2 = seededHash2D(i, 2, 8011);
    const r3 = seededHash2D(i, 3, 8017);
    const onCoast = placedTrees > treeCount * 0.74;
    const sPos = onCoast ? 2930 + r1 * 360 : 88 + r1 * 1020;
    const smp = sampleAt(sPos);
    const side = i % 2 === 0 ? 1 : -1;
    // Keep clear of paddock & coastal finish buildings
    const minDist = (sPos < 105 || (sPos > 3025 && sPos < 3145)) ? 32 : 16.8;
    const dist = minDist + r2 * 68;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const { h: terrY } = evalTerrain(p.x, p.z);
    if (terrY < -8.5) continue; // never plant pines underwater!

    const sc = 0.72 + r3 * 0.92;
    const yBase = Math.max(terrY - 0.35, smp.pos.y - 4.0);

    dummy.position.set(p.x, yBase + 2.8 * sc, p.z);
    dummy.scale.set(sc, sc, sc);
    dummy.rotation.set(0, r1 * Math.PI * 2, 0);
    dummy.updateMatrix();
    trunks.setMatrixAt(placedTrees, dummy.matrix);

    dummy.position.set(p.x, yBase, p.z);
    dummy.rotation.set((r2 - 0.5) * 0.05, r1 * Math.PI * 2, (r3 - 0.5) * 0.05);
    dummy.updateMatrix();
    leaves.setMatrixAt(placedTrees, dummy.matrix);
    placedTrees++;
  }
  trunks.count = placedTrees;
  leaves.count = placedTrees;
  leaves.castShadow = castShadow && quality.preset !== 'performance';
  leaves.receiveShadow = true;
  trunks.instanceMatrix.needsUpdate = true;
  leaves.instanceMatrix.needsUpdate = true;
  group.add(trunks, leaves);

  // 14) Smashable Roadside Wooden Posts ("Landscaping" skill!)
  const smashables: SmashableProp[] = [];
  const smashPostGeo = trackGeo(res, new THREE.CylinderGeometry(0.24, 0.28, 1.85, 8));
  const smashCapGeo = trackGeo(res, new THREE.CylinderGeometry(0.26, 0.26, 0.28, 8));
  const smashPostMat = trackMat(res, new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.82 }));
  const smashReflMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: 0xfbbf24,
    emissiveIntensity: 0.45,
    roughness: 0.35
  }));

  for (let s = 140; s < 1020; s += 56) {
    const smp = sampleAt(s);
    const side = Math.round(s / 56) % 2 === 0 ? 1 : -1;
    const d = side * (smp.width * 0.44);
    const postGrp = new THREE.Group();
    const body = new THREE.Mesh(smashPostGeo, smashPostMat);
    body.castShadow = castShadow;
    postGrp.add(body);
    const band = new THREE.Mesh(smashCapGeo, smashReflMat);
    band.position.y = 0.52;
    postGrp.add(band);

    postGrp.position.copy(smp.pos).addScaledVector(smp.right, d).addScaledVector(smp.up, 0.92);
    group.add(postGrp);
    smashables.push({
      mesh: postGrp,
      s,
      d,
      smashed: false,
      vel: new THREE.Vector3(),
      rotVel: new THREE.Vector3()
    });
  }

  // 15) Twin Striped Hot Air Balloons framing the final mega jump (backlit SSS fabric!)
  const balloons: Array<{ group: THREE.Group; baseY: number; phase: number }> = [];
  const lathePts: THREE.Vector2[] = [];
  const profileSteps = 18;
  for (let i = 0; i <= profileSteps; i++) {
    const t = i / profileSteps; // 0 throat .. 1 crown
    let rad = 0;
    let y = (t - 0.5) * 44;
    if (t < 0.14) {
      rad = 4.6 + t * 28;
    } else if (t < 0.72) {
      const k = (t - 0.14) / 0.58;
      rad = 8.5 + Math.sin(k * Math.PI * 0.72) * 11.2;
    } else {
      const k = (t - 0.72) / 0.28;
      rad = Math.max(0.2, Math.cos(k * Math.PI * 0.5) * 18.8);
    }
    lathePts.push(new THREE.Vector2(rad, y));
  }
  const envGeo = trackGeo(res, new THREE.LatheGeometry(lathePts, 28));
  const envMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: balloonTex,
    roughness: 0.72,
    metalness: 0.04,
    side: THREE.DoubleSide
  }));
  applyFoliageSSS(envMat, quality.foliageSSS, 0xffd6a5);

  const basketMat = trackMat(res, new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.92 }));
  const ropeMat = trackMat(res, new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.7, metalness: 0.3 }));
  const burnerMat = trackMat(res, new THREE.MeshBasicMaterial({ color: 0xfb923c }));

  const launchSample = sampleAt(2730);
  const ropeGeo = trackGeo(res, new THREE.CylinderGeometry(0.14, 0.14, 9.2, 5));
  const basketGeo = trackGeo(res, new THREE.BoxGeometry(5.0, 4.0, 5.0));
  const burnerGeo = trackGeo(res, new THREE.SphereGeometry(1.6, 10, 8));

  const burnerGlows: THREE.Mesh[] = [];
  for (let idx = 0; idx < 2; idx++) {
    const side = idx === 0 ? -1 : 1;
    const bg = new THREE.Group();
    const env = new THREE.Mesh(envGeo, envMat);
    bg.add(env);

    const basket = new THREE.Mesh(basketGeo, basketMat);
    basket.position.y = -30.5;
    bg.add(basket);

    for (const rx of [-1, 1]) {
      for (const rz of [-1, 1]) {
        const rope = new THREE.Mesh(ropeGeo, ropeMat);
        rope.position.set(rx * 2.1, -24.8, rz * 2.1);
        rope.rotation.z = rx * -0.18;
        rope.rotation.x = rz * 0.18;
        bg.add(rope);
      }
    }

    const flame = new THREE.Mesh(burnerGeo, burnerMat);
    flame.position.y = -21.8;
    bg.add(flame);
    burnerGlows.push(flame);

    const bp = launchSample.pos.clone().addScaledVector(launchSample.right, side * 27);
    const baseY = bp.y + 10;
    bg.position.set(bp.x, baseY, bp.z);
    group.add(bg);
    balloons.push({ group: bg, baseY, phase: idx * 1.9 });
  }

  // 16) Rising Soft Pink Smoke Flares flanking FINISH line (crossed soft alpha plumes)
  const smokeParticles: Array<{ mesh: THREE.Mesh; basePos: THREE.Vector3; phase: number; speed: number }> = [];
  const pPlane1 = new THREE.PlaneGeometry(5.4, 5.4);
  const pPlane2 = new THREE.PlaneGeometry(5.4, 5.4);
  pPlane2.rotateY(Math.PI / 2);
  const pPlane3 = new THREE.PlaneGeometry(5.2, 5.2);
  pPlane3.rotateX(Math.PI / 2);
  const puffGeo = trackGeo(res, mergeSimpleGeometries([pPlane1, pPlane2, pPlane3]));
  pPlane1.dispose();
  pPlane2.dispose();
  pPlane3.dispose();

  const canisterGeo = trackGeo(res, new THREE.CylinderGeometry(0.45, 0.52, 1.35, 10));
  const canisterMat = trackMat(res, new THREE.MeshStandardMaterial({ color: 0xdb2777, roughness: 0.45, metalness: 0.3 }));
  const tipGeo = trackGeo(res, new THREE.SphereGeometry(0.32, 8, 8));
  const tipMat = trackMat(res, new THREE.MeshBasicMaterial({ color: 0xf472b6 }));

  const puffCountPerSide = density < 0.7 ? 12 : 18;
  for (const side of [-1, 1]) {
    const flarePos = finishSample.pos.clone().addScaledVector(finishSample.right, side * 12.2);
    const canister = new THREE.Mesh(canisterGeo, canisterMat);
    canister.position.set(flarePos.x, flarePos.y + 0.68, flarePos.z);
    group.add(canister);

    const tip = new THREE.Mesh(tipGeo, tipMat);
    tip.position.set(flarePos.x, flarePos.y + 1.4, flarePos.z);
    group.add(tip);

    for (let i = 0; i < puffCountPerSide; i++) {
      const pMat = trackMat(res, new THREE.MeshBasicMaterial({
        map: smokeTex,
        color: 0xf472b6,
        transparent: true,
        opacity: 0.58,
        depthWrite: false,
        side: THREE.DoubleSide
      }));
      const puff = new THREE.Mesh(puffGeo, pMat);
      group.add(puff);
      smokeParticles.push({
        mesh: puff,
        basePos: flarePos.clone(),
        phase: i / puffCountPerSide,
        speed: 0.32 + seededHash2D(i, side + 2, 9521) * 0.14
      });
    }
  }

  // Animated update hook (balloons, pink flares, ocean caustics, boost pads, smashables)
  const updateDecor = (time: number, dt: number) => {
    oceanHandle.update(time);
    boostChevTex.offset.y = -(time * 1.45) % 1;

    for (let i = 0; i < balloons.length; i++) {
      const b = balloons[i];
      b.group.position.y = b.baseY + Math.sin(time * 0.7 + b.phase) * 3.8;
      b.group.rotation.y = time * 0.08 + b.phase;
      const burner = burnerGlows[i];
      if (burner) {
        const pulse = 0.8 + Math.max(0, Math.sin(time * 3.2 + b.phase * 2.1)) * 0.7;
        burner.scale.setScalar(pulse);
      }
    }

    for (const p of smokeParticles) {
      const t = (p.phase + time * p.speed) % 1;
      const spread = 0.75 + t * 2.85;
      p.mesh.position.set(
        p.basePos.x + Math.sin(time * 1.4 + p.phase * 12) * t * 3.8 + t * 2.4,
        p.basePos.y + 1.4 + t * 27,
        p.basePos.z + Math.cos(time * 1.1 + p.phase * 9) * t * 2.6
      );
      p.mesh.rotation.y = time * 0.4 + p.phase * 6.28;
      p.mesh.scale.setScalar(spread);
      const m = p.mesh.material as THREE.MeshBasicMaterial;
      m.opacity = Math.sin(t * Math.PI) * 0.62;
    }

    for (const sp of smashables) {
      if (sp.smashed) {
        sp.mesh.position.addScaledVector(sp.vel, dt);
        sp.vel.y -= 24 * dt;
        sp.mesh.rotation.x += sp.rotVel.x * dt;
        sp.mesh.rotation.z += sp.rotVel.z * dt;
      }
    }
  };

  // Prime first frame positions for smoke plumes & ocean
  updateDecor(0.01, 0);

  const dispose = () => {
    for (const geo of res.geometries) geo.dispose();
    for (const mat of res.materials) mat.dispose();
    for (const tex of res.textures) tex.dispose();
  };

  return {
    id: trackId,
    group,
    totalLength,
    samples,
    sampleAt,
    queryTrack,
    smashables,
    smokeParticles,
    balloons,
    updateDecor,
    dispose
  };
}
