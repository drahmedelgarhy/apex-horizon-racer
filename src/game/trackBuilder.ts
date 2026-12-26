import * as THREE from 'three';
import { getTrackDef, type TrackId } from './catalog';

export interface TrackSample {
  s: number;
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  width: number;
  surface: 'asphalt' | 'orange_ramp' | 'skyway' | 'gap';
  isBoost: boolean;
  isLoop: boolean;
  jumpBoostY: number;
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
  smashables: SmashableProp[];
  smokeParticles: Array<{ mesh: THREE.Mesh; basePos: THREE.Vector3; phase: number; speed: number }>;
  balloons: Array<{ group: THREE.Group; baseY: number; phase: number }>;
  updateDecor: (time: number, dt: number) => void;
}

function makeAsphaltTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#3b3f46';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle natural asphalt grain
  for (let i = 0; i < 6500; i++) {
    const v = 42 + Math.floor(Math.random() * 38);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 4})`;
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 2 + Math.random() * 2, 2 + Math.random() * 2);
  }
  // Tire track wear lanes
  ctx.fillStyle = 'rgba(20,22,25,0.22)';
  ctx.fillRect(110, 0, 52, 512);
  ctx.fillRect(190, 0, 52, 512);
  ctx.fillRect(270, 0, 52, 512);
  ctx.fillRect(350, 0, 52, 512);

  // Edge solid white lines
  ctx.fillStyle = '#e5e7eb';
  ctx.fillRect(18, 0, 10, 512);
  ctx.fillRect(484, 0, 10, 512);

  // Dashed center line
  ctx.fillStyle = '#f8fafc';
  for (let y = 0; y < 512; y += 64) {
    ctx.fillRect(251, y + 8, 10, 34);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeOrangeRampTexture(hex: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const col = new THREE.Color(hex);
  ctx.fillStyle = `#${col.getHexString()}`;
  ctx.fillRect(0, 0, 512, 256);

  // Grooved Hot Wheels track ribs
  for (let x = 0; x < 512; x += 24) {
    ctx.fillStyle = 'rgba(0,0,0,0.2)';
    ctx.fillRect(x, 0, 6, 256);
    ctx.fillStyle = 'rgba(255,215,150,0.2)';
    ctx.fillRect(x + 6, 0, 4, 256);
  }
  // Outer blue/orange lip lines
  ctx.fillStyle = '#0ea5e9';
  ctx.fillRect(0, 0, 22, 256);
  ctx.fillRect(490, 0, 22, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeBannerTexture(text: string, bg: string, fg: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 128);
  ctx.fillStyle = fg;
  ctx.font = 'bold 76px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 66);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeBalloonTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#dc2626' : '#f8fafc';
    ctx.fillRect(i * 32, 0, 32, 256);
  }
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 118, 256, 18);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function generateSamples(trackId: TrackId): { samples: TrackSample[]; totalLength: number } {
  const samples: TrackSample[] = [];
  const step = 4.0;
  let s = 0;

  const pos = new THREE.Vector3(0, 0, 0);
  const headingCurve =
    trackId === 'red_rock_volcano'
      ? (u: number) => Math.sin(u * 0.014) * 0.55 + Math.cos(u * 0.008) * 0.35
      : trackId === 'pacific_horizon'
      ? (u: number) => Math.sin(u * 0.011) * 0.38
      : (u: number) => Math.sin(u * 0.012) * 0.52 + Math.sin(u * 0.025) * 0.24;

  // Segment breakdown inspired by Decent Driver.mp4 (total ~3200m for thrilling 65-80s runs)
  // 0..1080: Forest canyon winding road
  // 1080..1240: Orange Hot Wheels ramp climbing skyward
  // 1240..1360: First sky air gap
  // 1360..1540: Skyway entry deck with boost
  // 1540..1860: Giant 360° vertical orange loop (corkscrew helix offset so track never clips!)
  // 1860..2480: Coastal skyway with boost gates & two air gaps (2060..2150, 2320..2400)
  // 2480..2680: Final mega launch ramp soaring between twin hot air balloons
  // 2680..2940: Giant descent air gap over coastal trees
  // 2940..3320: Coastal landing road + FINISH arch at 3060 with pink smoke flares

  const totalLength = 3320;
  let yaw = 0;
  const loopCenterStart = 1540;
  const loopLen = 340;
  const loopRadius = loopLen / (Math.PI * 2); // ~54m radius vertical loop!
  const loopStartPos = new THREE.Vector3();
  let loopBaseYaw = 0;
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
    s = i * step;
    const isLoop = s >= loopCenterStart && s <= loopCenterStart + loopLen;
    let p = new THREE.Vector3();
    let tan = new THREE.Vector3(0, 0, -1);
    let up = new THREE.Vector3(0, 1, 0);
    let right = new THREE.Vector3(1, 0, 0);
    let surface: TrackSample['surface'] = 'asphalt';
    let width = 16;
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
        // Air gap 1 descending slightly onto elevated skyway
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
        // Final mega ramp climbing up toward the twin hot air balloons
        const t = (s - 2480) / 200;
        const pitch = t * 0.25;
        tan.set(0, Math.sin(pitch), -Math.cos(pitch)).normalize();
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = 'orange_ramp';
        width = 16;
        if (s > 2660) jumpBoostY = 20;
      } else if (s < 2940) {
        // Grand aerial descent toward coastline road
        const t = (s - 2680) / 260;
        const targetY = 0;
        const dy = (targetY - pos.y) / Math.max(1, (2940 - s) / step);
        tan.set(0, Math.max(-0.34, Math.min(0.0, dy * 1.15 - (1 - t) * 0.04)), -1).normalize();
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = 'gap';
        width = 17;
      } else {
        // Coastal landing straightaway & FINISH arch
        yaw = Math.sin((s - 2940) * 0.008) * 0.12;
        tan.set(Math.sin(yaw), 0, -Math.cos(yaw)).normalize();
        pos.y = THREE.MathUtils.lerp(pos.y, 0, 0.25);
        pos.addScaledVector(tan, step);
        p.copy(pos);
        surface = 'asphalt';
        width = 18;
      }

      right.crossVectors(tan, up).normalize();
      up.crossVectors(right, tan).normalize();
    } else {
      // Capture loop start
      if (!loopCaptured) {
        loopCaptured = true;
        loopStartPos.copy(pos);
        loopBaseYaw = 0;
      }
      const u = (s - loopCenterStart) / loopLen; // 0..1
      const theta = u * Math.PI * 2;
      const helixOffset = u * 24; // smooth lateral corkscrew so exit never overlaps entry!
      const localZ = -Math.sin(theta) * loopRadius;
      const localY = (1 - Math.cos(theta)) * loopRadius;
      p.set(loopStartPos.x + helixOffset, loopStartPos.y + localY, loopStartPos.z + localZ);

      // Exact tangent along loop circle + helix drift
      tan.set(24 / loopLen, Math.sin(theta) * loopRadius * 2 * Math.PI / loopLen, -Math.cos(theta) * loopRadius * 2 * Math.PI / loopLen).normalize();
      // Inward radial up-vector keeps the car glued to the inside of the 360 loop!
      up.set(0, Math.cos(theta), Math.sin(theta)).normalize();
      right.crossVectors(tan, up).normalize();
      up.crossVectors(right, tan).normalize();
      surface = 'orange_ramp';
      width = 16;
      void loopBaseYaw;
    }

    const isBoost = boostZones.some(([a, b]) => s >= a && s <= b);
    samples.push({ s, pos: p, tangent: tan, right, up, width, surface, isBoost, isLoop, jumpBoostY });
  }

  return { samples, totalLength };
}

function buildRibbonMesh(
  samples: TrackSample[],
  filter: (smp: TrackSample) => boolean,
  material: THREE.Material,
  yOffset = 0,
  widthScale = 1.0,
  uvScale = 0.08
): THREE.Group {
  const group = new THREE.Group();
  let run: TrackSample[] = [];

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
      const left = smp.pos.clone().addScaledVector(smp.right, -hw).addScaledVector(smp.up, yOffset);
      const rgt = smp.pos.clone().addScaledVector(smp.right, hw).addScaledVector(smp.up, yOffset);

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

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, material);
    mesh.receiveShadow = true;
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

function buildSideRails(samples: TrackSample[]): THREE.Group {
  const group = new THREE.Group();
  const railMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.72, roughness: 0.32 });
  const orangeRailMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, metalness: 0.55, roughness: 0.35 });

  for (const side of [-1, 1]) {
    const buildRail = (pred: (smp: TrackSample) => boolean, mat: THREE.Material) => {
      let run: TrackSample[] = [];
      const flush = () => {
        if (run.length < 2) { run = []; return; }
        const pts: number[] = [];
        const idxs: number[] = [];
        for (let i = 0; i < run.length; i++) {
          const smp = run[i];
          const base = smp.pos.clone().addScaledVector(smp.right, side * (smp.width * 0.5 + 0.25));
          const top = base.clone().addScaledVector(smp.up, smp.surface === 'orange_ramp' ? 1.15 : 0.85);
          pts.push(base.x, base.y, base.z, top.x, top.y, top.z);
          if (i < run.length - 1) {
            const a = i * 2;
            idxs.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        geo.setIndex(idxs);
        geo.computeVertexNormals();
        const m = new THREE.Mesh(geo, mat);
        m.material.side = THREE.DoubleSide;
        group.add(m);
        run = [];
      };
      for (const s of samples) {
        if (pred(s)) run.push(s);
        else flush();
      }
      flush();
    };
    buildRail((s) => s.surface === 'asphalt' || s.surface === 'skyway', railMat);
    buildRail((s) => s.surface === 'orange_ramp', orangeRailMat);
  }
  return group;
}

function buildGantry(smp: TrackSample, text: string, color: string, accentHex = 0x22d3ee): THREE.Group {
  const g = new THREE.Group();
  const pos = smp.pos.clone();
  g.position.copy(pos);
  const basis = new THREE.Matrix4().makeBasis(smp.right, smp.up, smp.tangent.clone().negate());
  g.quaternion.setFromRotationMatrix(basis);

  const pillarMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.65, roughness: 0.35 });
  const glowMat = new THREE.MeshBasicMaterial({ color: accentHex });
  const hw = smp.width * 0.5 + 0.9;

  for (const side of [-1, 1]) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(1.1, 8.8, 1.4), pillarMat);
    p.position.set(side * hw, 4.4, 0);
    g.add(p);

    const light = new THREE.Mesh(new THREE.BoxGeometry(0.28, 7.6, 1.55), glowMat);
    light.position.set(side * (hw - 0.55), 4.2, 0);
    g.add(light);
  }

  const bar = new THREE.Mesh(
    new THREE.BoxGeometry(hw * 2 + 1.2, 1.9, 0.9),
    new THREE.MeshBasicMaterial({ map: makeBannerTexture(text, color, '#ffffff') })
  );
  bar.position.set(0, 8.3, 0);
  g.add(bar);
  return g;
}

export function buildTrack(trackId: TrackId): BuiltTrack {
  const def = getTrackDef(trackId);
  const group = new THREE.Group();
  const { samples, totalLength } = generateSamples(trackId);

  const sampleAt = (s: number): TrackSample => {
    const clamped = Math.max(0, Math.min(totalLength, s));
    const idx = Math.min(samples.length - 1, Math.floor(clamped / 4.0));
    return samples[idx];
  };

  // Track surface meshes
  const asphaltTex = makeAsphaltTexture();
  const asphaltMat = new THREE.MeshStandardMaterial({
    map: asphaltTex,
    roughness: 0.85,
    metalness: 0.08,
    side: THREE.DoubleSide
  });
  const skywayMat = new THREE.MeshStandardMaterial({
    map: asphaltTex,
    color: 0xbdd1e0,
    roughness: 0.65,
    metalness: 0.2,
    side: THREE.DoubleSide
  });
  const orangeTex = makeOrangeRampTexture(def.accentRamp);
  const orangeMat = new THREE.MeshStandardMaterial({
    map: orangeTex,
    roughness: 0.42,
    metalness: 0.22,
    side: THREE.DoubleSide
  });
  const boostMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide
  });

  group.add(buildRibbonMesh(samples, (s) => s.surface === 'asphalt', asphaltMat));
  group.add(buildRibbonMesh(samples, (s) => s.surface === 'skyway', skywayMat));
  group.add(buildRibbonMesh(samples, (s) => s.surface === 'orange_ramp', orangeMat));
  group.add(buildRibbonMesh(samples, (s) => s.isBoost, boostMat, 0.08, 0.62, 0.14));
  group.add(buildSideRails(samples));

  // Underside concrete deck on skyways & ramps for realistic solidity
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.8, metalness: 0.15, side: THREE.DoubleSide });
  group.add(buildRibbonMesh(samples, (s) => s.surface === 'skyway' || s.surface === 'orange_ramp', deckMat, -0.85, 1.05));

  // Gantries (BOOST, APEX, FINISH)
  group.add(buildGantry(sampleAt(1088), 'STUNT RAMP', '#c2410c', 0x38bdf8));
  group.add(buildGantry(sampleAt(1368), 'APEX LOOP', '#0f172a', 0x22d3ee));
  group.add(buildGantry(sampleAt(1900), 'BOOST ZONE', '#0369a1', 0x22d3ee));
  group.add(buildGantry(sampleAt(2200), 'APEX', '#0f172a', 0x22d3ee));
  group.add(buildGantry(sampleAt(2490), 'MEGA JUMP', '#9a3412', 0xfacc15));
  const finishSample = sampleAt(3060);
  group.add(buildGantry(finishSample, 'FINISH', '#be185d', 0xf472b6));

  // Ground terrain & coastal ocean
  const groundMat = new THREE.MeshStandardMaterial({
    color: def.terrainColor,
    roughness: 0.96,
    metalness: 0.02
  });
  const terrainGeo = new THREE.PlaneGeometry(3600, 4800, 48, 64);
  terrainGeo.rotateX(-Math.PI / 2);
  const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    // Keep road corridor clear on the left/right, carve ocean coast near finish
    const corridorDist = Math.abs(x);
    let h = -2.2;
    if (z < -2300 && x < -45) {
      h = -18; // Coastal bay water depth
    } else if (corridorDist > 34) {
      h = Math.min(95, (corridorDist - 34) * 0.19) + Math.sin(z * 0.008) * 14 + Math.cos(x * 0.015) * 12;
    }
    posAttr.setY(i, h);
  }
  terrainGeo.computeVertexNormals();
  const terrain = new THREE.Mesh(terrainGeo, groundMat);
  terrain.position.set(0, -1.5, -1600);
  terrain.receiveShadow = true;
  group.add(terrain);

  // Sunlit coastal ocean
  const oceanGeo = new THREE.PlaneGeometry(4200, 5200);
  oceanGeo.rotateX(-Math.PI / 2);
  const oceanMat = new THREE.MeshStandardMaterial({
    color: def.waterColor,
    roughness: 0.18,
    metalness: 0.6
  });
  const ocean = new THREE.Mesh(oceanGeo, oceanMat);
  ocean.position.set(-400, -9.5, -2000);
  group.add(ocean);

  // Layered Ochre Canyon Cliffs along mountain section (0..1100)
  const cliffMat = new THREE.MeshStandardMaterial({ color: def.cliffColor, roughness: 0.94, flatShading: true });
  const cliffGeo = new THREE.DodecahedronGeometry(1, 1);
  const cliffInst = new THREE.InstancedMesh(cliffGeo, cliffMat, 140);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 140; i++) {
    const smp = sampleAt((i / 140) * 1120);
    const side = i % 2 === 0 ? 1 : -1;
    const dist = 28 + Math.random() * 68;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    dummy.position.set(p.x, p.y + Math.random() * 14 - 4, p.z);
    dummy.scale.set(10 + Math.random() * 20, 12 + Math.random() * 28, 12 + Math.random() * 22);
    dummy.rotation.set(Math.random(), Math.random() * Math.PI, Math.random() * 0.4);
    dummy.updateMatrix();
    cliffInst.setMatrixAt(i, dummy.matrix);
  }
  cliffInst.receiveShadow = true;
  group.add(cliffInst);

  // Instanced Pine Forest (360 trees flanking canyon & coastal finish)
  const trunkGeo = new THREE.CylinderGeometry(0.45, 0.7, 9, 6);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5b3a29, roughness: 0.95 });
  const leavesGeo = new THREE.ConeGeometry(4.6, 15, 7);
  const leavesMat = new THREE.MeshStandardMaterial({ color: 0x2d5a34, roughness: 0.9, flatShading: true });

  const treeCount = 360;
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
  const leaves = new THREE.InstancedMesh(leavesGeo, leavesMat, treeCount);
  for (let i = 0; i < treeCount; i++) {
    const onCoast = i > 260;
    const sPos = onCoast ? 2900 + Math.random() * 400 : Math.random() * 1150;
    const smp = sampleAt(sPos);
    const side = i % 2 === 0 ? 1 : -1;
    const dist = 16 + Math.random() * 65;
    const p = smp.pos.clone().addScaledVector(smp.right, side * dist);
    const sc = 0.75 + Math.random() * 0.95;

    dummy.position.set(p.x, p.y + 4 * sc - 1.5, p.z);
    dummy.scale.set(sc, sc, sc);
    dummy.rotation.set(0, Math.random() * Math.PI * 2, 0);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);

    dummy.position.set(p.x, p.y + 11.5 * sc - 1.5, p.z);
    dummy.updateMatrix();
    leaves.setMatrixAt(i, dummy.matrix);
  }
  group.add(trunks, leaves);

  // Smashable roadside wooden posts ("Landscaping" skill!)
  const smashables: SmashableProp[] = [];
  const postGeo = new THREE.BoxGeometry(0.65, 1.85, 0.65);
  const postMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.75 });
  for (let s = 140; s < 1020; s += 56) {
    const smp = sampleAt(s);
    const side = (s / 56) % 2 === 0 ? 1 : -1;
    const d = side * (smp.width * 0.44);
    const m = new THREE.Mesh(postGeo, postMat);
    const p = smp.pos.clone().addScaledVector(smp.right, d).addScaledVector(smp.up, 0.9);
    m.position.copy(p);
    m.castShadow = true;
    group.add(m);
    smashables.push({
      mesh: m,
      s,
      d,
      smashed: false,
      vel: new THREE.Vector3(),
      rotVel: new THREE.Vector3()
    });
  }

  // Twin Striped Red & White Hot Air Balloons framing the final jump (signature of Decent Driver.mp4!)
  const balloonTex = makeBalloonTexture();
  const balloons: Array<{ group: THREE.Group; baseY: number; phase: number }> = [];
  const launchSample = sampleAt(2730);
  for (const [idx, side] of [[-1], [1]].entries()) {
    const bg = new THREE.Group();
    const env = new THREE.Mesh(
      new THREE.SphereGeometry(18, 22, 16),
      new THREE.MeshStandardMaterial({ map: balloonTex, roughness: 0.65 })
    );
    env.scale.set(1, 1.24, 1);
    bg.add(env);

    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(8.5, 11, 16),
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.7 })
    );
    cone.rotation.x = Math.PI;
    cone.position.y = -21;
    bg.add(cone);

    const basket = new THREE.Mesh(
      new THREE.BoxGeometry(4.5, 3.8, 4.5),
      new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.9 })
    );
    basket.position.y = -32;
    bg.add(basket);

    const bp = launchSample.pos.clone().addScaledVector(launchSample.right, side[0] * 26);
    const baseY = bp.y + 8;
    bg.position.set(bp.x, baseY, bp.z);
    group.add(bg);
    balloons.push({ group: bg, baseY, phase: idx * 1.9 });
  }

  // Animated Pink Smoke Flares flanking FINISH line (exact signature of Decent Driver.mp4!)
  const smokeParticles: Array<{ mesh: THREE.Mesh; basePos: THREE.Vector3; phase: number; speed: number }> = [];
  const smokeGeo = new THREE.SphereGeometry(2.6, 10, 8);
  const smokeMat = new THREE.MeshBasicMaterial({
    color: 0xec4899,
    transparent: true,
    opacity: 0.56,
    depthWrite: false
  });
  for (const side of [-1, 1]) {
    const flarePos = finishSample.pos.clone().addScaledVector(finishSample.right, side * 12);
    const canister = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 0.45, 1.2, 8),
      new THREE.MeshStandardMaterial({ color: 0xdb2777 })
    );
    canister.position.set(flarePos.x, flarePos.y + 0.6, flarePos.z);
    group.add(canister);

    for (let i = 0; i < 18; i++) {
      const puff = new THREE.Mesh(smokeGeo, smokeMat.clone());
      group.add(puff);
      smokeParticles.push({
        mesh: puff,
        basePos: flarePos.clone(),
        phase: (i / 18) * 1.0,
        speed: 0.35 + Math.random() * 0.16
      });
    }
  }

  const updateDecor = (time: number, dt: number) => {
    for (const b of balloons) {
      b.group.position.y = b.baseY + Math.sin(time * 0.7 + b.phase) * 3.8;
      b.group.rotation.y = time * 0.08 + b.phase;
    }

    for (const p of smokeParticles) {
      const t = (p.phase + time * p.speed) % 1;
      const spread = 1.0 + t * 2.5;
      p.mesh.position.set(
        p.basePos.x + Math.sin(time * 1.5 + p.phase * 12) * t * 3.5,
        p.basePos.y + 1.5 + t * 26,
        p.basePos.z + Math.cos(time * 1.2 + p.phase * 9) * t * 2.5
      );
      p.mesh.scale.setScalar(spread);
      const m = p.mesh.material as THREE.MeshBasicMaterial;
      m.opacity = (1 - t) * 0.62;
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

  return { id: trackId, group, totalLength, samples, sampleAt, smashables, smokeParticles, balloons, updateDecor };
}
