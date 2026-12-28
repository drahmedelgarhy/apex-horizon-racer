export type TierId = 'D' | 'C' | 'B' | 'A' | 'S' | 'X';
export type ChassisId =
  | 'valkyrie'
  | 'gt_apex'
  | 'spyder_rs'
  | 'track_proto'
  | 'solaris_v12'
  | 'aether_gt'
  | 'kuro_drift'
  | 'titan_e_suv'
  | 'monarch_lux'
  | 'nordic_jesko'
  | 'stuttgart_99x'
  | 'maranello_sf'
  | 'cyber_phantom'
  | 'detroit_viper';
export type TireId = 'street_eco' | 'sport_grip' | 'drift_pro' | 'semi_slick' | 'racing_slick' | 'hyper_track';
export type FinishId = 'metallic' | 'matte' | 'carbon' | 'pearl';
export type LiveryId = 'none' | 'racing_stripe' | 'apex_pro' | 'horizon_split';
export type SpoilerId = 'none' | 'lip' | 'gt_wing' | 'swan_neck';
export type SplitterId = 'stock' | 'street' | 'race';
export type DiffuserId = 'stock' | 'aero' | 'extreme';
export type RimStyleId = 'five_spoke' | 'mesh' | 'turbofan' | 'aero_disc';
export type TrackId =
  | 'sierra_canyon'
  | 'red_rock_volcano'
  | 'pacific_horizon'
  | 'tokyo_neon_bay'
  | 'alpine_snow_pass'
  | 'yas_grand_circuit';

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
  brand: string;
  categoryAr: string;
  drivetrain: 'RWD' | 'AWD' | 'FWD';
  engineFamily: 'v12' | 'v10' | 'v8' | 'w16' | 'inline6' | 'flat6' | 'v6' | 'inline4' | 'ev_hyper';
  defaultPaint: string;
  defaultAccent: string;
  defaultFinish: FinishId;
  defaultRimStyle: RimStyleId;
  defaultRimColor: string;
  defaultSpoiler: SpoilerId;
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
  defaultLaps?: number;
  biomeBadgeAr?: string;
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
    brand: 'APEX',
    categoryAr: 'هايبركار',
    drivetrain: 'RWD',
    engineFamily: 'v12',
    defaultPaint: '#1f2329',
    defaultAccent: '#f97316',
    defaultFinish: 'carbon',
    defaultRimStyle: 'five_spoke',
    defaultRimColor: '#d4d4d8',
    defaultSpoiler: 'swan_neck',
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
    brand: 'APEX',
    categoryAr: 'كأس تورينج TCR',
    drivetrain: 'FWD',
    engineFamily: 'inline4',
    defaultPaint: '#0f766e',
    defaultAccent: '#facc15',
    defaultFinish: 'metallic',
    defaultRimStyle: 'mesh',
    defaultRimColor: '#e4e4e7',
    defaultSpoiler: 'gt_wing',
    nameAr: 'أبيكس GT-R تورينج',
    nameEn: 'Apex GT-R TCR',
    price: 18000,
    baseSpeed: 298,
    baseAccel: 62,
    baseGrip: 68,
    baseBrake: 64,
    baseAero: 65,
    basePi: 580,
    descAr: 'سيارة سباق تورينج أمامية الدفع (FWD 2.0T) بدفرنس Torsen دقيقة في المنعطفات الجبلية.'
  },
  {
    id: 'spyder_rs',
    brand: 'APEX',
    categoryAr: 'رودستر مفتوح',
    drivetrain: 'RWD',
    engineFamily: 'v10',
    defaultPaint: '#c82333',
    defaultAccent: '#f8fafc',
    defaultFinish: 'pearl',
    defaultRimStyle: 'five_spoke',
    defaultRimColor: '#e2e8f0',
    defaultSpoiler: 'lip',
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
    brand: 'APEX',
    categoryAr: 'بروتوتايب LMP',
    drivetrain: 'AWD',
    engineFamily: 'v6',
    defaultPaint: '#f8fafc',
    defaultAccent: '#22d3ee',
    defaultFinish: 'pearl',
    defaultRimStyle: 'aero_disc',
    defaultRimColor: '#1f2329',
    defaultSpoiler: 'swan_neck',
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
  },
  {
    id: 'solaris_v12',
    brand: 'SOLARIS',
    categoryAr: 'سوبركار V12',
    drivetrain: 'AWD',
    engineFamily: 'v12',
    defaultPaint: '#d96b1f',
    defaultAccent: '#f59e0b',
    defaultFinish: 'pearl',
    defaultRimStyle: 'five_spoke',
    defaultRimColor: '#c9a962',
    defaultSpoiler: 'gt_wing',
    nameAr: 'سولاريس سنتيناريو V12',
    nameEn: 'SOLARIS Centenario',
    price: 0,
    baseSpeed: 348,
    baseAccel: 84,
    baseGrip: 80,
    baseBrake: 78,
    baseAero: 84,
    basePi: 785,
    descAr: 'وتد إيطالي حاد الزوايا بمحرك V12 وأضواء Y ليزرية ومشتت عادم سداسي.'
  },
  {
    id: 'aether_gt',
    brand: 'AETHER',
    categoryAr: 'فخامة W16',
    drivetrain: 'AWD',
    engineFamily: 'w16',
    defaultPaint: '#0f1f3a',
    defaultAccent: '#d4b483',
    defaultFinish: 'metallic',
    defaultRimStyle: 'mesh',
    defaultRimColor: '#d4b483',
    defaultSpoiler: 'lip',
    nameAr: 'إيثر فييرا W16',
    nameEn: 'AETHER Veyra W16',
    price: 0,
    baseSpeed: 368,
    baseAccel: 88,
    baseGrip: 82,
    baseBrake: 80,
    baseAero: 82,
    basePi: 825,
    descAr: 'تحفة فخامة فرنسية بقوس C شامبانيا وشبك حدوة حصان وشريط خلفي ليزري كامل.'
  },
  {
    id: 'kuro_drift',
    brand: 'KURO',
    categoryAr: 'دريفت JDM',
    drivetrain: 'RWD',
    engineFamily: 'inline6',
    defaultPaint: '#edf1f5',
    defaultAccent: '#e11d48',
    defaultFinish: 'pearl',
    defaultRimStyle: 'mesh',
    defaultRimColor: '#b89758',
    defaultSpoiler: 'none',
    nameAr: 'كورو RX-Zero',
    nameEn: 'KURO RX-Zero',
    price: 0,
    baseSpeed: 296,
    baseAccel: 72,
    baseGrip: 64,
    baseBrake: 68,
    baseAero: 64,
    basePi: 620,
    descAr: 'كوبيه ياباني عريض الهيكل بدفع خلفي ومصابيح كاتانا حادة مصمم للدريفت المثالي.'
  },
  {
    id: 'titan_e_suv',
    brand: 'TITAN',
    categoryAr: 'SUV فاخر',
    drivetrain: 'AWD',
    engineFamily: 'v8',
    defaultPaint: '#2b332e',
    defaultAccent: '#d4a657',
    defaultFinish: 'matte',
    defaultRimStyle: 'turbofan',
    defaultRimColor: '#272a30',
    defaultSpoiler: 'lip',
    nameAr: 'تايتن أوروس-X',
    nameEn: 'TITAN Urus-X',
    price: 0,
    baseSpeed: 308,
    baseAccel: 82,
    baseGrip: 74,
    baseBrake: 72,
    baseAero: 58,
    basePi: 670,
    descAr: 'سوبر SUV فائق الفخامة بارتفاع مهيب وعجلات ضخمة وعزم انطلاق رباعي جبار.'
  },
  {
    id: 'monarch_lux',
    brand: 'MONARCH',
    categoryAr: 'كوبيه فخم',
    drivetrain: 'RWD',
    engineFamily: 'v12',
    defaultPaint: '#1a2230',
    defaultAccent: '#dfbf82',
    defaultFinish: 'metallic',
    defaultRimStyle: 'aero_disc',
    defaultRimColor: '#d8c292',
    defaultSpoiler: 'none',
    nameAr: 'مونارك سبيكتر GT',
    nameEn: 'MONARCH Spectre GT',
    price: 0,
    baseSpeed: 294,
    baseAccel: 70,
    baseGrip: 72,
    baseBrake: 74,
    baseAero: 62,
    basePi: 610,
    descAr: 'كوبيه بريطاني ملكي بغطاء محرك طويل وشبك بانثيون مضيء ومجوهرات خلفية عمودية.'
  },
  {
    id: 'nordic_jesko',
    brand: 'NORDIC',
    categoryAr: 'ميجاكار',
    drivetrain: 'RWD',
    engineFamily: 'v8',
    defaultPaint: '#e8edf2',
    defaultAccent: '#06b6d4',
    defaultFinish: 'pearl',
    defaultRimStyle: 'turbofan',
    defaultRimColor: '#1e232a',
    defaultSpoiler: 'swan_neck',
    nameAr: 'نورديك أجيرا-X',
    nameEn: 'NORDIC Agera-X',
    price: 0,
    baseSpeed: 376,
    baseAccel: 90,
    baseGrip: 86,
    baseBrake: 86,
    baseAero: 94,
    basePi: 845,
    descAr: 'ميجاكار سويدية بقبة زجاجية مستوحاة من المقاتلات وزعانف خلفية مزدوجة للسرعة القصوى.'
  },
  {
    id: 'stuttgart_99x',
    brand: 'STUTTGART',
    categoryAr: 'حلبات GT',
    drivetrain: 'RWD',
    engineFamily: 'flat6',
    defaultPaint: '#707a85',
    defaultAccent: '#e11d48',
    defaultFinish: 'metallic',
    defaultRimStyle: 'mesh',
    defaultRimColor: '#c8a866',
    defaultSpoiler: 'swan_neck',
    nameAr: 'شتوتغارت 99X RS',
    nameEn: 'STUTTGART 99X RS',
    price: 0,
    baseSpeed: 326,
    baseAccel: 80,
    baseGrip: 88,
    baseBrake: 86,
    baseAero: 88,
    basePi: 765,
    descAr: 'أيقونة الحلبات الألمانية بظهر منحدر ومصابيح بيضاوية رباعية وثبات مذهل في المنعطفات.'
  },
  {
    id: 'maranello_sf',
    brand: 'MARANELLO',
    categoryAr: 'برلينيتا',
    drivetrain: 'AWD',
    engineFamily: 'v8',
    defaultPaint: '#9b111e',
    defaultAccent: '#f3d28f',
    defaultFinish: 'metallic',
    defaultRimStyle: 'five_spoke',
    defaultRimColor: '#d6c5a1',
    defaultSpoiler: 'lip',
    nameAr: 'مارانيلو F90 سترادالي',
    nameEn: 'MARANELLO F90 Stradale',
    price: 0,
    baseSpeed: 344,
    baseAccel: 86,
    baseGrip: 84,
    baseBrake: 82,
    baseAero: 80,
    basePi: 790,
    descAr: 'برلينيتا إيطالية بانحناءات وسطية ودعامات طائرة ومصابيح مربعة رباعية فاخرة.'
  },
  {
    id: 'cyber_phantom',
    brand: 'PHANTOM',
    categoryAr: 'كونسبت مستقبلي',
    drivetrain: 'AWD',
    engineFamily: 'ev_hyper',
    defaultPaint: '#12161f',
    defaultAccent: '#67e8f9',
    defaultFinish: 'carbon',
    defaultRimStyle: 'aero_disc',
    defaultRimColor: '#222834',
    defaultSpoiler: 'none',
    nameAr: 'فانتوم فيجن-01',
    nameEn: 'PHANTOM Vision-01',
    price: 0,
    baseSpeed: 372,
    baseAccel: 94,
    baseGrip: 84,
    baseBrake: 85,
    baseAero: 92,
    basePi: 835,
    descAr: 'كونسبت كهربائي مستقبلي بهيكل أوبسيديان أملس وشريط بلازما ضوئي متكامل أماماً وخلفاً.'
  },
  {
    id: 'detroit_viper',
    brand: 'IRONCLAD',
    categoryAr: 'عضلات V8',
    drivetrain: 'RWD',
    engineFamily: 'v8',
    defaultPaint: '#2c303a',
    defaultAccent: '#f97316',
    defaultFinish: 'matte',
    defaultRimStyle: 'five_spoke',
    defaultRimColor: '#1f2329',
    defaultSpoiler: 'lip',
    nameAr: 'آيرون كلاد هيلكات GT',
    nameEn: 'IRONCLAD Hellcat-GT',
    price: 0,
    baseSpeed: 312,
    baseAccel: 78,
    baseGrip: 62,
    baseBrake: 68,
    baseAero: 56,
    basePi: 645,
    descAr: 'عضلات أمريكية عريضة الهيكل بقبة غطاء ضخمة ومصابيح حلقية رباعية وزئير دريفت جريء.'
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
  '#e2e8f0': 'فضي ألومنيوم',
  '#d96b1f': 'كهرمان سولار لؤلؤي',
  '#0f1f3a': 'كحلي سافاير ليلي',
  '#d4b483': 'شامبانيا مصقول',
  '#edf1f5': 'لؤلؤي فوجي أبيض',
  '#2b332e': 'أخضر أوبسيديان مطفي',
  '#1a2230': 'أزرق ملكي أوبسيديان',
  '#e8edf2': 'كريستال قطبي لؤلؤي',
  '#707a85': 'رمادي شتوتغارت معدني',
  '#9b111e': 'روّسو مخملي معدني',
  '#12161f': 'أوبسيديان سائل',
  '#2c303a': 'فولاذ جرافيت مطفي'
};

export const TRACKS: TrackDef[] = [
  {
    id: 'sierra_canyon',
    nameAr: 'وادي سييرا الكبير',
    nameEn: 'Sierra Grand Circuit',
    subtitleAr: 'حلبة جبلية وساحلية موسّعة (4 حارات · لفتان): غابات الصنوبر ← نفق صخري ← جسر المحيط المعلّق',
    lengthLabel: '10.8 KM · 2 LAPS',
    difficultyAr: 'متوازن · 4 حارات',
    defaultLaps: 2,
    biomeBadgeAr: 'جبال وساحل',
    skyTop: 0x3b82d6,
    skyHorizon: 0xdbeafe,
    fogColor: 0xcbd5e1,
    terrainColor: 0x5c7c46,
    cliffColor: 0x9c6244,
    waterColor: 0x1e6f9f,
    accentRamp: 0xe6651e
  },
  {
    id: 'tokyo_neon_bay',
    nameAr: 'طوكيو باي السريع',
    nameEn: 'Neo-Tokyo Bay Autobahn',
    subtitleAr: 'أوتوبان مستقبلي عريض (4 حارات سريعة) بين ناطحات السحاب الزجاجية المضيئة وجسر خليج طوكيو',
    lengthLabel: '10.4 KM',
    difficultyAr: 'سرعة قصوى · 4 حارات',
    defaultLaps: 1,
    biomeBadgeAr: 'مدينة مستقبلية',
    skyTop: 0x164e87,
    skyHorizon: 0xc7e2fe,
    fogColor: 0xb8d4f0,
    terrainColor: 0x3e4c5e,
    cliffColor: 0x475569,
    waterColor: 0x0c4a6e,
    accentRamp: 0x06b6d4
  },
  {
    id: 'yas_grand_circuit',
    nameAr: 'حلبة ياس الملكية GP',
    nameEn: 'Horizon Marina Grand Prix',
    subtitleAr: 'حلبة بطولة كبرى عريضة جدًا (27م · لفتان) بمدرجات جماهيرية، مرسى يخوت، ومستقيمات سرعة عالية',
    lengthLabel: '9.8 KM · 2 LAPS',
    difficultyAr: 'بطولة احترافية',
    defaultLaps: 2,
    biomeBadgeAr: 'حلبة الجائزة الكبرى',
    skyTop: 0x1e5bb8,
    skyHorizon: 0xfef3c7,
    fogColor: 0xe2d9c8,
    terrainColor: 0x8b7e6a,
    cliffColor: 0x78716c,
    waterColor: 0x0e7490,
    accentRamp: 0xf59e0b
  },
  {
    id: 'alpine_snow_pass',
    nameAr: 'قمم الألب الثلجية',
    nameEn: 'Swiss Alpine Glacier Pass',
    subtitleAr: 'ممر جليدي شاهق (4 حارات ممهدة) وسط القمم الثلجية البيضاء وبحيرة الجليد الأزرق وجسر الضباب',
    lengthLabel: '9.8 KM',
    difficultyAr: 'تقني · ثلجي',
    defaultLaps: 1,
    biomeBadgeAr: 'قمم الألب الجليدية',
    skyTop: 0x2563eb,
    skyHorizon: 0xeef6ff,
    fogColor: 0xdceafe,
    terrainColor: 0xe2ecf8,
    cliffColor: 0x64748b,
    waterColor: 0x0369a1,
    accentRamp: 0x38bdf8
  },
  {
    id: 'red_rock_volcano',
    nameAr: 'صحراء الصخور الحمراء',
    nameEn: 'Red Rock Grand Mesa',
    subtitleAr: 'طريق صحراوي ملحمي طويل (4 حارات) بين هضاب الحجر الرملي الأحمر وجسور الوادي السحيق',
    lengthLabel: '9.6 KM',
    difficultyAr: 'سريع · صحراوي',
    defaultLaps: 1,
    biomeBadgeAr: 'وادي الصخور الحمراء',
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
    nameAr: 'ساحل المحيط الذهبي',
    nameEn: 'Pacific Riviera Expressway',
    subtitleAr: 'أوتوستراد ساحلي مفتوح (4 حارات واسعة 26م) على امتداد المحيط بمنعطفات انسيابية طويلة',
    lengthLabel: '9.4 KM',
    difficultyAr: 'انسيابي · ساحلي',
    defaultLaps: 1,
    biomeBadgeAr: 'أوتوستراد المحيط',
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

export function createPresetCarForChassis(chassisId: ChassisId, existing?: CarBuild): CarBuild {
  const ch = getChassisDef(chassisId);
  const isSuvOrLux = chassisId === 'titan_e_suv' || chassisId === 'monarch_lux';
  const isWide = chassisId === 'kuro_drift' || chassisId === 'detroit_viper' || chassisId === 'valkyrie' || chassisId === 'solaris_v12';
  const defaultExhaust: ExhaustStyleId =
    chassisId === 'valkyrie' || chassisId === 'solaris_v12' || chassisId === 'maranello_sf' || chassisId === 'nordic_jesko'
      ? 'center_titanium'
      : chassisId === 'gt_apex' || chassisId === 'titan_e_suv' || chassisId === 'aether_gt' || chassisId === 'detroit_viper'
      ? 'quad'
      : 'dual';
  const defaultHeadlightTint: HeadlightTintId =
    chassisId === 'cyber_phantom' || chassisId === 'nordic_jesko' ? 'ice_blue' : chassisId === 'monarch_lux' ? 'warm_gt' : 'xenon';
  const defaultLivery: LiveryId =
    chassisId === 'valkyrie' || chassisId === 'track_proto' ? 'apex_pro' : 'none';
  const defaultSplitter: SplitterId =
    chassisId === 'valkyrie' || chassisId === 'track_proto' || chassisId === 'nordic_jesko' || chassisId === 'solaris_v12'
      ? 'race'
      : isSuvOrLux
      ? 'stock'
      : 'street';
  const defaultDiffuser: DiffuserId =
    chassisId === 'valkyrie' || chassisId === 'track_proto' || chassisId === 'nordic_jesko' || chassisId === 'cyber_phantom'
      ? 'extreme'
      : isSuvOrLux
      ? 'stock'
      : 'aero';

  const base: Omit<CarBuild, 'pi' | 'tier'> = {
    id: existing?.id ?? `preset-${ch.id}`,
    ownerId: existing?.ownerId,
    name: ch.nameEn,
    chassis: ch.id,
    bodyConfig: {
      paintColor: ch.defaultPaint,
      accentColor: ch.defaultAccent,
      finish: ch.defaultFinish,
      livery: defaultLivery,
      spoiler: ch.defaultSpoiler,
      frontSplitter: defaultSplitter,
      diffuser: defaultDiffuser,
      rimStyle: ch.defaultRimStyle,
      rimColor: ch.defaultRimColor,
      rideHeight: isSuvOrLux ? 1 : 0,
      bodyWidth: isWide ? 2 : 1,
      wheelbase: 1,
      bumperStyle: chassisId === 'monarch_lux' || chassisId === 'titan_e_suv' ? 'stock' : chassisId === 'track_proto' || chassisId === 'nordic_jesko' ? 'gt_aero' : 'sport',
      exhaustStyle: defaultExhaust,
      windowTint: existing?.bodyConfig?.windowTint ?? 'smoked',
      headlightTint: defaultHeadlightTint,
      caliperColor: ch.defaultAccent
    },
    tireId: existing?.tireId ?? 'street_eco',
    upgrades: existing?.upgrades
      ? { ...existing.upgrades }
      : {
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
  const accents = ['#f8fafc', '#facc15', '#22d3ee', '#d4b483', '#ef4444', '#f97316'];
  const chassisPool: ChassisId[] = targetPI > 790
    ? ['nordic_jesko', 'cyber_phantom', 'aether_gt', 'track_proto', 'valkyrie']
    : targetPI > 720
    ? ['solaris_v12', 'maranello_sf', 'stuttgart_99x', 'spyder_rs', 'valkyrie']
    : ['gt_apex', 'kuro_drift', 'titan_e_suv', 'monarch_lux', 'detroit_viper', 'valkyrie'];
  const chassis = chassisPool[Math.abs(seed) % chassisPool.length];
  const ch = getChassisDef(chassis);
  const lvl = Math.min(5, Math.max(0, Math.round((targetPI - ch.basePi) / 65)));
  const tireIdx = Math.min(TIRES_LIST.length - 1, Math.max(0, Math.round((targetPI - 560) / 80)));

  const palette = [
    ch.defaultPaint,
    '#c82333',
    '#0f1f3a',
    '#e8edf2',
    '#2b332e',
    '#9b111e',
    '#707a85',
    '#d96b1f'
  ];
  const useFactory = Math.abs(seed) % 2 === 0;
  const preset = createPresetCarForChassis(chassis);

  const build: Omit<CarBuild, 'pi' | 'tier'> = {
    id: `rival-${seed}`,
    name: `${ch.brand} ${ch.nameEn}`,
    chassis,
    bodyConfig: {
      ...preset.bodyConfig,
      paintColor: useFactory ? ch.defaultPaint : palette[Math.abs(seed * 3) % palette.length],
      accentColor: useFactory ? ch.defaultAccent : accents[Math.abs(seed * 5) % accents.length],
      finish: useFactory ? ch.defaultFinish : seed % 3 === 0 ? 'metallic' : 'pearl',
      livery: seed % 4 === 0 ? 'racing_stripe' : seed % 4 === 1 ? 'horizon_split' : 'none',
      spoiler: chassis === 'monarch_lux' || chassis === 'cyber_phantom' ? 'none' : targetPI > 740 ? ch.defaultSpoiler : targetPI > 660 ? 'gt_wing' : 'lip',
      frontSplitter: targetPI > 720 ? 'race' : preset.bodyConfig.frontSplitter,
      diffuser: targetPI > 740 ? 'extreme' : preset.bodyConfig.diffuser,
      rimStyle: useFactory ? ch.defaultRimStyle : RIM_OPTIONS[Math.abs(seed) % RIM_OPTIONS.length].id,
      rideHeight: chassis === 'titan_e_suv' || chassis === 'monarch_lux' ? 1 : 0,
      bodyWidth: preset.bodyConfig.bodyWidth,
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
  return { ...build, pi: targetPI, tier: getTierFromPI(targetPI) };
}
