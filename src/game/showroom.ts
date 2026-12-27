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
  getAsphaltTextures,
  getBrushedMetalTextures,
  getCarbonTextures,
  getCliffRockTextures,
  getDirtShoulderTextures,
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

export type ShowroomTimeOfDay = 'sunrise' | 'day' | 'sunset';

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
const CLIFF_BASE_COLOR = 0x8d674a;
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
    skyTop: 0x2d74cc,
    skyHorizon: 0xd6ebfc,
    fogColor: 0xc8deef,
    groundColor: 0x5c646b,
    sunColor: 0xfff4dc,
    sunIntensity: 2.35,
    sunPos: new THREE.Vector3(24, 28, -18),
    hemiSky: 0xcfe7ff,
    hemiGround: 0x626b70,
    hemiIntensity: 0.92,
    bayFillColor: 0x9ecbf2,
    bayFillIntensity: 0.42,
    sssHex: 0xa7d96c,
    bayLightEmissive: 1.05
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
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.78)';
  ctx.lineWidth = 10;
  ctx.strokeRect(218, 128, 588, 768);

  // Crisp subtle corner L-accents in Apex orange
  ctx.strokeStyle = 'rgba(249, 115, 22, 0.92)';
  ctx.lineWidth = 14;
  const arm = 76;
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

  // Subtle front stop hash line
  ctx.fillStyle = 'rgba(249, 115, 22, 0.85)';
  ctx.fillRect(280, 166, 464, 14);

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
  ctx.fillStyle = '#0f141c';
  ctx.fillRect(0, 0, 1024, 192);

  // Subtle brushed horizontal grain
  ctx.fillStyle = 'rgba(255,255,255,0.03)';
  for (let y = 0; y < 192; y += 4) {
    ctx.fillRect(0, y, 1024, 1);
  }

  ctx.fillStyle = '#f97316';
  ctx.fillRect(72, 142, 880, 6);

  ctx.fillStyle = '#f1f5f9';
  ctx.font = '700 72px system-ui, -apple-system, sans-serif';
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

function createBarkTexture(res: LocalResources): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const n = fbm2D(x / 10, y / 34, 3, 5101);
      const fine = seededHash2D(x, y, 5113);
      const s = 0.65 + n * 0.55 + (fine - 0.5) * 0.14;
      const idx = (y * 128 + x) * 4;
      img.data[idx] = Math.min(255, Math.round(92 * s));
      img.data[idx + 1] = Math.min(255, Math.round(62 * s));
      img.data[idx + 2] = Math.min(255, Math.round(42 * s));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return trackTex(res, tex);
}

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
    // Lower wide drooping bough whorl (proportional to showroom trunks)
    { x: 0.85, y: 2.35, z: 0.2, rx: 1.72, ry: 0.72, rz: 1.45, rotY: 0.2, tilt: 0.14, shade: 0.74, seed: 11 },
    { x: -0.74, y: 2.52, z: 0.58, rx: 1.62, ry: 0.68, rz: 1.35, rotY: 2.2, tilt: 0.12, shade: 0.77, seed: 23 },
    { x: -0.14, y: 2.75, z: -0.84, rx: 1.65, ry: 0.70, rz: 1.40, rotY: 4.3, tilt: 0.15, shade: 0.75, seed: 37 },
    // Mid-crown asymmetric lateral boughs
    { x: 0.52, y: 3.92, z: -0.55, rx: 1.45, ry: 0.74, rz: 1.25, rotY: 1.0, tilt: 0.08, shade: 0.90, seed: 53 },
    { x: -0.56, y: 4.18, z: 0.36, rx: 1.38, ry: 0.72, rz: 1.18, rotY: 3.4, tilt: 0.09, shade: 0.93, seed: 67 },
    { x: 0.12, y: 4.60, z: 0.46, rx: 1.22, ry: 0.70, rz: 1.08, rotY: 5.1, tilt: 0.06, shade: 0.99, seed: 83 },
    // Sunlit asymmetric upper needle tuft
    { x: 0.06, y: 5.65, z: -0.05, rx: 1.12, ry: 1.02, rz: 1.04, rotY: 0.6, tilt: 0.03, shade: 1.09, seed: 97 }
  ];

  for (const cl of clusters) {
    const geo = new THREE.IcosahedronGeometry(1.0, 1);
    const pAttr = geo.attributes.position as THREE.BufferAttribute;
    const cols = new Float32Array(pAttr.count * 3);
    for (let i = 0; i < pAttr.count; i++) {
      let x = pAttr.getX(i);
      let y = pAttr.getY(i);
      let z = pAttr.getZ(i);

      const ang = Math.atan2(z, x);
      const lobe = 0.82 + 0.28 * Math.sin(ang * 5.0 + cl.seed) * (1.0 - Math.abs(y) * 0.65);
      const jitter = 0.88 + 0.26 * fbm2D(x * 1.9 + cl.seed, z * 1.9 + y * 1.3, 2, 4100 + cl.seed * 7);
      const droop = y < 0 ? Math.hypot(x, z) * -0.18 : 0;

      x *= cl.rx * lobe * jitter;
      y = (y * cl.ry + droop) * (y < -0.2 ? 0.72 : 1.0);
      z *= cl.rz * lobe * jitter;
      pAttr.setXYZ(i, x, y, z);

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

function createStratifiedRidgeGeometry(res: LocalResources, seed: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const tiers = [
    { rx: 1.0, rz: 0.55, h: 0.42, y: 0.18 },
    { rx: 0.8, rz: 0.46, h: 0.36, y: 0.50 },
    { rx: 0.58, rz: 0.36, h: 0.28, y: 0.78 }
  ];
  for (let l = 0; l < tiers.length; l++) {
    const sp = tiers[l];
    const cyl = new THREE.CylinderGeometry(sp.rx * 0.86, sp.rx, sp.h, 18, 2);
    const pAttr = cyl.attributes.position as THREE.BufferAttribute;
    const uvAttr = cyl.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pAttr.count; i++) {
      const x = pAttr.getX(i);
      const y = pAttr.getY(i);
      const z = pAttr.getZ(i);
      const ang = Math.atan2(z, x);
      const rad = Math.hypot(x, z);
      if (rad > 0.02) {
        const n = fbm2D(Math.cos(ang) * 2.0 + seed * 3.7, Math.sin(ang) * 2.0 + l * 1.4, 3, 4421 + seed * 19);
        const step = Math.sin((y + sp.y) * 14) * 0.024;
        const sr = 0.82 + n * 0.28 + step;
        pAttr.setXYZ(i, x * sr, y + (n - 0.5) * 0.04, z * (sp.rz / sp.rx) * sr);
      }
      uvAttr.setXY(i, (ang / (Math.PI * 2) + 0.5) * 2.4, (y + sp.y) * 1.4);
    }
    cyl.translate((seededHash2D(l, seed, 4481) - 0.5) * 0.05, sp.y, 0);
    cyl.computeVertexNormals();
    parts.push(cyl);
  }
  const merged = mergeSimpleGeometries(parts);
  for (const p of parts) p.dispose();
  return trackGeo(res, merged);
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
  private quality: QualityConfig;
  private perfMonitor: PerformanceMonitor;
  private post: PostPipelineHandle;
  private atmosphere: AtmosphereHandle | null = null;
  private envTex: THREE.Texture | null = null;
  private oceanHandle: CausticOceanHandle;
  private pineLeavesMat: THREE.MeshStandardMaterial;
  private ridgeMat: THREE.MeshStandardMaterial;
  private res: LocalResources = { textures: [], geometries: [], materials: [] };

  private carRig: MaybeDisposableCarRig | null = null;
  private carGroup: THREE.Group | null = null;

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

    // Sunlit coastal daylight rig
    const spec = TOD_LIGHTING[this.timeOfDay];
    this.hemi = new THREE.HemisphereLight(spec.hemiSky, spec.hemiGround, spec.hemiIntensity);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(spec.sunColor, spec.sunIntensity);
    this.sun.position.copy(spec.sunPos);
    configureSunShadow(this.sun, this.quality, 16);
    this.scene.add(this.sun);

    // Subtle cool sky bounce fill from opposite bay side
    this.bayFill = new THREE.DirectionalLight(spec.bayFillColor, spec.bayFillIntensity);
    this.bayFill.position.set(-18, 9, 14);
    this.scene.add(this.bayFill);

    // Atmosphere & realistic outdoor HDR PMREM reflections
    this.rebuildAtmosphereAndEnv();

    // Shared PBR textures from pbrMaterials.ts
    const paddockTex = getAsphaltTextures('paddock');
    const dirtTex = getDirtShoulderTextures();
    const cliffTex = getCliffRockTextures(CLIFF_BASE_COLOR);
    const stoneWallTex = getCliffRockTextures(0x887867);
    const brushedTex = getBrushedMetalTextures();
    const carbonTex = getCarbonTextures();

    // Bespoke architectural textures (disposed cleanly on unmount)
    const concreteTex = createConcreteTexture(this.res);
    const bayMarkTex = createBayMarkingsTexture(this.res);
    const fasciaTex = createFasciaSignTexture(this.res);
    const pitCurbTex = createPitCurbTexture(this.res);
    const barkTex = createBarkTexture(this.res);

    const asphaltMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: paddockTex.map,
      normalMap: paddockTex.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: paddockTex.roughnessMap,
      roughness: 1.0,
      aoMap: paddockTex.aoMap,
      aoMapIntensity: 0.78,
      metalness: 0.05
    }));

    const dirtMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: dirtTex.map,
      normalMap: dirtTex.normalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughnessMap: dirtTex.roughnessMap,
      roughness: 1.0,
      aoMap: dirtTex.aoMap,
      aoMapIntensity: 0.75,
      metalness: 0.02
    }));

    const concreteMat = trackMat(this.res, new THREE.MeshStandardMaterial({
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
      metalness: 0.86
    }));

    const carbonMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: carbonTex.map,
      normalMap: carbonTex.normalMap,
      roughnessMap: carbonTex.roughnessMap,
      roughness: 1.0,
      aoMap: carbonTex.aoMap,
      aoMapIntensity: 0.7,
      metalness: 0.4
    }));

    const darkSteelMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0x1e242e,
      metalness: 0.8,
      roughness: 0.34
    }));

    const garageGlassMat = trackMat(this.res, new THREE.MeshPhysicalMaterial({
      color: 0x142233,
      metalness: 0.14,
      roughness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      reflectivity: 1.0,
      transparent: true,
      opacity: 0.76
    }));

    // 1) PBR Asphalt Paddock Forecourt (flush up to z = -16.8 overlook wall — NO turntable circle!)
    const forecourtGeo = trackGeo(this.res, new THREE.PlaneGeometry(54, 38));
    scalePlaneUVs(forecourtGeo, 10, 7.2);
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

    // Pit-lane sidewalk concrete apron in front of the modernist garage pavilion
    const apronGeo = trackGeo(this.res, new THREE.BoxGeometry(34, 0.16, 10.5));
    const apron = new THREE.Mesh(apronGeo, concreteMat);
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

    // Warm recessed ceiling strip lights visible faintly through garage bay glass
    this.bayLightMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0xffedd5,
      emissive: 0xfde68a,
      emissiveIntensity: spec.bayLightEmissive,
      roughness: 0.25
    }));
    const bayLightMat = this.bayLightMat;
    for (const bx of [-8.8, 0, 8.8]) {
      const strip = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(5.2, 0.1, 0.35)), bayLightMat);
      strip.position.set(bx, 4.6, -1.6);
      pavilion.add(strip);
    }

    // Architectural concrete side shear walls & top parapet band
    const wallLeft = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(2.2, 5.4, 7.6)), concreteMat);
    wallLeft.position.set(-14.2, 2.7, 0.2);
    wallLeft.castShadow = true;
    wallLeft.receiveShadow = true;
    pavilion.add(wallLeft);

    const wallRight = wallLeft.clone();
    wallRight.position.x = 14.2;
    pavilion.add(wallRight);

    // Tinted glass garage bay windows + dark anodized vertical mullions
    const glassGeo = trackGeo(this.res, new THREE.BoxGeometry(7.9, 4.5, 0.12));
    const mullionGeo = trackGeo(this.res, new THREE.BoxGeometry(0.28, 4.9, 0.34));
    for (const bx of [-8.8, 0, 8.8]) {
      const gl = new THREE.Mesh(glassGeo, garageGlassMat);
      gl.position.set(bx, 2.25, -2.55);
      pavilion.add(gl);
    }
    for (const mx of [-12.9, -4.4, 4.4, 12.9]) {
      const col = new THREE.Mesh(mullionGeo, darkSteelMat);
      col.position.set(mx, 2.45, -2.6);
      pavilion.add(col);
    }

    // Cantilevered brushed-aluminum canopy overhang (reaches z = +10.2 world, height 4.9m!)
    const canopyGeo = trackGeo(this.res, new THREE.BoxGeometry(33.2, 0.62, 11.4));
    const canopy = new THREE.Mesh(canopyGeo, aluminumMat);
    canopy.position.set(0, 5.15, -1.5);
    canopy.castShadow = true;
    canopy.receiveShadow = true;
    pavilion.add(canopy);

    // Subtle carbon-fiber soffit trim band along front edge
    const trim = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(33.4, 0.22, 0.35)), carbonMat);
    trim.position.set(0, 4.82, -7.12);
    pavilion.add(trim);

    // Clean minimalist architectural fascia sign ("APEX HORIZON")
    const signMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: fasciaTex,
      roughness: 0.36,
      metalness: 0.22,
      emissiveMap: fasciaTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.18
    }));
    const signBoard = new THREE.Mesh(trackGeo(this.res, new THREE.PlaneGeometry(11.2, 2.1)), signMat);
    signBoard.rotation.y = Math.PI;
    signBoard.position.set(0, 5.95, -7.08);
    pavilion.add(signBoard);

    const signBack = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(11.6, 2.3, 0.32)), darkSteelMat);
    signBack.position.set(0, 5.95, -6.9);
    pavilion.add(signBack);

    // Concrete colonnade support columns near z = +12.4 world (clear of 10.5m orbit!)
    const colGeo = trackGeo(this.res, new THREE.CylinderGeometry(0.24, 0.28, 4.9, 12));
    const baseCollarGeo = trackGeo(this.res, new THREE.CylinderGeometry(0.36, 0.4, 0.28, 12));
    for (const cx of [-13.2, -4.4, 4.4, 13.2]) {
      const cMesh = new THREE.Mesh(colGeo, concreteMat);
      cMesh.position.set(cx, 2.45, -3.6);
      cMesh.castShadow = true;
      cMesh.receiveShadow = true;
      pavilion.add(cMesh);

      const collar = new THREE.Mesh(baseCollarGeo, darkSteelMat);
      collar.position.set(cx, 0.14, -3.6);
      pavilion.add(collar);
    }

    // Warm recessed canopy accent strip lighting under front fascia
    const canopyStrip = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(29.0, 0.08, 0.18)), bayLightMat);
    canopyStrip.position.set(0, 4.82, -6.4);
    pavilion.add(canopyStrip);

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

    // 3) Scenic Stone Retaining Wall & Coastal Overlook Guardrail (radius >= 16m, completely unobstructed!)
    const stoneWallMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: stoneWallTex.map,
      normalMap: stoneWallTex.normalMap,
      normalScale: new THREE.Vector2(1.2, 1.2),
      roughnessMap: stoneWallTex.roughnessMap,
      roughness: 1.0,
      aoMap: stoneWallTex.aoMap,
      aoMapIntensity: 0.85,
      metalness: 0.02
    }));

    const wallGeo = trackGeo(this.res, new THREE.BoxGeometry(48, 1.05, 0.78));
    scalePlaneUVs(wallGeo, 9, 1);
    const frontWall = new THREE.Mesh(wallGeo, stoneWallMat);
    frontWall.position.set(0, 0.525, -16.8);
    frontWall.castShadow = true;
    frontWall.receiveShadow = true;
    this.scene.add(frontWall);

    // Brushed steel coastal overlook top rail + vertical stanchions
    const railBar = new THREE.Mesh(trackGeo(this.res, new THREE.BoxGeometry(48.2, 0.08, 0.1)), aluminumMat);
    railBar.position.set(0, 1.38, -16.8);
    this.scene.add(railBar);
    const stGeo = trackGeo(this.res, new THREE.BoxGeometry(0.08, 0.42, 0.08));
    for (let sx = -22; sx <= 22; sx += 3.6) {
      const st = new THREE.Mesh(stGeo, darkSteelMat);
      st.position.set(sx, 1.18, -16.8);
      this.scene.add(st);
    }

    // Coastal cliff face dropping beneath the overlook terrace down into the ocean
    const bluffGeo = trackGeo(this.res, new THREE.BoxGeometry(110, 26, 20));
    scalePlaneUVs(bluffGeo, 6, 3);
    const cliffMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: cliffTex.map,
      normalMap: cliffTex.normalMap,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughnessMap: cliffTex.roughnessMap,
      roughness: 1.0,
      aoMap: cliffTex.aoMap,
      aoMapIntensity: 0.85,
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
    const oceanSeg = this.quality.preset === 'performance' ? 24 : 48;
    const oceanGeo = trackGeo(this.res, new THREE.PlaneGeometry(1800, 1400, oceanSeg, oceanSeg));
    oceanGeo.rotateX(-Math.PI / 2);
    const ocean = new THREE.Mesh(oceanGeo, this.oceanHandle.material);
    ocean.position.set(0, -24, -460);
    this.scene.add(ocean);

    // 5) Distant Stratified Mountain Ridges (NO green cone hills!)
    this.ridgeMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: cliffTex.map,
      normalMap: cliffTex.normalMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughnessMap: cliffTex.roughnessMap,
      roughness: 1.0,
      aoMap: cliffTex.aoMap,
      aoMapIntensity: 0.8,
      metalness: 0.02
    }));
    applyVolumetricHaze(this.ridgeMat, this.quality.volumetricFog, FOG_COLOR, SUN_DIR);

    const ridgeGeoA = createStratifiedRidgeGeometry(this.res, 1);
    const ridgeGeoB = createStratifiedRidgeGeometry(this.res, 2);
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

    // 6) Multi-Tier Sculpted Pine Trees with Backlit Foliage SSS flanking the overlook
    const trunkGeo = trackGeo(this.res, new THREE.CylinderGeometry(0.18, 0.32, 3.2, 7));
    const trunkMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      map: barkTex,
      roughness: 0.94,
      metalness: 0.01
    }));
    const crownGeo = createPineCrownGeometry(this.res);
    this.pineLeavesMat = trackMat(this.res, new THREE.MeshStandardMaterial({
      color: 0x2f6038,
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.02
    }));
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
      const ty = tz < -19 ? -3.8 : -0.1;
      dummy.position.set(tx, ty + 1.5 * sc, tz);
      dummy.scale.setScalar(sc);
      dummy.rotation.set(0, i * 1.1, 0);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);

      dummy.position.set(tx, ty, tz);
      dummy.rotation.set((seededHash2D(i, 1, 901) - 0.5) * 0.04, i * 1.1, (seededHash2D(i, 2, 907) - 0.5) * 0.04);
      dummy.updateMatrix();
      crowns.setMatrixAt(i, dummy.matrix);
    });
    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    crowns.castShadow = this.quality.shadowEnabled;
    crowns.receiveShadow = true;
    this.scene.add(trunks, crowns);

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
      timeOfDay: this.timeOfDay
    });
    this.scene.environment = this.envTex;

    this.atmosphere = setupAtmosphere(this.scene, {
      skyTop: spec.skyTop,
      skyHorizon: spec.skyHorizon,
      fogColor: spec.fogColor,
      sunPos: spec.sunPos,
      quality: this.quality,
      timeOfDay: this.timeOfDay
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
    if (Math.abs(this.drawerOffsetPx) > 0.5) {
      this.camera.setViewOffset(w, h, this.drawerOffsetPx, 0, w, h);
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
    this.carRig = rig;
    this.carGroup = rig.root;
    this.scene.add(this.carGroup);

    if (this.activePreset === 'wheel' && !this.wheelUnlocked) {
      const spec = this.getPresetSpec('wheel');
      this.targetLookAt.copy(spec.target);
    }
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

    const lerpRate = 1 - Math.exp(-6.5 * dt);
    this.angle += (this.targetAngle - this.angle) * lerpRate;
    this.pitch += (this.targetPitch - this.pitch) * lerpRate;
    this.distance += (this.targetDistance - this.distance) * lerpRate;
    this.lookAt.lerp(this.targetLookAt, lerpRate);

    // Smoothly frame car left of the right-side customization drawer (.drawer-panel max 390px)
    const desiredDrawerPx = this.drawerOpen && this.viewW >= 720
      ? Math.min(198, this.viewW * 0.165)
      : 0;
    if (Math.abs(desiredDrawerPx - this.drawerOffsetPx) > 0.25) {
      this.drawerOffsetPx += (desiredDrawerPx - this.drawerOffsetPx) * lerpRate;
      if (Math.abs(this.drawerOffsetPx) > 0.5) {
        this.camera.setViewOffset(this.viewW, this.viewH, this.drawerOffsetPx, 0, this.viewW, this.viewH);
      } else {
        this.drawerOffsetPx = 0;
        this.camera.clearViewOffset();
      }
      this.camera.updateProjectionMatrix();
    }

    const horizDist = this.distance * Math.cos(this.pitch);
    const camX = this.lookAt.x + Math.sin(this.angle) * horizDist;
    const camY = Math.max(0.28, this.lookAt.y + Math.sin(this.pitch) * this.distance);
    const camZ = this.lookAt.z + Math.cos(this.angle) * horizDist;
    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(this.lookAt);

    this.oceanHandle.update(this.elapsed);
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
