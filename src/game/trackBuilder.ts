import * as THREE from 'three';
import { getTrackDef, type TrackId } from './catalog';
import {
  applyFoliageSSS,
  applyTriplanarTerrainShader,
  applyVolumetricHaze,
  createCausticOceanMaterial,
  createNormalMapFromHeight,
  fbm2D,
  getAsphaltTextures,
  getBrushedMetalTextures,
  getCliffRockTextures,
  getDirtShoulderTextures,
  getRealWorldTextures,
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
  inTunnel: boolean;
  bankAngle: number;
  jumpBoostY: number;
  curvature: number;
}

export interface ExtendedTrackFrameQuery extends TrackFrameQuery {
  inTunnel: boolean;
  onKerb: boolean;
}

export interface SmashableProp {
  mesh: THREE.Object3D;
  s: number;
  d: number;
  smashed: boolean;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
}

export interface WorldEventsSpec {
  speedTrapS: number;
  speedTrapTargetKmh: number;
  driftZoneStartS: number;
  driftZoneEndS: number;
}

export interface BuiltTrack {
  id: TrackId;
  group: THREE.Group;
  totalLength: number;
  finishS: number;
  isClosedLoop: boolean;
  samples: TrackSample[];
  sampleAt: (s: number) => TrackSample;
  queryTrack: (s: number, d: number) => ExtendedTrackFrameQuery;
  smashables: SmashableProp[];
  smokeParticles: Array<{ mesh: THREE.Mesh; basePos: THREE.Vector3; phase: number; speed: number }>;
  balloons: Array<{ group: THREE.Group; baseY: number; phase: number }>;
  worldEvents: WorldEventsSpec;
  setVisualStage?: (stage: number) => void;
  setTimeOfDay?: (sunDir: THREE.Vector3, sunColor: number, skyHorizon: number, fogColor: number) => void;
  updateDecor: (time: number, dt: number) => void;
  dispose: () => void;
}

// ---------------------------------------------------------------------------
// Constants & per-track highway engineering specifications
// ---------------------------------------------------------------------------

const SAMPLE_STEP = 4.0;
const SHOULDER_WIDTH_ROAD = 4.6;
const SHOULDER_WIDTH_TUNNEL = 2.4;
const KERB_CURVATURE_THRESHOLD = 0.0022;
const CHEVRON_CURVATURE_THRESHOLD = 0.0025;
const OCEAN_LEVEL_Y = -11.5;
const SUN_DIR_DEFAULT = new THREE.Vector3(0.48, 0.44, -0.76).normalize();
const WORLD_UP = new THREE.Vector3(0, 1, 0);

// Road cross-section crown profile (millimeter-calibrated so driving lanes sit at y = 0.000m)
const CROWN_U: readonly number[] = [0.0, 0.25, 0.5, 0.75, 1.0];
const CROWN_Y: readonly number[] = [-0.024, -0.002, 0.008, -0.002, -0.024];

interface TrackLayoutConfig {
  finishS: number;
  totalLength: number;
  isClosedLoop?: boolean;
  tunnelRange: [number, number];
  skywayRange: [number, number];
  wetRange: [number, number];
  wetVisualFade: number;
  boostZones: Array<[number, number]>;
  dividerStyle: 'double_yellow' | 'amber_dash';
  treeTint: number;
  treeSSS: number;
  coastSide: -1 | 1; // which side of the road faces open ocean (-1 = left/-X, 1 = right/+X)
  viaductElev: number;
  tunnelElev: number;
  headingFn: (s: number) => number;
  elevationFn: (s: number, cfg: TrackLayoutConfig) => number;
  tunnelLabel: string;
  viaductLabel: string;
  wetLabel: string;
}

function envSmooth(s: number, a: number, b: number, c: number, d: number): number {
  const enter = THREE.MathUtils.smoothstep(s, a, b);
  const exit = 1.0 - THREE.MathUtils.smoothstep(s, c, d);
  return enter * exit;
}

const TRACK_LAYOUTS: Record<TrackId, TrackLayoutConfig> = {
  sierra_canyon: {
    finishS: 3588,
    totalLength: 3640,
    isClosedLoop: true,
    tunnelRange: [1420, 1640],
    skywayRange: [1680, 2520],
    wetRange: [3040, 3320],
    wetVisualFade: 32,
    boostZones: [
      [1760, 1825],
      [2080, 2150],
      [2390, 2460],
      [3340, 3400]
    ],
    dividerStyle: 'double_yellow',
    treeTint: 0x2d5e37,
    treeSSS: 0xa7d96c,
    coastSide: -1,
    viaductElev: 25.0,
    tunnelElev: 22.0,
    headingFn: (s: number) => {
      const mtnEnv = envSmooth(s, 110, 280, 1340, 1520);
      const galEnv = envSmooth(s, 1360, 1500, 1620, 1740);
      const viaEnv = envSmooth(s, 1650, 1820, 2540, 2700);
      const coastEnv = envSmooth(s, 2660, 2820, 3280, 3440);
      const mtnYaw = Math.sin(s * 0.0085) * 0.42 + Math.sin(s * 0.0175) * 0.16;
      const galYaw = Math.sin((s - 1440) * 0.0065) * 0.14;
      const viaYaw = Math.sin((s - 1680) * 0.0038) * 0.20;
      const coastYaw = Math.sin((s - 2680) * 0.0095) * 0.34 - Math.sin((s - 2680) * 0.019) * 0.12;
      return mtnYaw * mtnEnv + galYaw * galEnv + viaYaw * viaEnv + coastYaw * coastEnv;
    },
    elevationFn: (s: number, cfg: TrackLayoutConfig) => {
      const climb = THREE.MathUtils.smoothstep(s, 110, 740) * cfg.tunnelElev;
      const ridge = envSmooth(s, 240, 560, 1180, 1440) * (Math.sin(s * 0.0068) * 4.5 + Math.cos(s * 0.0115) * 2.1);
      const viaRise = THREE.MathUtils.smoothstep(s, 1560, 1860) * (cfg.viaductElev - cfg.tunnelElev);
      const viaArch = envSmooth(s, 1720, 2180, 2180, 2640) * 3.8;
      const descend = 1.0 - THREE.MathUtils.smoothstep(s, 2660, 3360);
      const base = (climb + viaRise) * descend + ridge + viaArch;
      // Guarantee flat start paddock & finish boulevard
      const endFlat = envSmooth(s, 90, 160, cfg.finishS - 240, cfg.finishS - 180);
      return base * Math.min(1, endFlat + 0.00001) * (s < 110 || s > cfg.finishS - 190 ? 0 : 1) +
        (s >= 110 && s < 160 ? base * THREE.MathUtils.smoothstep(s, 110, 160) : 0);
    },
    tunnelLabel: 'SIERRA GALLERY',
    viaductLabel: 'COASTAL VIADUCT',
    wetLabel: 'SEA SPRAY ZONE'
  },
  red_rock_volcano: {
    finishS: 3800,
    totalLength: 4040,
    tunnelRange: [1520, 1760],
    skywayRange: [1760, 2760],
    wetRange: [3000, 3320],
    wetVisualFade: 32,
    boostZones: [
      [1840, 1905],
      [2200, 2270],
      [2560, 2630],
      [3520, 3580]
    ],
    dividerStyle: 'amber_dash',
    treeTint: 0x456036,
    treeSSS: 0xb9cf68,
    coastSide: -1,
    viaductElev: 28.0,
    tunnelElev: 23.0,
    headingFn: (s: number) => {
      const mtnEnv = envSmooth(s, 110, 270, 1420, 1600);
      const galEnv = envSmooth(s, 1440, 1580, 1700, 1820);
      const viaEnv = envSmooth(s, 1740, 1900, 2620, 2780);
      const coastEnv = envSmooth(s, 2740, 2900, 3480, 3640);
      const mtnYaw = Math.sin(s * 0.0092) * 0.46 + Math.cos((s - 120) * 0.0165) * 0.16;
      const galYaw = -Math.sin((s - 1520) * 0.0062) * 0.12;
      const viaYaw = Math.sin((s - 1760) * 0.0036) * 0.22;
      const coastYaw = Math.sin((s - 2760) * 0.0098) * 0.36 + Math.sin((s - 2760) * 0.018) * 0.13;
      return mtnYaw * mtnEnv + galYaw * galEnv + viaYaw * viaEnv + coastYaw * coastEnv;
    },
    elevationFn: (s: number, cfg: TrackLayoutConfig) => {
      const climb = THREE.MathUtils.smoothstep(s, 115, 760) * cfg.tunnelElev;
      const rollercoaster =
        envSmooth(s, 250, 560, 1280, 1520) * (Math.sin(s * 0.0085) * 4.4 + Math.cos(s * 0.015) * 1.7);
      const viaRise = THREE.MathUtils.smoothstep(s, 1660, 1940) * (cfg.viaductElev - cfg.tunnelElev);
      const viaArch = envSmooth(s, 1800, 2260, 2260, 2720) * 4.5;
      const descend = 1.0 - THREE.MathUtils.smoothstep(s, 2750, 3510);
      const base = (climb + viaRise) * descend + rollercoaster + viaArch;
      const flatEnv = envSmooth(s, 105, 190, cfg.finishS - 290, cfg.finishS - 190);
      return base * flatEnv;
    },
    tunnelLabel: 'RED ROCK ARCH',
    viaductLabel: 'CANYON SKYWAY',
    wetLabel: 'OASIS CROSSING'
  },
  pacific_horizon: {
    finishS: 3500,
    totalLength: 3740,
    tunnelRange: [1220, 1450],
    skywayRange: [1450, 2500],
    wetRange: [2620, 3080],
    wetVisualFade: 34,
    boostZones: [
      [1540, 1605],
      [1900, 1970],
      [2260, 2325],
      [3220, 3280]
    ],
    dividerStyle: 'double_yellow',
    treeTint: 0x35643c,
    treeSSS: 0xa0d672,
    coastSide: -1,
    viaductElev: 24.0,
    tunnelElev: 19.0,
    headingFn: (s: number) => {
      const mtnEnv = envSmooth(s, 105, 250, 1140, 1300);
      const galEnv = envSmooth(s, 1160, 1280, 1390, 1510);
      const viaEnv = envSmooth(s, 1430, 1600, 2360, 2520);
      const coastEnv = envSmooth(s, 2480, 2650, 3180, 3340);
      const mtnYaw = Math.sin(s * 0.0082) * 0.36 + Math.sin(s * 0.015) * 0.14;
      const galYaw = Math.sin((s - 1220) * 0.007) * 0.13;
      const viaYaw = -Math.sin((s - 1450) * 0.0038) * 0.21;
      const coastYaw = Math.sin((s - 2500) * 0.009) * 0.32 + Math.cos((s - 2500) * 0.017) * 0.10;
      return mtnYaw * mtnEnv + galYaw * galEnv + viaYaw * viaEnv + coastYaw * coastEnv;
    },
    elevationFn: (s: number, cfg: TrackLayoutConfig) => {
      const climb = THREE.MathUtils.smoothstep(s, 105, 680) * cfg.tunnelElev;
      const bluff = envSmooth(s, 220, 480, 1000, 1220) * (Math.sin(s * 0.0072) * 3.8);
      const viaRise = THREE.MathUtils.smoothstep(s, 1380, 1660) * (cfg.viaductElev - cfg.tunnelElev);
      const viaArch = envSmooth(s, 1500, 1980, 1980, 2460) * 3.6;
      const descend = 1.0 - THREE.MathUtils.smoothstep(s, 2490, 3220);
      const base = (climb + viaRise) * descend + bluff + viaArch;
      const flatEnv = envSmooth(s, 100, 180, cfg.finishS - 270, cfg.finishS - 180);
      return base * flatEnv;
    },
    tunnelLabel: 'HEADLAND GALLERY',
    viaductLabel: 'PACIFIC VIADUCT',
    wetLabel: 'COASTAL MIST'
  }
};

// Clean elevation helper without sierra_canyon conditional doubling
function evaluateElevation(cfg: TrackLayoutConfig, trackId: TrackId, s: number): number {
  if (trackId === 'sierra_canyon') {
    const climb = THREE.MathUtils.smoothstep(s, 110, 740) * cfg.tunnelElev;
    const ridge = envSmooth(s, 240, 560, 1180, 1440) * (Math.sin(s * 0.0068) * 4.2 + Math.cos(s * 0.0115) * 1.9);
    const viaRise = THREE.MathUtils.smoothstep(s, 1560, 1860) * (cfg.viaductElev - cfg.tunnelElev);
    const viaArch = envSmooth(s, 1720, 2180, 2180, 2640) * 3.8;
    const descend = 1.0 - THREE.MathUtils.smoothstep(s, 2660, 3360);
    const base = (climb + viaRise) * descend + ridge + viaArch;
    const flatEnv = envSmooth(s, 105, 190, cfg.finishS - 290, cfg.finishS - 190);
    return base * flatEnv;
  }
  return cfg.elevationFn(s, cfg);
}

// ---------------------------------------------------------------------------
// Resource tracking & geometry utilities
// ---------------------------------------------------------------------------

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

/**
 * Merges BufferGeometries sharing layout (`position`, `normal`, `uv`, optional `color`)
 * into a single non-indexed BufferGeometry for instancing or static batching.
 */
function mergeSimpleGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (parts.length === 0) return new THREE.BufferGeometry();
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
 * Collapses multiple ribbon groups sharing the same Material (e.g. left + right
 * shoulders, kerbs, guardrails, parapets, embankments) into a single draw call.
 */
function mergeRibbonGroups(
  res: LocalResources,
  groups: THREE.Group[],
  material: THREE.Material,
  receiveShadow = true,
  castShadow = false
): THREE.Group {
  const parts: THREE.BufferGeometry[] = [];
  for (const g of groups) {
    g.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.isMesh && m.geometry) {
        parts.push(m.geometry);
      }
    });
  }
  const out = new THREE.Group();
  if (parts.length === 0) return out;
  const merged = trackGeo(res, parts.length === 1 ? parts[0] : mergeSimpleGeometries(parts));
  const mesh = new THREE.Mesh(merged, material);
  mesh.receiveShadow = receiveShadow;
  mesh.castShadow = castShadow;
  out.add(mesh);
  return out;
}

/**
 * Lightweight static batcher grouping meshes by shared Material so large architectural
 * landmarks (paddock, grandstands, timing tower, gantries, pylons, cables, tunnel walls)
 * collapse into < 10 draw calls total!
 */
class StaticBatcher {
  private buckets = new Map<
    THREE.Material,
    { parts: THREE.BufferGeometry[]; castShadow: boolean; receiveShadow: boolean }
  >();

  public add(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    matrix: THREE.Matrix4,
    castShadow = false,
    receiveShadow = true
  ): void {
    const clone = geo.index ? geo.toNonIndexed() : geo.clone();
    clone.applyMatrix4(matrix);
    if (!clone.attributes.normal) clone.computeVertexNormals();
    let bucket = this.buckets.get(mat);
    if (!bucket) {
      bucket = { parts: [], castShadow: false, receiveShadow: false };
      this.buckets.set(mat, bucket);
    }
    bucket.parts.push(clone);
    if (castShadow) bucket.castShadow = true;
    if (receiveShadow) bucket.receiveShadow = true;
  }

  public addBox(
    sx: number,
    sy: number,
    sz: number,
    mat: THREE.Material,
    localPos: THREE.Vector3,
    parentMatrix: THREE.Matrix4,
    localRot?: THREE.Euler,
    castShadow = false,
    receiveShadow = true
  ): void {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    const lm = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    if (localRot) q.setFromEuler(localRot);
    lm.compose(localPos, q, _oneVec);
    _batchTmpMat.multiplyMatrices(parentMatrix, lm);
    this.add(g, mat, _batchTmpMat, castShadow, receiveShadow);
    g.dispose();
  }

  public addCylinder(
    rt: number,
    rb: number,
    h: number,
    segs: number,
    mat: THREE.Material,
    localPos: THREE.Vector3,
    parentMatrix: THREE.Matrix4,
    localRot?: THREE.Euler,
    castShadow = false,
    receiveShadow = true
  ): void {
    const g = new THREE.CylinderGeometry(rt, rb, h, segs);
    const lm = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    if (localRot) q.setFromEuler(localRot);
    lm.compose(localPos, q, _oneVec);
    _batchTmpMat.multiplyMatrices(parentMatrix, lm);
    this.add(g, mat, _batchTmpMat, castShadow, receiveShadow);
    g.dispose();
  }

  public addBeamBetween(
    a: THREE.Vector3,
    b: THREE.Vector3,
    radius: number,
    segs: number,
    mat: THREE.Material,
    castShadow = false
  ): void {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    if (len < 0.05) return;
    const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(WORLD_UP, dir.normalize());
    const m = new THREE.Matrix4().compose(mid, q, _oneVec);
    const g = new THREE.CylinderGeometry(radius, radius, len, segs, 1);
    this.add(g, mat, m, castShadow, false);
    g.dispose();
  }

  public flush(res: LocalResources, target: THREE.Group): void {
    for (const [mat, bucket] of this.buckets.entries()) {
      if (bucket.parts.length === 0) continue;
      const merged = trackGeo(res, mergeSimpleGeometries(bucket.parts));
      for (const p of bucket.parts) p.dispose();
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = bucket.castShadow;
      mesh.receiveShadow = bucket.receiveShadow;
      target.add(mesh);
    }
    this.buckets.clear();
  }
}

const _oneVec = new THREE.Vector3(1, 1, 1);
const _batchTmpMat = new THREE.Matrix4();

// ---------------------------------------------------------------------------
// Track-local high-resolution procedural PBR textures
// ---------------------------------------------------------------------------

/**
 * Lightweight world-space dual-scale asphalt breakup shader injected via onBeforeCompile.
 * Breaks up distance tiling & injects crisp macro weathering + fine close-up mineral grit.
 * Lead Architect hook: pbrMaterials.applyDualScaleAsphalt can also be attached directly here.
 */
/**
 * Real-WebP highway asphalt shader injected via onBeforeCompile:
 * Draws infinite-resolution anti-aliased lane markings (white edge lines, rumble strips,
 * double-yellow / dashed amber center lines, tire-wear tracks, skyway expansion joints,
 * and rain puddle gloss) directly over photographic `/textures/asphalt_road_*.webp`.
 */
function applyRealWebPAsphaltShader(
  mat: THREE.MeshStandardMaterial,
  variant: 'road' | 'skyway' | 'wet',
  dividerStyle: 'double_yellow' | 'amber_dash',
  roadTileX: number,
  uvScaleV: number
): void {
  const isWet = variant === 'wet';
  const isSkyway = variant === 'skyway';
  const isDoubleYellow = dividerStyle === 'double_yellow';
  const prevCompile = mat.onBeforeCompile.bind(mat);
  const prevKey = mat.customProgramCacheKey.bind(mat);

  mat.customProgramCacheKey = () =>
    `${prevKey()}|apexRealAsph_${variant}_${dividerStyle}_${roadTileX.toFixed(2)}`;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile(shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vApexRoadWP;\nvarying vec2 vApexRoadUV;'
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vApexRoadWP = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vApexRoadUV = vec2(uv.x / ${roadTileX.toFixed(4)}, uv.y / ${Math.max(1e-5, uvScaleV).toFixed(6)});`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vApexRoadWP;
        varying vec2 vApexRoadUV;
        float apexHash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float apexVNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = apexHash21(i);
          float b = apexHash21(i + vec2(1.0, 0.0));
          float c = apexHash21(i + vec2(0.0, 1.0));
          float d = apexHash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float _ru = vApexRoadUV.x;
        float _rs = vApexRoadUV.y;
        float _macroA = apexVNoise(vApexRoadWP.xz * 0.042);
        float _macroB = apexVNoise(vApexRoadWP.xz * 0.19 + 7.3);
        float _camDistR = length(vViewPosition);
        float _microFade = 1.0 - smoothstep(10.0, 48.0, _camDistR);
        float _grit = (apexVNoise(vApexRoadWP.xz * 7.5) - 0.5) * 0.024 * _microFade;

        // Subtle macro asphalt weathering (prevents repeating tile grid at any altitude)
        diffuseColor.rgb *= (0.85 + _macroA * 0.20 + (_macroB - 0.5) * 0.09);
        diffuseColor.rgb += vec3(_grit);

        // Rich darker rubber-worn dual tire tracks in each driving lane
        float _sway = sin(_rs * 0.032) * 0.011;
        float _w1 = 1.0 - smoothstep(0.014, 0.072, abs(_ru - (0.205 + _sway)));
        float _w2 = 1.0 - smoothstep(0.014, 0.072, abs(_ru - (0.335 + _sway)));
        float _w3 = 1.0 - smoothstep(0.014, 0.072, abs(_ru - (0.665 + _sway)));
        float _w4 = 1.0 - smoothstep(0.014, 0.072, abs(_ru - (0.795 + _sway)));
        float _wear = max(max(_w1, _w2), max(_w3, _w4)) * (0.68 + 0.32 * _macroA);
        diffuseColor.rgb *= (1.0 - _wear * 0.22);

        // Faint tar-sealed longitudinal & transverse asphalt micro-cracks (distance-faded)
        float _crackFade = 1.0 - smoothstep(18.0, 76.0, _camDistR);
        float _crackL = apexVNoise(vec2(_ru * 6.5 + 1.3, _rs * 0.042));
        float _crackT = apexVNoise(vec2(_ru * 2.4 - 3.7, _rs * 0.14));
        float _cMaskL = (1.0 - smoothstep(0.0, 0.022, abs(_crackL - 0.5))) * step(0.54, _macroB);
        float _cMaskT = (1.0 - smoothstep(0.0, 0.018, abs(_crackT - 0.5))) * step(0.62, _macroA);
        float _tarCrack = max(_cMaskL, _cMaskT * 0.85) * _crackFade;
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.48, _tarCrack * 0.55);

        // Subtle sunlit quartz/aggregate micro-sparkle flecks
        float _spFade = 1.0 - smoothstep(8.0, 44.0, _camDistR);
        float _sparkle = smoothstep(0.956, 0.992, apexHash21(floor(vApexRoadWP.xz * 26.0))) * _spFade;
        diffuseColor.rgb += vec3(0.085, 0.082, 0.076) * _sparkle;

        float _paintWear = 0.88 + 0.12 * _macroB;
        float _aaU = max(fwidth(_ru), 0.0022);

        ${isWet ? `
        float _pNoise = apexVNoise(vApexRoadWP.xz * 0.16 + 2.1) * 0.65 + apexVNoise(vApexRoadWP.xz * 0.42 - 4.7) * 0.35;
        float _damp = smoothstep(0.28, 0.48, _pNoise);
        float _puddle = smoothstep(0.49, 0.62, _pNoise);
        diffuseColor.rgb *= mix(0.68, 0.38, _puddle * 0.8 + _damp * 0.2);
        ` : isSkyway ? `
        // Lighter sunlit polymer/concrete skyway deck + transverse steel expansion joints
        diffuseColor.rgb = diffuseColor.rgb * 1.32 + vec3(0.028, 0.034, 0.044);
        float _jDist = abs(fract(_rs / 12.0 + 0.5) - 0.5) * 12.0;
        float _joint = 1.0 - smoothstep(0.03, 0.12, _jDist);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045, 0.05, 0.062), _joint * 0.78);

        float _eDist = min(abs(_ru - 0.048), abs(_ru - 0.952));
        float _eMask = (1.0 - smoothstep(0.0085, 0.0085 + _aaU, _eDist)) * _paintWear;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.88, 0.92), _eMask);

        float _dash = step(0.18, fract(_rs / 12.0)) * (1.0 - step(0.66, fract(_rs / 12.0)));
        float _cMask = (1.0 - smoothstep(0.0065, 0.0065 + _aaU, abs(_ru - 0.5))) * _dash * _paintWear;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.90, 0.92, 0.95), _cMask);
        ` : `
        // Subtle rumble shoulder indentations outside solid white edge lines
        float _rDist = min(abs(_ru - 0.024), abs(_ru - 0.976));
        float _rGroove = step(0.0, sin(_rs * 7.8)) * (1.0 - smoothstep(0.008, 0.014, _rDist));
        diffuseColor.rgb *= (1.0 - _rGroove * 0.22);

        // Crisp solid white shoulder edge stripes
        float _eDist = min(abs(_ru - 0.052), abs(_ru - 0.948));
        float _eMask = (1.0 - smoothstep(0.0085, 0.0085 + _aaU, _eDist)) * _paintWear;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.88, 0.90), _eMask);

        // Center divider lines (double yellow or dashed amber)
        ${isDoubleYellow ? `
        float _dMask = max(
          1.0 - smoothstep(0.0055, 0.0055 + _aaU, abs(_ru - 0.486)),
          1.0 - smoothstep(0.0055, 0.0055 + _aaU, abs(_ru - 0.514))
        ) * _paintWear;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.58, 0.06), _dMask);
        ` : `
        float _dash = step(0.10, fract(_rs / 12.0)) * (1.0 - step(0.56, fract(_rs / 12.0)));
        float _cMask = (1.0 - smoothstep(0.0068, 0.0068 + _aaU, abs(_ru - 0.5))) * _dash * _paintWear;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.88, 0.62, 0.08), _cMask);
        `}
        `}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float _macR = apexVNoise(vApexRoadWP.xz * 0.065 + 19.1);
        ${isWet ? `
        float _pNoiseR = apexVNoise(vApexRoadWP.xz * 0.16 + 2.1) * 0.65 + apexVNoise(vApexRoadWP.xz * 0.42 - 4.7) * 0.35;
        float _pudR = smoothstep(0.46, 0.62, _pNoiseR);
        roughnessFactor = clamp(mix(0.32 + (_macR - 0.5) * 0.14, 0.06, _pudR), 0.05, 0.55);
        ` : `
        float _wearR = _wear * 0.11 + _tarCrack * 0.14 + _sparkle * 0.24;
        roughnessFactor = clamp(roughnessFactor + (_macR - 0.5) * 0.12 - 0.08 - _wearR, 0.56, 0.88);
        `}`
      );
  };
  mat.needsUpdate = true;
}

/**
 * Injects gentle GPU vertex breeze sway for alpha-card pine boughs and roadside grass tufts.
 * Chains cleanly with applyFoliageSSS and applyVolumetricHaze via unique customProgramCacheKey.
 */
function applyWindSwayShader(
  mat: THREE.MeshStandardMaterial,
  amplitude: number,
  heightWeightScale: number,
  cacheTag: string
): { value: number } {
  const uWindTime = { value: 0 };
  const prevCompile = mat.onBeforeCompile.bind(mat);
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|apexWind_${cacheTag}`;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile(shader, renderer);
    shader.uniforms.uWindTime = uWindTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWindTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 _instPosW = vec3(0.0);
        #ifdef USE_INSTANCING
          _instPosW = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #endif
        float _wMask = clamp(max(0.0, position.y) * ${heightWeightScale.toFixed(4)}, 0.0, 1.4);
        float _wPhase = uWindTime * 1.35 + _instPosW.x * 0.13 + _instPosW.z * 0.11 + position.y * 0.25;
        transformed.x += sin(_wPhase) * ${amplitude.toFixed(4)} * _wMask;
        transformed.z += cos(_wPhase * 0.78 + 1.4) * ${(amplitude * 0.65).toFixed(4)} * _wMask;`
      );
  };
  mat.needsUpdate = true;
  return uWindTime;
}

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

  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fillRect(0, 0, 512, 32);
  ctx.fillStyle = accentLine;
  ctx.fillRect(0, 0, 512, 8);
  ctx.fillRect(0, 120, 512, 8);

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
  ctx.font = '900 44px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 67, 452);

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

  ctx.fillStyle = '#facc15';
  for (const ox of [22, 108, 194]) {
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

      const shade = 0.88 + rib * 0.14 + (grit - 0.5) * 0.08;
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.max(24, (isRed ? 196 : 228) * shade - darkMark * 90);
      img.data[idx + 1] = Math.max(24, (isRed ? 38 : 228) * shade - darkMark * 85);
      img.data[idx + 2] = Math.max(24, (isRed ? 38 : 224) * shade - darkMark * 80);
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
      const streak = fbm2D(u * 18, v * 2.5, 2, 8861);
      const fine = seededHash2D(x, y, 8837);
      const seam = u < 0.015 || v < 0.015 || Math.abs(v - 0.5) < 0.01 ? 0.25 : 0;
      const base = 160 + (n - 0.5) * 30 + (streak - 0.5) * 16 + (fine - 0.5) * 12 - seam * 100;
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.max(40, Math.min(230, base));
      img.data[idx + 1] = Math.max(40, Math.min(232, base + 2));
      img.data[idx + 2] = Math.max(44, Math.min(235, base + 5));
      img.data[idx + 3] = 255;
      heights[y * size + x] = 0.5 + n * 0.35 + fine * 0.15 - seam * 0.75;
      const rough = Math.round(Math.min(255, Math.max(150, (0.76 + (1 - n) * 0.15 + seam * 0.18) * 255)));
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
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 110, 512, 14);
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 124, 512, 6);
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 130, 512, 10);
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
      const shade = 0.86 + 0.14 * (1 - ny * 0.5);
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
// Continuous C2 mountain-to-coast highway spline generation (ZERO gaps/loops!)
// ---------------------------------------------------------------------------

// Hand-crafted clockwise grand Mountain-to-Coast Circuit (~3,640m closed C2 Catmull-Rom loop)
const SIERRA_CLOSED_LOOP_POINTS: readonly THREE.Vector3[] = [
  // Dead-straight Start/Finish Paddock Boulevard heading -Z along x = 0 (y = 0)
  new THREE.Vector3(0, 0, 165),
  new THREE.Vector3(0, 0, 80),
  new THREE.Vector3(0, 0, 0),
  new THREE.Vector3(0, 0, -90),
  new THREE.Vector3(0, 0, -190),
  // Smooth sweeping climb North-East into Sierra Mountain canyon
  new THREE.Vector3(58, 3.5, -352),
  new THREE.Vector3(192, 9.5, -490),
  new THREE.Vector3(356, 15.5, -546),
  new THREE.Vector3(536, 19.5, -622),
  new THREE.Vector3(730, 22.0, -626),
  new THREE.Vector3(908, 22.5, -528),
  // Speed trap ~960 -> Sierra Gallery rock tunnel (~1420..1640)
  new THREE.Vector3(1030, 22.0, -358),
  new THREE.Vector3(1092, 22.5, -168),
  new THREE.Vector3(1098, 24.5, 25),
  // Elevated Coastal Headland Viaduct (y = 24..28m, outer left faces open ocean!)
  new THREE.Vector3(1042, 27.5, 222),
  new THREE.Vector3(908, 28.0, 390),
  new THREE.Vector3(708, 24.5, 488),
  // Sweeping descent: Coastal Drift Zone (~2580..3000) & Sea Spray Zone (~3040..3320)
  new THREE.Vector3(478, 16.0, 518),
  new THREE.Vector3(258, 7.5, 482),
  new THREE.Vector3(94, 2.0, 396),
  new THREE.Vector3(15, 0.2, 272)
];

const REAR_EXTENSION_LEN = 200.0;

function generateSamples(trackId: TrackId): {
  samples: TrackSample[];
  visualSamples: TrackSample[];
  totalLength: number;
  finishS: number;
  stepLen: number;
  isClosedLoop: boolean;
  cfg: TrackLayoutConfig;
} {
  const cfg = TRACK_LAYOUTS[trackId];
  const isClosedLoop = Boolean(cfg.isClosedLoop);
  const { tunnelRange, skywayRange, boostZones } = cfg;

  let positions: THREE.Vector3[] = [];
  let totalLength = cfg.totalLength;
  let finishS = cfg.finishS;
  let stepLen = SAMPLE_STEP;
  let count = 0;

  if (isClosedLoop && trackId === 'sierra_canyon') {
    const curve = new THREE.CatmullRomCurve3(
      SIERRA_CLOSED_LOOP_POINTS.map((p) => p.clone()),
      true,
      'centripetal'
    );
    totalLength = curve.getLength();
    count = Math.round(totalLength / SAMPLE_STEP);
    stepLen = totalLength / count;
    finishS = Math.round(totalLength - 52);

    // Align s = 0 precisely at (0, 0, 0) heading -Z along Start/Finish Paddock Boulevard
    let zeroU = 0;
    let bestD = Infinity;
    for (let i = 0; i < 4000; i++) {
      const u = i / 4000;
      const p = curve.getPointAt(u);
      if (Math.abs(p.x) < 12 && Math.abs(p.z) < 12) {
        const d = Math.hypot(p.x, p.z);
        if (d < bestD) {
          bestD = d;
          zeroU = u;
        }
      }
    }

    for (let i = 0; i < count; i++) {
      const p = curve.getPointAt((zeroU + i / count) % 1);
      // Lock the Start/Finish Paddock Boulevard cleanly flat at y = 0.0m (zero spline dip!)
      const sApprox = i * stepLen;
      const nearPaddock =
        Math.min(sApprox, totalLength - sApprox) < 165 && Math.abs(p.x) < 16;
      if (nearPaddock) {
        p.y = 0;
      } else {
        const blend = THREE.MathUtils.smoothstep(
          Math.min(sApprox, totalLength - sApprox),
          145,
          240
        );
        p.y = Math.max(0, p.y) * blend;
      }
      positions.push(p);
    }
    // Exact wrap seam copy at index `count`
    positions.push(positions[0].clone());
  } else {
    count = Math.floor(totalLength / SAMPLE_STEP);
    stepLen = SAMPLE_STEP;
    const xCur = { x: 0, z: 0 };
    for (let i = 0; i <= count; i++) {
      const s = i * stepLen;
      if (i > 0) {
        const sMid = s - stepLen * 0.5;
        const yaw = cfg.headingFn(sMid);
        xCur.x += Math.sin(yaw) * stepLen;
        xCur.z -= Math.cos(yaw) * stepLen;
      }
      const y = evaluateElevation(cfg, trackId, s);
      positions.push(new THREE.Vector3(xCur.x, y, xCur.z));
    }
  }

  // Second pass: smooth tangents from central difference (periodic on closed loops!)
  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i <= count; i++) {
    let pPrev: THREE.Vector3;
    let pNext: THREE.Vector3;
    if (isClosedLoop) {
      const idx = i % count;
      pPrev = positions[(idx - 1 + count) % count];
      pNext = positions[(idx + 1) % count];
    } else {
      pPrev = positions[Math.max(0, i - 1)];
      pNext = positions[Math.min(count, i + 1)];
    }
    tangents.push(new THREE.Vector3().subVectors(pNext, pPrev).normalize());
  }

  // Third pass: signed horizontal curvature & gently smoothed highway banking
  const rawCurv = new Float32Array(count + 1);
  const tmpRight = new THREE.Vector3();
  const dTan = new THREE.Vector3();
  for (let i = 0; i <= count; i++) {
    let prev: THREE.Vector3;
    let next: THREE.Vector3;
    let span: number;
    if (isClosedLoop) {
      const idx = i % count;
      prev = tangents[(idx - 1 + count) % count];
      next = tangents[(idx + 1) % count];
      span = stepLen * 2;
    } else {
      prev = tangents[Math.max(0, i - 1)];
      next = tangents[Math.min(count, i + 1)];
      span = Math.max(stepLen, (Math.min(count, i + 1) - Math.max(0, i - 1)) * stepLen);
    }
    tmpRight.crossVectors(tangents[i], WORLD_UP).normalize();
    dTan.subVectors(next, prev);
    rawCurv[i] = THREE.MathUtils.clamp(dTan.dot(tmpRight) / span, -0.02, 0.02);
  }

  const samples: TrackSample[] = [];
  for (let i = 0; i <= count; i++) {
    const s = i === count && isClosedLoop ? totalLength : i * stepLen;
    let curvSum = 0;
    let curvCnt = 0;
    for (let k = -2; k <= 2; k++) {
      if (isClosedLoop) {
        const ki = ((i % count) + k + count) % count;
        curvSum += rawCurv[ki];
        curvCnt++;
      } else {
        const ki = i + k;
        if (ki >= 0 && ki <= count) {
          curvSum += rawCurv[ki];
          curvCnt++;
        }
      }
    }
    const curvature = curvSum / Math.max(1, curvCnt);

    const inTunnel = s >= tunnelRange[0] && s <= tunnelRange[1];
    const isSkyway = s >= skywayRange[0] && s <= skywayRange[1];
    const surface: TrackSample['surface'] = isSkyway ? 'skyway' : 'asphalt';

    // Seamless smooth width transitions (16m mountain -> 17.5m bridge -> 18.0m paddock boulevard)
    let width = 16.0;
    if (isClosedLoop) {
      const distFromSeam = Math.min(s, totalLength - s);
      const paddockBlend = 1.0 - THREE.MathUtils.smoothstep(distFromSeam, 120, 230);
      const skyEnter = THREE.MathUtils.smoothstep(s, skywayRange[0] - 60, skywayRange[0]);
      const skyExit = 1.0 - THREE.MathUtils.smoothstep(s, skywayRange[1], skywayRange[1] + 60);
      const skyBlend = skyEnter * skyExit;
      width = THREE.MathUtils.lerp(16.0, 17.5, skyBlend);
      width = THREE.MathUtils.lerp(width, 18.0, paddockBlend);
    } else if (isSkyway) {
      width = 17.5;
    } else if (s > skywayRange[1]) {
      const fBlend = THREE.MathUtils.smoothstep(s, finishS - 360, finishS - 180);
      const sBlend = THREE.MathUtils.smoothstep(s, skywayRange[1], skywayRange[1] + 60);
      width = THREE.MathUtils.lerp(17.5, 16.5, sBlend);
      width = THREE.MathUtils.lerp(width, 18.5, fBlend);
    } else if (s > skywayRange[0] - 60) {
      width = THREE.MathUtils.lerp(16.0, 17.5, THREE.MathUtils.smoothstep(s, skywayRange[0] - 60, skywayRange[0]));
    }

    let shoulderWidth = isSkyway ? 0 : SHOULDER_WIDTH_ROAD;
    if (inTunnel) {
      shoulderWidth = SHOULDER_WIDTH_TUNNEL;
    }

    // Authentic subtle highway banking leaning into turns (zero at paddock boulevard & tunnel)
    const bankEnv = isClosedLoop
      ? Math.min(
          1,
          envSmooth(s, 150, 260, tunnelRange[0] - 40, tunnelRange[0] + 10) +
            envSmooth(s, skywayRange[0] + 20, skywayRange[0] + 120, totalLength - 270, totalLength - 165)
        )
      : Math.min(
          1,
          envSmooth(s, 110, 220, tunnelRange[0] - 40, tunnelRange[0] + 10) +
            envSmooth(s, skywayRange[0] + 20, skywayRange[0] + 120, finishS - 290, finishS - 190)
        );
    const bankAngle = THREE.MathUtils.clamp(curvature * 5.2, -0.078, 0.078) * bankEnv;

    const tan = tangents[i];
    const flatRight = new THREE.Vector3().crossVectors(tan, WORLD_UP).normalize();
    const flatUp = new THREE.Vector3().crossVectors(flatRight, tan).normalize();
    const cosB = Math.cos(bankAngle);
    const sinB = Math.sin(bankAngle);
    const right = new THREE.Vector3()
      .addScaledVector(flatRight, cosB)
      .addScaledVector(flatUp, -sinB)
      .normalize();
    const up = new THREE.Vector3()
      .addScaledVector(flatUp, cosB)
      .addScaledVector(flatRight, sinB)
      .normalize();

    const isBoost = boostZones.some(([a, b]) => s >= a && s <= b);
    samples.push({
      s,
      pos: positions[i],
      tangent: tan,
      right,
      up,
      width,
      shoulderWidth,
      surface,
      isBoost,
      isLoop: false,
      inTunnel,
      bankAngle,
      jumpBoostY: 0,
      curvature
    });
  }

  // Exact closure invariant on sample[count] for closed-loop tracks
  if (isClosedLoop && samples.length > 1) {
    const first = samples[0];
    samples[samples.length - 1] = {
      ...first,
      s: totalLength,
      pos: first.pos.clone(),
      tangent: first.tangent.clone(),
      right: first.right.clone(),
      up: first.up.clone()
    };
  }

  // For non-loop tracks, extend visual scenery 200m seamlessly behind s = 0 so reversing NEVER shows a cut-off edge!
  let visualSamples = samples;
  if (!isClosedLoop && samples.length > 0) {
    const s0 = samples[0];
    const rearCount = Math.round(REAR_EXTENSION_LEN / SAMPLE_STEP);
    const rearSamples: TrackSample[] = [];
    for (let i = rearCount; i >= 1; i--) {
      const distBack = i * SAMPLE_STEP;
      const rearPos = s0.pos.clone().addScaledVector(s0.tangent, -distBack);
      rearSamples.push({
        s: -distBack,
        pos: rearPos,
        tangent: s0.tangent.clone(),
        right: s0.right.clone(),
        up: s0.up.clone(),
        width: s0.width,
        shoulderWidth: SHOULDER_WIDTH_ROAD,
        surface: 'asphalt',
        isBoost: false,
        isLoop: false,
        inTunnel: false,
        bankAngle: 0,
        jumpBoostY: 0,
        curvature: 0
      });
    }
    visualSamples = [...rearSamples, ...samples];
  }

  return { samples, visualSamples, totalLength, finishS, stepLen, isClosedLoop, cfg };
}

// ---------------------------------------------------------------------------
// Fast terrain heightfield anchored to the ACTUAL winding spline corridor
// ---------------------------------------------------------------------------

interface TerrainBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  centerX: number;
  centerZ: number;
  sizeX: number;
  sizeZ: number;
}

/**
 * Ridged multifractal mountain spine noise using existing fbm2D(octaves=1) import.
 * Produces sharp alpine crests (`1 - |2n - 1|`) squared with octave weighting
 * instead of soft rolling value-noise mounds.
 */
function ridgedFbm2D(x: number, z: number, octaves = 5, seed = 4337): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1.0;
  let weight = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = fbm2D(x * freq, z * freq, 1, seed + i * 131);
    let signal = 1.0 - Math.abs(n * 2.0 - 1.0);
    signal = signal * signal * weight;
    weight = THREE.MathUtils.clamp(signal * 1.85, 0.18, 1.0);
    sum += signal * amp;
    norm += amp;
    freq *= 2.08;
    amp *= 0.48;
  }
  return norm > 0 ? sum / norm : 0;
}

function createTerrainHeightEvaluator(
  samples: TrackSample[],
  cfg: TrackLayoutConfig,
  trackId: TrackId,
  safeTrenchR = 44.0
) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const pts: Array<{
    x: number;
    y: number;
    z: number;
    s: number;
    rx: number;
    rz: number;
    isSkyway: boolean;
  }> = [];

  for (let i = 0; i < samples.length; i += 2) {
    const c = samples[i];
    if (c.pos.x < minX) minX = c.pos.x;
    if (c.pos.x > maxX) maxX = c.pos.x;
    if (c.pos.z < minZ) minZ = c.pos.z;
    if (c.pos.z > maxZ) maxZ = c.pos.z;
    pts.push({
      x: c.pos.x,
      y: c.pos.y,
      z: c.pos.z,
      s: c.s,
      rx: c.right.x,
      rz: c.right.z,
      isSkyway: c.surface === 'skyway'
    });
  }

  const marginX = 760;
  const marginZ = 720;
  const bounds: TerrainBounds = {
    minX: minX - marginX,
    maxX: maxX + marginX,
    minZ: minZ - marginZ,
    maxZ: maxZ + marginZ,
    centerX: (minX + maxX) * 0.5,
    centerZ: (minZ + maxZ) * 0.5,
    sizeX: maxX - minX + marginX * 2,
    sizeZ: maxZ - minZ + marginZ * 2
  };

  const trackSeed = trackId === 'sierra_canyon' ? 4337 : trackId === 'red_rock_volcano' ? 5171 : 6043;
  const ridgeFreq = trackId === 'red_rock_volcano' ? 0.0029 : trackId === 'pacific_horizon' ? 0.0024 : 0.0026;
  const spineScale = trackId === 'red_rock_volcano' ? 148 : trackId === 'pacific_horizon' ? 132 : 156;

  const evaluate = (
    x: number,
    z: number
  ): { h: number; coastMask: number; roadDist: number; nearestY: number; nearestS: number; gullyDepth: number } => {
    let minDistSq = Infinity;
    let nearestY = 0;
    let nearestS = 0;
    let nearestRx = 1;
    let nearestRz = 0;
    let nearestX = 0;
    let nearestZ = 0;
    let nearestSkyway = false;

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const dx = x - p.x;
      const dz = z - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDistSq) {
        minDistSq = dSq;
        nearestY = p.y;
        nearestS = p.s;
        nearestRx = p.rx;
        nearestRz = p.rz;
        nearestX = p.x;
        nearestZ = p.z;
        nearestSkyway = p.isSkyway;
      }
    }

    const roadDist = Math.sqrt(minDistSq);
    const signedLat = (x - nearestX) * nearestRx + (z - nearestZ) * nearestRz;
    const towardOcean = signedLat * cfg.coastSide; // > 0 on ocean side

    // Keep land solid right up to the bridge deck abutment (s = skyStart + 14..skyEnd - 14)
    // and keep coastal drop-offs strictly outside roadDist > 26m so shoulders never float over water!
    const skyStart = cfg.skywayRange[0];
    const skyEnd = cfg.skywayRange[1];
    const offRoadMask = THREE.MathUtils.smoothstep(roadDist, 26, 46);
    const seaAlongViaduct = envSmooth(nearestS, skyStart + 14, skyStart + 68, skyEnd - 68, skyEnd - 14);
    const seaBesideCoast = (cfg.isClosedLoop
      ? envSmooth(nearestS, cfg.tunnelRange[0] - 80, skyStart - 40, cfg.wetRange[1] + 40, cfg.wetRange[1] + 190) *
        THREE.MathUtils.smoothstep(towardOcean, 34, 145)
      : THREE.MathUtils.smoothstep(nearestS, skyStart - 160, skyEnd + 80) *
        THREE.MathUtils.smoothstep(towardOcean, 36, 155)) * offRoadMask;
    const seaBesideFinish = (cfg.isClosedLoop
      ? 0
      : THREE.MathUtils.smoothstep(nearestS, cfg.finishS - 540, cfg.finishS - 180) *
        THREE.MathUtils.smoothstep(towardOcean, 48, 175)) * offRoadMask;
    const coastMask = Math.max(seaAlongViaduct, seaBesideCoast, seaBesideFinish);

    const detailNoise = fbm2D(x * 0.015 + 7.2, z * 0.015 + 3.3, 3, 3371);

    // STRICT GUARANTEE: ZERO terrain vertex within SAFE_TRENCH_R of ANY road point can ever exceed roadY - 2.8m!
    // (44m on Balanced/Quality brings sunlit cliffs right next to highway; 64m on Performance covers coarse quads.)
    const SAFE_TRENCH_R = safeTrenchR;
    let h = nearestY - 2.8;
    let gullyDepth = 0;

    const deepViaductSea =
      nearestSkyway &&
      nearestS >= skyStart + 14 &&
      nearestS <= skyEnd - 14 &&
      roadDist < 190;

    if (deepViaductSea) {
      // Deep open ocean seabed under coastal viaduct bridge piers
      h = -22.0 - detailNoise * 5.0;
    } else if (roadDist <= SAFE_TRENCH_R) {
      h = nearestY - 2.8 - coastMask * 16.0;
    } else {
      const riseFactor = THREE.MathUtils.smoothstep(roadDist, SAFE_TRENCH_R, SAFE_TRENCH_R + 124);
      // Keep dramatic canyon hills on the mountain side; open scenic sea views on coastal side
      const oceanSideSuppress = towardOcean > 0
        ? 1.0 - THREE.MathUtils.smoothstep(nearestS, cfg.tunnelRange[0] - 280, cfg.tunnelRange[1] + 40) * 0.76
        : 1.0;

      // 1) Domain-warped ridged multifractal mountain spine (sharp alpine crests)
      const warpX = (fbm2D(x * 0.0022 + 3.1, z * 0.0022 + 8.7, 3, trackSeed + 41) - 0.5) * 145;
      const warpZ = (fbm2D(x * 0.0022 + 12.4, z * 0.0022 + 2.3, 3, trackSeed + 83) - 0.5) * 145;
      const mx = x + warpX;
      const mz = z + warpZ;

      const spine = ridgedFbm2D(mx * ridgeFreq + 1.7, mz * ridgeFreq + 4.3, 5, trackSeed);
      const secondaryRidge = ridgedFbm2D(mx * (ridgeFreq * 2.2) + 9.2, mz * (ridgeFreq * 2.2) + 1.4, 4, trackSeed + 211);

      // 2) Slope-aligned domain-warped hydraulic erosion gullies (V-shaped water ravines)
      const eps = 26.0;
      const spX = ridgedFbm2D((mx + eps) * ridgeFreq + 1.7, mz * ridgeFreq + 4.3, 2, trackSeed);
      const spZ = ridgedFbm2D(mx * ridgeFreq + 1.7, (mz + eps) * ridgeFreq + 4.3, 2, trackSeed);
      const gx = (spX - spine) * 3.4;
      const gz = (spZ - spine) * 3.4;

      const rillWarp = fbm2D(x * 0.0062 + 1.1, z * 0.0062 + 6.4, 2, trackSeed + 317) - 0.5;
      const gwx = mx * 0.0112 + gx * 1.45 + rillWarp * 1.55;
      const gwz = mz * 0.0112 + gz * 1.45 - rillWarp * 1.45;
      const g1 = Math.min(1.0, Math.abs(fbm2D(gwx, gwz, 3, trackSeed + 439) - 0.5) * 2.7);
      const g2 = Math.min(1.0, Math.abs(fbm2D(gwx * 1.92 + 7.1, gwz * 1.92 - 4.3, 2, trackSeed + 509) - 0.5) * 2.5);
      const gullyMask = THREE.MathUtils.clamp(g1 * 0.65 + g2 * 0.35, 0, 1);
      const ravineCarve = 1.0 - Math.pow(gullyMask, 0.72);
      gullyDepth = ravineCarve;

      // Carve ravines strongest along mid-upper mountain flanks
      const slopeMidMask = Math.sin(THREE.MathUtils.clamp(spine, 0.05, 0.95) * Math.PI);
      const massHeight = Math.pow(spine, 1.08) * spineScale + secondaryRidge * 46.0;
      let carvedMass = massHeight - ravineCarve * (17.0 + slopeMidMask * 25.0);

      // Subtle sandstone terrace benching for Red Rock canyon geology
      if (trackId === 'red_rock_volcano') {
        const strataStep = Math.sin(carvedMass * 0.21) * 2.6;
        carvedMass += strataStep * THREE.MathUtils.smoothstep(riseFactor, 0.22, 0.85);
      }

      // 3) Thermal talus scree apron: soft debris fans where gullies exit steep rock faces
      const footMask =
        THREE.MathUtils.smoothstep(riseFactor, 0.0, 0.52) *
        (1.0 - THREE.MathUtils.smoothstep(riseFactor, 0.42, 0.92));
      const talusApron = footMask * (9.0 + ravineCarve * 11.5 + Math.pow(detailNoise, 1.35) * 6.5);

      // Concave valley-to-cliff transition rising dramatically above 58m for sunlit peaks
      const concaveRise = riseFactor * (0.42 + 0.58 * riseFactor);
      const hillAmp =
        (Math.max(0, concaveRise * 36.0 + Math.max(0, carvedMass) * riseFactor) +
          talusApron +
          (detailNoise - 0.5) * 7.5 * riseFactor) *
        oceanSideSuppress;

      h = THREE.MathUtils.lerp(nearestY - 2.8, nearestY - 1.5 + hillAmp, riseFactor);

      if (coastMask > 0.01) {
        const seaDepth = -21.0 - detailNoise * 5.5;
        h = THREE.MathUtils.lerp(h, seaDepth, Math.min(1, coastMask * 1.18));
      }
    }

    // Clamp seabed under ocean beyond viaduct opening
    if (coastMask > 0.72) {
      h = Math.min(h, OCEAN_LEVEL_Y - 5.5);
    }
    // Redundant safety clamp guaranteeing strict invariant
    if (roadDist <= SAFE_TRENCH_R) {
      h = Math.min(h, nearestY - 2.8);
    }

    return { h, coastMask, roadDist, nearestY, nearestS, gullyDepth };
  };

  return { evaluate, bounds };
}

// ---------------------------------------------------------------------------
// Seamless crowned road, overlay, embankment skirt & extrusion builders
// ---------------------------------------------------------------------------

function buildCrownedRoadRibbon(
  res: LocalResources,
  samples: TrackSample[],
  filter: (smp: TrackSample) => boolean,
  material: THREE.Material,
  yOffset = 0,
  widthScale = 1.0,
  uvScaleV = 0.055,
  receiveShadow = true,
  castShadow = false,
  uvScaleU = 1.0
): THREE.Group {
  const group = new THREE.Group();
  const runGeos: THREE.BufferGeometry[] = [];
  let run: TrackSample[] = [];
  const pt = new THREE.Vector3();
  const cols = CROWN_U.length;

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
      for (let j = 0; j < cols; j++) {
        const u = CROWN_U[j];
        const lat = (u * 2 - 1) * hw;
        const crown = CROWN_Y[j] + yOffset;
        pt.copy(smp.pos).addScaledVector(smp.right, lat).addScaledVector(smp.up, crown);
        positions.push(pt.x, pt.y, pt.z);
        normals.push(smp.up.x, smp.up.y, smp.up.z);
        uvs.push(u * uvScaleU, smp.s * uvScaleV);
      }
      if (i < run.length - 1) {
        const r0 = i * cols;
        const r1 = (i + 1) * cols;
        for (let j = 0; j < cols - 1; j++) {
          const a = r0 + j;
          const b = a + 1;
          const c = r1 + j;
          const d = c + 1;
          indices.push(a, b, c, b, d, c);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    runGeos.push(geo);
    run = [];
  };

  // Seamless overlap: include the boundary sample on the trailing end of every flushed run!
  for (let i = 0; i < samples.length; i++) {
    const smp = samples[i];
    if (filter(smp)) {
      if (run.length === 0 && i > 0) run.push(samples[i - 1]); // overlap start seam
      run.push(smp);
    } else if (run.length > 0) {
      run.push(smp); // overlap end seam so adjacent surfaces share exact vertices!
      flush();
    }
  }
  flush();

  if (runGeos.length > 0) {
    const merged = trackGeo(res, runGeos.length === 1 ? runGeos[0] : mergeSimpleGeometries(runGeos));
    if (runGeos.length > 1) for (const g of runGeos) g.dispose();
    const mesh = new THREE.Mesh(merged, material);
    mesh.receiveShadow = receiveShadow;
    mesh.castShadow = castShadow;
    group.add(mesh);
  }
  return group;
}

function buildWetOverlayRibbon(
  res: LocalResources,
  samples: TrackSample[],
  sStart: number,
  sEnd: number,
  fadeDist: number,
  material: THREE.Material
): THREE.Mesh | null {
  const run = samples.filter((smp) => smp.s >= sStart - fadeDist && smp.s <= sEnd + fadeDist);
  if (run.length < 2) return null;

  const cols = CROWN_U.length;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const fades: number[] = [];
  const indices: number[] = [];
  const pt = new THREE.Vector3();

  for (let i = 0; i < run.length; i++) {
    const smp = run[i];
    const hw = smp.width * 0.495;
    const enter = THREE.MathUtils.smoothstep(smp.s, sStart - fadeDist, sStart + fadeDist * 0.35);
    const exit = 1.0 - THREE.MathUtils.smoothstep(smp.s, sEnd - fadeDist * 0.35, sEnd + fadeDist);
    const fade = enter * exit;
    for (let j = 0; j < cols; j++) {
      const u = CROWN_U[j];
      const lat = (u * 2 - 1) * hw;
      const edgeFade = 1.0 - Math.pow(Math.abs(u * 2 - 1), 6);
      pt.copy(smp.pos).addScaledVector(smp.right, lat).addScaledVector(smp.up, CROWN_Y[j] + 0.015);
      positions.push(pt.x, pt.y, pt.z);
      normals.push(smp.up.x, smp.up.y, smp.up.z);
      uvs.push(u, smp.s * 0.055);
      fades.push(fade * edgeFade);
    }
    if (i < run.length - 1) {
      const r0 = i * cols;
      const r1 = (i + 1) * cols;
      for (let j = 0; j < cols - 1; j++) {
        indices.push(r0 + j, r0 + j + 1, r1 + j, r0 + j + 1, r1 + j + 1, r1 + j);
      }
    }
  }

  const geo = trackGeo(res, new THREE.BufferGeometry());
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aWetFade', new THREE.Float32BufferAttribute(fades, 1));
  geo.setIndex(indices);

  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  return mesh;
}

function buildOffsetRibbon(
  res: LocalResources,
  samples: TrackSample[],
  filter: (smp: TrackSample) => boolean,
  side: -1 | 1,
  innerFromHalfW: number,
  outerFromHalfW: (smp: TrackSample) => number,
  innerYOffset: number,
  outerYOffset: number,
  material: THREE.Material,
  uvScaleU = 1.0,
  uvScaleV = 0.14,
  receiveShadow = true,
  bridgeTransitions = false
): THREE.Group {
  const group = new THREE.Group();
  const runGeos: THREE.BufferGeometry[] = [];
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
      const dOuter = side * (hw + outerFromHalfW(smp));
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

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    runGeos.push(geo);
    run = [];
  };

  for (let i = 0; i < samples.length; i++) {
    const smp = samples[i];
    if (filter(smp)) {
      if (bridgeTransitions && run.length === 0 && i > 0) run.push(samples[i - 1]);
      run.push(smp);
    } else if (run.length > 0) {
      if (bridgeTransitions) run.push(smp);
      flush();
    }
  }
  flush();

  if (runGeos.length > 0) {
    const merged = trackGeo(res, runGeos.length === 1 ? runGeos[0] : mergeSimpleGeometries(runGeos));
    if (runGeos.length > 1) for (const g of runGeos) g.dispose();
    const mesh = new THREE.Mesh(merged, material);
    mesh.receiveShadow = receiveShadow;
    group.add(mesh);
  }
  return group;
}

/**
 * Continuous sculpted roadside embankment / verge skirt ribbon seamlessly connecting
 * the outer gravel shoulder straight down/out to the carved terrain mesh (0 gaps, 0 poke-through!).
 */
function buildEmbankmentRibbon(
  res: LocalResources,
  samples: TrackSample[],
  side: -1 | 1,
  evalTerrain: (x: number, z: number) => { h: number; coastMask: number; roadDist: number },
  grassColor: THREE.Color,
  dryColor: THREE.Color,
  cliffColor: THREE.Color,
  material: THREE.Material,
  safeTrenchR = 44.0
): THREE.Group {
  const group = new THREE.Group();
  const runGeos: THREE.BufferGeometry[] = [];
  const distSteps = safeTrenchR > 54 ? [0.0, 4.5, 13.0, 28.0, 50.0, 72.0] : [0.0, 4.0, 11.0, 22.0, 35.0, 49.0];
  const ringLen = distSteps.length;
  let run: TrackSample[] = [];
  const tmpColor = new THREE.Color();

  const flush = () => {
    if (run.length < 2) {
      run = [];
      return;
    }
    const positions: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i < run.length; i++) {
      const smp = run[i];
      const hw = smp.width * 0.5;
      const shoulderEdge = hw + smp.shoulderWidth - 0.35;
      const basePos = smp.pos.clone().addScaledVector(smp.right, side * shoulderEdge);
      const baseY = basePos.y - 0.16;

      const farX = basePos.x + smp.right.x * side * distSteps[ringLen - 1];
      const farZ = basePos.z + smp.right.z * side * distSteps[ringLen - 1];
      const { h: farTerrainY } = evalTerrain(farX, farZ);

      for (let j = 0; j < ringLen; j++) {
        const dOff = distSteps[j];
        const t = dOff / distSteps[ringLen - 1];
        const wx = basePos.x + smp.right.x * side * dOff;
        const wz = basePos.z + smp.right.z * side * dOff;
        // Smooth natural cut-bank or coastal bluff blending from road shoulder straight to far terrain
        const ease = t * t * (3 - 2 * t);
        let safeY: number;
        if (j === 0) {
          safeY = baseY;
        } else if (j === 1) {
          // Subtle realistic roadside drainage swale right beyond shoulder
          safeY = Math.min(baseY - 0.18, THREE.MathUtils.lerp(baseY, farTerrainY - 0.5, 0.08));
        } else if (j === ringLen - 1) {
          safeY = farTerrainY - 0.55;
        } else {
          safeY = THREE.MathUtils.lerp(baseY - 0.22, farTerrainY - 0.55, ease);
          // Prevent embankment mid-ring from ever rising above road plane inside 20m
          if (dOff < 15.0) safeY = Math.min(safeY, baseY + 0.15);
        }

        positions.push(wx, safeY, wz);
        uvs.push(wx * 0.045, wz * 0.045);

        const slope = Math.abs(safeY - baseY) / Math.max(1.0, dOff);
        if (j === 0) {
          tmpColor.copy(dryColor).multiplyScalar(0.95);
        } else if (slope > 0.30) {
          tmpColor.copy(cliffColor).multiplyScalar(0.92);
        } else {
          tmpColor.copy(dryColor).lerp(grassColor, Math.min(1, t * 1.4));
        }
        colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
      }

      if (i < run.length - 1) {
        const r0 = i * ringLen;
        const r1 = (i + 1) * ringLen;
        for (let j = 0; j < ringLen - 1; j++) {
          const a = r0 + j;
          const b = a + 1;
          const c = r1 + j;
          const d = c + 1;
          if (side > 0) indices.push(a, b, c, b, d, c);
          else indices.push(a, c, b, b, c, d);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    runGeos.push(geo);
    run = [];
  };

  for (let i = 0; i < samples.length; i++) {
    const smp = samples[i];
    if (smp.surface === 'asphalt' && !smp.inTunnel) {
      if (run.length === 0 && i > 0) run.push(samples[i - 1]);
      run.push(smp);
    } else if (run.length > 0) {
      run.push(smp);
      flush();
    }
  }
  flush();

  if (runGeos.length > 0) {
    const merged = trackGeo(res, runGeos.length === 1 ? runGeos[0] : mergeSimpleGeometries(runGeos));
    if (runGeos.length > 1) for (const g of runGeos) g.dispose();
    const mesh = new THREE.Mesh(merged, material);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

function buildProfileExtrusionRibbon(
  res: LocalResources,
  samples: TrackSample[],
  filter: (smp: TrackSample) => boolean,
  side: -1 | 1,
  baseFromHalfW: (smp: TrackSample) => number,
  profile: Array<[number, number]>,
  material: THREE.Material,
  uvScaleV = 0.12,
  castShadow = false,
  bridgeTransitions = false
): THREE.Group {
  const group = new THREE.Group();
  const runGeos: THREE.BufferGeometry[] = [];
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
      const baseOff = baseFromHalfW(smp);
      for (let j = 0; j < ringLen; j++) {
        const [ox, oy] = profile[j];
        pt.copy(smp.pos)
          .addScaledVector(smp.right, side * (hw + baseOff + ox))
          .addScaledVector(smp.up, oy);
        positions.push(pt.x, pt.y, pt.z);
        uvs.push(j / Math.max(1, ringLen - 1), smp.s * uvScaleV);
      }
      if (i < run.length - 1) {
        const r0 = i * ringLen;
        const r1 = (i + 1) * ringLen;
        for (let j = 0; j < ringLen - 1; j++) {
          const a = r0 + j;
          const b = a + 1;
          const c = r1 + j;
          const d = c + 1;
          if (side > 0) indices.push(a, b, c, b, d, c);
          else indices.push(a, c, b, b, c, d);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    runGeos.push(geo);
    run = [];
  };

  for (let i = 0; i < samples.length; i++) {
    const smp = samples[i];
    if (filter(smp)) {
      if (bridgeTransitions && run.length === 0 && i > 0) run.push(samples[i - 1]);
      run.push(smp);
    } else if (run.length > 0) {
      if (bridgeTransitions) run.push(smp);
      flush();
    }
  }
  flush();

  if (runGeos.length > 0) {
    const merged = trackGeo(res, runGeos.length === 1 ? runGeos[0] : mergeSimpleGeometries(runGeos));
    if (runGeos.length > 1) for (const g of runGeos) g.dispose();
    const mesh = new THREE.Mesh(merged, material);
    mesh.receiveShadow = true;
    mesh.castShadow = castShadow;
    group.add(mesh);
  }
  return group;
}

// ---------------------------------------------------------------------------
// Realistic Alpha-Cutout Conifer Pine, Fractured Angular Rocks & Roadside Grass
// ---------------------------------------------------------------------------

/**
 * Real multi-branch alpha-cutout conifer pine tree geometry:
 *  - Tapered slightly-curved trunk (`pine_bark_{albedo,normal,rough}.webp`)
 *  - 18 arched angled foliage bough cards across 5 natural conifer whorl tiers
 *    reaching a pointed spire at y = 12.2m (`pine_bough.webp`, stem at u=0.04 -> tip at u=0.97)
 *  - Vertex-color inner AO darkening (0.62 at trunk -> 1.05 at sunlit needle tips)
 *  - Outward-biased smooth crown normals so lighting wraps organically across all angles!
 */
function buildRealisticPineGeometry(res: LocalResources): {
  trunkGeo: THREE.BufferGeometry;
  crownGeo: THREE.BufferGeometry;
} {
  // Realistically proportioned tapered bark trunk (10.0m tall, tucked cleanly inside the 12.2m conifer crown)
  const trunkGeo = new THREE.CylinderGeometry(0.05, 0.27, 10.0, 7, 3, true);
  trunkGeo.translate(0, 5.0, 0);
  const tPos = trunkGeo.attributes.position as THREE.BufferAttribute;
  const tUv = trunkGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < tPos.count; i++) {
    const y = tPos.getY(i);
    const t = THREE.MathUtils.clamp(y / 10.0, 0, 1);
    const swayX = Math.sin(t * Math.PI * 1.25) * 0.11;
    const swayZ = Math.cos(t * Math.PI * 0.85) * 0.06 * t;
    tPos.setXYZ(i, tPos.getX(i) + swayX, y, tPos.getZ(i) + swayZ);
    tUv.setXY(i, tUv.getX(i) * 1.6, t * 4.2);
  }
  trunkGeo.computeVertexNormals();
  trackGeo(res, trunkGeo);

  // Build 42 steeply-angled & dihedral-rolled overlapping conifer bough cards across 6 dense tiers
  // Steep negative pitch (-34°..-44°) + alternating rollX (±22°..±52°) guarantees lush volumetric
  // needle density from eye-level chase cameras (zero thin edge-on cards or bare pole gaps!).
  const parts: THREE.BufferGeometry[] = [];
  const addBoughCard = (
    baseY: number,
    az: number,
    length: number,
    halfWidth: number,
    pitch: number,
    rollX: number,
    tierShade: number,
    droopAmt: number
  ) => {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array([
      // Inner stem edge overlapping trunk core (u = 0.03)
      -0.12, 0.10, -halfWidth * 0.78,
      -0.12, -0.08, halfWidth * 0.78,
      // Mid rib row arched generously (u = 0.50)
      length * 0.50, droopAmt * 0.30 + 0.22, -halfWidth,
      length * 0.50, droopAmt * 0.30 + 0.16, halfWidth,
      // Outer feathered tip row (u = 0.97)
      length, droopAmt - 0.12, -halfWidth * 0.72,
      length, droopAmt - 0.16, halfWidth * 0.72
    ]);
    const uvs = new Float32Array([
      0.03, 0.05,
      0.03, 0.95,
      0.50, 0.04,
      0.50, 0.96,
      0.97, 0.10,
      0.97, 0.90
    ]);
    const indices = [0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5];
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);

    // Rich deep conifer inner AO (0.52) -> sunlit outer needle tips (1.06)
    const cols = new Float32Array([
      0.52 * tierShade, 0.55 * tierShade, 0.50 * tierShade,
      0.52 * tierShade, 0.55 * tierShade, 0.50 * tierShade,
      0.84 * tierShade, 0.88 * tierShade, 0.80 * tierShade,
      0.84 * tierShade, 0.88 * tierShade, 0.80 * tierShade,
      1.04 * tierShade, 1.07 * tierShade, 0.96 * tierShade,
      1.04 * tierShade, 1.07 * tierShade, 0.96 * tierShade
    ]);
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));

    geo.rotateX(rollX);
    geo.rotateZ(pitch);
    geo.rotateY(az);
    const tTrunk = THREE.MathUtils.clamp(baseY / 10.0, 0, 1);
    const sx = Math.sin(tTrunk * Math.PI * 1.25) * 0.11;
    const sz = Math.cos(tTrunk * Math.PI * 0.85) * 0.06 * tTrunk;
    geo.translate(sx, baseY, sz);

    // Smooth outward-biased hemisphere normals so daylight wraps across the full conifer silhouette
    const norms = new Float32Array(18);
    const pAttr = geo.attributes.position as THREE.BufferAttribute;
    const nv = new THREE.Vector3();
    for (let i = 0; i < 6; i++) {
      nv.set(pAttr.getX(i), Math.max(0.38, (pAttr.getY(i) - 2.0) * 0.25 + 0.50), pAttr.getZ(i)).normalize();
      norms[i * 3] = nv.x;
      norms[i * 3 + 1] = nv.y;
      norms[i * 3 + 2] = nv.z;
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(norms, 3));
    parts.push(geo);
  };

  // Tier 0 (base wide drooping conifer skirt: 6 outer + 3 dihedral inner volume boughs)
  for (let k = 0; k < 6; k++) {
    const az = (k / 6) * Math.PI * 2 + (seededHash2D(k, 0, 9103) - 0.5) * 0.24;
    const roll = (k % 2 === 0 ? 1 : -1) * 0.34;
    addBoughCard(2.35 + (k % 2) * 0.35, az, 3.85 + seededHash2D(k, 1, 9109) * 0.5, 2.05, -0.66, roll, 0.84, -0.65);
  }
  for (let k = 0; k < 3; k++) {
    const az = (k / 3) * Math.PI * 2 + 0.52;
    addBoughCard(2.85, az, 3.20, 1.85, -0.44, 0.92, 0.78, -0.35);
  }

  // Tier 1 (lower-mid lush skirt: 6 outer + 3 dihedral inner volume boughs)
  for (let k = 0; k < 6; k++) {
    const az = (k / 6) * Math.PI * 2 + 0.45 + (seededHash2D(k, 2, 9127) - 0.5) * 0.22;
    const roll = (k % 2 === 0 ? -1 : 1) * 0.36;
    addBoughCard(4.05 + (k % 2) * 0.35, az, 3.35 + seededHash2D(k, 3, 9133) * 0.4, 1.82, -0.60, roll, 0.90, -0.52);
  }
  for (let k = 0; k < 3; k++) {
    const az = (k / 3) * Math.PI * 2 + 1.05;
    addBoughCard(4.55, az, 2.75, 1.62, -0.36, -0.92, 0.84, -0.28);
  }

  // Tier 2 (mid conifer crown: 5 outer + 3 dihedral volume boughs)
  for (let k = 0; k < 5; k++) {
    const az = (k / 5) * Math.PI * 2 + 0.92 + (seededHash2D(k, 4, 9151) - 0.5) * 0.24;
    const roll = (k % 2 === 0 ? 1 : -1) * 0.38;
    addBoughCard(5.75 + (k % 2) * 0.32, az, 2.78 + seededHash2D(k, 5, 9161) * 0.35, 1.58, -0.52, roll, 0.96, -0.38);
  }
  for (let k = 0; k < 3; k++) {
    const az = (k / 3) * Math.PI * 2 + 0.28;
    addBoughCard(6.20, az, 2.25, 1.38, -0.26, 0.96, 0.90, -0.20);
  }

  // Tier 3 (upper tapering crown: 5 outer + 2 dihedral volume boughs)
  for (let k = 0; k < 5; k++) {
    const az = (k / 5) * Math.PI * 2 + 1.48 + (seededHash2D(k, 6, 9173) - 0.5) * 0.22;
    const roll = (k % 2 === 0 ? -1 : 1) * 0.42;
    addBoughCard(7.45 + (k % 2) * 0.28, az, 2.18 + seededHash2D(k, 7, 9181) * 0.28, 1.32, -0.40, roll, 1.01, -0.24);
  }
  for (let k = 0; k < 2; k++) {
    addBoughCard(7.85, k * Math.PI + 0.72, 1.82, 1.15, -0.18, -0.96, 0.96, -0.12);
  }

  // Tier 4 (high tapered boughs: 4 cards)
  for (let k = 0; k < 4; k++) {
    const az = (k / 4) * Math.PI * 2 + 0.35;
    addBoughCard(9.05 + (k % 2) * 0.22, az, 1.62, 1.05, -0.22, (k % 2 === 0 ? 1 : -1) * 0.48, 1.05, -0.10);
  }

  // Tier 5 (dense crossed upright spire leader crowning y = 9.8m -> 12.1m!)
  for (let k = 0; k < 3; k++) {
    const az = (k / 3) * Math.PI * 2 + 0.25;
    addBoughCard(9.85, az, 2.28, 0.98, 1.08, 1.05, 1.08, 0.04);
  }

  const crownGeo = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();
  trackGeo(res, crownGeo);

  return { trunkGeo, crownGeo };
}

/**
 * Dominant-axis box-projected UV assignment so horizontal geological rock strata
 * align cleanly along world Y across every fractured vertical cliff plane!
 */
function assignBoxProjectedUVs(geo: THREE.BufferGeometry, scale = 0.65): THREE.BufferGeometry {
  const ni = geo.index ? geo.toNonIndexed() : geo;
  ni.computeVertexNormals();
  const pos = ni.attributes.position as THREE.BufferAttribute;
  const norm = ni.attributes.normal as THREE.BufferAttribute;
  const uvs = new Float32Array(pos.count * 2);

  for (let i = 0; i < pos.count; i += 3) {
    const nx = Math.abs(norm.getX(i) + norm.getX(i + 1) + norm.getX(i + 2));
    const ny = Math.abs(norm.getY(i) + norm.getY(i + 1) + norm.getY(i + 2));
    const nz = Math.abs(norm.getZ(i) + norm.getZ(i + 1) + norm.getZ(i + 2));

    for (let k = 0; k < 3; k++) {
      const idx = i + k;
      const x = pos.getX(idx);
      const y = pos.getY(idx);
      const z = pos.getZ(idx);
      if (nx >= ny && nx >= nz) {
        uvs[idx * 2] = z * scale;
        uvs[idx * 2 + 1] = y * scale;
      } else if (nz >= nx && nz >= ny) {
        uvs[idx * 2] = x * scale;
        uvs[idx * 2 + 1] = y * scale;
      } else {
        uvs[idx * 2] = x * scale;
        uvs[idx * 2 + 1] = z * scale;
      }
    }
  }
  ni.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return ni;
}

/**
 * Sculpted angular fractured rock crag & boulder geometry with crisp planar cleavage cuts,
 * flat bedding strata ledges, sharp mineral ridges, and horizontal box-projected UVs.
 * Replaces all cartoon Voronoi cliff barrels!
 */
function buildFracturedRockGeometry(
  res: LocalResources,
  seed: number,
  detail = 1,
  heightScale = 0.92,
  uvScale = 1.2
): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1.0, detail);
  const pAttr = base.attributes.position as THREE.BufferAttribute;

  // Deterministic fracture cleavage planes
  const planes: Array<{ nx: number; ny: number; nz: number; d: number }> = [];
  for (let p = 0; p < 7; p++) {
    const a = seededHash2D(p, seed, 6203) * Math.PI * 2;
    const e = (seededHash2D(p, seed, 6217) - 0.35) * 1.4;
    const nx = Math.cos(a) * Math.cos(e);
    const ny = Math.sin(e);
    const nz = Math.sin(a) * Math.cos(e);
    const len = Math.max(1e-4, Math.hypot(nx, ny, nz));
    planes.push({
      nx: nx / len,
      ny: ny / len,
      nz: nz / len,
      d: 0.56 + seededHash2D(p, seed, 6229) * 0.30
    });
  }

  for (let i = 0; i < pAttr.count; i++) {
    let x = pAttr.getX(i);
    let y = pAttr.getY(i);
    let z = pAttr.getZ(i);

    // Subtle organic asymmetry before cleavage slicing
    const n = fbm2D(x * 1.65 + seed * 3.1, z * 1.65 + y * 1.1 + seed * 1.7, 2, 6301 + seed * 19);
    const radial = 0.88 + n * 0.28;
    x *= radial * (0.95 + seededHash2D(1, seed, 6311) * 0.32);
    y *= radial * heightScale;
    z *= radial * (0.72 + seededHash2D(2, seed, 6323) * 0.28);

    // Apply planar fracture cleavage cuts to form crisp angular sandstone/granite faces
    for (const pl of planes) {
      const dist = x * pl.nx + y * pl.ny + z * pl.nz;
      if (dist > pl.d) {
        const push = (dist - pl.d) * 0.84;
        x -= pl.nx * push;
        y -= pl.ny * push;
        z -= pl.nz * push;
      }
    }

    // Subtle horizontal bedding step ledges & wide grounded base
    if (y < -0.45) {
      y = -0.45 + (y + 0.45) * 0.25;
    }
    const ledge = Math.round(y * 5.0) / 5.0;
    const stepMix = 0.14;
    x *= 1.0 + (ledge - y) * stepMix * 0.8;
    z *= 1.0 + (ledge - y) * stepMix * 0.8;

    pAttr.setXYZ(i, x, y + 0.42, z);
  }

  const faceted = assignBoxProjectedUVs(base, uvScale);
  base.dispose();
  return trackGeo(res, faceted);
}

/**
 * Wide sunlit stratified canyon rock ledge slab geometry for tight roadside mountain framing.
 * Flat-stepped sedimentary strata terraces + crisp cleavage cuts + horizontal box-projected UVs.
 */
function buildStratifiedRockLedgeGeometry(
  res: LocalResources,
  seed: number,
  uvScale = 0.62
): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1.0, 2);
  const pAttr = base.attributes.position as THREE.BufferAttribute;

  const planes: Array<{ nx: number; ny: number; nz: number; d: number }> = [];
  for (let p = 0; p < 8; p++) {
    const a = seededHash2D(p, seed, 6619) * Math.PI * 2;
    const e = (seededHash2D(p, seed, 6637) - 0.30) * 1.15;
    const nx = Math.cos(a) * Math.cos(e);
    const ny = Math.sin(e);
    const nz = Math.sin(a) * Math.cos(e);
    const len = Math.max(1e-4, Math.hypot(nx, ny, nz));
    planes.push({
      nx: nx / len,
      ny: ny / len,
      nz: nz / len,
      d: 0.60 + seededHash2D(p, seed, 6653) * 0.28
    });
  }

  for (let i = 0; i < pAttr.count; i++) {
    let x = pAttr.getX(i);
    let y = pAttr.getY(i);
    let z = pAttr.getZ(i);
    const n = fbm2D(x * 1.45 + seed * 2.7, z * 1.45 + y * 1.3 + seed * 1.9, 2, 6701 + seed * 17);
    const radial = 0.90 + n * 0.24;
    x *= radial * 1.62;
    y *= radial * 0.72;
    z *= radial * 1.02;

    for (const pl of planes) {
      const dist = x * pl.nx + y * pl.ny + z * pl.nz;
      if (dist > pl.d) {
        const push = (dist - pl.d) * 0.86;
        x -= pl.nx * push;
        y -= pl.ny * push;
        z -= pl.nz * push;
      }
    }

    if (y < -0.40) {
      y = -0.40 + (y + 0.40) * 0.16;
    }
    // Crisp stepped horizontal bedding ledges echoing sunlit canyon cliffs
    const step = Math.round(y * 6.5) / 6.5;
    x *= 1.0 + (step - y) * 0.28;
    z *= 1.0 + (step - y) * 0.24;

    pAttr.setXYZ(i, x, y + 0.40, z);
  }

  const faceted = assignBoxProjectedUVs(base, uvScale);
  base.dispose();
  return trackGeo(res, faceted);
}

/**
 * 3 crossed slightly-arched upright grass & sage scrub cards (12 tris total)
 * matching `/textures/grass_tuft.webp` (base anchored at y = -0.08m into soil).
 */
function buildCrossedGrassTuftGeometry(res: LocalResources): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 3; k++) {
    const plane = new THREE.PlaneGeometry(1.15, 1.05, 1, 2);
    const p = plane.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const py = p.getY(i) + 0.46; // bottom at -0.065m, top at +0.985m
      const bend = Math.max(0, py) * 0.16;
      p.setXYZ(i, p.getX(i), py, bend * bend * 0.9);
    }
    plane.rotateY((k / 3) * Math.PI + 0.18 * k);
    plane.computeVertexNormals();
    parts.push(plane);
  }
  const merged = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();
  return trackGeo(res, merged);
}

// ---------------------------------------------------------------------------
// Batched architectural landmark builders
// ---------------------------------------------------------------------------

function makeSampleMatrix(smp: TrackSample): THREE.Matrix4 {
  return new THREE.Matrix4().makeBasis(smp.right, smp.up, smp.tangent.clone().negate()).setPosition(smp.pos);
}

function queueGantry(
  batcher: StaticBatcher,
  res: LocalResources,
  group: THREE.Group,
  smp: TrackSample,
  text: string,
  bgColor: string,
  accentHex: number,
  aluminumMat: THREE.Material,
  darkSteelMat: THREE.Material,
  castShadow: boolean
): void {
  const mat4 = makeSampleMatrix(smp);
  const hw = smp.width * 0.5 + (smp.shoulderWidth > 0 ? 3.55 : 0.95);
  const height = 9.4; // generous clearance above chase camera!
  const beamW = hw * 2 + 1.4;

  const colBot = smp.surface === 'skyway' ? -1.4 : 0.0;
  const colLen = height - colBot;
  for (const side of [-1, 1]) {
    batcher.addBox(0.95, colLen, 1.35, darkSteelMat, new THREE.Vector3(side * hw, colBot + colLen * 0.5, 0), mat4, undefined, castShadow, true);
    batcher.addBox(1.35, 0.55, 1.75, aluminumMat, new THREE.Vector3(side * hw, colBot + 0.275, 0), mat4);
  }
  batcher.addBox(beamW, 2.2, 1.15, darkSteelMat, new THREE.Vector3(0, height - 0.35, 0), mat4, undefined, castShadow, true);
  batcher.addBox(beamW + 0.6, 0.28, 1.45, aluminumMat, new THREE.Vector3(0, height + 0.88, 0), mat4);

  const bannerTex = makeBannerTexture(res, text, bgColor, '#f8fafc', `#${new THREE.Color(accentHex).getHexString()}`);
  const faceMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: bannerTex,
    roughness: 0.42,
    metalness: 0.15,
    emissiveMap: bannerTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.22
  }));
  const faceFront = new THREE.PlaneGeometry(beamW - 0.6, 1.85);
  faceFront.translate(0, height - 0.35, 0.59);
  const faceBack = new THREE.PlaneGeometry(beamW - 0.6, 1.85);
  faceBack.rotateY(Math.PI);
  faceBack.translate(0, height - 0.35, -0.59);
  const bothFacesGeo = trackGeo(res, mergeSimpleGeometries([faceFront, faceBack]));
  faceFront.dispose();
  faceBack.dispose();
  const bannerMesh = new THREE.Mesh(bothFacesGeo, faceMat);
  bannerMesh.applyMatrix4(mat4);
  group.add(bannerMesh);
}

/**
 * Sleek motorsport Speed Trap Radar Gate with twin angled Doppler radar pods
 * and pulsing cyan/blue LED flash housings. Strictly clears 9.4m overhead.
 */
function queueSpeedTrapGate(
  batcher: StaticBatcher,
  res: LocalResources,
  group: THREE.Group,
  smp: TrackSample,
  targetKmh: number,
  aluminumMat: THREE.Material,
  darkSteelMat: THREE.Material,
  cyanLedMat: THREE.Material,
  castShadow: boolean
): void {
  const mat4 = makeSampleMatrix(smp);
  const hw = smp.width * 0.5 + (smp.shoulderWidth > 0 ? 3.55 : 0.95);
  const height = 9.4; // generous clearance above chase camera!
  const beamW = hw * 2 + 1.2;
  const colBot = smp.surface === 'skyway' ? -1.4 : 0.0;
  const colLen = height - colBot;

  for (const side of [-1, 1]) {
    // Tapered sleek gantry legs + angled aerodynamic base plinths
    batcher.addBox(0.68, colLen, 0.92, darkSteelMat, new THREE.Vector3(side * hw, colBot + colLen * 0.5, 0), mat4, undefined, castShadow, true);
    batcher.addBox(1.15, 0.52, 1.38, aluminumMat, new THREE.Vector3(side * hw, colBot + 0.26, 0), mat4);
    batcher.addBox(0.18, colLen * 0.72, 0.24, cyanLedMat, new THREE.Vector3(side * (hw - 0.36), colBot + colLen * 0.58, 0.44), mat4);
  }

  // Twin tubular truss span + radar housing bar
  batcher.addBox(beamW, 0.42, 0.78, aluminumMat, new THREE.Vector3(0, height + 0.48, 0), mat4);
  batcher.addBox(beamW, 1.65, 0.88, darkSteelMat, new THREE.Vector3(0, height - 0.52, 0), mat4, undefined, castShadow, true);

  // Twin lane-aligned Doppler radar camera pods + glowing cyan flash strobes
  for (const lane of [-1, 1]) {
    const px = lane * (smp.width * 0.24);
    batcher.addBox(1.3, 0.62, 1.15, aluminumMat, new THREE.Vector3(px, height - 1.56, 0.22), mat4);
    batcher.addBox(0.46, 0.32, 0.16, cyanLedMat, new THREE.Vector3(px - 0.28, height - 1.56, 0.82), mat4);
    batcher.addBox(0.46, 0.32, 0.16, cyanLedMat, new THREE.Vector3(px + 0.28, height - 1.56, 0.82), mat4);
  }

  const bannerTex = makeBannerTexture(res, `SPEED TRAP  •  ${targetKmh} KM/H`, '#082f49', '#f0f9ff', '#22d3ee');
  const faceMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: bannerTex,
    roughness: 0.38,
    metalness: 0.18,
    emissiveMap: bannerTex,
    emissive: new THREE.Color(0x38bdf8),
    emissiveIntensity: 0.32
  }));
  const f1 = new THREE.PlaneGeometry(beamW - 0.8, 1.38);
  f1.translate(0, height - 0.52, 0.46);
  const f2 = new THREE.PlaneGeometry(beamW - 0.8, 1.38);
  f2.rotateY(Math.PI);
  f2.translate(0, height - 0.52, -0.46);
  const bothGeo = trackGeo(res, mergeSimpleGeometries([f1, f2]));
  f1.dispose();
  f2.dispose();
  const banner = new THREE.Mesh(bothGeo, faceMat);
  banner.applyMatrix4(mat4);
  group.add(banner);
}

/**
 * Motorsport Drift Zone Start / End Archway with amber-magenta vertical guide fins
 * and crisp overhead banner clearing 9.4m above road deck.
 */
function queueDriftArch(
  batcher: StaticBatcher,
  res: LocalResources,
  group: THREE.Group,
  smp: TrackSample,
  label: string,
  accentHex: number,
  aluminumMat: THREE.Material,
  darkSteelMat: THREE.Material,
  amberLedMat: THREE.Material,
  castShadow: boolean
): void {
  const mat4 = makeSampleMatrix(smp);
  const hw = smp.width * 0.5 + (smp.shoulderWidth > 0 ? 3.55 : 0.95);
  const height = 9.4;
  const beamW = hw * 2 + 1.0;
  const colBot = smp.surface === 'skyway' ? -1.4 : 0.0;
  const colLen = height - colBot;

  for (const side of [-1, 1]) {
    batcher.addBox(0.76, colLen, 1.05, darkSteelMat, new THREE.Vector3(side * hw, colBot + colLen * 0.5, 0), mat4, undefined, castShadow, true);
    batcher.addBox(1.22, 0.5, 1.48, aluminumMat, new THREE.Vector3(side * hw, colBot + 0.25, 0), mat4);
    batcher.addBox(0.2, colLen * 0.82, 0.22, amberLedMat, new THREE.Vector3(side * (hw - 0.42), colBot + colLen * 0.52, 0.48), mat4);
  }
  batcher.addBox(beamW, 1.75, 0.96, darkSteelMat, new THREE.Vector3(0, height - 0.42, 0), mat4, undefined, castShadow, true);
  batcher.addBox(beamW + 0.4, 0.24, 1.24, aluminumMat, new THREE.Vector3(0, height + 0.56, 0), mat4);
  batcher.addBox(beamW - 1.2, 0.16, 0.22, amberLedMat, new THREE.Vector3(0, height - 1.32, 0.44), mat4);

  const bannerTex = makeBannerTexture(res, label, '#1c1917', '#fef3c7', `#${new THREE.Color(accentHex).getHexString()}`);
  const faceMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: bannerTex,
    roughness: 0.4,
    metalness: 0.16,
    emissiveMap: bannerTex,
    emissive: new THREE.Color(accentHex),
    emissiveIntensity: 0.28
  }));
  const f1 = new THREE.PlaneGeometry(beamW - 0.8, 1.46);
  f1.translate(0, height - 0.42, 0.50);
  const f2 = new THREE.PlaneGeometry(beamW - 0.8, 1.46);
  f2.rotateY(Math.PI);
  f2.translate(0, height - 0.42, -0.50);
  const bothGeo = trackGeo(res, mergeSimpleGeometries([f1, f2]));
  f1.dispose();
  f2.dispose();
  const banner = new THREE.Mesh(bothGeo, faceMat);
  banner.applyMatrix4(mat4);
  group.add(banner);
}

function queuePitPavilion(
  batcher: StaticBatcher,
  res: LocalResources,
  group: THREE.Group,
  smp: TrackSample,
  side: -1 | 1,
  distFromCenter: number,
  lengthZ: number,
  concreteMat: THREE.Material,
  darkSteelMat: THREE.Material,
  aluminumMat: THREE.Material,
  goldMat: THREE.Material,
  glassMat: THREE.Material,
  soffitMat: THREE.Material,
  castShadow: boolean
): void {
  const basePos = smp.pos.clone().addScaledVector(smp.right, side * distFromCenter);
  basePos.y -= 0.15;
  const rightAxis = smp.right.clone().multiplyScalar(side);
  const basis = new THREE.Matrix4().makeBasis(rightAxis, WORLD_UP, smp.tangent.clone().negate().multiplyScalar(side)).setPosition(basePos);

  const depth = 11.0;
  const h1 = 4.6;
  const h2 = 3.4;

  // Sleek obsidian-basalt architectural paddock plinth & shear volume
  batcher.addBox(depth + 2.2, 0.45, lengthZ + 2, concreteMat, new THREE.Vector3(0, 0.225, 0), basis, undefined, false, true);
  batcher.addBox(depth - 1.4, h1, lengthZ, concreteMat, new THREE.Vector3(0.9, 0.45 + h1 * 0.5, 0), basis, undefined, castShadow, true);

  const bayCount = Math.max(3, Math.floor(lengthZ / 10));
  const baySpacing = (lengthZ - 3) / bayCount;
  for (let i = 0; i < bayCount; i++) {
    const bz = -lengthZ * 0.5 + 1.5 + baySpacing * (i + 0.5);
    batcher.addBox(0.18, h1 - 0.9, baySpacing - 1.1, glassMat, new THREE.Vector3(-depth * 0.5 + 1.55, 0.45 + (h1 - 0.6) * 0.5, bz), basis);
    batcher.addBox(0.32, h1 - 0.6, 0.45, darkSteelMat, new THREE.Vector3(-depth * 0.5 + 1.5, 0.45 + h1 * 0.5, bz - baySpacing * 0.5), basis);
    // Champagne-gold hairline mullion reveal
    batcher.addBox(0.08, h1 - 0.6, 0.08, goldMat, new THREE.Vector3(-depth * 0.5 + 1.32, 0.45 + h1 * 0.5, bz - baySpacing * 0.5), basis);
  }

  // Cantilevered obsidian-carbon canopy slabs framed in brushed champagne-gold trim
  batcher.addBox(depth + 4.4, 0.55, lengthZ + 2.6, darkSteelMat, new THREE.Vector3(-1.1, 0.45 + h1 + 0.275, 0), basis, undefined, castShadow, true);
  batcher.addBox(0.24, 0.12, lengthZ + 2.75, goldMat, new THREE.Vector3(-depth * 0.5 - 3.22, 0.45 + h1 + 0.52, 0), basis);
  batcher.addBox(0.24, 0.12, lengthZ + 2.75, goldMat, new THREE.Vector3(-depth * 0.5 - 3.22, 0.45 + h1 + 0.03, 0), basis);

  batcher.addBox(depth - 2.6, h2, lengthZ * 0.86, darkSteelMat, new THREE.Vector3(1.2, 0.45 + h1 + 0.55 + h2 * 0.5, 0), basis, undefined, castShadow, true);
  batcher.addBox(0.22, h2 - 0.7, lengthZ * 0.82, glassMat, new THREE.Vector3(-depth * 0.5 + 2.4, 0.45 + h1 + 0.55 + h2 * 0.5, 0), basis);
  batcher.addBox(depth + 2.8, 0.42, lengthZ * 0.94, aluminumMat, new THREE.Vector3(-0.4, 0.45 + h1 + 0.55 + h2 + 0.21, 0), basis, undefined, castShadow, true);
  batcher.addBox(0.22, 0.11, lengthZ * 0.95, goldMat, new THREE.Vector3(-depth * 0.5 - 1.72, 0.45 + h1 + 0.55 + h2 + 0.39, 0), basis);
  // Warm recessed champagne-gold soffit cove light strip
  batcher.addBox(0.18, 0.09, lengthZ + 0.8, soffitMat, new THREE.Vector3(-depth * 0.5 - 0.35, 0.45 + h1 - 0.02, 0), basis);

  const fasciaTex = makeBannerTexture(res, 'APEX HORIZON', '#0b0f16', '#f8f5ee', '#e2bf82');
  const fasciaMat = trackMat(res, new THREE.MeshStandardMaterial({ map: fasciaTex, roughness: 0.35, metalness: 0.28 }));
  const fascia = new THREE.Mesh(trackGeo(res, new THREE.PlaneGeometry(Math.min(18, lengthZ * 0.55), 1.45)), fasciaMat);
  const fLocal = new THREE.Matrix4().compose(
    new THREE.Vector3(-depth * 0.5 - 3.36, 0.45 + h1 + 0.275, 0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -Math.PI / 2, 0)),
    _oneVec
  );
  fascia.applyMatrix4(new THREE.Matrix4().multiplyMatrices(basis, fLocal));
  group.add(fascia);
}

function queueGrandstand(
  batcher: StaticBatcher,
  smp: TrackSample,
  side: -1 | 1,
  distFromCenter: number,
  lengthZ: number,
  concreteMat: THREE.Material,
  darkSteelMat: THREE.Material,
  aluminumMat: THREE.Material,
  goldMat: THREE.Material,
  seatMats: THREE.Material[],
  castShadow: boolean
): void {
  const basePos = smp.pos.clone().addScaledVector(smp.right, side * distFromCenter);
  basePos.y -= 0.15;
  const rightAxis = smp.right.clone().multiplyScalar(side);
  const basis = new THREE.Matrix4().makeBasis(rightAxis, WORLD_UP, smp.tangent.clone().negate().multiplyScalar(side)).setPosition(basePos);

  for (let row = 0; row < 5; row++) {
    const stepH = 0.72;
    const stepD = 1.45;
    batcher.addBox(stepD, (row + 1) * stepH, lengthZ, concreteMat, new THREE.Vector3(row * stepD - 2.2, ((row + 1) * stepH) * 0.5, 0), basis, undefined, castShadow && row === 4, true);
    batcher.addBox(0.65, 0.25, lengthZ - 1.2, seatMats[row % seatMats.length], new THREE.Vector3(row * stepD - 2.2, (row + 1) * stepH + 0.125, 0), basis);
  }
  for (const cz of [-lengthZ * 0.44, 0, lengthZ * 0.44]) {
    batcher.addCylinder(0.22, 0.26, 8.2, 8, darkSteelMat, new THREE.Vector3(4.5, 4.1, cz), basis, undefined, castShadow, true);
  }
  // Obsidian-carbon cantilevered roof accented with brushed champagne-gold edge beam
  batcher.addBox(10.6, 0.36, lengthZ + 1.4, darkSteelMat, new THREE.Vector3(0.7, 8.25, 0), basis, new THREE.Euler(0, 0, -0.11), castShadow, true);
  batcher.addBox(0.26, 0.14, lengthZ + 1.55, goldMat, new THREE.Vector3(-4.52, 7.66, 0), basis, new THREE.Euler(0, 0, -0.11));
  batcher.addBox(0.18, 0.10, lengthZ + 1.2, aluminumMat, new THREE.Vector3(-3.95, 7.58, 0), basis, new THREE.Euler(0, 0, -0.11));
}

function queueTimingTower(
  batcher: StaticBatcher,
  res: LocalResources,
  group: THREE.Group,
  smp: TrackSample,
  side: -1 | 1,
  distFromCenter: number,
  concreteMat: THREE.Material,
  darkSteelMat: THREE.Material,
  aluminumMat: THREE.Material,
  goldMat: THREE.Material,
  glassMat: THREE.Material,
  castShadow: boolean
): void {
  const basePos = smp.pos.clone().addScaledVector(smp.right, side * distFromCenter);
  basePos.y -= 0.15;
  const rightAxis = smp.right.clone().multiplyScalar(side);
  const basis = new THREE.Matrix4().makeBasis(rightAxis, WORLD_UP, smp.tangent.clone().negate().multiplyScalar(side)).setPosition(basePos);

  batcher.addBox(6.2, 16.5, 9.4, concreteMat, new THREE.Vector3(0, 8.25, 0), basis, undefined, castShadow, true);
  for (let fl = 0; fl < 3; fl++) {
    const fy = 4.5 + fl * 4.4;
    batcher.addBox(8.8, 0.45, 11.2, darkSteelMat, new THREE.Vector3(-1.1, fy, 0), basis);
    batcher.addBox(0.24, 0.11, 11.35, goldMat, new THREE.Vector3(-5.45, fy + 0.18, 0), basis);
    batcher.addBox(0.24, 3.0, 10.2, glassMat, new THREE.Vector3(-5.0, fy + 1.75, 0), basis);
    for (const mz of [-4.6, 0, 4.6]) {
      batcher.addBox(0.42, 3.1, 0.45, darkSteelMat, new THREE.Vector3(-5.0, fy + 1.75, mz), basis);
    }
  }
  batcher.addBox(6.8, 0.24, 10.0, aluminumMat, new THREE.Vector3(-0.2, 16.6, 0), basis);

  const labelTex = makeBannerTexture(res, 'RACE CONTROL', '#0b0f16', '#f8f5ee', '#e2bf82');
  const labelMat = trackMat(res, new THREE.MeshStandardMaterial({ map: labelTex, roughness: 0.32, metalness: 0.24 }));
  const sign = new THREE.Mesh(trackGeo(res, new THREE.PlaneGeometry(8.6, 1.9)), labelMat);
  const sLocal = new THREE.Matrix4().compose(
    new THREE.Vector3(-3.2, 16.5 - 1.3, 0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -Math.PI / 2, 0)),
    _oneVec
  );
  sign.applyMatrix4(new THREE.Matrix4().multiplyMatrices(basis, sLocal));
  group.add(sign);
}

/**
 * Twin A-Frame cable-stayed coastal bridge pylons with diagonal brushed-steel fan cables
 * and futuristic champagne-gold architectural crown collars.
 */
function queueBridgePylon(
  batcher: StaticBatcher,
  smp: TrackSample,
  concreteMat: THREE.Material,
  aluminumMat: THREE.Material,
  goldMat: THREE.Material,
  sampleAt: (s: number) => TrackSample,
  castShadow: boolean
): void {
  const mat4 = makeSampleMatrix(smp);
  const deckHW = smp.width * 0.5;
  const legOutX = deckHW + 2.85; // inner leg face sits strictly outside parapet!
  const kneeH = 15.0;
  const pylonH = 54.0;
  const legBaseY = OCEAN_LEVEL_Y - 12.0 - smp.pos.y;

  // Real-world portal A-frame legs: vertical outside deck up to +15m, then sweeping inward to +54m!
  for (const side of [-1, 1]) {
    const basePt = new THREE.Vector3(side * (legOutX + 0.6), legBaseY, 0).applyMatrix4(mat4);
    const kneePt = new THREE.Vector3(side * legOutX, kneeH, 0).applyMatrix4(mat4);
    const topPt = new THREE.Vector3(side * (deckHW * 0.62), pylonH, 0).applyMatrix4(mat4);
    batcher.addBeamBetween(basePt, kneePt, 1.55, 8, concreteMat, castShadow);
    batcher.addBeamBetween(kneePt, topPt, 1.35, 8, concreteMat, castShadow);

    // Pedestal collar anchoring cleanly beside viaduct deck box-girder
    batcher.addBox(3.4, 3.2, 4.4, concreteMat, new THREE.Vector3(side * (deckHW + 2.0), -0.35, 0), mat4, undefined, castShadow, true);
    batcher.addBox(3.56, 0.22, 4.56, goldMat, new THREE.Vector3(side * (deckHW + 2.0), 1.25, 0), mat4);

    // Fanning brushed-steel stay cables anchoring into outer parapet brackets
    const anchorCount = 6;
    for (let k = 1; k <= anchorCount; k++) {
      const sOff = 24 + k * 24;
      const frac = 0.20 + (k / anchorCount) * 0.76;
      const towerAnchor = new THREE.Vector3().lerpVectors(kneePt, topPt, Math.min(0.96, frac));
      for (const dir of [-1, 1]) {
        const deckSmp = sampleAt(smp.s + dir * sOff);
        if (deckSmp.surface !== 'skyway') continue;
        const deckPt = deckSmp.pos
          .clone()
          .addScaledVector(deckSmp.right, side * (deckSmp.width * 0.5 + 0.62))
          .addScaledVector(deckSmp.up, 0.85);
        batcher.addBeamBetween(towerAnchor, deckPt, 0.12, 5, aluminumMat, false);
      }
    }
  }

  // Twin high overhead concrete cross-portals + champagne-gold luxury trim reveals
  batcher.addBox(legOutX * 2.05, 2.2, 2.6, concreteMat, new THREE.Vector3(0, kneeH + 2.0, 0), mat4, undefined, castShadow, true);
  batcher.addBox(legOutX * 2.08, 0.20, 2.75, goldMat, new THREE.Vector3(0, kneeH + 3.16, 0), mat4);
  batcher.addBox(deckHW * 1.48, 2.4, 2.8, concreteMat, new THREE.Vector3(0, pylonH - 4.2, 0), mat4, undefined, castShadow, true);
  batcher.addBox(deckHW * 1.52, 0.22, 2.96, goldMat, new THREE.Vector3(0, pylonH - 2.94, 0), mat4);
}

/**
 * Sculpted concrete/basalt Bridge Abutment Retaining Walls at viaduct start & end
 * descending deeply below OCEAN_LEVEL_Y - 6.0m so zero gap or floating shoulder ever appears!
 */
function queueViaductAbutment(
  batcher: StaticBatcher,
  smp: TrackSample,
  direction: 1 | -1,
  basaltMat: THREE.Material,
  goldMat: THREE.Material,
  castShadow: boolean
): void {
  const mat4 = makeSampleMatrix(smp);
  const hw = smp.width * 0.5;
  const wallBot = OCEAN_LEVEL_Y - 6.5 - smp.pos.y;
  const deckTop = -0.14;
  const wallH = Math.max(8, deckTop - wallBot);
  const wallMidY = wallBot + wallH * 0.5;

  // NOTE: makeSampleMatrix maps local +Z -> -tangent (backward along s), -Z -> +tangent (forward along s).
  // Massive monolithic retaining headwall seated directly beneath the bridge deck (covers s = skyStart-11..skyStart+19!)
  batcher.addBox(hw * 2 + 9.2, wallH, 30.0, basaltMat, new THREE.Vector3(0, wallMidY, -direction * 4.0), mat4, undefined, castShadow, true);
  // Subtle champagne-gold expansion collar beneath bridge deck seam
  batcher.addBox(hw * 2 + 9.6, 0.22, 0.45, goldMat, new THREE.Vector3(0, -0.32, 0), mat4);

  // Flared sculpted cheek/wing walls anchoring tightly into the solid embankment outside tunnel/shoulder walls!
  for (const side of [-1, 1]) {
    const wingX = side * (hw + 4.05);
    batcher.addBox(2.8, wallH + 0.95, 22.0, basaltMat, new THREE.Vector3(wingX, wallMidY + 0.45, direction * 5.0), mat4, undefined, castShadow, true);
    // Low architectural coping cap flush strictly outside parapet & tunnel wall face (inner edge >= hw + 2.65)
    batcher.addBox(3.05, 0.16, 22.4, goldMat, new THREE.Vector3(wingX, 0.85, direction * 5.0), mat4);
  }
}

/**
 * Futuristic Luxury Canyon Gallery / Half-Tunnel Overpass with dark architectural basalt-concrete ribs,
 * wall pilasters, wide 9.0m ceiling slab, and continuous warm champagne-amber recessed LED safety strips
 * running along BOTH tunnel walls at y = 0.42m.
 */
function buildCanyonGallery(
  batcher: StaticBatcher,
  res: LocalResources,
  group: THREE.Group,
  samples: TrackSample[],
  cfg: TrackLayoutConfig,
  basaltMat: THREE.Material,
  darkSteelMat: THREE.Material,
  goldMat: THREE.Material,
  ledMat: THREE.Material,
  castShadow: boolean
): Array<THREE.BufferGeometry> {
  const [tStart, tEnd] = cfg.tunnelRange;
  const ceilingH = 9.0; // generous clearance well above chase camera!
  const wallSide: -1 | 1 = (cfg.coastSide * -1) as -1 | 1;
  const openSide: -1 | 1 = cfg.coastSide;
  const ledGeos: THREE.BufferGeometry[] = [];

  const isInTunnel = (s: TrackSample) => s.s >= tStart && s.s <= tEnd;

  // Solid sculpted dark basalt-concrete ceiling slab (widened to ±12.6 to cover widening viaduct transition)
  group.add(
    buildProfileExtrusionRibbon(
      res,
      samples,
      isInTunnel,
      1,
      (s) => -s.width * 0.5,
      [
        [-12.6, ceilingH + 1.25],
        [12.6, ceilingH + 1.25],
        [12.6, ceilingH],
        [-12.6, ceilingH]
      ],
      basaltMat,
      0.08,
      castShadow
    )
  );

  // Solid mountain-side dark basalt retaining wall
  const wallProfile: Array<[number, number]> = [
    [2.60, -0.5],
    [2.60, ceilingH + 0.2],
    [3.80, ceilingH + 0.2],
    [3.80, -0.5]
  ];
  group.add(buildProfileExtrusionRibbon(res, samples, isInTunnel, wallSide, () => 0.0, wallProfile, basaltMat, 0.08, castShadow));

  // Continuous low sculpted dark basalt safety sill connecting open-side colonnade pillars at y = 0.16..0.64
  const openRailProfile: Array<[number, number]> = [
    [2.58, 0.12],
    [2.58, 0.64],
    [3.42, 0.64],
    [3.42, 0.12]
  ];
  group.add(buildProfileExtrusionRibbon(res, samples, isInTunnel, openSide, () => 0.0, openRailProfile, basaltMat, 0.08, castShadow));

  // Continuous warm champagne-amber recessed LED safety guide strips along BOTH tunnel walls at y = 0.42m!
  const wallLedProfile: Array<[number, number]> = [
    [2.49, 0.38],
    [2.58, 0.38],
    [2.58, 0.46],
    [2.49, 0.46]
  ];
  for (const side of [-1, 1] as Array<-1 | 1>) {
    const g = buildProfileExtrusionRibbon(res, samples, isInTunnel, side, () => 0.0, wallLedProfile, ledMat, 0.1, false);
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) ledGeos.push(m.geometry);
    });
  }

  // Sculpted colonnade pillars + vertical mountain pilasters + angled ceiling cross ribs (2 InstancedMesh DCs!)
  const pillarSites = samples.filter((s, idx) => s.s >= tStart && s.s <= tEnd && idx % 3 === 0);
  if (pillarSites.length > 0) {
    const colGeo = trackGeo(res, new THREE.BoxGeometry(1.10, ceilingH + 0.25, 1.38));
    const ribGeo = trackGeo(res, new THREE.BoxGeometry(23.6, 0.85, 1.18));
    const lightBoxGeo = new THREE.BoxGeometry(0.32, 0.10, 7.6);
    const dummy = new THREE.Object3D();
    const basis = new THREE.Matrix4();

    // Merge pillars on open side and pilasters on mountain side into 1 single InstancedMesh!
    const colsInst = new THREE.InstancedMesh(colGeo, basaltMat, pillarSites.length * 2);
    const ribsInst = new THREE.InstancedMesh(ribGeo, basaltMat, pillarSites.length);

    pillarSites.forEach((smp, i) => {
      basis.makeBasis(smp.right, smp.up, smp.tangent.clone().negate());
      dummy.quaternion.setFromRotationMatrix(basis);
      dummy.scale.set(1, 1, 1);

      // Ocean-facing colonnade pillar (inner face at hw + 2.50)
      dummy.position
        .copy(smp.pos)
        .addScaledVector(smp.right, openSide * (smp.width * 0.5 + 3.05))
        .addScaledVector(smp.up, ceilingH * 0.5);
      dummy.updateMatrix();
      colsInst.setMatrixAt(i * 2, dummy.matrix);

      // Sculpted architectural rib pilaster along mountain wall
      dummy.position
        .copy(smp.pos)
        .addScaledVector(smp.right, wallSide * (smp.width * 0.5 + 2.95))
        .addScaledVector(smp.up, ceilingH * 0.5);
      dummy.updateMatrix();
      colsInst.setMatrixAt(i * 2 + 1, dummy.matrix);

      // Deep sculpted basalt ceiling cross-rib
      dummy.position.copy(smp.pos).addScaledVector(smp.up, ceilingH - 0.18);
      dummy.updateMatrix();
      ribsInst.setMatrixAt(i, dummy.matrix);

      // Twin parallel recessed ceiling champagne-amber LED strips merged into shared LED batch
      for (const laneOff of [-4.2, 4.2]) {
        const lg = lightBoxGeo.clone();
        const lm = new THREE.Matrix4().compose(
          smp.pos.clone().addScaledVector(smp.right, laneOff).addScaledVector(smp.up, ceilingH - 0.62),
          dummy.quaternion,
          _oneVec
        );
        lg.applyMatrix4(lm);
        ledGeos.push(lg);
      }
    });
    lightBoxGeo.dispose();

    colsInst.castShadow = castShadow;
    colsInst.receiveShadow = true;
    ribsInst.castShadow = castShadow;
    colsInst.instanceMatrix.needsUpdate = true;
    ribsInst.instanceMatrix.needsUpdate = true;
    group.add(colsInst, ribsInst);
  }

  // Futuristic dark obsidian-steel portal arches accented with brushed champagne-gold crowns!
  for (const ps of [tStart, tEnd]) {
    const idx = Math.min(samples.length - 1, Math.round(ps / SAMPLE_STEP));
    const smp = samples[idx];
    const m = makeSampleMatrix(smp);
    const span = smp.width + 8.0;
    batcher.addBox(span, 1.45, 1.85, darkSteelMat, new THREE.Vector3(0, ceilingH + 0.55, 0), m, undefined, castShadow, true);
    batcher.addBox(span + 0.35, 0.22, 2.02, goldMat, new THREE.Vector3(0, ceilingH + 1.32, 0), m);
    batcher.addBox(span + 0.25, 0.14, 1.98, goldMat, new THREE.Vector3(0, ceilingH - 0.18, 0), m);
  }

  return ledGeos;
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

  const { samples, visualSamples, totalLength, finishS, stepLen, isClosedLoop, cfg } = generateSamples(trackId);
  const castShadow = quality.shadowEnabled;
  const density = quality.roadsideDensity;
  const batcher = new StaticBatcher();

  const wrapOrClampS = (s: number): number => {
    if (isClosedLoop) {
      return ((s % totalLength) + totalLength) % totalLength;
    }
    return Math.max(0, Math.min(totalLength, s));
  };

  // Smoothly interpolated sampleAt(s) returning a safe standalone TrackSample
  const sampleAt = (s: number): TrackSample => {
    const sEff = wrapOrClampS(s);
    const fIdx = sEff / stepLen;
    const i0 = Math.min(samples.length - 1, Math.floor(fIdx));
    const i1 = isClosedLoop
      ? (i0 + 1) % (samples.length - 1)
      : Math.min(samples.length - 1, i0 + 1);
    const t = fIdx - i0;
    const a = samples[i0];
    const b = samples[i1];

    const pos = new THREE.Vector3().lerpVectors(a.pos, b.pos, t);
    const tangent = new THREE.Vector3().lerpVectors(a.tangent, b.tangent, t).normalize();
    const right = new THREE.Vector3().lerpVectors(a.right, b.right, t).normalize();
    const up = new THREE.Vector3().lerpVectors(a.up, b.up, t).normalize();

    return {
      s: sEff,
      pos,
      tangent,
      right,
      up,
      width: THREE.MathUtils.lerp(a.width, b.width, t),
      shoulderWidth: THREE.MathUtils.lerp(a.shoulderWidth, b.shoulderWidth, t),
      surface: t < 0.5 ? a.surface : b.surface,
      isBoost: t < 0.5 ? a.isBoost : b.isBoost,
      isLoop: false,
      inTunnel: t < 0.5 ? a.inTunnel : b.inTunnel,
      bankAngle: THREE.MathUtils.lerp(a.bankAngle, b.bankAngle, t),
      jumpBoostY: 0,
      curvature: THREE.MathUtils.lerp(a.curvature, b.curvature, t)
    };
  };

  // Helper sampling visualSamples seamlessly including negative s (-200..0) on non-loop tracks
  const sampleVisualAt = (s: number): TrackSample => {
    if (isClosedLoop || s >= 0) return sampleAt(s);
    const clamped = Math.max(-REAR_EXTENSION_LEN, s);
    const fIdx = (clamped + REAR_EXTENSION_LEN) / SAMPLE_STEP;
    const i0 = Math.min(visualSamples.length - 1, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(visualSamples.length - 1, i0 + 1);
    const t = fIdx - i0;
    const a = visualSamples[i0];
    const b = visualSamples[i1];
    return {
      s: clamped,
      pos: new THREE.Vector3().lerpVectors(a.pos, b.pos, t),
      tangent: new THREE.Vector3().lerpVectors(a.tangent, b.tangent, t).normalize(),
      right: new THREE.Vector3().lerpVectors(a.right, b.right, t).normalize(),
      up: new THREE.Vector3().lerpVectors(a.up, b.up, t).normalize(),
      width: THREE.MathUtils.lerp(a.width, b.width, t),
      shoulderWidth: THREE.MathUtils.lerp(a.shoulderWidth, b.shoulderWidth, t),
      surface: 'asphalt',
      isBoost: false,
      isLoop: false,
      inTunnel: false,
      bankAngle: 0,
      jumpBoostY: 0,
      curvature: 0
    };
  };

  // Zero-allocation pooled scratch objects for physics queryTrack
  const _qPos = new THREE.Vector3();
  const _qTan = new THREE.Vector3();
  const _qRight = new THREE.Vector3();
  const _qUp = new THREE.Vector3();
  const _qResult: ExtendedTrackFrameQuery = {
    pos: _qPos,
    tangent: _qTan,
    right: _qRight,
    up: _qUp,
    width: 16,
    shoulderWidth: SHOULDER_WIDTH_ROAD,
    surface: 'asphalt',
    isBoost: false,
    isLoop: false,
    inTunnel: false,
    onKerb: false,
    jumpBoostY: 0,
    roadBumpY: 0,
    curvature: 0
  };

  const queryTrack = (s: number, d: number): ExtendedTrackFrameQuery => {
    const sEff = wrapOrClampS(s);
    const fIdx = sEff / stepLen;
    const i0 = Math.min(samples.length - 1, Math.floor(fIdx));
    const i1 = isClosedLoop
      ? (i0 + 1) % (samples.length - 1)
      : Math.min(samples.length - 1, i0 + 1);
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
    const baseSurface = t < 0.5 ? a.surface : b.surface;
    const inTunnel = t < 0.5 ? a.inTunnel : b.inTunnel;

    const absD = Math.abs(d);
    const halfW = width * 0.5;
    let surface: SurfaceType = baseSurface;

    if (baseSurface === 'asphalt') {
      if (absD > halfW - 0.15) {
        if (trackId === 'pacific_horizon' && absD > halfW + 1.15) {
          surface = 'sand';
        } else if (absD <= halfW + 1.25) {
          surface = 'gravel';
        } else {
          surface = 'dirt';
        }
      } else if (sEff >= cfg.wetRange[0] && sEff <= cfg.wetRange[1] && absD <= halfW) {
        surface = 'wet_asphalt';
      }
    }

    let onKerb = false;
    let roadBumpY = 0;
    if (baseSurface === 'asphalt') {
      roadBumpY = Math.sin(sEff * 0.42) * 0.006 + Math.sin(sEff * 1.15 + d * 0.7) * 0.004;
      onKerb =
        !inTunnel &&
        Math.abs(curvature) > KERB_CURVATURE_THRESHOLD &&
        absD >= halfW - 0.85 &&
        absD <= halfW + 1.1;
      if (onKerb) {
        roadBumpY += Math.sin(sEff * 6.5) * 0.028;
      } else if (surface === 'gravel' || surface === 'dirt' || surface === 'sand') {
        roadBumpY += Math.sin(sEff * 2.1 + d * 3.4) * 0.02 + Math.cos(sEff * 4.8) * 0.012;
      }
    } else if (baseSurface === 'skyway') {
      const joint = Math.abs(((sEff % 9) / 9) - 0.5);
      roadBumpY = joint > 0.47 ? -0.008 : 0;
    }

    _qResult.width = width;
    _qResult.shoulderWidth = shoulderWidth;
    _qResult.surface = surface;
    _qResult.isBoost = a.isBoost || b.isBoost;
    _qResult.isLoop = false;
    _qResult.inTunnel = inTunnel;
    _qResult.onKerb = onKerb;
    _qResult.jumpBoostY = 0;
    _qResult.roadBumpY = roadBumpY;
    _qResult.curvature = curvature;
    return _qResult;
  };

  // Real production WebP PBR environment assets (cached singleton with Node fallback)
  void getAsphaltTextures;
  void getDirtShoulderTextures;
  void getCliffRockTextures;
  void makeBarkTexture;
  const realTex = getRealWorldTextures();
  const brushedMetalTex = getBrushedMetalTextures();

  // Track-local crisp architectural & signage textures
  const concreteTex = makeConcreteTextures(res);
  const guardrailTex = makeGuardrailTexture(res);
  const kerbTex = makeKerbTextures(res);
  const checkeredTex = makeCheckeredLineTexture(res, 20, 4);
  const arrowTex = makeArrowTexture(res);
  const boostChevTex = makeBoostChevronTexture(res);
  const chevronSignTex = makeChevronSignTexture(res);
  const balloonTex = makeBalloonTexture(res);
  const smokeTex = makeSoftSmokeTexture(res);

  // Seamless UV tiling rates (exact integer wrap on closed-loop sierra_canyon = ZERO seam!)
  const roadTileX = 3.0;
  const asphaltUvV = isClosedLoop ? Math.round(totalLength * 0.16) / totalLength : 0.16;
  const dirtUvV = isClosedLoop ? Math.round(totalLength * 0.15) / totalLength : 0.15;
  const railUvV = isClosedLoop ? Math.round(totalLength * 0.28) / totalLength : 0.28;

  // Calibrated PBR Materials using real WebP photographic maps
  const asphaltMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: realTex.asphaltRoadAlbedo,
    normalMap: realTex.asphaltRoadNormal,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: realTex.asphaltRoadRough,
    roughness: 1.0,
    metalness: 0.02,
    envMapIntensity: 0.34,
    side: THREE.DoubleSide
  }));
  applyRealWebPAsphaltShader(asphaltMat, 'road', cfg.dividerStyle, roadTileX, asphaltUvV);

  const skywayMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: realTex.asphaltRoadAlbedo,
    normalMap: realTex.asphaltRoadNormal,
    normalScale: new THREE.Vector2(0.42, 0.42),
    roughnessMap: realTex.asphaltRoadRough,
    roughness: 1.0,
    metalness: 0.05,
    envMapIntensity: 0.45,
    side: THREE.DoubleSide
  }));
  applyRealWebPAsphaltShader(skywayMat, 'skyway', cfg.dividerStyle, roadTileX, asphaltUvV);

  // Smooth vertex-alpha wet sea-spray overlay material (zero hard rectangular edge cutoff!)
  const wetMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: realTex.asphaltRoadAlbedo,
    normalMap: realTex.asphaltRoadNormal,
    normalScale: new THREE.Vector2(0.24, 0.24),
    roughnessMap: realTex.asphaltRoadRough,
    roughness: 1.0,
    metalness: 0.18,
    envMapIntensity: 1.75,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1
  }));
  applyRealWebPAsphaltShader(wetMat, 'wet', cfg.dividerStyle, 1.0, 0.055);
  // Inject smooth longitudinal wet fade from custom `aWetFade` vertex attribute
  const prevWetCompile = wetMat.onBeforeCompile.bind(wetMat);
  const prevWetKey = wetMat.customProgramCacheKey.bind(wetMat);
  wetMat.customProgramCacheKey = () => `${prevWetKey()}|apexWetFade`;
  wetMat.onBeforeCompile = (shader, renderer) => {
    prevWetCompile(shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aWetFade;\nvarying float vWetFade;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWetFade = aWetFade;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vWetFade;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= clamp(vWetFade, 0.0, 1.0);');
  };

  // Cohesive sunlit dry Mediterranean soil/gravel shoulder matching terrain directly beside road!
  const dirtMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0xe6dac5,
    map: realTex.mountainGroundAlbedo,
    normalMap: realTex.mountainGroundNormal,
    normalScale: new THREE.Vector2(0.72, 0.72),
    roughnessMap: realTex.mountainGroundRough,
    roughness: 1.0,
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

  // Futuristic luxury dark architectural basalt-concrete (gallery, abutments, viaduct plinth, curbs)
  const darkBasaltMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0x3b4048,
    map: concreteTex.map,
    normalMap: concreteTex.normalMap,
    roughnessMap: concreteTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.10,
    side: THREE.DoubleSide
  }));

  const aluminumMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: brushedMetalTex.map,
    normalMap: brushedMetalTex.normalMap,
    roughnessMap: brushedMetalTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.86
  }));

  // Brushed champagne-gold titanium architectural trim (paddock, viaduct top rail, pylons, portals)
  const champagneGoldMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0xd9b87c,
    map: brushedMetalTex.map,
    normalMap: brushedMetalTex.normalMap,
    roughnessMap: brushedMetalTex.roughnessMap,
    roughness: 0.88,
    metalness: 0.90,
    envMapIntensity: 1.32,
    side: THREE.DoubleSide
  }));

  // Shared warm champagne-amber recessed architectural LED guide strips (tunnel walls, ceiling & viaduct edge!)
  const champagneLedMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0xfff0d0,
    emissive: 0xffb84d,
    emissiveIntensity: 1.4,
    roughness: 0.22,
    metalness: 0.1,
    side: THREE.DoubleSide
  }));

  // Tinted architectural glass balustrade accent for coastal viaduct parapets
  const balustradeGlassMat = trackMat(res, new THREE.MeshPhysicalMaterial({
    color: 0x1a3852,
    metalness: 0.18,
    roughness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    reflectivity: 1.0,
    transparent: true,
    opacity: 0.40,
    side: THREE.DoubleSide
  }));

  const darkSteelMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0x161b23,
    metalness: 0.82,
    roughness: 0.30
  }));

  const guardrailMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: guardrailTex.map,
    normalMap: guardrailTex.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    metalness: 0.76,
    roughness: 0.36,
    side: THREE.DoubleSide
  }));

  const glassMat = trackMat(res, new THREE.MeshPhysicalMaterial({
    color: 0x122234,
    metalness: 0.16,
    roughness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    reflectivity: 1.0
  }));

  const soffitMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0xfff2d6,
    emissive: 0xf5c878,
    emissiveIntensity: 1.15,
    roughness: 0.32
  }));

  const seatMats = [0xdc2626, 0xe2e8f0, 0x1e3a8a].map((hex) =>
    trackMat(res, new THREE.MeshStandardMaterial({ color: hex, roughness: 0.65, metalness: 0.1 }))
  );

  const boostMat = trackMat(res, new THREE.MeshBasicMaterial({
    map: boostChevTex,
    transparent: true,
    opacity: 0.82,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  }));

  // 1) Continuous Crowned PBR Roadways (visualSamples seamlessly closes loop / adds 200m rear approach!)
  group.add(buildCrownedRoadRibbon(res, visualSamples, (s) => s.surface === 'asphalt', asphaltMat, 0, 1.0, asphaltUvV, true, false, roadTileX));
  group.add(buildCrownedRoadRibbon(res, visualSamples, (s) => s.surface === 'skyway', skywayMat, 0, 1.0, asphaltUvV, true, false, roadTileX));

  // Wet coastal sea-spray specular sheen with smooth fade-in / fade-out
  const wetMesh = buildWetOverlayRibbon(res, visualSamples, cfg.wetRange[0], cfg.wetRange[1], cfg.wetVisualFade, wetMat);
  if (wetMesh) group.add(wetMesh);

  // Glowing cyan boost chevron pads on coastal viaduct & approach
  group.add(buildCrownedRoadRibbon(res, samples, (s) => s.isBoost, boostMat, 0.04, 0.56, 0.16, false));

  // Structural concrete box-girder deck underside on coastal viaduct
  const deckProfile: Array<[number, number]> = [
    [-0.45, -0.05],
    [-0.45, -1.35],
    [0.0, -1.55]
  ];
  group.add(buildCrownedRoadRibbon(res, samples, (s) => s.surface === 'skyway', concreteMat, -1.28, 0.98, 0.05, true, castShadow));
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) =>
        buildProfileExtrusionRibbon(res, samples, (s) => s.surface === 'skyway', side as -1 | 1, () => 0.36, deckProfile, concreteMat, 0.06, castShadow)
      ),
      concreteMat,
      true,
      castShadow
    )
  );

  // 2) Dirt/Gravel Shoulders on ground asphalt (tapered smoothly into viaduct abutment walls!)
  const [skyStart, skyEnd] = cfg.skywayRange;
  const shoulderOuterWidth = (s: TrackSample) => {
    if (s.s >= skyStart - 18 && s.s <= skyStart) {
      return THREE.MathUtils.lerp(SHOULDER_WIDTH_ROAD, 1.35, THREE.MathUtils.smoothstep(s.s, skyStart - 18, skyStart));
    }
    if (s.s >= skyEnd && s.s <= skyEnd + 18) {
      return THREE.MathUtils.lerp(1.35, SHOULDER_WIDTH_ROAD, THREE.MathUtils.smoothstep(s.s, skyEnd, skyEnd + 18));
    }
    return SHOULDER_WIDTH_ROAD;
  };
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) =>
        buildOffsetRibbon(
          res,
          visualSamples,
          (s) => s.surface === 'asphalt' && !s.inTunnel,
          side as -1 | 1,
          -0.18,
          shoulderOuterWidth,
          -0.028,
          -0.16,
          dirtMat,
          0.95,
          dirtUvV,
          true,
          true
        )
      ),
      dirtMat,
      true,
      false
    )
  );
  // BUG A FIX: Dark basalt architectural curb walkway cleanly OUTSIDE white asphalt edge line (+0.36..+2.71)!
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) =>
        buildOffsetRibbon(
          res,
          samples,
          (s) => s.inTunnel,
          side as -1 | 1,
          0.36,
          () => 2.71,
          0.16,
          0.22,
          darkBasaltMat,
          1.0,
          0.12
        )
      ),
      darkBasaltMat,
      true,
      false
    )
  );

  // 3) FIA Red/White Apex Kerbs on curved mountain & coastal corners
  const kerbFilter = (s: TrackSample) => s.surface === 'asphalt' && !s.inTunnel && Math.abs(s.curvature) > KERB_CURVATURE_THRESHOLD;
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) => buildOffsetRibbon(res, samples, kerbFilter, side as -1 | 1, -0.22, () => 0.72, 0.075, 0.015, kerbMat, 1.0, 0.26)),
      kerbMat,
      true,
      false
    )
  );

  // 4) Start Grid, Checkered Finish Line & Painted Directional Lane Arrows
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
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(smp.right, smp.tangent, smp.up));
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  placeFlatStrip(sampleAt(28), 14.8, 2.8, 0.025, checkMat);
  placeFlatStrip(sampleAt(finishS), 17.2, 3.4, 0.025, checkMat);

  // Staggered start grid boxes batched into 1 draw call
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
    const bMat4 = new THREE.Matrix4()
      .makeBasis(smp.right, smp.tangent, smp.up)
      .setPosition(smp.pos.clone().addScaledVector(smp.right, gd).addScaledVector(smp.up, 0.024));
    const fm = new THREE.Matrix4().makeTranslation(0, 1.1, 0);
    const lm = new THREE.Matrix4().makeTranslation(-1.5, 0, 0);
    const rm = new THREE.Matrix4().makeTranslation(1.5, 0, 0);
    batcher.add(gridBarGeo, gridPaintMat, new THREE.Matrix4().multiplyMatrices(bMat4, fm), false, false);
    batcher.add(gridSideGeo, gridPaintMat, new THREE.Matrix4().multiplyMatrices(bMat4, lm), false, false);
    batcher.add(gridSideGeo, gridPaintMat, new THREE.Matrix4().multiplyMatrices(bMat4, rm), false, false);
  }

  // Instanced directional lane arrows
  const arrowPositions: TrackSample[] = [];
  for (let s = 90; s < totalLength - 90; s += 92) {
    const smp = sampleAt(s);
    if (!smp.inTunnel) arrowPositions.push(smp);
  }
  if (arrowPositions.length > 0) {
    const arrowMat = trackMat(res, new THREE.MeshBasicMaterial({
      map: arrowTex,
      transparent: true,
      opacity: 0.65,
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

  // 5) W-Beam Steel Guardrails + I-Beam Posts & Futuristic Coastal Viaduct Parapets (Glass + Titanium + Warm LED!)
  const wBeamProfile: Array<[number, number]> = [
    [0, 0.42],
    [-0.12, 0.56],
    [0.02, 0.66],
    [-0.12, 0.78],
    [0, 0.90]
  ];
  const jerseyProfile: Array<[number, number]> = [
    [0.0, -0.05],
    [0.14, 0.30],
    [0.24, 0.96],
    [0.52, 0.96],
    [0.64, -0.05]
  ];
  const parapetGlassProfile: Array<[number, number]> = [
    [0.35, 0.95],
    [0.41, 0.95],
    [0.41, 1.24],
    [0.35, 1.24]
  ];
  const parapetRailProfile: Array<[number, number]> = [
    [0.30, 1.23],
    [0.46, 1.23],
    [0.46, 1.35],
    [0.30, 1.35]
  ];
  const viaductLedProfile: Array<[number, number]> = [
    [0.07, 0.34],
    [0.16, 0.34],
    [0.16, 0.41],
    [0.07, 0.41]
  ];

  const isGroundAsphalt = (s: TrackSample) => s.surface === 'asphalt' && !s.inTunnel;
  const isSkyway = (s: TrackSample) => s.surface === 'skyway';

  // Guardrail aligned strictly outside vehiclePhysics maxHalfW allowance and flaring seamlessly into viaduct parapet!
  const getGuardrailOffset = (s: TrackSample): number => {
    if (s.surface === 'skyway') return 0.44;
    if (s.s >= skyStart - 18 && s.s <= skyStart) {
      return THREE.MathUtils.lerp(3.25, 0.52, THREE.MathUtils.smoothstep(s.s, skyStart - 18, skyStart));
    }
    if (s.s >= skyEnd && s.s <= skyEnd + 18) {
      return THREE.MathUtils.lerp(0.52, 3.25, THREE.MathUtils.smoothstep(s.s, skyEnd, skyEnd + 18));
    }
    return 3.25;
  };
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) => buildProfileExtrusionRibbon(res, visualSamples, isGroundAsphalt, side as -1 | 1, getGuardrailOffset, wBeamProfile, guardrailMat, railUvV, castShadow, true)),
      guardrailMat,
      true,
      castShadow
    )
  );
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) => buildProfileExtrusionRibbon(res, samples, isSkyway, side as -1 | 1, () => 0.08, jerseyProfile, darkBasaltMat, 0.08, castShadow)),
      darkBasaltMat,
      true,
      castShadow
    )
  );
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) => buildProfileExtrusionRibbon(res, samples, isSkyway, side as -1 | 1, () => 0.08, parapetGlassProfile, balustradeGlassMat, 0.12, false)),
      balustradeGlassMat,
      false,
      false
    )
  );
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) => buildProfileExtrusionRibbon(res, samples, isSkyway, side as -1 | 1, () => 0.08, parapetRailProfile, champagneGoldMat, 0.12, false)),
      champagneGoldMat,
      true,
      false
    )
  );
  const viaductLedGeos: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1] as Array<-1 | 1>) {
    const g = buildProfileExtrusionRibbon(res, samples, isSkyway, side, () => 0.08, viaductLedProfile, champagneLedMat, 0.1, false);
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) viaductLedGeos.push(m.geometry);
    });
  }

  // Instanced galvanized steel guardrail posts along ground shoulders (incl. rear 200m approach)
  const postSampleStep = density < 0.7 ? 12 : 8;
  const guardrailPosts: Array<{ smp: TrackSample; side: -1 | 1 }> = [];
  const sPostStart = isClosedLoop ? 0 : -REAR_EXTENSION_LEN;
  for (let s = sPostStart; s < totalLength; s += postSampleStep) {
    const smp = sampleVisualAt(s);
    if (smp.surface === 'asphalt' && !smp.inTunnel && (s < skyStart - 10 || s > skyEnd + 10)) {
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
        .addScaledVector(smp.right, side * (smp.width * 0.5 + getGuardrailOffset(smp) + 0.17))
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

  // 6) Reflective Road Studs (Cat's Eyes)
  const studStep = density < 0.7 ? 20 : 12;
  const amberStuds: THREE.Vector3[] = [];
  const amberUps: THREE.Vector3[] = [];
  const whiteStuds: THREE.Vector3[] = [];
  const whiteUps: THREE.Vector3[] = [];
  for (let s = 40; s < totalLength - 60; s += studStep) {
    const smp = sampleAt(s);
    amberStuds.push(smp.pos.clone().addScaledVector(smp.up, 0.036));
    amberUps.push(smp.up);
    for (const side of [-1, 1]) {
      whiteStuds.push(smp.pos.clone().addScaledVector(smp.right, side * (smp.width * 0.45)).addScaledVector(smp.up, 0.032));
      whiteUps.push(smp.up);
    }
  }
  const studGeo = trackGeo(res, new THREE.BoxGeometry(0.18, 0.055, 0.22));
  if (amberStuds.length > 0) {
    const amberMat = trackMat(res, new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xfbbf24,
      emissiveIntensity: 0.9,
      roughness: 0.2,
      metalness: 0.5
    }));
    const inst = new THREE.InstancedMesh(studGeo, amberMat, amberStuds.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < amberStuds.length; i++) {
      dummy.position.copy(amberStuds[i]);
      dummy.quaternion.setFromUnitVectors(WORLD_UP, amberUps[i]);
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
      emissiveIntensity: 0.72,
      roughness: 0.2,
      metalness: 0.5
    }));
    const inst = new THREE.InstancedMesh(studGeo, whiteMat, whiteStuds.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < whiteStuds.length; i++) {
      dummy.position.copy(whiteStuds[i]);
      dummy.quaternion.setFromUnitVectors(WORLD_UP, whiteUps[i]);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }

  // 7) Tightly Fitted Erosion-Sculpted Tri-Planar Terrain + Seamless Embankment Skirts + Subdivided Wave Ocean
  const safeTrenchR = quality.preset === 'performance' ? 64.0 : 44.0;
  const { evaluate: evalTerrain, bounds } = createTerrainHeightEvaluator(visualSamples, cfg, trackId, safeTrenchR);
  const segX = density < 0.7 ? 72 : 112;
  const segZ = density < 0.7 ? 96 : 148;
  const terrainGeo = trackGeo(res, new THREE.PlaneGeometry(bounds.sizeX, bounds.sizeZ, segX, segZ));
  terrainGeo.rotateX(-Math.PI / 2);
  const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
  const tUv = terrainGeo.attributes.uv as THREE.BufferAttribute;
  const vCount = posAttr.count;
  const tColors = new Float32Array(vCount * 3);
  const coastMasks = new Float32Array(vCount);
  const roadDists = new Float32Array(vCount);
  const gullyDepths = new Float32Array(vCount);

  for (let i = 0; i < vCount; i++) {
    const xWorld = posAttr.getX(i) + bounds.centerX;
    const zWorld = posAttr.getZ(i) + bounds.centerZ;
    const { h, coastMask, roadDist, gullyDepth } = evalTerrain(xWorld, zWorld);
    posAttr.setY(i, h);
    tUv.setXY(i, xWorld * 0.045, zWorld * 0.045);
    coastMasks[i] = coastMask;
    roadDists[i] = roadDist;
    gullyDepths[i] = gullyDepth;
  }

  // Compute vertex normals FIRST so biome tinting uses true surface slope (ny = normal.y)!
  terrainGeo.computeVertexNormals();
  const normAttr = terrainGeo.attributes.normal as THREE.BufferAttribute;

  // Bright photographic biome tint multipliers calibrated for real WebP tri-planar rock & ground maps
  const grassCol = new THREE.Color(
    trackId === 'red_rock_volcano' ? 0xd8a888 : trackId === 'pacific_horizon' ? 0xb8c8a8 : 0xbfc2a2
  );
  const cliffRockCol = new THREE.Color(
    trackId === 'red_rock_volcano' ? 0xdc9878 : trackId === 'pacific_horizon' ? 0xcaccc8 : 0xd4cec6
  );
  const dryCol = new THREE.Color(
    trackId === 'red_rock_volcano' ? 0xe4be9e : trackId === 'pacific_horizon' ? 0xd6cdb8 : 0xd9cbb0
  );
  const screeCol = dryCol.clone().lerp(cliffRockCol, 0.50);
  const peakCol = new THREE.Color(
    trackId === 'red_rock_volcano' ? 0xf2dfc8 : trackId === 'pacific_horizon' ? 0xe8eae6 : 0xf2efe8
  );
  const sandCol = new THREE.Color(0xe6d6bc);
  const wetTideCol = new THREE.Color(0x6c6860);
  const tempCol = new THREE.Color();
  const strataCol = new THREE.Color();

  for (let i = 0; i < vCount; i++) {
    const xWorld = posAttr.getX(i) + bounds.centerX;
    const h = posAttr.getY(i);
    const zWorld = posAttr.getZ(i) + bounds.centerZ;
    const ny = normAttr.getY(i);
    const coastMask = coastMasks[i];
    const roadDist = roadDists[i];
    const gully = gullyDepths[i];

    // Base valley floor: subtle Mediterranean sage & dry ochre variation
    const macroPatch = fbm2D(xWorld * 0.011, zWorld * 0.011, 3, 2207);
    tempCol.copy(grassCol).lerp(dryCol, macroPatch * 0.56);
    if (roadDist < safeTrenchR + 24) {
      const vergeBlend = 1.0 - THREE.MathUtils.smoothstep(roadDist, safeTrenchR - 6, safeTrenchR + 24);
      tempCol.lerp(dryCol, vergeBlend * 0.72);
    }

    // Moderate talus scree slopes
    const talusBlend = 1.0 - THREE.MathUtils.smoothstep(ny, 0.72, 0.87);
    if (talusBlend > 0.001) {
      tempCol.lerp(screeCol, talusBlend * 0.90);
    }

    // Steep rock faces -> weathered geological rock tint
    const cliffBlend = 1.0 - THREE.MathUtils.smoothstep(ny, 0.56, 0.75);
    if (cliffBlend > 0.001) {
      const strataNoise = fbm2D(xWorld * 0.007 + 2.4, zWorld * 0.007 + 5.1, 2, 5113);
      const strataBand = 0.90 + 0.16 * (0.5 + 0.5 * Math.sin(h * 0.27 + strataNoise * 3.8));
      strataCol.copy(cliffRockCol).multiplyScalar(strataBand);
      tempCol.lerp(strataCol, cliffBlend);
    }

    // High alpine peaks -> sunlit pale limestone lightness
    if (h > 46) {
      const altBlend = THREE.MathUtils.smoothstep(h, 48, 92) * THREE.MathUtils.smoothstep(ny, 0.34, 0.74);
      tempCol.lerp(peakCol, altBlend * 0.78);
    }

    // Subtle cool shadow AO inside deep hydraulic erosion gullies
    if (gully > 0.05 && h > -2) {
      tempCol.multiplyScalar(1.0 - gully * 0.18);
    }

    // Coastal shelves -> sunlit beach sand & dark wet tide stone
    if (coastMask > 0.25 && h < -2.0) {
      const sandBlend =
        THREE.MathUtils.smoothstep(coastMask, 0.25, 0.55) *
        (1.0 - THREE.MathUtils.smoothstep(h, -4.2, -2.0));
      const wetBlend = 1.0 - THREE.MathUtils.smoothstep(h, -11.8, -8.8);
      strataCol.copy(sandCol).lerp(wetTideCol, wetBlend * 0.85);
      tempCol.lerp(strataCol, sandBlend);
    }

    tColors[i * 3] = THREE.MathUtils.clamp(tempCol.r, 0, 1);
    tColors[i * 3 + 1] = THREE.MathUtils.clamp(tempCol.g, 0, 1);
    tColors[i * 3 + 2] = THREE.MathUtils.clamp(tempCol.b, 0, 1);
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(tColors, 3));

  // GPU World-Space Tri-Planar Terrain Material (ZERO repeating tile grid, ZERO stretched cliff UVs, ZERO frog-skin speckles!)
  const groundMat = trackMat(res, new THREE.MeshStandardMaterial({
    vertexColors: true,
    normalMap: realTex.mountainGroundNormal,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughnessMap: realTex.mountainGroundRough,
    roughness: 1.0,
    metalness: 0.01,
    envMapIntensity: 0.22
  }));
  applyTriplanarTerrainShader(groundMat, realTex.cliffRockAlbedo, realTex.mountainGroundAlbedo, true);
  applyVolumetricHaze(groundMat, quality.volumetricFog, def.fogColor, SUN_DIR_DEFAULT);

  const terrain = new THREE.Mesh(terrainGeo, groundMat);
  terrain.position.set(bounds.centerX, 0, bounds.centerZ);
  terrain.receiveShadow = true;
  group.add(terrain);

  // Seamless sculpted earth/gravel embankment skirts connecting road shoulders to tri-planar terrain!
  const embankmentGroups: THREE.Group[] = [
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) => buildEmbankmentRibbon(res, visualSamples, side as -1 | 1, evalTerrain, grassCol, dryCol, cliffRockCol, groundMat, safeTrenchR)),
      groundMat,
      true,
      false
    )
  ];
  group.add(embankmentGroups[0]);

  // Coastal Ocean with animated Voronoi caustics + subdivided mesh for 3D Gerstner waves!
  const oceanHandle: CausticOceanHandle = createCausticOceanMaterial({
    waterColor: def.waterColor,
    sunDir: SUN_DIR_DEFAULT,
    enabled: quality.waterCaustics
  });
  trackMat(res, oceanHandle.material);
  if (oceanHandle.material.normalMap) trackTex(res, oceanHandle.material.normalMap);
  const oceanSeg = density < 0.7 ? 24 : 72;
  const oceanW = Math.max(5400, bounds.sizeX + 3200);
  const oceanD = Math.max(6200, bounds.sizeZ + 3000);
  const oceanGeo = trackGeo(res, new THREE.PlaneGeometry(oceanW, oceanD, oceanSeg, oceanSeg));
  oceanGeo.rotateX(-Math.PI / 2);
  const ocean = new THREE.Mesh(oceanGeo, oceanHandle.material);
  ocean.position.set(bounds.centerX - 300, OCEAN_LEVEL_Y, bounds.centerZ);
  group.add(ocean);

  // 8) Monumental Coastal Viaduct Piers, Solid Sculpted Bridge Abutments & Twin Cable-Stayed Pylons
  const pierCols: Array<{ x: number; z: number; topY: number; footY: number; rotY: number; spanW: number }> = [];
  for (let s = skyStart + 28; s < skyEnd - 12; s += 56) {
    const smp = sampleAt(s);
    const { h: terrainY } = evalTerrain(smp.pos.x, smp.pos.z);
    const floorY = Math.min(terrainY - 3.0, OCEAN_LEVEL_Y - 6.0);
    if (smp.pos.y - floorY > 5.0) {
      pierCols.push({
        x: smp.pos.x,
        z: smp.pos.z,
        topY: smp.pos.y - 1.45,
        footY: floorY,
        rotY: Math.atan2(smp.right.z, -smp.right.x),
        spanW: smp.width * 0.92
      });
    }
  }
  if (pierCols.length > 0) {
    const capGeo = trackGeo(res, new THREE.BoxGeometry(1, 1.55, 2.8));
    const colGeo = trackGeo(res, new THREE.CylinderGeometry(1.15, 1.58, 1, 10));
    const footGeo = trackGeo(res, new THREE.BoxGeometry(4.0, 2.8, 4.0));

    const capInst = new THREE.InstancedMesh(capGeo, concreteMat, pierCols.length);
    const colInst = new THREE.InstancedMesh(colGeo, concreteMat, pierCols.length * 2);
    const footInst = new THREE.InstancedMesh(footGeo, concreteMat, pierCols.length * 2);
    const dummy = new THREE.Object3D();

    let cIdx = 0;
    for (let i = 0; i < pierCols.length; i++) {
      const pc = pierCols[i];
      const h = Math.max(4, pc.topY - pc.footY);
      const midY = pc.footY + h * 0.5;
      dummy.position.set(pc.x, pc.topY - 0.55, pc.z);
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

        dummy.position.set(pc.x + dx * side, OCEAN_LEVEL_Y - 1.2, pc.z + dz * side);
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

  // Sculpted concrete/basalt Bridge Abutment Retaining Walls at BOTH viaduct ends (zero gap over ocean!)
  queueViaductAbutment(batcher, sampleAt(skyStart), 1, darkBasaltMat, champagneGoldMat, castShadow);
  queueViaductAbutment(batcher, sampleAt(skyEnd), -1, darkBasaltMat, champagneGoldMat, castShadow);

  // Twin Cable-Stayed A-Frame Pylons spanning the coastal viaduct!
  const skyLen = skyEnd - skyStart;
  queueBridgePylon(batcher, sampleAt(skyStart + skyLen * 0.33), concreteMat, aluminumMat, champagneGoldMat, sampleAt, castShadow);
  queueBridgePylon(batcher, sampleAt(skyStart + skyLen * 0.67), concreteMat, aluminumMat, champagneGoldMat, sampleAt, castShadow);

  // Futuristic Dark Basalt Canyon Gallery / Half-Tunnel Overpass + merged champagne-amber LED strips
  const galleryLedGeos = buildCanyonGallery(batcher, res, group, samples, cfg, darkBasaltMat, darkSteelMat, champagneGoldMat, champagneLedMat, castShadow);
  const allLedGeos = [...viaductLedGeos, ...galleryLedGeos];
  if (allLedGeos.length > 0) {
    const mergedLedGeo = trackGeo(res, allLedGeos.length === 1 ? allLedGeos[0] : mergeSimpleGeometries(allLedGeos));
    const ledMesh = new THREE.Mesh(mergedLedGeo, champagneLedMat);
    group.add(ledMesh);
  }

  // 9) Batched Overhead Gantries, Start Paddock & Finish Timing Tower / Grandstands
  queueGantry(batcher, res, group, sampleAt(cfg.tunnelRange[0] - 18), cfg.tunnelLabel, '#0f172a', 0xf59e0b, aluminumMat, darkSteelMat, castShadow);
  queueGantry(batcher, res, group, sampleAt(skyStart + 16), cfg.viaductLabel, '#0369a1', 0x22d3ee, aluminumMat, darkSteelMat, castShadow);
  queueGantry(batcher, res, group, sampleAt(cfg.wetRange[0] - 18), cfg.wetLabel, '#0f172a', 0x38bdf8, aluminumMat, darkSteelMat, castShadow);
  const finishSample = sampleAt(finishS);
  queueGantry(batcher, res, group, finishSample, 'FINISH', '#be185d', 0xf472b6, aluminumMat, darkSteelMat, castShadow);

  // World Event Landmarks (GDD Part 3.5): Speed Trap Radar Gate & Drift Zone Arches (STRICTLY on open road outside tunnel!)
  const worldEvents: WorldEventsSpec = {
    speedTrapS: trackId === 'red_rock_volcano' ? 920 : trackId === 'pacific_horizon' ? 860 : 960,
    speedTrapTargetKmh: trackId === 'red_rock_volcano' ? 225 : trackId === 'pacific_horizon' ? 215 : 210,
    driftZoneStartS: trackId === 'red_rock_volcano' ? 1060 : trackId === 'pacific_horizon' ? 2540 : 2580,
    driftZoneEndS: trackId === 'red_rock_volcano' ? 1460 : trackId === 'pacific_horizon' ? 2940 : 3000
  };
  const radarLedMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0xbae6fd,
    emissive: 0x22d3ee,
    emissiveIntensity: 1.6,
    roughness: 0.2,
    metalness: 0.1
  }));
  const driftLedMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0xfef3c7,
    emissive: 0xf97316,
    emissiveIntensity: 1.35,
    roughness: 0.25,
    metalness: 0.1
  }));
  queueSpeedTrapGate(
    batcher,
    res,
    group,
    sampleAt(worldEvents.speedTrapS),
    worldEvents.speedTrapTargetKmh,
    aluminumMat,
    darkSteelMat,
    radarLedMat,
    castShadow
  );
  queueDriftArch(
    batcher,
    res,
    group,
    sampleAt(worldEvents.driftZoneStartS),
    'DRIFT ZONE START',
    0xf59e0b,
    aluminumMat,
    darkSteelMat,
    driftLedMat,
    castShadow
  );
  queueDriftArch(
    batcher,
    res,
    group,
    sampleAt(worldEvents.driftZoneEndS),
    'DRIFT ZONE FINISH',
    0xec4899,
    aluminumMat,
    darkSteelMat,
    driftLedMat,
    castShadow
  );

  const startPaddockSmp = sampleAt(42);
  queuePitPavilion(batcher, res, group, startPaddockSmp, 1, startPaddockSmp.width * 0.5 + 11.8, 54, darkBasaltMat, darkSteelMat, aluminumMat, champagneGoldMat, glassMat, soffitMat, castShadow);
  queueGrandstand(batcher, startPaddockSmp, -1, startPaddockSmp.width * 0.5 + 10.2, 48, darkBasaltMat, darkSteelMat, aluminumMat, champagneGoldMat, seatMats, castShadow);

  const finTowerSmp = sampleAt(isClosedLoop ? finishS - 18 : finishS + 26);
  queueTimingTower(batcher, res, group, finTowerSmp, 1, finTowerSmp.width * 0.5 + 11.5, darkBasaltMat, darkSteelMat, aluminumMat, champagneGoldMat, glassMat, castShadow);
  queueGrandstand(batcher, sampleAt(isClosedLoop ? finishS - 20 : finishS + 18), -1, finTowerSmp.width * 0.5 + 10.6, 52, darkBasaltMat, darkSteelMat, aluminumMat, champagneGoldMat, seatMats, castShadow);

  // 10) Street Lamps along start paddock, rear approach, coastal viaduct & finish promenade
  const lampSites: Array<{ smp: TrackSample; side: -1 | 1 }> = [];
  const sLampStart = isClosedLoop ? 10 : -REAR_EXTENSION_LEN + 18;
  for (let s = sLampStart; s <= 118; s += 26) {
    const smp = sampleVisualAt(s);
    if (s < 14 || s > 74) lampSites.push({ smp, side: 1 });
    lampSites.push({ smp, side: -1 });
  }
  for (let s = skyStart + 60; s <= skyEnd - 60; s += 68) {
    const smp = sampleAt(s);
    lampSites.push({ smp, side: -1 }, { smp, side: 1 });
  }
  const sLampFinEnd = isClosedLoop ? totalLength - 18 : totalLength - 60;
  for (let s = finishS - 180; s <= sLampFinEnd; s += 28) {
    const smp = sampleAt(s);
    if (s < finishS - 30 || s > finishS + 20) lampSites.push({ smp, side: 1 });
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
      const baseX = smp.width * 0.5 + (smp.surface === 'skyway' ? 0.42 : 4.15);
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

  // 11) Chevron Curve Warning Signs (>>>) & Distance Countdown Boards (500M / 300M / 150M / FINISH)
  const chevronSites: Array<{ smp: TrackSample; side: -1 | 1 }> = [];
  for (let s = 120; s < finishS - 180; s += 20) {
    const smp = sampleAt(s);
    if (!smp.inTunnel && smp.surface === 'asphalt' && Math.abs(smp.curvature) > CHEVRON_CURVATURE_THRESHOLD) {
      chevronSites.push({ smp, side: smp.curvature > 0 ? -1 : 1 });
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
      dummy.scale.set(side > 0 ? -1 : 1, 1, 1);
      dummy.updateMatrix();
      cBoards.setMatrixAt(i, dummy.matrix);
    });
    cPosts.instanceMatrix.needsUpdate = true;
    cBoards.instanceMatrix.needsUpdate = true;
    group.add(cPosts, cBoards);
  }

  const boardMatCache = new Map<string, THREE.MeshStandardMaterial>();
  const addDistanceBoard = (s: number, label: string, bg: string, fg: string, side: -1 | 1) => {
    const smp = sampleAt(s);
    const dist = smp.width * 0.5 + (smp.shoulderWidth > 0 ? 4.35 : 1.15);
    const m = new THREE.Matrix4()
      .makeBasis(smp.right, smp.up, smp.tangent.clone().negate())
      .setPosition(smp.pos.clone().addScaledVector(smp.right, side * dist));
    batcher.addCylinder(0.08, 0.08, 2.5, 6, aluminumMat, new THREE.Vector3(0, 1.25, 0), m);

    const key = `${label}|${bg}|${fg}`;
    let mat = boardMatCache.get(key);
    if (!mat) {
      const tex = makeDistanceBoardTexture(res, label, bg, fg);
      mat = trackMat(res, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4 }));
      boardMatCache.set(key, mat);
    }
    batcher.addBox(2.3, 1.15, 0.12, mat, new THREE.Vector3(0, 2.45, 0), m);
  };
  addDistanceBoard(finishS - 500, '500M', '#0f172a', '#f8fafc', -1);
  addDistanceBoard(finishS - 300, '300M', '#0f172a', '#f8fafc', 1);
  addDistanceBoard(finishS - 150, '150M', '#c2410c', '#ffffff', 1);
  addDistanceBoard(finishS - 45, 'FINISH', '#be185d', '#f8fafc', -1);
  addDistanceBoard(finishS - 45, 'FINISH', '#be185d', '#f8fafc', 1);

  // Flush all batched static architecture meshes into minimal draw calls!
  batcher.flush(res, group);

  // 12) Fractured Angular Canyon Rock Crags & Roadside Boulders (REAL WebP cliff_rock PBR!)
  const cliffMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: trackId === 'red_rock_volcano' ? 0xdca482 : trackId === 'pacific_horizon' ? 0xd0d4d2 : 0xf2eee8,
    map: realTex.cliffRockAlbedo,
    normalMap: realTex.cliffRockNormal,
    normalScale: new THREE.Vector2(0.88, 0.88),
    roughnessMap: realTex.cliffRockRough,
    roughness: 1.0,
    metalness: 0.02,
    envMapIntensity: 0.25
  }));
  applyVolumetricHaze(cliffMat, quality.volumetricFog, def.fogColor, SUN_DIR_DEFAULT);

  const cragGeoA = buildFracturedRockGeometry(res, 1, 2, 0.78, 1.35);
  const cragGeoB = buildFracturedRockGeometry(res, 2, 1, 0.72, 1.20);
  const cragCountTotal = Math.round(78 * density);
  const cragInstA = new THREE.InstancedMesh(cragGeoA, cliffMat, Math.max(1, Math.ceil(cragCountTotal * 0.52)));
  const cragInstB = new THREE.InstancedMesh(cragGeoB, cliffMat, Math.max(1, cragCountTotal - Math.ceil(cragCountTotal * 0.52)));
  const dummy = new THREE.Object3D();

  let placedA = 0;
  let placedB = 0;
  const nearPaddock = (sPos: number) =>
    isClosedLoop
      ? Math.min(Math.abs(sPos), Math.abs(totalLength - sPos)) < 115
      : (sPos >= -5 && sPos < 105) || Math.abs(sPos - finishS) < 88;

  // Frame tunnel portals organically with grounded angular rock buttresses (strictly outside road!)
  for (const ps of [cfg.tunnelRange[0], cfg.tunnelRange[1]]) {
    const smp = sampleAt(ps);
    const wallSide = (cfg.coastSide * -1) as -1 | 1;
    const portalPos = smp.pos.clone().addScaledVector(smp.right, wallSide * (smp.width * 0.5 + 22));
    const { h: terrY } = evalTerrain(portalPos.x, portalPos.z);
    dummy.position.set(portalPos.x, Math.min(terrY, smp.pos.y + 2) - 3.2, portalPos.z);
    dummy.scale.set(14, 12, 13);
    dummy.rotation.set(0, ps * 0.01, 0);
    dummy.updateMatrix();
    if (placedA < cragInstA.count) cragInstA.setMatrixAt(placedA++, dummy.matrix);
  }

  // Grounded cliff-foot rock outcrops & scree clusters (compact 6..13m, sunk -2.6m into gentle hillside bases so ZERO slabs ever overhang or float!)
  for (let i = 0; i < cragCountTotal * 3.5 && placedA + placedB < cragCountTotal; i++) {
    const r1 = seededHash2D(i, 1, 7703);
    const r2 = seededHash2D(i, 2, 7717);
    const r3 = seededHash2D(i, 3, 7723);
    const onCoast = i % 5 === 0;
    const onRear = !isClosedLoop && i % 11 === 0;
    const sPos = onRear
      ? -REAR_EXTENSION_LEN + 20 + r1 * (REAR_EXTENSION_LEN - 30)
      : onCoast
        ? skyEnd + 20 + r1 * (totalLength - skyEnd - 120)
        : 95 + r1 * (cfg.tunnelRange[1] - 45);
    if (nearPaddock(sPos)) continue;
    const smp = sampleVisualAt(sPos);
    let side: -1 | 1 = i % 2 === 0 ? 1 : -1;
    if (smp.inTunnel && side === cfg.coastSide) side = (side * -1) as -1 | 1;
    if (sPos > skyEnd && side === cfg.coastSide && r3 < 0.80) continue;

    const minDist = smp.width * 0.5 + smp.shoulderWidth + 16;
    const dist = minDist + r2 * 48;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const { h: terrY, roadDist } = evalTerrain(p.x, p.z);
    if (roadDist < smp.width * 0.5 + smp.shoulderWidth + 13) continue;
    // Keep strictly on lower-to-mid foothill bases (never jutting out of vertical upper cliffs!)
    if (terrY < smp.pos.y - 1.5 || terrY > smp.pos.y + 11.0) continue;
    if (terrY < OCEAN_LEVEL_Y + 1.5 && side === cfg.coastSide) continue;

    // Sample nearby terrain min height so rock base is buried completely even on a slope
    const { h: hN } = evalTerrain(p.x + 6, p.z);
    const { h: hS } = evalTerrain(p.x - 6, p.z);
    const { h: hE } = evalTerrain(p.x, p.z + 6);
    const { h: hW } = evalTerrain(p.x, p.z - 6);
    const minBaseY = Math.min(terrY, hN, hS, hE, hW);

    const sx = 5.5 + r2 * 7.0;
    const sy = 3.8 + r3 * 5.2;
    const sz = 5.0 + r1 * 6.5;
    dummy.position.set(p.x, minBaseY - 1.8, p.z);
    dummy.scale.set(sx, sy, sz);
    dummy.rotation.set((r1 - 0.5) * 0.14, r2 * Math.PI * 2, (r3 - 0.5) * 0.14);
    dummy.updateMatrix();

    if (placedA < cragInstA.count) {
      cragInstA.setMatrixAt(placedA++, dummy.matrix);
    } else if (placedB < cragInstB.count) {
      cragInstB.setMatrixAt(placedB++, dummy.matrix);
    }
  }
  cragInstA.count = placedA;
  cragInstB.count = placedB;
  cragInstA.receiveShadow = true;
  cragInstB.receiveShadow = true;
  cragInstA.instanceMatrix.needsUpdate = true;
  cragInstB.instanceMatrix.needsUpdate = true;
  group.add(cragInstA, cragInstB);

  // Roadside Sunlit Stratified Rock Ledge Layer framing curves tightly (+15m..+34m mountain-side, 1 single DC!)
  const ledgeGeo = buildStratifiedRockLedgeGeometry(res, 5, 0.62);
  const ledgeCount = Math.round(74 * density);
  const ledgeInst = new THREE.InstancedMesh(ledgeGeo, cliffMat, Math.max(1, ledgeCount));
  let placedLedges = 0;
  for (let i = 0; i < ledgeCount * 3.2 && placedLedges < ledgeCount; i++) {
    const r1 = seededHash2D(i, 1, 7901);
    const r2 = seededHash2D(i, 2, 7907);
    const r3 = seededHash2D(i, 3, 7919);
    const onRear = !isClosedLoop && i % 10 === 0;
    const onCoast = !onRear && i % 4 === 0;
    const sPos = onRear
      ? -REAR_EXTENSION_LEN + 18 + r1 * (REAR_EXTENSION_LEN - 28)
      : onCoast
        ? skyEnd + 36 + r1 * (totalLength - skyEnd - 120)
        : 105 + r1 * (cfg.tunnelRange[0] - 115);
    if (nearPaddock(sPos)) continue;
    if (sPos >= skyStart - 30 && sPos <= skyEnd + 30) continue;
    const smp = sampleVisualAt(sPos);
    if (smp.inTunnel || smp.surface === 'skyway') continue;
    const mtnSide: -1 | 1 = (cfg.coastSide * -1) as -1 | 1;
    const side: -1 | 1 = onCoast ? mtnSide : (r3 > 0.30 ? mtnSide : cfg.coastSide);
    const sx = 6.0 + r2 * 5.6;
    const sy = 4.6 + r3 * 5.8;
    const sz = 5.2 + r1 * 4.8;
    const rockFootprintR = Math.max(sx, sz) * 1.12;
    const dist = Math.max(20.0 + r2 * 18.0, smp.width * 0.5 + 3.8 + rockFootprintR);
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const { h: terrY, roadDist } = evalTerrain(p.x, p.z);
    if (roadDist < smp.width * 0.5 + 3.8 + rockFootprintR) continue;
    if (terrY < OCEAN_LEVEL_Y + 4.5 || Math.abs(terrY - smp.pos.y) > 14.0) continue;

    // 4-point min terrain sampling so ZERO wide stratified ledges ever float above a slope!
    const { h: hN } = evalTerrain(p.x + 5.5, p.z);
    const { h: hS } = evalTerrain(p.x - 5.5, p.z);
    const { h: hE } = evalTerrain(p.x, p.z + 5.5);
    const { h: hW } = evalTerrain(p.x, p.z - 5.5);
    const minBaseY = Math.min(terrY, hN, hS, hE, hW);

    const roadYaw = Math.atan2(smp.tangent.x, smp.tangent.z);
    dummy.position.set(p.x, minBaseY - 2.2, p.z);
    dummy.scale.set(sx, sy, sz);
    dummy.rotation.set((r1 - 0.5) * 0.08, roadYaw + (r2 - 0.5) * 0.65, (r3 - 0.5) * 0.08);
    dummy.updateMatrix();
    ledgeInst.setMatrixAt(placedLedges++, dummy.matrix);
  }
  ledgeInst.count = placedLedges;
  ledgeInst.receiveShadow = true;
  ledgeInst.instanceMatrix.needsUpdate = true;
  group.add(ledgeInst);

  // Angular fractured roadside gravel rocks & boulders hugging outside-of-guardrail verge (+1.5..+12m beyond guardrail!)
  const boulderGeo = buildFracturedRockGeometry(res, 3, 1, 0.54, 1.05);
  const boulderCount = Math.round(165 * density);
  const boulderInst = new THREE.InstancedMesh(boulderGeo, cliffMat, Math.max(1, boulderCount));
  let placedBoulders = 0;
  for (let i = 0; i < boulderCount * 3.0 && placedBoulders < boulderCount; i++) {
    const r1 = seededHash2D(i, 1, 7841);
    const r2 = seededHash2D(i, 2, 7853);
    const r3 = seededHash2D(i, 3, 7867);
    const onRear = !isClosedLoop && i % 9 === 0;
    const sPos = onRear
      ? -REAR_EXTENSION_LEN + 15 + r1 * (REAR_EXTENSION_LEN - 25)
      : i % 3 === 0
        ? skyEnd + 30 + r1 * (totalLength - skyEnd - 95)
        : 98 + r1 * (cfg.tunnelRange[0] - 108);
    if (nearPaddock(sPos)) continue;
    if (sPos >= skyStart - 22 && sPos <= skyEnd + 22) continue;
    const smp = sampleVisualAt(sPos);
    if (smp.inTunnel || smp.surface === 'skyway') continue;
    const side = i % 2 === 0 ? 1 : -1;
    const sc = 0.45 + r3 * 1.45; // 0.45..1.90m natural gravel verge rocks & boulders
    const boulderR = sc * (1.15 + r1 * 0.55) * 0.95;
    const dist = Math.max(smp.width * 0.5 + 4.35 + r2 * 11.2, smp.width * 0.5 + 3.95 + boulderR);
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const { h: terrY, roadDist } = evalTerrain(p.x, p.z);
    if (roadDist < smp.width * 0.5 + 3.95 + boulderR) continue;
    if (terrY < OCEAN_LEVEL_Y + 3.2 || Math.abs(terrY - p.y) > 8.5) continue;
    const dOff = Math.max(0, dist - (smp.width * 0.5 + smp.shoulderWidth - 0.35));
    const embSpan = safeTrenchR > 54 ? 72.0 : 49.0;
    const tEmb = THREE.MathUtils.clamp(dOff / embSpan, 0, 1);
    const easeEmb = tEmb * tEmb * (3 - 2 * tEmb);
    const vergeY = THREE.MathUtils.lerp(p.y - 0.18, terrY - 0.12, easeEmb);
    dummy.position.set(p.x, vergeY - sc * 0.22, p.z);
    dummy.scale.set(sc * (1.15 + r1 * 0.55), sc * 0.62, sc * (0.95 + r2 * 0.50));
    dummy.rotation.set(r1 * 0.25, r2 * Math.PI * 2, r3 * 0.25);
    dummy.updateMatrix();
    boulderInst.setMatrixAt(placedBoulders++, dummy.matrix);
  }
  boulderInst.count = placedBoulders;
  boulderInst.receiveShadow = true;
  boulderInst.instanceMatrix.needsUpdate = true;
  group.add(boulderInst);

  // 13) Realistic Multi-Branch Alpha-Cutout Conifer Pine Forest (2 InstancedMesh DCs!)
  const { trunkGeo, crownGeo } = buildRealisticPineGeometry(res);
  const trunkMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: realTex.pineBarkAlbedo,
    normalMap: realTex.pineBarkNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: realTex.pineBarkRough,
    roughness: 1.0,
    metalness: 0.01
  }));
  const leavesMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: trackId === 'red_rock_volcano' ? 0xebe0ca : trackId === 'pacific_horizon' ? 0xdbeee0 : 0xe4f2de,
    map: realTex.pineBough,
    alphaTest: 0.26,
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.0
  }));
  const pineWindUniform = applyWindSwayShader(leavesMat, 0.22, 0.08, `pine_${trackId}`);
  applyFoliageSSS(leavesMat, quality.foliageSSS, cfg.treeSSS);
  applyVolumetricHaze(leavesMat, quality.volumetricFog, def.fogColor, SUN_DIR_DEFAULT);

  const treeCount = Math.round(480 * density);
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, Math.max(1, treeCount));
  const leaves = new THREE.InstancedMesh(crownGeo, leavesMat, Math.max(1, treeCount));

  let placedTrees = 0;
  for (let i = 0; i < treeCount * 3.2 && placedTrees < treeCount; i++) {
    const r1 = seededHash2D(i, 1, 8009);
    const r2 = seededHash2D(i, 2, 8011);
    const r3 = seededHash2D(i, 3, 8017);
    const onRear = !isClosedLoop && i % 10 === 0;
    const onCoast = !onRear && placedTrees > treeCount * 0.68;
    const sPos = onRear
      ? -REAR_EXTENSION_LEN + 10 + r1 * (REAR_EXTENSION_LEN - 16)
      : onCoast
        ? skyEnd + 26 + r1 * (totalLength - skyEnd - 85)
        : 92 + r1 * (cfg.tunnelRange[0] - 110);
    if (sPos >= skyStart - 24 && sPos <= skyEnd + 24) continue;
    const smp = sampleVisualAt(sPos);
    if (smp.inTunnel || smp.surface === 'skyway') continue;
    const side: -1 | 1 = i % 2 === 0 ? 1 : -1;
    const minDist = smp.width * 0.5 + smp.shoulderWidth + (nearPaddock(sPos) ? 24 : 5.8);
    const dist = minDist + r2 * 48;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const { h: terrY, roadDist } = evalTerrain(p.x, p.z);
    if (roadDist < smp.width * 0.5 + smp.shoulderWidth + 4.8) continue;
    if (terrY < OCEAN_LEVEL_Y + 3.2) continue;
    // Skip near-vertical cliff faces so pine trunks NEVER float mid-air above steep rock slopes!
    if (terrY > smp.pos.y + 32.0 || terrY < smp.pos.y - 10.0) continue;

    const sc = 0.95 + r3 * 0.90; // towering 0.95..1.85 varied heights framing curves!
    const { h: hN } = evalTerrain(p.x + 2.2, p.z);
    const { h: hS } = evalTerrain(p.x - 2.2, p.z);
    const yBase = Math.min(terrY, hN, hS) - 1.35;
    const rotY = r1 * Math.PI * 2;
    const tiltX = (r2 - 0.5) * 0.04;
    const tiltZ = (r3 - 0.5) * 0.04;

    dummy.position.set(p.x, yBase, p.z);
    dummy.scale.set(sc, sc, sc);
    dummy.rotation.set(tiltX, rotY, tiltZ);
    dummy.updateMatrix();
    trunks.setMatrixAt(placedTrees, dummy.matrix);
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

  // 13b) Instanced Roadside Mediterranean Dry Grass & Coastal Sage Scrub Tufts (1 single DC!)
  const grassGeo = buildCrossedGrassTuftGeometry(res);
  const grassMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: trackId === 'red_rock_volcano' ? 0xf2d6ac : trackId === 'pacific_horizon' ? 0xe6eee0 : 0xf4ebd6,
    map: realTex.grassTuft,
    alphaTest: 0.28,
    side: THREE.DoubleSide,
    roughness: 0.88,
    metalness: 0.0
  }));
  const grassWindUniform = applyWindSwayShader(grassMat, 0.14, 0.95, `grass_${trackId}`);
  applyFoliageSSS(grassMat, quality.foliageSSS, cfg.treeSSS);
  applyVolumetricHaze(grassMat, quality.volumetricFog, def.fogColor, SUN_DIR_DEFAULT);

  const grassCount = Math.round(780 * density);
  const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, Math.max(1, grassCount));
  let placedGrass = 0;
  for (let i = 0; i < grassCount * 3.2 && placedGrass < grassCount; i++) {
    const r1 = seededHash2D(i, 1, 8423);
    const r2 = seededHash2D(i, 2, 8431);
    const r3 = seededHash2D(i, 3, 8443);
    const sMin = isClosedLoop ? 0 : -REAR_EXTENSION_LEN + 8;
    const sPos = sMin + r1 * (totalLength - sMin - 16);
    if (sPos >= skyStart - 48 && sPos <= skyEnd + 48) continue;
    const smp = sampleVisualAt(sPos);
    if (smp.inTunnel || smp.surface === 'skyway') continue;
    const side: -1 | 1 = i % 2 === 0 ? 1 : -1;
    const edgeOffset = nearPaddock(sPos) ? 7.2 + r2 * 6.5 : 3.9 + r2 * 13.5;
    const p = smp.pos.clone().addScaledVector(smp.right, side * (smp.width * 0.5 + edgeOffset));
    const { h: terrY, roadDist } = evalTerrain(p.x, p.z);
    if (roadDist < smp.width * 0.5 + 3.7) continue;
    // STRICT ocean & viaduct guards: ZERO grass tufts ever spawn in or near water!
    if (terrY < OCEAN_LEVEL_Y + 3.8) continue;
    if (Math.abs(terrY - p.y) > 4.5) continue;

    // Ground cleanly onto visible embankment skirt / hillside surface (zero floating, zero buried!)
    const dOff = Math.max(0, edgeOffset - (smp.shoulderWidth - 0.35));
    const embSpan = safeTrenchR > 54 ? 72.0 : 49.0;
    const tEmb = THREE.MathUtils.clamp(dOff / embSpan, 0, 1);
    const easeEmb = tEmb * tEmb * (3 - 2 * tEmb);
    const grassY = THREE.MathUtils.lerp(p.y - 0.22, terrY - 0.12, easeEmb) - 0.08;

    const sw = 1.15 + r3 * 1.15;
    const sh = 0.95 + r2 * 0.85;
    dummy.position.set(p.x, grassY, p.z);
    dummy.rotation.set(0, r1 * Math.PI * 2, 0);
    dummy.scale.set(sw, sh, sw);
    dummy.updateMatrix();
    grassInst.setMatrixAt(placedGrass++, dummy.matrix);
  }
  grassInst.count = placedGrass;
  grassInst.receiveShadow = true;
  grassInst.instanceMatrix.needsUpdate = true;
  group.add(grassInst);

  // 14) Lightweight Smashable Roadside Reflector Posts ("Landscaping" skill!)
  const smashables: SmashableProp[] = [];
  const postBodyGeo = new THREE.CylinderGeometry(0.18, 0.22, 1.45, 7);
  const postColAttr = new Float32Array(postBodyGeo.attributes.position.count * 3);
  for (let i = 0; i < postBodyGeo.attributes.position.count; i++) {
    const py = postBodyGeo.attributes.position.getY(i);
    const isBand = py > 0.25 && py < 0.5;
    postColAttr[i * 3] = isBand ? 1.0 : 0.78;
    postColAttr[i * 3 + 1] = isBand ? 0.88 : 0.36;
    postColAttr[i * 3 + 2] = isBand ? 0.25 : 0.06;
  }
  postBodyGeo.setAttribute('color', new THREE.BufferAttribute(postColAttr, 3));
  trackGeo(res, postBodyGeo);
  const smashPostMat = trackMat(res, new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.1
  }));

  for (let s = 180; s < cfg.tunnelRange[0] - 80; s += 110) {
    const smp = sampleAt(s);
    const side = Math.round(s / 110) % 2 === 0 ? 1 : -1;
    const d = side * (smp.width * 0.5 + 0.85);
    const post = new THREE.Mesh(postBodyGeo, smashPostMat);
    post.castShadow = castShadow;
    post.position.copy(smp.pos).addScaledVector(smp.right, d).addScaledVector(smp.up, 0.72);
    group.add(post);
    smashables.push({
      mesh: post,
      s,
      d,
      smashed: false,
      vel: new THREE.Vector3(),
      rotVel: new THREE.Vector3()
    });
  }

  // 15) Twin Striped Hot Air Balloons framing the panoramic seaside finish approach
  const balloons: Array<{ group: THREE.Group; baseY: number; phase: number }> = [];
  const lathePts: THREE.Vector2[] = [];
  const profileSteps = 18;
  for (let i = 0; i <= profileSteps; i++) {
    const t = i / profileSteps;
    let rad = 0;
    const y = (t - 0.5) * 44;
    if (t < 0.14) rad = 4.6 + t * 28;
    else if (t < 0.72) rad = 8.5 + Math.sin(((t - 0.14) / 0.58) * Math.PI * 0.72) * 11.2;
    else rad = Math.max(0.2, Math.cos(((t - 0.72) / 0.28) * Math.PI * 0.5) * 18.8);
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

  const launchSample = sampleAt(finishS - 290);
  const ropeParts: THREE.BufferGeometry[] = [];
  for (const rx of [-1, 1]) {
    for (const rz of [-1, 1]) {
      const rGeo = new THREE.CylinderGeometry(0.14, 0.14, 9.2, 5);
      rGeo.rotateZ(rx * -0.18);
      rGeo.rotateX(rz * 0.18);
      rGeo.translate(rx * 2.1, -24.8, rz * 2.1);
      ropeParts.push(rGeo);
    }
  }
  const mergedRopesGeo = trackGeo(res, mergeSimpleGeometries(ropeParts));
  for (const rp of ropeParts) rp.dispose();
  const basketGeo = trackGeo(res, new THREE.BoxGeometry(5.0, 4.0, 5.0));
  const burnerGeo = trackGeo(res, new THREE.SphereGeometry(1.6, 10, 8));

  const burnerGlows: THREE.Mesh[] = [];
  for (let idx = 0; idx < 2; idx++) {
    const side = idx === 0 ? -1 : 1;
    const bg = new THREE.Group();
    bg.add(new THREE.Mesh(envGeo, envMat));

    const basket = new THREE.Mesh(basketGeo, basketMat);
    basket.position.y = -30.5;
    bg.add(basket);

    bg.add(new THREE.Mesh(mergedRopesGeo, ropeMat));

    const flame = new THREE.Mesh(burnerGeo, burnerMat);
    flame.position.y = -21.8;
    bg.add(flame);
    burnerGlows.push(flame);

    const bp = launchSample.pos.clone().addScaledVector(launchSample.right, side * 34);
    const baseY = bp.y + 28;
    bg.position.set(bp.x, baseY, bp.z);
    group.add(bg);
    balloons.push({ group: bg, baseY, phase: idx * 1.9 });
  }

  // 16) Rising Soft Pink Finish Flares (single InstancedMesh draw call!)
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
  const totalPuffs = puffCountPerSide * 2;
  const puffData: Array<{ basePos: THREE.Vector3; phase: number; speed: number }> = [];

  for (const side of [-1, 1]) {
    const flarePos = finishSample.pos.clone().addScaledVector(finishSample.right, side * 12.6);
    const fm = new THREE.Matrix4().makeTranslation(flarePos.x, flarePos.y, flarePos.z);
    batcher.add(canisterGeo, canisterMat, new THREE.Matrix4().multiplyMatrices(fm, new THREE.Matrix4().makeTranslation(0, 0.68, 0)));
    batcher.add(tipGeo, tipMat, new THREE.Matrix4().multiplyMatrices(fm, new THREE.Matrix4().makeTranslation(0, 1.4, 0)));

    for (let i = 0; i < puffCountPerSide; i++) {
      puffData.push({
        basePos: flarePos.clone(),
        phase: i / puffCountPerSide,
        speed: 0.32 + seededHash2D(i, side + 2, 9521) * 0.14
      });
    }
  }
  batcher.flush(res, group);

  const puffAlphaArray = new Float32Array(totalPuffs);
  const puffAlphaAttr = new THREE.InstancedBufferAttribute(puffAlphaArray, 1);
  puffGeo.setAttribute('aInstAlpha', puffAlphaAttr);

  const puffMat = trackMat(res, new THREE.MeshBasicMaterial({
    map: smokeTex,
    color: 0xf472b6,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
    side: THREE.DoubleSide
  }));
  puffMat.customProgramCacheKey = () => 'apexPinkSmokeInst';
  puffMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aInstAlpha;\nvarying float vInstAlpha;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInstAlpha = aInstAlpha;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vInstAlpha;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vInstAlpha;');
  };

  const smokeInst = new THREE.InstancedMesh(puffGeo, puffMat, totalPuffs);
  smokeInst.frustumCulled = false;
  group.add(smokeInst);

  const smokeDummy = new THREE.Object3D();

  // Animated update hook (balloons, pink flares, ocean caustics, boost pads, radar LEDs, smashables)
  const updateDecor = (time: number, dt: number) => {
    oceanHandle.update(time);
    pineWindUniform.value = time;
    grassWindUniform.value = time;
    boostChevTex.offset.y = -(time * 1.45) % 1;
    // Subtle pulsing radar cyan flash & drift arch amber beacon
    const radarPulse = 0.75 + Math.pow(Math.max(0, Math.sin(time * 5.2)), 4) * 2.15;
    radarLedMat.emissiveIntensity = radarPulse;
    driftLedMat.emissiveIntensity = 0.95 + Math.sin(time * 2.6) * 0.45;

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

    for (let i = 0; i < totalPuffs; i++) {
      const p = puffData[i];
      const t = (p.phase + time * p.speed) % 1;
      const spread = 0.75 + t * 2.85;
      smokeDummy.position.set(
        p.basePos.x + Math.sin(time * 1.4 + p.phase * 12) * t * 3.8 + t * 2.4,
        p.basePos.y + 1.4 + t * 27,
        p.basePos.z + Math.cos(time * 1.1 + p.phase * 9) * t * 2.6
      );
      smokeDummy.rotation.set(0, time * 0.4 + p.phase * 6.28, 0);
      smokeDummy.scale.setScalar(spread);
      smokeDummy.updateMatrix();
      smokeInst.setMatrixAt(i, smokeDummy.matrix);
      puffAlphaArray[i] = Math.sin(t * Math.PI);
    }
    smokeInst.instanceMatrix.needsUpdate = true;
    puffAlphaAttr.needsUpdate = true;

    for (const sp of smashables) {
      if (sp.smashed) {
        sp.mesh.position.addScaledVector(sp.vel, dt);
        sp.vel.y -= 24 * dt;
        sp.mesh.rotation.x += sp.rotVel.x * dt;
        sp.mesh.rotation.z += sp.rotVel.z * dt;
      }
    }
  };

  // ---------------------------------------------------------------------------
  // Stage toggle (0 = flat baseline "Before", 1 = eroded terrain/cliffs/trees,
  // 2 = full PBR normal/roughness maps, 3+ = ocean waves) & live Time-of-Day
  // ---------------------------------------------------------------------------
  let baselineTerrainGroup: THREE.Group | null = null;
  let currentStage = 6;
  const savedOceanNormalScale = oceanHandle.material.normalScale.clone();

  type SavedPbrSlot = {
    mat: THREE.MeshStandardMaterial;
    normalMap: THREE.Texture | null;
    roughnessMap: THREE.Texture | null;
    aoMap: THREE.Texture | null;
    roughness: number;
    fallbackRough: number;
  };
  const pbrSlots: SavedPbrSlot[] = [
    { mat: asphaltMat, normalMap: asphaltMat.normalMap, roughnessMap: asphaltMat.roughnessMap, aoMap: asphaltMat.aoMap, roughness: asphaltMat.roughness, fallbackRough: 0.88 },
    { mat: skywayMat, normalMap: skywayMat.normalMap, roughnessMap: skywayMat.roughnessMap, aoMap: skywayMat.aoMap, roughness: skywayMat.roughness, fallbackRough: 0.82 },
    { mat: dirtMat, normalMap: dirtMat.normalMap, roughnessMap: dirtMat.roughnessMap, aoMap: dirtMat.aoMap, roughness: dirtMat.roughness, fallbackRough: 0.94 },
    { mat: groundMat, normalMap: groundMat.normalMap, roughnessMap: groundMat.roughnessMap, aoMap: groundMat.aoMap, roughness: groundMat.roughness, fallbackRough: 0.95 },
    { mat: cliffMat, normalMap: cliffMat.normalMap, roughnessMap: cliffMat.roughnessMap, aoMap: cliffMat.aoMap, roughness: cliffMat.roughness, fallbackRough: 0.94 },
    { mat: kerbMat, normalMap: kerbMat.normalMap, roughnessMap: kerbMat.roughnessMap, aoMap: kerbMat.aoMap, roughness: kerbMat.roughness, fallbackRough: 0.78 },
    { mat: concreteMat, normalMap: concreteMat.normalMap, roughnessMap: concreteMat.roughnessMap, aoMap: concreteMat.aoMap, roughness: concreteMat.roughness, fallbackRough: 0.84 },
    { mat: darkBasaltMat, normalMap: darkBasaltMat.normalMap, roughnessMap: darkBasaltMat.roughnessMap, aoMap: darkBasaltMat.aoMap, roughness: darkBasaltMat.roughness, fallbackRough: 0.82 },
    { mat: guardrailMat, normalMap: guardrailMat.normalMap, roughnessMap: guardrailMat.roughnessMap, aoMap: guardrailMat.aoMap, roughness: guardrailMat.roughness, fallbackRough: 0.52 },
    { mat: aluminumMat, normalMap: aluminumMat.normalMap, roughnessMap: aluminumMat.roughnessMap, aoMap: aluminumMat.aoMap, roughness: aluminumMat.roughness, fallbackRough: 0.45 },
    { mat: champagneGoldMat, normalMap: champagneGoldMat.normalMap, roughnessMap: champagneGoldMat.roughnessMap, aoMap: champagneGoldMat.aoMap, roughness: champagneGoldMat.roughness, fallbackRough: 0.36 }
  ];

  const ensureBaselineGroup = (): THREE.Group => {
    if (baselineTerrainGroup) return baselineTerrainGroup;
    const bg = new THREE.Group();
    bg.name = 'ApexBaselineStage0';

    // Simple low-detail flat matte terrain (no erosion, no strata, strictly depressed <= roadY - 2.8m)
    const bGeo = trackGeo(res, new THREE.PlaneGeometry(bounds.sizeX, bounds.sizeZ, 28, 36));
    bGeo.rotateX(-Math.PI / 2);
    const bp = bGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bp.count; i++) {
      const wx = bp.getX(i) + bounds.centerX;
      const wz = bp.getZ(i) + bounds.centerZ;
      let minDSq = Infinity;
      let nearY = 0;
      for (let j = 0; j < samples.length; j += 8) {
        const sp = samples[j];
        const dx = wx - sp.pos.x;
        const dz = wz - sp.pos.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < minDSq) {
          minDSq = dSq;
          nearY = sp.pos.y;
        }
      }
      const d = Math.sqrt(minDSq);
      let bh = nearY - 3.2;
      if (d > 76) {
        const rf = THREE.MathUtils.smoothstep(d, 76, 280);
        const mound = (Math.sin(wx * 0.008) * Math.cos(wz * 0.007) * 0.5 + 0.5) * 42;
        bh = THREE.MathUtils.lerp(nearY - 3.2, nearY - 2.0 + mound, rf);
      }
      bp.setY(i, bh);
    }
    bGeo.computeVertexNormals();
    const bGroundMat = trackMat(res, new THREE.MeshStandardMaterial({
      color: def.terrainColor,
      roughness: 0.96,
      metalness: 0.0
    }));
    const bTerrain = new THREE.Mesh(bGeo, bGroundMat);
    bTerrain.position.set(bounds.centerX, 0, bounds.centerZ);
    bg.add(bTerrain);

    // Simple baseline primitive cone trees & blocky cliff cylinders
    const coneGeo = trackGeo(res, new THREE.ConeGeometry(4.6, 13.0, 6));
    const coneMat = trackMat(res, new THREE.MeshStandardMaterial({ color: 0x3b6e3c, roughness: 0.95 }));
    const blockGeo = trackGeo(res, new THREE.CylinderGeometry(18, 28, 38, 6));
    const blockMat = trackMat(res, new THREE.MeshStandardMaterial({ color: def.cliffColor, roughness: 0.95 }));

    const baseTreeCount = Math.min(placedTrees, 180);
    const bTrees = new THREE.InstancedMesh(coneGeo, coneMat, Math.max(1, baseTreeCount));
    const tmpM = new THREE.Matrix4();
    const tmpP = new THREE.Vector3();
    const tmpQ = new THREE.Quaternion();
    const tmpS = new THREE.Vector3();
    for (let i = 0; i < baseTreeCount; i++) {
      leaves.getMatrixAt(i, tmpM);
      tmpM.decompose(tmpP, tmpQ, tmpS);
      tmpP.y += 6.2 * tmpS.y;
      tmpM.compose(tmpP, tmpQ, tmpS);
      bTrees.setMatrixAt(i, tmpM);
    }
    bTrees.instanceMatrix.needsUpdate = true;
    bg.add(bTrees);

    const baseCliffCount = Math.min(placedA, 60);
    const bCliffs = new THREE.InstancedMesh(blockGeo, blockMat, Math.max(1, baseCliffCount));
    for (let i = 0; i < baseCliffCount; i++) {
      cragInstA.getMatrixAt(i, tmpM);
      tmpM.decompose(tmpP, tmpQ, tmpS);
      tmpS.set(tmpS.x * 0.04, tmpS.y * 0.032, tmpS.z * 0.04);
      tmpP.y += 14 * tmpS.y;
      tmpM.compose(tmpP, tmpQ, tmpS);
      bCliffs.setMatrixAt(i, tmpM);
    }
    bCliffs.instanceMatrix.needsUpdate = true;
    bg.add(bCliffs);

    group.add(bg);
    baselineTerrainGroup = bg;
    return bg;
  };

  const setVisualStage = (stage: number): void => {
    if (stage === currentStage) return;
    currentStage = stage;

    const showEroded = stage >= 1;
    terrain.visible = showEroded;
    for (const emb of embankmentGroups) emb.visible = showEroded;
    cragInstA.visible = showEroded;
    cragInstB.visible = showEroded;
    boulderInst.visible = showEroded;
    trunks.visible = showEroded;
    leaves.visible = showEroded;
    grassInst.visible = showEroded;
    applyTriplanarTerrainShader(groundMat, realTex.cliffRockAlbedo, realTex.mountainGroundAlbedo, showEroded);

    if (!showEroded) {
      ensureBaselineGroup().visible = true;
    } else if (baselineTerrainGroup) {
      baselineTerrainGroup.visible = false;
    }

    const pbrEnabled = stage >= 2;
    for (const slot of pbrSlots) {
      const targetNorm = pbrEnabled ? slot.normalMap : null;
      const targetRough = pbrEnabled ? slot.roughnessMap : null;
      const targetAo = pbrEnabled ? slot.aoMap : null;
      const targetR = pbrEnabled ? slot.roughness : slot.fallbackRough;
      if (
        slot.mat.normalMap !== targetNorm ||
        slot.mat.roughnessMap !== targetRough ||
        slot.mat.aoMap !== targetAo
      ) {
        slot.mat.normalMap = targetNorm;
        slot.mat.roughnessMap = targetRough;
        slot.mat.aoMap = targetAo;
        slot.mat.roughness = targetR;
        slot.mat.needsUpdate = true;
      }
    }

    const wavesEnabled = stage >= 3;
    oceanHandle.material.normalScale.set(
      stage >= 1 ? savedOceanNormalScale.x : 0.0,
      stage >= 1 ? savedOceanNormalScale.y : 0.0
    );
    const setWavesFn = (oceanHandle as unknown as Record<string, unknown>).setWavesEnabled;
    if (typeof setWavesFn === 'function') {
      (setWavesFn as (enabled: boolean) => void).call(oceanHandle, wavesEnabled);
    }
  };

  const setTimeOfDay = (sunDir: THREE.Vector3, sunColor: number, skyHorizon: number, fogColor: number): void => {
    const dir = sunDir.clone().normalize();
    applyVolumetricHaze(groundMat, quality.volumetricFog, fogColor, dir);
    applyVolumetricHaze(cliffMat, quality.volumetricFog, fogColor, dir);
    applyVolumetricHaze(leavesMat, quality.volumetricFog, fogColor, dir);
    applyVolumetricHaze(grassMat, quality.volumetricFog, fogColor, dir);

    const setLightFn = (oceanHandle as unknown as Record<string, unknown>).setLighting;
    if (typeof setLightFn === 'function') {
      (setLightFn as (d: THREE.Vector3, c: number, h: number) => void).call(oceanHandle, dir, sunColor, skyHorizon);
    }
  };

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
    finishS,
    isClosedLoop,
    samples,
    sampleAt,
    queryTrack,
    smashables,
    smokeParticles,
    balloons,
    worldEvents,
    setVisualStage,
    setTimeOfDay,
    updateDecor,
    dispose
  };
}
