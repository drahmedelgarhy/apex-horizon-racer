import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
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

export type TimeOfDay = 'sunrise' | 'day' | 'sunset' | 'night';
export type WeatherMode = 'clear' | 'rain';

export interface TrackLightingPalette {
  skyTop: number;
  skyHorizon: number;
  fogColor: number;
  terrainColor: number;
  waterColor: number;
}

export interface TimeOfDayLighting {
  tod: TimeOfDay;
  weather: WeatherMode;
  sunDir: THREE.Vector3;
  sunColor: number;
  sunIntensity: number;
  hemiSkyColor: number;
  hemiGroundColor: number;
  hemiIntensity: number;
  skyTop: number;
  skyHorizon: number;
  fogColor: number;
  fogDensityScale: number;
  cloudTintTop: number;
  cloudTintBottom: number;
  cloudDensity: number;
  waterTint: number;
  exposure: number;
}

export interface DaytimeEnvOptions {
  skyTop: number;
  skyHorizon: number;
  groundColor: number;
  sunColor?: number;
  sunDir?: THREE.Vector3;
  size?: number;
  timeOfDay?: TimeOfDay;
  weather?: WeatherMode;
  cloudDensity?: number;
  cloudTintTop?: number;
  cloudTintBottom?: number;
}

export type DaytimeEnvMapOptions = DaytimeEnvOptions;

export interface CausticOceanOptions {
  waterColor: number;
  sunDir?: THREE.Vector3;
  enabled: boolean;
  waveEnabled?: boolean;
  sunColor?: number;
  skyHorizon?: number;
}

export interface CausticOceanHandle {
  material: THREE.MeshStandardMaterial;
  update: (time: number) => void;
  setLighting: (sunDir: THREE.Vector3, sunColor: number, skyHorizon: number) => void;
  setWavesEnabled: (enabled: boolean) => void;
}

export interface AtmosphereOptions {
  skyTop: number;
  skyHorizon: number;
  fogColor: number;
  sunPos: THREE.Vector3;
  quality: QualityConfig;
  timeOfDay?: TimeOfDay;
  weather?: WeatherMode;
}

export interface AtmosphereHandle {
  skyGroup: THREE.Group;
  update: (cameraPos: THREE.Vector3, timeSec: number) => void;
  setTimeOfDay: (lighting: TimeOfDayLighting) => void;
  setVisualStage: (stage: number) => void;
}

export interface PostPipelineHandle {
  render: () => void;
  resize: (w: number, h: number) => void;
  setQuality: (q: QualityConfig) => void;
  setMotionState?: (
    speedKmh: number,
    steerRate: number,
    tod: TimeOfDay,
    weather: WeatherMode,
    reduceMotion?: boolean
  ) => void;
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

function mixHex(a: number, b: number, t: number): number {
  const c = clamp01(t);
  const ra = (a >> 16) & 255;
  const ga = (a >> 8) & 255;
  const ba = a & 255;
  const rb = (b >> 16) & 255;
  const gb = (b >> 8) & 255;
  const bb = b & 255;
  const r = clampByte(Math.round(lerp(ra, rb, c)));
  const g = clampByte(Math.round(lerp(ga, gb, c)));
  const bl = clampByte(Math.round(lerp(ba, bb, c)));
  return (r << 16) | (g << 8) | bl;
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
  __apexCarPaintUniforms?: {
    uApexPaintFlop: { value: number };
    uApexPaintFlake: { value: number };
    uApexPaintEnabled: { value: number };
  };
  __apexAsphaltUniforms?: {
    uApexAsphMacroAmp: { value: number };
    uApexAsphMicroAmp: { value: number };
    uApexAsphPatchStrength: { value: number };
    uApexAsphWetness: { value: number };
    uApexAsphRoughMin: { value: number };
    uApexAsphRoughMax: { value: number };
    uApexAsphRoughShift: { value: number };
  };
  __apexTriplanarUniforms?: {
    uTriCliffMap: { value: THREE.Texture };
    uTriGroundMap: { value: THREE.Texture };
    uTriEnabled: { value: number };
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
let tireSidewallCache: PBRTextureSet | null = null;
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

      // Multi-octave stone aggregate + macro tonal breakup (fast 256px cached)
      const macro = tileableFbm2D(u, v, 4, 3, seedOffset);
      const mid = tileableFbm2D(u, v, 16, 3, seedOffset + 41);
      const pebble = tileableNoise2D(u * 48, v * 48, 48, 48, seedOffset + 173);
      const microStone = tileableNoise2D(u * 96, v * 96, 96, 96, seedOffset + 211);
      const fine = seededHash2D(x, y, seedOffset + 99);
      const mineralHash = seededHash2D(x, y, seedOffset + 251);
      const sparkle = mineralHash > 0.978 ? 1.0 : 0.0;
      const warmChip = mineralHash < 0.14 ? 1.0 : 0.0;

      let baseR = 46;
      let baseG = 50;
      let baseB = 56;
      let h = mid * 0.16 + pebble * 0.36 + microStone * 0.28 + fine * 0.20;
      let rough = 0.84 + (1 - pebble) * 0.06 + (1 - microStone) * 0.04 + (fine - 0.5) * 0.04;
      let ao = 0.86 + mid * 0.08 + pebble * 0.06;

      // Aggregate tonal contrast with subtle multi-mineral granite flecks
      const stoneVar =
        (pebble - 0.5) * 24 + (microStone - 0.5) * 18 + (fine - 0.5) * 12 + (macro - 0.5) * 12;
      // Subtle sealed crack / tar repair seam
      const crackNoise = tileableFbm2D(u * 1.0 + 0.13, v * 2.0, 6, 3, seedOffset + 313);
      const crackMask = smoothstep(0.492, 0.5, crackNoise) * (1 - smoothstep(0.5, 0.508, crackNoise));

      if (variant === 'road') {
        baseR = 47 + stoneVar + warmChip * 7;
        baseG = 50 + stoneVar + warmChip * 4;
        baseB = 56 + stoneVar - warmChip * 3;

        // Crisp quartz/mineral aggregate flecks without turning dry road shiny
        if (sparkle > 0) {
          baseR += 24;
          baseG += 25;
          baseB += 27;
          rough -= 0.04;
        }

        // Longitudinal rubberized tire-wear polishing in both driving lanes
        const trackCenters = [0.22, 0.35, 0.65, 0.78];
        let tireWear = 0;
        for (const tc of trackCenters) {
          const d = Math.abs(u - tc);
          tireWear = Math.max(tireWear, 1 - smoothstep(0.015, 0.075, d));
        }
        tireWear *= 0.62 + 0.38 * macro;
        baseR = lerp(baseR, baseR * 0.80, tireWear);
        baseG = lerp(baseG, baseG * 0.80, tireWear);
        baseB = lerp(baseB, baseB * 0.82, tireWear);
        rough = lerp(rough, 0.80, tireWear);
        h = lerp(h, h * 0.82, tireWear * 0.45);

        // Sealed bitumen crack seams (slightly darker & smoother than coarse stone)
        if (crackMask > 0.01) {
          baseR = lerp(baseR, 26, crackMask * 0.68);
          baseG = lerp(baseG, 28, crackMask * 0.68);
          baseB = lerp(baseB, 32, crackMask * 0.68);
          rough = lerp(rough, 0.72, crackMask * 0.6);
          h -= crackMask * 0.14;
          ao -= crackMask * 0.22;
        }

        // Strictly matte dry road aggregate calibration (0.80..0.93 outside cracks/paint)
        if (crackMask < 0.05) {
          rough = Math.min(0.93, Math.max(0.80, rough));
        }

        // Subtle weathering noise on thermoplastic painted lane lines
        const paintWear = 0.82 + 0.18 * smoothstep(0.22, 0.72, pebble);

        // Outer crisp white edge lines
        const edgeDist = Math.min(Math.abs(u - 0.055), Math.abs(u - 0.945));
        const edgeMask = (1 - smoothstep(0.010, 0.015, edgeDist)) * paintWear;
        if (edgeMask > 0) {
          baseR = lerp(baseR, 226, edgeMask);
          baseG = lerp(baseG, 229, edgeMask);
          baseB = lerp(baseB, 235, edgeMask);
          rough = lerp(rough, 0.68, edgeMask);
          h += edgeMask * 0.05;
        }

        // Dashed golden/amber center divider
        const centerDist = Math.abs(u - 0.5);
        const inDash = v < 0.36 || (v > 0.5 && v < 0.86);
        const centerMask = inDash ? (1 - smoothstep(0.008, 0.012, centerDist)) * paintWear : 0;
        if (centerMask > 0) {
          baseR = lerp(baseR, 236, centerMask);
          baseG = lerp(baseG, 189, centerMask);
          baseB = lerp(baseB, 70, centerMask);
          rough = lerp(rough, 0.66, centerMask);
          h += centerMask * 0.04;
        }
      } else if (variant === 'paddock') {
        baseR = 39 + stoneVar * 0.65;
        baseG = 44 + stoneVar * 0.65;
        baseB = 52 + stoneVar * 0.7;
        h = mid * 0.34 + pebble * 0.28 + fine * 0.2;
        rough = 0.62 + (1 - macro) * 0.14 + (pebble - 0.5) * 0.06;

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
          rough = lerp(rough, 0.84, seam);
          ao -= seam * 0.45;
        }
      } else if (variant === 'wet') {
        baseR = 31 + stoneVar * 0.72 + warmChip * 4;
        baseG = 35 + stoneVar * 0.72 + warmChip * 2;
        baseB = 42 + stoneVar * 0.78;
        rough = 0.60 + (1 - mid) * 0.14;

        // Organic FBM puddle mask for mirror-like rain reflections (0.06..0.32 wet/damp range)
        const puddleRaw = tileableFbm2D(u, v, 3, 4, seedOffset + 601);
        const dampMask = smoothstep(0.32, 0.48, puddleRaw);
        const puddleMask = smoothstep(0.48, 0.60, puddleRaw);

        // Damp porous asphalt darkens significantly
        baseR = lerp(baseR, baseR * 0.70, dampMask);
        baseG = lerp(baseG, baseG * 0.72, dampMask);
        baseB = lerp(baseB, baseB * 0.76, dampMask);
        rough = lerp(rough, 0.24 + 0.08 * (1 - microStone), dampMask);

        // Standing puddles flatten micro-normal heightfield & drop roughness to 0.06..0.11
        baseR = lerp(baseR, 17, puddleMask * 0.68);
        baseG = lerp(baseG, 21, puddleMask * 0.68);
        baseB = lerp(baseB, 27, puddleMask * 0.68);
        h = lerp(h, 0.52, puddleMask * 0.95);
        rough = lerp(rough, 0.06 + 0.05 * fine, puddleMask);
        ao = lerp(ao, 0.96, puddleMask);

        // Subtle rain-darkened edge stripes
        const edgeDist = Math.min(Math.abs(u - 0.055), Math.abs(u - 0.945));
        const edgeMask = (1 - smoothstep(0.010, 0.015, edgeDist)) * (1 - puddleMask * 0.35);
        if (edgeMask > 0) {
          baseR = lerp(baseR, 202, edgeMask * 0.85);
          baseG = lerp(baseG, 208, edgeMask * 0.85);
          baseB = lerp(baseB, 218, edgeMask * 0.85);
          rough = lerp(rough, lerp(0.42, 0.14, puddleMask), edgeMask);
        }
      } else {
        // 'skyway' architectural elevated polymer/concrete highway deck
        baseR = 64 + stoneVar * 0.62;
        baseG = 71 + stoneVar * 0.62;
        baseB = 82 + stoneVar * 0.68;

        // Micro-tined longitudinal traction grooves
        const tine = Math.sin(u * Math.PI * 192) * 0.5 + 0.5;
        h = mid * 0.3 + pebble * 0.22 + tine * 0.26;
        rough = 0.72 + (1 - tine) * 0.12 + (macro - 0.5) * 0.08;

        // Transverse steel-plate expansion joints
        const jointV = Math.min(v, 1 - v, Math.abs(v - 0.5));
        const jointMask = 1 - smoothstep(0.005, 0.012, jointV);
        if (jointMask > 0) {
          baseR = lerp(baseR, 38, jointMask * 0.8);
          baseG = lerp(baseG, 42, jointMask * 0.8);
          baseB = lerp(baseB, 49, jointMask * 0.8);
          rough = lerp(rough, 0.42, jointMask);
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
          rough = lerp(rough, 0.60, edgeMask);
        }
        const centerDist = Math.abs(u - 0.5);
        const inDash = (v > 0.08 && v < 0.40) || (v > 0.58 && v < 0.90);
        const centerMask = inDash ? 1 - smoothstep(0.007, 0.011, centerDist) : 0;
        if (centerMask > 0) {
          baseR = lerp(baseR, 241, centerMask);
          baseG = lerp(baseG, 245, centerMask);
          baseB = lerp(baseB, 249, centerMask);
          rough = lerp(rough, 0.58, centerMask);
        }
      }

      writePixel(data, idx, baseR, baseG, baseB, 255);
      heights[i] = h;
      roughField[i] = clamp01(rough);
      aoField[i] = clamp01(ao);
    }
  }

  ctx.putImageData(img, 0, 0);
  const normalStrength = variant === 'wet' ? 1.05 : variant === 'skyway' ? 1.2 : 1.45;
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
 * Injects world-space dual-scale asphalt breakup via `onBeforeCompile` so roads never
 * appear tiled at any distance:
 *  - Macro variation (18-45m in world XZ): low-frequency tone, tar repair patches & roughness drift.
 *  - Micro stone aggregate (~0.65m + fine mineral grit, distance-faded beyond 38m to prevent shimmer).
 * Preserves painted white edge stripes, golden center dashes, and mirror-like wet puddle reflections.
 */
export function applyDualScaleAsphalt(
  mat: THREE.MeshStandardMaterial,
  variant: AsphaltVariant = 'road'
): void {
  const ud = mat.userData as ApexShaderUserData;
  const macroAmp = variant === 'paddock' ? 0.14 : variant === 'skyway' ? 0.16 : 0.24;
  const microAmp = variant === 'wet' ? 0.65 : variant === 'paddock' ? 0.55 : 0.90;
  const patchStrength = variant === 'road' ? 0.85 : variant === 'wet' ? 0.55 : variant === 'skyway' ? 0.25 : 0.30;
  const wetness = variant === 'wet' ? 1.0 : 0.0;
  const roughMin = variant === 'wet' ? 0.05 : variant === 'paddock' ? 0.54 : variant === 'skyway' ? 0.56 : 0.72;
  const roughMax = variant === 'wet' ? 0.78 : variant === 'paddock' ? 0.88 : variant === 'skyway' ? 0.90 : 0.95;
  const roughShift = variant === 'wet' ? 0.12 : variant === 'road' ? 0.08 : 0.06;

  if (!ud.__apexAsphaltUniforms) {
    ud.__apexAsphaltUniforms = {
      uApexAsphMacroAmp: { value: macroAmp },
      uApexAsphMicroAmp: { value: microAmp },
      uApexAsphPatchStrength: { value: patchStrength },
      uApexAsphWetness: { value: wetness },
      uApexAsphRoughMin: { value: roughMin },
      uApexAsphRoughMax: { value: roughMax },
      uApexAsphRoughShift: { value: roughShift }
    };
  } else {
    const u = ud.__apexAsphaltUniforms;
    u.uApexAsphMacroAmp.value = macroAmp;
    u.uApexAsphMicroAmp.value = microAmp;
    u.uApexAsphPatchStrength.value = patchStrength;
    u.uApexAsphWetness.value = wetness;
    u.uApexAsphRoughMin.value = roughMin;
    u.uApexAsphRoughMax.value = roughMax;
    u.uApexAsphRoughShift.value = roughShift;
  }

  chainMaterialShader(mat, 'apex_dual_scale_asphalt_v1', (shader) => {
    const u = ud.__apexAsphaltUniforms!;
    shader.uniforms.uApexAsphMacroAmp = u.uApexAsphMacroAmp;
    shader.uniforms.uApexAsphMicroAmp = u.uApexAsphMicroAmp;
    shader.uniforms.uApexAsphPatchStrength = u.uApexAsphPatchStrength;
    shader.uniforms.uApexAsphWetness = u.uApexAsphWetness;
    shader.uniforms.uApexAsphRoughMin = u.uApexAsphRoughMin;
    shader.uniforms.uApexAsphRoughMax = u.uApexAsphRoughMax;
    shader.uniforms.uApexAsphRoughShift = u.uApexAsphRoughShift;

    injectWorldPosVarying(shader, 'vApexAsphWorldPos');

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uApexAsphMacroAmp;
uniform float uApexAsphMicroAmp;
uniform float uApexAsphPatchStrength;
uniform float uApexAsphWetness;
uniform float uApexAsphRoughMin;
uniform float uApexAsphRoughMax;
uniform float uApexAsphRoughShift;
varying vec3 vApexAsphWorldPos;

float _apxAsphHash( vec2 p ) {
  vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
  p3 += dot( p3, p3.yzx + 33.33 );
  return fract( ( p3.x + p3.y ) * p3.z );
}

float _apxAsphNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 q = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( _apxAsphHash( i ), _apxAsphHash( i + vec2( 1.0, 0.0 ) ), q.x ),
    mix( _apxAsphHash( i + vec2( 0.0, 1.0 ) ), _apxAsphHash( i + vec2( 1.0, 1.0 ) ), q.x ),
    q.y
  );
}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float _apxAsphLum = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
// Detect high-luminance painted white edge lines and golden center dashes (linear space > 0.18)
float _apxAsphPaintMask = smoothstep( 0.18, 0.34, _apxAsphLum );
float _apxAsphSurfMask = 1.0 - _apxAsphPaintMask;

vec2 _apxAsphXZ = vApexAsphWorldPos.xz;
vec2 _apxAsphRXZ = mat2( 0.80, -0.60, 0.60, 0.80 ) * _apxAsphXZ;

// Macro world-space breakup (18m - 45m non-commensurate wavelengths)
float _apxAsphM1 = _apxAsphNoise( _apxAsphXZ * 0.023 + vec2( 5.1, -3.7 ) );
float _apxAsphM2 = _apxAsphNoise( _apxAsphRXZ * 0.055 + vec2( 19.3, -11.4 ) );
float _apxAsphMacro = _apxAsphM1 * 0.58 + _apxAsphM2 * 0.42;

// Organic weathered tar repair strips / resurfaced patches
float _apxAsphTarN = _apxAsphNoise( _apxAsphRXZ * 0.078 + vec2( -31.7, 12.4 ) );
float _apxAsphTarPatch = smoothstep( 0.66, 0.80, _apxAsphTarN ) * ( 0.65 + 0.35 * _apxAsphM1 ) * uApexAsphPatchStrength;

// World-space macro wet puddle modulation (breaks up repeating puddle tiles on wet roads)
float _apxAsphWetMacro = uApexAsphWetness * smoothstep( 0.55, 0.72, _apxAsphMacro );

// Micro stone aggregate (~0.65m patch + fine granite & quartz grit, faded out beyond 38m)
float _apxAsphDist = length( vApexAsphWorldPos - cameraPosition );
float _apxAsphMicroFade = 1.0 - smoothstep( 12.0, 38.0, _apxAsphDist );
float _apxAsphAggCoarse = 0.5;
float _apxAsphAggFine = 0.5;
float _apxAsphQuartz = 0.0;
if ( _apxAsphMicroFade > 0.002 ) {
  _apxAsphAggCoarse = _apxAsphNoise( _apxAsphXZ * 1.54 );
  _apxAsphAggFine = _apxAsphNoise( _apxAsphRXZ * 10.5 + vec2( 3.7, 8.2 ) );
  float _apxAsphGrit = _apxAsphNoise( _apxAsphXZ * 26.0 + vec2( -5.1, 13.9 ) );
  _apxAsphAggFine = _apxAsphAggFine * 0.62 + _apxAsphGrit * 0.38;
  _apxAsphQuartz = step( 0.935, _apxAsphHash( floor( _apxAsphXZ * 44.0 ) ) );
}

// Apply macro variation strongly to asphalt, very gently to painted lines
float _apxAsphMacroTone = mix( 1.0 - uApexAsphMacroAmp, 1.0 + uApexAsphMacroAmp * 0.85, _apxAsphMacro );
_apxAsphMacroTone *= mix( 1.0, 0.72, _apxAsphTarPatch );
_apxAsphMacroTone *= mix( 1.0, 0.76, _apxAsphWetMacro );
float _apxAsphPaintWear = mix( 0.94, 1.02, _apxAsphMacro );
diffuseColor.rgb *= mix( _apxAsphPaintWear, _apxAsphMacroTone, _apxAsphSurfMask );

// Apply micro granite aggregate contrast cleanly inside 38m (skip painted markings & standing puddles)
float _apxAsphMicroTone = 0.87 + _apxAsphAggCoarse * 0.13 + _apxAsphAggFine * 0.16 + _apxAsphQuartz * 0.14;
diffuseColor.rgb *= mix( 1.0, _apxAsphMicroTone, _apxAsphMicroFade * _apxAsphSurfMask * ( 1.0 - _apxAsphWetMacro ) * uApexAsphMicroAmp * 0.65 );`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
{
  // Preserve mirror-smooth wet puddles (roughness < 0.22) and painted markings
  float _apxAsphPuddleKeep = uApexAsphWetness * ( 1.0 - smoothstep( 0.14, 0.30, roughnessFactor ) );
  float _apxAsphModMask = _apxAsphSurfMask * ( 1.0 - _apxAsphPuddleKeep );
  float _apxAsphRoughDelta = ( _apxAsphMacro - 0.5 ) * uApexAsphRoughShift * 1.4
                           - _apxAsphTarPatch * 0.085
                           + ( 0.5 - _apxAsphAggFine ) * 0.07 * _apxAsphMicroFade * uApexAsphMicroAmp
                           - _apxAsphQuartz * 0.055 * _apxAsphMicroFade;
  roughnessFactor = mix( roughnessFactor, roughnessFactor + _apxAsphRoughDelta, _apxAsphModMask );
  // World-space macro wet puddle patches smoothly pull roughness to mirror wetness
  roughnessFactor = mix( roughnessFactor, 0.075 + 0.03 * _apxAsphAggCoarse, _apxAsphWetMacro * _apxAsphSurfMask * 0.82 );
  roughnessFactor = clamp( roughnessFactor, uApexAsphRoughMin, uApexAsphRoughMax );
}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `vec3 _apxAsphFlatN = normal;
#include <normal_fragment_maps>
if ( _apxAsphWetMacro > 0.01 ) {
  float _apxFnLen = length( _apxAsphFlatN );
  vec3 _apxFn = _apxFnLen > 1e-5 ? _apxAsphFlatN / _apxFnLen : vec3( 0.0, 0.0, 1.0 );
  vec3 _apxBlendedN = mix( normal, _apxFn, clamp( _apxAsphWetMacro * _apxAsphSurfMask * 0.72, 0.0, 0.85 ) );
  float _apxBnLen = length( _apxBlendedN );
  normal = _apxBnLen > 1e-5 ? _apxBlendedN / _apxBnLen : _apxFn;
}`
      );
  });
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
      let sipeDepth = 0; // delicate recessed micro-sipes carved into tread blocks

      if (isSlick) {
        // Heat-cycled motorsport slick: wear-indicator dimples + faint mold parting seam
        const dimpleCols = [0.22, 0.5, 0.78];
        for (const dc of dimpleCols) {
          const dv = ((v * 6) % 1) - 0.5;
          const du = (u - dc) * 6;
          const dist = Math.hypot(du, dv);
          if (dist < 0.145) {
            groove = Math.max(groove, 1 - smoothstep(0.075, 0.145, dist));
          }
        }
        const mold = 1 - smoothstep(0.004, 0.011, Math.abs(u - 0.5));
        groove = Math.max(groove, mold * 0.25);
        // Subtle circumferential heat-scrubbing bands
        const band = Math.sin(u * Math.PI * 24) * 0.5 + 0.5;
        sipeDepth = band * 0.06 * scrub;
      } else if (isSemiSlick) {
        // Authentic motorsport semi-slick: twin wide aqua channels + sweeping diagonal drainage grooves + shoulder sipes
        const ch = Math.min(Math.abs(sym - 0.29), Math.abs(sym - 0.65));
        groove = Math.max(groove, 1 - smoothstep(0.044, 0.068, ch));
        // Inner curved wear-indicator dimples inside wide aqua channels
        const dimpleV = Math.abs(((v * 8) % 1) - 0.5);
        if (Math.abs(sym - 0.47) < 0.045 && dimpleV < 0.07) {
          sipeDepth = Math.max(sipeDepth, 0.72 * (1 - smoothstep(0.025, 0.07, dimpleV)));
        }
        // Diagonal mid-block motorsport slashes
        const diagPhase = Math.abs(((v * 8 + sym * 0.85) % 1) - 0.5);
        if (sym > 0.34 && sym < 0.60) {
          sipeDepth = Math.max(sipeDepth, (1 - smoothstep(0.026, 0.048, diagPhase)) * 0.82);
        }
        // Angled outer shoulder drainage cuts
        if (sym > 0.69) {
          const shCut = Math.abs(((v * 11 + sym * 0.62) % 1) - 0.5);
          groove = Math.max(groove, (1 - smoothstep(0.032, 0.058, shCut)) * 0.88);
          const fineSipe = Math.abs(((v * 11 + 0.5 + sym * 0.55) % 1) - 0.5);
          sipeDepth = Math.max(sipeDepth, (1 - smoothstep(0.016, 0.030, fineSipe)) * 0.68);
        }
      } else if (isDrift) {
        // Aggressive directional chevron tread blocks built for high slip-angle bite
        const centerCh = 1 - smoothstep(0.032, 0.052, sym);
        const sideCh = 1 - smoothstep(0.030, 0.050, Math.abs(sym - 0.52));
        const chevron = Math.abs(((v * 9 + sym * 0.96) % 1) - 0.5);
        const crossCut = 1 - smoothstep(0.052, 0.088, chevron);
        const subSipe = Math.abs(((v * 9 + 0.5 + sym * 0.96) % 1) - 0.5);
        sipeDepth = (1 - smoothstep(0.018, 0.034, subSipe)) * (sym > 0.10 ? 0.72 : 0.0);
        groove = Math.max(centerCh, sideCh, crossCut * (sym > 0.08 ? 0.96 : 0));
      } else if (isSport) {
        // Flagship asymmetric 4-rib sport pattern + sweeping diagonal wet evacuation grooves + fine sipes
        const centerRib = 1 - smoothstep(0.025, 0.044, sym);
        const mainGrooves = Math.min(Math.abs(sym - 0.34), Math.abs(sym - 0.67));
        const vGroove = Math.abs(((v * 12 + sym * 1.18 + (u > 0.5 ? 0.25 : 0.0)) % 1) - 0.5);
        const vCut = (1 - smoothstep(0.042, 0.074, vGroove)) * (sym > 0.10 ? 0.92 : 0.28);
        const microSipe = Math.abs(((v * 12 + 0.5 + sym * 1.05) % 1) - 0.5);
        sipeDepth = (1 - smoothstep(0.016, 0.030, microSipe)) * (sym > 0.08 ? 0.66 : 0.0);
        groove = Math.max(centerRib * 0.85, 1 - smoothstep(0.036, 0.058, mainGrooves), vCut);
      } else {
        // 'street_eco': Classic 4-groove multi-rib all-season road tire with interlocking sipes
        const g1 = 1 - smoothstep(0.028, 0.048, Math.abs(sym - 0.18));
        const g2 = 1 - smoothstep(0.028, 0.048, Math.abs(sym - 0.54));
        const sipePhase = Math.abs(((v * 14 + (u > 0.5 ? 0.35 : 0.0) + sym * 0.42) % 1) - 0.5);
        const sipe = (1 - smoothstep(0.022, 0.040, sipePhase)) * (sym > 0.21 ? 0.78 : 0.45);
        const latCut = Math.abs(((v * 7 + (u > 0.5 ? 0.2 : 0.0)) % 1) - 0.5);
        sipeDepth = (1 - smoothstep(0.015, 0.028, latCut)) * (sym > 0.58 ? 0.74 : 0.35);
        groove = Math.max(g1, g2, sipe);
      }

      const cut = Math.max(groove, sipeDepth * 0.76);
      const h = clamp01(1 - groove * 0.90 - sipeDepth * 0.52 - (1 - micro) * 0.08 - (1 - scrub) * 0.03);
      const baseTone = isSlick
        ? 25 + scrub * 9 + micro * 7
        : 28 + (1 - cut) * 10 + micro * 8;
      const grooveDark = 1 - groove * 0.64 - sipeDepth * 0.24;
      const r = baseTone * grooveDark;
      const g = (baseTone + 1) * grooveDark;
      const b = (baseTone + 3) * grooveDark;

      // Physically calibrated vulcanized rubber roughness (0.82..0.92 blocks, 0.95 deep grooves)
      const baseRough = isSlick
        ? clamp01(0.78 + micro * 0.08 + scrub * 0.04)
        : clamp01(0.82 + micro * 0.09 + (1 - scrub) * 0.02);
      const rough = lerp(baseRough, 0.95, cut);
      const ao = clamp01(1 - groove * 0.72 - sipeDepth * 0.32);

      writePixel(data, idx, r, g, b, 255);
      heights[i] = h;
      roughField[i] = clamp01(rough);
      aoField[i] = ao;
    }
  }

  ctx.putImageData(img, 0, 0);
  const set: PBRTextureSet = {
    map: makeCanvasTexture(canvas, true, THREE.RepeatWrapping, 8),
    normalMap: createNormalMapFromHeight(heights, size, isSlick ? 2.2 : 5.0),
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.RepeatWrapping, 8),
    aoMap: makeGrayscaleTextureFromField(aoField, size, THREE.RepeatWrapping, 8, 0)
  };
  tireCache.set(key, set);
  return set;
}

/** Helper to draw crisp embossed typography evenly spaced along a circular tire sidewall arc. */
function drawSidewallArcText(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  radius: number,
  centerAngle: number,
  letterSpacing: number,
  bottomOrientation: boolean
): void {
  const widths: number[] = [];
  let totalArc = 0;
  for (let i = 0; i < text.length; i++) {
    const w = ctx.measureText(text[i]).width;
    widths.push(w);
    totalArc += w + (i < text.length - 1 ? letterSpacing : 0);
  }
  const totalAngle = totalArc / Math.max(1, radius);
  const dir = bottomOrientation ? -1 : 1;
  let angle = centerAngle - dir * (totalAngle * 0.5);

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const halfCharAngle = (widths[i] * 0.5) / Math.max(1, radius);
    angle += dir * halfCharAngle;
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle + (bottomOrientation ? -Math.PI / 2 : Math.PI / 2));
    ctx.fillText(ch, 0, 0);
    ctx.restore();
    angle += dir * (halfCharAngle + letterSpacing / Math.max(1, radius));
  }
  ctx.restore();
}

/**
 * Cached 512px photorealistic circular tire sidewall PBR texture set.
 * Features deep vulcanized satin-matte rubber (rgb ~26-32, roughness 0.56-0.66),
 * concentric structural ribs, rim-protector lip, molded radial mold-lines, velvet-touch
 * motorsport accent bands, TWI triangles, and raised embossed lettering
 * (`APEX PILOT SPORT CUP` + `325/30 ZR21`) baked into albedo, Sobel normal, roughness, and AO.
 */
export function getTireSidewallTextures(): PBRTextureSet {
  if (tireSidewallCache) return tireSidewallCache;

  const size = 512;
  const half = size * 0.5;

  // 1) Offscreen anti-aliased height/emboss mask for razor-crisp lettering, ribs, and mold marks
  const { canvas: embossCanvas, ctx: eCtx } = createCanvas(size);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, size, size);

  // Concentric structural ribs & rim-protector bevels
  const drawRing = (rNorm: number, lineW: number, shade: number): void => {
    const v = clampByte(Math.round(shade * 255));
    eCtx.strokeStyle = `rgb(${v},${v},${v})`;
    eCtx.lineWidth = lineW;
    eCtx.beginPath();
    eCtx.arc(half, half, rNorm * half, 0, Math.PI * 2);
    eCtx.stroke();
  };
  drawRing(0.585, 6.0, 0.72); // raised rim-protector lip
  drawRing(0.656, 2.2, 0.55); // inner lettering channel rib
  drawRing(0.674, 1.8, 0.48); // inner accent pin-rib
  drawRing(0.858, 1.8, 0.48); // outer accent pin-rib
  drawRing(0.876, 2.4, 0.58); // outer shoulder border rib

  // Raised embossed primary & spec lettering (sized for crisp clearance on all system font fallbacks)
  eCtx.fillStyle = '#ffffff';
  eCtx.font = '800 24px "Arial Narrow", "Impact", sans-serif';
  drawSidewallArcText(eCtx, 'APEX  PILOT  SPORT  CUP', half, half, 0.772 * half, -Math.PI / 2, 4.0, false);

  eCtx.fillStyle = '#eaeaea';
  eCtx.font = '700 20px "Arial Narrow", "Helvetica Neue", sans-serif';
  drawSidewallArcText(eCtx, '325/30 ZR21  104Y  RADIAL', half, half, 0.772 * half, Math.PI / 2, 3.0, true);

  // Subtle motorsport sidewall metadata stamps along inner curve
  eCtx.fillStyle = '#c8c8c8';
  eCtx.font = '600 11px "Arial", sans-serif';
  drawSidewallArcText(eCtx, 'TREADWEAR 180   TRACTION AA   TEMP A', half, half, 0.706 * half, -Math.PI / 2, 2.0, false);
  drawSidewallArcText(eCtx, 'DOT  APX9  R2   OUTSIDE   MAX 51 PSI', half, half, 0.706 * half, Math.PI / 2, 2.0, true);

  // Directional rotation chevrons (left & right flanks)
  const drawChevronStamp = (angleRad: number): void => {
    for (let k = -1; k <= 1; k++) {
      const a = angleRad + k * 0.055;
      const rx = half + Math.cos(a) * 0.772 * half;
      const ry = half + Math.sin(a) * 0.772 * half;
      eCtx.save();
      eCtx.translate(rx, ry);
      eCtx.rotate(a + Math.PI / 2);
      eCtx.strokeStyle = '#e6e6e6';
      eCtx.lineWidth = 2.8;
      eCtx.beginPath();
      eCtx.moveTo(-8, 6);
      eCtx.lineTo(0, -6);
      eCtx.lineTo(8, 6);
      eCtx.stroke();
      eCtx.restore();
    }
  };
  drawChevronStamp(0);
  drawChevronStamp(Math.PI);

  // 4 triangular tread-wear indicator (TWI) pointers toward shoulder blocks
  for (let t = 0; t < 4; t++) {
    const a = (t / 4) * Math.PI * 2 + Math.PI * 0.25;
    const rx = half + Math.cos(a) * 0.892 * half;
    const ry = half + Math.sin(a) * 0.892 * half;
    eCtx.save();
    eCtx.translate(rx, ry);
    eCtx.rotate(a + Math.PI / 2);
    eCtx.fillStyle = '#d4d4d4';
    eCtx.beginPath();
    eCtx.moveTo(0, -8);
    eCtx.lineTo(-5.5, 4);
    eCtx.lineTo(5.5, 4);
    eCtx.closePath();
    eCtx.fill();
    eCtx.restore();
  }

  // Mold-vent nubs around upper sidewall
  eCtx.fillStyle = '#b4b4b4';
  for (let n = 0; n < 24; n++) {
    const a = (n / 24) * Math.PI * 2 + 0.04;
    const rx = half + Math.cos(a) * 0.908 * half;
    const ry = half + Math.sin(a) * 0.908 * half;
    eCtx.beginPath();
    eCtx.arc(rx, ry, 1.8, 0, Math.PI * 2);
    eCtx.fill();
  }

  const embossPixels = eCtx.getImageData(0, 0, size, size).data;
  const embossField = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    embossField[i] = embossPixels[i * 4] / 255;
  }

  // 2) Synthesize PBR maps from radial rubber geometry + emboss heightfield
  const { canvas, ctx } = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const heights = new Float32Array(size * size);
  const roughField = new Float32Array(size * size);
  const aoField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const ny = (y / (size - 1)) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const i = y * size + x;
      const idx = i * 4;

      const r = Math.hypot(nx, ny);
      const ang = Math.atan2(ny, nx);
      const emb = embossField[i];

      // Subtle micro grain (fast hash, no tileable FBM overhead on 512px)
      const grain = seededHash2D(x, y, 5407) - 0.5;
      const smoothMold = valueNoise2D(nx * 14 + 3.1, ny * 14 - 2.4, 5431) - 0.5;

      let baseR = 27;
      let baseG = 29;
      let baseB = 32;
      let h = 0.50 + smoothMold * 0.025 + grain * 0.018;
      let rough = 0.60 + smoothMold * 0.04 + grain * 0.02;
      let ao = 0.94;

      if (r < 0.555) {
        // Inner bead cutout cavity shadow
        baseR = 12;
        baseG = 13;
        baseB = 15;
        h = 0.08;
        rough = 0.90;
        ao = 0.28;
      } else if (r < 0.618) {
        // Rim-protector lip contour & recessed crease
        const lipArch = Math.sin(((r - 0.555) / 0.063) * Math.PI);
        baseR = 26 + lipArch * 5;
        baseG = 28 + lipArch * 5;
        baseB = 31 + lipArch * 5;
        h = 0.42 + lipArch * 0.30;
        rough = lerp(0.66, 0.56, lipArch);
        const crease = 1 - smoothstep(0.0, 0.012, Math.abs(r - 0.615));
        ao = 0.92 - crease * 0.34;
        h -= crease * 0.14;
      } else if (r <= 0.878) {
        // Main sidewall band with subtle velvet-touch micro-serrated side arcs
        const arcMask =
          smoothstep(0.684, 0.700, r) *
          (1 - smoothstep(0.836, 0.852, r)) *
          smoothstep(0.28, 0.44, Math.abs(Math.sin(ang * 2.0)));
        // Fine radial mold-line seams every 15 degrees
        const moldPhase = Math.abs((((ang + Math.PI) / (Math.PI * 2)) * 24) % 1 - 0.5);
        const moldLine = 1 - smoothstep(0.008, 0.024, moldPhase);

        const velvet = arcMask * (0.5 + 0.5 * Math.sin(ang * 240.0 + r * 40.0));
        const tonal = 27.5 + smoothMold * 3.0 + grain * 2.0 - velvet * 4.0;
        baseR = tonal;
        baseG = tonal + 1.2;
        baseB = tonal + 3.0;

        h += moldLine * 0.032 - velvet * 0.045;
        // Satin-matte vulcanized sidewall rubber (0.56..0.66)
        rough = clamp01(0.59 + velvet * 0.07 + smoothMold * 0.03 - moldLine * 0.02);
        ao = 0.95 - velvet * 0.08;
      } else if (r <= 0.985) {
        // Molded shoulder buttress blocks linking into tire tread
        const shT = (r - 0.878) / 0.107;
        const blockAng = (((ang + Math.PI) / (Math.PI * 2)) * 36) % 1;
        const lugEdge = Math.min(blockAng, 1 - blockAng);
        const lug = smoothstep(0.08, 0.17, lugEdge);
        const stepDark = lerp(0.72, 1.0, lug);
        const tonal = (26 + shT * 3 + smoothMold * 3) * stepDark;
        baseR = tonal;
        baseG = tonal + 1;
        baseB = tonal + 2.5;
        h = 0.40 + lug * 0.28 + (1 - shT) * 0.06;
        rough = lerp(0.76, 0.62, lug);
        ao = lerp(0.58, 0.96, lug);
      } else {
        // Outer transition edge uniform matte rubber
        baseR = 26;
        baseG = 28;
        baseB = 31;
        h = 0.52;
        rough = 0.82;
        ao = 0.86;
      }

      // Compute tight micro-AO halo around raised embossed letters & ribs
      if (emb < 0.85 && x >= 2 && x < size - 2 && y >= 2 && y < size - 2) {
        const nbMax = Math.max(
          embossField[i - 2],
          embossField[i + 2],
          embossField[i - size * 2],
          embossField[i + size * 2]
        );
        const edgeHalo = Math.max(0, nbMax - emb);
        if (edgeHalo > 0.08) {
          ao *= 1 - clamp01(edgeHalo) * 0.36;
          baseR -= edgeHalo * 4.5;
          baseG -= edgeHalo * 4.5;
          baseB -= edgeHalo * 4.5;
        }
      }

      // Apply raised embossed typography & ribs cleanly across albedo, height, roughness, and AO
      if (emb > 0.01) {
        baseR = lerp(baseR, 44, emb * 0.88);
        baseG = lerp(baseG, 46, emb * 0.88);
        baseB = lerp(baseB, 49, emb * 0.88);
        h += emb * 0.42;
        rough = lerp(rough, 0.50, emb * 0.82); // slight satin crest sheen catches grazing sun
        ao = lerp(ao, 1.0, emb * 0.65);
      }

      writePixel(data, idx, baseR, baseG, baseB, 255);
      heights[i] = clamp01(h);
      roughField[i] = clamp01(rough);
      aoField[i] = clamp01(ao);
    }
  }

  ctx.putImageData(img, 0, 0);
  const swNormal = createNormalMapFromHeight(heights, size, 3.6);
  swNormal.wrapS = THREE.ClampToEdgeWrapping;
  swNormal.wrapT = THREE.ClampToEdgeWrapping;

  tireSidewallCache = {
    map: makeCanvasTexture(canvas, true, THREE.ClampToEdgeWrapping, 8),
    normalMap: swNormal,
    roughnessMap: makeGrayscaleTextureFromField(roughField, size, THREE.ClampToEdgeWrapping, 8),
    aoMap: makeGrayscaleTextureFromField(aoField, size, THREE.ClampToEdgeWrapping, 8, 0)
  };
  return tireSidewallCache;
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

// ---------------------------------------------------------------------------
// 4b. Real Production WebP PBR Asset Loader & Tri-Planar Terrain Shader
// ---------------------------------------------------------------------------

export interface RealWorldTextures {
  cliffRockAlbedo: THREE.Texture;
  cliffRockNormal: THREE.Texture;
  cliffRockRough: THREE.Texture;
  mountainGroundAlbedo: THREE.Texture;
  mountainGroundNormal: THREE.Texture;
  mountainGroundRough: THREE.Texture;
  asphaltRoadAlbedo: THREE.Texture;
  asphaltRoadNormal: THREE.Texture;
  asphaltRoadRough: THREE.Texture;
  pineBarkAlbedo: THREE.Texture;
  pineBarkNormal: THREE.Texture;
  pineBarkRough: THREE.Texture;
  pineBough: THREE.Texture;
  grassTuft: THREE.Texture;
}

let realWorldTexturesCache: RealWorldTextures | null = null;

function createFallbackDataTexture(
  r: number,
  g: number,
  b: number,
  a: number,
  isSRGB: boolean,
  wrapMode: THREE.Wrapping
): THREE.DataTexture {
  const data = new Uint8Array([
    r, g, b, a,
    r, g, b, a,
    r, g, b, a,
    r, g, b, a
  ]);
  const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = wrapMode;
  tex.wrapT = wrapMode;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function loadWebPTexture(
  loader: THREE.TextureLoader | null,
  url: string,
  isSRGB: boolean,
  wrapMode: THREE.Wrapping,
  fallbackRgba: [number, number, number, number]
): THREE.Texture {
  if (!loader || typeof document === 'undefined' || typeof Image === 'undefined') {
    return createFallbackDataTexture(
      fallbackRgba[0],
      fallbackRgba[1],
      fallbackRgba[2],
      fallbackRgba[3],
      isSRGB,
      wrapMode
    );
  }

  // Use TextureLoader.load() directly so Three.js WebGL2 allocates immutable texStorage2D
  // ONCE at the decoded WebP dimensions (avoiding glTexSubImage2D overflow from 2x2 placeholders).
  const tex = loader.load(url);
  tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = wrapMode;
  tex.wrapT = wrapMode;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Cached loader for real WebP PBR environment textures under `/textures/*.webp`.
 * Falls back safely to tiny 2x2 `DataTexture` handles in headless Node verification scripts.
 */
export function getRealWorldTextures(): RealWorldTextures {
  if (realWorldTexturesCache) return realWorldTexturesCache;

  const canLoadBrowser =
    typeof window !== 'undefined' && typeof Image !== 'undefined' && typeof document !== 'undefined';
  const loader = canLoadBrowser ? new THREE.TextureLoader() : null;

  realWorldTexturesCache = {
    cliffRockAlbedo: loadWebPTexture(loader, '/textures/cliff_rock_albedo.webp', true, THREE.RepeatWrapping, [152, 134, 114, 255]),
    cliffRockNormal: loadWebPTexture(loader, '/textures/cliff_rock_normal.webp', false, THREE.RepeatWrapping, [128, 128, 255, 255]),
    cliffRockRough: loadWebPTexture(loader, '/textures/cliff_rock_rough.webp', false, THREE.RepeatWrapping, [224, 224, 224, 255]),
    mountainGroundAlbedo: loadWebPTexture(loader, '/textures/mountain_ground_albedo.webp', true, THREE.RepeatWrapping, [166, 136, 102, 255]),
    mountainGroundNormal: loadWebPTexture(loader, '/textures/mountain_ground_normal.webp', false, THREE.RepeatWrapping, [128, 128, 255, 255]),
    mountainGroundRough: loadWebPTexture(loader, '/textures/mountain_ground_rough.webp', false, THREE.RepeatWrapping, [235, 235, 235, 255]),
    asphaltRoadAlbedo: loadWebPTexture(loader, '/textures/asphalt_road_albedo.webp', true, THREE.RepeatWrapping, [68, 70, 72, 255]),
    asphaltRoadNormal: loadWebPTexture(loader, '/textures/asphalt_road_normal.webp', false, THREE.RepeatWrapping, [128, 128, 255, 255]),
    asphaltRoadRough: loadWebPTexture(loader, '/textures/asphalt_road_rough.webp', false, THREE.RepeatWrapping, [215, 215, 215, 255]),
    pineBarkAlbedo: loadWebPTexture(loader, '/textures/pine_bark_albedo.webp', true, THREE.RepeatWrapping, [92, 64, 48, 255]),
    pineBarkNormal: loadWebPTexture(loader, '/textures/pine_bark_normal.webp', false, THREE.RepeatWrapping, [128, 128, 255, 255]),
    pineBarkRough: loadWebPTexture(loader, '/textures/pine_bark_rough.webp', false, THREE.RepeatWrapping, [235, 235, 235, 255]),
    pineBough: loadWebPTexture(loader, '/textures/pine_bough.webp', true, THREE.ClampToEdgeWrapping, [58, 92, 52, 0]),
    grassTuft: loadWebPTexture(loader, '/textures/grass_tuft.webp', true, THREE.ClampToEdgeWrapping, [170, 152, 112, 0])
  };
  return realWorldTexturesCache;
}

/**
 * Injects GPU World-Space Tri-Planar rock & ground blending into a `MeshStandardMaterial`
 * via composable `onBeforeCompile` chaining (safe with `applyVolumetricHaze`).
 * Samples `cliffTex` on steep rock walls (`smoothstep(0.84, 0.56, vTriNorm.y)`) and
 * `groundTex` on gentle hillsides/verges with a dual-scale macro/micro mix (0.045 + 0.011).
 */
export function applyTriplanarTerrainShader(
  mat: THREE.MeshStandardMaterial,
  cliffTex: THREE.Texture,
  groundTex: THREE.Texture,
  enabled: boolean
): void {
  const ud = mat.userData as ApexShaderUserData;
  if (!ud.__apexTriplanarUniforms) {
    ud.__apexTriplanarUniforms = {
      uTriCliffMap: { value: cliffTex },
      uTriGroundMap: { value: groundTex },
      uTriEnabled: { value: enabled ? 1.0 : 0.0 }
    };
  } else {
    ud.__apexTriplanarUniforms.uTriCliffMap.value = cliffTex;
    ud.__apexTriplanarUniforms.uTriGroundMap.value = groundTex;
    ud.__apexTriplanarUniforms.uTriEnabled.value = enabled ? 1.0 : 0.0;
  }

  if (!enabled) return;

  chainMaterialShader(mat, 'apex_triplanar_terrain_v1', (shader) => {
    const uniforms = ud.__apexTriplanarUniforms!;
    shader.uniforms.uTriCliffMap = uniforms.uTriCliffMap;
    shader.uniforms.uTriGroundMap = uniforms.uTriGroundMap;
    shader.uniforms.uTriEnabled = uniforms.uTriEnabled;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTriPos;
varying vec3 vTriNorm;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vec4 _wp_tri = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  _wp_tri = batchingMatrix * _wp_tri;
#endif
#ifdef USE_INSTANCING
  _wp_tri = instanceMatrix * _wp_tri;
#endif
_wp_tri = modelMatrix * _wp_tri;
vTriPos = _wp_tri.xyz;
vec3 _wn_tri = objectNormal;
#ifdef USE_INSTANCING
  _wn_tri = mat3( instanceMatrix ) * _wn_tri;
#endif
vTriNorm = normalize( mat3( modelMatrix ) * _wn_tri );`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uTriCliffMap;
uniform sampler2D uTriGroundMap;
uniform float uTriEnabled;
varying vec3 vTriPos;
varying vec3 vTriNorm;
vec3 _triSample( sampler2D tex, vec3 p, vec3 w, float s ) {
  vec3 cx = texture2D( tex, p.zy * s ).rgb;
  vec3 cy = texture2D( tex, p.xz * s ).rgb;
  vec3 cz = texture2D( tex, p.xy * s ).rgb;
  return cx * w.x + cy * w.y + cz * w.z;
}
float _triHash( vec2 p ) {
  return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453123 );
}
float _triNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( _triHash( i ), _triHash( i + vec2( 1.0, 0.0 ) ), f.x ),
    mix( _triHash( i + vec2( 0.0, 1.0 ) ), _triHash( i + vec2( 1.0, 1.0 ) ), f.x ),
    f.y
  );
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
if ( uTriEnabled > 0.5 ) {
  vec3 _tN = normalize( vTriNorm );
  float _slopeCliff = smoothstep( 0.84, 0.56, _tN.y );

  vec3 _gndCol = vec3( 0.5 );
  if ( _slopeCliff < 0.98 ) {
    vec3 _gMicro = texture2D( uTriGroundMap, vTriPos.xz * 0.044 ).rgb;
    vec3 _gMacro = texture2D( uTriGroundMap, vTriPos.xz * 0.011 + vec2( 0.31, 0.17 ) ).rgb;
    _gndCol = mix( _gMicro, _gMacro, 0.44 );
  }

  vec3 _cliffCol = _gndCol;
  if ( _slopeCliff > 0.02 ) {
    vec3 _tW = pow( abs( _tN ), vec3( 4.0 ) );
    _tW /= max( _tW.x + _tW.y + _tW.z, 1e-5 );
    _cliffCol = _triSample( uTriCliffMap, vTriPos, _tW, 0.036 );
  }

  vec3 _triBase = mix( _gndCol, _cliffCol, _slopeCliff );

  float _mBreak = _triNoise( vTriPos.xz * 0.0085 + 2.3 );
  float _strata = sin( vTriPos.y * 0.34 + _mBreak * 4.2 ) * 0.5 + 0.5;
  float _strataAmt = mix( 0.03, 0.16, _slopeCliff );
  _triBase *= ( 0.90 + _mBreak * 0.16 + ( _strata - 0.5 ) * _strataAmt );

  // Combine subtly with vertex-color biome tint (coastal sand, limestone peak, gully AO)
  diffuseColor.rgb = _triBase * mix( vec3( 1.0 ), diffuseColor.rgb * 1.12, 0.78 );
}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
if ( uTriEnabled > 0.5 ) {
  float _rSlope = smoothstep( 0.84, 0.56, normalize( vTriNorm ).y );
  roughnessFactor = clamp( mix( max( roughnessFactor, 0.88 ), 0.96, _rSlope * 0.72 ), 0.82, 0.98 );
}`
      );
  });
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
// 7. Time-of-Day Moods & Reflections (Procedural HDR PMREM Environment)
// ---------------------------------------------------------------------------

/**
 * Returns physically calibrated daytime/golden-hour lighting, sky scatter,
 * cloud tinting, fog, water tint, and exposure presets for a given track.
 */
export function getTimeOfDayLighting(
  tod: TimeOfDay,
  trackDef: TrackLightingPalette,
  weather: WeatherMode = 'clear'
): TimeOfDayLighting {
  let base: TimeOfDayLighting;

  if (tod === 'sunrise') {
    base = {
      tod: 'sunrise',
      weather,
      sunDir: new THREE.Vector3(0.58, 0.24, -0.78).normalize(),
      sunColor: 0xffcfa0,
      sunIntensity: 2.55,
      hemiSkyColor: 0xcbd8f4,
      hemiGroundColor: mixHex(trackDef.terrainColor, 0x7c5a52, 0.35),
      hemiIntensity: 0.88,
      skyTop: 0x2a569c,
      skyHorizon: 0xf8c7a4,
      fogColor: 0xdac4ba,
      fogDensityScale: 0.92,
      cloudTintTop: 0xffe2d2,
      cloudTintBottom: 0x6b6a8c,
      cloudDensity: 0.60,
      waterTint: mixHex(trackDef.waterColor, 0x3b6e8c, 0.38),
      exposure: 1.07
    };
  } else if (tod === 'sunset') {
    base = {
      tod: 'sunset',
      weather,
      sunDir: new THREE.Vector3(-0.64, 0.20, -0.74).normalize(),
      sunColor: 0xffa558,
      sunIntensity: 2.70,
      hemiSkyColor: 0x7c90c2,
      hemiGroundColor: mixHex(trackDef.terrainColor, 0x6b3e2a, 0.45),
      hemiIntensity: 0.82,
      skyTop: 0x1b3674,
      skyHorizon: 0xf59d63,
      fogColor: 0xd4a080,
      fogDensityScale: 0.96,
      cloudTintTop: 0xffc48a,
      cloudTintBottom: 0x494468,
      cloudDensity: 0.65,
      waterTint: mixHex(trackDef.waterColor, 0x224a6e, 0.42),
      exposure: 1.08
    };
  } else if (tod === 'night') {
    base = {
      tod: 'night',
      weather,
      sunDir: new THREE.Vector3(-0.38, 0.34, -0.86).normalize(),
      sunColor: 0x9bb8eb,
      sunIntensity: 0.58,
      hemiSkyColor: 0x253c66,
      hemiGroundColor: 0x0f1624,
      hemiIntensity: 0.52,
      skyTop: 0x050a16,
      skyHorizon: 0x11213d,
      fogColor: 0x0c162a,
      fogDensityScale: 0.95,
      cloudTintTop: 0x1c2c4c,
      cloudTintBottom: 0x0c1424,
      cloudDensity: 0.52,
      waterTint: mixHex(trackDef.waterColor, 0x08182b, 0.68),
      exposure: 1.05
    };
  } else {
    base = {
      tod: 'day',
      weather,
      sunDir: new THREE.Vector3(0.48, 0.44, -0.76).normalize(),
      sunColor: 0xfff2dc,
      sunIntensity: 3.75,
      hemiSkyColor: 0xc6e2ff,
      hemiGroundColor: mixHex(trackDef.terrainColor, 0x6f5a40, 0.28),
      hemiIntensity: 0.78,
      skyTop: 0x1b62b5,
      skyHorizon: mixHex(trackDef.skyHorizon, 0xcbe4fa, 0.55),
      fogColor: mixHex(trackDef.fogColor, 0xb6d4ee, 0.50),
      fogDensityScale: 0.62,
      cloudTintTop: 0xfffaf2,
      cloudTintBottom: 0x667f9e,
      cloudDensity: 0.48,
      waterTint: trackDef.waterColor,
      exposure: 1.06
    };
  }

  if (weather === 'rain') {
    const isNight = tod === 'night';
    return {
      ...base,
      weather: 'rain',
      sunIntensity: base.sunIntensity * (isNight ? 0.80 : 0.52),
      hemiIntensity: base.hemiIntensity * (isNight ? 1.08 : 0.90),
      hemiSkyColor: mixHex(base.hemiSkyColor, isNight ? 0x1e304f : 0x7b90a6, 0.48),
      skyTop: mixHex(base.skyTop, isNight ? 0x070e1c : 0x34465a, 0.56),
      skyHorizon: mixHex(base.skyHorizon, isNight ? 0x142238 : 0x6e8094, 0.58),
      fogColor: mixHex(base.fogColor, isNight ? 0x0f1a2d : 0x738498, 0.62),
      fogDensityScale: base.fogDensityScale * (isNight ? 1.28 : 1.38),
      cloudTintTop: mixHex(base.cloudTintTop, isNight ? 0x1e2c44 : 0x8696a8, 0.55),
      cloudTintBottom: mixHex(base.cloudTintBottom, isNight ? 0x0b1220 : 0x3b485a, 0.58),
      cloudDensity: Math.min(0.96, Math.max(0.86, base.cloudDensity + 0.34)),
      waterTint: mixHex(base.waterTint, isNight ? 0x081524 : 0x263b4d, 0.45),
      exposure: base.exposure * (isNight ? 1.03 : 0.99)
    };
  }

  return base;
}

/**
 * Generates a realistic outdoor sky/horizon/sun/cloud/mountain/city-skyline/road HDR
 * environment map processed through `PMREMGenerator` so 3-layer car paint,
 * windshields, and chrome reflect authentic day, golden-hour, night, and rain vistas.
 */
export function createDaytimeEnvMap(
  renderer: THREE.WebGLRenderer,
  opts: DaytimeEnvOptions
): THREE.Texture {
  const res = Math.min(512, Math.max(64, Math.round(opts.size ?? 256)));
  const tod: TimeOfDay = opts.timeOfDay ?? 'day';
  const weather: WeatherMode = opts.weather ?? 'clear';
  const mood = getTimeOfDayLighting(
    tod,
    {
      skyTop: opts.skyTop,
      skyHorizon: opts.skyHorizon,
      fogColor: opts.skyHorizon,
      terrainColor: opts.groundColor,
      waterColor: 0x1e6f9f
    },
    weather
  );

  const rawSun = opts.sunDir ? opts.sunDir.clone() : mood.sunDir.clone();
  const sunDir = rawSun.lengthSq() > 1e-6 ? rawSun.normalize() : mood.sunDir.clone();
  const skyTopCol = new THREE.Color(opts.skyTop);
  const skyHorizonCol = new THREE.Color(opts.skyHorizon);
  const groundCol = new THREE.Color(opts.groundColor);
  const sunCol = new THREE.Color(opts.sunColor ?? mood.sunColor);
  const cloudTintTopCol = new THREE.Color(opts.cloudTintTop ?? mood.cloudTintTop);
  const cloudTintBottomCol = new THREE.Color(opts.cloudTintBottom ?? mood.cloudTintBottom);
  const cloudDensity = clamp01(opts.cloudDensity ?? mood.cloudDensity);
  const goldenFactor = tod === 'sunset' ? 1.0 : tod === 'sunrise' ? 0.78 : 0.0;
  const nightFactor = tod === 'night' ? 1.0 : 0.0;
  const rainFactor = weather === 'rain' ? 1.0 : 0.0;

  const envScene = new THREE.Scene();
  const skyGeo = new THREE.SphereGeometry(20, 48, 32);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uSkyTop: { value: skyTopCol },
      uSkyHorizon: { value: skyHorizonCol },
      uGroundColor: { value: groundCol },
      uSunColor: { value: sunCol },
      uSunDir: { value: sunDir },
      uCloudTintTop: { value: cloudTintTopCol },
      uCloudTintBottom: { value: cloudTintBottomCol },
      uCloudDensity: { value: cloudDensity },
      uGolden: { value: goldenFactor },
      uNight: { value: nightFactor },
      uRain: { value: rainFactor }
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSkyTop;
      uniform vec3 uSkyHorizon;
      uniform vec3 uGroundColor;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      uniform vec3 uCloudTintTop;
      uniform vec3 uCloudTintBottom;
      uniform float uCloudDensity;
      uniform float uGolden;
      uniform float uNight;
      uniform float uRain;
      varying vec3 vDir;

      // Sin-free precision hash for artifact-free HDR cloud & ridge generation
      float _envHash( vec2 p ) {
        vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
        p3 += dot( p3, p3.yzx + 33.33 );
        return fract( ( p3.x + p3.y ) * p3.z );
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

      float _envFbm( vec2 p ) {
        float sum = 0.0;
        float amp = 0.5;
        mat2 rot = mat2( 0.80, -0.60, 0.60, 0.80 );
        for ( int i = 0; i < 4; i ++ ) {
          sum += _envNoise( p ) * amp;
          p = rot * p * 2.04 + vec2( 7.3, -4.1 );
          amp *= 0.5;
        }
        return sum;
      }

      void main() {
        vec3 d = length( vDir ) > 1e-5 ? normalize( vDir ) : vec3( 0.0, 1.0, 0.0 );
        vec3 sDir = length( uSunDir ) > 1e-5 ? normalize( uSunDir ) : normalize( vec3( 0.42, 0.58, -0.70 ) );
        float h = d.y;
        float sunAmt = clamp( dot( d, sDir ), 0.0, 1.0 );
        float sunVis = ( 1.0 - uNight * 0.86 ) * ( 1.0 - uRain * 0.84 );

        // Pole-safe azimuth for seamless 360-degree mountain & coastal horizon strips
        float az = atan( d.z, abs( d.x ) + abs( d.z ) < 1e-5 ? 1e-5 : d.x );
        float sAz = atan( sDir.z, abs( sDir.x ) + abs( sDir.z ) < 1e-5 ? 1e-5 : sDir.x );
        float azCos = cos( az - sAz );
        float mieHoriz = pow( max( azCos * 0.5 + 0.5, 0.0001 ), mix( 4.0, 2.8, uGolden ) );
        float antiSun = clamp( ( -azCos ) * 0.5 + 0.5, 0.0, 1.0 );

        vec3 col;
        if ( h >= 0.0 ) {
          // 1) Rayleigh zenith-to-horizon scatter with golden-hour optical depth warmth
          float zExp = mix( 0.46, 0.36, uGolden );
          float zenithT = pow( clamp( h, 0.0001, 1.0 ), zExp );
          vec3 deepZenith = uSkyTop * mix( vec3( 0.88, 0.95, 1.12 ), vec3( 0.82, 0.88, 1.14 ), uGolden );
          vec3 beltOfVenus = mix( uSkyHorizon, mix( uSkyTop, uSkyHorizon, 0.52 ), antiSun * uGolden * 0.45 );
          vec3 warmHorizon = mix(
            beltOfVenus * mix( 1.06, 0.95, uNight ),
            uSunColor * mix( 1.14, 1.32, uGolden ),
            mieHoriz * mix( 0.32, 0.56, uGolden ) * sunVis
          );
          col = mix( warmHorizon, deepZenith, zenithT );

          // Crisp Mie forward-scattering solar/lunar halo around sun/moon azimuth
          col += uSunColor * pow( max( sunAmt, 0.0001 ), 8.0 ) * mix( 0.40, 0.62, uGolden ) * sunVis;
          col += uSunColor * pow( max( sunAmt, 0.0001 ), 44.0 ) * mix( 0.82, 1.18, uGolden ) * sunVis;

          // 2) High-altitude wispy cirrus ribbons + sculpted volumetric cumulus clouds
          float rEarth = 24.0;
          float cAlt = 1.65;
          float tShell = sqrt( max( rEarth * rEarth * h * h + 2.0 * rEarth * cAlt + cAlt * cAlt, 0.0 ) ) - rEarth * h;
          vec2 cuv = d.xz * tShell * 0.24;

          vec2 cirrusUv = d.xz * ( tShell * 0.16 ) * vec2( 0.85, 2.25 );
          float cirrus = smoothstep( 0.54, 0.85, _envFbm( cirrusUv + vec2( 2.4, -1.3 ) ) );
          float cirrusMask = cirrus * smoothstep( 0.04, 0.24, h ) * ( 1.0 - smoothstep( 0.72, 0.98, h ) );
          vec3 cirrusCol = mix( uCloudTintBottom * 1.18, mix( uCloudTintTop, uSunColor * 1.55, 0.45 + 0.35 * uGolden ), 0.52 + 0.40 * sunAmt * sunVis );
          col = mix( col, cirrusCol, cirrusMask * ( 0.24 + uCloudDensity * 0.22 ) );

          float warp = _envFbm( cuv * 0.62 + vec2( -1.8, 3.1 ) ) * 0.55;
          float cBase = _envFbm( cuv + vec2( warp, -warp * 0.7 ) );
          float cDetail = _envFbm( cuv * 2.15 + vec2( 4.2, -2.1 ) );
          float covLo = mix( 0.62, 0.38, uCloudDensity );
          float cDensity = smoothstep( covLo, covLo + 0.30, cBase * 0.74 + cDetail * 0.26 );

          // Directional Beer-Lambert self-shadowing + Henyey-Greenstein silver lining
          vec2 sStep = sDir.xz / max( length( sDir.xz ), 0.12 ) * 0.24;
          float cTowardSun = _envFbm( cuv + vec2( warp, -warp * 0.7 ) + sStep );
          float dDiff = clamp( ( cTowardSun - cBase ) * 2.6 + 0.42, 0.0, 2.2 );
          float transmittance = exp( -dDiff * 1.25 );
          float hgBase = max( 1.0 + 0.49 - 1.4 * sunAmt, 0.001 );
          float silver = clamp( 0.51 / ( 4.0 * 3.14159265 * pow( hgBase, 1.5 ) ) * 0.55, 0.0, 1.15 ) * sunVis;

          vec3 cloudShadow = uCloudTintBottom * mix( 0.62, 0.56, uGolden );
          vec3 cloudTop = mix( uCloudTintTop * mix( 1.32, 1.05, uNight ), uSunColor * mix( 1.85, 0.95, uNight ), ( 0.28 + 0.44 * uGolden + 0.22 * sunAmt ) * mix( 1.0, 0.5, uRain ) );
          vec3 cloudCol = mix( cloudShadow, cloudTop, clamp( transmittance * 0.85 + h * 0.18, 0.0, 1.0 ) );
          cloudCol += uSunColor * silver * ( 1.0 - cDensity * 0.45 ) * mix( 0.45, 0.92, uGolden );
          float cloudFade = smoothstep( 0.03, 0.20, h ) * ( 1.0 - smoothstep( 0.82, 0.99, h ) * 0.25 );
          col = mix( col, cloudCol, cDensity * cloudFade * mix( 0.72, 0.88, uCloudDensity ) );

          // 3) HDR solar/lunar corona & crisp disc for clearcoat specular pinpoints
          col += uSunColor * pow( max( sunAmt, 0.0001 ), 120.0 ) * 1.65 * sunVis;
          col += uSunColor * smoothstep( 0.9968, 0.9992, sunAmt ) * mix( 5.4, 1.35, uNight ) * ( 1.0 - uRain * 0.88 );

          // 4) Layered coastal-mountain & urban tower skyline silhouettes along horizon
          float coastOpen = smoothstep( 0.15, 0.65, sin( az - 0.55 ) );
          float ridgeFar = ( 0.068 + 0.032 * sin( az * 2.0 + 0.8 ) + 0.018 * sin( az * 5.0 - 0.6 ) + 0.012 * _envNoise( vec2( az * 4.5, 1.7 ) ) ) * ( 1.0 - coastOpen * 0.78 );
          float ridgeNear = ( 0.034 + 0.018 * sin( az * 3.0 - 1.2 ) + 0.012 * cos( az * 9.0 + 0.4 ) + 0.009 * _envNoise( vec2( az * 8.5, 5.2 ) ) ) * ( 1.0 - coastOpen * 0.86 );

          if ( h < ridgeFar ) {
            vec3 farMtn = mix( uSkyTop * 0.28, uSkyHorizon * 0.68, 0.52 + 0.20 * uGolden );
            col = mix( farMtn, col, smoothstep( ridgeFar - 0.010, ridgeFar + 0.004, h ) );
          }
          if ( h < ridgeNear ) {
            vec3 nearMtn = mix( uGroundColor * 0.28, vec3( 0.08, 0.11, 0.16 ), 0.58 + 0.25 * uNight );
            float rimLit = smoothstep( ridgeNear - 0.012, ridgeNear, h ) * mieHoriz * sunVis;
            nearMtn += uSunColor * rimLit * mix( 0.18, 0.36, uGolden );
            col = mix( nearMtn, col, smoothstep( ridgeNear - 0.006, ridgeNear + 0.002, h ) );
          }

          // Night & dusk architectural city lights + streetlamp specular strips for car clearcoat reflections
          if ( uNight > 0.05 && h < 0.11 ) {
            float towerSlot = floor( ( az + 3.14159265 ) * 24.0 );
            float towerH = 0.022 + _envHash( vec2( towerSlot, 3.1 ) ) * 0.072;
            if ( h < towerH ) {
              float winGridX = fract( ( az + 3.14159265 ) * 190.0 );
              float winGridY = fract( h * 260.0 );
              float winMask = step( 0.22, winGridX ) * step( winGridX, 0.78 ) * step( 0.25, winGridY ) * step( winGridY, 0.80 );
              float roomOn = step( 0.42, _envHash( vec2( floor( ( az + 3.14159265 ) * 190.0 ), floor( h * 260.0 ) ) ) );
              float tempMix = _envHash( vec2( towerSlot, 9.7 ) );
              vec3 winCol = mix( vec3( 2.15, 1.48, 0.82 ), vec3( 1.15, 1.45, 1.95 ), tempMix * 0.55 );
              col = mix( col * 0.35, winCol, winMask * roomOn * uNight * 0.85 );
            }
            // Overhead streetlamp specular pinpoints at h ~ 0.055 so hood/roof reflect passing luminaire ribbons
            float lampAz = smoothstep( 0.90, 0.99, cos( az * 14.0 ) );
            float lampEl = exp( -pow( ( h - 0.052 ) * 48.0, 2.0 ) );
            col += vec3( 2.6, 2.15, 1.55 ) * lampAz * lampEl * uNight;
          }

          // Sunlit coastal ocean horizon glint inside the open bay sector
          if ( h < 0.016 && coastOpen > 0.05 ) {
            vec3 seaDeep = mix( vec3( 0.05, 0.24, 0.40 ), vec3( 0.02, 0.06, 0.13 ), max( uGolden * 0.6, uNight ) );
            vec3 seaLit = mix( uSkyHorizon * 0.58, uSunColor * 0.72, uGolden );
            vec3 seaStrip = mix( seaDeep, seaLit, mieHoriz * 0.58 * sunVis );
            seaStrip += uSunColor * pow( max( azCos * 0.5 + 0.5, 0.0001 ), 38.0 ) * mix( 0.95, 1.45, uGolden ) * sunVis;
            col = mix( col, seaStrip, coastOpen * ( 1.0 - smoothstep( 0.003, 0.016, h ) ) * 0.80 );
          }
        } else {
          // 5) Below-horizon: crisp dark-slate asphalt ground bounce + wet streetlamp reflection streaks
          float gGrad = clamp( -h * 2.8, 0.0, 1.0 );
          vec3 darkGround = mix( uGroundColor * 0.26, uGroundColor * 0.12, gGrad ) * mix( 1.0, 0.45, uNight );
          float coastOpen = smoothstep( 0.15, 0.65, sin( az - 0.55 ) );
          vec3 oceanRefl = mix( mix( vec3( 0.06, 0.25, 0.40 ), vec3( 0.03, 0.09, 0.18 ), max( uGolden, uNight ) ), vec3( 0.01, 0.04, 0.09 ), clamp( -h * 2.2, 0.0, 1.0 ) );
          oceanRefl += uSunColor * pow( max( azCos * 0.5 + 0.5, 0.0001 ), 34.0 ) * exp( -abs( h ) * 14.0 ) * mix( 0.85, 1.35, uGolden ) * sunVis;

          // Warm dark-slate highway asphalt ribbon running directly beneath the car
          float roadBand = ( 1.0 - smoothstep( 0.18, 0.34, abs( d.x ) ) ) * smoothstep( -0.015, -0.14, h );
          vec3 asphalt = vec3( 0.038, 0.042, 0.049 ) * mix( 1.0, 0.52, uRain );
          if ( uNight > 0.05 || uRain > 0.05 ) {
            float wetStreak = smoothstep( 0.82, 0.99, cos( az * 14.0 ) ) * exp( -abs( h ) * 10.0 );
            asphalt += vec3( 0.65, 0.48, 0.28 ) * wetStreak * ( uNight * 0.55 + uRain * 0.28 );
          }
          col = mix( darkGround, oceanRefl, coastOpen * ( 1.0 - smoothstep( 0.0, 0.45, -h ) ) * 0.72 );
          col = mix( col, asphalt, roadBand * 0.85 );

          // Crisp horizon reflection lip right below h = 0 for authentic automotive photography contrast
          float subRim = exp( -abs( h ) * 42.0 );
          col = mix( col, mix( uSkyHorizon * 0.42, uSunColor * 0.58, mieHoriz * 0.48 * sunVis ), subRim * 0.50 );
        }

        // Crisp photographic bright-to-dark horizon reflection band across car doors & fenders
        float hGlow = exp( -abs( max( h, 0.0 ) - 0.028 ) * 22.0 ) * smoothstep( -0.008, 0.012, h );
        vec3 hBandCol = mix(
          mix( uSkyHorizon * 1.32, uSunColor * 1.56, mieHoriz * ( 0.42 + 0.28 * uGolden ) * sunVis ),
          vec3( 0.52, 0.44, 0.38 ),
          uNight * 0.55
        );
        col = mix( col, hBandCol, hGlow * mix( 0.38, 0.48, uGolden ) * mix( 1.0, 0.65, uNight ) );

        // Final NaN/Inf safety clamp before CubeCamera -> PMREMGenerator
        if ( !( col.r >= 0.0 ) || !( col.g >= 0.0 ) || !( col.b >= 0.0 ) ) {
          col = vec3( 0.18, 0.28, 0.42 );
        }
        gl_FragColor = vec4( clamp( col, vec3( 0.0 ), vec3( 8.0 ) ), 1.0 );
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
 * Builds a coastal ocean material with tileable ripple normals, a 4-wave Gerstner
 * trochoidal vertex + analytical normal perturbation shader, Fresnel sky reflection,
 * sun specular glitter path, crest whitecap foam, and dual-layer animated Voronoi caustics.
 */
export function createCausticOceanMaterial(opts: CausticOceanOptions): CausticOceanHandle {
  const normalTex = getWaterNormalMap().clone();
  normalTex.needsUpdate = true;
  normalTex.repeat.set(22, 22);

  const initSunDir = opts.sunDir && opts.sunDir.lengthSq() > 1e-6
    ? opts.sunDir.clone().normalize()
    : new THREE.Vector3(0.42, 0.58, -0.70).normalize();
  const baseCaustics = opts.enabled ? 1.0 : 0.0;
  const initWaves = opts.waveEnabled ?? opts.enabled;

  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(opts.waterColor),
    roughness: 0.14,
    metalness: 0.08,
    normalMap: normalTex,
    normalScale: new THREE.Vector2(0.42, 0.42),
    envMapIntensity: 1.38
  });

  const uTime = { value: 0 };
  const uSunDir = { value: initSunDir };
  const uSunColor = { value: new THREE.Color(opts.sunColor ?? 0xfff5e0) };
  const uSkyHorizon = { value: new THREE.Color(opts.skyHorizon ?? 0xdbeafe) };
  const uWaveAmt = { value: initWaves ? 1.0 : 0.0 };
  const uCausticsAmt = { value: baseCaustics };

  chainMaterialShader(material, 'apex_caustic_ocean_v2', (shader) => {
    shader.uniforms.uApexWaterTime = uTime;
    shader.uniforms.uApexWaterSunDir = uSunDir;
    shader.uniforms.uApexWaterSunColor = uSunColor;
    shader.uniforms.uApexWaterSkyHorizon = uSkyHorizon;
    shader.uniforms.uApexWaterWaveAmt = uWaveAmt;
    shader.uniforms.uApexWaterCausticsAmt = uCausticsAmt;

    // 4-wave Gerstner / Trochoidal vertex displacement (smoothly distance-faded so
    // subdivided meshes roll naturally while large 1x1 horizon planes remain level)
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uApexWaterTime;
uniform float uApexWaterWaveAmt;

vec3 _apexGerstnerDisp( vec2 xz, float t ) {
  vec3 disp = vec3( 0.0 );
  // Wave 1: primary coastal swell (L=38m, A=0.54m, w=1.274, s=0.14)
  vec2 d1 = vec2( 0.841, 0.541 );
  float ph1 = dot( d1, xz ) * 0.16535 - t * 1.274;
  float c1 = cos( ph1 ) * 0.8467;
  disp.x += d1.x * c1;
  disp.z += d1.y * c1;
  disp.y += sin( ph1 ) * 0.54;

  // Wave 2: cross swell (L=23m, A=0.34m, w=1.637, s=0.11)
  vec2 d2 = vec2( -0.380, 0.925 );
  float ph2 = dot( d2, xz ) * 0.27318 - t * 1.637;
  float c2 = cos( ph2 ) * 0.4027;
  disp.x += d2.x * c2;
  disp.z += d2.y * c2;
  disp.y += sin( ph2 ) * 0.34;

  // Wave 3: wind chop (L=13.5m, A=0.17m, w=2.137, s=0.09)
  vec2 d3 = vec2( 0.610, -0.7924 );
  float ph3 = dot( d3, xz ) * 0.46542 - t * 2.137;
  float c3 = cos( ph3 ) * 0.1934;
  disp.x += d3.x * c3;
  disp.z += d3.y * c3;
  disp.y += sin( ph3 ) * 0.17;

  // Wave 4: short crest detail (L=7.4m, A=0.085m, w=2.886, s=0.08)
  vec2 d4 = vec2( -0.870, -0.493 );
  float ph4 = dot( d4, xz ) * 0.84908 - t * 2.886;
  float c4 = cos( ph4 ) * 0.0942;
  disp.x += d4.x * c4;
  disp.z += d4.y * c4;
  disp.y += sin( ph4 ) * 0.085;
  return disp;
}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
if ( uApexWaterWaveAmt > 0.001 ) {
  vec4 _wPos0 = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
    _wPos0 = batchingMatrix * _wPos0;
  #endif
  #ifdef USE_INSTANCING
    _wPos0 = instanceMatrix * _wPos0;
  #endif
  _wPos0 = modelMatrix * _wPos0;
  float _wCamDist = length( _wPos0.xz - cameraPosition.xz );
  float _wVertFade = 1.0 - smoothstep( 200.0, 560.0, _wCamDist );
  if ( _wVertFade > 0.001 ) {
    vec3 _wDisp = _apexGerstnerDisp( _wPos0.xz, uApexWaterTime ) * ( uApexWaterWaveAmt * _wVertFade );
    vec3 _localDisp = vec3(
      dot( modelMatrix[ 0 ].xyz, _wDisp ) / max( dot( modelMatrix[ 0 ].xyz, modelMatrix[ 0 ].xyz ), 1e-6 ),
      dot( modelMatrix[ 1 ].xyz, _wDisp ) / max( dot( modelMatrix[ 1 ].xyz, modelMatrix[ 1 ].xyz ), 1e-6 ),
      dot( modelMatrix[ 2 ].xyz, _wDisp ) / max( dot( modelMatrix[ 2 ].xyz, modelMatrix[ 2 ].xyz ), 1e-6 )
    );
    transformed += _localDisp;
  }
}`
      );

    injectWorldPosVarying(shader, 'vApexWaterWorldPos');

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uApexWaterTime;
uniform vec3 uApexWaterSunDir;
uniform vec3 uApexWaterSunColor;
uniform vec3 uApexWaterSkyHorizon;
uniform float uApexWaterWaveAmt;
uniform float uApexWaterCausticsAmt;
varying vec3 vApexWaterWorldPos;

float _apexWaterHash( vec2 p ) {
  vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
  p3 += dot( p3, p3.yzx + 33.33 );
  return fract( ( p3.x + p3.y ) * p3.z );
}

float _apexWaterNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( _apexWaterHash( i ), _apexWaterHash( i + vec2( 1.0, 0.0 ) ), u.x ),
    mix( _apexWaterHash( i + vec2( 0.0, 1.0 ) ), _apexWaterHash( i + vec2( 1.0, 1.0 ) ), u.x ),
    u.y
  );
}

vec2 _apexCausticHash22( vec2 p ) {
  vec3 p3 = fract( vec3( p.xyx ) * vec3( 0.1031, 0.1030, 0.0973 ) );
  p3 += dot( p3, p3.yzx + 33.33 );
  return fract( ( p3.xx + p3.yz ) * p3.zy );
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
}

struct _ApexWaveEval {
  vec3 normalW;
  float height;
  float crest;
};

_ApexWaveEval _apexEvalGerstnerFS( vec2 xz, float t, float camDist ) {
  float swellFade = exp( -camDist * 0.00055 );
  float chopFade = exp( -camDist * 0.0018 );

  vec2 d1 = vec2( 0.841, 0.541 );
  float ph1 = dot( d1, xz ) * 0.16535 - t * 1.274;
  float sn1 = sin( ph1 ); float cs1 = cos( ph1 );
  float a1 = 0.54 * swellFade; float ka1 = 0.08929 * swellFade; float s1 = 0.14 * swellFade;

  vec2 d2 = vec2( -0.380, 0.925 );
  float ph2 = dot( d2, xz ) * 0.27318 - t * 1.637;
  float sn2 = sin( ph2 ); float cs2 = cos( ph2 );
  float a2 = 0.34 * swellFade; float ka2 = 0.09288 * swellFade; float s2 = 0.11 * swellFade;

  vec2 d3 = vec2( 0.610, -0.7924 );
  float ph3 = dot( d3, xz ) * 0.46542 - t * 2.137;
  float sn3 = sin( ph3 ); float cs3 = cos( ph3 );
  float a3 = 0.17 * chopFade; float ka3 = 0.07912 * chopFade; float s3 = 0.09 * chopFade;

  vec2 d4 = vec2( -0.870, -0.493 );
  float ph4 = dot( d4, xz ) * 0.84908 - t * 2.886;
  float sn4 = sin( ph4 ); float cs4 = cos( ph4 );
  float a4 = 0.085 * chopFade; float ka4 = 0.07217 * chopFade; float s4 = 0.08 * chopFade;

  float h = a1 * sn1 + a2 * sn2 + a3 * sn3 + a4 * sn4;
  vec3 tx = vec3(
    1.0 - ( s1 * d1.x * d1.x * sn1 + s2 * d2.x * d2.x * sn2 + s3 * d3.x * d3.x * sn3 + s4 * d4.x * d4.x * sn4 ),
    ka1 * d1.x * cs1 + ka2 * d2.x * cs2 + ka3 * d3.x * cs3 + ka4 * d4.x * cs4,
    -( s1 * d1.x * d1.y * sn1 + s2 * d2.x * d2.y * sn2 + s3 * d3.x * d3.y * sn3 + s4 * d4.x * d4.y * sn4 )
  );
  vec3 tz = vec3(
    -( s1 * d1.x * d1.y * sn1 + s2 * d2.x * d2.y * sn2 + s3 * d3.x * d3.y * sn3 + s4 * d4.x * d4.y * sn4 ),
    ka1 * d1.y * cs1 + ka2 * d2.y * cs2 + ka3 * d3.y * cs3 + ka4 * d4.y * cs4,
    1.0 - ( s1 * d1.y * d1.y * sn1 + s2 * d2.y * d2.y * sn2 + s3 * d3.y * d3.y * sn3 + s4 * d4.y * d4.y * sn4 )
  );
  vec3 nRaw = cross( tz, tx );
  float nLen = length( nRaw );
  vec3 nW = nLen > 1e-5 ? nRaw / nLen : vec3( 0.0, 1.0, 0.0 );
  float jac = tx.x * tz.z - tx.z * tz.x;
  float crest = clamp( ( 1.0 - jac ) * 1.65 + smoothstep( 0.24, 0.92, h ) * 0.55, 0.0, 1.0 );
  _ApexWaveEval res;
  res.normalW = nW;
  res.height = h;
  res.crest = crest;
  return res;
}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
float _apexWaveH = 0.0;
float _apexWaveCrest = 0.0;
float _apexWaterCamDist = length( vApexWaterWorldPos - cameraPosition );
if ( uApexWaterWaveAmt > 0.001 ) {
  _ApexWaveEval _wEval = _apexEvalGerstnerFS( vApexWaterWorldPos.xz, uApexWaterTime, _apexWaterCamDist );
  _apexWaveH = _wEval.height * uApexWaterWaveAmt;
  _apexWaveCrest = _wEval.crest * uApexWaterWaveAmt;
  vec3 _upRaw = ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz;
  vec3 _upV = length( _upRaw ) > 1e-5 ? normalize( _upRaw ) : vec3( 0.0, 1.0, 0.0 );
  vec3 _gRawV = ( viewMatrix * vec4( _wEval.normalW, 0.0 ) ).xyz;
  vec3 _gNormV = length( _gRawV ) > 1e-5 ? normalize( _gRawV ) : _upV;
  vec3 _rippleDelta = normal - _upV;
  float _capFade = exp( -_apexWaterCamDist * 0.0022 );
  vec3 _combN = mix( _upV, _gNormV, uApexWaterWaveAmt ) + _rippleDelta * mix( 0.55, 1.0, _capFade );
  normal = length( _combN ) > 1e-5 ? normalize( _combN ) : _upV;
}`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
if ( uApexWaterWaveAmt > 0.001 || uApexWaterCausticsAmt > 0.001 ) {
  vec2 _wUv = vApexWaterWorldPos.xz;
  float _fade = exp( -_apexWaterCamDist * 0.0019 );
  vec3 _sunW = length( uApexWaterSunDir ) > 1e-5 ? normalize( uApexWaterSunDir ) : normalize( vec3( 0.42, 0.58, -0.70 ) );
  vec3 _sunRawV = ( viewMatrix * vec4( _sunW, 0.0 ) ).xyz;
  vec3 _sunV = length( _sunRawV ) > 1e-5 ? normalize( _sunRawV ) : vec3( 0.0, 1.0, 0.0 );
  vec3 _nSafe = length( geometryNormal ) > 1e-5 ? normalize( geometryNormal ) : vec3( 0.0, 1.0, 0.0 );
  vec3 _vSafe = length( geometryViewDir ) > 1e-5 ? normalize( geometryViewDir ) : vec3( 0.0, 0.0, 1.0 );

  float _ndv = clamp( dot( _nSafe, _vSafe ), 0.0, 1.0 );
  // Schlick Fresnel calibrated for seawater (IOR 1.333 -> F0 = 0.02)
  float _fres = 0.02 + 0.98 * pow( clamp( 1.0 - _ndv, 0.0001, 1.0 ), 4.2 );

  if ( uApexWaterWaveAmt > 0.001 ) {
    // Deep teal-blue ocean trough absorption + turquoise backlit wave-crest subsurface glow
    float _troughMask = 1.0 - smoothstep( -0.55, 0.45, _apexWaveH );
    reflectedLight.directDiffuse *= mix( 1.0, 0.62, _troughMask * 0.65 * uApexWaterWaveAmt );
    reflectedLight.indirectDiffuse *= mix( 1.0, 0.58, _troughMask * 0.55 * uApexWaterWaveAmt );

    float _backSss = pow( clamp( dot( _vSafe, -_sunV + _nSafe * 0.52 ), 0.0001, 1.0 ), 3.2 );
    float _crestLift = smoothstep( -0.10, 0.62, _apexWaveH );
    vec3 _sssCol = vec3( 0.08, 0.64, 0.68 ) * ( 0.45 + 0.55 * clamp( dot( _sunW, vec3( 0.0, 1.0, 0.0 ) ) + 0.35, 0.0, 1.0 ) );
    reflectedLight.directDiffuse += _sssCol * _backSss * _crestLift * 0.42 * _fade * uApexWaterWaveAmt;

    // Crisp Fresnel sky reflection tinted toward horizon + subtle solar scatter
    float _sunGlance = pow( clamp( dot( -_vSafe, _sunV ), 0.0001, 1.0 ), 5.0 );
    vec3 _reflCol = mix( uApexWaterSkyHorizon * 0.95, uApexWaterSunColor * 1.15, _sunGlance * 0.42 );
    reflectedLight.indirectSpecular = mix( reflectedLight.indirectSpecular, _reflCol * 0.95, _fres * 0.58 * uApexWaterWaveAmt );

    // Two-lobe shimmering sun specular glitter path tracking uSunDir & uSunColor
    vec3 _halfSum = _sunV + _vSafe;
    float _halfLen = length( _halfSum );
    vec3 _halfV = _halfLen > 1e-5 ? _halfSum / _halfLen : _nSafe;
    float _ndh = clamp( dot( _nSafe, _halfV ), 0.0, 1.0 );
    float _sparkleNoise = _apexWaterNoise( _wUv * 0.95 + vec2( uApexWaterTime * 1.15, -uApexWaterTime * 0.85 ) );
    float _broadGlint = pow( max( _ndh, 0.0001 ), 48.0 ) * 0.48;
    float _sharpGlint = pow( max( _ndh, 0.0001 ), 280.0 ) * ( 1.35 + _sparkleNoise * 1.25 );
    reflectedLight.directSpecular += uApexWaterSunColor * clamp( _broadGlint + _sharpGlint, 0.0, 2.6 ) * uApexWaterWaveAmt;

    // Delicate lacy whitecap foam on steeper Gerstner wave peaks & crests
    float _foamN1 = _apexWaterNoise( _wUv * 0.32 + vec2( uApexWaterTime * 0.14, -uApexWaterTime * 0.09 ) );
    float _foamN2 = _apexWaterNoise( _wUv * 0.92 - vec2( uApexWaterTime * 0.19, uApexWaterTime * 0.11 ) );
    float _foam = smoothstep( 0.54, 0.94, _apexWaveCrest * 0.90 + ( _foamN1 * 0.55 + _foamN2 * 0.45 ) * 0.46 ) * _fade;
    vec3 _foamTint = mix( uApexWaterSkyHorizon * 0.92, vec3( 0.96, 0.98, 1.0 ), 0.55 ) * ( 0.72 + 0.32 * clamp( uApexWaterSunColor.r, 0.5, 1.2 ) );
    reflectedLight.directDiffuse = mix( reflectedLight.directDiffuse, _foamTint * 0.78, _foam * 0.72 * uApexWaterWaveAmt );
    reflectedLight.indirectSpecular *= 1.0 - _foam * 0.55 * uApexWaterWaveAmt;
  }

  if ( uApexWaterCausticsAmt > 0.001 ) {
    float _c1 = _apexVoronoiCaustic( _wUv * 0.055 + vec2( uApexWaterTime * 0.05, -uApexWaterTime * 0.03 ), uApexWaterTime * 0.85 );
    float _c2 = _apexVoronoiCaustic( _wUv * 0.115 - vec2( uApexWaterTime * 0.04, uApexWaterTime * 0.06 ), -uApexWaterTime * 0.65 );
    float _caustic = clamp( ( _c1 * 0.65 + _c2 * 0.55 ) * _fade, 0.0, 1.0 );
    float _shallowLift = 0.65 + 0.35 * smoothstep( -0.35, 0.55, _apexWaveH );
    vec3 _causticTint = vec3( 0.28, 0.84, 0.96 );
    reflectedLight.directDiffuse += _causticTint * _caustic * _shallowLift * 0.24 * uApexWaterCausticsAmt;
  }

  if ( !( reflectedLight.directSpecular.r >= 0.0 ) || !( reflectedLight.directSpecular.g >= 0.0 ) || !( reflectedLight.directSpecular.b >= 0.0 ) ) {
    reflectedLight.directSpecular = vec3( 0.0 );
  }
}`
      );
  });

  const update = (time: number): void => {
    uTime.value = time;
    normalTex.offset.set(time * 0.012, -time * 0.008);
  };

  const setLighting = (sunDir: THREE.Vector3, sunColor: number, skyHorizon: number): void => {
    if (sunDir.lengthSq() > 1e-6) {
      uSunDir.value.copy(sunDir).normalize();
    }
    uSunColor.value.setHex(sunColor);
    uSkyHorizon.value.setHex(skyHorizon);
  };

  const setWavesEnabled = (enabled: boolean): void => {
    uWaveAmt.value = enabled ? 1.0 : 0.0;
    uCausticsAmt.value = enabled ? baseCaustics : 0.0;
  };

  return { material, update, setLighting, setWavesEnabled };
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

export interface AutomotiveCarPaintOptions {
  flopStrength?: number;
  flakeStrength?: number;
  enabled?: boolean;
}

/**
 * Adds a genuine 3-layer automotive paint shader via `chainMaterialShader` (fully composable
 * with `applyAutomotiveFresnel`), leaving the outer `clearcoat` lacquer glass-smooth:
 *  - **Flop Angle Shift**: grazing angles (`1 - N·V`) deepen and enrich base coat hue/saturation
 *    via Beer–Lambert path absorption while sun-facing crowns lift cleanly.
 *  - **Micro Metallic Flake Sparkle**: high-frequency object-space platelet glints strictly gated
 *    inside the sunlit specular cone (zero noise in shadow) and smoothly distance-faded to prevent shimmer.
 * Pair gloss/metallic/pearl builds with `clearcoat: 1.0, clearcoatRoughness: 0.03` for crisp lacquer.
 */
export function applyAutomotiveCarPaint(
  mat: THREE.MeshPhysicalMaterial,
  options?: AutomotiveCarPaintOptions
): void {
  const enabled = options?.enabled ?? true;
  const flopStrength = options?.flopStrength ?? 0.65;
  const flakeStrength = options?.flakeStrength ?? 0.42;

  const ud = mat.userData as ApexShaderUserData;
  if (!ud.__apexCarPaintUniforms) {
    ud.__apexCarPaintUniforms = {
      uApexPaintFlop: { value: flopStrength },
      uApexPaintFlake: { value: flakeStrength },
      uApexPaintEnabled: { value: enabled ? 1.0 : 0.0 }
    };
  } else {
    ud.__apexCarPaintUniforms.uApexPaintFlop.value = flopStrength;
    ud.__apexCarPaintUniforms.uApexPaintFlake.value = flakeStrength;
    ud.__apexCarPaintUniforms.uApexPaintEnabled.value = enabled ? 1.0 : 0.0;
  }

  if (!enabled) return;

  chainMaterialShader(mat, 'apex_automotive_car_paint_v1', (shader) => {
    const uniforms = ud.__apexCarPaintUniforms!;
    shader.uniforms.uApexPaintFlop = uniforms.uApexPaintFlop;
    shader.uniforms.uApexPaintFlake = uniforms.uApexPaintFlake;
    shader.uniforms.uApexPaintEnabled = uniforms.uApexPaintEnabled;

    injectWorldPosVarying(shader, 'vApexPaintWorldPos');

    if (!shader.vertexShader.includes('varying vec3 vApexPaintObjPos;')) {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>\nvarying vec3 vApexPaintObjPos;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>\nvApexPaintObjPos = transformed;`
        );
    }

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uApexPaintFlop;
uniform float uApexPaintFlake;
uniform float uApexPaintEnabled;
varying vec3 vApexPaintObjPos;
varying vec3 vApexPaintWorldPos;

vec3 _apxPaintHash33( vec3 p3 ) {
  p3 = fract( p3 * vec3( 0.1031, 0.1030, 0.0973 ) );
  p3 += dot( p3, p3.yxz + 33.33 );
  return fract( ( p3.xxy + p3.yxx ) * p3.zyx );
}`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
if ( uApexPaintEnabled > 0.001 ) {
  float _apxLenN = length( geometryNormal );
  vec3 _apxN = _apxLenN > 1e-5 ? geometryNormal / _apxLenN : vec3( 0.0, 0.0, 1.0 );
  float _apxLenV = length( geometryViewDir );
  vec3 _apxV = _apxLenV > 1e-5 ? geometryViewDir / _apxLenV : vec3( 0.0, 0.0, 1.0 );
  float _apxNdV = clamp( dot( _apxN, _apxV ), 0.0, 1.0 );

  // Layer 1 & 2: Flop Angle Shift (Beer–Lambert absorption enriches base hue & depth at grazing angles)
  vec3 _apxBase = clamp( diffuseColor.rgb, vec3( 0.0001 ), vec3( 1.0 ) );
  float _apxMaxC = max( _apxBase.r, max( _apxBase.g, _apxBase.b ) );
  float _apxMinC = min( _apxBase.r, min( _apxBase.g, _apxBase.b ) );
  float _apxSat = clamp( _apxMaxC - _apxMinC, 0.0, 1.0 );
  float _apxFlop = pow( clamp( 1.0 - _apxNdV, 0.0001, 1.0 ), 2.2 ) * clamp( uApexPaintFlop, 0.0, 1.5 );

  vec3 _apxFlopExp = vec3( 1.0 + _apxFlop * ( 0.44 + _apxSat * 0.72 ) );
  vec3 _apxFlopMul = clamp( pow( _apxBase, _apxFlopExp ) / max( _apxBase, vec3( 0.015 ) ), vec3( 0.34 ), vec3( 1.06 ) );
  // Subtle cool sky travel in tinted base coat near silhouettes without tainting outer clearcoat
  _apxFlopMul = mix( _apxFlopMul, _apxFlopMul * vec3( 0.90, 0.95, 1.06 ), clamp( _apxFlop * 0.32, 0.0, 0.38 ) );

  float _apxFaceLift = 1.0;
#if ( NUM_DIR_LIGHTS > 0 )
  float _apxLenL = length( directionalLights[ 0 ].direction );
  vec3 _apxL = _apxLenL > 1e-5 ? directionalLights[ 0 ].direction / _apxLenL : vec3( 0.0, 1.0, 0.0 );
  float _apxNdL = clamp( dot( _apxN, _apxL ), 0.0, 1.0 );
  _apxFaceLift = 1.0 + pow( max( _apxNdV, 0.0001 ), 1.4 ) * _apxNdL * 0.22 * clamp( uApexPaintFlop, 0.0, 1.5 );
#endif

  vec3 _apxBaseShift = _apxFlopMul * _apxFaceLift;
  reflectedLight.directDiffuse *= _apxBaseShift;
  reflectedLight.indirectDiffuse *= _apxFlopMul;
  reflectedLight.indirectSpecular *= mix( vec3( 1.0 ), _apxFlopMul, 0.38 );

  // Layer 3: Object-space micro metallic flake sparkle (strictly sun-cone & shadow-gated, distance-faded)
#if ( NUM_DIR_LIGHTS > 0 )
  if ( uApexPaintFlake > 0.001 ) {
    float _apxDirectLum = dot( reflectedLight.directSpecular, vec3( 0.2126, 0.7152, 0.0722 ) ) * 1.45
                        + dot( reflectedLight.directDiffuse, vec3( 0.2126, 0.7152, 0.0722 ) ) * 0.35;
    float _apxSunGate = smoothstep( 0.015, 0.22, _apxDirectLum );
    float _apxCamDist = length( vApexPaintWorldPos - cameraPosition );
    float _apxMidFade = 1.0 - smoothstep( 6.0, 26.0, _apxCamDist );
    float _apxNearFade = 1.0 - smoothstep( 2.8, 12.0, _apxCamDist );

    if ( _apxSunGate > 0.002 && _apxMidFade > 0.002 ) {
      vec3 _apxHraw = _apxL + _apxV;
      float _apxLenH = length( _apxHraw );
      vec3 _apxH = _apxLenH > 1e-5 ? _apxHraw / _apxLenH : _apxN;
      float _apxSpecCone = pow( clamp( dot( _apxN, _apxH ), 0.0001, 1.0 ), 8.5 );

      if ( _apxSpecCone > 0.004 ) {
        vec3 _apxUpRef = abs( _apxN.y ) < 0.92 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 );
        vec3 _apxTraw = cross( _apxUpRef, _apxN );
        float _apxLenT = length( _apxTraw );
        vec3 _apxT = _apxLenT > 1e-5 ? _apxTraw / _apxLenT : vec3( 1.0, 0.0, 0.0 );
        vec3 _apxB = cross( _apxN, _apxT );

        // Primary metallic platelet grid (object-space so flakes stay locked to moving bodywork)
        vec3 _apxR1 = _apxPaintHash33( floor( vApexPaintObjPos * 92.0 ) ) * 2.0 - 1.0;
        vec3 _apxFn1raw = _apxN + ( _apxT * _apxR1.x + _apxB * _apxR1.y ) * 0.24;
        vec3 _apxFn1 = length( _apxFn1raw ) > 1e-5 ? normalize( _apxFn1raw ) : _apxN;
        float _apxG1 = pow( clamp( dot( _apxFn1, _apxH ), 0.0001, 1.0 ), 42.0 ) * step( 0.42, _apxR1.z * 0.5 + 0.5 ) * _apxMidFade;

        // Secondary finer showroom sparkle layer faded out before chase-cam aliasing occurs
        float _apxG2 = 0.0;
        if ( _apxNearFade > 0.004 ) {
          vec3 _apxR2 = _apxPaintHash33( floor( vApexPaintObjPos * 205.0 + vec3( 13.7, 7.3, 29.1 ) ) ) * 2.0 - 1.0;
          vec3 _apxFn2raw = _apxN + ( _apxT * _apxR2.x + _apxB * _apxR2.y ) * 0.28;
          vec3 _apxFn2 = length( _apxFn2raw ) > 1e-5 ? normalize( _apxFn2raw ) : _apxN;
          _apxG2 = pow( clamp( dot( _apxFn2, _apxH ), 0.0001, 1.0 ), 54.0 ) * step( 0.56, _apxR2.z * 0.5 + 0.5 ) * _apxNearFade;
        }

        vec3 _apxFlakeTint = mix( vec3( 1.0 ), _apxBase / max( _apxMaxC, 0.12 ), 0.44 );
        vec3 _apxFlakeAdd = _apxFlakeTint * directionalLights[ 0 ].color * ( _apxG1 * 0.72 + _apxG2 * 0.95 ) * _apxSpecCone * _apxSunGate * clamp( uApexPaintFlake, 0.0, 2.0 ) * uApexPaintEnabled;
        if ( _apxFlakeAdd.r >= 0.0 && _apxFlakeAdd.g >= 0.0 && _apxFlakeAdd.b >= 0.0 ) {
          reflectedLight.directSpecular += clamp( _apxFlakeAdd, vec3( 0.0 ), vec3( 1.15 ) );
        }
      }
    }
  }
#endif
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
  float _hazeAmt = fogFactor * ( _hazeSun * 0.24 + _hazeLow * 0.085 ) * uApexHazeStrength;
  vec3 _hazeWarm = mix( uApexHazeColor, vec3( 1.0, 0.91, 0.76 ), _hazeSun * 0.55 );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, _hazeWarm, clamp( _hazeAmt, 0.0, 0.34 ) );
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
 * Configures exponential atmospheric fog, an analytic Rayleigh/Mie GLSL sky dome
 * (Stage 4), curved-shell 3D-projected volumetric billowing cumulus clouds with
 * Beer-Lambert self-shadowing and Henyey-Greenstein silver lining (Stage 5),
 * horizon aerial-perspective band, and optional layered volumetric valley mist cards.
 */
export function setupAtmosphere(
  scene: THREE.Scene,
  opts: AtmosphereOptions
): AtmosphereHandle {
  const { skyTop, skyHorizon, fogColor, sunPos, quality } = opts;
  const initTod: TimeOfDay = opts.timeOfDay ?? 'day';
  const initWeather: WeatherMode = opts.weather ?? 'clear';
  const initMood = getTimeOfDayLighting(
    initTod,
    {
      skyTop,
      skyHorizon,
      fogColor,
      terrainColor: 0x5c7c46,
      waterColor: 0x1e6f9f
    },
    initWeather
  );
  const sunDir = sunPos.lengthSq() > 1e-6
    ? sunPos.clone().normalize()
    : initMood.sunDir.clone();
  const radius = Math.max(850, quality.drawDistance * 0.92);

  // Calibrated exponential distance fog across Low / Medium / High / Ultra profiles
  const baseFogDensity =
    quality.preset === 'low'
      ? 0.00105
      : quality.preset === 'medium'
        ? 0.00078
        : quality.preset === 'high'
          ? 0.00062
          : 0.00055;
  const fogObj = new THREE.FogExp2(fogColor, baseFogDensity * initMood.fogDensityScale);
  const bgObj = new THREE.Color(skyHorizon);
  scene.fog = fogObj;
  scene.background = bgObj;

  const skyGroup = new THREE.Group();
  skyGroup.name = 'ApexAtmosphereSkyGroup';

  // 1) Analytic Rayleigh + Mie sky dome with curved-shell volumetric cloud canopy, night stars & urban skyglow
  const uTime = { value: 0 };
  const uSkyTop = { value: new THREE.Color(skyTop) };
  const uSkyHorizon = { value: new THREE.Color(skyHorizon) };
  const uFogColor = { value: new THREE.Color(fogColor) };
  const uSunColor = { value: new THREE.Color(initMood.sunColor) };
  const uSunDir = { value: sunDir };
  const uCloudTintTop = { value: new THREE.Color(initMood.cloudTintTop) };
  const uCloudTintBottom = { value: new THREE.Color(initMood.cloudTintBottom) };
  const uCloudDensity = { value: initMood.cloudDensity };
  const uGolden = { value: initTod === 'sunset' ? 1.0 : initTod === 'sunrise' ? 0.78 : 0.0 };
  const uNight = { value: initTod === 'night' ? 1.0 : 0.0 };
  const uRain = { value: initWeather === 'rain' ? 1.0 : 0.0 };
  const uScatterAmt = { value: 1.0 };
  const uCloudAmt = { value: 1.0 };
  const uIsPerf = { value: quality.preset === 'low' ? 1.0 : 0.0 };

  const skyGeo = new THREE.SphereGeometry(radius, 40, 28);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSkyTop,
      uSkyHorizon,
      uFogColor,
      uSunColor,
      uSunDir,
      uCloudTintTop,
      uCloudTintBottom,
      uCloudDensity,
      uGolden,
      uNight,
      uRain,
      uScatterAmt,
      uCloudAmt,
      uIsPerf,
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
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      uniform vec3 uCloudTintTop;
      uniform vec3 uCloudTintBottom;
      uniform float uCloudDensity;
      uniform float uGolden;
      uniform float uNight;
      uniform float uRain;
      uniform float uScatterAmt;
      uniform float uCloudAmt;
      uniform float uIsPerf;
      uniform float uTime;
      varying vec3 vWorldDir;

      // Sin-free precision hash prevents mobile GPU banding across drifting clouds
      float _skyHash( vec2 p ) {
        vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
        p3 += dot( p3, p3.yzx + 33.33 );
        return fract( ( p3.x + p3.y ) * p3.z );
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

      float _skyFbm2( vec2 p ) {
        float v = 0.0;
        float a = 0.52;
        mat2 rot = mat2( 0.80, -0.60, 0.60, 0.80 );
        for ( int i = 0; i < 2; i ++ ) {
          v += a * _skyNoise( p );
          p = rot * p * 2.06 + vec2( 5.3, -2.7 );
          a *= 0.48;
        }
        return v;
      }

      float _skyFbm4( vec2 p ) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2( 0.80, -0.60, 0.60, 0.80 );
        for ( int i = 0; i < 4; i ++ ) {
          v += a * _skyNoise( p );
          p = rot * p * 2.04 + vec2( 7.3, -4.1 );
          a *= 0.5;
        }
        return v;
      }

      float _sampleCumulus( vec2 p, float densityParam, bool fastMode ) {
        float covLo = mix( 0.64, 0.36, clamp( densityParam, 0.0, 1.0 ) );
        if ( fastMode ) {
          float nFast = _skyFbm2( p );
          return smoothstep( covLo, covLo + 0.32, nFast );
        }
        vec2 warp = vec2(
          _skyFbm2( p * 0.55 + vec2( 1.7, 9.2 ) ),
          _skyFbm2( p * 0.55 + vec2( 8.3, 2.8 ) )
        ) - 0.5;
        vec2 wp = p + warp * 0.85;
        float nBase = _skyFbm4( wp );
        float nDetail = _skyFbm2( wp * 2.35 + vec2( 3.1, -4.7 ) );
        float shape = nBase * 0.78 + nDetail * 0.22;
        return smoothstep( covLo, covLo + 0.30, shape );
      }

      void main() {
        vec3 d = length( vWorldDir ) > 1e-5 ? normalize( vWorldDir ) : vec3( 0.0, 1.0, 0.0 );
        float elev = clamp( d.y, -1.0, 1.0 );
        vec3 sDir = length( uSunDir ) > 1e-5 ? normalize( uSunDir ) : normalize( vec3( 0.42, 0.58, -0.70 ) );
        float sunCos = clamp( dot( d, sDir ), 0.0, 1.0 );
        float sunVis = ( 1.0 - uNight * 0.86 ) * ( 1.0 - uRain * 0.82 );

        // Flat baseline sky (Stage < 4) for crisp visual stage comparison
        vec3 flatSky = mix( uSkyHorizon * 0.90, uSkyTop * 0.88, clamp( max( elev, 0.0 ) * 1.45, 0.0, 1.0 ) );
        if ( elev < 0.0 ) {
          flatSky = mix( uSkyHorizon * 0.90, uFogColor * 0.80, smoothstep( 0.0, -0.35, elev ) );
        }

        vec3 col = flatSky;

        // Stage 4: Analytic Rayleigh zenith-to-horizon scatter + Mie solar/lunar halo + Belt of Venus
        if ( uScatterAmt > 0.001 ) {
          float az = atan( d.z, abs( d.x ) + abs( d.z ) < 1e-5 ? 1e-5 : d.x );
          float sAz = atan( sDir.z, abs( sDir.x ) + abs( sDir.z ) < 1e-5 ? 1e-5 : sDir.x );
          float azCos = cos( az - sAz );
          float mieHoriz = pow( max( azCos * 0.5 + 0.5, 0.0001 ), mix( 3.6, 2.5, uGolden ) );
          float antiSun = clamp( ( -azCos ) * 0.5 + 0.5, 0.0, 1.0 );

          float rExp = mix( 0.48, 0.36, uGolden );
          float grad = pow( max( elev, 0.0001 ), rExp );
          vec3 zenithCol = uSkyTop * mix( 0.90, 0.86, uGolden );
          vec3 antiHoriz = mix( uSkyHorizon, mix( uSkyTop, uSkyHorizon, 0.56 ), antiSun * uGolden * 0.42 );
          vec3 horizCol = mix( antiHoriz * 0.96, uSunColor * mix( 1.04, 1.18, uGolden ), mieHoriz * mix( 0.22, 0.48, uGolden ) * sunVis );
          vec3 scatCol = mix( horizCol, zenithCol, grad );

          // Below-horizon soft atmospheric bounce blending smoothly into fog
          if ( elev < 0.0 ) {
            scatCol = mix( horizCol * 0.94, uFogColor * 0.78, smoothstep( 0.0, -0.35, elev ) );
          }

          // Subtle atmospheric horizon aerial-perspective band (+ warm urban skyglow at night)
          float hBand = exp( -abs( elev ) * 11.5 );
          vec3 bandCol = mix( uFogColor * 0.96, uSunColor * 1.05, mieHoriz * uGolden * 0.35 );
          bandCol += vec3( 0.14, 0.11, 0.09 ) * uNight;
          scatCol = mix( scatCol, bandCol, hBand * 0.42 );

          // Pinpoint clear-night starfield above horizon haze (occluded naturally by clouds & rain)
          if ( uNight > 0.25 && uRain < 0.65 && elev > 0.08 ) {
            vec2 starCell = floor( vec2( az * 118.0, elev * 195.0 ) );
            vec2 starF = fract( vec2( az * 118.0, elev * 195.0 ) ) - 0.5;
            float starSeed = _skyHash( starCell );
            if ( starSeed > 0.985 ) {
              float distSq = dot( starF, starF );
              float starDot = exp( -distSq * 38.0 );
              float twinkle = 0.78 + 0.22 * sin( uTime * 1.8 + starSeed * 62.8 );
              float starVis = smoothstep( 0.08, 0.28, elev ) * ( 1.0 - uRain ) * uNight;
              scatCol += mix( vec3( 0.75, 0.85, 1.0 ), vec3( 1.0, 0.92, 0.82 ), fract( starSeed * 37.0 ) ) * starDot * twinkle * starVis * 0.95;
            }
          }

          // Mie forward-scattering solar/lunar glow, corona & disc
          float elevVis = smoothstep( -0.06, 0.04, elev );
          scatCol += uSunColor * pow( max( sunCos, 0.0001 ), 8.0 ) * mix( 0.28, 0.48, uGolden ) * elevVis * sunVis;
          scatCol += uSunColor * pow( max( sunCos, 0.0001 ), 44.0 ) * mix( 0.52, 0.82, uGolden ) * elevVis * sunVis;
          float disk = smoothstep( 0.9982, 0.99945, sunCos ) * elevVis * ( 1.0 - uRain * 0.92 );
          scatCol += uSunColor * mix( 2.45, 1.15, uNight ) * disk;

          col = mix( flatSky, scatCol, uScatterAmt );
        }

        // Stage 5: Curved-shell 3D-projected volumetric billowing cumulus + cirrus clouds
        if ( uCloudAmt > 0.001 && elev > 0.025 ) {
          bool fastMode = uIsPerf > 0.5;
          float horizFade = smoothstep( 0.03, 0.22, elev );
          float rEarth = 24.0;
          float cAlt = 1.65;
          float dySafe = max( elev, 0.0 );
          float tShell = sqrt( max( rEarth * rEarth * dySafe * dySafe + 2.0 * rEarth * cAlt + cAlt * cAlt, 0.0 ) ) - rEarth * dySafe;
          vec2 wind = vec2( uTime * 0.012, uTime * 0.0045 ) * mix( 1.0, 1.65, uRain );
          vec2 cloudUv = d.xz * tShell * 0.24 + wind;

          // High-altitude wispy cirrus layer on Medium, High & Ultra presets
          if ( !fastMode ) {
            float cAltHigh = 3.2;
            float tCirrus = sqrt( max( rEarth * rEarth * dySafe * dySafe + 2.0 * rEarth * cAltHigh + cAltHigh * cAltHigh, 0.0 ) ) - rEarth * dySafe;
            vec2 cirrusUv = d.xz * tCirrus * 0.14 * vec2( 0.82, 2.35 ) + wind * 0.45;
            float cirrus = smoothstep( 0.55, 0.88, _skyFbm2( cirrusUv + vec2( 2.1, -1.4 ) ) );
            float cirrusMask = cirrus * smoothstep( 0.05, 0.24, elev ) * ( 1.0 - smoothstep( 0.78, 0.98, elev ) * 0.45 );
            vec3 cirrusCol = mix( uCloudTintBottom * 1.15, mix( uCloudTintTop, uSunColor * 1.25, 0.35 + 0.35 * uGolden ), 0.52 + 0.42 * sunCos * sunVis );
            col = mix( col, cirrusCol, cirrusMask * ( 0.22 + uCloudDensity * 0.18 ) * uCloudAmt );
          }

          float cDensity = _sampleCumulus( cloudUv, uCloudDensity, fastMode );
          if ( cDensity > 0.004 ) {
            // Directional sun-offset Beer-Lambert self-shadowing
            vec2 sDirXZ = length( sDir.xz ) > 1e-4 ? normalize( sDir.xz ) : vec2( 1.0, 0.0 );
            float cNear = _sampleCumulus( cloudUv + sDirXZ * 0.20, uCloudDensity, fastMode );
            float cFar = fastMode ? 0.0 : _sampleCumulus( cloudUv + sDirXZ * 0.48, uCloudDensity, true );
            float shadowDepth = clamp( ( cNear + cFar * 0.55 ) * 1.35 + ( 1.0 - elev ) * 0.18, 0.0, 2.6 );
            float transmittance = exp( -shadowDepth * 1.55 );
            // Multi-scatter powder edge lift so backlit cumulus billows glow crisply
            float powder = 1.0 - exp( -cDensity * 2.4 );
            float lightMix = clamp( mix( transmittance, powder * transmittance * 1.6, 0.35 ) + 0.18 * elev, 0.0, 1.0 );

            // Henyey-Greenstein forward scattering silver lining around solar/lunar disc
            float g = 0.72;
            float hgDen = max( 1.0 + g * g - 2.0 * g * sunCos, 0.001 );
            float hg = ( 1.0 - g * g ) / ( 4.0 * 3.14159265 * pow( hgDen, 1.5 ) );
            float silverLining = clamp( hg * 0.55, 0.0, 1.25 ) * ( 1.0 - cDensity * 0.42 ) * sunVis;

            vec3 litTop = mix( uCloudTintTop * 0.90, uSunColor * 1.06, ( 0.24 + 0.38 * uGolden + 0.20 * sunCos ) * mix( 1.0, 0.45, uNight ) );
            vec3 shadeBot = uCloudTintBottom * mix( 0.88, 0.78, uGolden );
            // Subtle warm urban light-pollution underglow on low night storm clouds
            shadeBot += vec3( 0.09, 0.07, 0.055 ) * uNight * ( 1.0 - smoothstep( 0.05, 0.42, elev ) );
            vec3 cloudCol = mix( shadeBot, litTop, smoothstep( 0.08, 0.88, lightMix ) );
            cloudCol += uSunColor * silverLining * mix( 0.34, 0.74, uGolden );

            // Softly tint distant clouds near horizon into atmospheric haze for seamless blend
            cloudCol = mix( uFogColor * 0.96, cloudCol, smoothstep( 0.03, 0.28, elev ) );

            float cAlpha = cDensity * horizFade * ( fastMode ? 0.62 : 0.86 ) * uCloudAmt;
            col = mix( col, cloudCol, clamp( cAlpha, 0.0, 0.94 ) );
          }
        }

        if ( !( col.r >= 0.0 ) || !( col.g >= 0.0 ) || !( col.b >= 0.0 ) ) {
          col = uSkyHorizon;
        }
        gl_FragColor = vec4( clamp( col, vec3( 0.0 ), vec3( 6.0 ) ), 1.0 );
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
  const uHazeCol = { value: new THREE.Color(fogColor) };
  const hazeCylMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uHazeCol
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

  // 3) Layered soft volumetric valley mist cards (Medium, High & Ultra presets)
  let mistMat: THREE.MeshBasicMaterial | null = null;
  const mistCards: { mesh: THREE.Mesh; baseX: number; baseZ: number; speed: number; phase: number }[] = [];
  if (quality.volumetricFog) {
    const mistTex = createMistCardTexture();
    mistMat = new THREE.MeshBasicMaterial({
      map: mistTex,
      color: new THREE.Color(fogColor),
      transparent: true,
      opacity: quality.preset === 'ultra' ? 0.14 : quality.preset === 'high' ? 0.12 : 0.09,
      depthWrite: false,
      fog: false
    });

    const cardCount = quality.preset === 'ultra' ? 12 : quality.preset === 'high' ? 9 : 6;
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

  const update = (cameraPos: THREE.Vector3, timeSec: number): void => {
    skyGroup.position.set(cameraPos.x, cameraPos.y * 0.15, cameraPos.z);
    uTime.value = timeSec;
    for (const c of mistCards) {
      c.mesh.position.x = c.baseX + Math.sin(timeSec * c.speed + c.phase) * 24;
      c.mesh.position.z = c.baseZ + Math.cos(timeSec * c.speed * 0.8 + c.phase) * 18;
    }
  };

  const setTimeOfDay = (lighting: TimeOfDayLighting): void => {
    uSkyTop.value.setHex(lighting.skyTop);
    uSkyHorizon.value.setHex(lighting.skyHorizon);
    uFogColor.value.setHex(lighting.fogColor);
    uSunColor.value.setHex(lighting.sunColor);
    if (lighting.sunDir.lengthSq() > 1e-6) {
      uSunDir.value.copy(lighting.sunDir).normalize();
    }
    uCloudTintTop.value.setHex(lighting.cloudTintTop);
    uCloudTintBottom.value.setHex(lighting.cloudTintBottom);
    uCloudDensity.value = clamp01(lighting.cloudDensity);
    uGolden.value = lighting.tod === 'sunset' ? 1.0 : lighting.tod === 'sunrise' ? 0.78 : 0.0;
    uNight.value = lighting.tod === 'night' ? 1.0 : 0.0;
    uRain.value = lighting.weather === 'rain' ? 1.0 : 0.0;

    uHazeCol.value.setHex(lighting.fogColor);
    if (mistMat) {
      mistMat.color.setHex(lighting.fogColor);
    }
    fogObj.color.setHex(lighting.fogColor);
    fogObj.density = baseFogDensity * lighting.fogDensityScale;
    bgObj.setHex(lighting.skyHorizon);
  };

  const setVisualStage = (stage: number): void => {
    const showScatter = stage >= 4;
    const showClouds = stage >= 5;
    uScatterAmt.value = showScatter ? 1.0 : 0.0;
    uCloudAmt.value = showClouds ? 1.0 : 0.0;
    hazeBand.visible = showScatter;
    for (const c of mistCards) {
      c.mesh.visible = showScatter;
    }
  };

  return { skyGroup, update, setTimeOfDay, setVisualStage };
}

// ---------------------------------------------------------------------------
// 11. Emissive, Selective Subtle Bloom, Controlled Velocity Motion Blur &
//     Cinematic Color Grading Post-Processing Pipeline
// ---------------------------------------------------------------------------

function createGradeAndMotionShader(): THREE.ShaderMaterialParameters {
  return {
    uniforms: {
      tDiffuse: { value: null },
      uBlurStrength: { value: 0.0 },
      uSteerOffset: { value: 0.0 },
      uGradeEnabled: { value: 1.0 },
      uNight: { value: 0.0 },
      uGolden: { value: 0.0 },
      uRain: { value: 0.0 }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float uBlurStrength;
      uniform float uSteerOffset;
      uniform float uGradeEnabled;
      uniform float uNight;
      uniform float uGolden;
      uniform float uRain;
      varying vec2 vUv;

      void main() {
        vec4 baseTex = texture2D( tDiffuse, vUv );
        vec3 col = baseTex.rgb;
        if ( !( col.r >= 0.0 ) || !( col.g >= 0.0 ) || !( col.b >= 0.0 ) ) {
          col = vec3( 0.0 );
        }

        // Technique 11: Controlled peripheral radial velocity motion blur.
        // Center driving cone (r < 0.25 around vanishing point) stays 100% razor-sharp
        // so vehicle silhouette, instruments, and apex markers never blur.
        if ( uBlurStrength > 0.002 ) {
          vec2 vanish = vec2( 0.5 + clamp( uSteerOffset, -0.14, 0.14 ), 0.46 );
          vec2 toEdge = vUv - vanish;
          float r = length( toEdge );
          float periph = smoothstep( 0.25, 0.72, r );
          float span = uBlurStrength * periph * 0.024;
          if ( span > 0.00035 && r > 1e-4 ) {
            vec2 dir = toEdge / r;
            vec3 acc = col * 0.28;
            acc += texture2D( tDiffuse, clamp( vUv - dir * ( span * 0.25 ), 0.001, 0.999 ) ).rgb * 0.22;
            acc += texture2D( tDiffuse, clamp( vUv - dir * ( span * 0.52 ), 0.001, 0.999 ) ).rgb * 0.18;
            acc += texture2D( tDiffuse, clamp( vUv - dir * ( span * 0.78 ), 0.001, 0.999 ) ).rgb * 0.14;
            acc += texture2D( tDiffuse, clamp( vUv - dir * ( span * 1.00 ), 0.001, 0.999 ) ).rgb * 0.10;
            acc += texture2D( tDiffuse, clamp( vUv + dir * ( span * 0.18 ), 0.001, 0.999 ) ).rgb * 0.08;
            if ( acc.r >= 0.0 && acc.g >= 0.0 && acc.b >= 0.0 ) {
              col = acc;
            }
          }
        }

        // Technique 12: Physically restrained cinematic color grading (linear HDR pre-ACES).
        // Natural shadow/highlight color temperature separation without neon oversaturation.
        if ( uGradeEnabled > 0.5 ) {
          float luma = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
          float shadowMask = 1.0 - smoothstep( 0.0, 0.28, luma );
          float hiMask = smoothstep( 0.32, 1.25, luma );

          vec3 shadowTint = mix(
            vec3( 0.985, 0.995, 1.02 ),
            vec3( 0.92, 0.97, 1.09 ),
            max( uNight * 0.85, uRain * 0.55 )
          );
          vec3 hiTint = mix(
            vec3( 1.01, 1.00, 0.985 ),
            vec3( 1.05, 1.00, 0.93 ),
            max( uGolden * 0.80, uNight * 0.45 )
          );
          col *= mix( vec3( 1.0 ), shadowTint, shadowMask * 0.55 );
          col *= mix( vec3( 1.0 ), hiTint, hiMask * 0.45 );

          // Subtle filmic midtone contrast pivot around 18% grey
          float contrast = 1.032 + uRain * 0.016 + uNight * 0.018;
          col = max( vec3( 0.0 ), 0.18 * pow( max( col / 0.18, vec3( 1e-5 ) ), vec3( contrast ) ) );

          // Restrained saturation discipline (prevents oversaturated neon artifacts)
          float postLuma = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
          float sat = mix( 1.02, 0.96, uRain * 0.55 );
          col = max( vec3( 0.0 ), mix( vec3( postLuma ), col, sat ) );

          // Gentle optical lens vignette at frame corners only
          vec2 vc = vUv - 0.5;
          float vig = 1.0 - smoothstep( 0.38, 0.84, length( vc ) ) * 0.11;
          col *= vig;
        }

        gl_FragColor = vec4( clamp( col, vec3( 0.0 ), vec3( 14.0 ) ), baseTex.a );
      }
    `
  };
}

/**
 * Quality-aware post-processing pipeline using `EffectComposer`, `RenderPass`,
 * selective `UnrealBloomPass`, `ApexCinematicGradeAndMotionPass` (Techniques 11 & 12),
 * and `OutputPass` (ACES Filmic + sRGB). Bypasses directly to `renderer.render` on Low tier.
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
  let gradeMotionPass: ShaderPass | null = null;
  let outputPass: OutputPass | null = null;
  let width = 1;
  let height = 1;

  const needsPost = (q: QualityConfig): boolean =>
    q.bloomEnabled || q.colorGradingEnabled || q.motionBlurEnabled;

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
    composer.addPass(renderPass);

    if (q.bloomEnabled) {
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
      composer.addPass(bloomPass);
    }

    gradeMotionPass = new ShaderPass(createGradeAndMotionShader());
    gradeMotionPass.uniforms.uGradeEnabled.value = q.colorGradingEnabled ? 1.0 : 0.0;
    composer.addPass(gradeMotionPass);

    outputPass = new OutputPass();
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
    if (gradeMotionPass) {
      gradeMotionPass.dispose();
      gradeMotionPass = null;
    }
    if (outputPass) {
      outputPass.dispose();
      outputPass = null;
    }
    renderPass = null;
  };

  configureRendererColor(renderer, quality);
  if (needsPost(quality)) {
    buildComposer(quality);
  }

  return {
    render(): void {
      renderer.info.autoReset = false;
      renderer.info.reset();
      if (needsPost(currentQuality) && composer) {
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
      const bloomChanged = q.bloomEnabled !== currentQuality.bloomEnabled;
      currentQuality = q;
      configureRendererColor(renderer, q);
      if (needsPost(q)) {
        if (!composer || bloomChanged) {
          buildComposer(q);
        } else {
          const pr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, q.pixelRatioCap);
          composer.setPixelRatio(pr);
          composer.setSize(width, height);
          if (bloomPass) {
            bloomPass.threshold = q.bloomThreshold;
            bloomPass.strength = q.bloomStrength;
            bloomPass.radius = q.bloomRadius;
          }
          if (gradeMotionPass) {
            gradeMotionPass.uniforms.uGradeEnabled.value = q.colorGradingEnabled ? 1.0 : 0.0;
            if (!q.motionBlurEnabled) {
              gradeMotionPass.uniforms.uBlurStrength.value = 0.0;
            }
          }
        }
      } else {
        disposeComposer();
      }
    },
    setMotionState(
      speedKmh: number,
      steerRate: number,
      tod: TimeOfDay,
      weather: WeatherMode,
      reduceMotion = false
    ): void {
      if (!gradeMotionPass) return;
      const speedNorm =
        !currentQuality.motionBlurEnabled || reduceMotion
          ? 0.0
          : clamp01((Math.abs(speedKmh) - 115) / 205);
      gradeMotionPass.uniforms.uBlurStrength.value =
        speedNorm * speedNorm * currentQuality.motionBlurStrength;
      gradeMotionPass.uniforms.uSteerOffset.value = THREE.MathUtils.clamp(steerRate * 0.04, -0.12, 0.12);
      gradeMotionPass.uniforms.uNight.value = tod === 'night' ? 1.0 : 0.0;
      gradeMotionPass.uniforms.uGolden.value = tod === 'sunset' ? 1.0 : tod === 'sunrise' ? 0.78 : 0.0;
      gradeMotionPass.uniforms.uRain.value = weather === 'rain' ? 1.0 : 0.0;
    },
    dispose(): void {
      disposeComposer();
      renderer.info.autoReset = true;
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
