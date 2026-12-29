import * as THREE from 'three';
import type { TrackId } from './catalog';
import {
  applyVolumetricHaze,
  seededHash2D,
  type TimeOfDay,
  type WeatherMode
} from './pbrMaterials';
import { createInstancedStreetlampCones } from './planarReflection';
import type { QualityConfig } from './quality';
import type { TrackSample } from './trackBuilder';

export interface UrbanDistrictBuildInput {
  trackId: TrackId;
  group: THREE.Group;
  visualSamples: TrackSample[];
  sampleVisualAt: (s: number) => TrackSample;
  evalTerrain: (x: number, z: number) => { h: number; roadDist: number };
  totalLength: number;
  finishS: number;
  isClosedLoop: boolean;
  coastSide: -1 | 1;
  skywayRange: [number, number];
  tunnelRange: [number, number];
  fogColor: number;
  quality: QualityConfig;
  lampHeadPositions: THREE.Vector3[];
}

export interface UrbanDistrictHandle {
  setMood: (
    tod: TimeOfDay,
    weather: WeatherMode,
    fogColor: number,
    sunDir: THREE.Vector3
  ) => void;
  update: (timeSec: number) => void;
  dispose: () => void;
}

interface FacadePBRMaps {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  emissiveMap: THREE.Texture;
}

function makeFallbackDataTex(r: number, g: number, b: number, a = 255, srgb = false): THREE.DataTexture {
  const data = new Uint8Array([
    r, g, b, a, r, g, b, a,
    r, g, b, a, r, g, b, a
  ]);
  const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createNormalMapFromHeight(
  heightField: Float32Array,
  w: number,
  h: number,
  strength: number
): THREE.DataTexture {
  const rgba = new Uint8Array(w * h * 4);
  const sampleH = (x: number, y: number): number => {
    const wx = ((x % w) + w) % w;
    const wy = ((y % h) + h) % h;
    return heightField[wy * w + wx];
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = sampleH(x - 1, y - 1);
      const tc = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const ml = sampleH(x - 1, y);
      const mr = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const bc = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);

      const dX = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dY = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const invLen = 1 / Math.hypot(dX, dY, 1);
      const nx = -dX * invLen;
      const ny = -dY * invLen;
      const nz = invLen;

      const idx = (y * w + x) * 4;
      rgba[idx] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
      rgba[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(rgba, w, h, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createFacadeArchetypeMaps(
  archetype: 'curtain_wall' | 'stone_residential' | 'graphite_commercial',
  seedBase: number,
  disposables: THREE.Texture[]
): FacadePBRMaps {
  if (typeof document === 'undefined') {
    const map = makeFallbackDataTex(48, 56, 68, 255, true);
    const normalMap = makeFallbackDataTex(128, 128, 255, 255, false);
    const roughnessMap = makeFallbackDataTex(64, 64, 64, 255, false);
    const emissiveMap = makeFallbackDataTex(40, 30, 18, 255, true);
    disposables.push(map, normalMap, roughnessMap, emissiveMap);
    return { map, normalMap, roughnessMap, emissiveMap };
  }

  const w = 512;
  const h = 1024;

  const albCanvas = document.createElement('canvas');
  albCanvas.width = w;
  albCanvas.height = h;
  const albCtx = albCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = w;
  roughCanvas.height = h;
  const roughCtx = roughCanvas.getContext('2d')!;

  const emCanvas = document.createElement('canvas');
  emCanvas.width = w;
  emCanvas.height = h;
  const emCtx = emCanvas.getContext('2d')!;

  const heightField = new Float32Array(w * h);

  // Base structural cladding background
  if (archetype === 'curtain_wall') {
    albCtx.fillStyle = '#1b2430';
    roughCtx.fillStyle = '#787878'; // ~0.47 aluminum/spandrel
  } else if (archetype === 'stone_residential') {
    albCtx.fillStyle = '#8b8378';
    roughCtx.fillStyle = '#c6c6c6'; // ~0.78 honed travertine precast stone
  } else {
    albCtx.fillStyle = '#262930';
    roughCtx.fillStyle = '#8c8c8c'; // ~0.55 brushed dark graphite metal
  }
  albCtx.fillRect(0, 0, w, h);
  roughCtx.fillRect(0, 0, w, h);
  emCtx.fillStyle = '#000000';
  emCtx.fillRect(0, 0, w, h);

  // Subtle architectural panel grain in cladding
  for (let y = 0; y < h; y += 4) {
    const band = seededHash2D(y, 3, seedBase + 11);
    if (archetype === 'stone_residential') {
      const tone = Math.round(128 + (band - 0.5) * 20);
      albCtx.fillStyle = `rgba(${tone + 10}, ${tone + 3}, ${tone - 6}, 0.25)`;
      albCtx.fillRect(0, y, w, 4);
    } else {
      const tone = Math.round(30 + (band - 0.5) * 12);
      albCtx.fillStyle = `rgba(${tone}, ${tone + 5}, ${tone + 12}, 0.22)`;
      albCtx.fillRect(0, y, w, 4);
    }
  }

  const floors = archetype === 'curtain_wall' ? 16 : archetype === 'stone_residential' ? 14 : 15;
  const cols = archetype === 'curtain_wall' ? 8 : archetype === 'stone_residential' ? 6 : 10;
  const cellH = h / floors;
  const cellW = w / cols;

  for (let fy = 0; fy < floors; fy++) {
    const y0 = Math.round(fy * cellH);
    const floorLitProb = seededHash2D(fy, 91, seedBase + 37);
    const spandrelH =
      archetype === 'curtain_wall'
        ? Math.round(cellH * 0.24)
        : archetype === 'stone_residential'
          ? Math.round(cellH * 0.34)
          : Math.round(cellH * 0.28);

    // Horizontal structural spandrel beam & slab joint
    albCtx.fillStyle =
      archetype === 'curtain_wall'
        ? '#121821'
        : archetype === 'stone_residential'
          ? '#756d63'
          : '#1c1f26';
    albCtx.fillRect(0, y0, w, spandrelH);
    albCtx.fillStyle = 'rgba(0,0,0,0.42)';
    albCtx.fillRect(0, y0 + spandrelH - 2, w, 2);

    roughCtx.fillStyle = archetype === 'stone_residential' ? '#cecece' : '#969696';
    roughCtx.fillRect(0, y0, w, spandrelH);

    // Fill raised spandrel relief into heightField
    for (let py = y0; py < Math.min(h, y0 + spandrelH); py++) {
      const edgegroove = py === y0 || py === y0 + spandrelH - 1 ? 0.35 : 0.85;
      for (let px = 0; px < w; px++) {
        heightField[py * w + px] = edgegroove;
      }
    }

    for (let cx = 0; cx < cols; cx++) {
      const x0 = Math.round(cx * cellW);
      const mullionW =
        archetype === 'curtain_wall' ? 6 : archetype === 'stone_residential' ? 14 : 9;
      const winX = x0 + Math.floor(mullionW * 0.5);
      const winY = y0 + spandrelH + 2;
      const winW = Math.max(8, Math.round(cellW - mullionW));
      const winH = Math.max(10, Math.round(cellH - spandrelH - 4));

      // Vertical mullion / stone pier relief
      for (let py = y0 + spandrelH; py < Math.min(h, Math.round((fy + 1) * cellH)); py++) {
        for (let px = x0; px < Math.min(w, Math.round((cx + 1) * cellW)); px++) {
          const inGlass = px >= winX && px < winX + winW && py >= winY && py < winY + winH;
          heightField[py * w + px] = inGlass ? 0.12 : 0.92;
        }
      }

      // Low-roughness architectural glazing in roughnessMap (0.07..0.12)
      roughCtx.fillStyle = '#181818';
      roughCtx.fillRect(winX, winY, winW, winH);

      // Daytime architectural glass pane with subtle interior curtain/slab depth
      const roomSeed = seededHash2D(cx + fy * 17, fy, seedBase + 103);
      const tintShift = Math.round((roomSeed - 0.5) * 14);
      const gGrad = albCtx.createLinearGradient(winX, winY, winX, winY + winH);
      if (archetype === 'curtain_wall') {
        gGrad.addColorStop(0, `rgb(${24 + tintShift}, ${38 + tintShift}, ${52 + tintShift})`);
        gGrad.addColorStop(0.55, `rgb(${18 + tintShift}, ${30 + tintShift}, ${42 + tintShift})`);
        gGrad.addColorStop(1, `rgb(${32 + tintShift}, ${44 + tintShift}, ${56 + tintShift})`);
      } else if (archetype === 'stone_residential') {
        gGrad.addColorStop(0, `rgb(${28 + tintShift}, ${34 + tintShift}, ${42 + tintShift})`);
        gGrad.addColorStop(1, `rgb(${44 + tintShift}, ${46 + tintShift}, ${48 + tintShift})`);
      } else {
        gGrad.addColorStop(0, `rgb(${22 + tintShift}, ${30 + tintShift}, ${40 + tintShift})`);
        gGrad.addColorStop(1, `rgb(${34 + tintShift}, ${42 + tintShift}, ${52 + tintShift})`);
      }
      albCtx.fillStyle = gGrad;
      albCtx.fillRect(winX, winY, winW, winH);

      // Subtle daytime Venetian blinds / interior ceiling strip
      if (roomSeed > 0.45) {
        const blindRatio = 0.25 + seededHash2D(cx, fy, seedBase + 211) * 0.45;
        albCtx.fillStyle = 'rgba(185, 192, 200, 0.13)';
        albCtx.fillRect(winX + 2, winY + 2, winW - 4, Math.round(winH * blindRatio));
      }

      // Metallic window frame highlight line
      albCtx.strokeStyle =
        archetype === 'stone_residential'
          ? 'rgba(72, 64, 56, 0.75)'
          : 'rgba(148, 163, 184, 0.28)';
      albCtx.lineWidth = 1.5;
      albCtx.strokeRect(winX + 0.5, winY + 0.5, winW - 1, winH - 1);

      // Realistic inhabited nighttime room lighting (warm 2800K-4100K, NO cyan checkerboards!)
      const activeThreshold =
        archetype === 'curtain_wall'
          ? floorLitProb > 0.32
            ? 0.36
            : 0.78
          : archetype === 'stone_residential'
            ? 0.46
            : 0.42;

      if (roomSeed > activeThreshold) {
        const tempSeed = seededHash2D(cx * 3, fy * 7, seedBase + 307);
        const bright = 0.55 + seededHash2D(cx * 5, fy * 11, seedBase + 409) * 0.45;

        // Warm tungsten (2800K) to neutral architectural white (4100K)
        let rCol = 255;
        let gCol = 204;
        let bCol = 138;
        if (archetype === 'curtain_wall' && tempSeed > 0.48) {
          rCol = 242;
          gCol = 228;
          bCol = 198;
        } else if (archetype === 'stone_residential') {
          rCol = 255;
          gCol = Math.round(186 + tempSeed * 34);
          bCol = Math.round(112 + tempSeed * 46);
        } else if (tempSeed > 0.72) {
          rCol = 226;
          gCol = 234;
          bCol = 244;
        }

        const eGrad = emCtx.createLinearGradient(winX, winY, winX, winY + winH);
        eGrad.addColorStop(
          0,
          `rgba(${Math.round(rCol * bright)}, ${Math.round(gCol * bright)}, ${Math.round(bCol * bright)}, 0.96)`
        );
        eGrad.addColorStop(
          0.65,
          `rgba(${Math.round(rCol * bright * 0.74)}, ${Math.round(gCol * bright * 0.72)}, ${Math.round(bCol * bright * 0.68)}, 0.92)`
        );
        eGrad.addColorStop(
          1,
          `rgba(${Math.round(rCol * bright * 0.42)}, ${Math.round(gCol * bright * 0.40)}, ${Math.round(bCol * bright * 0.38)}, 0.90)`
        );
        emCtx.fillStyle = eGrad;
        emCtx.fillRect(winX + 1, winY + 1, winW - 2, winH - 2);

        // Realistic interior blind slats or partition silhouette so windows look like 3D rooms
        if (tempSeed > 0.55) {
          emCtx.fillStyle = 'rgba(12, 16, 22, 0.34)';
          for (let sy = winY + 3; sy < winY + winH * 0.55; sy += 4) {
            emCtx.fillRect(winX + 1, sy, winW - 2, 1.5);
          }
        }
        if (roomSeed > 0.72 && winW > 18) {
          const partX = winX + Math.round(winW * (0.35 + tempSeed * 0.3));
          emCtx.fillStyle = 'rgba(10, 14, 20, 0.55)';
          emCtx.fillRect(partX, winY + Math.round(winH * 0.25), 3, Math.round(winH * 0.75));
        }
      }
    }
  }

  const map = new THREE.CanvasTexture(albCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 8;

  const normalMap = createNormalMapFromHeight(heightField, w, h, 2.4);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;

  const emissiveMap = new THREE.CanvasTexture(emCanvas);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.wrapT = THREE.RepeatWrapping;
  emissiveMap.anisotropy = 8;

  disposables.push(map, normalMap, roughnessMap, emissiveMap);
  return { map, normalMap, roughnessMap, emissiveMap };
}

function createStorefrontPodiumMaps(disposables: THREE.Texture[]): FacadePBRMaps {
  if (typeof document === 'undefined') {
    const map = makeFallbackDataTex(52, 48, 44, 255, true);
    const normalMap = makeFallbackDataTex(128, 128, 255, 255, false);
    const roughnessMap = makeFallbackDataTex(54, 54, 54, 255, false);
    const emissiveMap = makeFallbackDataTex(85, 64, 38, 255, true);
    disposables.push(map, normalMap, roughnessMap, emissiveMap);
    return { map, normalMap, roughnessMap, emissiveMap };
  }

  const w = 512;
  const h = 256;

  const albCanvas = document.createElement('canvas');
  albCanvas.width = w;
  albCanvas.height = h;
  const albCtx = albCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = w;
  roughCanvas.height = h;
  const roughCtx = roughCanvas.getContext('2d')!;

  const emCanvas = document.createElement('canvas');
  emCanvas.width = w;
  emCanvas.height = h;
  const emCtx = emCanvas.getContext('2d')!;

  const heightField = new Float32Array(w * h);
  heightField.fill(0.85);

  // Dark architectural bronze/basalt storefront framing
  albCtx.fillStyle = '#1e2229';
  albCtx.fillRect(0, 0, w, h);
  roughCtx.fillStyle = '#888888';
  roughCtx.fillRect(0, 0, w, h);
  emCtx.fillStyle = '#000000';
  emCtx.fillRect(0, 0, w, h);

  // Upper podium architectural canopy & fascia band
  albCtx.fillStyle = '#14171d';
  albCtx.fillRect(0, 0, w, 54);
  albCtx.fillStyle = '#8c7656';
  albCtx.fillRect(0, 52, w, 4);

  const brandNames = ['ATELIER', 'GALLERIA', 'BAY PLAZA', 'CONCOURS'];
  const bays = 4;
  const bayW = w / bays;

  for (let b = 0; b < bays; b++) {
    const bx = Math.round(b * bayW);
    const gx = bx + 12;
    const gy = 64;
    const gw = Math.round(bayW - 24);
    const gh = 176;

    // Subtle illuminated architectural fascia lettering (restrained warm champagne white)
    albCtx.fillStyle = '#d6c7ae';
    albCtx.font = '600 13px system-ui, sans-serif';
    albCtx.textAlign = 'center';
    albCtx.fillText(brandNames[b % brandNames.length], bx + bayW * 0.5, 33);

    emCtx.fillStyle = 'rgba(248, 232, 202, 0.85)';
    emCtx.font = '600 13px system-ui, sans-serif';
    emCtx.textAlign = 'center';
    emCtx.fillText(brandNames[b % brandNames.length], bx + bayW * 0.5, 33);

    // Recessed storefront showcase glazing
    for (let py = gy; py < gy + gh; py++) {
      for (let px = gx; px < gx + gw; px++) {
        heightField[py * w + px] = 0.14;
      }
    }
    roughCtx.fillStyle = '#161616';
    roughCtx.fillRect(gx, gy, gw, gh);

    // Warm wood/travertine retail showroom interior visible through glass
    const sGrad = albCtx.createLinearGradient(gx, gy, gx, gy + gh);
    sGrad.addColorStop(0, '#4f4234');
    sGrad.addColorStop(0.5, '#3b3228');
    sGrad.addColorStop(1, '#26221e');
    albCtx.fillStyle = sGrad;
    albCtx.fillRect(gx, gy, gw, gh);

    const eGrad = emCtx.createLinearGradient(gx, gy, gx, gy + gh);
    eGrad.addColorStop(0, 'rgba(255, 218, 162, 0.96)');
    eGrad.addColorStop(0.45, 'rgba(238, 192, 132, 0.82)');
    eGrad.addColorStop(1, 'rgba(168, 132, 88, 0.68)');
    emCtx.fillStyle = eGrad;
    emCtx.fillRect(gx + 2, gy + 2, gw - 4, gh - 4);

    // Interior vertical display columns & glass door mullions
    albCtx.fillStyle = '#161920';
    albCtx.fillRect(gx + Math.round(gw * 0.5) - 2, gy, 4, gh);
    emCtx.fillStyle = 'rgba(16, 18, 24, 0.72)';
    emCtx.fillRect(gx + Math.round(gw * 0.5) - 2, gy, 4, gh);
    emCtx.fillRect(gx + 14, gy + 58, 16, gh - 60);
  }

  const map = new THREE.CanvasTexture(albCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = 8;

  const normalMap = createNormalMapFromHeight(heightField, w, h, 2.2);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.ClampToEdgeWrapping;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;

  const emissiveMap = new THREE.CanvasTexture(emCanvas);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.wrapT = THREE.ClampToEdgeWrapping;

  disposables.push(map, normalMap, roughnessMap, emissiveMap);
  return { map, normalMap, roughnessMap, emissiveMap };
}

function createSidewalkPaverMaps(disposables: THREE.Texture[]): {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
} {
  if (typeof document === 'undefined') {
    const map = makeFallbackDataTex(78, 84, 92, 255, true);
    const normalMap = makeFallbackDataTex(128, 128, 255, 255, false);
    const roughnessMap = makeFallbackDataTex(185, 185, 185, 255, false);
    disposables.push(map, normalMap, roughnessMap);
    return { map, normalMap, roughnessMap };
  }

  const size = 256;
  const albCanvas = document.createElement('canvas');
  albCanvas.width = size;
  albCanvas.height = size;
  const albCtx = albCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext('2d')!;

  const hf = new Float32Array(size * size);
  hf.fill(0.8);

  albCtx.fillStyle = '#525a66';
  albCtx.fillRect(0, 0, size, size);
  roughCtx.fillStyle = '#b8b8b8';
  roughCtx.fillRect(0, 0, size, size);

  const tileW = 64;
  const tileH = 64;
  for (let ty = 0; ty < size / tileH; ty++) {
    for (let tx = 0; tx < size / tileW; tx++) {
      const x0 = tx * tileW;
      const y0 = ty * tileH;
      const n = seededHash2D(tx, ty, 6113);
      const shade = Math.round(78 + (n - 0.5) * 16);
      albCtx.fillStyle = `rgb(${shade}, ${shade + 5}, ${shade + 12})`;
      albCtx.fillRect(x0 + 2, y0 + 2, tileW - 4, tileH - 4);

      const rShade = Math.round(168 + (n - 0.5) * 26);
      roughCtx.fillStyle = `rgb(${rShade}, ${rShade}, ${rShade})`;
      roughCtx.fillRect(x0 + 2, y0 + 2, tileW - 4, tileH - 4);

      for (let py = y0; py < y0 + tileH; py++) {
        for (let px = x0; px < x0 + tileW; px++) {
          const isGroove = px - x0 < 2 || py - y0 < 2 || px - x0 >= tileW - 1 || py - y0 >= tileH - 1;
          hf[py * size + px] = isGroove ? 0.18 : 0.82 + (n - 0.5) * 0.08;
        }
      }
    }
  }

  const map = new THREE.CanvasTexture(albCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 8;

  const normalMap = createNormalMapFromHeight(hf, size, size, 1.9);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;

  disposables.push(map, normalMap, roughnessMap);
  return { map, normalMap, roughnessMap };
}

function createStormDrainGrateTexture(disposables: THREE.Texture[]): THREE.Texture {
  if (typeof document === 'undefined') {
    const t = makeFallbackDataTex(28, 32, 38, 255, true);
    disposables.push(t);
    return t;
  }
  const s = 128;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#2a303a';
  ctx.fillRect(0, 0, s, s);
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, s - 8, s - 8);
  ctx.fillStyle = '#090c10';
  for (let y = 18; y < s - 16; y += 14) {
    ctx.fillRect(16, y, s - 32, 8);
  }
  ctx.fillStyle = '#334155';
  ctx.fillRect(s * 0.5 - 4, 14, 8, s - 28);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  disposables.push(tex);
  return tex;
}

function createHighwayGantrySignTexture(
  trackId: TrackId,
  disposables: THREE.Texture[]
): THREE.Texture {
  if (typeof document === 'undefined') {
    const t = makeFallbackDataTex(14, 82, 58, 255, true);
    disposables.push(t);
    return t;
  }
  const w = 512;
  const h = 160;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  const isTokyo = trackId === 'tokyo_neon_bay';
  ctx.fillStyle = isTokyo ? '#064e3b' : '#0f3a6d';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 5;
  ctx.strokeRect(8, 8, w - 16, h - 16);

  // Route shield badge
  ctx.fillStyle = isTokyo ? '#0284c7' : '#d97706';
  ctx.fillRect(24, 24, 74, 46);
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 22px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(isTokyo ? 'C1' : 'E12', 61, 55);

  // Main directional destinations
  ctx.textAlign = 'left';
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 26px system-ui, sans-serif';
  ctx.fillText(isTokyo ? 'SHIBAURA   BAYSHORE' : 'YAS MARINA   CIRCUIT', 116, 54);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '600 18px system-ui, sans-serif';
  ctx.fillText(isTokyo ? 'THRU LANES 1.4 KM        EXIT 400 M' : 'EXPRESS LANES 1.8 KM     NORTH DOCK', 116, 86);

  // Crisp vector lane arrows along bottom bar
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 5;
  for (const ax of [160, 260, 390]) {
    ctx.beginPath();
    ctx.moveTo(ax, 138);
    ctx.lineTo(ax, 106);
    ctx.moveTo(ax - 11, 118);
    ctx.lineTo(ax, 105);
    ctx.lineTo(ax + 11, 118);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  disposables.push(tex);
  return tex;
}

function createLightPoolTexture(disposables: THREE.Texture[]): THREE.Texture {
  if (typeof document === 'undefined') {
    const t = makeFallbackDataTex(255, 220, 170, 64, true);
    disposables.push(t);
    return t;
  }
  const s = 128;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(s * 0.5, s * 0.5, 2, s * 0.5, s * 0.5, s * 0.5);
  g.addColorStop(0, 'rgba(255, 232, 188, 0.52)');
  g.addColorStop(0.38, 'rgba(255, 220, 168, 0.22)');
  g.addColorStop(0.75, 'rgba(255, 210, 152, 0.05)');
  g.addColorStop(1, 'rgba(255, 210, 152, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  disposables.push(tex);
  return tex;
}

/**
 * Builds a complete architectural city streetscape:
 * - Raised beveled granite curbs, wide tiled sidewalks & urban plaza aprons (eliminating bare dirt under buildings)
 * - Recessed cast-iron storm-drain grates along both road gutters
 * - 3 PBR architectural building archetypes (curtain-wall glass, precast stone residential, graphite mid-rise)
 * - Double-height illuminated ground-floor storefronts & lobbies, setback towers, extruded 3D balconies,
 *   mechanical rooftop penthouses & red aviation obstruction beacons
 * - Overhead highway steel truss directional sign gantries & 3-aspect optical traffic signal masts
 * - Urban sidewalk broadleaf street trees in planter grates & stainless bollards
 * - Volumetric streetlamp light cones & warm asphalt luminaire light pools
 */
export function buildUrbanDistrict(input: UrbanDistrictBuildInput): UrbanDistrictHandle {
  const {
    trackId,
    group,
    visualSamples,
    sampleVisualAt,
    evalTerrain,
    totalLength,
    isClosedLoop,
    coastSide,
    skywayRange,
    tunnelRange,
    fogColor,
    quality,
    lampHeadPositions
  } = input;

  const disposablesTex: THREE.Texture[] = [];
  const disposablesGeo: THREE.BufferGeometry[] = [];
  const disposablesMat: THREE.Material[] = [];

  const regGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposablesGeo.push(g);
    return g;
  };
  const regMat = <T extends THREE.Material>(m: T): T => {
    disposablesMat.push(m);
    return m;
  };

  const urbanGroup = new THREE.Group();
  urbanGroup.name = `ApexUrbanDistrict_${trackId}`;
  group.add(urbanGroup);

  const [skyStart, skyEnd] = skywayRange;
  const [tunStart, tunEnd] = tunnelRange;
  const detailScale =
    quality.cityDetailTier === 3
      ? 1.18
      : quality.cityDetailTier === 2
        ? 1.0
        : quality.cityDetailTier === 1
          ? 0.72
          : 0.48;

  // 1) Continuous Urban Sidewalks, Beveled Granite Curbs & Plaza Block Aprons
  const paverMaps = createSidewalkPaverMaps(disposablesTex);
  const sidewalkMat = regMat(
    new THREE.MeshStandardMaterial({
      color: trackId === 'tokyo_neon_bay' ? 0x9aa4b2 : 0xd6cbb8,
      map: paverMaps.map,
      normalMap: paverMaps.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: paverMaps.roughnessMap,
      roughness: 0.92,
      metalness: 0.04,
      side: THREE.DoubleSide
    })
  );
  applyVolumetricHaze(sidewalkMat, quality.volumetricFog, fogColor, new THREE.Vector3(0.48, 0.44, -0.76).normalize());

  // Build continuous extruded granite curb + 7.2m sidewalk + 34m building plaza apron along ground road segments
  const buildSidewalkRibbon = (side: -1 | 1): THREE.Mesh | null => {
    // Cross-section profile (dx from halfW + 3.32m outside guardrail, dy from road level):
    // [0, -0.25] -> [0.10, 0.19] (granite curb face) -> [7.4, 0.21] (pedestrian sidewalk) -> [42.0, 0.19] (building block plaza) -> [44.0, -2.5]
    const prof: Array<[number, number, number]> = [
      [0.0, -0.26, 0.0],
      [0.12, 0.19, 0.08],
      [0.42, 0.20, 0.18],
      [7.4, 0.21, 2.5],
      [42.0, 0.18, 13.8],
      [44.5, -3.2, 14.6]
    ];
    const valid = visualSamples.filter(
      (s) =>
        s.surface === 'asphalt' &&
        !s.inTunnel &&
        (s.s < skyStart - 16 || s.s > skyEnd + 16) &&
        (s.s < tunStart - 12 || s.s > tunEnd + 12)
    );
    if (valid.length < 2) return null;

    // Split into contiguous spans along s
    const posArr: number[] = [];
    const uvArr: number[] = [];
    const idxArr: number[] = [];
    const cols = prof.length;

    let spanStart = 0;
    const emitSpan = (a: number, b: number) => {
      if (b - a < 1) return;
      const baseVert = posArr.length / 3;
      for (let i = a; i <= b; i++) {
        const smp = valid[i];
        const startOff = smp.width * 0.5 + 3.32;
        for (let c = 0; c < cols; c++) {
          const [dx, dy, uCoord] = prof[c];
          const wx = smp.pos.x + smp.right.x * side * (startOff + dx) + smp.up.x * dy;
          const wy = smp.pos.y + smp.right.y * side * (startOff + dx) + smp.up.y * dy;
          const wz = smp.pos.z + smp.right.z * side * (startOff + dx) + smp.up.z * dy;
          posArr.push(wx, wy, wz);
          uvArr.push(uCoord, smp.s * 0.25);
        }
      }
      const rows = b - a + 1;
      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          const i0 = baseVert + r * cols + c;
          const i1 = i0 + 1;
          const i2 = i0 + cols;
          const i3 = i2 + 1;
          if (side > 0) {
            idxArr.push(i0, i2, i1, i1, i2, i3);
          } else {
            idxArr.push(i0, i1, i2, i1, i3, i2);
          }
        }
      }
    };

    for (let i = 1; i < valid.length; i++) {
      if (Math.abs(valid[i].s - valid[i - 1].s) > 14.0) {
        emitSpan(spanStart, i - 1);
        spanStart = i;
      }
    }
    emitSpan(spanStart, valid.length - 1);

    if (idxArr.length === 0) return null;
    const geo = regGeo(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
    geo.setIndex(idxArr);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, sidewalkMat);
    mesh.receiveShadow = true;
    return mesh;
  };

  for (const side of [-1, 1] as Array<-1 | 1>) {
    const sw = buildSidewalkRibbon(side);
    if (sw) urbanGroup.add(sw);
  }

  // 2) Recessed Cast-Iron Storm-Drain Grates along both asphalt gutters (every 24m)
  const drainTex = createStormDrainGrateTexture(disposablesTex);
  const drainMat = regMat(
    new THREE.MeshStandardMaterial({
      map: drainTex,
      roughness: 0.42,
      metalness: 0.76,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    })
  );
  const drainGeo = regGeo(new THREE.PlaneGeometry(0.68, 1.15));
  const drainMatrices: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();
  const basis = new THREE.Matrix4();
  const sMin = isClosedLoop ? 8 : -160;
  for (let s = sMin; s < totalLength - 12; s += 24) {
    if ((s >= skyStart - 12 && s <= skyEnd + 12) || (s >= tunStart - 6 && s <= tunEnd + 6)) continue;
    const smp = sampleVisualAt(s);
    if (smp.surface !== 'asphalt' || smp.inTunnel) continue;
    basis.makeBasis(smp.right, smp.tangent, smp.up);
    dummy.quaternion.setFromRotationMatrix(basis);
    dummy.scale.set(1, 1, 1);
    for (const side of [-1, 1]) {
      dummy.position
        .copy(smp.pos)
        .addScaledVector(smp.right, side * (smp.width * 0.5 - 0.42))
        .addScaledVector(smp.up, 0.018);
      dummy.updateMatrix();
      drainMatrices.push(dummy.matrix.clone());
    }
  }
  if (drainMatrices.length > 0) {
    const drainInst = new THREE.InstancedMesh(drainGeo, drainMat, drainMatrices.length);
    drainMatrices.forEach((m, i) => drainInst.setMatrixAt(i, m));
    drainInst.instanceMatrix.needsUpdate = true;
    drainInst.receiveShadow = true;
    urbanGroup.add(drainInst);
  }

  // 3) Three Distinct PBR Architectural Facade Systems + Storefront Podium System
  const archMapsA = createFacadeArchetypeMaps('curtain_wall', trackId === 'tokyo_neon_bay' ? 9103 : 9203, disposablesTex);
  const archMapsB = createFacadeArchetypeMaps('stone_residential', trackId === 'tokyo_neon_bay' ? 9311 : 9411, disposablesTex);
  const archMapsC = createFacadeArchetypeMaps('graphite_commercial', trackId === 'tokyo_neon_bay' ? 9521 : 9621, disposablesTex);
  const podiumMaps = createStorefrontPodiumMaps(disposablesTex);

  const matA = regMat(
    new THREE.MeshStandardMaterial({
      map: archMapsA.map,
      normalMap: archMapsA.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: archMapsA.roughnessMap,
      roughness: 1.0,
      metalness: 0.42,
      emissiveMap: archMapsA.emissiveMap,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.08,
      envMapIntensity: 1.35
    })
  );
  const matB = regMat(
    new THREE.MeshStandardMaterial({
      map: archMapsB.map,
      normalMap: archMapsB.normalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: archMapsB.roughnessMap,
      roughness: 1.0,
      metalness: 0.12,
      emissiveMap: archMapsB.emissiveMap,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.08,
      envMapIntensity: 0.95
    })
  );
  const matC = regMat(
    new THREE.MeshStandardMaterial({
      map: archMapsC.map,
      normalMap: archMapsC.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: archMapsC.roughnessMap,
      roughness: 1.0,
      metalness: 0.48,
      emissiveMap: archMapsC.emissiveMap,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.08,
      envMapIntensity: 1.2
    })
  );
  const podiumMat = regMat(
    new THREE.MeshStandardMaterial({
      map: podiumMaps.map,
      normalMap: podiumMaps.normalMap,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughnessMap: podiumMaps.roughnessMap,
      roughness: 1.0,
      metalness: 0.25,
      emissiveMap: podiumMaps.emissiveMap,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.24,
      envMapIntensity: 1.15
    })
  );
  const balconyMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0x38414e,
      roughness: 0.42,
      metalness: 0.55
    })
  );
  const mechMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0x262d38,
      roughness: 0.62,
      metalness: 0.38
    })
  );
  const beaconMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: new THREE.Color(0xff2a2a),
      emissiveIntensity: 0.4,
      roughness: 0.2
    })
  );

  for (const m of [matA, matB, matC, podiumMat, balconyMat, mechMat]) {
    applyVolumetricHaze(m, quality.volumetricFog, fogColor, new THREE.Vector3(0.48, 0.44, -0.76).normalize());
  }

  const matsA: THREE.Matrix4[] = [];
  const matsB: THREE.Matrix4[] = [];
  const matsC: THREE.Matrix4[] = [];
  const matsPodium: THREE.Matrix4[] = [];
  const matsBalcony: THREE.Matrix4[] = [];
  const matsMech: THREE.Matrix4[] = [];
  const matsBeacon: THREE.Matrix4[] = [];

  // Layer 1: Street-lining urban architectural blocks (flush with sidewalk at +10.6m outside halfW!)
  const blockStep = Math.max(30, Math.round(36 / Math.sqrt(Math.max(0.55, detailScale))));
  let bSeedIdx = 0;
  for (let s = isClosedLoop ? 36 : -145; s < totalLength - 36; s += blockStep) {
    // Keep start/finish paddock monuments clear while framing every urban avenue stretch (incl. s = 420!)
    const nearStartFinish = isClosedLoop
      ? s < 78 || s > totalLength - 78
      : (s > -12 && s < 95) || Math.abs(s - input.finishS) < 88;
    if (nearStartFinish) continue;
    if (s >= tunStart - 18 && s <= tunEnd + 18) continue;

    const smp = sampleVisualAt(s);
    if (smp.inTunnel) continue;

    for (const side of [-1, 1] as Array<-1 | 1>) {
      bSeedIdx++;
      // Along elevated coastal viaduct, keep open bay ocean vista on coastSide while lining city side
      if (smp.surface === 'skyway' && side === coastSide) continue;

      const r1 = seededHash2D(bSeedIdx, 1, 9719);
      const r2 = seededHash2D(bSeedIdx, 2, 9733);
      const r3 = seededHash2D(bSeedIdx, 3, 9743);

      // Occasional urban cross-street alley gap (every ~5th plot) for realistic city block rhythm
      if (r1 < 0.14) continue;

      const podW = 15.0 + r2 * 9.0; // across depth (X local)
      const podLen = Math.min(blockStep - 4.5, 20.0 + r3 * 10.0); // along avenue (Z local)
      const podH = 6.6 + r1 * 2.6;

      const roadEdgeDist =
        smp.surface === 'skyway'
          ? smp.width * 0.5 + 18.0 + podW * 0.5
          : smp.width * 0.5 + 10.6 + podW * 0.5;

      const pCenter = smp.pos.clone().addScaledVector(smp.right, side * roadEdgeDist);
      const { h: terrY, roadDist } = evalTerrain(pCenter.x, pCenter.z);
      if (roadDist < smp.width * 0.5 + 8.5) continue;
      if (terrY < -10.2) continue;

      const baseY = smp.surface === 'skyway' ? Math.min(terrY, smp.pos.y - 8.0) : smp.pos.y + 0.05;
      const roadYaw = Math.atan2(smp.tangent.x, smp.tangent.z);

      // Ground-floor illuminated retail storefront / lobby podium
      dummy.position.set(pCenter.x, baseY + podH * 0.5 - 0.6, pCenter.z);
      dummy.rotation.set(0, roadYaw, 0);
      dummy.scale.set(podW, podH + 1.2, podLen);
      dummy.updateMatrix();
      matsPodium.push(dummy.matrix.clone());

      // Main setback architectural tower rising from podium
      const twW = podW * (0.76 + r3 * 0.16);
      const twLen = podLen * (0.78 + r1 * 0.16);
      const twH =
        trackId === 'tokyo_neon_bay'
          ? 28 + Math.pow(r2, 1.25) * 74
          : 22 + Math.pow(r2, 1.35) * 58;
      const towerBaseY = baseY + podH - 0.2;

      dummy.position.set(pCenter.x, towerBaseY + twH * 0.5, pCenter.z);
      dummy.rotation.set(0, roadYaw, 0);
      dummy.scale.set(twW, twH, twLen);
      dummy.updateMatrix();

      const archPick = bSeedIdx % 3;
      if (archPick === 0) {
        matsA.push(dummy.matrix.clone());
      } else if (archPick === 1) {
        matsB.push(dummy.matrix.clone());
        // Extruded 3D architectural balcony tiers facing the street on residential/hotel blocks!
        if (quality.cityDetailTier >= 1) {
          const balCount = Math.min(7, Math.floor(twH / 6.5));
          for (let b = 1; b <= balCount; b++) {
            const by = towerBaseY + b * (twH / (balCount + 1));
            const streetFaceShift = -side * (twW * 0.5 + 0.55);
            dummy.position
              .set(pCenter.x, by, pCenter.z)
              .addScaledVector(smp.right, streetFaceShift);
            dummy.rotation.set(0, roadYaw, 0);
            dummy.scale.set(1.25, 0.42, twLen * 0.82);
            dummy.updateMatrix();
            matsBalcony.push(dummy.matrix.clone());
          }
        }
      } else {
        matsC.push(dummy.matrix.clone());
      }

      // Upper setback mechanical penthouse + HVAC unit + red aviation beacon
      const mechH = 3.2 + r1 * 2.4;
      dummy.position.set(pCenter.x, towerBaseY + twH + mechH * 0.5 - 0.1, pCenter.z);
      dummy.rotation.set(0, roadYaw, 0);
      dummy.scale.set(twW * 0.54, mechH, twLen * 0.52);
      dummy.updateMatrix();
      matsMech.push(dummy.matrix.clone());

      if (twH > 46) {
        dummy.position.set(pCenter.x, towerBaseY + twH + mechH + 0.45, pCenter.z);
        dummy.scale.set(0.55, 0.55, 0.55);
        dummy.updateMatrix();
        matsBeacon.push(dummy.matrix.clone());
      }
    }
  }

  // Layer 2: Deep Metropolitan Background Skyline Blocks (varied depth 44m..175m, zero flat backdrop look!)
  const bgCount = Math.round((trackId === 'tokyo_neon_bay' ? 130 : 84) * detailScale);
  for (let i = 0; i < bgCount * 2.4 && matsA.length + matsB.length + matsC.length < bgCount + bSeedIdx * 2; i++) {
    const r1 = seededHash2D(i, 11, 9811);
    const r2 = seededHash2D(i, 13, 9829);
    const r3 = seededHash2D(i, 17, 9839);
    const s = (isClosedLoop ? 0 : -160) + r1 * (totalLength + (isClosedLoop ? 0 : 140));
    const smp = sampleVisualAt(s);
    if (smp.inTunnel) continue;
    const side: -1 | 1 = i % 2 === 0 ? 1 : -1;
    if (smp.surface === 'skyway' && side === coastSide && r2 < 0.84) continue;

    const bw = 20 + r2 * 20;
    const bd = 20 + r3 * 20;
    const bh = trackId === 'tokyo_neon_bay' ? 48 + Math.pow(r3, 1.2) * 118 : 38 + Math.pow(r2, 1.3) * 88;
    const dist = smp.width * 0.5 + 42.0 + bw * 0.5 + r2 * 125.0;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const { h: terrY, roadDist } = evalTerrain(p.x, p.z);
    if (roadDist < smp.width * 0.5 + 34.0) continue;
    if (terrY < -10.5) continue;

    const baseFloor = Math.min(terrY, smp.pos.y) - 6.0;
    const roadYaw = Math.atan2(smp.tangent.x, smp.tangent.z) + (r1 > 0.72 ? Math.PI * 0.25 : 0);
    dummy.position.set(p.x, baseFloor + bh * 0.5, p.z);
    dummy.rotation.set(0, roadYaw, 0);
    dummy.scale.set(bw, bh, bd);
    dummy.updateMatrix();

    if (i % 3 === 0) matsA.push(dummy.matrix.clone());
    else if (i % 3 === 1) matsB.push(dummy.matrix.clone());
    else matsC.push(dummy.matrix.clone());

    if (bh > 74) {
      dummy.position.set(p.x, baseFloor + bh + 1.2, p.z);
      dummy.scale.set(0.75, 0.75, 0.75);
      dummy.updateMatrix();
      matsBeacon.push(dummy.matrix.clone());
    }
  }

  const unitBox = regGeo(new THREE.BoxGeometry(1, 1, 1));
  const addInstancedBoxes = (
    matrices: THREE.Matrix4[],
    mat: THREE.Material,
    castShad: boolean,
    recvShad: boolean
  ) => {
    if (matrices.length === 0) return;
    const inst = new THREE.InstancedMesh(unitBox, mat, matrices.length);
    matrices.forEach((m, idx) => inst.setMatrixAt(idx, m));
    inst.castShadow = castShad;
    inst.receiveShadow = recvShad;
    inst.instanceMatrix.needsUpdate = true;
    urbanGroup.add(inst);
  };

  const towerCastShadow = quality.shadowEnabled && (quality.preset === 'high' || quality.preset === 'ultra');
  addInstancedBoxes(matsPodium, podiumMat, towerCastShadow, true);
  addInstancedBoxes(matsA, matA, towerCastShadow, true);
  addInstancedBoxes(matsB, matB, towerCastShadow, true);
  addInstancedBoxes(matsC, matC, towerCastShadow, true);
  addInstancedBoxes(matsBalcony, balconyMat, false, true);
  addInstancedBoxes(matsMech, mechMat, false, true);
  addInstancedBoxes(matsBeacon, beaconMat, false, false);

  // 4) Overhead Steel Highway Directional Signage Gantries & 3-Aspect Optical Traffic Signal Masts
  const gantrySteelMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0x2c3440,
      metalness: 0.78,
      roughness: 0.34
    })
  );
  const signTex = createHighwayGantrySignTexture(trackId, disposablesTex);
  const signBoardMat = regMat(
    new THREE.MeshStandardMaterial({
      map: signTex,
      emissiveMap: signTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.25,
      roughness: 0.35,
      metalness: 0.12
    })
  );

  const gantrySteelMats: THREE.Matrix4[] = [];
  const signBoardMats: THREE.Matrix4[] = [];
  // Explicit spacing so s = 482 is prominently visible ahead from benchmark s = 420!
  for (let s = 212; s < totalLength - 160; s += 270) {
    if ((s >= skyStart - 30 && s <= skyEnd + 30) || (s >= tunStart - 35 && s <= tunEnd + 35)) continue;
    const smp = sampleVisualAt(s);
    if (smp.inTunnel || smp.surface !== 'asphalt') continue;
    const roadYaw = Math.atan2(smp.tangent.x, smp.tangent.z);
    const colDist = smp.width * 0.5 + 4.45;
    const spanW = colDist * 2.0 + 0.6;
    const clearH = 6.95;

    for (const side of [-1, 1]) {
      const cp = smp.pos.clone().addScaledVector(smp.right, side * colDist).addScaledVector(smp.up, clearH * 0.5);
      dummy.position.copy(cp);
      dummy.rotation.set(0, roadYaw, 0);
      dummy.scale.set(0.38, clearH + 0.5, 0.38);
      dummy.updateMatrix();
      gantrySteelMats.push(dummy.matrix.clone());
    }
    // Twin horizontal truss chords
    for (const dy of [clearH - 0.35, clearH + 0.55]) {
      dummy.position.copy(smp.pos).addScaledVector(smp.up, dy);
      dummy.rotation.set(0, roadYaw, 0);
      dummy.scale.set(spanW, 0.26, 0.32);
      dummy.updateMatrix();
      gantrySteelMats.push(dummy.matrix.clone());
    }
    // Illuminated highway signboard facing oncoming drivers
    dummy.position.copy(smp.pos).addScaledVector(smp.up, clearH + 0.15).addScaledVector(smp.tangent, -0.24);
    dummy.rotation.set(0, roadYaw + Math.PI, 0);
    dummy.scale.set(Math.min(13.5, smp.width * 0.72), 2.45, 0.16);
    dummy.updateMatrix();
    signBoardMats.push(dummy.matrix.clone());
  }
  addInstancedBoxes(gantrySteelMats, gantrySteelMat, towerCastShadow, true);
  addInstancedBoxes(signBoardMats, signBoardMat, false, false);

  // Cantilevered Urban Traffic Signal Masts with 3-aspect optical lenses (visible at s = 448 from s = 420!)
  const sigGreenMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0x10b981,
      emissive: new THREE.Color(0x10b981),
      emissiveIntensity: 1.4,
      roughness: 0.2
    })
  );
  const sigAmberMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0x451a03,
      emissive: new THREE.Color(0xf59e0b),
      emissiveIntensity: 0.08,
      roughness: 0.25
    })
  );
  const sigRedMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0x450a0a,
      emissive: new THREE.Color(0xef4444),
      emissiveIntensity: 0.12,
      roughness: 0.25
    })
  );

  const sigSteelMats: THREE.Matrix4[] = [];
  const sigGreenMats: THREE.Matrix4[] = [];
  const sigAmberMats: THREE.Matrix4[] = [];
  const sigRedMats: THREE.Matrix4[] = [];

  for (let s = 178; s < totalLength - 140; s += 270) {
    if ((s >= skyStart - 30 && s <= skyEnd + 30) || (s >= tunStart - 30 && s <= tunEnd + 30)) continue;
    const smp = sampleVisualAt(s);
    if (smp.inTunnel || smp.surface !== 'asphalt') continue;
    const roadYaw = Math.atan2(smp.tangent.x, smp.tangent.z);

    for (const side of [-1, 1] as Array<-1 | 1>) {
      const mastX = smp.width * 0.5 + 3.95;
      // Vertical mast
      dummy.position.copy(smp.pos).addScaledVector(smp.right, side * mastX).addScaledVector(smp.up, 3.0);
      dummy.rotation.set(0, roadYaw, 0);
      dummy.scale.set(0.22, 6.2, 0.22);
      dummy.updateMatrix();
      sigSteelMats.push(dummy.matrix.clone());

      // Cantilever arm reaching over outer lanes
      dummy.position.copy(smp.pos).addScaledVector(smp.right, side * (mastX - 2.6)).addScaledVector(smp.up, 5.85);
      dummy.scale.set(5.2, 0.16, 0.16);
      dummy.updateMatrix();
      sigSteelMats.push(dummy.matrix.clone());

      // Signal head housing + Red / Amber / Green optical lenses
      const headX = side * (mastX - 4.1);
      dummy.position.copy(smp.pos).addScaledVector(smp.right, headX).addScaledVector(smp.up, 5.75);
      dummy.scale.set(1.18, 0.42, 0.26);
      dummy.updateMatrix();
      sigSteelMats.push(dummy.matrix.clone());

      const lensBase = smp.pos.clone().addScaledVector(smp.right, headX).addScaledVector(smp.up, 5.75).addScaledVector(smp.tangent, -0.15);
      dummy.rotation.set(0, roadYaw, 0);
      dummy.scale.set(0.22, 0.22, 0.08);

      dummy.position.copy(lensBase).addScaledVector(smp.right, -0.34);
      dummy.updateMatrix();
      sigRedMats.push(dummy.matrix.clone());

      dummy.position.copy(lensBase);
      dummy.updateMatrix();
      sigAmberMats.push(dummy.matrix.clone());

      dummy.position.copy(lensBase).addScaledVector(smp.right, 0.34);
      dummy.updateMatrix();
      sigGreenMats.push(dummy.matrix.clone());
    }
  }
  addInstancedBoxes(sigSteelMats, gantrySteelMat, false, true);
  addInstancedBoxes(sigRedMats, sigRedMat, false, false);
  addInstancedBoxes(sigAmberMats, sigAmberMat, false, false);
  addInstancedBoxes(sigGreenMats, sigGreenMat, false, false);

  // 5) Sidewalk Stainless Safety Bollards & Manicured Urban Street Trees in Planters
  if (quality.cityDetailTier >= 1) {
    const bollardMat = regMat(
      new THREE.MeshStandardMaterial({
        color: 0x334155,
        metalness: 0.82,
        roughness: 0.26
      })
    );
    const bollardGeo = regGeo(new THREE.CylinderGeometry(0.08, 0.09, 0.92, 8));
    const bollardMats: THREE.Matrix4[] = [];
    for (let s = isClosedLoop ? 18 : -120; s < totalLength - 24; s += 16) {
      if ((s >= skyStart - 16 && s <= skyEnd + 16) || (s >= tunStart - 12 && s <= tunEnd + 12)) continue;
      const smp = sampleVisualAt(s);
      if (smp.surface !== 'asphalt' || smp.inTunnel) continue;
      for (const side of [-1, 1]) {
        dummy.position
          .copy(smp.pos)
          .addScaledVector(smp.right, side * (smp.width * 0.5 + 3.85))
          .addScaledVector(smp.up, 0.64);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        bollardMats.push(dummy.matrix.clone());
      }
    }
    if (bollardMats.length > 0) {
      const bInst = new THREE.InstancedMesh(bollardGeo, bollardMat, bollardMats.length);
      bollardMats.forEach((m, i) => bInst.setMatrixAt(i, m));
      bInst.instanceMatrix.needsUpdate = true;
      urbanGroup.add(bInst);
    }

    // Clean manicured urban street trees planted in sidewalk tree grates every 48m
    const uTrunkGeo = regGeo(new THREE.CylinderGeometry(0.11, 0.16, 2.8, 7));
    const uCrownGeo = regGeo(new THREE.DodecahedronGeometry(1.95, 1));
    const uTrunkMat = regMat(new THREE.MeshStandardMaterial({ color: 0x4a3b32, roughness: 0.92 }));
    const uCrownMat = regMat(
      new THREE.MeshStandardMaterial({
        color: trackId === 'tokyo_neon_bay' ? 0x2f5a3c : 0x3b6b42,
        roughness: 0.82,
        metalness: 0.02
      })
    );
    applyVolumetricHaze(uCrownMat, quality.volumetricFog, fogColor, new THREE.Vector3(0.48, 0.44, -0.76).normalize());

    const uTreeTrunks: THREE.Matrix4[] = [];
    const uTreeCrowns: THREE.Matrix4[] = [];
    for (let s = 44; s < totalLength - 48; s += 48) {
      if ((s >= skyStart - 24 && s <= skyEnd + 24) || (s >= tunStart - 20 && s <= tunEnd + 20)) continue;
      const smp = sampleVisualAt(s);
      if (smp.surface !== 'asphalt' || smp.inTunnel) continue;
      for (const side of [-1, 1]) {
        const tp = smp.pos.clone().addScaledVector(smp.right, side * (smp.width * 0.5 + 6.4));
        dummy.position.copy(tp).addScaledVector(smp.up, 1.55);
        dummy.rotation.set(0, s * 0.1, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        uTreeTrunks.push(dummy.matrix.clone());

        const sc = 0.88 + seededHash2D(Math.round(s), side + 2, 6911) * 0.34;
        dummy.position.copy(tp).addScaledVector(smp.up, 3.85);
        dummy.scale.set(sc, sc * 1.12, sc);
        dummy.updateMatrix();
        uTreeCrowns.push(dummy.matrix.clone());
      }
    }
    if (uTreeTrunks.length > 0) {
      const tInst = new THREE.InstancedMesh(uTrunkGeo, uTrunkMat, uTreeTrunks.length);
      const cInst = new THREE.InstancedMesh(uCrownGeo, uCrownMat, uTreeCrowns.length);
      uTreeTrunks.forEach((m, i) => tInst.setMatrixAt(i, m));
      uTreeCrowns.forEach((m, i) => cInst.setMatrixAt(i, m));
      cInst.castShadow = quality.shadowEnabled && quality.preset !== 'low';
      cInst.receiveShadow = true;
      tInst.instanceMatrix.needsUpdate = true;
      cInst.instanceMatrix.needsUpdate = true;
      urbanGroup.add(tInst, cInst);
    }
  }

  // 6) Volumetric 3D Streetlamp Light Cones + Warm Asphalt Light-Pool Decals
  let lampConeHandle: ReturnType<typeof createInstancedStreetlampCones> | null = null;
  let lightPoolMat: THREE.MeshBasicMaterial | null = null;
  let lightPoolInst: THREE.InstancedMesh | null = null;

  if (lampHeadPositions.length > 0) {
    if (quality.volumetricBeams) {
      lampConeHandle = createInstancedStreetlampCones(lampHeadPositions, 0xffe6ba, 7.05, 5.4);
      urbanGroup.add(lampConeHandle.mesh);
    }

    const poolTex = createLightPoolTexture(disposablesTex);
    lightPoolMat = regMat(
      new THREE.MeshBasicMaterial({
        map: poolTex,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3
      })
    );
    const poolGeo = regGeo(new THREE.PlaneGeometry(11.5, 14.5));
    poolGeo.rotateX(-Math.PI / 2);
    lightPoolInst = new THREE.InstancedMesh(poolGeo, lightPoolMat, lampHeadPositions.length);
    lampHeadPositions.forEach((lp, i) => {
      dummy.position.set(lp.x, lp.y - 6.98, lp.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      lightPoolInst!.setMatrixAt(i, dummy.matrix);
    });
    lightPoolInst.instanceMatrix.needsUpdate = true;
    lightPoolInst.visible = false;
    urbanGroup.add(lightPoolInst);
  }

  let currentNightFactor = 0.0;

  const setMood = (
    tod: TimeOfDay,
    weather: WeatherMode,
    newFogColor: number,
    sunDir: THREE.Vector3
  ): void => {
    const isNight = tod === 'night';
    const isDusk = tod === 'sunset' || tod === 'sunrise';
    const isRain = weather === 'rain';

    currentNightFactor = isNight ? 1.0 : isDusk ? 0.52 : isRain ? 0.24 : 0.0;

    // Building interior room & ground-floor storefront illumination scales realistically with ambient darkness
    const winIntensity = isNight ? 1.28 : isDusk ? 0.56 : isRain ? 0.28 : 0.05;
    matA.emissiveIntensity = winIntensity;
    matB.emissiveIntensity = winIntensity * 0.96;
    matC.emissiveIntensity = winIntensity * 0.92;
    podiumMat.emissiveIntensity = isNight ? 1.38 : isDusk ? 0.78 : isRain ? 0.48 : 0.22;
    signBoardMat.emissiveIntensity = isNight ? 0.92 : isDusk ? 0.48 : 0.18;
    beaconMat.emissiveIntensity = isNight ? 2.1 : isDusk ? 1.1 : 0.35;

    // Volumetric streetlamp cones & warm asphalt light pools activate at dusk, night, and rainstorms
    const coneIntensity = isNight
      ? isRain
        ? 0.95
        : 0.72
      : isDusk
        ? isRain
          ? 0.48
          : 0.28
        : isRain
          ? 0.18
          : 0.0;

    if (lampConeHandle) {
      lampConeHandle.setOpacity(coneIntensity);
    }
    if (lightPoolMat && lightPoolInst) {
      const poolOpacity = isNight ? (isRain ? 0.46 : 0.34) : isDusk ? 0.16 : 0.0;
      lightPoolMat.opacity = poolOpacity;
      lightPoolInst.visible = poolOpacity > 0.01;
    }

    const normSun = sunDir.clone().normalize();
    for (const m of [sidewalkMat, matA, matB, matC, podiumMat, balconyMat, mechMat]) {
      applyVolumetricHaze(m, quality.volumetricFog, newFogColor, normSun);
    }
  };

  const update = (timeSec: number): void => {
    if (currentNightFactor > 0.2) {
      // Subtle realistic aviation beacon pulse on high-rise rooftops
      const pulse = 0.55 + 0.45 * Math.sin(timeSec * 2.6);
      beaconMat.emissiveIntensity = (0.8 + currentNightFactor * 1.45) * pulse;
    }
  };

  const dispose = (): void => {
    lampConeHandle?.dispose();
    for (const g of disposablesGeo) g.dispose();
    for (const m of disposablesMat) m.dispose();
    for (const t of disposablesTex) t.dispose();
  };

  return { setMood, update, dispose };
}
