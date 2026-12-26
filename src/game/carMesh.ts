import * as THREE from 'three';
import { getTireDef, type CarBuild, type FinishId, type LiveryId, type RimStyleId } from './catalog';

export interface BuiltCarRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  wheels: THREE.Group[];
  flameLeft: THREE.Mesh;
  flameRight: THREE.Mesh;
  tailLightMat: THREE.MeshStandardMaterial;
  nitroGlow: THREE.PointLight;
  setExhaustState: (throttle: boolean, nitro: boolean, boost: boolean, braking: boolean, time: number) => void;
  spinWheels: (distanceDelta: number, steerAngle: number) => void;
}

function createPaintTexture(
  paintHex: string,
  accentHex: string,
  finish: FinishId,
  livery: LiveryId
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = paintHex;
  ctx.fillRect(0, 0, 512, 512);

  if (finish === 'carbon') {
    ctx.globalAlpha = 0.2;
    for (let y = 0; y < 512; y += 8) {
      for (let x = 0; x < 512; x += 8) {
        ctx.fillStyle = ((x + y) / 8) % 2 === 0 ? '#000000' : '#4a5568';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.globalAlpha = 1;
  }

  if (livery === 'racing_stripe') {
    ctx.fillStyle = accentHex;
    ctx.fillRect(220, 0, 30, 512);
    ctx.fillRect(262, 0, 30, 512);
  } else if (livery === 'apex_pro') {
    ctx.fillStyle = accentHex;
    ctx.beginPath();
    ctx.moveTo(0, 420);
    ctx.lineTo(512, 160);
    ctx.lineTo(512, 210);
    ctx.lineTo(0, 470);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(246, 0, 20, 512);
  } else if (livery === 'horizon_split') {
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 0, 256, 512);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(248, 0, 16, 512);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildRimMesh(style: RimStyleId, rimColor: string): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(rimColor),
    metalness: 0.9,
    roughness: 0.22
  });
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.29, 14), mat);
  hub.rotation.z = Math.PI / 2;
  g.add(hub);

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.032, 8, 24), mat);
  ring.rotation.y = Math.PI / 2;
  ring.position.x = 0.12;
  g.add(ring);
  const ringIn = ring.clone();
  ringIn.position.x = -0.12;
  g.add(ringIn);

  if (style === 'five_spoke') {
    for (let i = 0; i < 5; i++) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.26, 0.045), mat);
      const a = (i / 5) * Math.PI * 2;
      sp.position.set(0.12, Math.cos(a) * 0.11, Math.sin(a) * 0.11);
      sp.rotation.x = a;
      g.add(sp);
    }
  } else if (style === 'mesh') {
    for (let i = 0; i < 10; i++) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.25, 0.022), mat);
      const a = (i / 10) * Math.PI * 2;
      sp.position.set(0.12, Math.cos(a) * 0.11, Math.sin(a) * 0.11);
      sp.rotation.x = a + 0.22;
      g.add(sp);
    }
  } else if (style === 'turbofan') {
    for (let i = 0; i < 12; i++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.24, 0.038), mat);
      const a = (i / 12) * Math.PI * 2;
      fin.position.set(0.11, Math.cos(a) * 0.11, Math.sin(a) * 0.11);
      fin.rotation.x = a + 0.55;
      g.add(fin);
    }
  } else {
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 0.04, 24),
      new THREE.MeshStandardMaterial({ color: rimColor, metalness: 0.78, roughness: 0.3 })
    );
    disc.rotation.z = Math.PI / 2;
    disc.position.x = 0.125;
    g.add(disc);
  }

  return g;
}

export function buildCarMesh(car: CarBuild): BuiltCarRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const cfg = car.bodyConfig;
  const tireDef = getTireDef(car.tireId);

  const widthScale = cfg.bodyWidth === 2 ? 1.07 : cfg.bodyWidth === 0 ? 0.94 : 1.0;
  const lengthScale = cfg.wheelbase === 2 ? 1.07 : cfg.wheelbase === 0 ? 0.94 : 1.0;
  const rideOffset = cfg.rideHeight === 0 ? 0 : cfg.rideHeight === 1 ? 0.07 : 0.14;

  const paintTex = createPaintTexture(cfg.paintColor, cfg.accentColor, cfg.finish, cfg.livery);
  const paintMat = new THREE.MeshPhysicalMaterial({
    map: paintTex,
    color: 0xffffff,
    metalness: cfg.finish === 'matte' ? 0.18 : cfg.finish === 'carbon' ? 0.55 : cfg.finish === 'pearl' ? 0.85 : 0.72,
    roughness: cfg.finish === 'matte' ? 0.68 : cfg.finish === 'carbon' ? 0.32 : 0.18,
    clearcoat: cfg.finish === 'matte' ? 0.15 : 1.0,
    clearcoatRoughness: cfg.finish === 'matte' ? 0.6 : 0.08
  });

  const accentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(cfg.accentColor),
    metalness: 0.6,
    roughness: 0.25
  });

  const carbonMat = new THREE.MeshStandardMaterial({
    color: 0x15181c,
    metalness: 0.35,
    roughness: 0.45
  });

  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0b1220,
    metalness: 0.1,
    roughness: 0.05,
    clearcoat: 1.0,
    reflectivity: 1.0,
    transparent: true,
    opacity: 0.88
  });

  const tailLightMat = new THREE.MeshStandardMaterial({
    color: 0xff2222,
    emissive: 0xff1111,
    emissiveIntensity: 1.5,
    roughness: 0.2
  });

  const headLightMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: 0xe0f2fe,
    emissiveIntensity: 2.0,
    roughness: 0.15
  });

  const yBase = 0.36 + rideOffset;

  // Main chassis silhouette per chassis type
  const bodyLength = (car.chassis === 'gt_apex' ? 4.45 : car.chassis === 'spyder_rs' ? 4.55 : 4.78) * lengthScale;
  const bodyWidth = (car.chassis === 'track_proto' ? 2.12 : 2.04) * widthScale;

  // Lower monocoque tub
  const lowerTub = new THREE.Mesh(
    new THREE.BoxGeometry(bodyWidth * 0.82, 0.32, bodyLength * 0.88),
    carbonMat
  );
  lowerTub.position.set(0, yBase + 0.12, 0);
  lowerTub.castShadow = true;
  lowerTub.receiveShadow = true;
  bodyGroup.add(lowerTub);

  // Sculpted upper hood & nose (car faces -Z)
  const mainBody = new THREE.Mesh(
    new THREE.BoxGeometry(bodyWidth * 0.94, 0.38, bodyLength * 0.72),
    paintMat
  );
  mainBody.position.set(0, yBase + 0.3, 0.06);
  mainBody.castShadow = true;
  mainBody.receiveShadow = true;
  bodyGroup.add(mainBody);

  // Low aero nose cone
  const nose = new THREE.Mesh(
    new THREE.BoxGeometry(bodyWidth * 0.74, 0.24, bodyLength * 0.32),
    paintMat
  );
  nose.position.set(0, yBase + 0.22, -bodyLength * 0.34);
  nose.rotation.x = 0.14;
  nose.castShadow = true;
  bodyGroup.add(nose);

  // Flared front & rear fenders
  const fenderGeo = new THREE.BoxGeometry(0.42 * widthScale, 0.44, 1.38 * lengthScale);
  const fL = new THREE.Mesh(fenderGeo, paintMat);
  fL.position.set(-bodyWidth * 0.42, yBase + 0.32, -bodyLength * 0.27);
  fL.castShadow = true;
  bodyGroup.add(fL);
  const fR = fL.clone();
  fR.position.x = -fL.position.x;
  bodyGroup.add(fR);

  const rFenderGeo = new THREE.BoxGeometry(0.48 * widthScale, 0.48, 1.52 * lengthScale);
  const rL = new THREE.Mesh(rFenderGeo, paintMat);
  rL.position.set(-bodyWidth * 0.44, yBase + 0.35, bodyLength * 0.25);
  rL.castShadow = true;
  bodyGroup.add(rL);
  const rR = rL.clone();
  rR.position.x = -rL.position.x;
  bodyGroup.add(rR);

  // Side aero skirts & orange/accent blade
  for (const side of [-1, 1]) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.22, bodyLength * 0.54), accentMat);
    blade.position.set(side * bodyWidth * 0.47, yBase + 0.22, 0.02);
    bodyGroup.add(blade);
  }

  // Cockpit canopy (teardrop hypercar shape)
  const canopyWidth = car.chassis === 'gt_apex' ? 1.34 : car.chassis === 'track_proto' ? 0.98 : 1.12;
  const canopyHeight = car.chassis === 'gt_apex' ? 0.46 : 0.38;
  const canopy = new THREE.Mesh(
    new THREE.SphereGeometry(canopyWidth * 0.52, 20, 14),
    car.chassis === 'spyder_rs' ? carbonMat : glassMat
  );
  canopy.scale.set(1.0, canopyHeight / (canopyWidth * 0.52), 1.95);
  canopy.position.set(0, yBase + 0.52, -0.05);
  canopy.castShadow = true;
  bodyGroup.add(canopy);

  if (car.chassis === 'spyder_rs') {
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.22, 0.45), glassMat);
    windshield.position.set(0, yBase + 0.62, -0.62);
    windshield.rotation.x = -0.42;
    bodyGroup.add(windshield);
  }

  // Roof air scoop & shark fin (Valkyrie / Track Proto signature)
  if (car.chassis === 'valkyrie' || car.chassis === 'track_proto') {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.34, 1.35 * lengthScale), paintMat);
    fin.position.set(0, yBase + 0.66, 0.92 * lengthScale);
    fin.castShadow = true;
    bodyGroup.add(fin);

    const scoop = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.16, 0.55), carbonMat);
    scoop.position.set(0, yBase + 0.84, 0.12);
    bodyGroup.add(scoop);

    // Side swan-like outer aero vanes from rear deck
    for (const side of [-1, 1]) {
      const vane = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.42, 0.85), carbonMat);
      vane.position.set(side * (bodyWidth * 0.48), yBase + 0.48, bodyLength * 0.35);
      vane.rotation.z = side * 0.18;
      bodyGroup.add(vane);
    }
  }

  // Front splitter
  if (cfg.frontSplitter !== 'stock') {
    const spDepth = cfg.frontSplitter === 'race' ? 0.55 : 0.3;
    const sp = new THREE.Mesh(
      new THREE.BoxGeometry(bodyWidth * (cfg.frontSplitter === 'race' ? 1.06 : 0.96), 0.055, spDepth),
      carbonMat
    );
    sp.position.set(0, yBase + 0.04, -bodyLength * 0.46);
    sp.castShadow = true;
    bodyGroup.add(sp);
  }

  // Rear diffuser (video signature extreme Valkyrie venturi tunnels!)
  const diffHeight = cfg.diffuser === 'extreme' ? 0.38 : cfg.diffuser === 'aero' ? 0.28 : 0.18;
  const diffBack = new THREE.Mesh(new THREE.BoxGeometry(bodyWidth * 0.84, diffHeight, 0.34), carbonMat);
  diffBack.position.set(0, yBase + 0.14, bodyLength * 0.46);
  bodyGroup.add(diffBack);
  const finCount = cfg.diffuser === 'extreme' ? 6 : cfg.diffuser === 'aero' ? 4 : 2;
  for (let i = 0; i < finCount; i++) {
    const t = (i / (finCount - 1)) * 2 - 1;
    const df = new THREE.Mesh(new THREE.BoxGeometry(0.045, diffHeight + 0.08, 0.48), carbonMat);
    df.position.set(t * bodyWidth * 0.36, yBase + 0.16, bodyLength * 0.48);
    bodyGroup.add(df);
  }

  // Rear Spoiler / Wing
  if (cfg.spoiler !== 'none') {
    if (cfg.spoiler === 'lip') {
      const lip = new THREE.Mesh(new THREE.BoxGeometry(bodyWidth * 0.86, 0.1, 0.22), accentMat);
      lip.position.set(0, yBase + 0.56, bodyLength * 0.43);
      bodyGroup.add(lip);
    } else {
      const wingW = cfg.spoiler === 'swan_neck' ? bodyWidth * 1.12 : bodyWidth * 0.98;
      const wingY = cfg.spoiler === 'swan_neck' ? yBase + 0.92 : yBase + 0.8;
      const wing = new THREE.Mesh(new THREE.BoxGeometry(wingW, 0.06, 0.38), carbonMat);
      wing.position.set(0, wingY, bodyLength * 0.42);
      wing.rotation.x = 0.14;
      wing.castShadow = true;
      bodyGroup.add(wing);

      for (const side of [-1, 1]) {
        const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.055, wingY - (yBase + 0.42), 0.18), carbonMat);
        pylon.position.set(side * 0.42, (wingY + yBase + 0.42) * 0.5, bodyLength * 0.38);
        bodyGroup.add(pylon);

        const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.3, 0.48), accentMat);
        endplate.position.set(side * wingW * 0.5, wingY - 0.02, bodyLength * 0.42);
        bodyGroup.add(endplate);
      }
    }
  }

  // Headlights & Taillights
  for (const side of [-1, 1]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.075, 0.08), headLightMat);
    hl.position.set(side * bodyWidth * 0.33, yBase + 0.33, -bodyLength * 0.47);
    bodyGroup.add(hl);

    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.075, 0.08), tailLightMat);
    tl.position.set(side * bodyWidth * 0.3, yBase + 0.42, bodyLength * 0.46);
    bodyGroup.add(tl);
  }

  // Exhaust pipes & dynamic flame cones (top rear center like Valkyrie!)
  const pipeGeo = new THREE.CylinderGeometry(0.075, 0.085, 0.28, 12);
  const pipeMat = new THREE.MeshStandardMaterial({ color: 0xb4977b, metalness: 0.9, roughness: 0.25 });
  const pL = new THREE.Mesh(pipeGeo, pipeMat);
  pL.rotation.x = Math.PI / 2;
  pL.position.set(-0.14, yBase + 0.38, bodyLength * 0.48);
  bodyGroup.add(pL);
  const pR = pL.clone();
  pR.position.x = 0.14;
  bodyGroup.add(pR);

  const flameGeo = new THREE.ConeGeometry(0.11, 0.72, 10);
  flameGeo.rotateX(Math.PI / 2);
  flameGeo.translate(0, 0, 0.36);
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xa855f7,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });
  const flameLeft = new THREE.Mesh(flameGeo, flameMat);
  flameLeft.position.set(-0.14, yBase + 0.38, bodyLength * 0.5);
  flameLeft.visible = false;
  bodyGroup.add(flameLeft);

  const flameRight = new THREE.Mesh(flameGeo, flameMat.clone());
  flameRight.position.set(0.14, yBase + 0.38, bodyLength * 0.5);
  flameRight.visible = false;
  bodyGroup.add(flameRight);

  const nitroGlow = new THREE.PointLight(0x8b5cf6, 0, 7);
  nitroGlow.position.set(0, yBase + 0.4, bodyLength * 0.6);
  bodyGroup.add(nitroGlow);

  // Wheels with custom tire sidewall & rims
  const wheels: THREE.Group[] = [];
  const wheelPositions: [number, number, number][] = [
    [-bodyWidth * 0.47, 0.35, -bodyLength * 0.29],
    [bodyWidth * 0.47, 0.35, -bodyLength * 0.29],
    [-bodyWidth * 0.49, 0.37, bodyLength * 0.28],
    [bodyWidth * 0.49, 0.37, bodyLength * 0.28]
  ];

  const tireMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(tireDef.sidewallColor),
    roughness: 0.82,
    metalness: 0.08
  });
  const stripeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(tireDef.stripeColor) });

  wheelPositions.forEach(([wx, wy, wz], idx) => {
    const isRear = idx >= 2;
    const wPivot = new THREE.Group();
    wPivot.position.set(wx, wy, wz);

    const wRoll = new THREE.Group();
    const radius = isRear ? 0.37 : 0.34;
    const tireW = isRear ? 0.34 : 0.28;

    const tireMesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, tireW, 24), tireMat);
    tireMesh.rotation.z = Math.PI / 2;
    tireMesh.castShadow = true;
    wRoll.add(tireMesh);

    const sidewallRing = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.83, 0.014, 6, 28), stripeMat);
    sidewallRing.rotation.y = Math.PI / 2;
    sidewallRing.position.x = wx < 0 ? -tireW * 0.502 : tireW * 0.502;
    wRoll.add(sidewallRing);

    const rim = buildRimMesh(cfg.rimStyle, cfg.rimColor);
    if (wx < 0) rim.rotation.y = Math.PI;
    wRoll.add(rim);

    wPivot.add(wRoll);
    wPivot.userData.roll = wRoll;
    wPivot.userData.isFront = idx < 2;
    root.add(wPivot);
    wheels.push(wPivot);
  });

  const setExhaustState = (throttle: boolean, nitro: boolean, boost: boolean, braking: boolean, time: number) => {
    tailLightMat.emissiveIntensity = braking ? 5.0 : 1.5;
    const showFlame = nitro || boost || (throttle && Math.sin(time * 28) > 0.72);
    flameLeft.visible = showFlame;
    flameRight.visible = showFlame;
    if (showFlame) {
      const flicker = 0.8 + Math.sin(time * 48) * 0.25;
      const len = nitro || boost ? 2.4 * flicker : 0.9 * flicker;
      const matL = flameLeft.material as THREE.MeshBasicMaterial;
      const matR = flameRight.material as THREE.MeshBasicMaterial;
      const col = boost ? 0x22d3ee : nitro ? 0x60a5fa : 0xf97316;
      matL.color.setHex(col);
      matR.color.setHex(col);
      flameLeft.scale.set(nitro || boost ? 1.3 : 0.8, nitro || boost ? 1.3 : 0.8, len);
      flameRight.scale.copy(flameLeft.scale);
      nitroGlow.color.setHex(col);
      nitroGlow.intensity = nitro || boost ? 4.2 : 1.0;
    } else {
      nitroGlow.intensity = 0;
    }
  };

  const spinWheels = (distanceDelta: number, steerAngle: number) => {
    wheels.forEach((wPivot) => {
      const roll = wPivot.userData.roll as THREE.Group;
      roll.rotation.x -= distanceDelta / 0.35;
      if (wPivot.userData.isFront) {
        wPivot.rotation.y = steerAngle;
      }
    });
  };

  return { root, bodyGroup, wheels, flameLeft, flameRight, tailLightMat, nitroGlow, setExhaustState, spinWheels };
}
