import express from 'express';
import http from 'http';
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const configPath = path.join(__dirname, 'firebase-applet-config.json');
let projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || '';
let firestoreDatabaseId = 'apex-horizon-db';
if (fs.existsSync(configPath)) {
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  projectId = cfg.projectId || projectId;
  firestoreDatabaseId = cfg.firestoreDatabaseId || firestoreDatabaseId;
}

const adminApp = getApps().length ? getApps()[0] : initializeApp(projectId ? { projectId } : undefined);
const adminDb = getFirestore(adminApp, firestoreDatabaseId);

// --- Authoritative Server Catalog (mirrors src/game/catalog.ts) ---
const CHASSIS_MAP = {
  valkyrie: { price: 0, basePi: 640 },
  gt_apex: { price: 18000, basePi: 580 },
  spyder_rs: { price: 36000, basePi: 715 },
  track_proto: { price: 68000, basePi: 810 },
  solaris_v12: { price: 0, basePi: 785 },
  aether_gt: { price: 0, basePi: 825 },
  kuro_drift: { price: 0, basePi: 620 },
  titan_e_suv: { price: 0, basePi: 670 },
  monarch_lux: { price: 0, basePi: 610 },
  nordic_jesko: { price: 0, basePi: 845 },
  stuttgart_99x: { price: 0, basePi: 765 },
  maranello_sf: { price: 0, basePi: 790 },
  cyber_phantom: { price: 0, basePi: 835 },
  detroit_viper: { price: 0, basePi: 645 }
};
const TIRE_MAP = {
  street_eco: { price: 0, piBonus: 0 },
  sport_grip: { price: 4500, piBonus: 26 },
  drift_pro: { price: 7500, piBonus: 22 },
  semi_slick: { price: 12500, piBonus: 48 },
  racing_slick: { price: 22000, piBonus: 74 },
  hyper_track: { price: 38000, piBonus: 102 }
};
const FINISH_MAP = { metallic: 0, matte: 1500, pearl: 3200, carbon: 5500 };
const LIVERY_SET = new Set(['none', 'racing_stripe', 'apex_pro', 'horizon_split']);
const BUMPER_SET = new Set(['stock', 'sport', 'gt_aero']);
const EXHAUST_SET = new Set(['dual', 'quad', 'center_titanium']);
const TINT_SET = new Set(['clear', 'smoked', 'limo']);
const HEADLIGHT_SET = new Set(['xenon', 'warm_gt', 'ice_blue']);
const SPOILER_MAP = {
  none: { price: 0, aeroBonus: 0 },
  lip: { price: 1800, aeroBonus: 5 },
  gt_wing: { price: 4200, aeroBonus: 12 },
  swan_neck: { price: 7800, aeroBonus: 18 }
};
const SPLITTER_MAP = {
  stock: { price: 0, aeroBonus: 0 },
  street: { price: 1500, aeroBonus: 5 },
  race: { price: 3800, aeroBonus: 10 }
};
const DIFFUSER_MAP = {
  stock: { price: 0, aeroBonus: 0 },
  aero: { price: 2200, aeroBonus: 6 },
  extreme: { price: 5400, aeroBonus: 13 }
};
const RIM_MAP = { five_spoke: 0, mesh: 1800, turbofan: 3600, aero_disc: 5200 };
const UPGRADE_COSTS = {
  engine: [2200, 4800, 9000, 16000, 26000],
  turbo: [2000, 4500, 8500, 15000, 24000],
  transmission: [1600, 3400, 6800, 12000, 19000],
  suspension: [1500, 3200, 6200, 11000, 17500],
  brakes: [1400, 2900, 5600, 9800, 15500],
  nitro: [1800, 3800, 7400, 13000, 21000],
  weight: [1900, 4000, 7800, 14000, 22500]
};
const TRACK_SET = new Set([
  'sierra_canyon',
  'red_rock_volcano',
  'pacific_horizon',
  'tokyo_neon_bay',
  'alpine_snow_pass',
  'yas_grand_circuit'
]);
const STARTER_PARTS = [
  'chassis:valkyrie',
  'finish:metallic',
  'finish:carbon',
  'spoiler:none',
  'spoiler:swan_neck',
  'splitter:stock',
  'splitter:race',
  'diffuser:stock',
  'diffuser:extreme',
  'rim:five_spoke'
];
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_CARS_PER_USER = 20;

function getTierFromPI(pi) {
  if (pi >= 900) return 'X';
  if (pi >= 800) return 'S';
  if (pi >= 700) return 'A';
  if (pi >= 600) return 'B';
  if (pi >= 500) return 'C';
  return 'D';
}

function computeServerPI(car) {
  const ch = CHASSIS_MAP[car.chassis] || CHASSIS_MAP.valkyrie;
  const tire = TIRE_MAP[car.tireId] || TIRE_MAP.street_eco;
  const u = car.upgrades;
  const sp = SPOILER_MAP[car.bodyConfig.spoiler] || SPOILER_MAP.none;
  const spl = SPLITTER_MAP[car.bodyConfig.frontSplitter] || SPLITTER_MAP.stock;
  const dif = DIFFUSER_MAP[car.bodyConfig.diffuser] || DIFFUSER_MAP.stock;
  const upgradePi =
    u.engine * 18 +
    u.turbo * 16 +
    u.transmission * 11 +
    u.suspension * 10 +
    u.brakes * 9 +
    u.nitro * 12 +
    u.weight * 14;
  const aeroPi = Math.round((sp.aeroBonus + spl.aeroBonus + dif.aeroBonus) * 0.65);
  const pi = Math.min(999, Math.max(100, Math.round(ch.basePi + tire.piBonus + upgradePi + aeroPi)));
  return { pi, tier: getTierFromPI(pi) };
}

function makeStarterCarDoc(ownerId) {
  const base = {
    ownerId,
    name: 'Valkyrie AMR Pro',
    chassis: 'valkyrie',
    bodyConfig: {
      paintColor: '#1f2329',
      accentColor: '#f97316',
      finish: 'carbon',
      livery: 'apex_pro',
      spoiler: 'swan_neck',
      frontSplitter: 'race',
      diffuser: 'extreme',
      rimStyle: 'five_spoke',
      rimColor: '#d4d4d8',
      rideHeight: 0,
      bodyWidth: 2,
      wheelbase: 1
    },
    tireId: 'street_eco',
    upgrades: {
      engine: 0,
      turbo: 0,
      transmission: 0,
      suspension: 0,
      brakes: 0,
      nitro: 0,
      weight: 0
    }
  };
  const { pi, tier } = computeServerPI(base);
  return { ...base, pi, tier };
}

function sanitizeDisplayName(raw) {
  const cleaned = String(raw || 'Driver').replace(/@\S+/g, '').trim().slice(0, 48);
  return cleaned.length > 0 ? cleaned : 'Driver';
}

function sanitizeColor(raw, fallback) {
  return typeof raw === 'string' && HEX_RE.test(raw) ? raw : fallback;
}

function sanitizeInt(raw, min, max, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function sanitizeClientCarBuild(raw, ownerId) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const bc = src.bodyConfig && typeof src.bodyConfig === 'object' ? src.bodyConfig : {};
  const up = src.upgrades && typeof src.upgrades === 'object' ? src.upgrades : {};
  const chassis = typeof src.chassis === 'string' && src.chassis in CHASSIS_MAP ? src.chassis : 'valkyrie';
  const tireId = typeof src.tireId === 'string' && src.tireId in TIRE_MAP ? src.tireId : 'street_eco';
  const base = {
    id: String(src.id || `car-${ownerId}`).slice(0, 64),
    ownerId,
    name: sanitizeDisplayName(src.name || 'Apex Supercar'),
    chassis,
    tireId,
    bodyConfig: {
      paintColor: sanitizeColor(bc.paintColor, '#1f2329'),
      accentColor: sanitizeColor(bc.accentColor, '#f97316'),
      finish: typeof bc.finish === 'string' && bc.finish in FINISH_MAP ? bc.finish : 'metallic',
      livery: LIVERY_SET.has(bc.livery) ? bc.livery : 'none',
      spoiler: typeof bc.spoiler === 'string' && bc.spoiler in SPOILER_MAP ? bc.spoiler : 'none',
      frontSplitter: typeof bc.frontSplitter === 'string' && bc.frontSplitter in SPLITTER_MAP ? bc.frontSplitter : 'stock',
      diffuser: typeof bc.diffuser === 'string' && bc.diffuser in DIFFUSER_MAP ? bc.diffuser : 'stock',
      rimStyle: typeof bc.rimStyle === 'string' && bc.rimStyle in RIM_MAP ? bc.rimStyle : 'five_spoke',
      rimColor: sanitizeColor(bc.rimColor, '#d4d4d8'),
      rideHeight: sanitizeInt(bc.rideHeight, 0, 2, 1),
      bodyWidth: sanitizeInt(bc.bodyWidth, 0, 2, 1),
      wheelbase: sanitizeInt(bc.wheelbase, 0, 2, 1),
      bumperStyle: BUMPER_SET.has(bc.bumperStyle) ? bc.bumperStyle : 'sport',
      exhaustStyle: EXHAUST_SET.has(bc.exhaustStyle) ? bc.exhaustStyle : 'dual',
      windowTint: TINT_SET.has(bc.windowTint) ? bc.windowTint : 'smoked',
      headlightTint: HEADLIGHT_SET.has(bc.headlightTint) ? bc.headlightTint : 'xenon',
      caliperColor: sanitizeColor(bc.caliperColor, '#ef4444')
    },
    upgrades: {
      engine: sanitizeInt(up.engine, 0, 5, 0),
      turbo: sanitizeInt(up.turbo, 0, 5, 0),
      transmission: sanitizeInt(up.transmission, 0, 5, 0),
      suspension: sanitizeInt(up.suspension, 0, 5, 0),
      brakes: sanitizeInt(up.brakes, 0, 5, 0),
      nitro: sanitizeInt(up.nitro, 0, 5, 0),
      weight: sanitizeInt(up.weight, 0, 5, 0)
    }
  };
  const { pi, tier } = computeServerPI(base);
  return { ...base, pi, tier };
}

function getPartPrice(partKey) {
  if (typeof partKey !== 'string') return null;
  const [cat, id] = partKey.split(':');
  if (cat === 'chassis' && id in CHASSIS_MAP) return CHASSIS_MAP[id].price;
  if (cat === 'finish' && id in FINISH_MAP) return FINISH_MAP[id];
  if (cat === 'spoiler' && id in SPOILER_MAP) return SPOILER_MAP[id].price;
  if (cat === 'splitter' && id in SPLITTER_MAP) return SPLITTER_MAP[id].price;
  if (cat === 'diffuser' && id in DIFFUSER_MAP) return DIFFUSER_MAP[id].price;
  if (cat === 'rim' && id in RIM_MAP) return RIM_MAP[id];
  return null;
}

function serializeCarDoc(id, d) {
  return {
    id,
    ownerId: d.ownerId,
    name: d.name,
    chassis: d.chassis,
    bodyConfig: d.bodyConfig,
    tireId: d.tireId,
    upgrades: d.upgrades,
    pi: d.pi,
    tier: d.tier
  };
}

function serializeProfileDoc(d) {
  return {
    uid: d.uid,
    displayName: d.displayName,
    credits: d.credits,
    xp: d.xp,
    level: d.level,
    activeCarId: d.activeCarId,
    ownedTires: d.ownedTires,
    ownedParts: d.ownedParts,
    racesCompleted: d.racesCompleted,
    wins: d.wins,
    bestSkillChain: d.bestSkillChain
  };
}

// Active race sessions for anti-cheat finish validation
const raceSessions = new Map();
function createRaceSession({ uid, trackId, carId, pi, tier, isOnline, opponentsCount }) {
  const sessionId = crypto.randomBytes(16).toString('hex');
  const session = {
    sessionId,
    uid,
    trackId,
    carId,
    pi,
    tier,
    isOnline: Boolean(isOnline),
    opponentsCount: sanitizeInt(opponentsCount, 1, 15, 7),
    startedAtMs: Date.now(),
    used: false
  };
  raceSessions.set(sessionId, session);
  setTimeout(() => raceSessions.delete(sessionId), 35 * 60 * 1000).unref();
  return session;
}

// Auth middleware verifying Firebase ID token on all mutating API routes
async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing bearer token' });
  }
  const token = authHeader.slice(7).trim();
  try {
    req.user = await getAuth(adminApp).verifyIdToken(token);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

const app = express();
const distDir = path.join(__dirname, 'dist');

app.use(express.json({ limit: '256kb' }));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    activeRooms: rooms.size,
    waitingPlayers: [...rooms.values()].reduce((acc, r) => acc + (r.state === 'waiting' ? r.players.size : 0), 0)
  });
});

// Bootstrap or fetch player's profile and cars
app.get('/api/bootstrap', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const profileRef = adminDb.collection('profiles').doc(uid);
    let profileSnap = await profileRef.get();
    let profileData;

    if (!profileSnap.exists) {
      profileData = {
        uid,
        displayName: sanitizeDisplayName(req.user.name),
        credits: 12000,
        xp: 0,
        level: 1,
        activeCarId: '',
        ownedTires: ['street_eco'],
        ownedParts: [...STARTER_PARTS],
        racesCompleted: 0,
        wins: 0,
        bestSkillChain: 0,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      };
      await profileRef.set(profileData);
    } else {
      profileData = profileSnap.data();
    }

    const carsSnap = await adminDb.collection('cars').where('ownerId', '==', uid).limit(MAX_CARS_PER_USER).get();
    let cars = carsSnap.docs.map((d) => serializeCarDoc(d.id, d.data()));

    if (cars.length === 0) {
      const starter = makeStarterCarDoc(uid);
      const docRef = await adminDb.collection('cars').add({
        ...starter,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
      cars = [{ id: docRef.id, ...starter }];
      profileData.activeCarId = docRef.id;
      await profileRef.update({ activeCarId: docRef.id, updatedAt: FieldValue.serverTimestamp() });
    } else if (!cars.some((c) => c.id === profileData.activeCarId)) {
      profileData.activeCarId = cars[0].id;
      await profileRef.update({ activeCarId: cars[0].id, updatedAt: FieldValue.serverTimestamp() });
    }

    return res.json({ profile: serializeProfileDoc(profileData), cars });
  } catch (err) {
    console.error('Bootstrap error:', err);
    return res.status(500).json({ error: 'Failed to load profile' });
  }
});

// Switch active car (verifies ownership)
app.post('/api/profile/active-car', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const carId = String(req.body?.carId || '').trim();
    if (!carId) return res.status(400).json({ error: 'carId required' });
    const carSnap = await adminDb.collection('cars').doc(carId).get();
    if (!carSnap.exists || carSnap.data().ownerId !== uid) {
      return res.status(403).json({ error: 'Car not owned by caller' });
    }
    await adminDb.collection('profiles').doc(uid).update({
      activeCarId: carId,
      updatedAt: FieldValue.serverTimestamp()
    });
    return res.json({ ok: true, activeCarId: carId });
  } catch (err) {
    console.error('Active car error:', err);
    return res.status(500).json({ error: 'Failed to switch car' });
  }
});

// Create a brand new custom car (capped at MAX_CARS_PER_USER)
app.post('/api/cars', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const existing = await adminDb.collection('cars').where('ownerId', '==', uid).get();
    if (existing.size >= MAX_CARS_PER_USER) {
      return res.status(400).json({ error: `Garage limit reached (${MAX_CARS_PER_USER})` });
    }
    const base = makeStarterCarDoc(uid);
    const reqName = String(req.body?.name || `Custom Car #${existing.size + 1}`).trim().slice(0, 48);
    if (reqName) base.name = reqName;
    if (req.body?.bodyConfig?.paintColor && HEX_RE.test(req.body.bodyConfig.paintColor)) {
      base.bodyConfig.paintColor = req.body.bodyConfig.paintColor;
    }
    const { pi, tier } = computeServerPI(base);
    const payload = { ...base, pi, tier, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
    const docRef = await adminDb.collection('cars').add(payload);
    await adminDb.collection('profiles').doc(uid).update({
      activeCarId: docRef.id,
      updatedAt: FieldValue.serverTimestamp()
    });
    return res.json({ car: serializeCarDoc(docRef.id, { ...base, pi, tier }) });
  } catch (err) {
    console.error('Create car error:', err);
    return res.status(500).json({ error: 'Failed to create car' });
  }
});

// Update cosmetic/aero/body configuration of an owned car (verifies owned parts & recomputes PI)
app.put('/api/cars/:carId', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const carId = String(req.params.carId || '').trim();
    const body = req.body || {};

    const result = await adminDb.runTransaction(async (tx) => {
      const profileRef = adminDb.collection('profiles').doc(uid);
      const carRef = adminDb.collection('cars').doc(carId);
      const [profileSnap, carSnap] = await Promise.all([tx.get(profileRef), tx.get(carRef)]);
      if (!profileSnap.exists || !carSnap.exists) throw Object.assign(new Error('Not found'), { status: 404 });
      const profile = profileSnap.data();
      const car = carSnap.data();
      if (car.ownerId !== uid) throw Object.assign(new Error('Forbidden'), { status: 403 });

      const ownedParts = new Set(Array.isArray(profile.ownedParts) ? profile.ownedParts : STARTER_PARTS);
      const ownedTires = new Set(Array.isArray(profile.ownedTires) ? profile.ownedTires : ['street_eco']);

      const chassis =
        body.chassis in CHASSIS_MAP &&
        (CHASSIS_MAP[body.chassis].price === 0 || ownedParts.has(`chassis:${body.chassis}`))
          ? body.chassis
          : car.chassis;
      const tireId = body.tireId in TIRE_MAP && ownedTires.has(body.tireId) ? body.tireId : car.tireId;

      const bc = body.bodyConfig || {};
      const finish = bc.finish in FINISH_MAP && (FINISH_MAP[bc.finish] === 0 || ownedParts.has(`finish:${bc.finish}`)) ? bc.finish : car.bodyConfig.finish;
      const spoiler = bc.spoiler in SPOILER_MAP && (SPOILER_MAP[bc.spoiler].price === 0 || ownedParts.has(`spoiler:${bc.spoiler}`)) ? bc.spoiler : car.bodyConfig.spoiler;
      const frontSplitter = bc.frontSplitter in SPLITTER_MAP && (SPLITTER_MAP[bc.frontSplitter].price === 0 || ownedParts.has(`splitter:${bc.frontSplitter}`)) ? bc.frontSplitter : car.bodyConfig.frontSplitter;
      const diffuser = bc.diffuser in DIFFUSER_MAP && (DIFFUSER_MAP[bc.diffuser].price === 0 || ownedParts.has(`diffuser:${bc.diffuser}`)) ? bc.diffuser : car.bodyConfig.diffuser;
      const rimStyle = bc.rimStyle in RIM_MAP && (RIM_MAP[bc.rimStyle] === 0 || ownedParts.has(`rim:${bc.rimStyle}`)) ? bc.rimStyle : car.bodyConfig.rimStyle;

      const updated = {
        ...car,
        name: sanitizeDisplayName(body.name || car.name),
        chassis,
        tireId,
        bodyConfig: {
          paintColor: sanitizeColor(bc.paintColor, car.bodyConfig.paintColor),
          accentColor: sanitizeColor(bc.accentColor, car.bodyConfig.accentColor),
          finish,
          livery: LIVERY_SET.has(bc.livery) ? bc.livery : car.bodyConfig.livery,
          spoiler,
          frontSplitter,
          diffuser,
          rimStyle,
          rimColor: sanitizeColor(bc.rimColor, car.bodyConfig.rimColor),
          rideHeight: sanitizeInt(bc.rideHeight, 0, 2, car.bodyConfig.rideHeight),
          bodyWidth: sanitizeInt(bc.bodyWidth, 0, 2, car.bodyConfig.bodyWidth),
          wheelbase: sanitizeInt(bc.wheelbase, 0, 2, car.bodyConfig.wheelbase),
          bumperStyle: BUMPER_SET.has(bc.bumperStyle) ? bc.bumperStyle : (car.bodyConfig.bumperStyle || 'sport'),
          exhaustStyle: EXHAUST_SET.has(bc.exhaustStyle) ? bc.exhaustStyle : (car.bodyConfig.exhaustStyle || 'dual'),
          windowTint: TINT_SET.has(bc.windowTint) ? bc.windowTint : (car.bodyConfig.windowTint || 'smoked'),
          headlightTint: HEADLIGHT_SET.has(bc.headlightTint) ? bc.headlightTint : (car.bodyConfig.headlightTint || 'xenon'),
          caliperColor: sanitizeColor(bc.caliperColor, car.bodyConfig.caliperColor || '#ef4444')
        }
      };

      const { pi, tier } = computeServerPI(updated);
      updated.pi = pi;
      updated.tier = tier;

      tx.update(carRef, {
        name: updated.name,
        chassis: updated.chassis,
        tireId: updated.tireId,
        bodyConfig: updated.bodyConfig,
        pi,
        tier,
        updatedAt: FieldValue.serverTimestamp()
      });

      return serializeCarDoc(carId, updated);
    });

    return res.json({ car: result });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Failed to save car' });
  }
});

function appendLedgerEntry(tx, uid, entry) {
  const ledgerRef = adminDb.collection('currency_ledger').doc();
  tx.set(ledgerRef, {
    uid,
    currency: 'CR',
    type: String(entry.type || 'adjustment'),
    delta: Math.round(Number(entry.delta || 0)),
    balanceAfter: Math.round(Number(entry.balanceAfter || 0)),
    reason: String(entry.reason || '').slice(0, 120),
    refId: String(entry.refId || '').slice(0, 96),
    createdAt: FieldValue.serverTimestamp()
  });
}

// Purchase a visual/chassis/aero part atomically
app.post('/api/shop/part', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const partKey = String(req.body?.partKey || '');
    const price = getPartPrice(partKey);
    if (price === null) return res.status(400).json({ error: 'Unknown part' });

    const profile = await adminDb.runTransaction(async (tx) => {
      const ref = adminDb.collection('profiles').doc(uid);
      const snap = await tx.get(ref);
      if (!snap.exists) throw Object.assign(new Error('Profile not found'), { status: 404 });
      const data = snap.data();
      const owned = new Set(Array.isArray(data.ownedParts) ? data.ownedParts : STARTER_PARTS);
      if (owned.has(partKey) || price === 0) return serializeProfileDoc(data);
      if (data.credits < price) throw Object.assign(new Error('Insufficient credits'), { status: 400 });

      owned.add(partKey);
      const nextCredits = data.credits - price;
      const nextOwned = [...owned];
      tx.update(ref, {
        credits: nextCredits,
        ownedParts: nextOwned,
        updatedAt: FieldValue.serverTimestamp()
      });
      appendLedgerEntry(tx, uid, {
        type: 'shop_part',
        delta: -price,
        balanceAfter: nextCredits,
        reason: `Purchased part ${partKey}`,
        refId: partKey
      });
      return serializeProfileDoc({ ...data, credits: nextCredits, ownedParts: nextOwned });
    });

    return res.json({ profile });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Purchase failed' });
  }
});

// Purchase and/or equip a tire compound atomically
app.post('/api/shop/tire', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const tireId = String(req.body?.tireId || '');
    const carId = String(req.body?.carId || '');
    if (!(tireId in TIRE_MAP)) return res.status(400).json({ error: 'Unknown tire' });
    const tire = TIRE_MAP[tireId];

    const out = await adminDb.runTransaction(async (tx) => {
      const pRef = adminDb.collection('profiles').doc(uid);
      const cRef = adminDb.collection('cars').doc(carId);
      const [pSnap, cSnap] = await Promise.all([tx.get(pRef), tx.get(cRef)]);
      if (!pSnap.exists || !cSnap.exists) throw Object.assign(new Error('Not found'), { status: 404 });
      const pData = pSnap.data();
      const cData = cSnap.data();
      if (cData.ownerId !== uid) throw Object.assign(new Error('Forbidden'), { status: 403 });

      const owned = new Set(Array.isArray(pData.ownedTires) ? pData.ownedTires : ['street_eco']);
      let nextCredits = pData.credits;
      let spent = 0;
      if (!owned.has(tireId) && tire.price > 0) {
        if (pData.credits < tire.price) throw Object.assign(new Error('Insufficient credits'), { status: 400 });
        nextCredits -= tire.price;
        spent = tire.price;
        owned.add(tireId);
      }

      const nextOwned = [...owned];
      const nextCar = { ...cData, tireId };
      const { pi, tier } = computeServerPI(nextCar);
      nextCar.pi = pi;
      nextCar.tier = tier;

      tx.update(pRef, { credits: nextCredits, ownedTires: nextOwned, updatedAt: FieldValue.serverTimestamp() });
      tx.update(cRef, { tireId, pi, tier, updatedAt: FieldValue.serverTimestamp() });
      if (spent > 0) {
        appendLedgerEntry(tx, uid, {
          type: 'shop_tire',
          delta: -spent,
          balanceAfter: nextCredits,
          reason: `Purchased tire ${tireId}`,
          refId: `${carId}:${tireId}`
        });
      }
      return {
        profile: serializeProfileDoc({ ...pData, credits: nextCredits, ownedTires: nextOwned }),
        car: serializeCarDoc(carId, nextCar)
      };
    });

    return res.json(out);
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Tire purchase failed' });
  }
});

// Purchase performance upgrade level atomically
app.post('/api/shop/upgrade', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const carId = String(req.body?.carId || '');
    const key = String(req.body?.key || '');
    if (!(key in UPGRADE_COSTS)) return res.status(400).json({ error: 'Unknown upgrade' });

    const out = await adminDb.runTransaction(async (tx) => {
      const pRef = adminDb.collection('profiles').doc(uid);
      const cRef = adminDb.collection('cars').doc(carId);
      const [pSnap, cSnap] = await Promise.all([tx.get(pRef), tx.get(cRef)]);
      if (!pSnap.exists || !cSnap.exists) throw Object.assign(new Error('Not found'), { status: 404 });
      const pData = pSnap.data();
      const cData = cSnap.data();
      if (cData.ownerId !== uid) throw Object.assign(new Error('Forbidden'), { status: 403 });

      const curLvl = Number(cData.upgrades?.[key] || 0);
      if (curLvl >= 5) throw Object.assign(new Error('Already maxed'), { status: 400 });
      const cost = UPGRADE_COSTS[key][curLvl];
      if (pData.credits < cost) throw Object.assign(new Error('Insufficient credits'), { status: 400 });

      const nextCredits = pData.credits - cost;
      const nextUpgrades = { ...cData.upgrades, [key]: curLvl + 1 };
      const nextCar = { ...cData, upgrades: nextUpgrades };
      const { pi, tier } = computeServerPI(nextCar);
      nextCar.pi = pi;
      nextCar.tier = tier;

      tx.update(pRef, { credits: nextCredits, updatedAt: FieldValue.serverTimestamp() });
      tx.update(cRef, { upgrades: nextUpgrades, pi, tier, updatedAt: FieldValue.serverTimestamp() });
      appendLedgerEntry(tx, uid, {
        type: 'shop_upgrade',
        delta: -cost,
        balanceAfter: nextCredits,
        reason: `Upgraded ${key} to Lv.${curLvl + 1}`,
        refId: `${carId}:${key}:${curLvl + 1}`
      });
      return {
        profile: serializeProfileDoc({ ...pData, credits: nextCredits }),
        car: serializeCarDoc(carId, nextCar)
      };
    });

    return res.json(out);
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Upgrade failed' });
  }
});

// Register start of an authenticated race session
app.post('/api/races/start', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const trackId = TRACK_SET.has(req.body?.trackId) ? req.body.trackId : 'sierra_canyon';
    const carId = String(req.body?.carId || '');
    const carSnap = await adminDb.collection('cars').doc(carId).get();
    if (!carSnap.exists || carSnap.data().ownerId !== uid) {
      return res.status(403).json({ error: 'Invalid car' });
    }
    const car = carSnap.data();
    const session = createRaceSession({
      uid,
      trackId,
      carId,
      pi: car.pi,
      tier: car.tier,
      isOnline: Boolean(req.body?.isOnline),
      opponentsCount: req.body?.opponentsCount
    });
    return res.json({ sessionId: session.sessionId });
  } catch (err) {
    console.error('Start race session error:', err);
    return res.status(500).json({ error: 'Failed to start session' });
  }
});

// Validate finish & award CR/XP/Leaderboard atomically server-side
app.post('/api/races/finish', requireAuth, async (req, res) => {
  try {
    const uid = req.user.uid;
    const body = req.body || {};
    const sessionId = String(body.sessionId || '');
    const session = raceSessions.get(sessionId);
    if (!session || session.uid !== uid || session.used) {
      return res.status(400).json({ error: 'Invalid or already claimed race session' });
    }

    const elapsedRealMs = Date.now() - session.startedAtMs;
    if (elapsedRealMs < 18000) {
      return res.status(400).json({ error: 'Race finished too fast to verify' });
    }

    session.used = true;
    raceSessions.delete(sessionId);

    const minFinishMs = Math.max(25000, Math.min(elapsedRealMs, 1800000));
    const finishTimeMs = sanitizeInt(body.finishTimeMs, minFinishMs, 1800000, minFinishMs);
    const position = sanitizeInt(body.position, 1, session.opponentsCount + 1, 1);
    const skillScore = sanitizeInt(body.skillScore, 0, 240000, 0);
    const rawMult = Number(body.maxMultiplier);
    const maxMultiplier = Number.isFinite(rawMult) ? Math.min(6, Math.max(1, rawMult)) : 1;

    const participation = 2200;
    const baseReward = [9500, 7200, 5600, 4400, 3500, 2900, 2500, 2200][position - 1] || 2200;
    const placement = Math.max(0, baseReward - participation);
    const skillBonus = Math.min(10000, Math.round(skillScore * 0.14));
    const onlineBonus = session.isOnline ? 2000 : 0;
    const creditsEarned = participation + placement + skillBonus + onlineBonus;
    const rewardBreakdown = {
      participation,
      placement,
      cleanBonus: skillBonus,
      onlineBonus
    };
    const xpEarned = Math.min(6000, Math.round(Math.max(1, 9 - position) * 165 + skillScore * 0.03 + (session.isOnline ? 220 : 0)));

    const out = await adminDb.runTransaction(async (tx) => {
      const pRef = adminDb.collection('profiles').doc(uid);
      const cRef = adminDb.collection('cars').doc(session.carId);
      const [pSnap, cSnap] = await Promise.all([tx.get(pRef), tx.get(cRef)]);
      if (!pSnap.exists || !cSnap.exists) throw Object.assign(new Error('Profile or car missing'), { status: 404 });
      const pData = pSnap.data();
      const cData = cSnap.data();

      const nextCredits = Math.min(10000000, pData.credits + creditsEarned);
      const nextXp = pData.xp + xpEarned;
      const nextLevel = Math.max(1, Math.floor(nextXp / 1000) + 1);
      const nextRaces = pData.racesCompleted + 1;
      const nextWins = pData.wins + (position === 1 ? 1 : 0);
      const nextBestSkill = Math.max(pData.bestSkillChain, skillScore);

      tx.update(pRef, {
        credits: nextCredits,
        xp: nextXp,
        level: nextLevel,
        racesCompleted: nextRaces,
        wins: nextWins,
        bestSkillChain: nextBestSkill,
        updatedAt: FieldValue.serverTimestamp()
      });

      const resRef = adminDb.collection('race_results').doc();
      tx.set(resRef, {
        ownerId: uid,
        driverName: sanitizeDisplayName(pData.displayName),
        trackId: session.trackId,
        carName: cData.name,
        chassis: cData.chassis,
        pi: cData.pi,
        tier: cData.tier,
        finishTimeMs,
        position,
        skillScore,
        maxMultiplier,
        creditsEarned,
        rewardBreakdown,
        xpEarned,
        isOnline: session.isOnline,
        opponentsCount: session.opponentsCount,
        createdAt: FieldValue.serverTimestamp()
      });

      appendLedgerEntry(tx, uid, {
        type: 'race_reward',
        delta: creditsEarned,
        balanceAfter: nextCredits,
        reason: `Race P${position} on ${session.trackId} (${session.isOnline ? 'Online' : 'AI'})`,
        refId: resRef.id
      });

      return {
        profile: serializeProfileDoc({
          ...pData,
          credits: nextCredits,
          xp: nextXp,
          level: nextLevel,
          racesCompleted: nextRaces,
          wins: nextWins,
          bestSkillChain: nextBestSkill
        }),
        creditsEarned,
        rewardBreakdown,
        xpEarned,
        resultId: resRef.id
      };
    });

    return res.json(out);
  } catch (err) {
    console.error('Finish race error:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Failed to record result' });
  }
});

if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
} else {
  app.get('*', (_req, res) => {
    res.status(503).send('Build not found. Run npm run build first.');
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/race' });

const MAX_RACERS = 8;
const MATCH_PI_WINDOW = 110;
const COUNTDOWN_MS = 8000;
const PRIVATE_IDLE_TIMEOUT_MS = 20 * 60 * 1000;

const rooms = new Map();
const privateRoomsByCode = new Map();
let roomSeq = 1;

const AI_NAMES = [
  'K. Al-Mansoor',
  'M. Rossi',
  'S. Tanaka',
  'A. Hassan',
  'L. Moreau',
  'R. Vance',
  'T. Novak',
  'D. Silva'
];

function avgRoomPI(room) {
  if (room.players.size === 0) return 640;
  let sum = 0;
  for (const p of room.players.values()) sum += p.pi;
  return sum / room.players.size;
}

function safeSend(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRoom(room, payload, excludeUid = null) {
  const msg = JSON.stringify(payload);
  for (const p of room.players.values()) {
    if (excludeUid && p.uid === excludeUid) continue;
    if (p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(msg);
    }
  }
}

function allocateRoomCode() {
  for (let attempt = 0; attempt < 200; attempt++) {
    const code = String(1000 + Math.floor(Math.random() * 9000));
    if (!privateRoomsByCode.has(code)) return code;
  }
  return String(1000 + (roomSeq % 8999));
}

function destroyRoom(room) {
  if (!room) return;
  if (room.timer) {
    clearTimeout(room.timer);
    room.timer = null;
  }
  if (room.idleTimer) {
    clearTimeout(room.idleTimer);
    room.idleTimer = null;
  }
  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
  }
  if (room.roomCode) {
    privateRoomsByCode.delete(room.roomCode);
  }
  rooms.delete(room.id);
}

function computeAiFillCount(room, humanCount) {
  if (room.isPrivate && room.aiFillEnabled === false) {
    return humanCount < 2 ? 1 : 0;
  }
  return Math.max(0, MAX_RACERS - humanCount);
}

function buildLobbySnapshot(room) {
  const avgPi = Math.round(avgRoomPI(room));
  const humanPlayers = [...room.players.values()].map((p) => ({
    uid: p.uid,
    displayName: p.displayName,
    pi: p.pi,
    tier: p.tier,
    slot: p.slot,
    chassis: p.carSnapshot?.chassis || 'valkyrie',
    isGuest: Boolean(p.isGuest),
    isHost: room.hostUid === p.uid
  }));
  return {
    type: 'LOBBY_UPDATE',
    roomId: room.id,
    isPrivate: Boolean(room.isPrivate),
    roomCode: room.roomCode || null,
    hostUid: room.hostUid || null,
    aiFillEnabled: room.aiFillEnabled !== false,
    trackId: room.trackId,
    avgPi,
    tier: getTierFromPI(avgPi),
    countdownMs: room.isPrivate ? 0 : Math.max(0, room.startDeadline - Date.now()),
    players: humanPlayers,
    aiFillCount: computeAiFillCount(room, humanPlayers.length)
  };
}

function buildAiRacers(room, startSlotOffset) {
  const avgPi = Math.round(avgRoomPI(room));
  const count = computeAiFillCount(room, room.players.size);
  const racers = [];
  for (let i = 0; i < count; i++) {
    const jitter = Math.round((Math.random() * 2 - 1) * 42);
    const pi = Math.min(999, Math.max(100, avgPi + jitter));
    const seed = Math.floor(Math.random() * 1000) + i * 17;
    racers.push({
      id: `ai-${room.id}-${i}`,
      displayName: AI_NAMES[(seed + i) % AI_NAMES.length],
      pi,
      tier: getTierFromPI(pi),
      slot: startSlotOffset + i,
      seed
    });
  }
  return racers;
}

function startRoomRace(room) {
  if (room.state !== 'waiting') return;
  if (room.timer) {
    clearTimeout(room.timer);
    room.timer = null;
  }
  if (room.idleTimer) {
    clearTimeout(room.idleTimer);
    room.idleTimer = null;
  }
  if (room.roomCode) {
    privateRoomsByCode.delete(room.roomCode);
  }
  if (room.players.size === 0) {
    destroyRoom(room);
    return;
  }
  room.state = 'racing';
  let slot = 0;
  const players = [];
  for (const p of room.players.values()) {
    p.slot = slot++;
    players.push({
      uid: p.uid,
      displayName: p.displayName,
      pi: p.pi,
      tier: p.tier,
      slot: p.slot,
      isGuest: Boolean(p.isGuest),
      carSnapshot: p.carSnapshot
    });
  }
  room.aiRacers = buildAiRacers(room, slot);
  room.startAt = Date.now() + 2600;
  const totalRacers = players.length + room.aiRacers.length;

  for (const p of room.players.values()) {
    const session = p.isGuest
      ? { sessionId: '' }
      : createRaceSession({
          uid: p.uid,
          trackId: room.trackId,
          carId: p.carId,
          pi: p.pi,
          tier: p.tier,
          isOnline: true,
          opponentsCount: Math.max(1, totalRacers - 1)
        });
    safeSend(p.ws, {
      type: 'RACE_START',
      roomId: room.id,
      isPrivate: Boolean(room.isPrivate),
      roomCode: room.roomCode || null,
      sessionId: session.sessionId,
      trackId: room.trackId,
      startAt: room.startAt,
      avgPi: Math.round(avgRoomPI(room)),
      players,
      aiRacers: room.aiRacers
    });
  }

  room.cleanupTimer = setTimeout(() => {
    destroyRoom(room);
  }, 10 * 60 * 1000);
}

function removePlayerFromRoom(room, uid) {
  if (!room) return;
  room.players.delete(uid);
  if (room.players.size === 0) {
    destroyRoom(room);
    return;
  }
  if (room.state === 'waiting') {
    if (room.isPrivate && room.hostUid === uid) {
      const nextHost = room.players.values().next().value;
      if (nextHost) room.hostUid = nextHost.uid;
    }
    broadcastRoom(room, buildLobbySnapshot(room));
  } else {
    broadcastRoom(room, { type: 'PLAYER_LEFT', uid });
  }
}

/**
 * Resolves either an authenticated Firebase Google driver OR an instant Guest driver
 * with server-authoritative car sanitization & PI computation (never trusting client PI).
 */
async function resolveRacerParticipant(msg) {
  if (msg.idToken && typeof msg.idToken === 'string' && msg.idToken.trim().length > 0) {
    const decoded = await getAuth(adminApp).verifyIdToken(msg.idToken);
    const uid = decoded.uid;
    const requestedCarId = String(msg.carId || '').trim();
    const [pSnap, cSnap] = await Promise.all([
      adminDb.collection('profiles').doc(uid).get(),
      requestedCarId ? adminDb.collection('cars').doc(requestedCarId).get() : Promise.resolve(null)
    ]);

    const displayName = sanitizeDisplayName(
      msg.driverName || (pSnap && pSnap.exists ? pSnap.data().displayName : decoded.name)
    );

    if (cSnap && cSnap.exists && cSnap.data().ownerId === uid) {
      const carData = cSnap.data();
      const { pi, tier } = computeServerPI(carData);
      return {
        uid,
        isGuest: false,
        carId: cSnap.id,
        displayName,
        pi,
        tier,
        carSnapshot: serializeCarDoc(cSnap.id, { ...carData, pi, tier })
      };
    }

    // Signed-in user driving one of the 14 showroom/local presets not yet saved as a separate doc
    const sanitized = sanitizeClientCarBuild(msg.carBuild, uid);
    return {
      uid,
      isGuest: false,
      carId: sanitized.id,
      displayName,
      pi: sanitized.pi,
      tier: sanitized.tier,
      carSnapshot: sanitized
    };
  }

  // Instant Guest Mode (1-tap friend room link or instant PUBG queue without Google sign-in wall)
  const rawGuestId = String(msg.guestId || '').trim();
  const uid = /^guest-[a-zA-Z0-9_-]{6,36}$/.test(rawGuestId)
    ? rawGuestId
    : `guest-${crypto.randomBytes(6).toString('hex')}`;
  const displayName = sanitizeDisplayName(msg.guestName || msg.driverName || 'سائق أبيكس');
  const sanitized = sanitizeClientCarBuild(msg.carBuild, uid);
  return {
    uid,
    isGuest: true,
    carId: sanitized.id,
    displayName,
    pi: sanitized.pi,
    tier: sanitized.tier,
    carSnapshot: sanitized
  };
}

function attachPlayerToRoom(room, participant, ws) {
  room.players.set(participant.uid, {
    id: participant.uid,
    uid: participant.uid,
    isGuest: participant.isGuest,
    carId: participant.carId,
    displayName: participant.displayName,
    pi: participant.pi,
    tier: participant.tier,
    carSnapshot: participant.carSnapshot,
    ws,
    slot: room.players.size,
    finished: false,
    finishTimeMs: 0,
    lastSeen: Date.now()
  });
}

wss.on('connection', (ws) => {
  let currentRoom = null;
  let currentUid = null;

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }

    if (msg.type === 'JOIN_QUEUE') {
      try {
        const participant = await resolveRacerParticipant(msg);
        currentUid = participant.uid;
        const trackId = TRACK_SET.has(msg.trackId) ? msg.trackId : 'sierra_canyon';

        if (currentRoom) {
          removePlayerFromRoom(currentRoom, participant.uid);
          currentRoom = null;
        }

        let targetRoom = null;
        let bestDiff = Infinity;
        for (const room of rooms.values()) {
          if (room.isPrivate) continue;
          if (room.state !== 'waiting') continue;
          if (room.trackId !== trackId) continue;
          if (room.players.size >= MAX_RACERS) continue;
          const diff = Math.abs(avgRoomPI(room) - participant.pi);
          if (diff <= MATCH_PI_WINDOW && diff < bestDiff) {
            bestDiff = diff;
            targetRoom = room;
          }
        }

        if (!targetRoom) {
          const roomId = `room-${roomSeq++}-${Date.now().toString(36)}`;
          targetRoom = {
            id: roomId,
            isPrivate: false,
            roomCode: null,
            hostUid: participant.uid,
            aiFillEnabled: true,
            trackId,
            state: 'waiting',
            createdAt: Date.now(),
            startDeadline: Date.now() + COUNTDOWN_MS,
            startAt: 0,
            players: new Map(),
            timer: null,
            idleTimer: null,
            cleanupTimer: null,
            aiRacers: []
          };
          targetRoom.timer = setTimeout(() => startRoomRace(targetRoom), COUNTDOWN_MS);
          rooms.set(roomId, targetRoom);
        }

        currentRoom = targetRoom;
        attachPlayerToRoom(targetRoom, participant, ws);
        broadcastRoom(targetRoom, buildLobbySnapshot(targetRoom));

        if (targetRoom.players.size >= MAX_RACERS) {
          startRoomRace(targetRoom);
        }
      } catch (err) {
        console.error('Online matchmaking error:', err?.message || err);
        safeSend(ws, { type: 'ERROR', message: 'تعذر الدخول للبحث العالمي، حاول مرة أخرى.' });
      }
      return;
    }

    if (msg.type === 'CREATE_PRIVATE_ROOM') {
      try {
        const participant = await resolveRacerParticipant(msg);
        currentUid = participant.uid;
        const trackId = TRACK_SET.has(msg.trackId) ? msg.trackId : 'sierra_canyon';

        if (currentRoom) {
          removePlayerFromRoom(currentRoom, participant.uid);
          currentRoom = null;
        }

        const roomId = `priv-${roomSeq++}-${Date.now().toString(36)}`;
        const roomCode = allocateRoomCode();
        const privRoom = {
          id: roomId,
          isPrivate: true,
          roomCode,
          hostUid: participant.uid,
          aiFillEnabled: msg.aiFillEnabled !== false,
          trackId,
          state: 'waiting',
          createdAt: Date.now(),
          startDeadline: 0,
          startAt: 0,
          players: new Map(),
          timer: null,
          idleTimer: null,
          cleanupTimer: null,
          aiRacers: []
        };
        privRoom.idleTimer = setTimeout(() => destroyRoom(privRoom), PRIVATE_IDLE_TIMEOUT_MS);
        rooms.set(roomId, privRoom);
        privateRoomsByCode.set(roomCode, privRoom);

        currentRoom = privRoom;
        attachPlayerToRoom(privRoom, participant, ws);
        broadcastRoom(privRoom, buildLobbySnapshot(privRoom));
      } catch (err) {
        console.error('Create private room error:', err?.message || err);
        safeSend(ws, { type: 'ERROR', message: 'تعذر إنشاء الروم الخاص، حاول مجدداً.' });
      }
      return;
    }

    if (msg.type === 'JOIN_PRIVATE_ROOM') {
      try {
        const code = String(msg.roomCode || '').trim();
        if (!/^\d{4}$/.test(code)) {
          safeSend(ws, { type: 'ERROR', message: 'أدخل كود غرفة صحيح مكون من 4 أرقام.' });
          return;
        }
        const targetRoom = privateRoomsByCode.get(code);
        if (!targetRoom || targetRoom.state !== 'waiting') {
          safeSend(ws, { type: 'ERROR', message: 'كود الروم غير موجود أو أن السباق قد انطلق بالفعل.' });
          return;
        }
        if (targetRoom.players.size >= MAX_RACERS) {
          safeSend(ws, { type: 'ERROR', message: 'هذه الغرفة مكتملة العدد (8 سائقين).' });
          return;
        }

        const participant = await resolveRacerParticipant(msg);
        currentUid = participant.uid;

        if (currentRoom && currentRoom.id !== targetRoom.id) {
          removePlayerFromRoom(currentRoom, participant.uid);
          currentRoom = null;
        }

        currentRoom = targetRoom;
        attachPlayerToRoom(targetRoom, participant, ws);
        broadcastRoom(targetRoom, buildLobbySnapshot(targetRoom));
      } catch (err) {
        console.error('Join private room error:', err?.message || err);
        safeSend(ws, { type: 'ERROR', message: 'تعذر الانضمام إلى غرفة الصديق.' });
      }
      return;
    }

    if (msg.type === 'SET_ROOM_OPTIONS' && currentRoom && currentRoom.isPrivate && currentRoom.state === 'waiting') {
      if (currentRoom.hostUid !== currentUid) {
        safeSend(ws, { type: 'ERROR', message: 'مؤسس الغرفة فقط يمكنه تعديل الخريطة وإعدادات الغرفة.' });
        return;
      }
      if (typeof msg.trackId === 'string' && TRACK_SET.has(msg.trackId)) {
        currentRoom.trackId = msg.trackId;
      }
      if (typeof msg.aiFillEnabled === 'boolean') {
        currentRoom.aiFillEnabled = msg.aiFillEnabled;
      }
      broadcastRoom(currentRoom, buildLobbySnapshot(currentRoom));
      return;
    }

    if (msg.type === 'START_NOW' && currentRoom && currentRoom.state === 'waiting') {
      if (currentRoom.isPrivate && currentRoom.hostUid !== currentUid) {
        safeSend(ws, { type: 'ERROR', message: 'انتظر مؤسس الغرفة لبدء السباق.' });
        return;
      }
      startRoomRace(currentRoom);
      return;
    }

    if (msg.type === 'LEAVE_QUEUE' && currentRoom && currentUid) {
      removePlayerFromRoom(currentRoom, currentUid);
      currentRoom = null;
      return;
    }

    if (msg.type === 'TELEMETRY' && currentRoom && currentUid && currentRoom.state === 'racing') {
      const player = currentRoom.players.get(currentUid);
      if (!player) return;
      player.lastSeen = Date.now();
      if (msg.finished && !player.finished) {
        player.finished = true;
        player.finishTimeMs = Math.max(1000, Number(msg.finishTimeMs || 0));
      }
      broadcastRoom(
        currentRoom,
        {
          type: 'PEER_STATE',
          uid: currentUid,
          s: Number(msg.s || 0),
          progressS: Number(msg.progressS ?? msg.s ?? 0),
          d: Number(msg.d || 0),
          h: Number(msg.h || 0),
          speed: Number(msg.speed || 0),
          yaw: Number(msg.yaw || 0),
          pitch: Number(msg.pitch || 0),
          roll: Number(msg.roll || 0),
          nitro: Boolean(msg.nitro),
          boost: Boolean(msg.boost),
          finished: Boolean(msg.finished),
          finishTimeMs: Number(msg.finishTimeMs || 0)
        },
        currentUid
      );
    }
  });

  ws.on('close', () => {
    if (currentRoom && currentUid) {
      removePlayerFromRoom(currentRoom, currentUid);
      currentRoom = null;
    }
  });
});

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
server.listen(port, host, () => {
  console.log(`Apex Horizon server listening at http://localhost:${port}`);
});
