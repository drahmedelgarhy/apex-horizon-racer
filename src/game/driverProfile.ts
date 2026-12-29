/**
 * APEX HORIZON — Driver Identity, Licenses, Mastery Skills, Daily Challenges & Settings.
 *
 * Implements GDD Parts 2 (Player Identity), 7.3 (Driver Skills), 12 (Driver Progression,
 * Licenses & Reputation), 15 (Daily Challenges), and 22 (UX, Audio & Accessibility Settings).
 *
 * Strictly independent from vehicle ownership & CR economy; never alters existing CR/cars.
 */
import type { DriverProfile } from '../services/firestoreService';

import type { DrivingFeelProfileId } from './handlingProfiles';

export type DriverTimeOfDay = 'sunrise' | 'day' | 'sunset' | 'night';
export type DriverWeatherMode = 'clear' | 'rain';
export type MobileSteerMode = 'buttons' | 'wheel' | 'tilt';

export interface AudioVolumes {
  master: number;       // 0..1
  engine: number;       // 0..1
  transmission: number; // 0..1
  tires: number;        // 0..1
  environment: number;  // 0..1
  ui: number;           // 0..1
}

export interface DriverSettings {
  feelProfile: DrivingFeelProfileId; // 'comfort' | 'sport' (default) | 'pro'
  abs: boolean;
  tcs: boolean;
  esc: boolean;
  steerAssist: boolean;
  autoTransmission: boolean;
  drivingLine: boolean;
  debugTelemetry: boolean;
  mobileSteerMode: MobileSteerMode;
  steerSensitivity: number;    // 0.6..1.5
  steerDeadzone: number;       // 0.0..0.20
  steerResponse: number;       // 0.6..1.5
  throttleSensitivity: number; // 0.6..1.5
  brakeSensitivity: number;    // 0.6..1.5
  controllerDeadzone: number;  // 0.02..0.25
  timeOfDay: DriverTimeOfDay;
  weather: DriverWeatherMode;
  reduceMotion: boolean;
  lang: 'ar' | 'en';
  volumes: AudioVolumes;
}

export type LicenseTierId =
  | 'beginner'
  | 'street'
  | 'sport'
  | 'advanced'
  | 'professional'
  | 'elite';

export interface LicenseTierDef {
  id: LicenseTierId;
  nameAr: string;
  nameEn: string;
  badge: string;
  color: string;
  reqAr: string;
  reqEn: string;
  minRaces: number;
  minWins: number;
  minSpeedKmh: number;
  minDriftPts: number;
}

export const LICENSE_TIERS: LicenseTierDef[] = [
  {
    id: 'beginner',
    nameAr: 'رخصة مبتدئ',
    nameEn: 'Beginner License',
    badge: 'L1',
    color: '#94a3b8',
    reqAr: 'مفتوحة لجميع السائقين الجدد',
    reqEn: 'Unlocked for all drivers',
    minRaces: 0,
    minWins: 0,
    minSpeedKmh: 0,
    minDriftPts: 0
  },
  {
    id: 'street',
    nameAr: 'رخصة شوارع',
    nameEn: 'Street License',
    badge: 'L2',
    color: '#38bdf8',
    reqAr: 'أنهِ سباقاً واحداً أو سجل 180 كم/س في رادار السرعة',
    reqEn: 'Finish 1 race or hit 180 km/h at Speed Trap',
    minRaces: 1,
    minWins: 0,
    minSpeedKmh: 180,
    minDriftPts: 0
  },
  {
    id: 'sport',
    nameAr: 'رخصة سبورت',
    nameEn: 'Sport License',
    badge: 'L3',
    color: '#22c55e',
    reqAr: 'فوز واحد + 220 كم/س في الرادار + 800 نقطة انزلاق',
    reqEn: '1 Win + 220 km/h Speed Trap + 800 Drift pts',
    minRaces: 2,
    minWins: 1,
    minSpeedKmh: 220,
    minDriftPts: 800
  },
  {
    id: 'advanced',
    nameAr: 'رخصة متقدمة',
    nameEn: 'Advanced License',
    badge: 'L4',
    color: '#f59e0b',
    reqAr: '3 انتصارات + 255 كم/س + 1,800 نقطة انزلاق',
    reqEn: '3 Wins + 255 km/h + 1,800 Drift pts',
    minRaces: 5,
    minWins: 3,
    minSpeedKmh: 255,
    minDriftPts: 1800
  },
  {
    id: 'professional',
    nameAr: 'رخصة محترفين',
    nameEn: 'Pro License',
    badge: 'L5',
    color: '#a855f7',
    reqAr: '8 انتصارات + 290 كم/س + 3,200 نقطة انزلاق',
    reqEn: '8 Wins + 290 km/h + 3,200 Drift pts',
    minRaces: 12,
    minWins: 8,
    minSpeedKmh: 290,
    minDriftPts: 3200
  },
  {
    id: 'elite',
    nameAr: 'رخصة النخبة',
    nameEn: 'Elite License',
    badge: 'L6',
    color: '#f97316',
    reqAr: '15 فوزاً + 325 كم/س + 5,000 نقطة انزلاق',
    reqEn: '15 Wins + 325 km/h + 5,000 Drift pts',
    minRaces: 20,
    minWins: 15,
    minSpeedKmh: 325,
    minDriftPts: 5000
  }
];

export interface DriverSkills {
  control: number;     // 0..100
  cornering: number;   // 0..100
  braking: number;     // 0..100
  drifting: number;    // 0..100
  consistency: number; // 0..100
  strategy: number;    // 0..100
}

export interface DailyChallengeItem {
  id: 'clean_race' | 'speed_trap_220' | 'drift_zone_1200';
  titleAr: string;
  titleEn: string;
  descAr: string;
  descEn: string;
  target: number;
  progress: number;
  unitAr: string;
  unitEn: string;
  completed: boolean;
}

export interface DriverTelemetryStore {
  bestSpeedTrapKmh: number;
  bestDriftZonePts: number;
  cleanRacesCount: number;
  cleanSectorsCount: number;
  totalCollisions: number;
  totalDrivenKm: number;
  perfectLaunches: number;
  dailyDate: string;
  dailyCleanRaces: number;
  dailyBestSpeedKmh: number;
  dailyBestDriftPts: number;
}

export interface DriverSnapshot {
  license: LicenseTierDef;
  nextLicense: LicenseTierDef | null;
  reputation: number; // 0..100
  reputationLabelAr: string;
  reputationLabelEn: string;
  skills: DriverSkills;
  challenges: DailyChallengeItem[];
  telemetry: DriverTelemetryStore;
}

const SETTINGS_KEY = 'apex_horizon_driver_settings_v1';
const TELEMETRY_KEY = 'apex_horizon_driver_telemetry_v1';

export const DEFAULT_DRIVER_SETTINGS: DriverSettings = {
  feelProfile: 'sport',
  abs: true,
  tcs: true,
  esc: true,
  steerAssist: true,
  autoTransmission: true,
  drivingLine: false,
  debugTelemetry: false,
  mobileSteerMode: 'buttons',
  steerSensitivity: 1.0,
  steerDeadzone: 0.03,
  steerResponse: 1.0,
  throttleSensitivity: 1.0,
  brakeSensitivity: 1.0,
  controllerDeadzone: 0.07,
  timeOfDay: 'day',
  weather: 'clear',
  reduceMotion: false,
  lang: 'ar',
  volumes: {
    master: 0.9,
    engine: 0.9,
    transmission: 0.85,
    tires: 0.85,
    environment: 0.8,
    ui: 0.85
  }
};

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function loadDriverSettings(): DriverSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_DRIVER_SETTINGS, volumes: { ...DEFAULT_DRIVER_SETTINGS.volumes } };
    const parsed = JSON.parse(raw) as Partial<DriverSettings>;
    const tod: DriverTimeOfDay =
      parsed.timeOfDay === 'sunrise' ||
      parsed.timeOfDay === 'day' ||
      parsed.timeOfDay === 'sunset' ||
      parsed.timeOfDay === 'night'
        ? parsed.timeOfDay
        : 'day';
    const weather: DriverWeatherMode = parsed.weather === 'rain' ? 'rain' : 'clear';
    const feelProfile: DrivingFeelProfileId =
      parsed.feelProfile === 'comfort' || parsed.feelProfile === 'sport' || parsed.feelProfile === 'pro'
        ? parsed.feelProfile
        : 'sport';
    const mobileSteerMode: MobileSteerMode =
      parsed.mobileSteerMode === 'buttons' || parsed.mobileSteerMode === 'wheel' || parsed.mobileSteerMode === 'tilt'
        ? parsed.mobileSteerMode
        : 'buttons';
    const clampRange = (v: unknown, min: number, max: number, fb: number) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
    };
    return {
      feelProfile,
      abs: parsed.abs !== undefined ? Boolean(parsed.abs) : true,
      tcs: parsed.tcs !== undefined ? Boolean(parsed.tcs) : true,
      esc: parsed.esc !== undefined ? Boolean(parsed.esc) : true,
      steerAssist: parsed.steerAssist !== undefined ? Boolean(parsed.steerAssist) : true,
      autoTransmission: parsed.autoTransmission !== undefined ? Boolean(parsed.autoTransmission) : true,
      drivingLine: Boolean(parsed.drivingLine),
      debugTelemetry: Boolean(parsed.debugTelemetry),
      mobileSteerMode,
      steerSensitivity: clampRange(parsed.steerSensitivity, 0.6, 1.5, 1.0),
      steerDeadzone: clampRange(parsed.steerDeadzone, 0.0, 0.20, 0.03),
      steerResponse: clampRange(parsed.steerResponse, 0.6, 1.5, 1.0),
      throttleSensitivity: clampRange(parsed.throttleSensitivity, 0.6, 1.5, 1.0),
      brakeSensitivity: clampRange(parsed.brakeSensitivity, 0.6, 1.5, 1.0),
      controllerDeadzone: clampRange(parsed.controllerDeadzone, 0.02, 0.25, 0.07),
      timeOfDay: tod,
      weather,
      reduceMotion: Boolean(parsed.reduceMotion),
      lang: parsed.lang === 'en' ? 'en' : 'ar',
      volumes: {
        master: clampRange(parsed.volumes?.master, 0, 1, 0.9),
        engine: clampRange(parsed.volumes?.engine, 0, 1, 0.9),
        transmission: clampRange(parsed.volumes?.transmission, 0, 1, 0.85),
        tires: clampRange(parsed.volumes?.tires, 0, 1, 0.85),
        environment: clampRange(parsed.volumes?.environment, 0, 1, 0.8),
        ui: clampRange(parsed.volumes?.ui, 0, 1, 0.85)
      }
    };
  } catch {
    return { ...DEFAULT_DRIVER_SETTINGS, volumes: { ...DEFAULT_DRIVER_SETTINGS.volumes } };
  }
}

export function saveDriverSettings(settings: DriverSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota
  }
}

export function loadDriverTelemetry(): DriverTelemetryStore {
  const today = todayKey();
  const base: DriverTelemetryStore = {
    bestSpeedTrapKmh: 0,
    bestDriftZonePts: 0,
    cleanRacesCount: 0,
    cleanSectorsCount: 0,
    totalCollisions: 0,
    totalDrivenKm: 0,
    perfectLaunches: 0,
    dailyDate: today,
    dailyCleanRaces: 0,
    dailyBestSpeedKmh: 0,
    dailyBestDriftPts: 0
  };
  try {
    const raw = localStorage.getItem(TELEMETRY_KEY);
    if (!raw) return base;
    const p = JSON.parse(raw) as Partial<DriverTelemetryStore>;
    const sameDay = p.dailyDate === today;
    return {
      bestSpeedTrapKmh: Math.max(0, Number(p.bestSpeedTrapKmh || 0)),
      bestDriftZonePts: Math.max(0, Number(p.bestDriftZonePts || 0)),
      cleanRacesCount: Math.max(0, Number(p.cleanRacesCount || 0)),
      cleanSectorsCount: Math.max(0, Number(p.cleanSectorsCount || 0)),
      totalCollisions: Math.max(0, Number(p.totalCollisions || 0)),
      totalDrivenKm: Math.max(0, Number(p.totalDrivenKm || 0)),
      perfectLaunches: Math.max(0, Number(p.perfectLaunches || 0)),
      dailyDate: today,
      dailyCleanRaces: sameDay ? Math.max(0, Number(p.dailyCleanRaces || 0)) : 0,
      dailyBestSpeedKmh: sameDay ? Math.max(0, Number(p.dailyBestSpeedKmh || 0)) : 0,
      dailyBestDriftPts: sameDay ? Math.max(0, Number(p.dailyBestDriftPts || 0)) : 0
    };
  } catch {
    return base;
  }
}

export function saveDriverTelemetry(store: DriverTelemetryStore): void {
  try {
    localStorage.setItem(TELEMETRY_KEY, JSON.stringify(store));
  } catch {
    // ignore
  }
}

export function recordWorldEventMilestone(evt: {
  speedTrapKmh?: number;
  driftZonePts?: number;
  cleanSector?: boolean;
  drivenKmDelta?: number;
  perfectLaunch?: boolean;
  cleanRace?: boolean;
  collisionsDelta?: number;
}): DriverTelemetryStore {
  const s = loadDriverTelemetry();
  if (evt.speedTrapKmh && evt.speedTrapKmh > 0) {
    const k = Math.round(evt.speedTrapKmh);
    s.bestSpeedTrapKmh = Math.max(s.bestSpeedTrapKmh, k);
    s.dailyBestSpeedKmh = Math.max(s.dailyBestSpeedKmh, k);
  }
  if (evt.driftZonePts && evt.driftZonePts > 0) {
    const d = Math.round(evt.driftZonePts);
    s.bestDriftZonePts = Math.max(s.bestDriftZonePts, d);
    s.dailyBestDriftPts = Math.max(s.dailyBestDriftPts, d);
  }
  if (evt.cleanSector) {
    s.cleanSectorsCount += 1;
  }
  if (evt.cleanRace) {
    s.cleanRacesCount += 1;
    s.dailyCleanRaces += 1;
  }
  if (evt.perfectLaunch) {
    s.perfectLaunches += 1;
  }
  if (evt.drivenKmDelta && evt.drivenKmDelta > 0) {
    s.totalDrivenKm = Math.round((s.totalDrivenKm + evt.drivenKmDelta) * 100) / 100;
  }
  if (evt.collisionsDelta && evt.collisionsDelta > 0) {
    s.totalCollisions += evt.collisionsDelta;
  }
  saveDriverTelemetry(s);
  return s;
}

export function computeDriverSnapshot(profile: DriverProfile | null): DriverSnapshot {
  const t = loadDriverTelemetry();
  const races = profile?.racesCompleted ?? 0;
  const wins = profile?.wins ?? 0;
  const bestSkill = Math.max(profile?.bestSkillChain ?? 0, t.bestDriftZonePts);

  let licenseIdx = 0;
  for (let i = 1; i < LICENSE_TIERS.length; i++) {
    const tier = LICENSE_TIERS[i];
    const meetsStreetAlt = tier.id === 'street' && (races >= 1 || t.bestSpeedTrapKmh >= tier.minSpeedKmh);
    const meetsFull =
      races >= tier.minRaces &&
      wins >= tier.minWins &&
      t.bestSpeedTrapKmh >= tier.minSpeedKmh &&
      bestSkill >= tier.minDriftPts;
    if (meetsStreetAlt || meetsFull) {
      licenseIdx = i;
    } else {
      break;
    }
  }

  const license = LICENSE_TIERS[licenseIdx];
  const nextLicense = LICENSE_TIERS[licenseIdx + 1] ?? null;

  // Transparent, conduct-based Driver Reputation (starts at 82 Clean, moves up with clean races/sectors)
  const reputation = Math.max(
    40,
    Math.min(100, Math.round(82 + t.cleanRacesCount * 3 + t.cleanSectorsCount * 2 - Math.min(25, t.totalCollisions * 0.6)))
  );
  const reputationLabelAr =
    reputation >= 92 ? 'سائق مثالي ونظيف' : reputation >= 78 ? 'قيادة متوازنة ومنضبطة' : 'تحتاج لمزيد من النظافة في المنعطفات';
  const reputationLabelEn =
    reputation >= 92 ? 'Exemplary Clean Driver' : reputation >= 78 ? 'Balanced & Disciplined' : 'Needs Cleaner Cornering';

  const clamp100 = (n: number) => Math.max(12, Math.min(100, Math.round(n)));
  const skills: DriverSkills = {
    control: clamp100(22 + races * 4 + t.cleanSectorsCount * 5 + t.totalDrivenKm * 0.9),
    cornering: clamp100(18 + t.cleanSectorsCount * 6 + wins * 5 + bestSkill / 120),
    braking: clamp100(20 + t.cleanRacesCount * 6 + t.cleanSectorsCount * 4 + races * 2),
    drifting: clamp100(15 + t.bestDriftZonePts / 38 + bestSkill / 150),
    consistency: clamp100(24 + t.cleanRacesCount * 7 + races * 3 - Math.min(18, t.totalCollisions * 0.5)),
    strategy: clamp100(18 + wins * 7 + t.perfectLaunches * 6 + t.bestSpeedTrapKmh / 10)
  };

  const challenges: DailyChallengeItem[] = [
    {
      id: 'clean_race',
      titleAr: 'سباق نظيف بدون اصطدامات',
      titleEn: 'Complete 1 Clean Race',
      descAr: 'أكمل سباقاً أو قطاعاً نظيفاً بأقل قدر من الاحتكاك بالحواجز',
      descEn: 'Finish a race with clean driving discipline',
      target: 1,
      progress: Math.min(1, t.dailyCleanRaces),
      unitAr: 'سباق',
      unitEn: 'race',
      completed: t.dailyCleanRaces >= 1
    },
    {
      id: 'speed_trap_220',
      titleAr: 'رادار السرعة — 220 كم/س',
      titleEn: 'Speed Trap — 220 km/h',
      descAr: 'اعبر بوابة رادار السرعة في العالم الحر بسرعة 220 كم/س أو أعلى',
      descEn: 'Pass the Open-World Speed Trap gate at 220+ km/h',
      target: 220,
      progress: Math.min(220, t.dailyBestSpeedKmh),
      unitAr: 'كم/س',
      unitEn: 'km/h',
      completed: t.dailyBestSpeedKmh >= 220
    },
    {
      id: 'drift_zone_1200',
      titleAr: 'منطقة الانزلاق — 1,200 نقطة',
      titleEn: 'Drift Zone — 1,200 pts',
      descAr: 'حافظ على زاوية انزلاق محكومة داخل منطقة الانزلاق الساحلية',
      descEn: 'Hold a controlled drift through the Coastal Drift Zone',
      target: 1200,
      progress: Math.min(1200, t.dailyBestDriftPts),
      unitAr: 'نقطة',
      unitEn: 'pts',
      completed: t.dailyBestDriftPts >= 1200
    }
  ];

  return {
    license,
    nextLicense,
    reputation,
    reputationLabelAr,
    reputationLabelEn,
    skills,
    challenges,
    telemetry: t
  };
}
