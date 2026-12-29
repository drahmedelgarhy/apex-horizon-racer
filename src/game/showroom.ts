import * as THREE from 'three';
import { buildCarMesh, type BuiltCarRig } from './carMesh';
import type { CarBuild } from './catalog';
import {
  applyFoliageSSS,
  applyVolumetricHaze,
  configureRendererColor,
  configureSunShadow,
  createCausticOceanMaterial,
  createDaytimeEnvMap,
  createNormalMapFromHeight,
  createPostPipeline,
  fbm2D,
  getBrushedMetalTextures,
  getCarbonTextures,
  getRealWorldTextures,
  seededHash2D,
  setupAtmosphere,
  type AtmosphereHandle,
  type CausticOceanHandle,
  type PostPipelineHandle
} from './pbrMaterials';
import {
  detectDefaultQuality,
  getQualityConfig,
  PerformanceMonitor,
  type QualityConfig
} from './quality';

export type ShowcaseCameraPreset = 'overview' | 'front' | 'rear' | 'wheel' | 'side';

type MaybeDisposableCarRig = BuiltCarRig & { dispose?: () => void };

interface CameraPresetSpec {
  azimuth: number;
  pitch: number;
  distance: number;
  target: THREE.Vector3;
  autoOrbit: boolean;
}

export type ShowroomTimeOfDay = 'sunrise' | 'day' | 'sunset' | 'night';

interface ShowroomLightingSpec {
  skyTop: number;
  skyHorizon: number;
  fogColor: number;
  groundColor: number;
  sunColor: number;
  sunIntensity: number;
  sunPos: THREE.Vector3;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  bayFillColor: number;
  bayFillIntensity: number;
  sssHex: number;
  bayLightEmissive: number;
}

const WATER_COLOR = 0x1576a1;
const TOD_LIGHTING: Record<ShowroomTimeOfDay, ShowroomLightingSpec> = {
  sunrise: {
    skyTop: 0x3b6cb5,
    skyHorizon: 0xf7b98f,
    fogColor: 0xe6c3a8,
    groundColor: 0x625750,
    sunColor: 0xffd09c,
    sunIntensity: 2.45,
    sunPos: new THREE.Vector3(-42, 11.5, -34),
    hemiSky: 0xffd8bc,
    hemiGround: 0x4f565c,
    hemiIntensity: 0.78,
    bayFillColor: 0x8bb6e3,
    bayFillIntensity: 0.52,
    sssHex: 0xffc878,
    bayLightEmissive: 1.55
  },
  day: {
    skyTop: 0x1e66b8,
    skyHorizon: 0xcbe4fa,
    fogColor: 0xb7d4ee,
    groundColor: 0x5c6158,
    sunColor: 0xfff1d8,
    sunIntensity: 3.15,
    sunPos: new THREE.Vector3(28, 22, -20),
    hemiSky: 0xc4e2ff,
    hemiGround: 0x625d52,
    hemiIntensity: 0.72,
    bayFillColor: 0x9ecbf2,
    bayFillIntensity: 0.44,
    sssHex: 0xb8e06c,
    bayLightEmissive: 1.35
  },
  sunset: {
    skyTop: 0x2c407e,
    skyHorizon: 0xf5915b,
    fogColor: 0xd48e76,
    groundColor: 0x4e4245,
    sunColor: 0xffa66b,
    sunIntensity: 2.65,
    sunPos: new THREE.Vector3(44, 8.5, -32),
    hemiSky: 0xf2b594,
    hemiGround: 0x3b4252,
    hemiIntensity: 0.68,
    bayFillColor: 0x6d90c8,
    bayFillIntensity: 0.55,
    sssHex: 0xffae66,
    bayLightEmissive: 1.75
  },
  night: {
    skyTop: 0x050a16,
    skyHorizon: 0x12223f,
    fogColor: 0x0d172c,
    groundColor: 0x1d2330,
    sunColor: 0xa6c4f5,
    sunIntensity: 1.12,
    sunPos: new THREE.Vector3(-24, 18, -28),
    hemiSky: 0x355084,
    hemiGround: 0x141a28,
    hemiIntensity: 0.62,
    bayFillColor: 0xffe4c2,
    bayFillIntensity: 1.18,
    sssHex: 0x3f5e6e,
    bayLightEmissive: 2.45
  }
};
const FOG_COLOR = TOD_LIGHTING.day.fogColor;
const SUN_DIR = TOD_LIGHTING.day.sunPos.clone().normalize();

interface LocalResources {
  textures: THREE.Texture[];
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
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

function scalePlaneUVs(geo: THREE.BufferGeometry, su: number, sv: number): void {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  }
  uv.needsUpdate = true;
}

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
    if (ni.attributes.uv) uv.set(ni.attributes.uv.array as Float32Array, offset * 2);
    if (col) {
      if (ni.attributes.color) col.set(ni.attributes.color.array as Float32Array, offset * 3);
      else col.fill(1, offset * 3, (offset + count) * 3);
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

function createConcreteTexture(res: LocalResources): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const rc = document.createElement('canvas');
  rc.width = size;
  rc.height = size;
  const rctx = rc.getContext('2d')!;

  const img = ctx.createImageData(size, size);
  const rimg = rctx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const n = fbm2D(u * 6, v * 6, 4, 2131);
      const fine = seededHash2D(x, y, 2143);
      const seam = u < 0.01 || v < 0.01 || Math.abs(u - 0.5) < 0.008 ? 1 : 0;
      const base = 186 + (n - 0.5) * 24 + (fine - 0.5) * 10 - seam * 38;
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.min(235, Math.max(80, base));
      img.data[idx + 1] = Math.min(235, Math.max(80, base + 1));
      img.data[idx + 2] = Math.min(236, Math.max(84, base + 3));
      img.data[idx + 3] = 255;

      heights[y * size + x] = 0.5 + n * 0.35 + fine * 0.15 - seam * 0.7;
      const rough = Math.round(Math.min(255, Math.max(150, (0.72 + (1 - n) * 0.14 + seam * 0.14) * 255)));
      rimg.data[idx] = rough;
      rimg.data[idx + 1] = rough;
      rimg.data[idx + 2] = rough;
      rimg.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rctx.putImageData(rimg, 0, 0);

  const map = new THREE.CanvasTexture(c);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const normalMap = createNormalMapFromHeight(heights, size, 1.9);
  const roughnessMap = new THREE.CanvasTexture(rc);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.colorSpace = THREE.NoColorSpace;

  return {
    map: trackTex(res, map),
    normalMap: trackTex(res, normalMap),
    roughnessMap: trackTex(res, roughnessMap)
  };
}

function createBayMarkingsTexture(res: LocalResources): THREE.CanvasTexture {
  const w = 1024;
  const h = 1024;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  // Subtle radial tire-scrub & paddock wear tracks under display spot
  const trackGrad = ctx.createLinearGradient(0, 0, 0, h);
  trackGrad.addColorStop(0, 'rgba(12,14,18,0.0)');
  trackGrad.addColorStop(0.25, 'rgba(12,14,18,0.22)');
  trackGrad.addColorStop(0.75, 'rgba(12,14,18,0.20)');
  trackGrad.addColorStop(1, 'rgba(12,14,18,0.0)');
  ctx.fillStyle = trackGrad;
  ctx.fillRect(365, 40, 62, h - 80);
  ctx.fillRect(597, 40, 62, h - 80);

  // Clean architectural motorsport bay rectangle
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.72)';
  ctx.lineWidth = 8;
  ctx.strokeRect(218, 128, 588, 768);

  // Crisp subtle corner L-accents in brushed champagne-gold
  ctx.strokeStyle = 'rgba(226, 190, 120, 0.95)';
  ctx.lineWidth = 14;
  const arm = 80;
  const corners: Array<[number, number, number, number]> = [
    [206, 116, 1, 1],
    [818, 116, -1, 1],
    [206, 896, 1, -1],
    [818, 896, -1, -1]
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + dy * arm);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + dx * arm, cy);
    ctx.stroke();
  }

  // Subtle front champagne-gold stop hash line
  ctx.fillStyle = 'rgba(232, 194, 122, 0.90)';
  ctx.fillRect(280, 166, 464, 12);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return trackTex(res, tex);
}

function createFasciaSignTexture(res: LocalResources): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 192;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0c1016';
  ctx.fillRect(0, 0, 1024, 192);

  // Subtle brushed horizontal grain
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  for (let y = 0; y < 192; y += 4) {
    ctx.fillRect(0, y, 1024, 1);
  }

  // Brushed champagne-gold architectural horizon rule
  const goldGrad = ctx.createLinearGradient(72, 0, 952, 0);
  goldGrad.addColorStop(0, '#a8844c');
  goldGrad.addColorStop(0.5, '#f0d295');
  goldGrad.addColorStop(1, '#a8844c');
  ctx.fillStyle = goldGrad;
  ctx.fillRect(72, 140, 880, 5);
  ctx.fillRect(72, 32, 880, 2);

  ctx.fillStyle = '#f8f5ee';
  ctx.font = '700 68px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('APEX HORIZON', 512, 88);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return trackTex(res, tex);
}

function createPitCurbTexture(res: LocalResources): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#be2828' : '#e5e7eb';
    ctx.fillRect(i * 64, 0, 64, 128);
  }
  ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
  ctx.fillRect(0, 0, 256, 22);
  ctx.fillRect(0, 106, 256, 22);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return trackTex(res, tex);
}

function applyShowroomWindSway(
  mat: THREE.MeshStandardMaterial,
  amplitude: number,
  heightWeightScale: number,
  tag: string
): { value: number } {
  const uWindTime = { value: 0 };
  const prevCompile = mat.onBeforeCompile.bind(mat);
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|apexShowroomWind_${tag}`;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile(shader, renderer);
    shader.uniforms.uWindTime = uWindTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWindTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 _iPos = vec3(0.0);
        #ifdef USE_INSTANCING
          _iPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #endif
        float _wm = clamp(max(0.0, position.y) * ${heightWeightScale.toFixed(4)}, 0.0, 1.4);
        float _wp = uWindTime * 1.3 + _iPos.x * 0.16 + _iPos.z * 0.14 + position.y * 0.25;
        transformed.x += sin(_wp) * ${amplitude.toFixed(4)} * _wm;
        transformed.z += cos(_wp * 0.8 + 1.2) * ${(amplitude * 0.65).toFixed(4)} * _wm;`
      );
  };
  mat.needsUpdate = true;
  return uWindTime;
}

function buildRealisticShowroomPine(res: LocalResources): {
  trunkGeo: THREE.BufferGeometry;
  crownGeo: THREE.BufferGeometry;
} {
  // Proportional coastal pine (~6.8m crown, 5.8m tapered trunk)
  const trunkGeo = new THREE.CylinderGeometry(0.035, 0.19, 5.8, 7, 3, true);
  trunkGeo.translate(0, 2.9, 0);
  const tPos = trunkGeo.attributes.position as THREE.BufferAttribute;
  const tUv = trunkGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < tPos.count; i++) {
    const y = tPos.getY(i);
    const t = THREE.MathUtils.clamp(y / 5.8, 0, 1);
    tPos.setXYZ(
      i,
      tPos.getX(i) + Math.sin(t * Math.PI * 1.25) * 0.08,
      y,
      tPos.getZ(i) + Math.cos(t * Math.PI * 0.85) * 0.04 * t
    );
    tUv.setXY(i, tUv.getX(i) * 1.5, t * 4.0);
  }
  trunkGeo.computeVertexNormals();
  trackGeo(res, trunkGeo);

  const parts: THREE.BufferGeometry[] = [];
  const addBough = (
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
      -0.08, 0.06, -halfWidth * 0.78,
      -0.08, -0.05, halfWidth * 0.78,
      length * 0.50, droopAmt * 0.30 + 0.14, -halfWidth,
      length * 0.50, droopAmt * 0.30 + 0.10, halfWidth,
      length, droopAmt - 0.08, -halfWidth * 0.72,
      length, droopAmt - 0.10, halfWidth * 0.72
    ]);
    const uvs = new Float32Array([
      0.03, 0.05,
      0.03, 0.95,
      0.50, 0.04,
      0.50, 0.96,
      0.97, 0.10,
      0.97, 0.90
    ]);
    const cols = new Float32Array([
      0.54 * tierShade, 0.57 * tierShade, 0.52 * tierShade,
      0.54 * tierShade, 0.57 * tierShade, 0.52 * tierShade,
      0.85 * tierShade, 0.89 * tierShade, 0.81 * tierShade,
      0.85 * tierShade, 0.89 * tierShade, 0.81 * tierShade,
      1.04 * tierShade, 1.07 * tierShade, 0.96 * tierShade,
      1.04 * tierShade, 1.07 * tierShade, 0.96 * tierShade
    ]);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    geo.setIndex([0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5]);
    geo.rotateX(rollX);
    geo.rotateZ(pitch);
    geo.rotateY(az);
    const tt = THREE.MathUtils.clamp(baseY / 5.8, 0, 1);
    geo.translate(
      Math.sin(tt * Math.PI * 1.25) * 0.08,
      baseY,
      Math.cos(tt * Math.PI * 0.85) * 0.04 * tt
    );
    const norms = new Float32Array(18);
    const pAttr = geo.attributes.position as THREE.BufferAttribute;
    const nv = new THREE.Vector3();
    for (let i = 0; i < 6; i++) {
      nv.set(pAttr.getX(i), Math.max(0.38, (pAttr.getY(i) - 1.2) * 0.30 + 0.5), pAttr.getZ(i)).normalize();
      norms[i * 3] = nv.x;
      norms[i * 3 + 1] = nv.y;
      norms[i * 3 + 2] = nv.z;
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(norms, 3));
    parts.push(geo);
  };

  for (let k = 0; k < 6; k++) {
    const az = (k / 6) * Math.PI * 2 + (seededHash2D(k, 0, 9103) - 0.5) * 0.24;
    addBough(1.45 + (k % 2) * 0.20, az, 2.25 + seededHash2D(k, 1, 9109) * 0.3, 1.20, -0.64, (k % 2 === 0 ? 1 : -1) * 0.34, 0.85, -0.38);
  }
  for (let k = 0; k < 3; k++) {
    addBough(1.75, (k / 3) * Math.PI * 2 + 0.5, 1.85, 1.05, -0.42, 0.92, 0.80, -0.22);
  }
  for (let k = 0; k < 6; k++) {
    const az = (k / 6) * Math.PI * 2 + 0.44 + (seededHash2D(k, 2, 9127) - 0.5) * 0.22;
    addBough(2.45 + (k % 2) * 0.20, az, 1.92 + seededHash2D(k, 3, 9133) * 0.26, 1.05, -0.58, (k % 2 === 0 ? -1 : 1) * 0.36, 0.91, -0.30);
  }
  for (let k = 0; k < 3; k++) {
    addBough(2.75, (k / 3) * Math.PI * 2 + 1.0, 1.55, 0.92, -0.35, -0.92, 0.86, -0.18);
  }
  for (let k = 0; k < 5; k++) {
    const az = (k / 5) * Math.PI * 2 + 0.95;
    addBough(3.55 + (k % 2) * 0.18, az, 1.55, 0.90, -0.48, (k % 2 === 0 ? 1 : -1) * 0.38, 0.97, -0.22);
  }
  for (let k = 0; k < 4; k++) {
    const az = (k / 4) * Math.PI * 2 + 0.35;
    addBough(4.65 + (k % 2) * 0.15, az, 1.15, 0.72, -0.28, (k % 2 === 0 ? -1 : 1) * 0.44, 1.03, -0.12);
  }
  for (let k = 0; k < 3; k++) {
    addBough(5.55, (k / 3) * Math.PI * 2 + 0.3, 1.38, 0.62, 1.08, 1.02, 1.08, 0.02);
  }

  const crownGeo = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();
  trackGeo(res, crownGeo);
  return { trunkGeo, crownGeo };
}

function createCrossedGrassGeometry(res: LocalResources): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 3; k++) {
    const plane = new THREE.PlaneGeometry(1.05, 0.95, 1, 2);
    const p = plane.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const py = p.getY(i) + 0.42;
      const bend = Math.max(0, py) * 0.16;
      p.setXYZ(i, p.getX(i), py, bend * bend * 0.85);
    }
    plane.rotateY((k / 3) * Math.PI + 0.18 * k);
    plane.computeVertexNormals();
    parts.push(plane);
  }
  const merged = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();
  return trackGeo(res, merged);
}

function createFracturedRidgeGeometry(res: LocalResources, seed: number): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1.0, 2);
  const pAttr = base.attributes.position as THREE.BufferAttribute;
  const planes: Array<{ nx: number; ny: number; nz: number; d: number }> = [];
  for (let p = 0; p < 7; p++) {
    const a = seededHash2D(p, seed, 4421) * Math.PI * 2;
    const e = (seededHash2D(p, seed, 4441) - 0.32) * 1.35;
    const nx = Math.cos(a) * Math.cos(e);
    const ny = Math.sin(e);
    const nz = Math.sin(a) * Math.cos(e);
    const len = Math.max(1e-4, Math.hypot(nx, ny, nz));
    planes.push({ nx: nx / len, ny: ny / len, nz: nz / len, d: 0.54 + seededHash2D(p, seed, 4463) * 0.32 });
  }
  for (let i = 0; i < pAttr.count; i++) {
    let x = pAttr.getX(i);
    let y = pAttr.getY(i);
    let z = pAttr.getZ(i);
    const n = fbm2D(x * 1.7 + seed * 3.1, z * 1.7 + y * 1.2 + seed * 1.3, 2, 4481 + seed * 19);
    const r = 0.86 + n * 0.30;
    x *= r * 1.08;
    y *= r * 0.88;
    z *= r * 0.65;
    for (const pl of planes) {
      const dist = x * pl.nx + y * pl.ny + z * pl.nz;
      if (dist > pl.d) {
        const push = (dist - pl.d) * 0.85;
        x -= pl.nx * push;
        y -= pl.ny * push;
        z -= pl.nz * push;
      }
    }
    if (y < -0.45) y = -0.45 + (y + 0.45) * 0.2;
    pAttr.setXYZ(i, x, y + 0.42, z);
  }
  const ni = base.toNonIndexed();
  base.dispose();
  ni.computeVertexNormals();
  const pos = ni.attributes.position as THREE.BufferAttribute;
  const norm = ni.attributes.normal as THREE.BufferAttribute;
  const uvs = new Float32Array(pos.count * 2);
  const uvScale = 2.6;
  for (let i = 0; i < pos.count; i += 3) {
    const nx = Math.abs(norm.getX(i) + norm.getX(i + 1) + norm.getX(i + 2));
    const ny = Math.abs(norm.getY(i) + norm.getY(i + 1) + norm.getY(i + 2));
    const nz = Math.abs(norm.getZ(i) + norm.getZ(i + 1) + norm.getZ(i + 2));
    for (let k = 0; k < 3; k++) {
      const idx = i + k;
      if (nx >= ny && nx >= nz) {
        uvs[idx * 2] = pos.getZ(idx) * uvScale;
        uvs[idx * 2 + 1] = pos.getY(idx) * uvScale;
      } else if (nz >= nx && nz >= ny) {
        uvs[idx * 2] = pos.getX(idx) * uvScale;
        uvs[idx * 2 + 1] = pos.getY(idx) * uvScale;
      } else {
        uvs[idx * 2] = pos.getX(idx) * uvScale;
        uvs[idx * 2 + 1] = pos.getZ(idx) * uvScale;
      }
    }
  }
  ni.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return trackGeo(res, ni);
}

function disposeObjectHierarchy(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => m.dispose());
    } else if (mat) {
      mat.dispose();
    }
  });
}

export class CarShowroom {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private bayFill: THREE.DirectionalLight;
  private bayLightMat: THREE.MeshStandardMaterial;
  private timeOfDay: ShowroomTimeOfDay = 'day';
  private weather: 'clear' | 'rain' = 'clear';
  private quality: QualityConfig;
  private perfMonitor: PerformanceMonitor;
  private post: PostPipelineHandle;
  private atmosphere: AtmosphereHandle | null = null;
  private envTex: THREE.Texture | null = null;
  private oceanHandle: CausticOceanHandle;
  private pineLeavesMat: THREE.MeshStandardMaterial;
  private grassMat: THREE.MeshStandardMaterial;
  private pineWindUniform: { value: number };
  private grassWindUniform: { value: number };
  private ridgeMat: THREE.MeshStandardMaterial;
  private res: LocalResources = { textures: [], geometries: [], materials: [] };

  private carRig: MaybeDisposableCarRig | null = null;
  private carGroup: THREE.Group | null = null;
  private sweepKeyLight: THREE.SpotLight;
  private rimLightFront: THREE.PointLight;
  private rimLightRear: THREE.PointLight;

  // Shared WebGL offscreen studio for real 3D car portraits (zero extra WebGL context!)
  private thumbCache = new Map<string, string>();
  private thumbScene: THREE.Scene | null = null;
  private thumbCamera: THREE.PerspectiveCamera | null = null;
  private thumbTarget: THREE.WebGLRenderTarget | null = null;
  private thumbPixels: Uint8Array | null = null;
  private thumbCanvas: HTMLCanvasElement | null = null;
  private thumbCtx: CanvasRenderingContext2D | null = null;

  private rafId = 0;
  private visible = true;
  private disposed = false;
  private lastTs = 0;
  private elapsed = 0;

  // Interactive orbit camera state (car faces -Z)
  private activePreset: ShowcaseCameraPreset = 'overview';
  private angle = Math.PI - 0.68;
  private targetAngle = Math.PI - 0.68;
  private pitch = 0.145;
  private targetPitch = 0.145;
  private distance = 6.8;
  private targetDistance = 6.8;
  private lookAt = new THREE.Vector3(0, 0.72, -0.05);
  private targetLookAt = new THREE.Vector3(0, 0.72, -0.05);
  private autoOrbit = true;
  private wheelUnlocked = false;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private drawerOpen = false;
  private drawerOffsetPx = 0;
  private drawerOffsetY = 0;
  private viewW = 800;
  private viewH = 500;

  constructor(container: HTMLElement, quality?: QualityConfig) {
    this.container = container;
    this.quality = quality ?? getQualityConfig(detectDefaultQuality());
    this.perfMonitor = new PerformanceMonitor(this.quality.preset);

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.quality.antialias,
      alpha: false,
      powerPreference: 'high-performance'
    });
    const initW = container.clientWidth || window.innerWidth || 800;
    const initH = container.clientHeight || window.innerHeight || 500;
    this.viewW = initW;
    this.viewH = initH;
    this.renderer.setSize(initW, initH);
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.domElement.style.display = 'block';
    configureRendererColor(this.renderer, this.quality);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, initW / Math.max(1, initH), 0.12, 1600);

    // Sunlit coastal daylight rig + dynamic automotive clearcoat studio sweep & wheel rim lights
    const spec = TOD_LIGHTING[this.timeOfDay];
    this.hemi = new THREE.HemisphereLight(spec.hemiSky, spec.hemiGround, spec.hemiIntensity);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(spec.sunColor, spec.sunIntensity);
    this.sun.position.copy(spec.sunPos);
    configureSunShadow(this.sun, this.quality, 16);
    this.scene.add(this.sun);

    // Subtle cool sky bounce fill from opposite bay side
    this.bayFill = new THREE.DirectionalLight(spec.bayFillColor, spec.bayFillIntensity * 1.15);
    this.bayFill.position.set(-18, 9, 14);
    this.scene.add(this.bayFill);

    // Animated overhead architectural specular key light sweeping across hood, roof & fenders
    this.sweepKeyLight = new THREE.SpotLight(0xfff5e4, 8.5, 18, 0.62, 0.78, 1.35);
    this.sweepKeyLight.position.set(1.8, 4.6, -1.6);
    this.sweepKeyLight.target.position.set(0, 0.65, 0);
    this.scene.add(this.sweepKeyLight, this.sweepKeyLight.target);

    // Crisp wheel-arch & sculpted flank accent lights (bring 3D forged spokes & brake calipers to life)
    this.rimLightFront = new THREE.PointLight(0xdff2ff, 2.2, 7.5, 1.6);
    this.rimLightFront.position.set(-2.6, 0.95, -2.1);
    this.rimLightRear = new THREE.PointLight(0xffdfb0, 1.9, 7.5, 1.6);
    this.rimLightRear.position.set(2.6, 1.05, 2.2);
    this.scene.add(this.rimLightFront, this.rimLightRear);

    // Atmosphere & realistic outdoor HDR PMREM reflections
    this.rebuildAtmosphereAndEnv();

    // Real production WebP PBR environment maps + shared architectural PBR maps
    const realTex = getRealWorldTextures();
    const brushedTex = getBrushedMetalTextures();
    const carbonTex = getCarbonTextures();

    // Bespoke architectural textures (disposed cleanly on unmount)
    const concreteTex = createConcreteTexture(this.res);
    const bayMarkTex = createBayMarkingsTexture(this.res);
    const fasciaTex = createFasciaSignTexture(this.res);
    const pitCurbTex = createPitCurbTexture(this.res);

    const asphaltMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xd4d8de,
      map: realTex.asphaltRoadAlbedo,
      normalMap: realTex.asphaltRoadNormal,
      normalScale: new THREE.Vector2(0.88, 0.88),
      roughnessMap: realTex.asphaltRoadRough,
      roughness: 1.0,
      metalness: 0.06,
      envMapIntensity: 0.58
    }));

    const dirtMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xe8dcc8,
      map: realTex.mountainGroundAlbedo,
      normalMap: realTex.mountainGroundNormal,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughnessMap: realTex.mountainGroundRough,
      roughness: 1.0,
      metalness: 0.01
    }));

    const concreteMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0x3b414a,
      map: concreteTex.map,
      normalMap: concreteTex.normalMap,
      roughnessMap: concreteTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.08
    }));

    const lightConcreteMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xd8d3cb,
      map: concreteTex.map,
      normalMap: concreteTex.normalMap,
      roughnessMap: concreteTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.04
    }));

    const aluminumMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: brushedTex.map,
      normalMap: brushedTex.normalMap,
      roughnessMap: brushedTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.88
    }));

    const champagneGoldMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xd9b87c,
      map: brushedTex.map,
      normalMap: brushedTex.normalMap,
      roughnessMap: brushedTex.roughnessMap,
      roughness: 0.85,
      metalness: 0.92,
      envMapIntensity: 1.35
    }));

    const carbonMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: carbonTex.map,
      normalMap: carbonTex.normalMap,
      roughnessMap: carbonTex.roughnessMap,
      roughness: 1.0,
      aoMap: carbonTex.aoMap,
      aoMapIntensity: 0.75,
      metalness: 0.45
    }));

    const darkSteelMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0x161b23,
      metalness: 0.84,
      roughness: 0.30
    }));

    const garageGlassMat = trackMat(this.res, new THREE.MeshPhysicalMaterial({
      color: 0x112030,
      metalness: 0.16,
      roughness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      reflectivity: 1.0,
      transparent: true,
      opacity: 0.78
    }));

    const balustradeGlassMat = trackMat(this.res, new THREE.MeshPhysicalMaterial({
      color: 0x1c3a54,
      metalness: 0.18,
      roughness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      reflectivity: 1.0,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide
    }));

    // 1) PBR Asphalt Paddock Forecourt (flush up to z = -16.8 overlook wall — NO turntable circle!)
    const forecourtGeo = trackGeo(this.res, new THREE.PlaneGeometry(54, 38));
    scalePlaneUVs(forecourtGeo, 11, 7.6);
    forecourtGeo.rotateX(-Math.PI / 2);
    const forecourt = new THREE.Mesh(forecourtGeo, asphaltMat);
    forecourt.position.set(0, 0, 2.2);
    forecourt.receiveShadow = true;
    this.scene.add(forecourt);

    // Subtle painted motorsport display bay markings & tire scrub tracks
    const bayGeo = trackGeo(this.res, new THREE.PlaneGeometry(6.8, 7.6));
    bayGeo.rotateX(-Math.PI / 2);
    const bayMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: bayMarkTex,
      transparent: true,
      depthWrite: false,
      roughness: 0.72,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    }));
    const bayMark = new THREE.Mesh(bayGeo, bayMat);
    bayMark.position.set(0, 0.008, 0);
    bayMark.receiveShadow = true;
    this.scene.add(bayMark);

    // Pit-lane architectural basalt sidewalk concrete apron in front of the modernist garage pavilion
    const apronGeo = trackGeo(this.res, new THREE.BoxGeometry(34, 0.16, 10.5));
    const apron = new THREE.Mesh(apronGeo, lightConcreteMat);
    apron.position.set(-1, 0.08, 17.6);
    apron.receiveShadow = true;
    this.scene.add(apron);

    // FIA red/white pit-lane curbing strip lining the scenic bluff edge (-Z overlook)
    const curbGeo = trackGeo(this.res, new THREE.BoxGeometry(44, 0.16, 0.92));
    scalePlaneUVs(curbGeo, 10, 1);
    const curbMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: pitCurbTex,
      roughness: 0.72,
      metalness: 0.04
    }));
    const bluffCurb = new THREE.Mesh(curbGeo, curbMat);
    bluffCurb.position.set(0, 0.06, -15.6);
    bluffCurb.receiveShadow = true;
    this.scene.add(bluffCurb);

    // Surrounding dirt/gravel mountain plateau verge clipped behind z = -16.8 bluff edge
    const vergeGeo = trackGeo(this.res, new THREE.RingGeometry(19, 44, 48));
    scalePlaneUVs(vergeGeo, 8, 8);
    vergeGeo.rotateX(-Math.PI / 2);
    const vPos = vergeGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < vPos.count; i++) {
      const vz = vPos.getZ(i) + 4;
      if (vz < -16.8) {
        vPos.setZ(i, -16.8 - 4);
      }
    }
    vPos.needsUpdate = true;
    vergeGeo.computeVertexNormals();
    const verge = new THREE.Mesh(vergeGeo, dirtMat);
    verge.position.set(0, -0.06, 4);
    verge.receiveShadow = true;
    this.scene.add(verge);

    // 2) Modernist Coastal Race Pavilion (placed cleanly at z >= 12.6 so 360° orbit up to 10.5m NEVER clips!)
    const pavilion = new THREE.Group();
    pavilion.position.set(-1.5, 0.16, 16.2);

    // Dark recessed garage interior box (adds authentic depth behind glass doors!)
    const interiorMat = trackMat(this.res, new THREE.MeshStandardMaterial({ color: 0x0f131a, roughness: 0.92 }));
    const interior = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(27.5, 4.9, 6.4)), interiorMat);
    interior.position.set(0, 2.45, 0.8);
    pavilion.add(interior);

    // Warm champagne-gold recessed cove & garage bay strip lights
    this.bayLightMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xfff3d4,
      emissive: 0xf5c878,
      emissiveIntensity: spec.bayLightEmissive,
      roughness: 0.20,
      metalness: 0.15
    }));
    const bayLightMat = this.bayLightMat;
    for (const bx of [-8.8, 0, 8.8]) {
      const strip = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(5.2, 0.1, 0.35)), bayLightMat);
      strip.position.set(bx, 4.6, -1.6);
      pavilion.add(strip);
    }

    // Sleek flush recessed floor display bay champagne-gold LED frame
    const floorStripGeoFB = trackGeo(this.res, new THREE.BoxGeometry(4.02, 0.012, 0.065));
    const floorStripGeoLR = trackGeo(this.res, new THREE.BoxGeometry(0.065, 0.012, 5.76));
    const floorBayFront = new THREE.Mesh(floorStripGeoFB, bayLightMat);
    floorBayFront.position.set(0, 0.009, -2.88);
    const floorBayBack = new THREE.Mesh(floorStripGeoFB, bayLightMat);
    floorBayBack.position.set(0, 0.009, 2.88);
    const floorBayLeft = new THREE.Mesh(floorStripGeoLR, bayLightMat);
    floorBayLeft.position.set(-2.01, 0.009, 0);
    const floorBayRight = new THREE.Mesh(floorStripGeoLR, bayLightMat);
    floorBayRight.position.set(2.01, 0.009, 0);
    this.scene.add(floorBayFront, floorBayBack, floorBayLeft, floorBayRight);

    // Architectural dark basalt concrete side shear walls & top parapet band
    const wallLeft = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(2.2, 5.4, 7.6)), concreteMat);
    wallLeft.position.set(-14.2, 2.7, 0.2);
    wallLeft.castShadow = true;
    wallLeft.receiveShadow = true;
    pavilion.add(wallLeft);

    const wallRight = wallLeft.clone();
    wallRight.position.x = 14.2;
    pavilion.add(wallRight);

    // Vertical champagne-gold architectural reveal trims on shear walls
    const wallTrimGeo = trackGeo(this.res, new THREE.BoxGeometry(0.12, 5.4, 0.14));
    for (const wx of [-13.14, 13.14]) {
      const wt = new THREE.Mesh(wallTrimGeo, champagneGoldMat);
      wt.position.set(wx, 2.7, -3.56);
      pavilion.add(wt);
    }

    // Tinted glass garage bay windows + dark anodized vertical mullions + champagne-gold hairline reveal
    const glassGeo = trackGeo(this.res, new THREE.BoxGeometry(7.9, 4.5, 0.12));
    const mullionGeo = trackGeo(this.res, new THREE.BoxGeometry(0.28, 4.9, 0.34));
    const mullionGoldGeo = trackGeo(this.res, new THREE.BoxGeometry(0.06, 4.9, 0.06));
    for (const bx of [-8.8, 0, 8.8]) {
      const gl = new THREE.Mesh(glassGeo, garageGlassMat);
      gl.position.set(bx, 2.25, -2.55);
      pavilion.add(gl);
    }
    for (const mx of [-12.9, -4.4, 4.4, 12.9]) {
      const col = new THREE.Mesh(mullionGeo, darkSteelMat);
      col.position.set(mx, 2.45, -2.6);
      pavilion.add(col);
      const mg = new THREE.Mesh(mullionGoldGeo, champagneGoldMat);
      mg.position.set(mx, 2.45, -2.79);
      pavilion.add(mg);
    }

    // Cantilevered brushed-titanium/obsidian canopy overhang (reaches z = +10.2 world, height 4.9m!)
    const canopyGeo = trackGeo(this.res, new THREE.BoxGeometry(33.2, 0.62, 11.4));
    const canopy = new THREE.Mesh(canopyGeo, carbonMat);
    canopy.position.set(0, 5.15, -1.5);
    canopy.castShadow = true;
    canopy.receiveShadow = true;
    pavilion.add(canopy);

    // Brushed champagne-gold architectural halo fascia band wrapping canopy front & sides
    const goldFrontTop = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(33.5, 0.12, 0.24)), champagneGoldMat);
    goldFrontTop.position.set(0, 5.42, -7.14);
    pavilion.add(goldFrontTop);
    const goldFrontBot = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(33.5, 0.12, 0.28)), champagneGoldMat);
    goldFrontBot.position.set(0, 4.86, -7.14);
    pavilion.add(goldFrontBot);
    const goldSideGeo = trackGeo(this.res, new THREE.BoxGeometry(0.16, 0.12, 11.55));
    for (const sx of [-16.65, 16.65]) {
      const gsTop = new THREE.Mesh(goldSideGeo, champagneGoldMat);
      gsTop.position.set(sx, 5.42, -1.5);
      pavilion.add(gsTop);
      const gsBot = new THREE.Mesh(goldSideGeo, champagneGoldMat);
      gsBot.position.set(sx, 4.86, -1.5);
      pavilion.add(gsBot);
    }

    // Clean minimalist architectural fascia sign ("APEX HORIZON") framed in brushed champagne-gold
    const signMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: fasciaTex,
      roughness: 0.32,
      metalness: 0.28,
      emissiveMap: fasciaTex,
      emissive: new THREE.Color(0xfff2d6),
      emissiveIntensity: 0.24
    }));
    const signBoard = new THREE.Mesh(trackGeo(this.res, new THREE.PlaneGeometry(11.2, 2.1)), signMat);
    signBoard.rotation.y = Math.PI;
    signBoard.position.set(0, 6.02, -7.08);
    pavilion.add(signBoard);

    const signBack = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(11.65, 2.34, 0.32)), darkSteelMat);
    signBack.position.set(0, 6.02, -6.9);
    pavilion.add(signBack);
    const signGoldTop = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(11.82, 0.08, 0.36)), champagneGoldMat);
    signGoldTop.position.set(0, 7.21, -6.9);
    pavilion.add(signGoldTop);

    // Sculpted basalt colonnade support columns near z = +12.4 world (clear of 10.5m orbit!)
    const colGeo = trackGeo(this.res, new THREE.CylinderGeometry(0.24, 0.28, 4.9, 12));
    const baseCollarGeo = trackGeo(this.res, new THREE.CylinderGeometry(0.36, 0.4, 0.26, 12));
    const topRingGeo = trackGeo(this.res, new THREE.CylinderGeometry(0.27, 0.27, 0.12, 12));
    for (const cx of [-13.2, -4.4, 4.4, 13.2]) {
      const cMesh = new THREE.Mesh(colGeo, concreteMat);
      cMesh.position.set(cx, 2.45, -3.6);
      cMesh.castShadow = true;
      cMesh.receiveShadow = true;
      pavilion.add(cMesh);

      const collar = new THREE.Mesh(baseCollarGeo, champagneGoldMat);
      collar.position.set(cx, 0.13, -3.6);
      pavilion.add(collar);
      const topRing = new THREE.Mesh(topRingGeo, champagneGoldMat);
      topRing.position.set(cx, 4.78, -3.6);
      pavilion.add(topRing);
    }

    // Continuous warm champagne-gold recessed cove light strips along front & side overhang soffits
    const canopyStripFront = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(31.8, 0.065, 0.16)), bayLightMat);
    canopyStripFront.position.set(0, 4.82, -6.58);
    pavilion.add(canopyStripFront);
    const canopyStripSideGeo = trackGeo(this.res, new THREE.BoxGeometry(0.14, 0.065, 10.2));
    for (const sx of [-15.85, 15.85]) {
      const cs = new THREE.Mesh(canopyStripSideGeo, bayLightMat);
      cs.position.set(sx, 4.82, -1.5);
      pavilion.add(cs);
    }

    // Sleek low paddock accent bollards along the garage apron border
    const bollardGeo = trackGeo(this.res, new THREE.CylinderGeometry(0.085, 0.1, 0.92, 10));
    const bLensGeo = trackGeo(this.res, new THREE.CylinderGeometry(0.087, 0.087, 0.11, 10));
    for (const bx of [-13.0, -7.8, -2.6, 2.6, 7.8, 13.0]) {
      const bBody = new THREE.Mesh(bollardGeo, darkSteelMat);
      bBody.position.set(bx, 0.46, -3.9);
      bBody.castShadow = true;
      pavilion.add(bBody);

      const lens = new THREE.Mesh(bLensGeo, bayLightMat);
      lens.position.set(bx, 0.78, -3.9);
      pavilion.add(lens);
    }

    this.scene.add(pavilion);

    // 3) Scenic Stone Retaining Wall & Luxury Glass Coastal Overlook Balustrade (radius >= 16m!)
    const stoneWallMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xe6ddd2,
      map: realTex.cliffRockAlbedo,
      normalMap: realTex.cliffRockNormal,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: realTex.cliffRockRough,
      roughness: 1.0,
      metalness: 0.02
    }));

    const wallGeo = trackGeo(this.res, new THREE.BoxGeometry(48, 0.92, 0.78));
    scalePlaneUVs(wallGeo, 10, 0.8);
    const frontWall = new THREE.Mesh(wallGeo, stoneWallMat);
    frontWall.position.set(0, 0.46, -16.8);
    frontWall.castShadow = true;
    frontWall.receiveShadow = true;
    this.scene.add(frontWall);

    // Dark basalt coping cap + smoked architectural glass balustrade + brushed champagne-gold top rail
    const wallCap = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(48.3, 0.12, 0.92)), concreteMat);
    wallCap.position.set(0, 0.96, -16.8);
    this.scene.add(wallCap);

    const overlookGlass = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(48.0, 0.44, 0.06)), balustradeGlassMat);
    overlookGlass.position.set(0, 1.24, -16.8);
    this.scene.add(overlookGlass);

    const railBar = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(48.4, 0.075, 0.11)), champagneGoldMat);
    railBar.position.set(0, 1.48, -16.8);
    this.scene.add(railBar);

    const stGeo = trackGeo(this.res, new THREE.BoxGeometry(0.08, 0.50, 0.09));
    for (let sx = -22; sx <= 22; sx += 3.6) {
      const st = new THREE.Mesh(stGeo, darkSteelMat);
      st.position.set(sx, 1.24, -16.8);
      this.scene.add(st);
    }

    // Coastal cliff face dropping beneath the overlook terrace down into the ocean
    const bluffGeo = trackGeo(this.res, new THREE.BoxGeometry(110, 26, 20));
    scalePlaneUVs(bluffGeo, 8, 2.2);
    const cliffMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xf2eee8,
      map: realTex.cliffRockAlbedo,
      normalMap: realTex.cliffRockNormal,
      normalScale: new THREE.Vector2(1.25, 1.25),
      roughnessMap: realTex.cliffRockRough,
      roughness: 1.0,
      metalness: 0.02
    }));
    const bluff = new THREE.Mesh(bluffGeo, cliffMat);
    bluff.position.set(0, -13.1, -26.6);
    bluff.receiveShadow = true;
    this.scene.add(bluff);

    // 4) Sunlit Coastal Ocean Bay with Animated Caustics
    this.oceanHandle = createCausticOceanMaterial({
      waterColor: WATER_COLOR,
      sunDir: SUN_DIR,
      enabled: this.quality.waterCaustics
    });
    trackMat(this.res, this.oceanHandle.material);
    if (this.oceanHandle.material.normalMap) {
      trackTex(this.res, this.oceanHandle.material.normalMap);
    }
    const oceanSeg = this.quality.preset === 'low' ? 24 : 48;
    const oceanGeo = trackGeo(this.res, new THREE.PlaneGeometry(1800, 1400, oceanSeg, oceanSeg));
    oceanGeo.rotateX(-Math.PI / 2);
    const ocean = new THREE.Mesh(oceanGeo, this.oceanHandle.material);
    ocean.position.set(0, -24, -460);
    this.scene.add(ocean);

    // 5) Distant Fractured Angular Coastal Mountain Ridges (REAL WebP cliff_rock PBR!)
    this.ridgeMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xeee9e2,
      map: realTex.cliffRockAlbedo,
      normalMap: realTex.cliffRockNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: realTex.cliffRockRough,
      roughness: 1.0,
      metalness: 0.02
    }));
    applyVolumetricHaze(this.ridgeMat, this.quality.volumetricFog, FOG_COLOR, SUN_DIR);

    const ridgeGeoA = createFracturedRidgeGeometry(this.res, 1);
    const ridgeGeoB = createFracturedRidgeGeometry(this.res, 2);
    const ridgeSpecs: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; ry: number; b?: boolean }> = [
      { x: -160, y: -26, z: -240, sx: 95, sy: 68, sz: 78, ry: 0.3 },
      { x: -88, y: -24, z: -290, sx: 88, sy: 54, sz: 68, ry: -0.25, b: true },
      { x: 165, y: -26, z: -255, sx: 112, sy: 76, sz: 85, ry: 0.52 },
      { x: 245, y: -24, z: -140, sx: 96, sy: 60, sz: 76, ry: -0.8, b: true },
      { x: -235, y: -24, z: -95, sx: 98, sy: 58, sz: 74, ry: 0.72, b: true },
      { x: 120, y: -12, z: 95, sx: 78, sy: 42, sz: 66, ry: 0.2 },
      { x: -115, y: -12, z: 105, sx: 82, sy: 46, sz: 68, ry: -0.4, b: true },
      { x: 0, y: -10, z: 130, sx: 92, sy: 38, sz: 72, ry: 0.05 }
    ];
    for (const sp of ridgeSpecs) {
      const m = new THREE.Mesh(sp.b ? ridgeGeoB : ridgeGeoA, this.ridgeMat);
      m.position.set(sp.x, sp.y, sp.z);
      m.scale.set(sp.sx, sp.sy, sp.sz);
      m.rotation.y = sp.ry;
      this.scene.add(m);
    }

    // 6) Realistic Multi-Branch Alpha-Cutout Conifer Pine Trees flanking the coastal overlook
    const { trunkGeo, crownGeo } = buildRealisticShowroomPine(this.res);
    const trunkMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: realTex.pineBarkAlbedo,
      normalMap: realTex.pineBarkNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: realTex.pineBarkRough,
      roughness: 1.0,
      metalness: 0.01
    }));
    this.pineLeavesMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xe6f0e2,
      map: realTex.pineBough,
      alphaTest: 0.40,
      side: THREE.DoubleSide,
      vertexColors: true,
      roughness: 0.84,
      metalness: 0.0
    }));
    this.pineWindUniform = applyShowroomWindSway(this.pineLeavesMat, 0.14, 0.14, 'pine');
    applyFoliageSSS(this.pineLeavesMat, this.quality.foliageSSS, 0xa7d96c);
    applyVolumetricHaze(this.pineLeavesMat, this.quality.volumetricFog, FOG_COLOR, SUN_DIR);

    const treeCoords: Array<[number, number, number]> = [
      [-23.5, -13.2, 1.05],
      [-27.0, -7.8, 1.25],
      [-24.8, 1.5, 0.95],
      [-26.5, 11.2, 1.15],
      [-21.5, 21.0, 1.3],
      [22.5, -12.6, 1.1],
      [26.2, -5.2, 1.32],
      [24.4, 3.8, 0.98],
      [26.0, 12.6, 1.2],
      [20.2, 22.0, 1.15],
      [-12.0, -24.0, 0.92],
      [14.5, -24.5, 1.0]
    ];
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCoords.length);
    const crowns = new THREE.InstancedMesh(crownGeo, this.pineLeavesMat, treeCoords.length);
    const dummy = new THREE.Object3D();
    treeCoords.forEach(([tx, tz, sc], i) => {
      const ty = tz < -19 ? -3.8 : -0.15;
      dummy.position.set(tx, ty, tz);
      dummy.scale.setScalar(sc);
      dummy.rotation.set(
        (seededHash2D(i, 1, 901) - 0.5) * 0.04,
        i * 1.1,
        (seededHash2D(i, 2, 907) - 0.5) * 0.04
      );
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      crowns.setMatrixAt(i, dummy.matrix);
    });
    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    crowns.castShadow = this.quality.shadowEnabled;
    crowns.receiveShadow = true;
    this.scene.add(trunks, crowns);

    // 7) Instanced Coastal Dry Grass & Sage Scrub Tufts bordering the paddock plateau (1 DC!)
    const grassGeo = createCrossedGrassGeometry(this.res);
    this.grassMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xf4eee0,
      map: realTex.grassTuft,
      alphaTest: 0.40,
      side: THREE.DoubleSide,
      roughness: 0.88,
      metalness: 0.0
    }));
    this.grassWindUniform = applyShowroomWindSway(this.grassMat, 0.08, 0.95, 'grass');
    applyFoliageSSS(this.grassMat, this.quality.foliageSSS, 0xa7d96c);
    applyVolumetricHaze(this.grassMat, this.quality.volumetricFog, FOG_COLOR, SUN_DIR);

    const grassSpots = 46;
    const grassInst = new THREE.InstancedMesh(grassGeo, this.grassMat, grassSpots);
    let gPlaced = 0;
    for (let i = 0; i < grassSpots * 2 && gPlaced < grassSpots; i++) {
      const ang = seededHash2D(i, 1, 3109) * Math.PI * 2;
      const rad = 22.5 + seededHash2D(i, 2, 3119) * 14.5;
      const gx = Math.cos(ang) * rad;
      const gz = Math.sin(ang) * rad + 2.0;
      if (gz < -16.4 || (Math.abs(gx) < 25.5 && gz > -16.8 && gz < 21.5)) continue;
      const sc = 0.72 + seededHash2D(i, 3, 3137) * 0.78;
      dummy.position.set(gx, -0.14, gz);
      dummy.rotation.set(0, ang * 2.3, 0);
      dummy.scale.set(sc * 1.15, sc * 0.9, sc * 1.15);
      dummy.updateMatrix();
      grassInst.setMatrixAt(gPlaced++, dummy.matrix);
    }
    grassInst.count = gPlaced;
    grassInst.receiveShadow = true;
    grassInst.instanceMatrix.needsUpdate = true;
    this.scene.add(grassInst);

    // Subtle selective bloom post pipeline (bypassed cleanly on Performance preset)
    this.post = createPostPipeline(this.renderer, this.scene, this.camera, this.quality);

    // Event bindings (pointer drag orbit + wheel zoom + responsive resize)
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.onDown);
    dom.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('resize', this.onResize);

    // Set initial camera immediately
    this.applyPresetSpec('overview', true);
    this.lastTs = performance.now();
    this.animate();
  }

  private rebuildAtmosphereAndEnv(): void {
    if (this.atmosphere) {
      this.scene.remove(this.atmosphere.skyGroup);
      disposeObjectHierarchy(this.atmosphere.skyGroup);
      this.atmosphere = null;
    }
    if (this.envTex) {
      this.envTex.dispose();
      this.envTex = null;
    }

    const spec = TOD_LIGHTING[this.timeOfDay];
    const sunDir = spec.sunPos.clone().normalize();
    this.envTex = createDaytimeEnvMap(this.renderer, {
      skyTop: spec.skyTop,
      skyHorizon: spec.skyHorizon,
      groundColor: spec.groundColor,
      sunColor: spec.sunColor,
      sunDir,
      size: this.quality.envMapSize,
      timeOfDay: this.timeOfDay,
      weather: this.weather
    });
    this.scene.environment = this.envTex;

    this.atmosphere = setupAtmosphere(this.scene, {
      skyTop: spec.skyTop,
      skyHorizon: spec.skyHorizon,
      fogColor: spec.fogColor,
      sunPos: spec.sunPos,
      quality: this.quality,
      timeOfDay: this.timeOfDay,
      weather: this.weather
    });
  }

  private getPresetSpec(preset: ShowcaseCameraPreset): CameraPresetSpec {
    switch (preset) {
      case 'front':
        return {
          azimuth: Math.PI + 0.16,
          pitch: 0.095,
          distance: 4.95,
          target: new THREE.Vector3(0, 0.56, -1.08),
          autoOrbit: false
        };
      case 'rear':
        return {
          azimuth: 0.28,
          pitch: 0.105,
          distance: 5.05,
          target: new THREE.Vector3(0, 0.64, 1.02),
          autoOrbit: false
        };
      case 'wheel': {
        const wheelPos = new THREE.Vector3(0.98, 0.35, -1.36);
        if (this.carRig && this.carRig.wheels && this.carRig.wheels[1]) {
          this.carRig.root.updateMatrixWorld(true);
          this.carRig.wheels[1].getWorldPosition(wheelPos);
        }
        return {
          azimuth: Math.PI * 0.5 + 0.22,
          pitch: 0.055,
          distance: 1.62,
          target: wheelPos,
          autoOrbit: false
        };
      }
      case 'side':
        return {
          azimuth: Math.PI * 0.5,
          pitch: 0.085,
          distance: 6.5,
          target: new THREE.Vector3(0, 0.64, 0),
          autoOrbit: false
        };
      case 'overview':
      default:
        return {
          azimuth: Math.PI - 0.68,
          pitch: 0.145,
          distance: 6.8,
          target: new THREE.Vector3(0, 0.72, -0.05),
          autoOrbit: true
        };
    }
  }

  private applyPresetSpec(preset: ShowcaseCameraPreset, immediate = false): void {
    this.activePreset = preset;
    this.wheelUnlocked = false;
    const spec = this.getPresetSpec(preset);
    this.targetAngle = spec.azimuth;
    this.targetPitch = spec.pitch;
    this.targetDistance = spec.distance;
    this.targetLookAt.copy(spec.target);
    this.autoOrbit = spec.autoOrbit;

    if (immediate) {
      this.angle = this.targetAngle;
      this.pitch = this.targetPitch;
      this.distance = this.targetDistance;
      this.lookAt.copy(this.targetLookAt);
    }
  }

  public setCameraPreset(preset: ShowcaseCameraPreset): void {
    this.applyPresetSpec(preset, false);
  }

  /**
   * Smoothly shifts the camera viewport offset so the car stays unobstructed to the left
   * whenever the right-side customization drawer opens on desktop/tablet screens.
   */
  public setDrawerOffset(open: boolean): void {
    this.drawerOpen = open;
  }

  public setTimeOfDay(tod: ShowroomTimeOfDay): void {
    if (this.disposed) return;
    if (this.timeOfDay === tod) return;
    this.timeOfDay = tod;
    const spec = TOD_LIGHTING[tod];
    const sunDir = spec.sunPos.clone().normalize();

    this.hemi.color.setHex(spec.hemiSky);
    this.hemi.groundColor.setHex(spec.hemiGround);
    this.hemi.intensity = spec.hemiIntensity;

    this.sun.color.setHex(spec.sunColor);
    this.sun.intensity = spec.sunIntensity;
    this.sun.position.copy(spec.sunPos);
    this.sun.shadow.needsUpdate = true;

    this.bayFill.color.setHex(spec.bayFillColor);
    this.bayFill.intensity = spec.bayFillIntensity;
    this.bayLightMat.emissiveIntensity = spec.bayLightEmissive;

    this.rebuildAtmosphereAndEnv();
    applyFoliageSSS(this.pineLeavesMat, this.quality.foliageSSS, spec.sssHex);
    applyVolumetricHaze(this.pineLeavesMat, this.quality.volumetricFog, spec.fogColor, sunDir);
    applyFoliageSSS(this.grassMat, this.quality.foliageSSS, spec.sssHex);
    applyVolumetricHaze(this.grassMat, this.quality.volumetricFog, spec.fogColor, sunDir);
    applyVolumetricHaze(this.ridgeMat, this.quality.volumetricFog, spec.fogColor, sunDir);

    const setLightFn = (this.oceanHandle as unknown as Record<string, unknown>).setLighting;
    if (typeof setLightFn === 'function') {
      (setLightFn as (d: THREE.Vector3, c: number, h: number) => void).call(
        this.oceanHandle,
        sunDir,
        spec.sunColor,
        spec.skyHorizon
      );
    }
    this.carRig?.setExhaustState(true, false, false, false, 0.8, false);
  }

  public setWeather(weather: 'clear' | 'rain'): void {
    if (this.disposed) return;
    if (this.weather === weather) return;
    this.weather = weather;
    this.rebuildAtmosphereAndEnv();
    this.post.setMotionState?.(0, 0, this.timeOfDay, this.weather, false);
  }

  public setQuality(q: QualityConfig): void {
    if (this.disposed) return;
    this.quality = q;
    this.perfMonitor.setPreset(q.preset);
    const spec = TOD_LIGHTING[this.timeOfDay];
    const sunDir = spec.sunPos.clone().normalize();
    configureSunShadow(this.sun, q, 16);
    this.post.setQuality(q);
    this.rebuildAtmosphereAndEnv();
    applyFoliageSSS(this.pineLeavesMat, q.foliageSSS, spec.sssHex);
    applyVolumetricHaze(this.pineLeavesMat, q.volumetricFog, spec.fogColor, sunDir);
    applyFoliageSSS(this.grassMat, q.foliageSSS, spec.sssHex);
    applyVolumetricHaze(this.grassMat, q.volumetricFog, spec.fogColor, sunDir);
    applyVolumetricHaze(this.ridgeMat, q.volumetricFog, spec.fogColor, sunDir);
  }

  public getRenderer(): THREE.WebGLRenderer {
    return this.renderer;
  }

  private onDown = (e: PointerEvent) => {
    this.dragging = true;
    this.autoOrbit = false;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private onMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.targetAngle -= dx * 0.0075;
    this.targetPitch = THREE.MathUtils.clamp(this.targetPitch + dy * 0.0045, 0.04, 0.62);
  };

  private onUp = () => {
    this.dragging = false;
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (this.activePreset === 'wheel' && !this.wheelUnlocked) {
      this.wheelUnlocked = true;
      this.targetLookAt.set(0, 0.72, 0);
      this.targetDistance = 4.6;
    }
    this.targetDistance = THREE.MathUtils.clamp(this.targetDistance + e.deltaY * 0.004, 4.4, 10.5);
  };

  public onResize = () => {
    if (this.disposed) return;
    const w = Math.max(2, this.container.clientWidth || window.innerWidth);
    const h = Math.max(2, this.container.clientHeight || window.innerHeight);
    this.viewW = w;
    this.viewH = h;
    this.camera.aspect = w / h;
    if (Math.abs(this.drawerOffsetPx) > 0.5 || Math.abs(this.drawerOffsetY) > 0.5) {
      this.camera.setViewOffset(w, h, this.drawerOffsetPx, this.drawerOffsetY, w, h);
    } else {
      this.camera.clearViewOffset();
    }
    this.camera.updateProjectionMatrix();
    this.post.resize(w, h);
  };

  public setCar(car: CarBuild): void {
    if (this.carRig) {
      this.scene.remove(this.carRig.root);
      if (typeof this.carRig.dispose === 'function') {
        this.carRig.dispose();
      } else {
        disposeObjectHierarchy(this.carRig.root);
      }
      this.carRig = null;
      this.carGroup = null;
    }
    const rig = buildCarMesh(car) as MaybeDisposableCarRig;
    // Pose front forged wheels at subtle Concours d'Elegance angle (-9.5°) & ignite crisp DRL signature LEDs
    rig.spinWheels(0, -0.165);
    rig.setExhaustState(true, false, false, false, 0.8, false);
    this.carRig = rig;
    this.carGroup = rig.root;
    this.scene.add(this.carGroup);

    if (this.activePreset === 'wheel' && !this.wheelUnlocked) {
      const spec = this.getPresetSpec('wheel');
      this.targetLookAt.copy(spec.target);
    }
  }

  public getCarThumbnailKey(car: CarBuild): string {
    const bc = car.bodyConfig;
    return [
      car.chassis,
      bc.paintColor,
      bc.accentColor,
      bc.finish,
      bc.livery,
      bc.spoiler,
      bc.frontSplitter,
      bc.diffuser,
      bc.rimStyle,
      bc.rimColor,
      bc.rideHeight,
      bc.bodyWidth
    ].join('|');
  }

  public getCachedCarThumbnail(car: CarBuild): string | null {
    return this.thumbCache.get(this.getCarThumbnailKey(car)) ?? null;
  }

  private ensureThumbStudio(): void {
    if (this.thumbScene && this.thumbCamera && this.thumbTarget && this.thumbCanvas && this.thumbCtx && this.thumbPixels) {
      this.thumbScene.environment = this.envTex;
      return;
    }
    const W = 320;
    const H = 184;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b1019);
    scene.environment = this.envTex;

    const hemi = new THREE.HemisphereLight(0xdceeff, 0x161b26, 1.15);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff5e6, 3.35);
    key.position.set(-5.5, 6.8, -5.2);
    scene.add(key);

    const fill = new THREE.DirectionalLight(0x7cc4ff, 1.55);
    fill.position.set(6.2, 3.4, -2.5);
    scene.add(fill);

    const rim = new THREE.DirectionalLight(0xf6c478, 2.25);
    rim.position.set(3.2, 4.2, 6.5);
    scene.add(rim);

    // Specular obsidian automotive studio floor disc + subtle champagne halo ring
    const floorGeo = trackGeo(this.res, new THREE.CircleGeometry(7.5, 40));
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = trackMat(
      this.res,
      new THREE.MeshStandardMaterial({
        color: 0x111722,
        roughness: 0.26,
        metalness: 0.42,
        envMapIntensity: 1.15
      })
    );
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.y = -0.005;
    scene.add(floor);

    const ringGeo = trackGeo(this.res, new THREE.RingGeometry(2.42, 2.48, 48));
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = trackMat(
      this.res,
      new THREE.MeshBasicMaterial({
        color: 0xe6b86a,
        transparent: true,
        opacity: 0.42
      })
    );
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.002;
    scene.add(ring);

    const cam = new THREE.PerspectiveCamera(30, W / H, 0.2, 45);
    cam.position.set(-3.35, 1.28, -4.25);
    cam.lookAt(0.06, 0.56, 0.04);

    const rt = new THREE.WebGLRenderTarget(W, H, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true
    });
    rt.texture.colorSpace = THREE.SRGBColorSpace;

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    this.thumbScene = scene;
    this.thumbCamera = cam;
    this.thumbTarget = rt;
    this.thumbPixels = new Uint8Array(W * H * 4);
    this.thumbCanvas = canvas;
    this.thumbCtx = ctx;
  }

  /**
   * Renders a real 3D WebGL studio portrait of any CarBuild using the active WebGLRenderer
   * (zero second WebGL context!) and caches the resulting WebP/PNG data URL.
   */
  public renderCarThumbnail(car: CarBuild): string {
    const key = this.getCarThumbnailKey(car);
    const cached = this.thumbCache.get(key);
    if (cached) return cached;
    if (this.disposed) return '';

    this.ensureThumbStudio();
    if (!this.thumbScene || !this.thumbCamera || !this.thumbTarget || !this.thumbCtx || !this.thumbCanvas || !this.thumbPixels) {
      return '';
    }

    const W = this.thumbTarget.width;
    const H = this.thumbTarget.height;
    const rig = buildCarMesh(car, {
      detailLevel: 'low',
      fresnelEnabled: true,
      contactAO: true
    }) as MaybeDisposableCarRig;
    rig.spinWheels(0, -0.22);
    rig.setExhaustState(true, false, false, false, 1.0, false);
    this.thumbScene.add(rig.root);

    const prevTarget = this.renderer.getRenderTarget();
    const prevXr = this.renderer.xr.enabled;
    const prevShadowAuto = this.renderer.shadowMap.autoUpdate;
    try {
      this.renderer.xr.enabled = false;
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.setRenderTarget(this.thumbTarget);
      this.renderer.clear(true, true, true);
      this.renderer.render(this.thumbScene, this.thumbCamera);
      this.renderer.readRenderTargetPixels(this.thumbTarget, 0, 0, W, H, this.thumbPixels);
    } finally {
      this.renderer.setRenderTarget(prevTarget);
      this.renderer.xr.enabled = prevXr;
      this.renderer.shadowMap.autoUpdate = prevShadowAuto;
      this.thumbScene.remove(rig.root);
      if (typeof rig.dispose === 'function') {
        rig.dispose();
      } else {
        disposeObjectHierarchy(rig.root);
      }
    }

    // Flip WebGL bottom-up rows into top-down 2D Canvas ImageData
    const imgData = this.thumbCtx.createImageData(W, H);
    const dst = imgData.data;
    const src = this.thumbPixels;
    const rowBytes = W * 4;
    for (let y = 0; y < H; y++) {
      const srcRow = (H - 1 - y) * rowBytes;
      const dstRow = y * rowBytes;
      dst.set(src.subarray(srcRow, srcRow + rowBytes), dstRow);
    }
    this.thumbCtx.putImageData(imgData, 0, 0);

    let url = this.thumbCanvas.toDataURL('image/webp', 0.88);
    if (!url.startsWith('data:image/webp')) {
      url = this.thumbCanvas.toDataURL('image/png');
    }
    this.thumbCache.set(key, url);
    return url;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.renderer.domElement.style.display = visible ? 'block' : 'none';
    if (visible) {
      this.lastTs = performance.now();
      this.onResize();
    }
  }

  private animate = () => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);

    const now = performance.now();
    const dtMs = Math.min(100, Math.max(1, now - this.lastTs));
    const dt = dtMs * 0.001;
    this.lastTs = now;

    if (!this.visible) return;
    this.elapsed += dt;

    if (!this.dragging && this.autoOrbit) {
      this.targetAngle += dt * 0.14;
    }

    // Living studio clearcoat highlight sweep across the 3D sculpted bodywork
    this.sweepKeyLight.position.set(
      Math.sin(this.elapsed * 0.52) * 2.85,
      4.55 + Math.sin(this.elapsed * 0.84) * 0.22,
      Math.cos(this.elapsed * 0.37) * 2.45
    );
    if (this.carRig) {
      this.carRig.setExhaustState(true, false, false, false, this.elapsed, false);
    }

    const lerpRate = 1 - Math.exp(-6.5 * dt);
    this.angle += (this.targetAngle - this.angle) * lerpRate;
    this.pitch += (this.targetPitch - this.pitch) * lerpRate;
    this.distance += (this.targetDistance - this.distance) * lerpRate;
    this.lookAt.lerp(this.targetLookAt, lerpRate);

    // Smoothly frame car: shift left of side drawer on desktop/landscape, or lift upward above bottom-sheet drawer in portrait
    const aspect = this.viewW / Math.max(1, this.viewH);
    const isPortrait = aspect < 0.98;
    const desiredDrawerX = this.drawerOpen && !isPortrait && this.viewW >= 540
      ? Math.min(198, this.viewW * 0.20)
      : 0;
    const desiredDrawerY = this.drawerOpen && isPortrait
      ? Math.round(this.viewH * 0.21)
      : 0;

    if (
      Math.abs(desiredDrawerX - this.drawerOffsetPx) > 0.25 ||
      Math.abs(desiredDrawerY - this.drawerOffsetY) > 0.25
    ) {
      this.drawerOffsetPx += (desiredDrawerX - this.drawerOffsetPx) * lerpRate;
      this.drawerOffsetY += (desiredDrawerY - this.drawerOffsetY) * lerpRate;
      if (Math.abs(this.drawerOffsetPx) > 0.5 || Math.abs(this.drawerOffsetY) > 0.5) {
        this.camera.setViewOffset(
          this.viewW,
          this.viewH,
          this.drawerOffsetPx,
          this.drawerOffsetY,
          this.viewW,
          this.viewH
        );
      } else {
        this.drawerOffsetPx = 0;
        this.drawerOffsetY = 0;
        this.camera.clearViewOffset();
      }
      this.camera.updateProjectionMatrix();
    }

    // Automatically pull camera back on narrow portrait viewports so nose & rear wing fit 100% centered
    const aspectDistScale =
      aspect < 1.32
        ? THREE.MathUtils.clamp(1.16 / Math.sqrt(Math.max(0.40, aspect)), 1.0, 1.72)
        : this.viewH < 420
          ? 1.12
          : 1.0;
    const effDist = this.distance * aspectDistScale;
    const horizDist = effDist * Math.cos(this.pitch);
    const camX = this.lookAt.x + Math.sin(this.angle) * horizDist;
    const camY = Math.max(0.28, this.lookAt.y + Math.sin(this.pitch) * effDist);
    const camZ = this.lookAt.z + Math.cos(this.angle) * horizDist;
    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(this.lookAt);

    this.oceanHandle.update(this.elapsed);
    this.pineWindUniform.value = this.elapsed;
    this.grassWindUniform.value = this.elapsed;
    this.atmosphere?.update(this.camera.position, this.elapsed);

    this.post.render();
    this.perfMonitor.recordFrame(dtMs, this.renderer);
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.onDown);
    dom.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('resize', this.onResize);

    if (this.carRig) {
      this.scene.remove(this.carRig.root);
      if (typeof this.carRig.dispose === 'function') {
        this.carRig.dispose();
      } else {
        disposeObjectHierarchy(this.carRig.root);
      }
      this.carRig = null;
      this.carGroup = null;
    }

    if (this.thumbTarget) {
      this.thumbTarget.dispose();
      this.thumbTarget = null;
    }
    this.thumbScene = null;
    this.thumbCamera = null;
    this.thumbPixels = null;
    this.thumbCanvas = null;
    this.thumbCtx = null;
    this.thumbCache.clear();

    if (this.atmosphere) {
      this.scene.remove(this.atmosphere.skyGroup);
      disposeObjectHierarchy(this.atmosphere.skyGroup);
      this.atmosphere = null;
    }

    if (this.envTex) {
      this.envTex.dispose();
      this.envTex = null;
    }

    for (const geo of this.res.geometries) geo.dispose();
    for (const mat of this.res.materials) mat.dispose();
    for (const tex of this.res.textures) tex.dispose();

    this.post.dispose();
    this.renderer.dispose();
    dom.remove();
  }
}
