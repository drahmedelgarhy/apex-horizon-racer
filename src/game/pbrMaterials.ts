import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { QualityConfig } from './quality';

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export interface PBRTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  aoMap?: THREE.CanvasTexture;
}

export type AsphaltVariant = 'road' | 'paddock' | 'wet' | 'skyway';

export interface DaytimeEnvOptions {
  skyTop: number;
  skyHorizon: number;
  groundColor: number;
  sunColor?: number;
  sunDir?: THREE.Vector3;
  size?: number;
}

export interface CausticOceanOptions {
  waterColor: number;
  sunDir?: THREE.Vector3;
  enabled: boolean;
}

export interface CausticOceanHandle {
  material: THREE.MeshStandardMaterial;
  update: (time: number) => void;
}

export interface AtmosphereOptions {
  skyTop: number;
  skyHorizon: number;
  fogColor: number;
  sunPos: THREE.Vector3;
  quality: QualityConfig;
}

export interface AtmosphereHandle {
  skyGroup: THREE.Group;
  update: (camPos: THREE.Vector3, time: number) => void;
}

export interface PostPipelineHandle {
  render: () => void;
  resize: (w: number, h: number) => void;
  setQuality: (q: QualityConfig) => void;
  dispose: () => void;
}

// ---------------------------------------------------------------------------
// Internal Color & Math Helpers
// ---------------------------------------------------------------------------

type RGB = [number, number, number];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hexToRgbBytes(input: string | number): RGB {
  if (typeof input === 'number') {
    const n = input & 0xffffff;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const clean = input.trim().replace('#', '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return [Number.isNaN(r) ? 128 : r, Number.isNaN(g) ? 128 : g, Number.isNaN(b) ? 128 : b];
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return [Number.isNaN(r) ? 128 : r, Number.isNaN(g) ? 128 : g, Number.isNaN(b) ? 128 : b];
  }
  const c = new THREE.Color(input);
  return [
    clampByte(Math.round(c.r * 255)),
    clampByte(Math.round(c.g * 255)),
    clampByte(Math.round(c.b * 255))
  ];
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function writePixel(data: Uint8ClampedArray, idx: number, r: number, g: number, b: number, a = 255): void {
  data[idx] = clampByte(Math.round(r));
  data[idx + 1] = clampByte(Math.round(g));
  data[idx + 2] = clampByte(Math.round(b));
  data[idx + 3] = clampByte(Math.round(a));
}

function createCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for procedural PBR texture generation.');
  }
  return { canvas, ctx };
}

function makeCanvasTexture(
  canvas: HTMLCanvasElement,
  isSRGB: boolean,
  wrapMode: THREE.Wrapping = THREE.RepeatWrapping,
  anisotropy = 8
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = wrapMode;
  tex.wrapT = wrapMode;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function makeGrayscaleTextureFromField(
  field: Float32Array,
  size: number,
  wrapMode: THREE.Wrapping = THREE.RepeatWrapping,
  anisotropy = 8,
  channel = 0
): THREE.CanvasTexture {
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const count = size * size;
  for (let i = 0; i < count; i++) {
    const v = clampByte(Math.round(field[i] * 255));
    const idx = i * 4;
    data[idx] = v;
    data[idx + 1] = v;
    data[idx + 2] = v;
    data[idx + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = makeCanvasTexture(canvas, false, wrapMode, anisotropy);
  tex.channel = channel;
  return tex;
}

// ---------------------------------------------------------------------------
// 1. Procedural Deterministic Noise (2D Value, Tileable Value & FBM)
// ---------------------------------------------------------------------------

/** Deterministic 2D integer hash returning [0, 1]. */
export function seededHash2D(ix: number, iy: number, seed = 1337): number {
  let n = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  n = n ^ (n >>> 16);
  return (n >>> 0) / 4294967295;
}

/** Smooth 2D value noise returning [0, 1]. */
export function valueNoise2D(x: number, y: number, seed = 1337): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = seededHash2D(ix, iy, seed);
  const b = seededHash2D(ix + 1, iy, seed);
  const c = seededHash2D(ix, iy + 1, seed);
  const d = seededHash2D(ix + 1, iy + 1, seed);

  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

/** Periodically tileable 2D value noise over integer periods (periodX, periodY). */
export function tileableNoise2D(
  x: number,
  y: number,
  periodX: number,
  periodY = periodX,
  seed = 1337
): number {
  const px = Math.max(1, Math.round(periodX));
  const py = Math.max(1, Math.round(periodY));
  const ix0 = Math.floor(x);
  const iy0 = Math.floor(y);
  const fx = x - ix0;
  const fy = y - iy0;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const x0 = ((ix0 % px) + px) % px;
  const y0 = ((iy0 % py) + py) % py;
  const x1 = (x0 + 1) % px;
  const y1 = (y0 + 1) % py;

  const a = seededHash2D(x0, y0, seed);
  const b = seededHash2D(x1, y0, seed);
  const c = seededHash2D(x0, y1, seed);
  const d = seededHash2D(x1, y1, seed);

  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

/** Multi-octave fractional Brownian motion (FBM) returning [0, 1]. */
export function fbm2D(x: number, y: number, octaves = 4, seed = 1337): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2D(x * freq, y * freq, seed + i * 97) * amp;
    norm += amp;
    freq *= 2;
    amp *= 0.5;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Seamlessly tileable multi-octave FBM over normalized UV coordinates u, v in [0, 1]. */
export function tileableFbm2D(
  u: number,
  v: number,
  basePeriod: number,
  octaves = 4,
  seed = 1337
): number {
  let sum = 0;
  let amp = 0.5;
  let period = Math.max(1, Math.round(basePeriod));
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += tileableNoise2D(u * period, v * period, period, period, seed + i * 131) * amp;
    norm += amp;
    period *= 2;
    amp *= 0.5;
  }
  return norm > 0 ? sum / norm : 0;
}

function tileableVoronoi2D(
  u: number,
  v: number,
  cells: number,
  seed = 2027
): { f1: number; f2: number; cellId: number } {
  const n = Math.max(1, Math.round(cells));
  const gx = u * n;
  const gy = v * n;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;

  let md1 = 9;
  let md2 = 9;
  let cellId = 0;

  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = (((ix + ox) % n) + n) % n;
      const cy = (((iy + oy) % n) + n) % n;
      const rx = seededHash2D(cx, cy, seed);
      const ry = seededHash2D(cx, cy, seed + 57);
      const px = ox + 0.14 + rx * 0.72 - fx;
      const py = oy + 0.14 + ry * 0.72 - fy;
      const d = Math.hypot(px, py);
      if (d < md1) {
        md2 = md1;
        md1 = d;
        cellId = seededHash2D(cx, cy, seed + 193);
      } else if (d < md2) {
        md2 = d;
      }
    }
  }
  return { f1: md1, f2: md2, cellId };
}

// ---------------------------------------------------------------------------
// 2. Normal Mapping (3x3 Sobel Heightfield -> Tangent-Space CanvasTexture)
// ---------------------------------------------------------------------------

/**
 * Converts a scalar heightfield (size x size) into a seamless OpenGL tangent-space
 * normal map using a 3x3 Sobel operator. Output uses linear color space (`NoColorSpace`).
 */
export function createNormalMapFromHeight(
  heights: Float32Array,
  size: number,
  strength: number
): THREE.CanvasTexture {
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const sample = (x: number, y: number): number => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heights[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      // Sobel gradients in image space (canvas Y down, GL UV V up)
      const dX = tr + 2 * r + br - (tl + 2 * l + bl);
      const dY = bl + 2 * b + br - (tl + 2 * t + tr);

      let nx = -dX * strength;
      let ny = dY * strength;
      let nz = 1.0;
      const invLen = 1.0 / Math.max(1e-6, Math.hypot(nx, ny, nz));
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(Math.round((nx * 0.5 + 0.5) * 255));
      data[idx + 1] = clampByte(Math.round((ny * 0.5 + 0.5) * 255));
      data[idx + 2] = clampByte(Math.round((nz * 0.5 + 0.5) * 255));
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return makeCanvasTexture(canvas, false, THREE.RepeatWrapping, 8);
}

// ---------------------------------------------------------------------------
// Internal Composable onBeforeCompile Chaining Helper
// ---------------------------------------------------------------------------

type ShaderPatchFn = (shader: THREE.WebGLProgramParametersWithUniforms) => void;

interface ApexShaderUserData {
  __apexShaderKeys?: string[];
  __apexShaderPatches?: Map<string, ShaderPatchFn>;
  __apexShaderBaseCompile?: (
    shader: THREE.WebGLProgramParametersWithUniforms,
    renderer: THREE.WebGLRenderer
  ) => void;
  __apexShaderBaseKey?: () => string;
  __apexShaderInstalled?: boolean;
  __apexSssUniforms?: {
    uApexSssTint: { value: THREE.Color };
    uApexSssStrength: { value: number };
  };
  __apexFresnelUniforms?: {
    uApexFresnelColor: { value: THREE.Color };
    uApexFresnelIntensity: { value: number };
  };
  __apexHazeUniforms?: {
    uApexHazeColor: { value: THREE.Color };
    uApexHazeSunDir: { value: THREE.Vector3 };
    uApexHazeStrength: { value: number };
  };
}

function chainMaterialShader(mat: THREE.Material, key: string, patch: ShaderPatchFn): void {
  const ud = mat.userData as ApexShaderUserData;
  if (!ud.__apexShaderKeys) ud.__apexShaderKeys = [];
  if (!ud.__apexShaderPatches) ud.__apexShaderPatches = new Map<string, ShaderPatchFn>();

  if (ud.__apexShaderPatches.has(key)) return;
  ud.__apexShaderKeys.push(key);
  ud.__apexShaderPatches.set(key, patch);

  if (!ud.__apexShaderInstalled) {
    ud.__apexShaderInstalled = true;
    const prevCompile = mat.onBeforeCompile;
    const prevKey = mat.customProgramCacheKey;
    ud.__apexShaderBaseCompile = prevCompile.bind(mat);
    ud.__apexShaderBaseKey = prevKey.bind(mat);

    mat.customProgramCacheKey = () => {
      const base = ud.__apexShaderBaseKey ? ud.__apexShaderBaseKey() : '';
      const keys = ud.__apexShaderKeys ? ud.__apexShaderKeys.join('|') : '';
      return base ? `${base}|${keys}` : keys;
    };

    mat.onBeforeCompile = (shader, renderer) => {
      if (ud.__apexShaderBaseCompile) {
        ud.__apexShaderBaseCompile(shader, renderer);
      }
      if (ud.__apexShaderPatches) {
        for (const fn of ud.__apexShaderPatches.values()) {
          fn(shader);
        }
      }
    };
  }
  mat.needsUpdate = true;
}

function injectWorldPosVarying(shader: THREE.WebGLProgramParametersWithUniforms, varyingName: string): void {
  if (shader.vertexShader.includes(`varying vec3 ${varyingName};`)) return;
  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      `#include <common>\nvarying vec3 ${varyingName};`
    )
    .replace(
      '#include <worldpos_vertex>',
      `#include <worldpos_vertex>
vec4 _wp_${varyingName} = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  _wp_${varyingName} = batchingMatrix * _wp_${varyingName};
#endif
#ifdef USE_INSTANCING
  _wp_${varyingName} = instanceMatrix * _wp_${varyingName};
#endif
_wp_${varyingName} = modelMatrix * _wp_${varyingName};
${varyingName} = _wp_${varyingName}.xyz;`
    );
}

// ---------------------------------------------------------------------------
// 3 & 4. Cached Procedural PBR Texture Sets
// ---------------------------------------------------------------------------

const asphaltCache = new Map<AsphaltVariant, PBRTextureSet>();
const rampCache = new Map<number, PBRTextureSet>();
const tireCache = new Map<string, PBRTextureSet>();
const cliffCache = new Map<number, PBRTextureSet>();
let carbonCache: PBRTextureSet | null = null;
let brushedMetalCache: PBRTextureSet | null = null;
let brakeRotorCache: PBRTextureSet | null = null;
let dirtShoulderCache: PBRTextureSet | null = null;
let contactAOCache: THREE.CanvasTexture | null = null;
let waterNormalCache: THREE.CanvasTexture | null = null;

/**
 * Cached procedural asphalt PBR texture set (`road`, `paddock`, `wet`, or `skyway`).
 * Pair with `roughness: 1.0` on `MeshStandardMaterial` for physically calibrated response.
 */
export function getAsphaltTextures(variant: AsphaltVariant = 'road'): PBRTextureSet {
  const cached = asphaltCache.get(variant);
  if (cached) return cached;

  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);
  const roughField = new Float32Array(size * size);
  const aoField = new Float32Array(size * size);

  const seedOffset =
    variant === 'road' ? 101 : variant === 'paddock' ? 307 : variant === 'wet' ? 509 : 719;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      // Multi-octave stone aggregate + macro tonal breakup
      const macro = tileableFbm2D(u, v, 4, 4, seedOffset);
      const mid = tileableFbm2D(u, v, 16, 3, seedOffset + 41);
      const fine = seededHash2D(x, y, seedOffset + 99);
      const pebble = tileableNoise2D(u * 64, v * 64, 64, 64, seedOffset + 173);
      const sparkle = seededHash2D(x, y, seedOffset + 251) > 0.985 ? 1.0 : 0.0;

      let baseR = 46;
      let baseG = 50;
      let baseB = 57;
      let h = mid * 0.14 + pebble * 0.50 + fine * 0.36;
      let rough = 0.84 + (1 - pebble) * 0.08 + (fine - 0.5) * 0.05;
      let ao = 0.88 + mid * 0.10;

      // Aggregate contrast
      const stoneVar = (pebble - 0.5) * 20 + (fine - 0.5) * 14 + (macro - 0.5) * 14;
      // Subtle crack / tar repair seam
      const crackNoise = tileableFbm2D(u * 1.0 + 0.13, v * 2.0, 6, 3, seedOffset + 313);
      const crackMask = smoothstep(0.492, 0.5, crackNoise) * (1 - smoothstep(0.5, 0.508, crackNoise));

      if (variant === 'road') {
        baseR = 48 + stoneVar;
        baseG = 52 + stoneVar;
        baseB = 59 + stoneVar;

        // Slight quartz/mineral glint flecks
        if (sparkle > 0) {
          baseR += 20;
          baseG += 21;
          baseB += 24;
          rough -= 0.07;
        }

        // Longitudinal rubberized tire-wear tracks in both lanes
        const trackCenters = [0.22, 0.35, 0.65, 0.78];
        let tireWear = 0;
        for (const tc of trackCenters) {
          const d = Math.abs(u - tc);
          tireWear = Math.max(tireWear, 1 - smoothstep(0.015, 0.075, d));
        }
        tireWear *= 0.65 + 0.35 * macro;
        baseR = lerp(baseR, baseR * 0.80, tireWear);
        baseG = lerp(baseG, baseG * 0.80, tireWear);
        baseB = lerp(baseB, baseB * 0.82, tireWear);
        rough = lerp(rough, 0.74, tireWear);
        h = lerp(h, h * 0.82, tireWear * 0.5);

        // Sealed crack seams (slightly glossy dark bitumen)
        if (crackMask > 0.01) {
          baseR = lerp(baseR, 28, crackMask * 0.65);
          baseG = lerp(baseG, 30, crackMask * 0.65);
          baseB = lerp(baseB, 34, crackMask * 0.65);
          rough = lerp(rough, 0.62, crackMask * 0.55);
          h -= crackMask * 0.12;
          ao -= crackMask * 0.20;
        }

        // Subtle weathering noise on painted lane lines
        const paintWear = 0.8 + 0.2 * smoothstep(0.25, 0.75, pebble);

        // Outer crisp white edge lines
        const edgeDist = Math.min(Math.abs(u - 0.055), Math.abs(u - 0.945));
        const edgeMask = (1 - smoothstep(0.010, 0.015, edgeDist)) * paintWear;
        if (edgeMask > 0) {
          baseR = lerp(baseR, 224, edgeMask);
          baseG = lerp(baseG, 228, edgeMask);
          baseB = lerp(baseB, 234, edgeMask);
          rough = lerp(rough, 0.58, edgeMask);
          h += edgeMask * 0.05;
        }

        // Dashed amber/white center divider
        const centerDist = Math.abs(u - 0.5);
        const inDash = v < 0.36 || (v > 0.5 && v < 0.86);
        const centerMask = inDash ? (1 - smoothstep(0.008, 0.012, centerDist)) * paintWear : 0;
        if (centerMask > 0) {
          baseR = lerp(baseR, 235, centerMask);
          baseG = lerp(baseG, 188, centerMask);
          baseB = lerp(baseB, 72, centerMask);
          rough = lerp(rough, 0.56, centerMask);
          h += centerMask * 0.04;
        }
      } else if (variant === 'paddock') {
        baseR = 39 + stoneVar * 0.65;
        baseG = 44 + stoneVar * 0.65;
        baseB = 52 + stoneVar * 0.7;
        h = mid * 0.34 + pebble * 0.28 + fine * 0.2;
        rough = 0.58 + (1 - macro) * 0.14 + (pebble - 0.5) * 0.06;

        // Clean architectural concrete-tarmac slab expansion seams
        const seamU = Math.min(u, 1 - u, Math.abs(u - 0.5));
        const seamV = Math.min(v, 1 - v, Math.abs(v - 0.5));
        const seam = Math.max(
          1 - smoothstep(0.0025, 0.006, seamU),
          1 - smoothstep(0.0025, 0.006, seamV)
        );
        if (seam > 0) {
          baseR = lerp(baseR, 22, seam * 0.8);
          baseG = lerp(baseG, 25, seam * 0.8);
          baseB = lerp(baseB, 30, seam * 0.8);
          h -= seam * 0.45;
          rough = lerp(rough, 0.78, seam);
          ao -= seam * 0.45;
        }
      } else if (variant === 'wet') {
        baseR = 32 + stoneVar * 0.75;
        baseG = 36 + stoneVar * 0.75;
        baseB = 43 + stoneVar * 0.8;
        rough = 0.64 + (1 - mid) * 0.14;

        // Organic FBM puddle mask for mirror-like rain reflections
        const puddleRaw = tileableFbm2D(u, v, 3, 4, seedOffset + 601);
        const dampMask = smoothstep(0.36, 0.52, puddleRaw);
        const puddleMask = smoothstep(0.50, 0.60, puddleRaw);

        // Damp porous asphalt darkens significantly
        baseR = lerp(baseR, baseR * 0.72, dampMask);
        baseG = lerp(baseG, baseG * 0.74, dampMask);
        baseB = lerp(baseB, baseB * 0.78, dampMask);
        rough = lerp(rough, 0.34, dampMask);

        // Standing puddles flatten micro-normal heightfield & drop roughness near mirror
        baseR = lerp(baseR, 18, puddleMask * 0.65);
        baseG = lerp(baseG, 22, puddleMask * 0.65);
        baseB = lerp(baseB, 28, puddleMask * 0.65);
        h = lerp(h, 0.52, puddleMask * 0.94);
        rough = lerp(rough, 0.07 + 0.04 * fine, puddleMask);
        ao = lerp(ao, 0.96, puddleMask);

        // Subtle rain-darkened edge stripes
        const edgeDist = Math.min(Math.abs(u - 0.055), Math.abs(u - 0.945));
        const edgeMask = (1 - smoothstep(0.010, 0.015, edgeDist)) * (1 - puddleMask * 0.35);
        if (edgeMask > 0) {
          baseR = lerp(baseR, 198, edgeMask * 0.85);
          baseG = lerp(baseG, 206, edgeMask * 0.85);
          baseB = lerp(baseB, 218, edgeMask * 0.85);
          rough = lerp(rough, lerp(0.45, 0.14, puddleMask), edgeMask);
        }
      } else {
        // 'skyway' architectural elevated polymer/concrete highway deck
        baseR = 64 + stoneVar * 0.62;
        baseG = 71 + stoneVar * 0.62;
        baseB = 82 + stoneVar * 0.68;

        // Micro-tined longitudinal traction grooves
        const tine = Math.sin(u * Math.PI * 192) * 0.5 + 0.5;
        h = mid * 0.3 + pebble * 0.22 + tine * 0.26;
        rough = 0.68 + (1 - tine) * 0.12 + (macro - 0.5) * 0.08;

        // Transverse steel-plate expansion joints
        const jointV = Math.min(v, 1 - v, Math.abs(v - 0.5));
        const jointMask = 1 - smoothstep(0.005, 0.012, jointV);
        if (jointMask > 0) {
          baseR = lerp(baseR, 38, jointMask * 0.8);
          baseG = lerp(baseG, 42, jointMask * 0.8);
          baseB = lerp(baseB, 49, jointMask * 0.8);
          rough = lerp(rough, 0.38, jointMask);
          h -= jointMask * 0.52;
          ao -= jointMask * 0.5;
        }

        // Clean high-visibility skyway edge lanes + crisp center dashes
        const edgeDist = Math.min(Math.abs(u - 0.05), Math.abs(u - 0.95));
        const edgeMask = 1 - smoothstep(0.011, 0.016, edgeDist);
        if (edgeMask > 0) {
          baseR = lerp(baseR, 232, edgeMask);
          baseG = lerp(baseG, 237, edgeMask);
          baseB = lerp(baseB, 245, edgeMask);
          rough = lerp(rough, 0.52, edgeMask);
        }
        const centerDist = Math.abs(u - 0.5);
        const inDash = (v > 0.08 && v < 0.40) || (v > 0.58 && v < 0.90);
        const centerMask = inDash ? 1 - smoothstep(0.007, 0.011, centerDist) : 0;
        if (centerMask > 0) {
          baseR = lerp(baseR, 241, centerMask);
          baseG = lerp(baseG, 245, centerMask);
          baseB = lerp(baseB, 249, centerMask);
          rough = lerp(rough, 0.5, centerMask);
        }
      }

      writePixel(data, idx, baseR, baseG, baseB, 255);
      heights[i] = h;
      roughField[i] = clamp01(rough);
      aoField[i] = clamp01(ao);
    }
  }

  ctx.putImageData(img, 0, 0);
  const normalStrength = variant === 'wet' ? 1.0 : variant === 'skyway' ? 1.15 : 1.25;
  const set: PBRTextureSet = {
    map: makeCanvasTexture(canvas, true, THREE.RepeatWrapping, 8),
    normalMap: createNormalMapFromHeight(heights, size, normalStrength),
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.RepeatWrapping, 8),
    aoMap: makeGrayscaleTextureFromField(aoField, size, THREE.RepeatWrapping, 8, 0)
  };
  asphaltCache.set(variant, set);
  return set;
}

/**
 * Cached grooved motorsport stunt ramp PBR texture set with launch chevrons & tire scuffs.
 */
export function getOrangeRampTextures(accentHex: number): PBRTextureSet {
  const key = accentHex & 0xffffff;
  const cached = rampCache.get(key);
  if (cached) return cached;

  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);
  const roughField = new Float32Array(size * size);
  const aoField = new Float32Array(size * size);
  const baseRgb = hexToRgbBytes(key);
  const stripeRgb: RGB = [248, 244, 232];
  const bareSteel: RGB = [155, 162, 172];

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      // Transverse anti-slip traction ribs
      const ribWave = Math.sin(v * Math.PI * 32);
      const ribHeight = smoothstep(-0.35, 0.45, ribWave);
      const grain = tileableFbm2D(u, v, 8, 3, 911);
      const wear = tileableFbm2D(u, v, 16, 2, 977);

      // Subtle launch chevron graphics pointing toward +V
      const chevU = Math.abs(u - 0.5) * 2.0;
      const chevPhase = (v * 2.0 + chevU * 0.85) % 1.0;
      const chevronMask =
        chevU < 0.72 ? (1 - smoothstep(0.11, 0.14, Math.abs(chevPhase - 0.5))) : 0;

      // Edge hazard frame bars
      const sideStripe = 1 - smoothstep(0.055, 0.07, Math.min(u, 1 - u));

      // Rubber tire launch scuffs in two parallel tracks
      const scuffL = 1 - smoothstep(0.04, 0.14, Math.abs(u - 0.28));
      const scuffR = 1 - smoothstep(0.04, 0.14, Math.abs(u - 0.72));
      const scuff = Math.max(scuffL, scuffR) * (0.45 + 0.55 * grain) * 0.45;

      let rgb: RGB = [
        baseRgb[0] * (0.86 + ribHeight * 0.18 + (grain - 0.5) * 0.1),
        baseRgb[1] * (0.86 + ribHeight * 0.18 + (grain - 0.5) * 0.1),
        baseRgb[2] * (0.86 + ribHeight * 0.18 + (grain - 0.5) * 0.1)
      ];
      let rough = 0.46 + (1 - ribHeight) * 0.16 + (wear - 0.5) * 0.08;

      if (chevronMask > 0.01) {
        rgb = mixRgb(rgb, stripeRgb, chevronMask * 0.82);
        rough = lerp(rough, 0.4, chevronMask * 0.5);
      }
      if (sideStripe > 0.01) {
        const hatch = ((x + y) >> 4) & 1;
        const sideCol: RGB = hatch ? [28, 30, 35] : stripeRgb;
        rgb = mixRgb(rgb, sideCol, sideStripe * 0.9);
        rough = lerp(rough, hatch ? 0.65 : 0.42, sideStripe);
      }

      // Chipped bare steel micro-wear along rib crests
      const chip = ribHeight > 0.82 && wear > 0.78 ? (wear - 0.78) * 3.0 : 0;
      if (chip > 0) {
        rgb = mixRgb(rgb, bareSteel, clamp01(chip) * 0.55);
        rough = lerp(rough, 0.30, clamp01(chip) * 0.65);
      }

      // Dark rubber launch marks
      rgb = mixRgb(rgb, [24, 24, 28], scuff * 0.62);
      rough = lerp(rough, 0.82, scuff);

      writePixel(data, idx, rgb[0], rgb[1], rgb[2], 255);
      heights[i] = ribHeight * 0.82 + grain * 0.18;
      roughField[i] = clamp01(rough);
      aoField[i] = clamp01(0.66 + ribHeight * 0.34);
    }
  }

  ctx.putImageData(img, 0, 0);
  const set: PBRTextureSet = {
    map: makeCanvasTexture(canvas, true, THREE.RepeatWrapping, 8),
    normalMap: createNormalMapFromHeight(heights, size, 3.8),
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.RepeatWrapping, 8),
    aoMap: makeGrayscaleTextureFromField(aoField, size, THREE.RepeatWrapping, 8, 0)
  };
  rampCache.set(key, set);
  return set;
}

/**
 * Cached tire tread PBR texture set tailored to each TireId (`street_eco`, `sport_grip`,
 * `drift_pro`, `semi_slick`, `racing_slick`, `hyper_track`).
 */
export function getTireTreadTextures(tireId: string): PBRTextureSet {
  const key = tireId || 'street_eco';
  const cached = tireCache.get(key);
  if (cached) return cached;

  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);
  const roughField = new Float32Array(size * size);
  const aoField = new Float32Array(size * size);

  const isSlick = key === 'racing_slick' || key === 'hyper_track';
  const isSemiSlick = key === 'semi_slick';
  const isDrift = key === 'drift_pro';
  const isSport = key === 'sport_grip';

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      const sym = Math.abs(u - 0.5) * 2.0; // 0 center .. 1 shoulder
      const micro = tileableFbm2D(u, v, 16, 3, 1201 + key.length * 17);
      const scrub = tileableNoise2D(u * 48, v * 12, 48, 12, 1303);

      let groove = 0; // 0 = contact block, 1 = deep groove

      if (isSlick) {
        // Subtle wear-indicator dimples + faint compound grain
        const dimpleCols = [0.22, 0.5, 0.78];
        for (const dc of dimpleCols) {
          const dv = ((v * 6) % 1) - 0.5;
          const du = (u - dc) * 6;
          const dist = Math.hypot(du, dv);
          if (dist < 0.14) {
            groove = Math.max(groove, 1 - smoothstep(0.08, 0.14, dist));
          }
        }
        // Subtle mold parting line near center
        const mold = 1 - smoothstep(0.004, 0.011, Math.abs(u - 0.5));
        groove = Math.max(groove, mold * 0.22);
      } else if (isSemiSlick) {
        // Two wide circumferential aqua channels + minimal angled shoulder sipes
        const ch = Math.min(Math.abs(sym - 0.28), Math.abs(sym - 0.66));
        groove = Math.max(groove, 1 - smoothstep(0.045, 0.068, ch));
        if (sym > 0.68) {
          const sipe = Math.abs(((v * 10 + sym * 0.55) % 1) - 0.5);
          groove = Math.max(groove, (1 - smoothstep(0.03, 0.055, sipe)) * 0.78);
        }
      } else if (isDrift) {
        // Bold asymmetric chevron tread blocks built for slip angle bite
        const centerCh = 1 - smoothstep(0.035, 0.055, sym);
        const sideCh = 1 - smoothstep(0.03, 0.05, Math.abs(sym - 0.52));
        const chevron = Math.abs(((v * 9 + sym * 0.9) % 1) - 0.5);
        const crossCut = 1 - smoothstep(0.055, 0.09, chevron);
        groove = Math.max(centerCh, sideCh, crossCut * (sym > 0.09 ? 0.95 : 0));
      } else if (isSport) {
        // Aggressive directional V-groove wet evacuation pattern
        const centerRib = 1 - smoothstep(0.028, 0.048, sym);
        const mainGrooves = Math.min(Math.abs(sym - 0.34), Math.abs(sym - 0.68));
        const vGroove = Math.abs(((v * 12 + sym * 1.15) % 1) - 0.5);
        const vCut = (1 - smoothstep(0.048, 0.082, vGroove)) * (sym > 0.1 ? 0.92 : 0.25);
        groove = Math.max(centerRib * 0.85, 1 - smoothstep(0.036, 0.058, mainGrooves), vCut);
      } else {
        // 'street_eco': Classic 4-groove multi-rib all-season road tire
        const g1 = 1 - smoothstep(0.028, 0.048, Math.abs(sym - 0.18));
        const g2 = 1 - smoothstep(0.028, 0.048, Math.abs(sym - 0.54));
        const sipePhase = Math.abs(((v * 14 + (u > 0.5 ? 0.35 : 0.0) + sym * 0.4) % 1) - 0.5);
        const sipe = (1 - smoothstep(0.026, 0.046, sipePhase)) * (sym > 0.22 ? 0.72 : 0.4);
        groove = Math.max(g1, g2, sipe);
      }

      const h = clamp01(1 - groove * 0.88 - (1 - micro) * 0.09 - (1 - scrub) * 0.03);
      const baseTone = isSlick
        ? 25 + scrub * 10 + micro * 8
        : 29 + (1 - groove) * 10 + micro * 9;
      const grooveDark = 1 - groove * 0.58;
      const r = baseTone * grooveDark;
      const g = (baseTone + 1) * grooveDark;
      const b = (baseTone + 3) * grooveDark;

      // Physically realistic vulcanized rubber roughness (0.78..0.92, slightly scrubbed slick contact ~0.68)
      const baseRough = isSlick ? 0.68 + micro * 0.12 : 0.8 + micro * 0.1;
      const rough = lerp(baseRough, 0.94, groove);
      const ao = clamp01(1 - groove * 0.68);

      writePixel(data, idx, r, g, b, 255);
      heights[i] = h;
      roughField[i] = clamp01(rough);
      aoField[i] = ao;
    }
  }

  ctx.putImageData(img, 0, 0);
  const set: PBRTextureSet = {
    map: makeCanvasTexture(canvas, true, THREE.RepeatWrapping, 8),
    normalMap: createNormalMapFromHeight(heights, size, isSlick ? 1.8 : 4.2),
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.RepeatWrapping, 8),
    aoMap: makeGrayscaleTextureFromField(aoField, size, THREE.RepeatWrapping, 8, 0)
  };
  tireCache.set(key, set);
  return set;
}

/**
 * Cached 2x2 diagonal twill carbon fiber weave PBR texture set.
 */
export function getCarbonTextures(): PBRTextureSet {
  if (carbonCache) return carbonCache;

  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);
  const roughField = new Float32Array(size * size);
  const aoField = new Float32Array(size * size);

  const cells = 16; // 4 full 2x2 twill repeats per tile
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const idx = i * 4;

      const fx = (x / size) * cells;
      const fy = (y / size) * cells;
      const gx = Math.floor(fx);
      const gy = Math.floor(fy);
      const lx = fx - gx;
      const ly = fy - gy;

      // 2x2 twill pattern: diagonal shift by 1 per row
      const isWarp = ((gx + gy) & 3) < 2;
      const along = isWarp ? ly : lx;
      const across = isWarp ? lx : ly;

      // Cylindrical fiber tow cross-section + fine micro-filament streaks
      const arch = Math.sin(across * Math.PI);
      const endTaper = 0.8 + 0.2 * Math.sin(along * Math.PI);
      const strand = Math.sin(across * Math.PI * 10) * 0.5 + 0.5;
      const h = clamp01(arch * endTaper * (0.86 + 0.14 * strand));

      // Subtle directional sheen shift between warp and weft tows
      const sheenBias = isWarp ? 1.18 : 0.78;
      const base = 24 + h * 36 * sheenBias;
      writePixel(data, idx, base, base + 1, base + 4, 255);

      heights[i] = h;
      roughField[i] = clamp01(isWarp ? 0.24 + (1 - h) * 0.16 : 0.31 + (1 - h) * 0.17);
      aoField[i] = clamp01(0.55 + h * 0.45);
    }
  }

  ctx.putImageData(img, 0, 0);
  carbonCache = {
    map: makeCanvasTexture(canvas, true, THREE.RepeatWrapping, 8),
    normalMap: createNormalMapFromHeight(heights, size, 3.0),
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.RepeatWrapping, 8),
    aoMap: makeGrayscaleTextureFromField(aoField, size, THREE.RepeatWrapping, 8, 0)
  };
  return carbonCache;
}

/**
 * Cached fine anisotropic brushed aluminum/titanium PBR texture set.
 */
export function getBrushedMetalTextures(): PBRTextureSet {
  if (brushedMetalCache) return brushedMetalCache;

  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);
  const roughField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rowBand = tileableNoise2D(0.5, v * 32, 1, 32, 1601);
    const fineRow = seededHash2D(7, y, 1621);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      const streak = tileableNoise2D(u * 6, v * 128, 6, 128, 1663);
      const longWave = tileableNoise2D(u * 2, v * 16, 2, 16, 1697);
      const h = clamp01(streak * 0.55 + fineRow * 0.25 + rowBand * 0.2);

      const lum = 194 + (h - 0.5) * 34 + (longWave - 0.5) * 14;
      writePixel(data, idx, lum - 3, lum, lum + 5, 255);
      heights[i] = h;
      roughField[i] = clamp01(0.22 + (1 - h) * 0.14 + (longWave - 0.5) * 0.04);
    }
  }

  ctx.putImageData(img, 0, 0);
  brushedMetalCache = {
    map: makeCanvasTexture(canvas, true, THREE.RepeatWrapping, 8),
    normalMap: createNormalMapFromHeight(heights, size, 1.8),
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.RepeatWrapping, 8)
  };
  return brushedMetalCache;
}

/**
 * Cached cross-drilled & radially brushed motorsport brake rotor PBR texture set.
 */
export function getBrakeRotorTextures(): PBRTextureSet {
  if (brakeRotorCache) return brakeRotorCache;

  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);
  const roughField = new Float32Array(size * size);
  const aoField = new Float32Array(size * size);

  const holeSpokes = 12;
  const slotCount = 6;

  for (let y = 0; y < size; y++) {
    const ny = (y / (size - 1)) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const i = y * size + x;
      const idx = i * 4;

      const r = Math.hypot(nx, ny);
      const ang = Math.atan2(ny, nx);

      let rgb: RGB = [26, 28, 33];
      let h = 0.2;
      let rough = 0.65;
      let ao = 1.0;

      if (r < 0.43) {
        // Anodized dark aluminum center hat
        const lathe = Math.sin(r * 220) * 0.5 + 0.5;
        rgb = [44 + lathe * 8, 47 + lathe * 8, 53 + lathe * 9];
        h = 0.78 + lathe * 0.04;
        rough = 0.44 + (1 - lathe) * 0.08;
        ao = r > 0.39 ? 0.68 : 0.94;

        // Hub mounting bobbins / floating hardware bolts
        if (r > 0.29 && r < 0.39) {
          const boltAng = ((ang / (Math.PI * 2) + 1) * 10) % 1;
          const bDist = Math.hypot((boltAng - 0.5) * 0.21, r - 0.34);
          if (bDist < 0.032) {
            const cap = 1 - smoothstep(0.02, 0.032, bDist);
            rgb = mixRgb(rgb, [168, 174, 184], cap);
            h = lerp(h, 0.92, cap);
            rough = lerp(rough, 0.26, cap);
          }
        }
        // Center bore cutout shadow
        if (r < 0.14) {
          rgb = [14, 15, 18];
          h = 0.05;
          rough = 0.9;
          ao = 0.25;
        }
      } else if (r <= 0.965) {
        // Swept cast-steel braking face with concentric lathe turning grooves
        const turn1 = Math.sin(r * 460) * 0.5 + 0.5;
        const turn2 = Math.sin(r * 190 + 0.7) * 0.5 + 0.5;
        const radialNoise = valueNoise2D(r * 30, Math.cos(ang * 3) * 2.0 + 4.0, 1907);
        const steelLum = 152 + turn1 * 22 + turn2 * 14 + (radialNoise - 0.5) * 18;
        rgb = [steelLum, steelLum + 2, steelLum + 7];
        h = 0.62 + turn1 * 0.12 + turn2 * 0.06;
        rough = 0.24 + (1 - turn1) * 0.14;
        ao = 0.95;

        // Cross-drilled ventilation holes arranged in 3 staggered swept rows
        if (r > 0.49 && r < 0.91) {
          let holeDepth = 0;
          let bevel = 0;
          for (let spoke = 0; spoke < holeSpokes; spoke++) {
            const baseA = (spoke / holeSpokes) * Math.PI * 2;
            const rows: [number, number][] = [
              [0.57, baseA],
              [0.70, baseA + 0.10],
              [0.83, baseA + 0.20]
            ];
            for (const [hr, ha] of rows) {
              const hx = Math.cos(ha) * hr;
              const hy = Math.sin(ha) * hr;
              const hd = Math.hypot(nx - hx, ny - hy);
              if (hd < 0.036) {
                holeDepth = Math.max(holeDepth, 1 - smoothstep(0.019, 0.026, hd));
                bevel = Math.max(bevel, 1 - smoothstep(0.025, 0.036, hd));
              }
            }
          }
          if (bevel > 0.01) {
            h -= bevel * 0.14;
            ao *= 1 - bevel * 0.35;
          }
          if (holeDepth > 0.01) {
            rgb = mixRgb(rgb, [12, 13, 16], holeDepth * 0.96);
            h = lerp(h, 0.02, holeDepth);
            rough = lerp(rough, 0.96, holeDepth);
            ao = lerp(ao, 0.12, holeDepth);
          }

          // Swept curved degassing slots
          for (let s = 0; s < slotCount; s++) {
            const sa = ((s + 0.5) / slotCount) * Math.PI * 2 + (r - 0.5) * 0.55;
            let da = ang - sa;
            while (da > Math.PI) da -= Math.PI * 2;
            while (da < -Math.PI) da += Math.PI * 2;
            const arcDist = Math.abs(da) * r;
            if (r > 0.50 && r < 0.91 && arcDist < 0.018) {
              const slotMask = 1 - smoothstep(0.008, 0.018, arcDist);
              rgb = mixRgb(rgb, [20, 22, 26], slotMask * 0.9);
              h = lerp(h, 0.12, slotMask);
              rough = lerp(rough, 0.88, slotMask);
              ao = lerp(ao, 0.25, slotMask);
            }
          }
        }

        // Faint heat darkening at inner & outer disc margins
        const rimFade = Math.max(
          1 - smoothstep(0.43, 0.49, r),
          smoothstep(0.91, 0.965, r)
        );
        rgb = mixRgb(rgb, [74, 70, 68], rimFade * 0.55);
      } else {
        // Outer ventilated rim lip
        rgb = [28, 30, 35];
        h = 0.05;
        rough = 0.85;
        ao = 0.25;
      }

      writePixel(data, idx, rgb[0], rgb[1], rgb[2], 255);
      heights[i] = clamp01(h);
      roughField[i] = clamp01(rough);
      aoField[i] = clamp01(ao);
    }
  }

  ctx.putImageData(img, 0, 0);
  const rotorNormal = createNormalMapFromHeight(heights, size, 4.0);
  rotorNormal.wrapS = THREE.ClampToEdgeWrapping;
  rotorNormal.wrapT = THREE.ClampToEdgeWrapping;
  brakeRotorCache = {
    map: makeCanvasTexture(canvas, true, THREE.ClampToEdgeWrapping, 8),
    normalMap: rotorNormal,
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.ClampToEdgeWrapping, 8),
    aoMap: makeGrayscaleTextureFromField(aoField, size, THREE.ClampToEdgeWrapping, 8, 0)
  };
  return brakeRotorCache;
}

/**
 * Cached stratified sandstone/canyon cliff rock PBR texture set tinted around `baseHex`.
 */
export function getCliffRockTextures(baseHex: number): PBRTextureSet {
  const key = baseHex & 0xffffff;
  const cached = cliffCache.get(key);
  if (cached) return cached;

  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);
  const roughField = new Float32Array(size * size);
  const aoField = new Float32Array(size * size);

  const base = hexToRgbBytes(key);
  const darkStrata: RGB = [base[0] * 0.58, base[1] * 0.54, base[2] * 0.52];
  const warmStrata: RGB = [
    Math.min(255, base[0] * 1.18 + 14),
    Math.min(255, base[1] * 1.08 + 6),
    Math.min(255, base[2] * 0.96)
  ];
  const paleStrata: RGB = [
    Math.min(255, base[0] * 1.24 + 20),
    Math.min(255, base[1] * 1.22 + 16),
    Math.min(255, base[2] * 1.14 + 12)
  ];

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      const warp = tileableFbm2D(u, v, 3, 4, 2111) * 0.14;
      const strataV = (v + warp) * 7.0;
      const band1 = Math.sin(strataV * Math.PI * 2) * 0.5 + 0.5;
      const band2 = tileableNoise2D(u * 4, ((strataV * 2) % 8), 4, 8, 2203);
      const grain = tileableFbm2D(u, v, 24, 3, 2267);
      const vor = tileableVoronoi2D(u, v, 7, 2341);
      const fracture = 1 - smoothstep(0.015, 0.085, vor.f2 - vor.f1);

      let rgb = mixRgb(darkStrata, warmStrata, band1);
      rgb = mixRgb(rgb, paleStrata, smoothstep(0.62, 0.9, band2) * 0.45);
      rgb = [
        rgb[0] + (grain - 0.5) * 32,
        rgb[1] + (grain - 0.5) * 28,
        rgb[2] + (grain - 0.5) * 24
      ];
      // Natural sedimentary rock cracks / fracture lines
      rgb = mixRgb(rgb, [darkStrata[0] * 0.65, darkStrata[1] * 0.65, darkStrata[2] * 0.68], fracture * 0.44);

      const h = clamp01(band1 * 0.44 + band2 * 0.24 + grain * 0.30 - fracture * 0.22);
      const rough = 0.84 + (1 - band2) * 0.08 + fracture * 0.06 + (grain - 0.5) * 0.06;
      const ao = clamp01(0.95 - fracture * 0.28 - (1 - band1) * 0.14);

      writePixel(data, idx, rgb[0], rgb[1], rgb[2], 255);
      heights[i] = h;
      roughField[i] = clamp01(rough);
      aoField[i] = ao;
    }
  }

  ctx.putImageData(img, 0, 0);
  const set: PBRTextureSet = {
    map: makeCanvasTexture(canvas, true, THREE.RepeatWrapping, 8),
    normalMap: createNormalMapFromHeight(heights, size, 2.0),
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.RepeatWrapping, 8),
    aoMap: makeGrayscaleTextureFromField(aoField, size, THREE.RepeatWrapping, 8, 0)
  };
  cliffCache.set(key, set);
  return set;
}

/**
 * Cached natural gravel/ochre dirt shoulder PBR texture set.
 */
export function getDirtShoulderTextures(): PBRTextureSet {
  if (dirtShoulderCache) return dirtShoulderCache;

  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);
  const roughField = new Float32Array(size * size);
  const aoField = new Float32Array(size * size);

  const soil: RGB = [132, 108, 79];
  const dust: RGB = [166, 141, 108];
  const pebbleLight: RGB = [170, 162, 148];
  const pebbleDark: RGB = [96, 86, 74];

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      const baseNoise = tileableFbm2D(u, v, 6, 4, 2503);
      const grit = seededHash2D(x, y, 2579);
      const p1 = tileableVoronoi2D(u, v, 14, 2609);
      const p2 = tileableVoronoi2D(u + 0.37, v + 0.21, 26, 2657);

      const stone1 = 1 - smoothstep(0.16, 0.34, p1.f1);
      const stone2 = (1 - smoothstep(0.12, 0.28, p2.f1)) * 0.72;
      const pebble = Math.max(stone1, stone2);

      let rgb = mixRgb(soil, dust, baseNoise * 0.72);
      if (stone1 > 0.05) {
        const sc = mixRgb(pebbleDark, pebbleLight, p1.cellId);
        rgb = mixRgb(rgb, sc, stone1 * 0.85);
      } else if (stone2 > 0.05) {
        const sc = mixRgb(pebbleDark, pebbleLight, p2.cellId);
        rgb = mixRgb(rgb, sc, stone2 * 0.78);
      }
      rgb = [
        rgb[0] + (grit - 0.5) * 20,
        rgb[1] + (grit - 0.5) * 18,
        rgb[2] + (grit - 0.5) * 15
      ];

      // Occasional dry ochre grass fleck
      if (pebble < 0.08 && grit > 0.965 && baseNoise < 0.45) {
        rgb = [106, 118, 66];
      }

      const h = clamp01(baseNoise * 0.32 + pebble * 0.54 + grit * 0.14);
      const rough = lerp(0.92, 0.74, pebble) + (grit - 0.5) * 0.06;
      const ao = clamp01(0.76 + pebble * 0.24 - (1 - smoothstep(0.32, 0.42, p1.f1)) * 0.14);

      writePixel(data, idx, rgb[0], rgb[1], rgb[2], 255);
      heights[i] = h;
      roughField[i] = clamp01(rough);
      aoField[i] = ao;
    }
  }

  ctx.putImageData(img, 0, 0);
  dirtShoulderCache = {
    map: makeCanvasTexture(canvas, true, THREE.RepeatWrapping, 8),
    normalMap: createNormalMapFromHeight(heights, size, 3.8),
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.RepeatWrapping, 8),
    aoMap: makeGrayscaleTextureFromField(aoField, size, THREE.RepeatWrapping, 8, 0)
  };
  return dirtShoulderCache;
}

/**
 * Generates a fresh soft radial-oval contact ambient occlusion shadow card
 * with extra occlusion lobes under the four tire footprints.
 */
export function createContactAOTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;

  // Four tire pocket positions in normalized [-1, 1] plane coordinates
  const wheels: [number, number][] = [
    [-0.48, -0.56],
    [0.48, -0.56],
    [-0.48, 0.56],
    [0.48, 0.56]
  ];

  for (let y = 0; y < size; y++) {
    const ny = (y / (size - 1)) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const idx = (y * size + x) * 4;

      // Soft chassis core occlusion oval
      const ovalD = Math.hypot(nx / 0.80, ny / 0.88);
      const bodyAO = Math.pow(1 - smoothstep(0.18, 0.98, ovalD), 1.45) * 0.72;

      // Stronger localized tire-contact ambient occlusion pockets
      let tireAO = 0;
      for (const [wx, wy] of wheels) {
        const wd = Math.hypot((nx - wx) / 0.25, (ny - wy) / 0.24);
        tireAO = Math.max(tireAO, Math.pow(1 - smoothstep(0.05, 1.0, wd), 1.65) * 0.62);
      }

      const alpha = clamp01(bodyAO + tireAO * (1 - bodyAO * 0.45));
      // Slight cool slate-black shadow tint matching outdoor daylight skylight
      writePixel(data, idx, 8, 12, 18, alpha * 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = makeCanvasTexture(canvas, true, THREE.ClampToEdgeWrapping, 4);
  tex.generateMipmaps = true;
  return tex;
}

/**
 * Cached singleton contact AO texture for chassis & tire ground grounding.
 */
export function getContactAOTexture(): THREE.CanvasTexture {
  if (!contactAOCache) {
    contactAOCache = createContactAOTexture();
  }
  return contactAOCache;
}

/**
 * Generates automotive paint textures with subtle metallic micro-flake normals,
 * livery striping, crisp hairline panel shut-lines, and finish-accurate roughness.
 */
export function createAutomotivePaintTextures(
  paintHex: string,
  accentHex: string,
  finish: string,
  livery: string
): { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);
  const roughField = new Float32Array(size * size);

  const paint = hexToRgbBytes(paintHex);
  const accent = hexToRgbBytes(accentHex);
  const isCarbon = finish === 'carbon';
  const isMatte = finish === 'matte';
  const isPearl = finish === 'pearl';
  const pearlTint: RGB = [
    Math.min(255, paint[0] * 0.8 + accent[0] * 0.22 + 24),
    Math.min(255, paint[1] * 0.82 + accent[1] * 0.18 + 20),
    Math.min(255, paint[2] * 0.85 + 32)
  ];

  const baseRough = isMatte ? 0.58 : isPearl ? 0.14 : isCarbon ? 0.24 : 0.16;
  const twillCells = 48;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      const flake = seededHash2D(x, y, 3109);
      const flakeMid = tileableNoise2D(u * 32, v * 32, 32, 32, 3187);
      let rgb: RGB = [paint[0], paint[1], paint[2]];
      let h = 0.5 + (flake - 0.5) * 0.025;
      let rough = baseRough + (flake - 0.5) * (isMatte ? 0.05 : 0.025);

      if (isCarbon) {
        const fx = u * twillCells;
        const fy = v * twillCells;
        const gx = Math.floor(fx);
        const gy = Math.floor(fy);
        const lx = fx - gx;
        const ly = fy - gy;
        const isWarp = ((gx + gy) & 3) < 2;
        const across = isWarp ? lx : ly;
        const along = isWarp ? ly : lx;
        const arch = Math.sin(across * Math.PI) * (0.86 + 0.14 * Math.sin(along * Math.PI));
        const bias = isWarp ? 1.08 : 0.9;
        const carbonShade = 0.72 + arch * 0.26 * bias;
        rgb = [paint[0] * carbonShade + 4, paint[1] * carbonShade + 5, paint[2] * carbonShade + 7];
        h = 0.45 + arch * 0.14;
        rough = isWarp ? 0.22 + (1 - arch) * 0.07 : 0.27 + (1 - arch) * 0.08;
      } else if (isPearl) {
        const sheen = smoothstep(0.15, 0.85, Math.sin((u * 0.8 + v * 0.6) * Math.PI) * 0.5 + 0.5);
        rgb = mixRgb(rgb, pearlTint, sheen * 0.28 + (flakeMid - 0.5) * 0.05);
      } else if (isMatte) {
        const soft = (flakeMid - 0.5) * 5;
        rgb = [rgb[0] + soft, rgb[1] + soft, rgb[2] + soft];
      } else {
        const sparkle = flake > 0.94 ? 9 : (flake - 0.5) * 5;
        rgb = [rgb[0] + sparkle, rgb[1] + sparkle, rgb[2] + sparkle];
      }

      // Crisp motorsport livery graphics
      const sym = Math.abs(u - 0.5);
      let liveryMask = 0;
      let pinstripeMask = 0;

      if (livery === 'racing_stripe') {
        const mainStripe = Math.abs(sym - 0.072);
        liveryMask = 1 - smoothstep(0.044, 0.048, mainStripe);
        pinstripeMask = 1 - smoothstep(0.005, 0.008, Math.abs(sym - 0.135));
      } else if (livery === 'apex_pro') {
        const wedgeWidth = lerp(0.045, 0.18, clamp01(v * 1.1));
        const inWedge = 1 - smoothstep(wedgeWidth - 0.006, wedgeWidth, sym);
        const edgeBand = 1 - smoothstep(0.012, 0.016, Math.abs(sym - wedgeWidth));
        const flankDist = Math.abs(sym - 0.36 - (v - 0.5) * 0.14);
        const flank = 1 - smoothstep(0.022, 0.027, flankDist);
        liveryMask = Math.max(edgeBand, flank);
        pinstripeMask = inWedge * (1 - smoothstep(0.01, 0.014, Math.abs(sym - wedgeWidth + 0.03)));
        if (inWedge > 0.5) {
          rgb = mixRgb(rgb, [rgb[0] * 0.84, rgb[1] * 0.84, rgb[2] * 0.86], 0.3);
        }
      } else if (livery === 'horizon_split') {
        const splitLine = 0.44 + (v - 0.5) * 0.28;
        const lower = smoothstep(splitLine - 0.006, splitLine + 0.006, u);
        const ribbon = 1 - smoothstep(0.016, 0.022, Math.abs(u - splitLine));
        if (lower > 0) {
          rgb = mixRgb(rgb, [rgb[0] * 0.34 + 14, rgb[1] * 0.36 + 16, rgb[2] * 0.40 + 20], lower);
        }
        liveryMask = ribbon;
        pinstripeMask = 1 - smoothstep(0.004, 0.007, Math.abs(u - (splitLine + 0.034)));
      }

      if (liveryMask > 0.01) {
        rgb = mixRgb(rgb, accent, liveryMask);
        rough = lerp(rough, isMatte ? 0.52 : 0.22, liveryMask);
      }
      if (pinstripeMask > 0.01) {
        rgb = mixRgb(rgb, [238, 242, 246], pinstripeMask * 0.88);
        rough = lerp(rough, 0.24, pinstripeMask);
      }

      // Crisp automotive body panel shut-lines (hood, doors, rear deck seams)
      const seamU = Math.min(Math.abs(u - 0.18), Math.abs(u - 0.82));
      const seamV = Math.min(Math.abs(v - 0.26), Math.abs(v - 0.74));
      const seam = Math.max(
        1 - smoothstep(0.002, 0.005, seamU),
        1 - smoothstep(0.002, 0.005, seamV)
      );
      if (seam > 0.01) {
        rgb = mixRgb(rgb, [8, 10, 14], seam * 0.65);
        h -= seam * 0.24;
        rough = lerp(rough, 0.74, seam * 0.8);
      }

      writePixel(data, idx, rgb[0], rgb[1], rgb[2], 255);
      heights[i] = clamp01(h);
      roughField[i] = clamp01(rough);
    }
  }

  ctx.putImageData(img, 0, 0);
  return {
    map: makeCanvasTexture(canvas, true, THREE.RepeatWrapping, 8),
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.RepeatWrapping, 8),
    normalMap: createNormalMapFromHeight(heights, size, isCarbon ? 0.65 : 0.35)
  };
}

// ---------------------------------------------------------------------------
// 5. Soft Directional Shadows
// ---------------------------------------------------------------------------

/**
 * Configures directional sunlight shadow resolution, tight orthographic frustum,
 * bias tuned to suppress shadow acne/peter-panning, and soft PCF radius.
 */
export function configureSunShadow(
  sun: THREE.DirectionalLight,
  q: QualityConfig,
  frustumHalfSize = 90
): void {
  sun.castShadow = q.shadowEnabled;
  const targetSize = Math.max(256, Math.round(q.shadowMapSize));

  if (sun.shadow.mapSize.x !== targetSize || sun.shadow.mapSize.y !== targetSize) {
    sun.shadow.mapSize.set(targetSize, targetSize);
    if (sun.shadow.map) {
      sun.shadow.map.dispose();
      sun.shadow.map = null;
    }
  }

  const cam = sun.shadow.camera;
  cam.left = -frustumHalfSize;
  cam.right = frustumHalfSize;
  cam.top = frustumHalfSize;
  cam.bottom = -frustumHalfSize;
  cam.near = 5;
  cam.far = Math.max(260, frustumHalfSize * 4.5);
  cam.updateProjectionMatrix();

  sun.shadow.bias = -0.00045;
  sun.shadow.normalBias = 0.035;
  sun.shadow.radius = q.shadowSoft ? 2.6 : 1.0;
}

// ---------------------------------------------------------------------------
// 6. Subsurface Scattering (Foliage & Translucent Hot Air Balloons)
// ---------------------------------------------------------------------------

/**
 * Adds lightweight view-dependent backlit sun transmission & wrap diffuse lighting
 * via `onBeforeCompile` for pine foliage, palms, shrubs, and hot air balloons.
 */
export function applyFoliageSSS(
  mat: THREE.MeshStandardMaterial,
  enabled: boolean,
  tintHex = 0xa7d96c
): void {
  const ud = mat.userData as ApexShaderUserData;
  if (!ud.__apexSssUniforms) {
    ud.__apexSssUniforms = {
      uApexSssTint: { value: new THREE.Color(tintHex) },
      uApexSssStrength: { value: enabled ? 1.0 : 0.0 }
    };
  } else {
    ud.__apexSssUniforms.uApexSssTint.value.setHex(tintHex);
    ud.__apexSssUniforms.uApexSssStrength.value = enabled ? 1.0 : 0.0;
  }

  if (!enabled) return;

  chainMaterialShader(mat, 'apex_foliage_sss_v1', (shader) => {
    const uniforms = ud.__apexSssUniforms!;
    shader.uniforms.uApexSssTint = uniforms.uApexSssTint;
    shader.uniforms.uApexSssStrength = uniforms.uApexSssStrength;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uApexSssTint;
uniform float uApexSssStrength;`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
#if ( NUM_DIR_LIGHTS > 0 )
if ( uApexSssStrength > 0.001 ) {
  vec3 _apexSssL = normalize( directionalLights[ 0 ].direction );
  float _apexSssBack = pow( clamp( dot( geometryViewDir, -_apexSssL ), 0.0001, 1.0 ), 2.6 );
  float _apexSssWrap = clamp( ( dot( geometryNormal, _apexSssL ) + 0.45 ) / 1.45, 0.0, 1.0 );
  float _apexSssTerm = ( _apexSssBack * 0.68 + _apexSssWrap * 0.20 ) * uApexSssStrength;
  reflectedLight.directDiffuse += diffuseColor.rgb * uApexSssTint * directionalLights[ 0 ].color * _apexSssTerm * 0.34;
}
#endif`
      );
  });
}

// ---------------------------------------------------------------------------
// 7. Reflections (Procedural Outdoor Coastal/Canyon HDR PMREM Environment)
// ---------------------------------------------------------------------------

/**
 * Generates a realistic outdoor daytime sky/horizon/sun/cloud/mountain/road HDR
 * environment map processed through `PMREMGenerator` so car paint, windshields,
 * and chrome reflect authentic daylight outdoor vistas.
 */
export function createDaytimeEnvMap(
  renderer: THREE.WebGLRenderer,
  opts: DaytimeEnvOptions
): THREE.Texture {
  const res = Math.min(512, Math.max(64, Math.round(opts.size ?? 128)));
  const sunDir = (opts.sunDir ? opts.sunDir.clone() : new THREE.Vector3(0.45, 0.62, -0.64)).normalize();
  const skyTopCol = new THREE.Color(opts.skyTop);
  const skyHorizonCol = new THREE.Color(opts.skyHorizon);
  const groundCol = new THREE.Color(opts.groundColor);
  const sunCol = new THREE.Color(opts.sunColor ?? 0xfff5dc);

  const envScene = new THREE.Scene();
  const skyGeo = new THREE.SphereGeometry(20, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uSkyTop: { value: skyTopCol },
      uSkyHorizon: { value: skyHorizonCol },
      uGroundColor: { value: groundCol },
      uSunColor: { value: sunCol },
      uSunDir: { value: sunDir }
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize( position );
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSkyTop;
      uniform vec3 uSkyHorizon;
      uniform vec3 uGroundColor;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      varying vec3 vDir;

      float _envHash( vec2 p ) {
        return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
      }
      float _envNoise( vec2 p ) {
        vec2 i = floor( p );
        vec2 f = fract( p );
        vec2 u = f * f * ( 3.0 - 2.0 * f );
        return mix(
          mix( _envHash( i ), _envHash( i + vec2( 1.0, 0.0 ) ), u.x ),
          mix( _envHash( i + vec2( 0.0, 1.0 ) ), _envHash( i + vec2( 1.0, 1.0 ) ), u.x ),
          u.y
        );
      }

      void main() {
        vec3 d = normalize( vDir );
        float h = d.y;
        float sunAmt = max( dot( d, normalize( uSunDir ) ), 0.0 );

        vec3 col;
        if ( h >= 0.0 ) {
          float skyGrad = pow( clamp( h, 0.0001, 1.0 ), 0.52 );
          col = mix( uSkyHorizon * 1.15, uSkyTop * 0.96, skyGrad );

          // Crisp sunlit cloud bands for rich automotive clearcoat reflection streaks
          vec2 cuv = d.xz / ( h + 0.22 ) * 1.45;
          float c1 = _envNoise( cuv );
          float c2 = _envNoise( cuv * 2.3 + vec2( 4.2, 1.7 ) );
          float clouds = smoothstep( 0.50, 0.80, c1 * 0.65 + c2 * 0.35 ) * smoothstep( 0.03, 0.22, h ) * ( 1.0 - smoothstep( 0.65, 0.96, h ) );
          vec3 cloudCol = mix( uSkyHorizon * 1.25, uSunColor * 1.65, 0.35 + 0.45 * sunAmt );
          col = mix( col, cloudCol, clouds * 0.55 );

          // Distant coastal mountain silhouette ridge along horizon (guard atan(0,0) at exact pole!)
          float az = atan( d.z, abs( d.x ) + abs( d.z ) < 0.0001 ? 0.0001 : d.x );
          float ridge = 0.045 + 0.035 * sin( az * 3.0 + 0.5 ) + 0.022 * sin( az * 7.0 - 1.1 ) + 0.012 * cos( az * 13.0 );
          if ( h < ridge ) {
            vec3 mtn = mix( uGroundColor * 0.58, uSkyHorizon * 0.82, 0.58 );
            col = mix( mtn, col, smoothstep( ridge - 0.012, ridge, h ) );
          }

          // HDR Mie scattering glow & intense sun disk specular glint
          col += uSunColor * pow( max( sunAmt, 0.0001 ), 14.0 ) * 0.55;
          col += uSunColor * smoothstep( 0.9945, 0.9988, sunAmt ) * 4.8;
        } else {
          // Ground bounce + subtle asphalt road ribbon below vehicle for realistic under-side reflections
          float gGrad = clamp( -h * 3.2, 0.0, 1.0 );
          vec3 ground = mix( uSkyHorizon * 0.55, uGroundColor * 0.48, gGrad );
          float roadBand = ( 1.0 - smoothstep( 0.14, 0.24, abs( d.x ) ) ) * smoothstep( -0.02, -0.18, h );
          vec3 asphalt = vec3( 0.045, 0.050, 0.058 );
          col = mix( ground, asphalt, roadBand * 0.82 );
          // Faint turquoise sea glint away from road
          float seaSide = smoothstep( 0.25, 0.65, d.x ) * ( 1.0 - smoothstep( 0.0, 0.35, -h ) );
          col = mix( col, vec3( 0.06, 0.24, 0.36 ), seaSide * 0.45 );
        }

        // Bright horizon rim band wraps clearcoat bodywork dramatically
        float hBand = exp( -abs( h ) * 16.0 );
        col = mix( col, uSkyHorizon * 1.32, hBand * 0.34 );

        gl_FragColor = vec4( clamp( col, vec3( 0.0 ), vec3( 6.0 ) ), 1.0 );
      }
    `
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  envScene.add(skyMesh);

  const prevTarget = renderer.getRenderTarget();
  const prevXr = renderer.xr.enabled;
  renderer.xr.enabled = false;

  const cubeRT = new THREE.WebGLCubeRenderTarget(res, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter
  });
  const cubeCam = new THREE.CubeCamera(0.1, 60, cubeRT);
  cubeCam.update(renderer, envScene);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileCubemapShader();
  const pmremRT = pmrem.fromCubemap(cubeRT.texture);

  renderer.setRenderTarget(prevTarget);
  renderer.xr.enabled = prevXr;

  cubeRT.dispose();
  skyGeo.dispose();
  skyMat.dispose();
  pmrem.dispose();

  return pmremRT.texture;
}

// ---------------------------------------------------------------------------
// 8. Water Caustics (Animated Voronoi Caustics & Coastal Ripple Normal Map)
// ---------------------------------------------------------------------------

function getWaterNormalMap(): THREE.CanvasTexture {
  if (waterNormalCache) return waterNormalCache;

  const size = 256;
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const w1 = Math.sin((u * 3 + v * 2) * Math.PI * 2) * 0.25;
      const w2 = Math.sin((u * 5 - v * 4) * Math.PI * 2) * 0.16;
      const w3 = Math.cos((u * 7 + v * 6) * Math.PI * 2) * 0.10;
      const n = tileableFbm2D(u, v, 8, 3, 3907) * 0.55;
      heights[y * size + x] = 0.5 + (w1 + w2 + w3) * 0.45 + (n - 0.275) * 0.6;
    }
  }
  waterNormalCache = createNormalMapFromHeight(heights, size, 2.0);
  waterNormalCache.repeat.set(22, 22);
  return waterNormalCache;
}

/**
 * Builds a coastal ocean material with tileable ripple normals and (when enabled)
 * animated dual-layer Voronoi water caustics + subtle shoreline crest shimmer.
 */
export function createCausticOceanMaterial(opts: CausticOceanOptions): CausticOceanHandle {
  const normalTex = getWaterNormalMap().clone();
  normalTex.needsUpdate = true;
  normalTex.repeat.set(22, 22);

  const sunDir = (opts.sunDir ? opts.sunDir.clone() : new THREE.Vector3(0.45, 0.65, -0.6)).normalize();

  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(opts.waterColor),
    roughness: 0.14,
    metalness: 0.08,
    normalMap: normalTex,
    normalScale: new THREE.Vector2(0.42, 0.42),
    envMapIntensity: 1.35
  });

  const uTime = { value: 0 };
  const uSunDir = { value: sunDir };

  if (opts.enabled) {
    chainMaterialShader(material, 'apex_caustic_ocean_v1', (shader) => {
      shader.uniforms.uApexWaterTime = uTime;
      shader.uniforms.uApexWaterSunDir = uSunDir;

      injectWorldPosVarying(shader, 'vApexWaterWorldPos');

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uApexWaterTime;
uniform vec3 uApexWaterSunDir;
varying vec3 vApexWaterWorldPos;

vec2 _apexCausticHash22( vec2 p ) {
  p = vec2( dot( p, vec2( 127.1, 311.7 ) ), dot( p, vec2( 269.5, 183.3 ) ) );
  return fract( sin( p ) * 43758.5453123 );
}

float _apexVoronoiCaustic( vec2 uv, float t ) {
  vec2 g = floor( uv );
  vec2 f = fract( uv );
  float md1 = 8.0;
  float md2 = 8.0;
  for ( int y = -1; y <= 1; y ++ ) {
    for ( int x = -1; x <= 1; x ++ ) {
      vec2 o = vec2( float( x ), float( y ) );
      vec2 r = _apexCausticHash22( g + o );
      vec2 pt = o + 0.5 + 0.42 * sin( t + 6.28318 * r ) - f;
      float d = dot( pt, pt );
      if ( d < md1 ) {
        md2 = md1;
        md1 = d;
      } else if ( d < md2 ) {
        md2 = d;
      }
    }
  }
  float edge = clamp( sqrt( max( md2, 0.0 ) ) - sqrt( max( md1, 0.0 ) ), 0.0, 1.0 );
  return pow( max( 1.0 - edge, 0.0001 ), 4.6 );
}`
        )
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
{
  vec2 _wUv = vApexWaterWorldPos.xz;
  float _camDist = length( vApexWaterWorldPos - cameraPosition );
  float _fade = exp( -_camDist * 0.0022 );

  float _c1 = _apexVoronoiCaustic( _wUv * 0.055 + vec2( uApexWaterTime * 0.05, -uApexWaterTime * 0.03 ), uApexWaterTime * 0.85 );
  float _c2 = _apexVoronoiCaustic( _wUv * 0.115 - vec2( uApexWaterTime * 0.04, uApexWaterTime * 0.06 ), -uApexWaterTime * 0.65 );
  float _caustic = clamp( ( _c1 * 0.65 + _c2 * 0.55 ) * _fade, 0.0, 1.0 );

  // Subtle sunlit turquoise caustic network + gentle wave crest shimmer
  float _wave = sin( _wUv.x * 0.075 + uApexWaterTime * 0.9 ) * cos( _wUv.y * 0.06 - uApexWaterTime * 0.7 );
  float _crest = smoothstep( 0.52, 0.95, _wave ) * _fade;
  float _fres = pow( clamp( 1.0 - max( dot( geometryNormal, geometryViewDir ), 0.0 ), 0.0001, 1.0 ), 3.2 );

  vec3 _causticTint = vec3( 0.34, 0.82, 0.94 );
  vec3 _skySheen = vec3( 0.58, 0.78, 0.96 );
  reflectedLight.directDiffuse += _causticTint * _caustic * 0.24;
  reflectedLight.indirectSpecular += _skySheen * _fres * 0.18 + vec3( 0.85, 0.94, 0.98 ) * _crest * 0.09;

  // Crisp directional sun sparkle across ocean ripples
  vec3 _sunV = normalize( ( viewMatrix * vec4( normalize( uApexWaterSunDir ), 0.0 ) ).xyz );
  vec3 _halfSum = _sunV + geometryViewDir;
  vec3 _halfV = _halfSum / max( length( _halfSum ), 0.0001 );
  float _spec = pow( max( dot( geometryNormal, _halfV ), 0.0001 ), 96.0 );
  reflectedLight.directSpecular += vec3( 1.0, 0.95, 0.82 ) * _spec * ( 0.35 + _caustic * 0.25 );
}`
        );
    });
  }

  const update = (time: number): void => {
    uTime.value = time;
    normalTex.offset.set(time * 0.012, -time * 0.008);
  };

  return { material, update };
}

// ---------------------------------------------------------------------------
// 9. Fresnel Rim Lighting (Natural Daylight Automotive Grazing Sky Rim)
// ---------------------------------------------------------------------------

/**
 * Adds subtle natural daylight grazing-angle sky Fresnel rim lighting to
 * automotive paint/clearcoat materials via `onBeforeCompile` (never neon).
 */
export function applyAutomotiveFresnel(
  mat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  enabled: boolean,
  intensity = 0.22,
  skyHex = 0xdbeafe
): void {
  const ud = mat.userData as ApexShaderUserData;
  if (!ud.__apexFresnelUniforms) {
    ud.__apexFresnelUniforms = {
      uApexFresnelColor: { value: new THREE.Color(skyHex) },
      uApexFresnelIntensity: { value: enabled ? intensity : 0.0 }
    };
  } else {
    ud.__apexFresnelUniforms.uApexFresnelColor.value.setHex(skyHex);
    ud.__apexFresnelUniforms.uApexFresnelIntensity.value = enabled ? intensity : 0.0;
  }

  if (!enabled) return;

  chainMaterialShader(mat, 'apex_auto_fresnel_v1', (shader) => {
    const uniforms = ud.__apexFresnelUniforms!;
    shader.uniforms.uApexFresnelColor = uniforms.uApexFresnelColor;
    shader.uniforms.uApexFresnelIntensity = uniforms.uApexFresnelIntensity;

    if (!shader.vertexShader.includes('varying vec3 vApexUpView;')) {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>\nvarying vec3 vApexUpView;`
        )
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>\nvApexUpView = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );`
        );
    }

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uApexFresnelColor;
uniform float uApexFresnelIntensity;
varying vec3 vApexUpView;`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
if ( uApexFresnelIntensity > 0.001 ) {
  float _apexNdV = max( dot( geometryNormal, geometryViewDir ), 0.0 );
  float _apexFres = pow( clamp( 1.0 - _apexNdV, 0.0001, 1.0 ), 3.6 );
  // Weight softly toward upper-facing hood, roof, and fender shoulders reflecting the sky dome
  float _apexSkyBias = smoothstep( -0.35, 0.65, dot( geometryNormal, normalize( vApexUpView ) ) );
  float _apexRim = _apexFres * ( 0.35 + 0.65 * _apexSkyBias ) * uApexFresnelIntensity;
  reflectedLight.indirectSpecular += uApexFresnelColor * _apexRim;
}`
      );
  });
}

// ---------------------------------------------------------------------------
// 10. Volumetric Fog / Mountain Atmospheric Haze & Sky Dome
// ---------------------------------------------------------------------------

/**
 * Adds sun-aligned Mie forward-scatter aerial haze tinting into Three.js fog
 * on terrain, cliff, foliage, or distant mountain materials.
 */
export function applyVolumetricHaze(
  mat: THREE.Material,
  enabled: boolean,
  fogColor: number,
  sunDir?: THREE.Vector3
): void {
  const ud = mat.userData as ApexShaderUserData;
  const dir = (sunDir ? sunDir.clone() : new THREE.Vector3(0.45, 0.62, -0.64)).normalize();
  if (!ud.__apexHazeUniforms) {
    ud.__apexHazeUniforms = {
      uApexHazeColor: { value: new THREE.Color(fogColor) },
      uApexHazeSunDir: { value: dir },
      uApexHazeStrength: { value: enabled ? 1.0 : 0.0 }
    };
  } else {
    ud.__apexHazeUniforms.uApexHazeColor.value.setHex(fogColor);
    ud.__apexHazeUniforms.uApexHazeSunDir.value.copy(dir);
    ud.__apexHazeUniforms.uApexHazeStrength.value = enabled ? 1.0 : 0.0;
  }

  if (!enabled) return;

  chainMaterialShader(mat, 'apex_volumetric_haze_v1', (shader) => {
    const uniforms = ud.__apexHazeUniforms!;
    shader.uniforms.uApexHazeColor = uniforms.uApexHazeColor;
    shader.uniforms.uApexHazeSunDir = uniforms.uApexHazeSunDir;
    shader.uniforms.uApexHazeStrength = uniforms.uApexHazeStrength;

    injectWorldPosVarying(shader, 'vApexHazeWorldPos');

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uApexHazeColor;
uniform vec3 uApexHazeSunDir;
uniform float uApexHazeStrength;
varying vec3 vApexHazeWorldPos;`
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
#ifdef USE_FOG
if ( uApexHazeStrength > 0.001 ) {
  vec3 _hazeDir = normalize( vApexHazeWorldPos - cameraPosition );
  float _hazeSun = pow( max( dot( _hazeDir, normalize( uApexHazeSunDir ) ), 0.0001 ), 5.0 );
  float _hazeLow = 1.0 - smoothstep( -10.0, 120.0, vApexHazeWorldPos.y );
  float _hazeAmt = fogFactor * ( _hazeSun * 0.28 + _hazeLow * 0.14 ) * uApexHazeStrength;
  vec3 _hazeWarm = mix( uApexHazeColor, vec3( 1.0, 0.91, 0.76 ), _hazeSun * 0.55 );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, _hazeWarm, clamp( _hazeAmt, 0.0, 0.42 ) );
}
#endif`
      );
  });
}

function createMistCardTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  for (let y = 0; y < size; y++) {
    const v = y / (size - 1);
    const ny = v * 2 - 1;
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const nx = u * 2 - 1;
      const radial = Math.hypot(nx, ny);
      const softEdge = Math.pow(1 - smoothstep(0.1, 0.98, radial), 1.8);
      const wisps = fbm2D(u * 4.2 + 1.3, v * 3.1 + 0.7, 4, 4211);
      const alpha = softEdge * smoothstep(0.24, 0.82, wisps);
      writePixel(data, (y * size + x) * 4, 240, 246, 255, alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeCanvasTexture(canvas, true, THREE.ClampToEdgeWrapping, 2);
}

/**
 * Configures exponential atmospheric fog, a custom Rayleigh/Mie GLSL sky dome with
 * drifting sunlit clouds, horizon aerial-perspective band, and optional layered
 * volumetric valley mist cards.
 */
export function setupAtmosphere(
  scene: THREE.Scene,
  opts: AtmosphereOptions
): AtmosphereHandle {
  const { skyTop, skyHorizon, fogColor, sunPos, quality } = opts;
  const sunDir = sunPos.clone().normalize();
  const radius = Math.max(850, quality.drawDistance * 0.92);

  // Calibrated exponential distance fog for atmospheric depth without murky washout
  const fogDensity =
    quality.preset === 'performance' ? 0.00105 : quality.preset === 'balanced' ? 0.00078 : 0.00062;
  scene.fog = new THREE.FogExp2(fogColor, fogDensity);
  scene.background = new THREE.Color(skyHorizon);

  const skyGroup = new THREE.Group();
  skyGroup.name = 'ApexAtmosphereSkyGroup';

  // 1) Custom Rayleigh + Mie sky dome with procedural drifting daytime clouds
  const uTime = { value: 0 };
  const skyGeo = new THREE.SphereGeometry(radius, 36, 24);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSkyTop: { value: new THREE.Color(skyTop) },
      uSkyHorizon: { value: new THREE.Color(skyHorizon) },
      uFogColor: { value: new THREE.Color(fogColor) },
      uSunDir: { value: sunDir },
      uTime
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize( position );
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSkyTop;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColor;
      uniform vec3 uSunDir;
      uniform float uTime;
      varying vec3 vWorldDir;

      float _skyHash( vec2 p ) {
        return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453123 );
      }
      float _skyNoise( vec2 p ) {
        vec2 i = floor( p );
        vec2 f = fract( p );
        vec2 u = f * f * ( 3.0 - 2.0 * f );
        return mix(
          mix( _skyHash( i ), _skyHash( i + vec2( 1.0, 0.0 ) ), u.x ),
          mix( _skyHash( i + vec2( 0.0, 1.0 ) ), _skyHash( i + vec2( 1.0, 1.0 ) ), u.x ),
          u.y
        );
      }
      float _skyFbm( vec2 p ) {
        float v = 0.0;
        float a = 0.5;
        for ( int i = 0; i < 4; i ++ ) {
          v += a * _skyNoise( p );
          p *= 2.05;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 d = normalize( vWorldDir );
        float elev = clamp( d.y, -1.0, 1.0 );
        vec3 sDir = normalize( uSunDir );
        float sunCos = max( dot( d, sDir ), 0.0 );

        // Rayleigh vertical zenith-to-horizon scatter
        float grad = pow( max( elev, 0.0001 ), 0.56 );
        vec3 col = mix( uSkyHorizon * 0.92, uSkyTop * 0.86, grad );

        // Below-horizon soft atmospheric bounce blending smoothly into fog
        if ( elev < 0.0 ) {
          col = mix( uSkyHorizon * 0.92, uFogColor * 0.78, smoothstep( 0.0, -0.35, elev ) );
        }

        // Subtle horizon aerial-perspective haze band
        float hBand = exp( -abs( elev ) * 11.0 );
        col = mix( col, uFogColor * 0.96, hBand * 0.42 );

        // Soft drifting daytime cumulus cloud layer
        if ( elev > 0.025 ) {
          vec2 cUv = d.xz / ( elev + 0.19 ) * 1.15 + vec2( uTime * 0.008, uTime * 0.003 );
          float n = _skyFbm( cUv );
          float detail = _skyFbm( cUv * 2.4 - vec2( uTime * 0.005, 0.0 ) );
          float density = smoothstep( 0.49, 0.77, n * 0.74 + detail * 0.26 );
          density *= smoothstep( 0.025, 0.18, elev ) * ( 1.0 - smoothstep( 0.68, 0.96, elev ) );
          vec3 cloudLit = mix( uSkyHorizon * 0.95, vec3( 0.98, 0.95, 0.88 ), 0.55 + 0.35 * sunCos );
          vec3 cloudShade = mix( uSkyTop * 0.68, uFogColor * 0.88, 0.55 );
          vec3 cloudCol = mix( cloudShade, cloudLit, smoothstep( 0.35, 0.78, detail ) );
          col = mix( col, cloudCol, density * 0.52 );
        }

        // Warm Mie forward-scattering corona (calibrated for selective bloom threshold ~0.92)
        vec3 warmSun = vec3( 1.0, 0.93, 0.78 );
        col += warmSun * pow( max( sunCos, 0.0001 ), 8.0 ) * 0.20;
        col += warmSun * pow( max( sunCos, 0.0001 ), 56.0 ) * 0.42;
        float disk = smoothstep( 0.9980, 0.9994, sunCos );
        col += vec3( 2.35, 2.15, 1.78 ) * disk;

        gl_FragColor = vec4( max( col, vec3( 0.0 ) ), 1.0 );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.renderOrder = -100;
  skyDome.frustumCulled = false;
  skyGroup.add(skyDome);

  // 2) Horizon aerial-perspective haze cylinder for seamless terrain-to-sky transition
  const hazeCylGeo = new THREE.CylinderGeometry(radius * 0.84, radius * 0.84, radius * 0.32, 32, 1, true);
  const hazeCylMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uHazeCol: { value: new THREE.Color(fogColor) }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uHazeCol;
      varying vec2 vUv;
      void main() {
        float fade = sin( clamp( vUv.y, 0.0, 1.0 ) * 3.14159265 );
        float alpha = pow( max( fade, 0.0001 ), 1.9 ) * 0.30;
        gl_FragColor = vec4( uHazeCol, alpha );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `
  });
  const hazeBand = new THREE.Mesh(hazeCylGeo, hazeCylMat);
  hazeBand.position.y = radius * 0.03;
  hazeBand.renderOrder = -95;
  skyGroup.add(hazeBand);

  // 3) Layered soft volumetric valley mist cards (Balanced & Quality presets)
  const mistCards: { mesh: THREE.Mesh; baseX: number; baseZ: number; speed: number; phase: number }[] = [];
  if (quality.volumetricFog) {
    const mistTex = createMistCardTexture();
    const mistMat = new THREE.MeshBasicMaterial({
      map: mistTex,
      color: new THREE.Color(fogColor),
      transparent: true,
      opacity: quality.preset === 'quality' ? 0.13 : 0.095,
      depthWrite: false,
      fog: false
    });

    const cardCount = quality.preset === 'quality' ? 10 : 6;
    const mistGeo = new THREE.PlaneGeometry(1, 1);
    mistGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < cardCount; i++) {
      const ang = (i / cardCount) * Math.PI * 2 + seededHash2D(i, 3, 4409) * 0.35;
      const dist = radius * (0.28 + seededHash2D(i, 7, 4451) * 0.34);
      const scaleW = radius * (0.42 + seededHash2D(i, 11, 4493) * 0.25);
      const card = new THREE.Mesh(mistGeo, mistMat);
      const bx = Math.cos(ang) * dist;
      const bz = Math.sin(ang) * dist;
      card.position.set(bx, -radius * (0.045 + seededHash2D(i, 17, 4517) * 0.045), bz);
      card.scale.set(scaleW, 1, scaleW * 0.72);
      card.rotation.y = ang * 0.6;
      card.renderOrder = -90;
      skyGroup.add(card);
      mistCards.push({
        mesh: card,
        baseX: bx,
        baseZ: bz,
        speed: 0.08 + seededHash2D(i, 23, 4561) * 0.06,
        phase: seededHash2D(i, 29, 4591) * Math.PI * 2
      });
    }
  }

  scene.add(skyGroup);

  const update = (camPos: THREE.Vector3, time: number): void => {
    skyGroup.position.set(camPos.x, camPos.y * 0.15, camPos.z);
    uTime.value = time;
    for (const c of mistCards) {
      c.mesh.position.x = c.baseX + Math.sin(time * c.speed + c.phase) * 24;
      c.mesh.position.z = c.baseZ + Math.cos(time * c.speed * 0.8 + c.phase) * 18;
    }
  };

  return { skyGroup, update };
}

// ---------------------------------------------------------------------------
// 11. Emissive & Selective Subtle Bloom Post-Processing Pipeline
// ---------------------------------------------------------------------------

/**
 * Quality-aware post-processing pipeline using `EffectComposer`, `RenderPass`,
 * `UnrealBloomPass` (high threshold ~0.92-0.94, subtle strength ~0.22-0.28),
 * and `OutputPass`. Bypasses directly to `renderer.render` when bloom is disabled.
 */
export function createPostPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  quality: QualityConfig
): PostPipelineHandle {
  let currentQuality = quality;
  let composer: EffectComposer | null = null;
  let renderPass: RenderPass | null = null;
  let bloomPass: UnrealBloomPass | null = null;
  let outputPass: OutputPass | null = null;
  let width = 1;
  let height = 1;

  const initSize = renderer.getSize(new THREE.Vector2());
  width = Math.max(2, Math.floor(initSize.x || (typeof window !== 'undefined' ? window.innerWidth : 1280)));
  height = Math.max(2, Math.floor(initSize.y || (typeof window !== 'undefined' ? window.innerHeight : 720)));

  const buildComposer = (q: QualityConfig): void => {
    disposeComposer();
    const pr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, q.pixelRatioCap);
    renderer.setPixelRatio(pr);

    const rt = new THREE.WebGLRenderTarget(
      Math.max(2, Math.floor(width * pr)),
      Math.max(2, Math.floor(height * pr)),
      { type: THREE.HalfFloatType }
    );
    composer = new EffectComposer(renderer, rt);
    composer.setPixelRatio(pr);
    composer.setSize(width, height);

    renderPass = new RenderPass(scene, camera);
    bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(2, Math.floor(width * pr)), Math.max(2, Math.floor(height * pr))),
      q.bloomStrength,
      q.bloomRadius,
      q.bloomThreshold
    );
    // NaN/Inf guard before the 5-level Gaussian pyramid prevents any GPU driver from smearing black tiles
    const hpMat = (bloomPass as unknown as { materialHighPassFilter?: THREE.ShaderMaterial }).materialHighPassFilter;
    if (hpMat && hpMat.fragmentShader) {
      hpMat.fragmentShader = hpMat.fragmentShader.replace(
        'vec4 texel = texture2D( tDiffuse, vUv );',
        `vec4 texel = texture2D( tDiffuse, vUv );
         if ( !(texel.r >= 0.0) || !(texel.g >= 0.0) || !(texel.b >= 0.0) ) { texel.rgb = vec3( 0.0 ); }
         texel.rgb = clamp( texel.rgb, vec3( 0.0 ), vec3( 10.0 ) );`
      );
      hpMat.needsUpdate = true;
    }
    outputPass = new OutputPass();

    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);
  };

  const disposeComposer = (): void => {
    if (composer) {
      composer.dispose();
      composer = null;
    }
    if (bloomPass) {
      bloomPass.dispose();
      bloomPass = null;
    }
    if (outputPass) {
      outputPass.dispose();
      outputPass = null;
    }
    renderPass = null;
  };

  configureRendererColor(renderer, quality);
  if (quality.bloomEnabled) {
    buildComposer(quality);
  }

  return {
    render(): void {
      renderer.info.autoReset = false;
      renderer.info.reset();
      if (currentQuality.bloomEnabled && composer) {
        composer.render();
      } else {
        renderer.render(scene, camera);
      }
    },
    resize(w: number, h: number): void {
      width = Math.max(2, Math.floor(w));
      height = Math.max(2, Math.floor(h));
      const pr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, currentQuality.pixelRatioCap);
      renderer.setPixelRatio(pr);
      renderer.setSize(width, height);
      if (composer) {
        composer.setPixelRatio(pr);
        composer.setSize(width, height);
      }
    },
    setQuality(q: QualityConfig): void {
      currentQuality = q;
      configureRendererColor(renderer, q);
      if (q.bloomEnabled) {
        if (!composer || !bloomPass) {
          buildComposer(q);
        } else {
          const pr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, q.pixelRatioCap);
          composer.setPixelRatio(pr);
          composer.setSize(width, height);
          bloomPass.threshold = q.bloomThreshold;
          bloomPass.strength = q.bloomStrength;
          bloomPass.radius = q.bloomRadius;
        }
      } else {
        disposeComposer();
      }
    },
    dispose(): void {
      disposeComposer();
    }
  };
}

// ---------------------------------------------------------------------------
// 12. ACES Filmic Tone Mapping & Color Management Calibration
// ---------------------------------------------------------------------------

/**
 * Calibrates WebGLRenderer color space, ACES Filmic tone mapping, exposure,
 * pixel ratio cap, and shadow map mode according to the active QualityConfig.
 */
export function configureRendererColor(renderer: THREE.WebGLRenderer, quality: QualityConfig): void {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMappingExposure = quality.exposure;
  renderer.shadowMap.enabled = quality.shadowEnabled;
  renderer.shadowMap.type = quality.shadowSoft ? THREE.PCFSoftShadowMap : THREE.BasicShadowMap;
  if (typeof window !== 'undefined') {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality.pixelRatioCap));
  }
}
