export type TierId = 'D' | 'C' | 'B' | 'A' | 'S' | 'X';
export type ChassisId = 'valkyrie' | 'gt_apex' | 'spyder_rs' | 'track_proto';
export type TireId = 'street_eco' | 'sport_grip' | 'drift_pro' | 'semi_slick' | 'racing_slick' | 'hyper_track';
export type FinishId = 'metallic' | 'matte' | 'carbon' | 'pearl';
export type LiveryId = 'none' | 'racing_stripe' | 'apex_pro' | 'horizon_split';
export type SpoilerId = 'none' | 'lip' | 'gt_wing' | 'swan_neck';
export type SplitterId = 'stock' | 'street' | 'race';
export type DiffuserId = 'stock' | 'aero' | 'extreme';
export type RimStyleId = 'five_spoke' | 'mesh' | 'turbofan' | 'aero_disc';
export type TrackId = 'sierra_canyon' | 'red_rock_volcano' | 'pacific_horizon';

export type BumperStyleId = 'stock' | 'sport' | 'gt_aero';
export type ExhaustStyleId = 'dual' | 'quad' | 'center_titanium';
export type WindowTintId = 'clear' | 'smoked' | 'limo';
export type HeadlightTintId = 'xenon' | 'warm_gt' | 'ice_blue';

export interface BodyConfig {
  paintColor: string;
  accentColor: string;
  finish: FinishId;
  livery: LiveryId;
  spoiler: SpoilerId;
  frontSplitter: SplitterId;
  diffuser: DiffuserId;
  rimStyle: RimStyleId;
  rimColor: string;
  rideHeight: number; // 0..2 (low, mid, high)
  bodyWidth: number;  // 0..2 (narrow, mid, wide)
  wheelbase: number;  // 0..2 (short, mid, long)
  bumperStyle?: BumperStyleId;
  exhaustStyle?: ExhaustStyleId;
  windowTint?: WindowTintId;
  headlightTint?: HeadlightTintId;
  caliperColor?: string;
}

export interface UpgradeLevels {
  engine: number;
  turbo: number;
  transmission: number;
  suspension: number;
  brakes: number;
  nitro: number;
  weight: number;
}

export interface CarBuild {
  id: string;
  ownerId?: string;
  name: string;
  chassis: ChassisId;
  bodyConfig: BodyConfig;
  tireId: TireId;
  upgrades: UpgradeLevels;
  pi: number;
  tier: TierId;
}

export interface CarStats {
  topSpeedKmh: number;
  accel: number;     // 1..100 display, also drives physics
  grip: number;      // 1..100
  nitroPower: number;// 1..100
  braking: number;   // 1..100
  aero: number;      // 1..100
  pi: number;        // 100..999
  tier: TierId;
  // Internal physics multipliers
  physTopSpeedMs: number;
  physAccel: number;
  physGrip: number;
  physDriftGrip: number;
  physBrake: number;
  physNitroBoost: number;
  physNitroCap: number;
  physDrag: number;
}

export interface ChassisDef {
  id: ChassisId;
  nameAr: string;
  nameEn: string;
  price: number;
  baseSpeed: number;
  baseAccel: number;
  baseGrip: number;
  baseBrake: number;
  baseAero: number;
  basePi: number;
  descAr: string;
}

export interface TireDef {
  id: TireId;
  nameAr: string;
  nameEn: string;
  price: number;
  gripMult: number;
  driftControl: number;
  launchTraction: number;
  aeroDrag: number;
  piBonus: number;
  sidewallColor: string;
  stripeColor: string;
  descAr: string;
}

export interface UpgradeDef {
  key: keyof UpgradeLevels;
  nameAr: string;
  nameEn: string;
  descAr: string;
  costs: [number, number, number, number, number];
}

export interface TrackDef {
  id: TrackId;
  nameAr: string;
  nameEn: string;
  subtitleAr: string;
  lengthLabel: string;
  difficultyAr: string;
  skyTop: number;
  skyHorizon: number;
  fogColor: number;
  terrainColor: number;
  cliffColor: number;
  waterColor: number;
  accentRamp: number;
}

export const CHASSIS_LIST: ChassisDef[] = [
  {
    id: 'valkyrie',
    nameAr: 'فالكيري AMR برو',
    nameEn: 'Valkyrie AMR Pro',
    price: 0,
    baseSpeed: 318,
    baseAccel: 66,
    baseGrip: 72,
    baseBrake: 68,
    baseAero: 82,
    basePi: 640,
    descAr: 'هيكل هايبركار انسيابي بمشتت هواء عملاق وثبات عالي في الهواء والمنعطفات.'
  },
  {
    id: 'gt_apex',
    nameAr: 'أبيكس GT-R',
    nameEn: 'Apex GT-R',
    price: 18000,
    baseSpeed: 298,
    baseAccel: 62,
    baseGrip: 68,
    baseBrake: 64,
    baseAero: 65,
    basePi: 580,
    descAr: 'سيارة سباق كلاسيكية متوازنة مثالية للدريفت والتحكم على الطرق الجبلية.'
  },
  {
    id: 'spyder_rs',
    nameAr: 'هورايزون سبايدر RS',
    nameEn: 'Horizon Spyder RS',
    price: 36000,
    baseSpeed: 332,
    baseAccel: 74,
    baseGrip: 74,
    baseBrake: 72,
    baseAero: 76,
    basePi: 715,
    descAr: 'تسارع خارق وتصميم مفتوح سريع الاستجابة فوق الجسور السماوية.'
  },
  {
    id: 'track_proto',
    nameAr: 'بروتوتايب لومان X',
    nameEn: 'Track Proto X',
    price: 68000,
    baseSpeed: 356,
    baseAccel: 82,
    baseGrip: 86,
    baseBrake: 84,
    baseAero: 94,
    basePi: 810,
    descAr: 'نموذج سباقات تحمّل خارق بأقصى قوة سفلية وثبات داخل الـ Loop 360°.'
  }
];

export const TIRES_LIST: TireDef[] = [
  {
    id: 'street_eco',
    nameAr: 'إطارات طريق عادية',
    nameEn: 'Street Eco',
    price: 0,
    gripMult: 1.0,
    driftControl: 0.72,
    launchTraction: 1.0,
    aeroDrag: 1.0,
    piBonus: 0,
    sidewallColor: '#1b1d20',
    stripeColor: '#666b72',
    descAr: 'إطارات قياسية متوازنة للانطلاقة الأولى على الطرق الجبلية.'
  },
  {
    id: 'sport_grip',
    nameAr: 'سبورت جريب',
    nameEn: 'Sport Grip',
    price: 4500,
    gripMult: 1.12,
    driftControl: 0.8,
    launchTraction: 1.08,
    aeroDrag: 0.99,
    piBonus: 26,
    sidewallColor: '#17191c',
    stripeColor: '#38bdf8',
    descAr: 'ثبات أفضل في المنعطفات السريعة وتسارع أنظف عند الخروج.'
  },
  {
    id: 'drift_pro',
    nameAr: 'دريفت برو',
    nameEn: 'Drift Pro',
    price: 7500,
    gripMult: 1.05,
    driftControl: 1.12,
    launchTraction: 1.04,
    aeroDrag: 1.0,
    piBonus: 22,
    sidewallColor: '#18181b',
    stripeColor: '#f59e0b',
    descAr: 'مصممة للانزلاق المحكوم وتجميع نقاط المهارة والـ Skill Chain.'
  },
  {
    id: 'semi_slick',
    nameAr: 'سيمي سليك',
    nameEn: 'Semi-Slick',
    price: 12500,
    gripMult: 1.24,
    driftControl: 0.92,
    launchTraction: 1.18,
    aeroDrag: 0.97,
    piBonus: 48,
    sidewallColor: '#141619',
    stripeColor: '#ef4444',
    descAr: 'مركّب شبه أملس يمنح تماسكاً قوياً على الإسفلت الساخن والمنحدرات.'
  },
  {
    id: 'racing_slick',
    nameAr: 'ريسينج سليك',
    nameEn: 'Racing Slick',
    price: 22000,
    gripMult: 1.36,
    driftControl: 0.96,
    launchTraction: 1.28,
    aeroDrag: 0.95,
    piBonus: 74,
    sidewallColor: '#111214',
    stripeColor: '#facc15',
    descAr: 'إطارات سباقات حلبات كاملة لثبات فائق وسرعة قصوى أعلى.'
  },
  {
    id: 'hyper_track',
    nameAr: 'هايبر تراك X',
    nameEn: 'Hyper Track X',
    price: 38000,
    gripMult: 1.48,
    driftControl: 1.05,
    launchTraction: 1.36,
    aeroDrag: 0.92,
    piBonus: 102,
    sidewallColor: '#0e1013',
    stripeColor: '#22d3ee',
    descAr: 'أقوى مركّب إطارات متاح — تماسك خارق داخل الدوران الرأسي 360° والهبوط.'
  }
];

export const UPGRADE_DEFS: UpgradeDef[] = [
  { key: 'engine', nameAr: 'المحرك (V12)', nameEn: 'Engine', descAr: 'يرفع السرعة القصوى وقوة الدفع.', costs: [2200, 4800, 9000, 16000, 26000] },
  { key: 'turbo', nameAr: 'الشاحن التوربيني', nameEn: 'Twin Turbo', descAr: 'تسارع أسرع واستجابة فورية.', costs: [2000, 4500, 8500, 15000, 24000] },
  { key: 'transmission', nameAr: 'ناقل الحركة', nameEn: 'Gearbox', descAr: 'نقلات أسرع وتحسين سرعة النهاية.', costs: [1600, 3400, 6800, 12000, 19000] },
  { key: 'suspension', nameAr: 'نظام التعليق', nameEn: 'Suspension', descAr: 'ثبات أعلى عند الهبوط والمنعطفات.', costs: [1500, 3200, 6200, 11000, 17500] },
  { key: 'brakes', nameAr: 'الفرامل الكربونية', nameEn: 'Brakes', descAr: 'توقف أدق وتحكم قبل المنعطفات الحادة.', costs: [1400, 2900, 5600, 9800, 15500] },
  { key: 'nitro', nameAr: 'نظام النيترو', nameEn: 'Nitro Tank', descAr: 'سعة أكبر وقوة اندفاع مضاعفة.', costs: [1800, 3800, 7400, 13000, 21000] },
  { key: 'weight', nameAr: 'تخفيف الوزن', nameEn: 'Weight Cut', descAr: 'هيكل كاربون أخف لقفزات أطول وتسارع أعلى.', costs: [1900, 4000, 7800, 14000, 22500] }
];

export const PAINT_SWATCHES = [
  '#1f2329', '#c82333', '#f97316', '#eab308',
  '#16a34a', '#0284c7', '#4f46e5', '#f8fafc',
  '#52525b', '#0f766e', '#be123c', '#84cc16'
];

export const ACCENT_SWATCHES = [
  '#f97316', '#22d3ee', '#facc15', '#ef4444',
  '#f8fafc', '#10b981', '#a855f7', '#0ea5e9'
];

export const FINISH_OPTIONS: { id: FinishId; nameAr: string; price: number }[] = [
  { id: 'metallic', nameAr: 'ميتاليك لامع', price: 0 },
  { id: 'matte', nameAr: 'مطفي رياضي', price: 1500 },
  { id: 'pearl', nameAr: 'لؤلؤي مزدوج', price: 3200 },
  { id: 'carbon', nameAr: 'كاربون فايبر', price: 5500 }
];

export const LIVERY_OPTIONS: { id: LiveryId; nameAr: string }[] = [
  { id: 'none', nameAr: 'بدون خطوط' },
  { id: 'racing_stripe', nameAr: 'خطوط سباق' },
  { id: 'apex_pro', nameAr: 'أبيكس برو' },
  { id: 'horizon_split', nameAr: 'انقسام هورايزون' }
];

export const SPOILER_OPTIONS: { id: SpoilerId; nameAr: string; aeroBonus: number; price: number }[] = [
  { id: 'none', nameAr: 'بدون جناح', aeroBonus: 0, price: 0 },
  { id: 'lip', nameAr: 'جناح خفيف', aeroBonus: 5, price: 1800 },
  { id: 'gt_wing', nameAr: 'جناح GT عالي', aeroBonus: 12, price: 4200 },
  { id: 'swan_neck', nameAr: 'Swan-Neck AMR', aeroBonus: 18, price: 7800 }
];

export const SPLITTER_OPTIONS: { id: SplitterId; nameAr: string; aeroBonus: number; price: number }[] = [
  { id: 'stock', nameAr: 'قياسي', aeroBonus: 0, price: 0 },
  { id: 'street', nameAr: 'سبورت أمامي', aeroBonus: 5, price: 1500 },
  { id: 'race', nameAr: 'سباقات ممتد', aeroBonus: 10, price: 3800 }
];

export const DIFFUSER_OPTIONS: { id: DiffuserId; nameAr: string; aeroBonus: number; price: number }[] = [
  { id: 'stock', nameAr: 'قياسي', aeroBonus: 0, price: 0 },
  { id: 'aero', nameAr: 'أيرو ديناميك', aeroBonus: 6, price: 2200 },
  { id: 'extreme', nameAr: 'فالكيري عملاق', aeroBonus: 13, price: 5400 }
];

export const RIM_OPTIONS: { id: RimStyleId; nameAr: string; price: number }[] = [
  { id: 'five_spoke', nameAr: 'خماسي رياضي', price: 0 },
  { id: 'mesh', nameAr: 'شبكي GT', price: 1800 },
  { id: 'turbofan', nameAr: 'توربو فان', price: 3600 },
  { id: 'aero_disc', nameAr: 'قرص أيرو مغلق', price: 5200 }
];

export const BUMPER_OPTIONS: { id: BumperStyleId; nameAr: string }[] = [
  { id: 'stock', nameAr: 'صدام قياسي' },
  { id: 'sport', nameAr: 'صدام سبورت' },
  { id: 'gt_aero', nameAr: 'صدام GT أيرو' }
];

export const EXHAUST_OPTIONS: { id: ExhaustStyleId; nameAr: string }[] = [
  { id: 'dual', nameAr: 'مزدوج رياضي' },
  { id: 'quad', nameAr: 'رباعي كروم' },
  { id: 'center_titanium', nameAr: 'تيتانيوم مركزي' }
];

export const WINDOW_TINT_OPTIONS: { id: WindowTintId; nameAr: string; opacity: number }[] = [
  { id: 'clear', nameAr: 'زجاج شفاف', opacity: 0.34 },
  { id: 'smoked', nameAr: 'فاميه متوسط', opacity: 0.58 },
  { id: 'limo', nameAr: 'فاميه داكن', opacity: 0.82 }
];

export const HEADLIGHT_TINT_OPTIONS: { id: HeadlightTintId; nameAr: string; hex: number }[] = [
  { id: 'xenon', nameAr: 'زينون أبيض', hex: 0xf0f9ff },
  { id: 'warm_gt', nameAr: 'أصفر GT سباقي', hex: 0xfde047 },
  { id: 'ice_blue', nameAr: 'أزرق ثلجي', hex: 0xbae6fd }
];

export const CALIPER_SWATCHES = ['#ef4444', '#f97316', '#facc15', '#22d3ee', '#22c55e', '#e2e8f0'];

export const COLOR_NAMES_AR: Record<string, string> = {
  '#1f2329': 'رمادي جرافيت كربوني',
  '#c82333': 'أحمر سباقات إيطالي',
  '#f97316': 'برتقالي مكلارين',
  '#eab308': 'أصفر لامبورجيني',
  '#16a34a': 'أخضر بريطاني رياضي',
  '#0284c7': 'أزرق ساحلي معدني',
  '#4f46e5': 'نيلي ملكي',
  '#f8fafc': 'أبيض لؤلؤي ثلجي',
  '#52525b': 'رمادي تيتانيوم',
  '#0f766e': 'أخضر زمردي داكن',
  '#be123c': 'قرمزي ياقوتي',
  '#84cc16': 'أخضر ليموني سباقي',
  '#22d3ee': 'سماوي كهربائي',
  '#facc15': 'ذهبي سباقي',
  '#ef4444': 'أحمر كاليبر بريمبو',
  '#10b981': 'أخضر نيون رياضي',
  '#a855f7': 'بنفسجي معدني',
  '#0ea5e9': 'أزرق سماوي',
  '#22c55e': 'أخضر حلبات',
  '#e2e8f0': 'فضي ألومنيوم'
};

export const TRACKS: TrackDef[] = [
  {
    id: 'sierra_canyon',
    nameAr: 'وادي سييرا السماوي',
    nameEn: 'Sierra Canyon Skyway',
    subtitleAr: 'طريق جبلي متصل وسط الصنوبر → نفق صخري بصدى حقيقي → جسر ساحلي فوق المحيط → أسفلت مبلل → خط النهاية',
    lengthLabel: '3.6 KM',
    difficultyAr: 'متوسط',
    skyTop: 0x3b82d6,
    skyHorizon: 0xdbeafe,
    fogColor: 0xcbd5e1,
    terrainColor: 0x5c7c46,
    cliffColor: 0x9c6244,
    waterColor: 0x1e6f9f,
    accentRamp: 0xe6651e
  },
  {
    id: 'red_rock_volcano',
    nameAr: 'حافة الصخور الحمراء',
    nameEn: 'Red Rock Ridge',
    subtitleAr: 'منعطفات جبلية مائلة بين صخور الوادي الأحمر وجسور حجرية مرتفعة ونفق صخري سريع',
    lengthLabel: '3.8 KM',
    difficultyAr: 'سريع',
    skyTop: 0x2563eb,
    skyHorizon: 0xfde6c4,
    fogColor: 0xe8cfb4,
    terrainColor: 0xa4623d,
    cliffColor: 0x87432a,
    waterColor: 0x1e7e99,
    accentRamp: 0xea580c
  },
  {
    id: 'pacific_horizon',
    nameAr: 'ساحل هورايزون السريع',
    nameEn: 'Pacific Coast Skyway',
    subtitleAr: 'طريق ساحلي مفتوح على حافة المحيط بمنعطفات مائلة وأسفلت رطب برذاذ البحر حتى خط النهاية',
    lengthLabel: '3.5 KM',
    difficultyAr: 'ممتاز للمبتدئين',
    skyTop: 0x1d7ed8,
    skyHorizon: 0xcfe8fb,
    fogColor: 0xc4ddf0,
    terrainColor: 0x4f7c54,
    cliffColor: 0x8f7a61,
    waterColor: 0x0d7490,
    accentRamp: 0xf97316
  }
];

export function getTierFromPI(pi: number): TierId {
  if (pi >= 900) return 'X';
  if (pi >= 800) return 'S';
  if (pi >= 700) return 'A';
  if (pi >= 600) return 'B';
  if (pi >= 500) return 'C';
  return 'D';
}

export function getTierColor(tier: TierId): string {
  switch (tier) {
    case 'X': return '#22d3ee';
    case 'S': return '#f43f5e';
    case 'A': return '#f97316';
    case 'B': return '#eab308';
    case 'C': return '#22c55e';
    default: return '#94a3b8';
  }
}

export function getChassisDef(id: ChassisId): ChassisDef {
  return CHASSIS_LIST.find((c) => c.id === id) || CHASSIS_LIST[0];
}

export function getTireDef(id: TireId): TireDef {
  return TIRES_LIST.find((t) => t.id === id) || TIRES_LIST[0];
}

export function getTrackDef(id: TrackId): TrackDef {
  return TRACKS.find((t) => t.id === id) || TRACKS[0];
}

export function computeCarStats(car: Pick<CarBuild, 'chassis' | 'bodyConfig' | 'tireId' | 'upgrades'>): CarStats {
  const ch = getChassisDef(car.chassis);
  const tire = getTireDef(car.tireId);
  const u = car.upgrades;
  const spoiler = SPOILER_OPTIONS.find((s) => s.id === car.bodyConfig.spoiler) || SPOILER_OPTIONS[0];
  const splitter = SPLITTER_OPTIONS.find((s) => s.id === car.bodyConfig.frontSplitter) || SPLITTER_OPTIONS[0];
  const diffuser = DIFFUSER_OPTIONS.find((d) => d.id === car.bodyConfig.diffuser) || DIFFUSER_OPTIONS[0];

  const finishAero = car.bodyConfig.finish === 'carbon' ? 4 : 0;
  const rideBonus = car.bodyConfig.rideHeight === 0 ? 4 : car.bodyConfig.rideHeight === 2 ? -3 : 0;
  const widthGrip = car.bodyConfig.bodyWidth === 2 ? 4 : car.bodyConfig.bodyWidth === 0 ? -2 : 0;

  const aeroRaw = Math.min(100, Math.max(25, ch.baseAero + spoiler.aeroBonus * 0.65 + splitter.aeroBonus * 0.5 + diffuser.aeroBonus * 0.55 + finishAero));
  const topSpeedKmh = Math.round(ch.baseSpeed + u.engine * 14 + u.turbo * 8 + u.transmission * 9 + u.weight * 3 + (1 - tire.aeroDrag) * 180 - spoiler.aeroBonus * 0.45);
  const accel = Math.min(100, Math.round(ch.baseAccel + u.turbo * 4.5 + u.engine * 3 + u.transmission * 2.5 + u.weight * 3 + (tire.launchTraction - 1) * 32));
  const grip = Math.min(100, Math.round((ch.baseGrip + u.suspension * 3.2 + widthGrip + rideBonus) * (0.72 + tire.gripMult * 0.28)));
  const braking = Math.min(100, Math.round(ch.baseBrake + u.brakes * 5.2 + u.weight * 2.2 + (tire.gripMult - 1) * 26));
  const nitroPower = Math.min(100, Math.round(52 + u.nitro * 9.5 + u.turbo * 1.5));

  const upgradePi = u.engine * 18 + u.turbo * 16 + u.transmission * 11 + u.suspension * 10 + u.brakes * 9 + u.nitro * 12 + u.weight * 14;
  const aeroPi = Math.round((spoiler.aeroBonus + splitter.aeroBonus + diffuser.aeroBonus) * 0.65);
  const pi = Math.min(999, Math.max(100, Math.round(ch.basePi + tire.piBonus + upgradePi + aeroPi)));
  const tier = getTierFromPI(pi);

  return {
    topSpeedKmh,
    accel,
    grip,
    nitroPower,
    braking,
    aero: Math.round(aeroRaw),
    pi,
    tier,
    physTopSpeedMs: topSpeedKmh / 3.6,
    physAccel: 17.5 + accel * 0.21,
    physGrip: 1.0 + (grip - 60) * 0.011,
    physDriftGrip: tire.driftControl,
    physBrake: 30 + braking * 0.45,
    physNitroBoost: 13 + nitroPower * 0.14,
    physNitroCap: 100 + u.nitro * 14,
    physDrag: tire.aeroDrag
  };
}

export function createStarterCar(ownerId?: string): CarBuild {
  const base: Omit<CarBuild, 'pi' | 'tier'> = {
    id: 'starter-valkyrie',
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
  const stats = computeCarStats(base);
  return { ...base, pi: stats.pi, tier: stats.tier };
}

export function createAICarForPI(targetPI: number, seed: number): CarBuild {
  const palette = ['#c82333', '#0284c7', '#eab308', '#f8fafc', '#16a34a', '#4f46e5', '#be123c', '#f97316'];
  const accents = ['#f8fafc', '#facc15', '#22d3ee', '#ef4444', '#111827'];
  const chassisPool: ChassisId[] = targetPI > 760
    ? ['track_proto', 'valkyrie', 'spyder_rs']
    : targetPI > 650
    ? ['valkyrie', 'spyder_rs', 'gt_apex']
    : ['gt_apex', 'valkyrie'];
  const chassis = chassisPool[Math.abs(seed) % chassisPool.length];
  const lvl = Math.min(5, Math.max(0, Math.round((targetPI - getChassisDef(chassis).basePi) / 65)));
  const tireIdx = Math.min(TIRES_LIST.length - 1, Math.max(0, Math.round((targetPI - 560) / 80)));

  const build: Omit<CarBuild, 'pi' | 'tier'> = {
    id: `ai-${seed}`,
    name: `AI Racer ${seed + 1}`,
    chassis,
    bodyConfig: {
      paintColor: palette[Math.abs(seed * 3) % palette.length],
      accentColor: accents[Math.abs(seed * 5) % accents.length],
      finish: seed % 2 === 0 ? 'metallic' : 'pearl',
      livery: seed % 3 === 0 ? 'racing_stripe' : seed % 3 === 1 ? 'horizon_split' : 'apex_pro',
      spoiler: targetPI > 660 ? 'gt_wing' : 'lip',
      frontSplitter: targetPI > 680 ? 'race' : 'street',
      diffuser: targetPI > 720 ? 'extreme' : 'aero',
      rimStyle: RIM_OPTIONS[Math.abs(seed) % RIM_OPTIONS.length].id,
      rimColor: '#e4e4e7',
      rideHeight: 0,
      bodyWidth: 1,
      wheelbase: 1
    },
    tireId: TIRES_LIST[tireIdx].id,
    upgrades: {
      engine: lvl,
      turbo: lvl,
      transmission: Math.max(0, lvl - 1),
      suspension: lvl,
      brakes: Math.max(0, lvl - 1),
      nitro: lvl,
      weight: lvl
    }
  };
  const stats = computeCarStats(build);
  return { ...build, pi: targetPI, tier: getTierFromPI(targetPI) };
}
