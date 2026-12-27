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
const SUN_DIR_DEFAULT = new THREE.Vector3(0.42, 0.56, -0.71).normalize();
const WORLD_UP = new THREE.Vector3(0, 1, 0);

// Road cross-section crown profile (millimeter-calibrated so driving lanes sit at y = 0.000m)
const CROWN_U: readonly number[] = [0.0, 0.25, 0.5, 0.75, 1.0];
const CROWN_Y: readonly number[] = [-0.024, -0.002, 0.008, -0.002, -0.024];

interface TrackLayoutConfig {
  finishS: number;
  totalLength: number;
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
    finishS: 3600,
    totalLength: 3840,
    tunnelRange: [1440, 1680],
    skywayRange: [1680, 2680],
    wetRange: [2840, 3240],
    wetVisualFade: 32,
    boostZones: [
      [1760, 1825],
      [2120, 2190],
      [2460, 2530],
      [3330, 3390]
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
function applyWorldDetailAsphalt(mat: THREE.MeshStandardMaterial, isWet: boolean): void {
  const prevCompile = mat.onBeforeCompile.bind(mat);
  const prevKey = mat.customProgramCacheKey.bind(mat);

  mat.customProgramCacheKey = () => `${prevKey()}|apexWorldAsphalt_${isWet ? 'wet' : 'dry'}`;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile(shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vApexRoadWP;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vApexRoadWP = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vApexRoadWP;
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
        float macroA = apexVNoise(vApexRoadWP.xz * 0.042);
        float macroB = apexVNoise(vApexRoadWP.xz * 0.19 + 7.3);
        float camDistR = length(vViewPosition);
        float microFade = 1.0 - smoothstep(6.0, 34.0, camDistR);
        float lumaR = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        float asphaltMask = 1.0 - smoothstep(0.26, 0.52, lumaR);
        float grit = (apexVNoise(vApexRoadWP.xz * 8.5) - 0.5) * 0.028 * microFade * asphaltMask;
        float macroTone = mix(1.0, 0.91 + macroA * 0.12 + (macroB - 0.5) * 0.05, asphaltMask);
        diffuseColor.rgb *= macroTone;
        diffuseColor.rgb += vec3(grit);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float macroR = apexVNoise(vApexRoadWP.xz * 0.065 + 19.1);
        roughnessFactor = clamp(roughnessFactor + (macroR - 0.5) * ${isWet ? '0.16' : '0.09'}, ${isWet ? '0.05' : '0.58'}, 0.96);`
      );
  };
  mat.needsUpdate = true;
}

/**
 * High-resolution 512x512 seamless highway asphalt texture set with crisp stone aggregate,
 * authentic double-yellow / dashed highway markings, rumble shoulder indentations,
 * rubberized tire wear lanes, sealed bitumen cracks, and calibrated roughness/AO.
 */
function makeHighwayAsphaltTextures(
  res: LocalResources,
  variant: 'road' | 'skyway' | 'wet',
  dividerStyle: 'double_yellow' | 'amber_dash'
): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
} {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size, size);
  const { canvas: rCanvas, ctx: rCtx } = makeCanvas(size, size);
  const { canvas: aCanvas, ctx: aCtx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const aImg = aCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  const seed = variant === 'road' ? 1103 : variant === 'skyway' ? 2207 : 3313;
  const smooth = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const vPeriodic = Math.sin(v * Math.PI * 2);
    const vPeriodicC = Math.cos(v * Math.PI * 2);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      // Seamlessly periodic V noise + rich stone aggregate
      const macro = fbm2D(u * 4 + 1.3, vPeriodic * 0.9 + vPeriodicC * 0.9 + 5.1, 3, seed);
      const mid = fbm2D(u * 14 + 3.7, vPeriodic * 2.4 + 9.2, 3, seed + 31);
      const pebble = seededHash2D(x >> 1, y >> 1, seed + 71);
      const fine = seededHash2D(x, y, seed + 131);
      const sparkle = seededHash2D(x, y, seed + 257) > 0.986 ? 1.0 : 0.0;

      const stoneDelta = (pebble - 0.5) * 18 + (fine - 0.5) * 15 + (macro - 0.5) * 14 + (mid - 0.5) * 9;
      let r = 47 + stoneDelta;
      let g = 51 + stoneDelta;
      let b = 58 + stoneDelta;
      let h = mid * 0.16 + pebble * 0.44 + fine * 0.40;
      let rough = 0.85 + (1 - pebble) * 0.08 + (fine - 0.5) * 0.05;
      let ao = 0.88 + mid * 0.10;

      // Tire wear tracks
      const trackCenters = [0.22, 0.34, 0.66, 0.78];
      let wear = 0;
      for (const tc of trackCenters) {
        wear = Math.max(wear, 1 - smooth(0.015, 0.072, Math.abs(u - tc)));
      }
      wear *= 0.65 + 0.35 * macro;

      if (variant === 'road') {
        r = THREE.MathUtils.lerp(r, r * 0.79, wear);
        g = THREE.MathUtils.lerp(g, g * 0.79, wear);
        b = THREE.MathUtils.lerp(b, b * 0.81, wear);
        rough = THREE.MathUtils.lerp(rough, 0.73, wear);
        h *= 1 - wear * 0.15;

        if (sparkle > 0) {
          r += 22;
          g += 23;
          b += 26;
          rough -= 0.08;
        }

        // Subtle tar crack seal seams
        const crackNoise = fbm2D(u * 3.5 + 0.4, vPeriodic * 1.4 + 2.2, 3, seed + 401);
        const crack = smooth(0.493, 0.499, crackNoise) * (1 - smooth(0.499, 0.506, crackNoise));
        if (crack > 0.01) {
          r = THREE.MathUtils.lerp(r, 25, crack * 0.6);
          g = THREE.MathUtils.lerp(g, 27, crack * 0.6);
          b = THREE.MathUtils.lerp(b, 31, crack * 0.6);
          rough = THREE.MathUtils.lerp(rough, 0.58, crack * 0.6);
          ao -= crack * 0.2;
          h -= crack * 0.15;
        }

        const paintWear = 0.84 + 0.16 * smooth(0.2, 0.8, pebble);

        // Rumble shoulder indentations just outside white edge lines
        const rumbleDist = Math.min(Math.abs(u - 0.025), Math.abs(u - 0.975));
        if (rumbleDist < 0.014) {
          const groove = Math.sin(v * Math.PI * 36) > 0 ? 1 : 0;
          h -= groove * 0.32;
          ao -= groove * 0.16;
          r -= groove * 6;
          g -= groove * 6;
          b -= groove * 6;
        }

        // Outer crisp white solid shoulder lines
        const edgeDist = Math.min(Math.abs(u - 0.052), Math.abs(u - 0.948));
        const edgeMask = (1 - smooth(0.0085, 0.0125, edgeDist)) * paintWear;
        if (edgeMask > 0) {
          r = THREE.MathUtils.lerp(r, 228, edgeMask);
          g = THREE.MathUtils.lerp(g, 232, edgeMask);
          b = THREE.MathUtils.lerp(b, 236, edgeMask);
          rough = THREE.MathUtils.lerp(rough, 0.54, edgeMask);
          h += edgeMask * 0.05;
        }

        // Center divider
        if (dividerStyle === 'double_yellow') {
          const dLeft = Math.abs(u - 0.487);
          const dRight = Math.abs(u - 0.513);
          const yMask = Math.max(1 - smooth(0.006, 0.0095, dLeft), 1 - smooth(0.006, 0.0095, dRight)) * paintWear;
          if (yMask > 0) {
            r = THREE.MathUtils.lerp(r, 232, yMask);
            g = THREE.MathUtils.lerp(g, 182, yMask);
            b = THREE.MathUtils.lerp(b, 52, yMask);
            rough = THREE.MathUtils.lerp(rough, 0.53, yMask);
            h += yMask * 0.04;
          }
        } else {
          const cDist = Math.abs(u - 0.5);
          const dash = (v > 0.06 && v < 0.42) || (v > 0.56 && v < 0.92);
          const cMask = dash ? (1 - smooth(0.007, 0.011, cDist)) * paintWear : 0;
          if (cMask > 0) {
            r = THREE.MathUtils.lerp(r, 238, cMask);
            g = THREE.MathUtils.lerp(g, 192, cMask);
            b = THREE.MathUtils.lerp(b, 68, cMask);
            rough = THREE.MathUtils.lerp(rough, 0.53, cMask);
            h += cMask * 0.04;
          }
        }
      } else if (variant === 'skyway') {
        // Light sunlit polymer/concrete viaduct highway deck
        r = 66 + stoneDelta * 0.65;
        g = 73 + stoneDelta * 0.65;
        b = 84 + stoneDelta * 0.72;
        const tine = Math.sin(u * Math.PI * 224) * 0.5 + 0.5;
        h = mid * 0.25 + pebble * 0.25 + tine * 0.30;
        rough = 0.68 + (1 - tine) * 0.12 + (macro - 0.5) * 0.08;

        // Subtle transverse expansion joints
        const jointV = Math.min(v, 1 - v, Math.abs(v - 0.5));
        const joint = 1 - smooth(0.003, 0.0085, jointV);
        if (joint > 0) {
          r = THREE.MathUtils.lerp(r, 34, joint * 0.85);
          g = THREE.MathUtils.lerp(g, 38, joint * 0.85);
          b = THREE.MathUtils.lerp(b, 46, joint * 0.85);
          rough = THREE.MathUtils.lerp(rough, 0.38, joint);
          h -= joint * 0.55;
          ao -= joint * 0.45;
        }

        const edgeDist = Math.min(Math.abs(u - 0.048), Math.abs(u - 0.952));
        const edgeMask = 1 - smooth(0.009, 0.013, edgeDist);
        if (edgeMask > 0) {
          r = THREE.MathUtils.lerp(r, 236, edgeMask);
          g = THREE.MathUtils.lerp(g, 240, edgeMask);
          b = THREE.MathUtils.lerp(b, 248, edgeMask);
          rough = THREE.MathUtils.lerp(rough, 0.50, edgeMask);
        }
        const cDist = Math.abs(u - 0.5);
        const dash = (v > 0.08 && v < 0.38) || (v > 0.58 && v < 0.88);
        const cMask = dash ? 1 - smooth(0.0065, 0.010, cDist) : 0;
        if (cMask > 0) {
          r = THREE.MathUtils.lerp(r, 242, cMask);
          g = THREE.MathUtils.lerp(g, 246, cMask);
          b = THREE.MathUtils.lerp(b, 250, cMask);
          rough = THREE.MathUtils.lerp(rough, 0.48, cMask);
        }
      } else {
        // 'wet' specular coastal sea-spray sheen with mirror-smooth puddles
        const pNoise = fbm2D(u * 3.8 + 2.1, vPeriodic * 1.4 + vPeriodicC * 1.1 + 4.4, 4, seed + 601);
        const damp = smooth(0.30, 0.48, pNoise);
        const puddle = smooth(0.49, 0.62, pNoise);
        r = 28 + stoneDelta * 0.55;
        g = 33 + stoneDelta * 0.55;
        b = 41 + stoneDelta * 0.60;
        r = THREE.MathUtils.lerp(r, 18, puddle * 0.55);
        g = THREE.MathUtils.lerp(g, 23, puddle * 0.55);
        b = THREE.MathUtils.lerp(b, 30, puddle * 0.55);
        rough = THREE.MathUtils.lerp(0.56, 0.30, damp);
        rough = THREE.MathUtils.lerp(rough, 0.06 + fine * 0.03, puddle);
        h = THREE.MathUtils.lerp(h, 0.5, puddle * 0.92);
        ao = THREE.MathUtils.lerp(0.84, 0.96, puddle);
      }

      img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      img.data[idx + 3] = 255;

      const rv = Math.max(0, Math.min(255, Math.round(THREE.MathUtils.clamp(rough, 0.05, 0.98) * 255)));
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      const av = Math.max(0, Math.min(255, Math.round(THREE.MathUtils.clamp(ao, 0.3, 1.0) * 255)));
      aImg.data[idx] = av;
      aImg.data[idx + 1] = av;
      aImg.data[idx + 2] = av;
      aImg.data[idx + 3] = 255;
      heights[i] = h;
    }
  }

  ctx.putImageData(img, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  aCtx.putImageData(aImg, 0, 0);

  const mkTex = (c: HTMLCanvasElement, isSrgb: boolean) => {
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return trackTex(res, tex);
  };

  const normalMap = createNormalMapFromHeight(heights, size, variant === 'wet' ? 0.9 : 1.35);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.anisotropy = 8;

  return {
    map: mkTex(canvas, true),
    normalMap: trackTex(res, normalMap),
    roughnessMap: mkTex(rCanvas, false),
    aoMap: mkTex(aCanvas, false)
  };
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

/**
 * Neutral high-value micro-detail albedo texture (0.84..0.99 luminance) so tri-biome
 * terrain vertex colors stay crisp, sunlit, and true to natural stone/meadow hues
 * instead of being darkened into mud by dark ochre shoulder maps.
 */
function makeTerrainMicroDetailTexture(res: LocalResources): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    const vp = Math.sin(v * Math.PI * 2);
    const vc = Math.cos(v * Math.PI * 2);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const up = Math.sin(u * Math.PI * 2);
      const uc = Math.cos(u * Math.PI * 2);
      const macro = fbm2D(up * 1.4 + uc * 1.4 + 2.3, vp * 1.4 + vc * 1.4 + 4.1, 3, 6421);
      const grit = seededHash2D(x, y, 6449);
      const speck = seededHash2D(x >> 1, y >> 1, 6473);
      const val = THREE.MathUtils.clamp(
        228 + (macro - 0.5) * 28 + (speck - 0.5) * 18 + (grit - 0.5) * 14,
        186,
        252
      );
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(val);
      img.data[idx + 1] = Math.round(Math.min(255, val * 0.995));
      img.data[idx + 2] = Math.round(Math.max(175, val * 0.975));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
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

function generateSamples(trackId: TrackId): {
  samples: TrackSample[];
  totalLength: number;
  finishS: number;
  cfg: TrackLayoutConfig;
} {
  const cfg = TRACK_LAYOUTS[trackId];
  const { totalLength, finishS, tunnelRange, skywayRange, boostZones } = cfg;
  const step = SAMPLE_STEP;
  const count = Math.floor(totalLength / step);

  // First pass: integrate smooth XZ centerline and exact analytical Y elevation
  const positions: THREE.Vector3[] = [];
  const xCur = { x: 0, z: 0 };

  for (let i = 0; i <= count; i++) {
    const s = i * step;
    if (i > 0) {
      const sMid = s - step * 0.5;
      const yaw = cfg.headingFn(sMid);
      xCur.x += Math.sin(yaw) * step;
      xCur.z -= Math.cos(yaw) * step;
    }
    const y = evaluateElevation(cfg, trackId, s);
    positions.push(new THREE.Vector3(xCur.x, y, xCur.z));
  }

  // Second pass: smooth tangents from central difference
  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i <= count; i++) {
    const pPrev = positions[Math.max(0, i - 1)];
    const pNext = positions[Math.min(count, i + 1)];
    tangents.push(new THREE.Vector3().subVectors(pNext, pPrev).normalize());
  }

  // Third pass: signed horizontal curvature & gently smoothed highway banking
  const rawCurv = new Float32Array(count + 1);
  const tmpRight = new THREE.Vector3();
  const dTan = new THREE.Vector3();
  for (let i = 0; i <= count; i++) {
    const prev = tangents[Math.max(0, i - 1)];
    const next = tangents[Math.min(count, i + 1)];
    tmpRight.crossVectors(tangents[i], WORLD_UP).normalize();
    const span = Math.max(step, (Math.min(count, i + 1) - Math.max(0, i - 1)) * step);
    dTan.subVectors(next, prev);
    rawCurv[i] = THREE.MathUtils.clamp(dTan.dot(tmpRight) / span, -0.02, 0.02);
  }

  const samples: TrackSample[] = [];
  for (let i = 0; i <= count; i++) {
    const s = i * step;
    // Box-smoothed curvature over ±2 samples for silky bank angles & kerb placement
    let curvSum = 0;
    let curvCnt = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(count, i + 2); k++) {
      curvSum += rawCurv[k];
      curvCnt++;
    }
    const curvature = curvSum / Math.max(1, curvCnt);

    const inTunnel = s >= tunnelRange[0] && s <= tunnelRange[1];
    const isSkyway = s >= skywayRange[0] && s <= skywayRange[1];
    const surface: TrackSample['surface'] = isSkyway ? 'skyway' : 'asphalt';

    // Seamless smooth width transitions (16m mountain -> 17.5m bridge -> 18.5m finish promenade)
    let width = 16.0;
    if (isSkyway) {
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

    // Authentic subtle highway banking leaning into turns (zero at start, tunnel, finish)
    const bankEnv =
      envSmooth(s, 110, 220, tunnelRange[0] - 40, tunnelRange[0] + 10) +
      envSmooth(s, skywayRange[0] + 20, skywayRange[0] + 120, finishS - 290, finishS - 190);
    const bankAngle = THREE.MathUtils.clamp(curvature * 5.2, -0.082, 0.082) * Math.min(1, bankEnv);

    const tan = tangents[i];
    const flatRight = new THREE.Vector3().crossVectors(tan, WORLD_UP).normalize();
    const flatUp = new THREE.Vector3().crossVectors(flatRight, tan).normalize();
    const cosB = Math.cos(bankAngle);
    const sinB = Math.sin(bankAngle);
    // +bankAngle lifts outer left edge & tilts surface normal toward +right (into right turn)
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

  return { samples, totalLength, finishS, cfg };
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

function createTerrainHeightEvaluator(samples: TrackSample[], cfg: TrackLayoutConfig, trackId: TrackId) {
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

    // Open coastal sea along the entire viaduct crossing AND on the left coastal side downstream
    const skyStart = cfg.skywayRange[0];
    const skyEnd = cfg.skywayRange[1];
    const seaAlongViaduct = envSmooth(nearestS, skyStart - 90, skyStart + 60, skyEnd - 50, skyEnd + 110);
    const seaBesideCoast =
      THREE.MathUtils.smoothstep(nearestS, skyStart - 160, skyEnd + 80) *
      THREE.MathUtils.smoothstep(towardOcean, 36, 155);
    const seaBesideFinish =
      THREE.MathUtils.smoothstep(nearestS, cfg.finishS - 540, cfg.finishS - 180) *
      THREE.MathUtils.smoothstep(towardOcean, 48, 175);
    const coastMask = Math.max(seaAlongViaduct, seaBesideCoast, seaBesideFinish);

    const detailNoise = fbm2D(x * 0.015 + 7.2, z * 0.015 + 3.3, 3, 3371);

    // STRICT GUARANTEE: ZERO terrain vertex within 72m of ANY road point can ever exceed roadY - 2.8m!
    // (Exceeds Performance preset max quad diagonal ~62m, guaranteeing 0.00% terrain poke-through!)
    const SAFE_TRENCH_R = 72.0;
    let h = nearestY - 2.8;
    let gullyDepth = 0;

    if (nearestSkyway && roadDist < 190) {
      // Deep open ocean seabed under coastal viaduct bridge piers
      h = -22.0 - detailNoise * 5.0;
    } else if (roadDist <= SAFE_TRENCH_R) {
      h = nearestY - 2.8 - coastMask * 16.0;
    } else {
      const riseFactor = THREE.MathUtils.smoothstep(roadDist, SAFE_TRENCH_R, 232);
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
  castShadow = false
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
        uvs.push(u, smp.s * uvScaleV);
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
  receiveShadow = true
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

  for (const smp of samples) {
    if (filter(smp)) run.push(smp);
    else flush();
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
  material: THREE.Material
): THREE.Group {
  const group = new THREE.Group();
  const runGeos: THREE.BufferGeometry[] = [];
  const distSteps = [0.0, 4.5, 13.0, 28.0, 50.0, 76.0];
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
      if (run.length === 0 && i > 0 && samples[i - 1].surface === 'asphalt') run.push(samples[i - 1]);
      run.push(smp);
    } else if (run.length > 0) {
      if (smp.surface === 'asphalt') run.push(smp);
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
  castShadow = false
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

  for (const smp of samples) {
    if (filter(smp)) run.push(smp);
    else flush();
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
// Organic multi-crown pine tree geometry (NO primitive cones!) & stratified cliffs
// ---------------------------------------------------------------------------

/**
 * Rich asymmetric multi-branch Mediterranean/Alpine pine foliage crown composed of
 * 7 sculpted drooping lateral needle-bough clusters + irregular sunlit crown tuft,
 * with needle-depth vertex AO shading ready for backlit foliage SSS. Single draw call!
 */
function createPineCrownGeometry(res: LocalResources): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const clusters: Array<{
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
    rotY: number;
    tilt: number;
    shade: number;
    seed: number;
  }> = [
    // Lower wide drooping bough whorl
    { x: 1.55, y: 4.5, z: 0.35, rx: 3.15, ry: 1.32, rz: 2.65, rotY: 0.2, tilt: 0.14, shade: 0.72, seed: 11 },
    { x: -1.35, y: 4.8, z: 1.05, rx: 2.95, ry: 1.25, rz: 2.45, rotY: 2.2, tilt: 0.12, shade: 0.76, seed: 23 },
    { x: -0.25, y: 5.2, z: -1.55, rx: 3.0, ry: 1.28, rz: 2.55, rotY: 4.3, tilt: 0.15, shade: 0.74, seed: 37 },
    // Mid-crown asymmetric lateral boughs
    { x: 0.95, y: 7.4, z: -1.0, rx: 2.65, ry: 1.35, rz: 2.3, rotY: 1.0, tilt: 0.08, shade: 0.89, seed: 53 },
    { x: -1.05, y: 7.8, z: 0.65, rx: 2.5, ry: 1.32, rz: 2.15, rotY: 3.4, tilt: 0.09, shade: 0.92, seed: 67 },
    { x: 0.2, y: 8.6, z: 0.85, rx: 2.25, ry: 1.28, rz: 2.0, rotY: 5.1, tilt: 0.06, shade: 0.98, seed: 83 },
    // Sunlit asymmetric upper needle tuft
    { x: 0.12, y: 10.6, z: -0.1, rx: 2.05, ry: 1.85, rz: 1.9, rotY: 0.6, tilt: 0.03, shade: 1.09, seed: 97 }
  ];

  for (const cl of clusters) {
    const geo = new THREE.IcosahedronGeometry(1.0, 1);
    const pAttr = geo.attributes.position as THREE.BufferAttribute;
    const cols = new Float32Array(pAttr.count * 3);

    for (let i = 0; i < pAttr.count; i++) {
      let x = pAttr.getX(i);
      let y = pAttr.getY(i);
      let z = pAttr.getZ(i);

      // Organic scalloped bough tufts (zero smooth sphere or triangle cone!)
      const ang = Math.atan2(z, x);
      const lobe = 0.82 + 0.28 * Math.sin(ang * 5.0 + cl.seed) * (1.0 - Math.abs(y) * 0.65);
      const jitter = 0.88 + 0.26 * fbm2D(x * 1.9 + cl.seed, z * 1.9 + y * 1.3, 2, 4100 + cl.seed * 7);
      const droop = y < 0 ? Math.hypot(x, z) * -0.18 : 0;

      x *= cl.rx * lobe * jitter;
      y = (y * cl.ry + droop) * (y < -0.2 ? 0.72 : 1.0);
      z *= cl.rz * lobe * jitter;
      pAttr.setXYZ(i, x, y, z);

      // Inner-underside dark AO -> outer-top sunlit olive-emerald tip
      const radialNorm = THREE.MathUtils.clamp(Math.hypot(x / cl.rx, z / cl.rz), 0, 1.2);
      const topNorm = THREE.MathUtils.clamp((pAttr.getY(i) / cl.ry + 1) * 0.5, 0, 1);
      const ao = cl.shade * (0.56 + 0.34 * topNorm + 0.16 * radialNorm);
      cols[i * 3] = Math.min(1.12, ao * (0.88 + 0.12 * topNorm));
      cols[i * 3 + 1] = Math.min(1.18, ao * 1.05);
      cols[i * 3 + 2] = Math.min(1.0, ao * (0.82 - 0.08 * topNorm));
    }

    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    geo.rotateZ(cl.tilt);
    geo.rotateY(cl.rotY);
    geo.translate(cl.x, cl.y, cl.z);
    geo.computeVertexNormals();
    parts.push(geo);
  }

  const merged = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();
  return trackGeo(res, merged);
}

function createStratifiedCliffGeometry(res: LocalResources, seed: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const layers = [
    { rx: 1.0, rz: 0.88, h: 0.42, y: 0.16, twist: 0.0 },
    { rx: 0.82, rz: 0.70, h: 0.34, y: 0.47, twist: 0.24 },
    { rx: 0.60, rz: 0.52, h: 0.26, y: 0.72, twist: -0.18 }
  ];

  for (let l = 0; l < layers.length; l++) {
    const spec = layers[l];
    const cyl = new THREE.CylinderGeometry(spec.rx * 0.86, spec.rx, spec.h, 16, 2);
    const pAttr = cyl.attributes.position as THREE.BufferAttribute;
    const uvAttr = cyl.attributes.uv as THREE.BufferAttribute;

    for (let i = 0; i < pAttr.count; i++) {
      const x = pAttr.getX(i);
      const y = pAttr.getY(i);
      const z = pAttr.getZ(i);
      const ang = Math.atan2(z, x);
      const rad = Math.hypot(x, z);
      if (rad > 0.02) {
        const ledgeNoise = fbm2D(Math.cos(ang) * 1.9 + seed * 3.1, Math.sin(ang) * 1.9 + l * 1.7, 3, 5501 + seed * 17);
        const strataStep = Math.sin((y + spec.y) * 16.0) * 0.025;
        const scaleR = 0.82 + ledgeNoise * 0.30 + strataStep;
        pAttr.setXYZ(i, x * scaleR, y + (ledgeNoise - 0.5) * 0.04, z * (spec.rz / spec.rx) * scaleR);
      } else if (y > 0) {
        pAttr.setY(i, y + (seededHash2D(l, seed, 5623) - 0.5) * 0.04);
      }
      uvAttr.setXY(i, (ang / (Math.PI * 2) + 0.5) * 2.2, (y + spec.y) * 1.35);
    }

    cyl.rotateY(spec.twist + seed * 0.7);
    cyl.translate((seededHash2D(l, 1, 5711 + seed) - 0.5) * 0.06, spec.y, (seededHash2D(l, 2, 5717 + seed) - 0.5) * 0.06);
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
    const scale = 0.82 + n * 0.30;
    pAttr.setXYZ(i, x * scale, y * scale * 0.68, z * scale * 0.90);
  }
  geo.computeVertexNormals();
  return trackGeo(res, geo);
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

  batcher.addBox(depth + 2.2, 0.45, lengthZ + 2, concreteMat, new THREE.Vector3(0, 0.225, 0), basis, undefined, false, true);
  batcher.addBox(depth - 1.4, h1, lengthZ, concreteMat, new THREE.Vector3(0.9, 0.45 + h1 * 0.5, 0), basis, undefined, castShadow, true);

  const bayCount = Math.max(3, Math.floor(lengthZ / 10));
  const baySpacing = (lengthZ - 3) / bayCount;
  for (let i = 0; i < bayCount; i++) {
    const bz = -lengthZ * 0.5 + 1.5 + baySpacing * (i + 0.5);
    batcher.addBox(0.18, h1 - 0.9, baySpacing - 1.1, glassMat, new THREE.Vector3(-depth * 0.5 + 1.55, 0.45 + (h1 - 0.6) * 0.5, bz), basis);
    batcher.addBox(0.32, h1 - 0.6, 0.45, darkSteelMat, new THREE.Vector3(-depth * 0.5 + 1.5, 0.45 + h1 * 0.5, bz - baySpacing * 0.5), basis);
  }

  batcher.addBox(depth + 4.4, 0.55, lengthZ + 2.6, aluminumMat, new THREE.Vector3(-1.1, 0.45 + h1 + 0.275, 0), basis, undefined, castShadow, true);
  batcher.addBox(depth - 2.6, h2, lengthZ * 0.86, darkSteelMat, new THREE.Vector3(1.2, 0.45 + h1 + 0.55 + h2 * 0.5, 0), basis, undefined, castShadow, true);
  batcher.addBox(0.22, h2 - 0.7, lengthZ * 0.82, glassMat, new THREE.Vector3(-depth * 0.5 + 2.4, 0.45 + h1 + 0.55 + h2 * 0.5, 0), basis);
  batcher.addBox(depth + 2.8, 0.42, lengthZ * 0.94, aluminumMat, new THREE.Vector3(-0.4, 0.45 + h1 + 0.55 + h2 + 0.21, 0), basis, undefined, castShadow, true);
  batcher.addBox(0.18, 0.1, lengthZ + 0.4, soffitMat, new THREE.Vector3(-depth * 0.5 - 0.15, 0.45 + h1 - 0.02, 0), basis);

  const fasciaTex = makeBannerTexture(res, 'APEX HORIZON', '#0f172a', '#f8fafc', '#f97316');
  const fasciaMat = trackMat(res, new THREE.MeshStandardMaterial({ map: fasciaTex, roughness: 0.4, metalness: 0.2 }));
  const fascia = new THREE.Mesh(trackGeo(res, new THREE.PlaneGeometry(Math.min(18, lengthZ * 0.55), 1.45)), fasciaMat);
  const fLocal = new THREE.Matrix4().compose(
    new THREE.Vector3(-depth * 0.5 - 1.12, 0.45 + h1 + 0.275, 0),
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
  batcher.addBox(10.6, 0.36, lengthZ + 1.4, aluminumMat, new THREE.Vector3(0.7, 8.25, 0), basis, new THREE.Euler(0, 0, -0.11), castShadow, true);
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
    batcher.addBox(8.8, 0.45, 11.2, aluminumMat, new THREE.Vector3(-1.1, fy, 0), basis);
    batcher.addBox(0.24, 3.0, 10.2, glassMat, new THREE.Vector3(-5.0, fy + 1.75, 0), basis);
    for (const mz of [-4.6, 0, 4.6]) {
      batcher.addBox(0.42, 3.1, 0.45, darkSteelMat, new THREE.Vector3(-5.0, fy + 1.75, mz), basis);
    }
  }

  const labelTex = makeBannerTexture(res, 'RACE CONTROL', '#be185d', '#f8fafc', '#facc15');
  const labelMat = trackMat(res, new THREE.MeshStandardMaterial({ map: labelTex, roughness: 0.35 }));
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
 * Twin A-Frame cable-stayed coastal bridge pylons with diagonal brushed-steel fan cables!
 */
function queueBridgePylon(
  batcher: StaticBatcher,
  smp: TrackSample,
  concreteMat: THREE.Material,
  aluminumMat: THREE.Material,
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

  // Twin high overhead concrete cross-portals (clearance >= 14.5m above driving lanes!)
  batcher.addBox(legOutX * 2.05, 2.2, 2.6, concreteMat, new THREE.Vector3(0, kneeH + 2.0, 0), mat4, undefined, castShadow, true);
  batcher.addBox(deckHW * 1.48, 2.4, 2.8, concreteMat, new THREE.Vector3(0, pylonH - 4.2, 0), mat4, undefined, castShadow, true);
}

/**
 * Scenic Canyon Gallery / Half-Tunnel Overpass with mountain retaining wall,
 * spacious 9.0m ceiling slab, sunlit colonnade pillars facing the coast, and warm ceiling strips.
 */
function buildCanyonGallery(
  batcher: StaticBatcher,
  res: LocalResources,
  group: THREE.Group,
  samples: TrackSample[],
  cfg: TrackLayoutConfig,
  concreteMat: THREE.Material,
  darkSteelMat: THREE.Material,
  castShadow: boolean
): void {
  const [tStart, tEnd] = cfg.tunnelRange;
  const ceilingH = 9.0; // generous clearance well above chase camera!
  const wallSide: -1 | 1 = (cfg.coastSide * -1) as -1 | 1;
  const openSide: -1 | 1 = cfg.coastSide;

  const isInTunnel = (s: TrackSample) => s.s >= tStart && s.s <= tEnd;

  // Solid textured concrete ceiling slab spanning symmetrically from -(halfW+3.6) to +(halfW+3.6)
  group.add(
    buildProfileExtrusionRibbon(
      res,
      samples,
      isInTunnel,
      1,
      (s) => -s.width * 0.5, // zero reference at centerline!
      [
        [-11.8, ceilingH + 1.2],
        [11.8, ceilingH + 1.2],
        [11.8, ceilingH],
        [-11.8, ceilingH]
      ],
      concreteMat,
      0.08,
      castShadow
    )
  );

  // Solid mountain-side retaining wall
  const wallProfile: Array<[number, number]> = [
    [2.6, -0.5],
    [2.6, ceilingH + 0.2],
    [3.6, ceilingH + 0.2],
    [3.6, -0.5]
  ];
  group.add(buildProfileExtrusionRibbon(res, samples, isInTunnel, wallSide, () => 0.0, wallProfile, concreteMat, 0.08, castShadow));

  // Sunlit colonnade pillars along the ocean-facing edge + ceiling cross ribs
  const pillarSites = samples.filter((s, idx) => s.s >= tStart && s.s <= tEnd && idx % 3 === 0);
  if (pillarSites.length > 0) {
    const colGeo = trackGeo(res, new THREE.BoxGeometry(1.15, ceilingH + 0.2, 1.35));
    const ribGeo = trackGeo(res, new THREE.BoxGeometry(22.2, 0.72, 1.15));
    const lightGeo = trackGeo(res, new THREE.BoxGeometry(0.45, 0.14, 7.2));
    const lightMat = trackMat(res, new THREE.MeshStandardMaterial({
      color: 0xfff3c4,
      emissive: 0xffc864,
      emissiveIntensity: 1.45,
      roughness: 0.25
    }));

    const colsInst = new THREE.InstancedMesh(colGeo, concreteMat, pillarSites.length);
    const ribsInst = new THREE.InstancedMesh(ribGeo, concreteMat, pillarSites.length);
    const lightsInst = new THREE.InstancedMesh(lightGeo, lightMat, pillarSites.length);
    const dummy = new THREE.Object3D();
    const basis = new THREE.Matrix4();

    pillarSites.forEach((smp, i) => {
      basis.makeBasis(smp.right, smp.up, smp.tangent.clone().negate());
      dummy.quaternion.setFromRotationMatrix(basis);
      dummy.scale.set(1, 1, 1);

      dummy.position
        .copy(smp.pos)
        .addScaledVector(smp.right, openSide * (smp.width * 0.5 + 2.75))
        .addScaledVector(smp.up, ceilingH * 0.5);
      dummy.updateMatrix();
      colsInst.setMatrixAt(i, dummy.matrix);

      dummy.position.copy(smp.pos).addScaledVector(smp.up, ceilingH - 0.15);
      dummy.updateMatrix();
      ribsInst.setMatrixAt(i, dummy.matrix);

      dummy.position.copy(smp.pos).addScaledVector(smp.up, ceilingH - 0.52);
      dummy.updateMatrix();
      lightsInst.setMatrixAt(i, dummy.matrix);
    });

    colsInst.castShadow = castShadow;
    colsInst.receiveShadow = true;
    ribsInst.castShadow = castShadow;
    colsInst.instanceMatrix.needsUpdate = true;
    ribsInst.instanceMatrix.needsUpdate = true;
    lightsInst.instanceMatrix.needsUpdate = true;
    group.add(colsInst, ribsInst, lightsInst);
  }

  // Portal trim steel beams at gallery entry & exit
  for (const ps of [tStart, tEnd]) {
    const idx = Math.min(samples.length - 1, Math.round(ps / SAMPLE_STEP));
    const smp = samples[idx];
    const m = makeSampleMatrix(smp);
    batcher.addBox(smp.width + 7.2, 1.35, 1.6, darkSteelMat, new THREE.Vector3(0, ceilingH + 0.5, 0), m, undefined, castShadow, true);
  }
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

  const { samples, totalLength, finishS, cfg } = generateSamples(trackId);
  const castShadow = quality.shadowEnabled;
  const density = quality.roadsideDensity;
  const batcher = new StaticBatcher();

  // Smoothly interpolated sampleAt(s) returning a safe standalone TrackSample
  const sampleAt = (s: number): TrackSample => {
    const clamped = Math.max(0, Math.min(totalLength, s));
    const fIdx = clamped / SAMPLE_STEP;
    const i0 = Math.min(samples.length - 1, Math.floor(fIdx));
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const t = fIdx - i0;
    const a = samples[i0];
    const b = samples[i1];

    const pos = new THREE.Vector3().lerpVectors(a.pos, b.pos, t);
    const tangent = new THREE.Vector3().lerpVectors(a.tangent, b.tangent, t).normalize();
    const right = new THREE.Vector3().lerpVectors(a.right, b.right, t).normalize();
    const up = new THREE.Vector3().lerpVectors(a.up, b.up, t).normalize();

    return {
      s: clamped,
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
    jumpBoostY: 0,
    roadBumpY: 0,
    curvature: 0
  };

  const queryTrack = (s: number, d: number): ExtendedTrackFrameQuery => {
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
    const baseSurface = t < 0.5 ? a.surface : b.surface;
    const inTunnel = t < 0.5 ? a.inTunnel : b.inTunnel;

    const absD = Math.abs(d);
    const halfW = width * 0.5;
    let surface: SurfaceType = baseSurface;

    if (baseSurface === 'asphalt') {
      if (absD > halfW - 0.3) {
        surface = 'dirt';
      } else if (clamped >= cfg.wetRange[0] && clamped <= cfg.wetRange[1] && absD <= halfW) {
        surface = 'wet_asphalt';
      }
    }

    let roadBumpY = 0;
    if (baseSurface === 'asphalt') {
      roadBumpY = Math.sin(clamped * 0.42) * 0.006 + Math.sin(clamped * 1.15 + d * 0.7) * 0.004;
      const onKerb =
        !inTunnel &&
        Math.abs(curvature) > KERB_CURVATURE_THRESHOLD &&
        absD >= halfW - 0.42 &&
        absD <= halfW + 0.55;
      if (onKerb) {
        roadBumpY += Math.sin(clamped * 6.5) * 0.028;
      } else if (surface === 'dirt') {
        roadBumpY += Math.sin(clamped * 2.1 + d * 3.4) * 0.02 + Math.cos(clamped * 4.8) * 0.012;
      }
    } else if (baseSurface === 'skyway') {
      const joint = Math.abs(((clamped % 9) / 9) - 0.5);
      roadBumpY = joint > 0.47 ? -0.008 : 0;
    }

    _qResult.width = width;
    _qResult.shoulderWidth = shoulderWidth;
    _qResult.surface = surface;
    _qResult.isBoost = a.isBoost || b.isBoost;
    _qResult.isLoop = false;
    _qResult.inTunnel = inTunnel;
    _qResult.jumpBoostY = 0;
    _qResult.roadBumpY = roadBumpY;
    _qResult.curvature = curvature;
    return _qResult;
  };

  // Existing shared PBR textures from pbrMaterials.ts
  void getAsphaltTextures; // retained reference so existing import stays wired
  const dirtTex = getDirtShoulderTextures();
  const cliffTex = getCliffRockTextures(def.cliffColor);
  const brushedMetalTex = getBrushedMetalTextures();

  // Track-local high-resolution 512px highway textures & architectural maps
  const roadTex = makeHighwayAsphaltTextures(res, 'road', cfg.dividerStyle);
  const skywayTex = makeHighwayAsphaltTextures(res, 'skyway', cfg.dividerStyle);
  const wetTex = makeHighwayAsphaltTextures(res, 'wet', cfg.dividerStyle);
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

  // Calibrated PBR Materials (roughness: 1.0 wherever roughnessMap drives physical response)
  // Hook: Lead Architect can also attach pbrMaterials.applyDualScaleAsphalt to asphaltMat / skywayMat / wetMat
  const asphaltMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: roadTex.map,
    normalMap: roadTex.normalMap,
    normalScale: new THREE.Vector2(0.42, 0.42),
    roughnessMap: roadTex.roughnessMap,
    roughness: 1.0,
    aoMap: roadTex.aoMap,
    aoMapIntensity: 0.62,
    metalness: 0.02,
    envMapIntensity: 0.34,
    side: THREE.DoubleSide
  }));
  applyWorldDetailAsphalt(asphaltMat, false);

  const skywayMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: skywayTex.map,
    normalMap: skywayTex.normalMap,
    normalScale: new THREE.Vector2(0.40, 0.40),
    roughnessMap: skywayTex.roughnessMap,
    roughness: 1.0,
    aoMap: skywayTex.aoMap,
    aoMapIntensity: 0.65,
    metalness: 0.05,
    envMapIntensity: 0.45,
    side: THREE.DoubleSide
  }));
  applyWorldDetailAsphalt(skywayMat, false);

  // Smooth vertex-alpha wet sea-spray overlay material (zero hard rectangular edge cutoff!)
  const wetMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: wetTex.map,
    normalMap: wetTex.normalMap,
    normalScale: new THREE.Vector2(0.28, 0.28),
    roughnessMap: wetTex.roughnessMap,
    roughness: 1.0,
    aoMap: wetTex.aoMap,
    aoMapIntensity: 0.72,
    metalness: 0.16,
    envMapIntensity: 1.65,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1
  }));
  applyWorldDetailAsphalt(wetMat, true);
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

  const dirtMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: dirtTex.map,
    normalMap: dirtTex.normalMap,
    normalScale: new THREE.Vector2(0.50, 0.50),
    roughnessMap: dirtTex.roughnessMap,
    roughness: 1.0,
    aoMap: dirtTex.aoMap,
    aoMapIntensity: 0.65,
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
    metalness: 0.86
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

  const glassMat = trackMat(res, new THREE.MeshPhysicalMaterial({
    color: 0x162435,
    metalness: 0.15,
    roughness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    reflectivity: 1.0
  }));

  const soffitMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: 0xffedd5,
    emissive: 0xfdba74,
    emissiveIntensity: 0.95,
    roughness: 0.4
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

  // 1) Continuous Crowned PBR Roadways (seamless boundary overlap = ZERO holes!)
  group.add(buildCrownedRoadRibbon(res, samples, (s) => s.surface === 'asphalt', asphaltMat, 0, 1.0, 0.058));
  group.add(buildCrownedRoadRibbon(res, samples, (s) => s.surface === 'skyway', skywayMat, 0, 1.0, 0.05));

  // Wet coastal sea-spray specular sheen with smooth fade-in / fade-out
  const wetMesh = buildWetOverlayRibbon(res, samples, cfg.wetRange[0], cfg.wetRange[1], cfg.wetVisualFade, wetMat);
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

  // 2) Dirt/Gravel Shoulders on ground asphalt (and narrow raised gallery walkways inside tunnel)
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) =>
        buildOffsetRibbon(
          res,
          samples,
          (s) => s.surface === 'asphalt' && !s.inTunnel,
          side as -1 | 1,
          -0.18,
          () => SHOULDER_WIDTH_ROAD,
          -0.028,
          -0.16,
          dirtMat,
          1.15,
          0.13
        )
      ),
      dirtMat,
      true,
      false
    )
  );
  // Raised concrete curb walkway inside tunnel gallery
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) =>
        buildOffsetRibbon(
          res,
          samples,
          (s) => s.inTunnel,
          side as -1 | 1,
          -0.05,
          () => 2.75,
          0.18,
          0.22,
          concreteMat,
          1.0,
          0.12
        )
      ),
      concreteMat,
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

  // 5) W-Beam Steel Guardrails + I-Beam Posts & Bridge Concrete Jersey Parapets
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
  const parapetRailProfile: Array<[number, number]> = [
    [0.32, 1.24],
    [0.44, 1.24],
    [0.44, 1.34],
    [0.32, 1.34]
  ];

  const isGroundAsphalt = (s: TrackSample) => s.surface === 'asphalt' && !s.inTunnel;
  const isSkyway = (s: TrackSample) => s.surface === 'skyway';

  // Guardrail aligned strictly outside vehiclePhysics maxHalfW allowance!
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) => buildProfileExtrusionRibbon(res, samples, isGroundAsphalt, side as -1 | 1, () => 3.25, wBeamProfile, guardrailMat, 0.28, castShadow)),
      guardrailMat,
      true,
      castShadow
    )
  );
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) => buildProfileExtrusionRibbon(res, samples, isSkyway, side as -1 | 1, () => 0.08, jerseyProfile, concreteMat, 0.08, castShadow)),
      concreteMat,
      true,
      castShadow
    )
  );
  group.add(
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) => buildProfileExtrusionRibbon(res, samples, isSkyway, side as -1 | 1, () => 0.08, parapetRailProfile, aluminumMat, 0.12, false)),
      aluminumMat,
      true,
      false
    )
  );

  // Instanced galvanized steel guardrail posts along ground shoulders
  const postSampleStep = density < 0.7 ? 12 : 8;
  const guardrailPosts: Array<{ smp: TrackSample; side: -1 | 1 }> = [];
  for (let s = 0; s < totalLength; s += postSampleStep) {
    const smp = sampleAt(s);
    if (smp.surface === 'asphalt' && !smp.inTunnel) {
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

  // 7) Tightly Fitted Erosion-Sculpted Terrain + Seamless Embankment Skirts + Subdivided Wave Ocean
  const { evaluate: evalTerrain, bounds } = createTerrainHeightEvaluator(samples, cfg, trackId);
  const segX = density < 0.7 ? 76 : 128;
  const segZ = density < 0.7 ? 104 : 168;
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

  // Compute vertex normals FIRST so tri-biome shading uses true surface slope (ny = normal.y)!
  terrainGeo.computeVertexNormals();
  const normAttr = terrainGeo.attributes.normal as THREE.BufferAttribute;

  const grassCol = new THREE.Color(def.terrainColor);
  const cliffCol = new THREE.Color(def.cliffColor).multiplyScalar(0.96);
  const graniteBias =
    trackId === 'sierra_canyon'
      ? new THREE.Color(0x887f74)
      : trackId === 'pacific_horizon'
        ? new THREE.Color(0x7e7a72)
        : cliffCol;
  const cliffRockCol = cliffCol.clone().lerp(graniteBias, trackId === 'red_rock_volcano' ? 0.15 : 0.45);
  const dryCol = new THREE.Color(def.terrainColor).lerp(new THREE.Color(0xb29164), 0.56);
  const screeCol = dryCol.clone().lerp(cliffRockCol, 0.46);
  const peakCol = new THREE.Color(
    trackId === 'red_rock_volcano' ? 0xdac2a3 : trackId === 'pacific_horizon' ? 0xd3d4cc : 0xd9d4c7
  );
  const sandCol = new THREE.Color(0xd7c29c);
  const wetTideCol = new THREE.Color(0x4d4b46);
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

    // Base valley floor: natural pine meadow & dry ochre verge variation
    const macroPatch = fbm2D(xWorld * 0.011, zWorld * 0.011, 3, 2207);
    tempCol.copy(grassCol).lerp(dryCol, macroPatch * 0.48);
    if (roadDist < 98) {
      const vergeBlend = 1.0 - THREE.MathUtils.smoothstep(roadDist, 64, 98);
      tempCol.lerp(dryCol, vergeBlend * 0.72);
    }

    // Moderate talus scree slopes (0.72 <= ny < 0.86) -> rocky scree & dry alpine scrub
    const talusBlend = 1.0 - THREE.MathUtils.smoothstep(ny, 0.72, 0.87);
    if (talusBlend > 0.001) {
      tempCol.lerp(screeCol, talusBlend * 0.92);
    }

    // Steep rock faces (ny < 0.72) -> weathered granite/terracotta canyon cliff rock with strata bands
    const cliffBlend = 1.0 - THREE.MathUtils.smoothstep(ny, 0.56, 0.75);
    if (cliffBlend > 0.001) {
      const strataNoise = fbm2D(xWorld * 0.007 + 2.4, zWorld * 0.007 + 5.1, 2, 5113);
      const strataBand = 0.84 + 0.24 * (0.5 + 0.5 * Math.sin(h * 0.27 + strataNoise * 3.8));
      strataCol.copy(cliffRockCol).multiplyScalar(strataBand);
      tempCol.lerp(strataCol, cliffBlend);
    }

    // High peaks (h > 58m) -> sunlit pale limestone / alpine ridge crest
    if (h > 46) {
      const altBlend = THREE.MathUtils.smoothstep(h, 48, 92) * THREE.MathUtils.smoothstep(ny, 0.34, 0.74);
      tempCol.lerp(peakCol, altBlend * 0.82);
    }

    // Subtle cool shadow AO inside deep hydraulic erosion gullies
    if (gully > 0.05 && h > -2) {
      tempCol.multiplyScalar(1.0 - gully * 0.14);
    }

    // Coastal shelves (coastMask > 0.25 && h < -2m) -> sunlit beach sand & dark wet tide stone
    if (coastMask > 0.25 && h < -2.0) {
      const sandBlend =
        THREE.MathUtils.smoothstep(coastMask, 0.25, 0.55) *
        (1.0 - THREE.MathUtils.smoothstep(h, -4.2, -2.0));
      const wetBlend = 1.0 - THREE.MathUtils.smoothstep(h, -11.8, -8.8);
      strataCol.copy(sandCol).lerp(wetTideCol, wetBlend * 0.88);
      tempCol.lerp(strataCol, sandBlend);
    }

    tColors[i * 3] = THREE.MathUtils.clamp(tempCol.r, 0, 1);
    tColors[i * 3 + 1] = THREE.MathUtils.clamp(tempCol.g, 0, 1);
    tColors[i * 3 + 2] = THREE.MathUtils.clamp(tempCol.b, 0, 1);
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(tColors, 3));

  const terrainDetailTex = makeTerrainMicroDetailTexture(res);
  const groundMat = trackMat(res, new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: terrainDetailTex,
    normalMap: dirtTex.normalMap,
    normalScale: new THREE.Vector2(0.82, 0.82),
    roughnessMap: dirtTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.02
  }));
  // Subtle world-space geological strata & anti-tiling breakup
  groundMat.customProgramCacheKey = () => `apexTerrainStrata_${trackId}`;
  groundMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vApexTerrWP;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vApexTerrWP = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vApexTerrWP;
        float _apxTH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
        float _apxTN(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(_apxTH(i), _apxTH(i + vec2(1.0, 0.0)), f.x),
                     mix(_apxTH(i + vec2(0.0, 1.0)), _apxTH(i + vec2(1.0, 1.0)), f.x), f.y);
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float _tMac = _apxTN(vApexTerrWP.xz * 0.009 + 3.1);
        float _tMid = _apxTN(vApexTerrWP.xz * 0.048 - 1.7);
        float _tStrata = sin(vApexTerrWP.y * 0.42 + _tMac * 5.2) * 0.5 + 0.5;
        float _tAltMask = smoothstep(8.0, 38.0, vApexTerrWP.y);
        float _tTone = 0.90 + _tMac * 0.14 + (_tMid - 0.5) * 0.08 + (_tStrata - 0.5) * 0.09 * _tAltMask;
        diffuseColor.rgb *= _tTone;`
      );
  };
  applyVolumetricHaze(groundMat, quality.volumetricFog, def.fogColor, SUN_DIR_DEFAULT);

  const terrain = new THREE.Mesh(terrainGeo, groundMat);
  terrain.position.set(bounds.centerX, 0, bounds.centerZ);
  terrain.receiveShadow = true;
  group.add(terrain);

  // Seamless sculpted earth/gravel embankment skirts connecting road shoulders to terrain!
  const embankmentGroups: THREE.Group[] = [
    mergeRibbonGroups(
      res,
      [-1, 1].map((side) => buildEmbankmentRibbon(res, samples, side as -1 | 1, evalTerrain, grassCol, dryCol, cliffRockCol, groundMat)),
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
  const oceanSeg = density < 0.7 ? 24 : 88;
  const oceanW = Math.max(5400, bounds.sizeX + 3200);
  const oceanD = Math.max(6200, bounds.sizeZ + 3000);
  const oceanGeo = trackGeo(res, new THREE.PlaneGeometry(oceanW, oceanD, oceanSeg, oceanSeg));
  oceanGeo.rotateX(-Math.PI / 2);
  const ocean = new THREE.Mesh(oceanGeo, oceanHandle.material);
  ocean.position.set(bounds.centerX - 300, OCEAN_LEVEL_Y, bounds.centerZ);
  group.add(ocean);

  // 8) Monumental Coastal Viaduct Piers + Twin Cable-Stayed A-Frame Bridge Pylons
  const [skyStart, skyEnd] = cfg.skywayRange;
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

  // Twin Cable-Stayed A-Frame Pylons spanning the coastal viaduct!
  const skyLen = skyEnd - skyStart;
  queueBridgePylon(batcher, sampleAt(skyStart + skyLen * 0.33), concreteMat, aluminumMat, sampleAt, castShadow);
  queueBridgePylon(batcher, sampleAt(skyStart + skyLen * 0.67), concreteMat, aluminumMat, sampleAt, castShadow);

  // Scenic Canyon Gallery / Half-Tunnel Overpass
  buildCanyonGallery(batcher, res, group, samples, cfg, concreteMat, darkSteelMat, castShadow);

  // 9) Batched Overhead Gantries, Start Paddock & Finish Timing Tower / Grandstands
  queueGantry(batcher, res, group, sampleAt(cfg.tunnelRange[0] - 18), cfg.tunnelLabel, '#0f172a', 0xf59e0b, aluminumMat, darkSteelMat, castShadow);
  queueGantry(batcher, res, group, sampleAt(skyStart + 16), cfg.viaductLabel, '#0369a1', 0x22d3ee, aluminumMat, darkSteelMat, castShadow);
  queueGantry(batcher, res, group, sampleAt(cfg.wetRange[0] - 18), cfg.wetLabel, '#0f172a', 0x38bdf8, aluminumMat, darkSteelMat, castShadow);
  const finishSample = sampleAt(finishS);
  queueGantry(batcher, res, group, finishSample, 'FINISH', '#be185d', 0xf472b6, aluminumMat, darkSteelMat, castShadow);

  // World Event Landmarks (GDD Part 3.5): Speed Trap Radar Gate & Drift Zone Arches
  const worldEvents: WorldEventsSpec = {
    speedTrapS: 980,
    speedTrapTargetKmh: trackId === 'red_rock_volcano' ? 225 : trackId === 'pacific_horizon' ? 215 : 210,
    driftZoneStartS: trackId === 'pacific_horizon' ? 1140 : 1380,
    driftZoneEndS: trackId === 'red_rock_volcano' ? 1816 : trackId === 'pacific_horizon' ? 1580 : 1780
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
  queuePitPavilion(batcher, res, group, startPaddockSmp, 1, startPaddockSmp.width * 0.5 + 11.8, 54, concreteMat, darkSteelMat, aluminumMat, glassMat, soffitMat, castShadow);
  queueGrandstand(batcher, startPaddockSmp, -1, startPaddockSmp.width * 0.5 + 10.2, 48, concreteMat, darkSteelMat, aluminumMat, seatMats, castShadow);

  const finTowerSmp = sampleAt(finishS + 26);
  queueTimingTower(batcher, res, group, finTowerSmp, 1, finTowerSmp.width * 0.5 + 11.5, concreteMat, darkSteelMat, aluminumMat, glassMat, castShadow);
  queueGrandstand(batcher, sampleAt(finishS + 18), -1, finTowerSmp.width * 0.5 + 10.6, 52, concreteMat, darkSteelMat, aluminumMat, seatMats, castShadow);

  // 10) Street Lamps along start paddock, coastal viaduct & finish promenade
  const lampSites: Array<{ smp: TrackSample; side: -1 | 1 }> = [];
  for (let s = 10; s <= 118; s += 26) {
    const smp = sampleAt(s);
    if (s < 14 || s > 74) lampSites.push({ smp, side: 1 });
    lampSites.push({ smp, side: -1 });
  }
  for (let s = skyStart + 60; s <= skyEnd - 60; s += 68) {
    const smp = sampleAt(s);
    lampSites.push({ smp, side: -1 }, { smp, side: 1 });
  }
  for (let s = finishS - 180; s <= totalLength - 60; s += 28) {
    const smp = sampleAt(s);
    if (s < finishS - 12 || s > finishS + 58) lampSites.push({ smp, side: 1 });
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

  // 12) Stratified Layered Canyon Cliffs & Roadside Boulders (STRICT road clearance!)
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
  const cliffCountTotal = Math.round(145 * density);
  const cliffInstA = new THREE.InstancedMesh(cliffGeoA, cliffMat, Math.max(1, Math.ceil(cliffCountTotal * 0.55)));
  const cliffInstB = new THREE.InstancedMesh(cliffGeoB, cliffMat, Math.max(1, cliffCountTotal - Math.ceil(cliffCountTotal * 0.55)));
  const dummy = new THREE.Object3D();

  let placedA = 0;
  let placedB = 0;
  for (let i = 0; i < cliffCountTotal * 2 && placedA + placedB < cliffCountTotal; i++) {
    const r1 = seededHash2D(i, 1, 7703);
    const r2 = seededHash2D(i, 2, 7717);
    const r3 = seededHash2D(i, 3, 7723);
    const onCoast = i % 5 === 0;
    const sPos = onCoast
      ? skyEnd + 20 + r1 * (totalLength - skyEnd - 120)
      : 90 + r1 * (cfg.tunnelRange[1] - 40);
    const smp = sampleAt(sPos);
    let side: -1 | 1 = i % 2 === 0 ? 1 : -1;
    // Keep open ocean sightline clear beside tunnel gallery & coastal finish
    if (smp.inTunnel && side === cfg.coastSide) side = (side * -1) as -1 | 1;
    if (sPos > skyEnd && side === cfg.coastSide && r3 < 0.72) continue;

    const minDist = smp.width * 0.5 + smp.shoulderWidth + (sPos < 105 || Math.abs(sPos - finishS) < 80 ? 44 : 26);
    const dist = minDist + r2 * 82;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const { h: terrY, roadDist } = evalTerrain(p.x, p.z);
    if (roadDist < smp.width * 0.5 + smp.shoulderWidth + 18) continue;
    if (terrY < OCEAN_LEVEL_Y - 1.0 && side === cfg.coastSide) continue;

    dummy.position.set(p.x, Math.max(terrY - 5, smp.pos.y - 7), p.z);
    dummy.scale.set(17 + r2 * 26, 20 + r3 * 36, 16 + r1 * 24);
    dummy.rotation.set(0, r2 * Math.PI * 2, 0);
    dummy.updateMatrix();

    if (placedA < cliffInstA.count) {
      cliffInstA.setMatrixAt(placedA++, dummy.matrix);
    } else if (placedB < cliffInstB.count) {
      cliffInstB.setMatrixAt(placedB++, dummy.matrix);
    }
  }
  cliffInstA.count = placedA;
  cliffInstB.count = placedB;
  cliffInstA.receiveShadow = true;
  cliffInstB.receiveShadow = true;
  cliffInstA.instanceMatrix.needsUpdate = true;
  cliffInstB.instanceMatrix.needsUpdate = true;
  group.add(cliffInstA, cliffInstB);

  // Roadside boulders strictly outside road + shoulder + 10m!
  const boulderGeo = createBoulderGeometry(res);
  const boulderCount = Math.round(96 * density);
  const boulderInst = new THREE.InstancedMesh(boulderGeo, cliffMat, Math.max(1, boulderCount));
  let placedBoulders = 0;
  for (let i = 0; i < boulderCount * 2 && placedBoulders < boulderCount; i++) {
    const r1 = seededHash2D(i, 1, 7841);
    const r2 = seededHash2D(i, 2, 7853);
    const r3 = seededHash2D(i, 3, 7867);
    const sPos = i % 4 === 0
      ? skyEnd + 40 + r1 * (totalLength - skyEnd - 100)
      : 100 + r1 * (cfg.tunnelRange[0] - 120);
    const smp = sampleAt(sPos);
    const side = i % 2 === 0 ? 1 : -1;
    const dist = smp.width * 0.5 + smp.shoulderWidth + 10.5 + r2 * 12;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const { roadDist } = evalTerrain(p.x, p.z);
    if (roadDist < smp.width * 0.5 + smp.shoulderWidth + 10.0) continue;
    const sc = 0.9 + r3 * 2.1;
    dummy.position.set(p.x, p.y - 0.15 + sc * 0.18, p.z);
    dummy.scale.set(sc * (0.9 + r1 * 0.45), sc * 0.72, sc * (0.85 + r2 * 0.45));
    dummy.rotation.set(r1 * 0.35, r2 * Math.PI * 2, r3 * 0.35);
    dummy.updateMatrix();
    boulderInst.setMatrixAt(placedBoulders++, dummy.matrix);
  }
  boulderInst.count = placedBoulders;
  boulderInst.receiveShadow = true;
  boulderInst.instanceMatrix.needsUpdate = true;
  group.add(boulderInst);

  // 13) Organic Multi-Crown Pine Forest with Backlit Foliage SSS
  const trunkGeo = trackGeo(res, new THREE.CylinderGeometry(0.28, 0.72, 6.2, 7));
  const trunkMat = trackMat(res, new THREE.MeshStandardMaterial({
    map: barkTex,
    roughness: 0.94,
    metalness: 0.01
  }));
  const crownGeo = createPineCrownGeometry(res);
  const leavesMat = trackMat(res, new THREE.MeshStandardMaterial({
    color: cfg.treeTint,
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.02
  }));
  applyFoliageSSS(leavesMat, quality.foliageSSS, cfg.treeSSS);
  applyVolumetricHaze(leavesMat, quality.volumetricFog, def.fogColor, SUN_DIR_DEFAULT);

  const treeCount = Math.round(440 * density);
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, Math.max(1, treeCount));
  const leaves = new THREE.InstancedMesh(crownGeo, leavesMat, Math.max(1, treeCount));

  let placedTrees = 0;
  for (let i = 0; i < treeCount * 2.4 && placedTrees < treeCount; i++) {
    const r1 = seededHash2D(i, 1, 8009);
    const r2 = seededHash2D(i, 2, 8011);
    const r3 = seededHash2D(i, 3, 8017);
    const onCoast = placedTrees > treeCount * 0.70;
    const sPos = onCoast
      ? skyEnd + 20 + r1 * (totalLength - skyEnd - 80)
      : 92 + r1 * (cfg.tunnelRange[0] - 110);
    const smp = sampleAt(sPos);
    const side: -1 | 1 = i % 2 === 0 ? 1 : -1;
    const minDist = smp.width * 0.5 + smp.shoulderWidth + (sPos < 110 || Math.abs(sPos - finishS) < 75 ? 24 : 10.2);
    const dist = minDist + r2 * 64;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const { h: terrY, roadDist } = evalTerrain(p.x, p.z);
    if (roadDist < smp.width * 0.5 + smp.shoulderWidth + 8.5) continue;
    if (terrY < OCEAN_LEVEL_Y + 2.2) continue;

    const sc = 0.72 + r3 * 0.92;
    const yBase = Math.max(terrY - 0.5, smp.pos.y - 6.0);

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
    { mat: guardrailMat, normalMap: guardrailMat.normalMap, roughnessMap: guardrailMat.roughnessMap, aoMap: guardrailMat.aoMap, roughness: guardrailMat.roughness, fallbackRough: 0.52 },
    { mat: aluminumMat, normalMap: aluminumMat.normalMap, roughnessMap: aluminumMat.roughnessMap, aoMap: aluminumMat.aoMap, roughness: aluminumMat.roughness, fallbackRough: 0.45 }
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
      cliffInstA.getMatrixAt(i, tmpM);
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
    cliffInstA.visible = showEroded;
    cliffInstB.visible = showEroded;
    boulderInst.visible = showEroded;
    trunks.visible = showEroded;
    leaves.visible = showEroded;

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
