import './styles.css';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  getStandaloneUrl,
  isEmbeddedPreview,
  normalizeLocalhostIfNeeded,
  signInWithGoogle,
  signOutDriver
} from './firebase';
import {
  ACCENT_SWATCHES,
  BUMPER_OPTIONS,
  CALIPER_SWATCHES,
  CHASSIS_LIST,
  COLOR_NAMES_AR,
  computeCarStats,
  createAICarForPI,
  createPresetCarForChassis,
  createStarterCar,
  DIFFUSER_OPTIONS,
  EXHAUST_OPTIONS,
  FINISH_OPTIONS,
  getChassisDef,
  getTierColor,
  getTrackDef,
  HEADLIGHT_TINT_OPTIONS,
  LIVERY_OPTIONS,
  PAINT_SWATCHES,
  RIM_OPTIONS,
  SPLITTER_OPTIONS,
  SPOILER_OPTIONS,
  TIRES_LIST,
  TRACKS,
  UPGRADE_DEFS,
  WINDOW_TINT_OPTIONS,
  type CarBuild,
  type ChassisId,
  type TrackId,
  type UpgradeLevels
} from './game/catalog';
import { GameAudio } from './game/audio';
import {
  computeDriverSnapshot,
  loadDriverSettings,
  recordWorldEventMilestone,
  saveDriverSettings,
  type DriverSettings,
  type MobileSteerMode
} from './game/driverProfile';
import {
  DRIVING_FEEL_PROFILES,
  getEngineAudioProfileForChassis,
  getVehicleHandlingProfile,
  type DrivingFeelProfileId
} from './game/handlingProfiles';
import type { TimeOfDay, WeatherMode } from './game/pbrMaterials';
import {
  detectDefaultQuality,
  getQualityConfig,
  QUALITY_PRESETS,
  saveQualityPreset,
  type QualityPreset
} from './game/quality';
import { CarShowroom, type ShowcaseCameraPreset } from './game/showroom';
import {
  CAMERA_MODE_LABELS,
  RaceEngine,
  type AISpec,
  type DriveMode,
  type OnlinePeerSpec,
  type PeerTelemetry,
  type RaceFinishSummary,
  type RaceHUDState
} from './game/raceEngine';
import {
  adminDeleteLeaderboardEntryApi,
  adminGrantPlayerApi,
  adminRoomActionApi,
  adminSpawnAllFleetApi,
  adminTuneCarApi,
  createCarBuild,
  ensureAuthenticatedUser,
  ensureProfileAndCars,
  fetchAdminOverviewApi,
  finishRaceSessionApi,
  purchasePartApi,
  purchaseTireApi,
  purchaseUpgradeApi,
  saveCarBuild,
  setActiveCar,
  startRaceSessionApi,
  subscribeLeaderboard,
  type AdminOverviewData,
  type DriverProfile,
  type RaceRewardBreakdown,
  type RaceResultRecord
} from './services/firestoreService';
import { uiIcon, type UiIconName } from './ui/icons';

if (normalizeLocalhostIfNeeded()) {
  throw new Error('Redirecting to localhost for authentication compatibility');
}

type Screen = 'hub' | 'racing';
type DrawerTab = 'builder' | 'tires' | 'upgrades' | 'driver' | 'settings' | 'leaderboard';
type AdminSection = 'fleet' | 'players' | 'rooms' | 'leaderboard';
type FleetFilter = 'all' | 'RWD' | 'AWD' | 'FWD';

const OWNER_ADMIN_EMAIL = 'ahmed.elgarhy10@gmail.com';

const TIME_OF_DAY_OPTIONS: Array<{ id: TimeOfDay; labelAr: string; icon: UiIconName }> = [
  { id: 'sunrise', labelAr: 'شروق', icon: 'sunrise' },
  { id: 'day', labelAr: 'نهار', icon: 'sun' },
  { id: 'sunset', labelAr: 'غروب', icon: 'sunset' },
  { id: 'night', labelAr: 'ليل', icon: 'moon' }
];

const WEATHER_OPTIONS: Array<{ id: WeatherMode; labelAr: string; icon: UiIconName }> = [
  { id: 'clear', labelAr: 'صافي', icon: 'sun' },
  { id: 'rain', labelAr: 'ممطر', icon: 'cloudRain' }
];

const SHOWCASE_PRESETS: Array<{ id: ShowcaseCameraPreset; labelAr: string }> = [
  { id: 'overview', labelAr: 'منظور 360°' },
  { id: 'front', labelAr: 'المقدمة' },
  { id: 'rear', labelAr: 'الخلفية' },
  { id: 'wheel', labelAr: 'الجنط والفرامل' },
  { id: 'side', labelAr: 'الجانبي' }
];

const FEEL_PROFILE_BADGE_AR: Record<DrivingFeelProfileId, string> = {
  comfort: 'COMFORT (M)',
  sport: 'SPORT (M)',
  pro: 'PRO (M)'
};

const SURFACE_LABELS: Record<string, string> = {
  asphalt: 'أسفلت جاف',
  wet_asphalt: 'أسفلت مبلل',
  gravel: 'حصى جبلي',
  dirt: 'مسار ترابي',
  sand: 'رمال ساحلية',
  orange_ramp: 'منحدر تسارع',
  skyway: 'جسر معلق',
  gap: 'قفزة هوائية'
};

type LobbyMode = 'menu' | 'public_queue' | 'private_room';

interface LobbyPlayerEntry {
  uid: string;
  displayName: string;
  pi: number;
  tier: string;
  slot?: number;
  chassis?: ChassisId;
  isGuest?: boolean;
  isHost?: boolean;
}

const GUEST_ID_STORAGE_KEY = 'apex_guest_id_v9';
const DRIVER_NAME_STORAGE_KEY = 'apex_driver_name_v9';

function loadOrCreateGuestId(): string {
  try {
    const existing = localStorage.getItem(GUEST_ID_STORAGE_KEY);
    if (existing && /^guest-[a-zA-Z0-9_-]{6,36}$/.test(existing)) return existing;
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const created = `guest-${hex}`;
    localStorage.setItem(GUEST_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return `guest-${Math.random().toString(36).slice(2, 12)}`;
  }
}

function loadSavedDriverNickname(): string {
  try {
    return (localStorage.getItem(DRIVER_NAME_STORAGE_KEY) || '').trim().slice(0, 32);
  } catch {
    return '';
  }
}

const initialSettings = loadDriverSettings();

const state = {
  screen: 'hub' as Screen,
  driveMode: 'race' as DriveMode,
  drawerOpen: false,
  drawerTab: 'builder' as DrawerTab,
  qualityPreset: detectDefaultQuality() as QualityPreset,
  settings: initialSettings as DriverSettings,
  showcasePreset: 'overview' as ShowcaseCameraPreset,
  mobileStatsExpanded: false,
  user: null as User | null,
  profile: null as DriverProfile | null,
  guestId: loadOrCreateGuestId(),
  driverNickname: loadSavedDriverNickname(),
  activeOnlineUid: '' as string,
  cars: [createStarterCar()] as CarBuild[],
  activeCar: createStarterCar(),
  draftCar: createStarterCar(),
  selectedTrack: 'sierra_canyon' as TrackId,
  raceDistanceMode: 'standard' as 'standard' | 'endurance',
  leaderboard: [] as RaceResultRecord[],
  authNotice: '' as string,
  showExternalLink: false,
  toast: '' as string,
  busy: false,
  // Full 14-Car Visual Showroom Gallery Modal
  fleetGalleryOpen: false,
  fleetFilter: 'all' as FleetFilter,
  // Owner Admin Console State
  adminConsoleOpen: false,
  adminSection: 'fleet' as AdminSection,
  adminOverview: null as AdminOverviewData | null,
  adminLoading: false,
  adminPreviewDemo: false,
  // Lobby / Matchmaking / 4-Digit Friend Rooms
  lobbyOpen: false,
  lobbyMode: 'menu' as LobbyMode,
  lobbyIsPrivate: false,
  lobbyRoomCode: '' as string,
  lobbyJoinCodeDraft: '' as string,
  lobbyHostUid: '' as string,
  lobbyAiFillEnabled: true,
  lobbyTrackId: 'sierra_canyon' as TrackId,
  lobbyPlayers: [] as LobbyPlayerEntry[],
  lobbyAvgPi: 640,
  lobbyTier: 'B',
  lobbyCountdownS: 8,
  lobbyAiFill: 7,
  // Race result modal
  activeRaceSessionId: '' as string,
  finishSummary: null as RaceFinishSummary | null,
  finishBreakdown: null as RaceRewardBreakdown | null,
  savedFinishResult: false
};

let ws: WebSocket | null = null;
let lobbyInterval = 0;
let unsubLeaderboard: (() => void) | null = null;
let toastTimer = 0;

const audio = new GameAudio();
audio.setVolumes(state.settings.volumes);
let showroom: CarShowroom | null = null;
let raceEngine: RaceEngine | null = null;

const app = document.getElementById('app')!;
app.innerHTML = `
  <div id="showroom-stage" class="stage-layer"></div>
  <div id="race-stage" class="stage-layer" style="display:none;"></div>
  <div id="labels-layer" class="labels-layer"></div>
  <div id="ui-layer"></div>
`;

const showroomStage = document.getElementById('showroom-stage')!;
const raceStage = document.getElementById('race-stage')!;
const labelsLayer = document.getElementById('labels-layer')!;
const uiLayer = document.getElementById('ui-layer')!;

showroom = new CarShowroom(showroomStage, getQualityConfig(state.qualityPreset));
showroom.setCar(state.activeCar);
showroom.setTimeOfDay(state.settings.timeOfDay);
showroom.setWeather(state.settings.weather);

function isCurrentOwnerAdmin(): boolean {
  const email = (state.user?.email || state.profile?.email || '').trim().toLowerCase();
  return Boolean(state.profile?.isAdmin || email === OWNER_ADMIN_EMAIL);
}

// Expose lightweight showroom QA helper so automated tests can inspect all vehicle angles, lighting, maps & modals cleanly
(window as unknown as { __APEX_SHOWROOM__?: Record<string, unknown> }).__APEX_SHOWROOM__ = {
  setPreset: (preset: ShowcaseCameraPreset) => {
    state.showcasePreset = preset;
    showroom?.setCameraPreset(preset);
    renderUI();
  },
  setQuality: (preset: QualityPreset) => applyQualityPreset(preset),
  setTimeOfDay: (tod: TimeOfDay) => applyTimeOfDay(tod),
  setWeather: (weather: WeatherMode) => applyWeather(weather),
  setTrack: (trackId: TrackId) => {
    state.selectedTrack = trackId;
    renderUI();
  },
  openTab: (tab: DrawerTab) => {
    state.drawerOpen = true;
    state.drawerTab = tab;
    renderUI();
  },
  openFleetGallery: () => {
    state.fleetGalleryOpen = true;
    renderUI();
  },
  openAdminConsole: (demoPreview = false) => {
    if (demoPreview && !isCurrentOwnerAdmin()) {
      state.adminPreviewDemo = true;
      state.adminOverview = {
        stats: {
          totalProfiles: 14,
          totalCars: 28,
          totalRaceResults: 42,
          activeRoomsCount: 2,
          onlinePlayersCount: 6,
          databaseId: 'apex-horizon-v7-staging-db'
        },
        activeRooms: [
          {
            id: 'room-pubg-1',
            isPrivate: false,
            roomCode: null,
            trackId: 'tokyo_neon_bay',
            state: 'waiting',
            avgPi: 812,
            playersCount: 3,
            players: [
              { uid: 'u1', displayName: 'Ahmed Elgarhy', chassis: 'solaris_centenario', pi: 845, isGuest: false },
              { uid: 'u2', displayName: 'K. Al-Mansoor', chassis: 'maranello_sf', pi: 804, isGuest: false },
              { uid: 'u3', displayName: 'M. Rossi', chassis: 'stuttgart_99x', pi: 788, isGuest: true }
            ]
          },
          {
            id: 'room-priv-4829',
            isPrivate: true,
            roomCode: '4829',
            trackId: 'yas_grand_circuit',
            state: 'waiting',
            avgPi: 790,
            playersCount: 3,
            players: [
              { uid: 'u4', displayName: 'S. Tanaka', chassis: 'kuro_rx_zero', pi: 790, isGuest: false }
            ]
          }
        ],
        players: [
          {
            uid: 'owner-admin-preview',
            email: OWNER_ADMIN_EMAIL,
            isAdmin: true,
            role: 'owner_admin',
            displayName: 'Ahmed Elgarhy (Owner)',
            credits: 99999999,
            xp: 250000,
            level: 99,
            activeCarId: 'car-solaris',
            ownedTires: TIRES_LIST.map((t) => t.id),
            ownedParts: [],
            racesCompleted: 18,
            wins: 15,
            bestSkillChain: 48500,
            carsCount: 14,
            updatedAtMs: Date.now()
          }
        ],
        leaderboard: [],
        ledger: []
      };
    }
    void openOwnerAdminConsole();
  },
  openOnlineHub: () => {
    openOnlineHubModal();
  },
  createPrivateRoom: () => {
    void startCreatePrivateRoom();
  },
  setChassis: (chassis: ChassisId) => {
    const next = createPresetCarForChassis(chassis, state.activeCar);
    state.activeCar = next;
    state.draftCar = structuredClone(next);
    showroom?.setCar(state.activeCar);
    renderUI();
  },
  setSettings: (patch: Partial<DriverSettings>) => {
    updateSettings((s) => {
      Object.assign(s, patch);
    });
  },
  startFreeRoam: (chassis?: ChassisId) => {
    if (chassis) {
      const next = createPresetCarForChassis(chassis, state.activeCar);
      state.activeCar = next;
      state.draftCar = structuredClone(next);
    }
    startFreeRoamDrive();
  },
  startRace: (trackId?: TrackId) => {
    if (trackId) state.selectedTrack = trackId;
    startQuickAIRace();
  }
};

function switchShowcaseFleetCar(chassisId: ChassisId, silent = false): void {
  const def = getChassisDef(chassisId);

  // 1) Prefer an existing saved cloud build for this chassis if one is already in state.cars
  const existingSaved = state.cars.find(
    (c) => c.chassis === def.id && c.id && c.id !== 'starter-valkyrie'
  );
  if (existingSaved) {
    state.activeCar = structuredClone(existingSaved);
    state.draftCar = structuredClone(existingSaved);
    showroom?.setCar(state.activeCar);
    if (state.user && state.profile && state.profile.activeCarId !== existingSaved.id) {
      state.profile.activeCarId = existingSaved.id;
      void setActiveCar(existingSaved.id).catch(() => {});
    }
    if (!silent) {
      showToast(`${def.brand} · ${def.nameAr} (${def.drivetrain} · ${existingSaved.tier}${existingSaved.pi})`);
    }
    renderUI();
    return;
  }

  // 2) Owned chassis (100% of all 14 vehicles for Owner Admin; 11 free + purchased for regular drivers)
  const owned = ownsPart(`chassis:${def.id}`, def.price);
  if (owned) {
    const next = createPresetCarForChassis(def.id, state.activeCar);
    state.activeCar = next;
    state.draftCar = structuredClone(next);
    const idx = state.cars.findIndex((c) => c.id === next.id);
    if (idx >= 0) state.cars[idx] = structuredClone(next);
    showroom?.setCar(state.activeCar);
    if (state.user && state.profile && next.id && next.id !== 'starter-valkyrie') {
      void saveCarBuild(next)
        .then((saved) => {
          state.cars = state.cars.map((c) => (c.id === saved.id ? saved : c));
          if (state.activeCar.chassis === saved.chassis) {
            state.activeCar = structuredClone(saved);
            state.draftCar = structuredClone(saved);
          }
        })
        .catch(() => {});
    }
    if (!silent) {
      showToast(`${def.brand} · ${def.nameAr} (${def.drivetrain} · ${def.categoryAr})`);
    }
    renderUI();
    return;
  }

  // 3) Unowned priced car for non-admin: if signed in with enough CR, purchase & equip; otherwise preview 3D model immediately without blocking view!
  if (state.user && state.profile && state.profile.credits >= def.price) {
    void purchasePart(`chassis:${def.id}`, def.price, () => {
      const next = createPresetCarForChassis(def.id, state.activeCar);
      state.activeCar = next;
      state.draftCar = structuredClone(next);
      const idx = state.cars.findIndex((c) => c.id === next.id);
      if (idx >= 0) state.cars[idx] = structuredClone(next);
      showroom?.setCar(state.activeCar);
      if (next.id && next.id !== 'starter-valkyrie') {
        void saveCarBuild(next).catch(() => {});
      }
    });
    return;
  }

  // Always show the 3D car preview in showroom even if locked for racing, and guide to the 11 free supercars!
  const previewBuild = createPresetCarForChassis(def.id, state.activeCar);
  showroom?.setCar(previewBuild);
  if (!silent) {
    showToast(`معاينة ثلاثية الأبعاد: ${def.brand} ${def.nameAr} (${def.price.toLocaleString()} CR) — 11 سيارة خارقة مفتوحة مجاناً في معرض الأسطول`);
  }
  renderUI();
}

function applyQualityPreset(preset: QualityPreset): void {
  state.qualityPreset = preset;
  saveQualityPreset(preset);
  const cfg = getQualityConfig(preset);
  showroom?.setQuality(cfg);
  raceEngine?.setQuality(cfg);
  showToast(`تم ضبط الجودة: ${cfg.labelAr} (${cfg.labelEn})`);
  renderUI();
}

function applyTimeOfDay(tod: TimeOfDay): void {
  state.settings.timeOfDay = tod;
  saveDriverSettings(state.settings);
  showroom?.setTimeOfDay(tod);
  raceEngine?.setTimeOfDay(tod);
  const label = TIME_OF_DAY_OPTIONS.find((t) => t.id === tod)?.labelAr || tod;
  showToast(`وقت اليوم والإضاءة: ${label}`);
  renderUI();
}

function applyWeather(weather: WeatherMode): void {
  state.settings.weather = weather;
  saveDriverSettings(state.settings);
  showroom?.setWeather(weather);
  raceEngine?.setWeather(weather, true);
  const label = WEATHER_OPTIONS.find((w) => w.id === weather)?.labelAr || weather;
  showToast(`حالة الطقس والطريق: ${label}`);
  renderUI();
}

function updateSettings(mutator: (s: DriverSettings) => void): void {
  mutator(state.settings);
  saveDriverSettings(state.settings);
  audio.setVolumes(state.settings.volumes);
  raceEngine?.setDriverSettings(state.settings);
  renderUI();
}

function showToast(msg: string): void {
  state.toast = msg;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    state.toast = '';
    renderToastOnly();
  }, 3400);
  renderToastOnly();
}

function renderToastOnly(): void {
  const existing = document.getElementById('toast-el');
  if (!state.toast) {
    existing?.remove();
    return;
  }
  if (existing) {
    existing.textContent = state.toast;
  } else {
    const el = document.createElement('div');
    el.id = 'toast-el';
    el.className = 'toast';
    el.textContent = state.toast;
    document.body.appendChild(el);
  }
}

function formatMs(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const remS = s % 60;
  const tenths = Math.floor((ms % 1000) / 100);
  return `${m}:${String(remS).padStart(2, '0')}.${tenths}`;
}

function getCredits(): number {
  if (isCurrentOwnerAdmin()) {
    return Math.max(99999999, state.profile?.credits ?? 99999999);
  }
  return state.profile?.credits ?? 12000;
}

function ownsTire(id: string): boolean {
  if (isCurrentOwnerAdmin()) return true;
  if (id === 'street_eco') return true;
  return state.profile?.ownedTires.includes(id) ?? false;
}

function ownsPart(key: string, freePrice: number): boolean {
  if (isCurrentOwnerAdmin()) return true;
  if (freePrice === 0) return true;
  if (
    key === 'chassis:valkyrie' ||
    key === 'finish:carbon' ||
    key === 'spoiler:swan_neck' ||
    key === 'splitter:race' ||
    key === 'diffuser:extreme'
  ) {
    return true;
  }
  return state.profile?.ownedParts.includes(key) ?? false;
}

async function handleSignIn(): Promise<void> {
  const res = await signInWithGoogle();
  if (res.user) {
    state.authNotice = '';
    state.showExternalLink = false;
    showToast(`أهلاً بك ${res.user.displayName || 'يا سائق'}!`);
  } else if (res.needsExternalBrowser) {
    state.showExternalLink = true;
    state.authNotice = 'افتح اللعبة في نافذة متصفح مستقلة لإتمام تسجيل الدخول بحساب Google.';
    renderUI();
  }
}

onAuthStateChanged(auth, async (user) => {
  state.user = user;
  unsubLeaderboard?.();
  unsubLeaderboard = null;

  if (!user) {
    state.profile = null;
    state.adminConsoleOpen = false;
    state.adminOverview = null;
    state.leaderboard = [];
    renderUI();
    return;
  }

  try {
    const { profile, cars } = await ensureProfileAndCars();
    state.profile = profile;
    state.cars = cars;
    const found = cars.find((c) => c.id === profile.activeCarId) || cars[0];
    state.activeCar = structuredClone(found);
    state.draftCar = structuredClone(found);
    showroom?.setCar(state.activeCar);

    // Automatically seed all 14 supercars into Owner Admin's cloud garage if missing!
    if (isCurrentOwnerAdmin()) {
      showToast('تم تفعيل صلاحيات المالك الكاملة (Owner Admin) وفتح جميع السيارات الـ 14 والترقيات');
      const ownedChassisSet = new Set(cars.map((c) => c.chassis));
      if (ownedChassisSet.size < CHASSIS_LIST.length) {
        const presets = CHASSIS_LIST.map((ch) => createPresetCarForChassis(ch.id));
        void adminSpawnAllFleetApi(presets, false)
          .then((seeded) => {
            state.profile = seeded.profile;
            state.cars = seeded.cars;
            const activeMatch =
              seeded.cars.find((c) => c.chassis === state.activeCar.chassis) ||
              seeded.cars.find((c) => c.id === seeded.profile.activeCarId) ||
              seeded.cars[0];
            if (activeMatch) {
              state.activeCar = structuredClone(activeMatch);
              state.draftCar = structuredClone(activeMatch);
              showroom?.setCar(state.activeCar);
            }
            renderUI();
          })
          .catch((e) => console.warn('Auto fleet seed skipped:', e));
      }
    }

    unsubLeaderboard = subscribeLeaderboard(
      (rows) => {
        state.leaderboard = rows;
        if (state.drawerOpen && state.drawerTab === 'leaderboard') renderUI();
      },
      () => {
        showToast('تعذّر تحميل لوحة المتصدرين حالياً');
      }
    );
  } catch (err) {
    console.error(err);
    showToast('حدث خطأ أثناء تحميل حسابك');
  }
  renderUI();
});

async function openOwnerAdminConsole(): Promise<void> {
  if (!isCurrentOwnerAdmin() && !state.adminPreviewDemo) {
    showToast('هذه اللوحة مخصصة لمالك اللعبة فقط (ahmed.elgarhy10@gmail.com)');
    return;
  }
  state.adminConsoleOpen = true;
  state.fleetGalleryOpen = false;
  state.lobbyOpen = false;
  renderUI();
  if (isCurrentOwnerAdmin() && state.user) {
    await refreshAdminOverview();
  }
}

async function refreshAdminOverview(): Promise<void> {
  if (!isCurrentOwnerAdmin() || !state.user) return;
  state.adminLoading = true;
  renderUI();
  try {
    state.adminOverview = await fetchAdminOverviewApi();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'تعذّر جلب إحصاءات الإدارة');
  } finally {
    state.adminLoading = false;
    renderUI();
  }
}

async function handleAdminTuneCurrentCar(mode: 'max' | 'stock'): Promise<void> {
  if (!isCurrentOwnerAdmin()) return;
  const lvl = mode === 'max' ? 5 : 0;
  // Apply locally right away so 3D car & stats respond in 0ms
  state.activeCar.upgrades = {
    engine: lvl,
    turbo: lvl,
    transmission: lvl,
    suspension: lvl,
    brakes: lvl,
    nitro: lvl,
    weight: lvl
  };
  state.activeCar.tireId = mode === 'max' ? 'hyper_track' : 'street_eco';
  const nextStats = computeCarStats(state.activeCar);
  state.activeCar.pi = nextStats.pi;
  state.activeCar.tier = nextStats.tier;
  state.draftCar = structuredClone(state.activeCar);
  showroom?.setCar(state.activeCar);
  renderUI();

  if (state.user && state.activeCar.id && state.activeCar.id !== 'starter-valkyrie') {
    try {
      const { car } = await adminTuneCarApi(state.activeCar.id, mode);
      state.cars = state.cars.map((c) => (c.id === car.id ? car : c));
      state.activeCar = structuredClone(car);
      state.draftCar = structuredClone(car);
      showroom?.setCar(state.activeCar);
      showToast(
        mode === 'max'
          ? `تمت ترقية ${car.name} إلى أقصى مستوى MAX (${car.tier}${car.pi})`
          : `تمت إعادة ${car.name} إلى ضبط المصنع (${car.tier}${car.pi})`
      );
      renderUI();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذّر حفظ الترقية الفورية');
    }
  } else {
    showToast(mode === 'max' ? 'تم تفعيل أقصى ترقية MAX للسيارة الحالية' : 'تمت إعادة السيارة إلى ضبط المصنع');
  }
}

async function handleAdminSpawnFullFleet(maxed: boolean): Promise<void> {
  if (!isCurrentOwnerAdmin() || !state.user) {
    showToast('يرجى التأكد من تسجيل الدخول بحساب المالك أولاً');
    return;
  }
  state.adminLoading = true;
  renderUI();
  try {
    const presets = CHASSIS_LIST.map((ch) => createPresetCarForChassis(ch.id));
    const res = await adminSpawnAllFleetApi(presets, maxed);
    state.profile = res.profile;
    state.cars = res.cars;
    const match = res.cars.find((c) => c.chassis === state.activeCar.chassis) || res.cars[0];
    if (match) {
      state.activeCar = structuredClone(match);
      state.draftCar = structuredClone(match);
      showroom?.setCar(state.activeCar);
    }
    showToast(
      maxed
        ? 'تم توليد وحفظ جميع السيارات الـ 14 بأقصى ترقية MAX في جراجك السحابي'
        : 'تم توليد وحفظ جميع السيارات الـ 14 في جراجك السحابي'
    );
    await refreshAdminOverview();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'تعذّر توليد الأسطول');
  } finally {
    state.adminLoading = false;
    renderUI();
  }
}

async function handleAdminGrantPlayer(payload: {
  targetUid: string;
  creditsDelta?: number;
  setCredits?: number;
  setLevel?: number;
  unlockAll?: boolean;
}): Promise<void> {
  if (!isCurrentOwnerAdmin() || !state.user) return;
  try {
    const { profile } = await adminGrantPlayerApi(payload);
    if (state.profile && profile.uid === state.profile.uid) {
      state.profile = profile;
    }
    showToast(`تم تحديث حساب اللاعب (${profile.displayName}) — الرصيد: ${profile.credits.toLocaleString()} CR`);
    await refreshAdminOverview();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'تعذّر تعديل حساب اللاعب');
  }
}

async function handleAdminRoomAction(roomId: string, action: 'force_start' | 'close_room'): Promise<void> {
  if (!isCurrentOwnerAdmin() || !state.user) return;
  try {
    await adminRoomActionApi(roomId, action);
    showToast(action === 'force_start' ? 'تم بدء السباق في الغرفة فوراً' : 'تم إغلاق الغرفة بنجاح');
    await refreshAdminOverview();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'تعذّر تنفيذ الأمر على الغرفة');
  }
}

async function handleAdminDeleteLeaderboard(resultId: string): Promise<void> {
  if (!isCurrentOwnerAdmin() || !state.user) return;
  try {
    await adminDeleteLeaderboardEntryApi(resultId);
    state.leaderboard = state.leaderboard.filter((r) => r.id !== resultId);
    showToast('تم حذف النتيجة من لوحة المتصدرين');
    await refreshAdminOverview();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'تعذّر حذف النتيجة');
  }
}

async function requireUserForSave(): Promise<User | null> {
  if (state.user && state.profile) return state.user;
  const user = await ensureAuthenticatedUser();
  if (!user) {
    state.showExternalLink = isEmbeddedPreview() || true;
    state.authNotice = 'يرجى تسجيل الدخول بحساب Google لحفظ سياراتك وإطاراتك ونتائجك.';
    renderUI();
    return null;
  }
  const loaded = await ensureProfileAndCars();
  state.user = user;
  state.profile = loaded.profile;
  state.cars = loaded.cars;
  const found = loaded.cars.find((c) => c.id === loaded.profile.activeCarId) || loaded.cars[0];
  if (found && (!state.activeCar.id || state.activeCar.id === 'starter-valkyrie')) {
    state.activeCar = structuredClone(found);
    state.draftCar = structuredClone(found);
  }
  return user;
}

async function saveDraftBuild(): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  renderUI();
  try {
    const user = await requireUserForSave();
    if (!user || !state.profile) return;

    const targetId =
      state.draftCar.id && state.draftCar.id !== 'starter-valkyrie'
        ? state.draftCar.id
        : state.profile.activeCarId;
    const saved = await saveCarBuild({ ...state.draftCar, id: targetId });
    state.cars = state.cars.map((c) => (c.id === saved.id ? saved : c));
    state.activeCar = structuredClone(saved);
    state.draftCar = structuredClone(saved);
    showroom?.setCar(state.activeCar);
    showToast('تم حفظ تصميم السيارة بنجاح!');
  } catch (err) {
    console.error(err);
    showToast('تعذّر حفظ السيارة');
  } finally {
    state.busy = false;
    renderUI();
  }
}

async function createNewBlankCar(): Promise<void> {
  try {
    const user = await requireUserForSave();
    if (!user || !state.profile) return;
    const color = PAINT_SWATCHES[state.cars.length % PAINT_SWATCHES.length];
    const saved = await createCarBuild(`Custom Car #${state.cars.length + 1}`, color);
    state.cars = [...state.cars, saved];
    state.activeCar = structuredClone(saved);
    state.draftCar = structuredClone(saved);
    state.profile.activeCarId = saved.id;
    showroom?.setCar(state.draftCar);
    showToast('تم إنشاء سيارة جديدة من الصفر!');
    renderUI();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'تعذّر إنشاء السيارة');
  }
}

async function purchasePart(partKey: string, price: number, applyFn: () => void): Promise<void> {
  if (ownsPart(partKey, price)) {
    applyFn();
    showroom?.setCar(state.draftCar);
    renderUI();
    return;
  }
  try {
    const user = await requireUserForSave();
    if (!user || !state.profile) return;
    if (!isCurrentOwnerAdmin() && state.profile.credits < price) {
      showToast(`تحتاج ${price.toLocaleString()} CR لشراء هذه القطعة`);
      return;
    }
    const updatedProfile = await purchasePartApi(partKey);
    state.profile = updatedProfile;
    applyFn();
    showroom?.setCar(state.draftCar);
    showToast('تم الشراء والتركيب بنجاح!');
    renderUI();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'تعذّر شراء القطعة');
  }
}

async function buyOrEquipTire(tireId: string): Promise<void> {
  const tire = TIRES_LIST.find((t) => t.id === tireId);
  if (!tire) return;
  if (!state.user && ownsTire(tireId)) {
    state.draftCar.tireId = tire.id;
    const stats = computeCarStats(state.draftCar);
    state.draftCar.pi = stats.pi;
    state.draftCar.tier = stats.tier;
    showroom?.setCar(state.draftCar);
    showToast(`تم تركيب ${tire.nameAr}`);
    renderUI();
    return;
  }
  try {
    const user = await requireUserForSave();
    if (!user || !state.profile) return;
    if (!isCurrentOwnerAdmin() && !ownsTire(tireId) && state.profile.credits < tire.price) {
      showToast(`تحتاج ${tire.price.toLocaleString()} CR لشراء ${tire.nameAr}`);
      return;
    }
    const carId =
      state.draftCar.id && state.draftCar.id !== 'starter-valkyrie'
        ? state.draftCar.id
        : state.profile.activeCarId;
    const { profile, car } = await purchaseTireApi(tireId, carId);
    state.profile = profile;
    state.cars = state.cars.map((c) => (c.id === car.id ? car : c));
    state.draftCar = structuredClone(car);
    state.activeCar = structuredClone(car);
    showroom?.setCar(state.draftCar);
    showToast(`تم تركيب ${tire.nameAr}!`);
    renderUI();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'تعذّر شراء الإطار');
  }
}

async function buyUpgrade(key: keyof UpgradeLevels): Promise<void> {
  const def = UPGRADE_DEFS.find((u) => u.key === key);
  if (!def) return;
  const cur = state.draftCar.upgrades[key];
  if (cur >= 5) return;
  const cost = isCurrentOwnerAdmin() ? 0 : def.costs[cur];

  try {
    const user = await requireUserForSave();
    if (!user || !state.profile) return;
    if (!isCurrentOwnerAdmin() && state.profile.credits < cost) {
      showToast(`تحتاج ${cost.toLocaleString()} CR للترقية إلى المستوى ${cur + 1}`);
      return;
    }
    const carId =
      state.draftCar.id && state.draftCar.id !== 'starter-valkyrie'
        ? state.draftCar.id
        : state.profile.activeCarId;
    const { profile, car } = await purchaseUpgradeApi(carId, key);
    state.profile = profile;
    state.cars = state.cars.map((c) => (c.id === car.id ? car : c));
    state.draftCar = structuredClone(car);
    state.activeCar = structuredClone(car);
    showroom?.setCar(state.draftCar);
    showToast(`تم تطوير ${def.nameAr} للمستوى ${car.upgrades[key]}!`);
    renderUI();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'تعذّر التطوير');
  }
}

function startQuickAIRace(): void {
  const car = structuredClone(state.activeCar);
  const stats = computeCarStats(car);
  const aiNames = [
    'M. Rossi',
    'K. Al-Mansoor',
    'S. Tanaka',
    'L. Moreau',
    'R. Vance',
    'A. Hassan',
    'T. Novak'
  ];
  const personalities: Array<AISpec['personality']> = [
    'aggressive',
    'balanced',
    'technical',
    'defensive',
    'high_speed',
    'aggressive',
    'technical'
  ];
  const aiSpecs: AISpec[] = aiNames.map((name, i) => {
    const jitter = Math.round((Math.random() * 2 - 1) * 45);
    const pi = Math.min(999, Math.max(100, stats.pi + jitter));
    return {
      id: `ai-local-${i}`,
      displayName: name,
      pi,
      tier: createAICarForPI(pi, i + 10).tier,
      slot: i + 1,
      seed: i * 19 + 7,
      personality: personalities[i % personalities.length]
    };
  });
  const tDef = getTrackDef(state.selectedTrack);
  const baseLaps = tDef.defaultLaps ?? 1;
  const laps = baseLaps > 1 ? (state.raceDistanceMode === 'endurance' ? baseLaps + 1 : baseLaps) : 1;

  state.activeRaceSessionId = '';
  if (state.user && state.profile && car.id && car.id !== 'starter-valkyrie') {
    void startRaceSessionApi({
      trackId: state.selectedTrack,
      carId: car.id,
      isOnline: false,
      opponentsCount: aiSpecs.length
    })
      .then((sid) => {
        state.activeRaceSessionId = sid;
      })
      .catch(() => {});
  }
  launchRace({
    mode: 'race',
    trackId: state.selectedTrack,
    laps,
    playerCar: car,
    playerName: state.user?.displayName || 'أنت',
    isOnline: false,
    onlinePeers: [],
    aiSpecs,
    playerSlot: 0
  });
}

function startFreeRoamDrive(): void {
  const car = structuredClone(state.activeCar);
  state.activeRaceSessionId = '';
  launchRace({
    mode: 'freeroam',
    trackId: state.selectedTrack,
    playerCar: car,
    playerName: state.user?.displayName || 'أنت',
    isOnline: false,
    onlinePeers: [],
    aiSpecs: [],
    playerSlot: 0
  });
}

function getEffectiveDriverName(): string {
  const custom = state.driverNickname.trim();
  if (custom.length > 0) return custom;
  if (state.profile?.displayName) return state.profile.displayName;
  if (state.user?.displayName) return state.user.displayName;
  return 'سائق أبيكس';
}

function saveDriverNickname(raw: string): void {
  const clean = raw.replace(/\s+/g, ' ').slice(0, 32);
  state.driverNickname = clean;
  try {
    localStorage.setItem(DRIVER_NAME_STORAGE_KEY, clean.trim());
  } catch {
    // ignore storage errors
  }
}

function buildRoomInviteUrl(code: string): string {
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?room=${encodeURIComponent(code)}`;
}

function buildWhatsAppInviteHref(code: string): string {
  const trackName = getTrackDef(state.lobbyTrackId).nameAr;
  const carDef = getChassisDef(state.activeCar.chassis);
  const url = buildRoomInviteUrl(code);
  const text = `انضم لسباقي المباشر في APEX HORIZON\nالحلبة: ${trackName}\nسيارتي: ${carDef.brand} · ${carDef.nameAr}\nكود الغرفة: ${code}\nرابط الدخول المباشر:\n${url}`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

async function copyRoomInviteToClipboard(): Promise<void> {
  if (!state.lobbyRoomCode) return;
  const url = buildRoomInviteUrl(state.lobbyRoomCode);
  const text = `انضم لسباقي في APEX HORIZON\nكود الغرفة: ${state.lobbyRoomCode}\nالدخول المباشر: ${url}`;
  try {
    await navigator.clipboard.writeText(text);
    showToast(`تم نسخ كود الغرفة (${state.lobbyRoomCode}) ورابط الدعوة`);
  } catch {
    showToast(`كود الغرفة: ${state.lobbyRoomCode}`);
  }
}

function openOnlineHubModal(): void {
  closeSocket();
  state.lobbyOpen = true;
  state.lobbyMode = 'menu';
  state.lobbyIsPrivate = false;
  state.lobbyRoomCode = '';
  state.lobbyTrackId = state.selectedTrack;
  renderUI();
}

async function buildOnlineAuthAndCarPayload(): Promise<{
  myUid: string;
  myName: string;
  payload: Record<string, unknown>;
}> {
  const myName = getEffectiveDriverName();
  const carClone = structuredClone(state.activeCar);
  if (state.user) {
    try {
      const token = await state.user.getIdToken();
      const carId =
        state.activeCar.id && state.activeCar.id !== 'starter-valkyrie'
          ? state.activeCar.id
          : state.profile?.activeCarId || state.activeCar.id;
      return {
        myUid: state.user.uid,
        myName,
        payload: {
          idToken: token,
          driverName: myName,
          carId,
          carBuild: carClone
        }
      };
    } catch {
      // Fall back smoothly to instant guest mode if token fetch fails
    }
  }
  return {
    myUid: state.guestId,
    myName,
    payload: {
      guestId: state.guestId,
      guestName: myName,
      driverName: myName,
      carBuild: carClone
    }
  };
}

async function connectOnlineSocketAndSend(
  mode: 'public_queue' | 'private_room',
  messageBuilder: (base: Record<string, unknown>) => Record<string, unknown>
): Promise<void> {
  const { myUid, myName, payload } = await buildOnlineAuthAndCarPayload();
  const stats = computeCarStats(state.activeCar);
  state.activeOnlineUid = myUid;

  closeSocket();
  state.lobbyOpen = true;
  state.lobbyMode = mode;
  state.lobbyIsPrivate = mode === 'private_room';
  state.lobbyTrackId = state.selectedTrack;
  state.lobbyPlayers = [
    {
      uid: myUid,
      displayName: myName,
      pi: stats.pi,
      tier: stats.tier,
      chassis: state.activeCar.chassis,
      isGuest: !state.user,
      isHost: true
    }
  ];
  state.lobbyAvgPi = stats.pi;
  state.lobbyTier = stats.tier;
  state.lobbyCountdownS = 8;
  state.lobbyAiFill = 7;
  renderUI();

  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${window.location.host}/ws/race`);
  ws.onopen = () => {
    ws?.send(JSON.stringify(messageBuilder(payload)));
  };
  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (msg.type === 'LOBBY_UPDATE') {
      state.lobbyIsPrivate = Boolean(msg.isPrivate);
      state.lobbyMode = state.lobbyIsPrivate ? 'private_room' : 'public_queue';
      state.lobbyRoomCode = String(msg.roomCode || '');
      state.lobbyHostUid = String(msg.hostUid || '');
      state.lobbyAiFillEnabled = msg.aiFillEnabled !== false;
      state.lobbyTrackId = (msg.trackId || state.selectedTrack) as TrackId;
      state.lobbyPlayers = msg.players || [];
      state.lobbyAvgPi = msg.avgPi || stats.pi;
      state.lobbyTier = msg.tier || stats.tier;
      state.lobbyAiFill = msg.aiFillCount ?? 7;
      state.lobbyCountdownS = Math.max(0, Math.ceil((msg.countdownMs || 0) / 1000));
      window.clearInterval(lobbyInterval);
      if (!state.lobbyIsPrivate && state.lobbyCountdownS > 0) {
        lobbyInterval = window.setInterval(() => {
          if (state.lobbyCountdownS > 0) {
            state.lobbyCountdownS -= 1;
            renderUI();
          }
        }, 1000);
      }
      renderUI();
    } else if (msg.type === 'RACE_START') {
      window.clearInterval(lobbyInterval);
      state.lobbyOpen = false;
      state.activeRaceSessionId = String(msg.sessionId || '');
      const activeUid = state.activeOnlineUid || (state.user ? state.user.uid : state.guestId);
      const peers: OnlinePeerSpec[] = (msg.players || []).filter((p: OnlinePeerSpec) => p.uid !== activeUid);
      const mySpec = (msg.players || []).find((p: OnlinePeerSpec) => p.uid === activeUid);
      const onlineTrackId = (msg.trackId || state.selectedTrack) as TrackId;
      const onlineLaps = getTrackDef(onlineTrackId).defaultLaps ?? 1;
      launchRace({
        mode: 'race',
        trackId: onlineTrackId,
        laps: onlineLaps,
        playerCar: structuredClone(state.activeCar),
        playerName: myName,
        isOnline: true,
        startAtMs: msg.startAt,
        onlinePeers: peers,
        aiSpecs: msg.aiRacers || [],
        playerSlot: mySpec?.slot ?? 0
      });
    } else if (msg.type === 'PEER_STATE') {
      raceEngine?.applyPeerTelemetry(msg as PeerTelemetry);
    } else if (msg.type === 'PLAYER_LEFT') {
      raceEngine?.removeOnlinePeer(String(msg.uid));
    } else if (msg.type === 'ERROR') {
      showToast(String(msg.message || 'خطأ في السباق الأونلاين'));
      closeSocket();
      state.lobbyMode = 'menu';
      state.lobbyRoomCode = '';
      renderUI();
    }
  };
  ws.onerror = () => {
    showToast('تعذّر الاتصال بسيرفر السباقات الأونلاين — جرب مجدداً');
    closeSocket();
    state.lobbyMode = 'menu';
    renderUI();
  };
}

async function startOnlinePubgQueue(): Promise<void> {
  await connectOnlineSocketAndSend('public_queue', (base) => ({
    ...base,
    type: 'JOIN_QUEUE',
    trackId: state.selectedTrack
  }));
}

async function startCreatePrivateRoom(): Promise<void> {
  state.lobbyAiFillEnabled = true;
  await connectOnlineSocketAndSend('private_room', (base) => ({
    ...base,
    type: 'CREATE_PRIVATE_ROOM',
    trackId: state.selectedTrack,
    aiFillEnabled: true
  }));
}

async function joinPrivateFriendRoom(rawCode?: string): Promise<void> {
  const code = (rawCode ?? state.lobbyJoinCodeDraft).replace(/\D+/g, '').slice(0, 4);
  if (code.length !== 4) {
    showToast('أدخل كود الغرفة المكون من 4 أرقام أولاً');
    return;
  }
  state.lobbyJoinCodeDraft = code;
  await connectOnlineSocketAndSend('private_room', (base) => ({
    ...base,
    type: 'JOIN_PRIVATE_ROOM',
    roomCode: code
  }));
}

function updatePrivateRoomOptions(patch: { trackId?: TrackId; aiFillEnabled?: boolean }): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (patch.trackId) {
    state.lobbyTrackId = patch.trackId;
    state.selectedTrack = patch.trackId;
  }
  if (typeof patch.aiFillEnabled === 'boolean') {
    state.lobbyAiFillEnabled = patch.aiFillEnabled;
  }
  ws.send(
    JSON.stringify({
      type: 'SET_ROOM_OPTIONS',
      ...patch
    })
  );
}

function closeSocket(): void {
  window.clearInterval(lobbyInterval);
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }
}

function backToOnlineHubMenu(): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'LEAVE_QUEUE' }));
  }
  closeSocket();
  state.lobbyMode = 'menu';
  state.lobbyRoomCode = '';
  renderUI();
}

function cancelLobby(): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'LEAVE_QUEUE' }));
  }
  closeSocket();
  state.lobbyOpen = false;
  state.lobbyMode = 'menu';
  state.lobbyRoomCode = '';
  renderUI();
}

function forceStartLobbyNow(): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'START_NOW' }));
  }
}

function pulseTransitionCurtain(): void {
  let curtain = document.getElementById('transition-curtain');
  if (!curtain) {
    curtain = document.createElement('div');
    curtain.id = 'transition-curtain';
    curtain.className = 'transition-curtain';
    document.body.appendChild(curtain);
  }
  curtain.classList.add('show');
  window.setTimeout(() => {
    curtain?.classList.remove('show');
  }, 260);
}

function launchRace(opts: {
  mode?: DriveMode;
  trackId: TrackId;
  laps?: number;
  playerCar: CarBuild;
  playerName: string;
  isOnline: boolean;
  startAtMs?: number;
  onlinePeers: OnlinePeerSpec[];
  aiSpecs: AISpec[];
  playerSlot: number;
}): void {
  pulseTransitionCurtain();
  state.screen = 'racing';
  state.driveMode = opts.mode || 'race';
  state.drawerOpen = false;
  state.finishSummary = null;
  state.finishBreakdown = null;
  state.savedFinishResult = false;
  showroom?.setDrawerOffset(false);
  showroom?.setVisible(false);
  raceStage.style.display = 'block';
  raceEngine?.dispose();
  raceEngine = null;

  // Render HUD first, then immediately mount RaceEngine synchronously (zero 24ms touch-control gap!)
  renderUI();
  raceEngine = new RaceEngine(raceStage, labelsLayer, audio, {
    ...opts,
    mode: state.driveMode,
    timeOfDay: state.settings.timeOfDay,
    weather: state.settings.weather,
    driverSettings: state.settings,
    quality: getQualityConfig(state.qualityPreset),
    onHUD: (hud) => updateRaceHUD(hud),
    onWorldEvent: (evt) => {
      if (evt.type === 'speed_trap') {
        recordWorldEventMilestone({ speedTrapKmh: evt.value, drivenKmDelta: 0.9 });
      } else if (evt.type === 'drift_zone') {
        recordWorldEventMilestone({ driftZonePts: evt.value, drivenKmDelta: 0.4 });
      } else if (evt.type === 'clean_sector') {
        recordWorldEventMilestone({ cleanSector: true, drivenKmDelta: evt.drivenKmDelta ?? 0.45 });
      } else if (evt.type === 'perfect_launch') {
        recordWorldEventMilestone({ perfectLaunch: true });
      }
    },
    onFinish: (summary) => {
      recordWorldEventMilestone({
        cleanRace: summary.cleanRace,
        collisionsDelta: summary.collisionsCount,
        drivenKmDelta: 9.8
      });
      state.finishSummary = summary;
      renderUI();
      if (state.user && state.activeRaceSessionId) {
        void saveRaceOutcome(summary);
      }
    },
    onSendTelemetry: (tel) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'TELEMETRY', ...tel }));
      }
    }
  });
}

async function saveRaceOutcome(summary: RaceFinishSummary): Promise<void> {
  if (state.savedFinishResult) return;
  const user = await requireUserForSave();
  if (!user || !state.profile) return;
  if (!state.activeRaceSessionId) {
    showToast('سجّل الدخول قبل بدء السباق لتسجيل نتيجتك في لوحة المتصدرين!');
    return;
  }
  try {
    const out = await finishRaceSessionApi({
      sessionId: state.activeRaceSessionId,
      finishTimeMs: summary.finishTimeMs,
      position: summary.position,
      skillScore: summary.skillScore,
      maxMultiplier: summary.maxMultiplier
    });
    state.profile = out.profile;
    state.finishBreakdown = out.rewardBreakdown ?? null;
    state.savedFinishResult = true;
    showToast(`+${out.creditsEarned.toLocaleString()} CR تم حفظ نتيجتك ومكافآتك!`);
    renderUI();
  } catch (err) {
    console.error(err);
    showToast(err instanceof Error ? err.message : 'تعذّر حفظ المكافأة');
  }
}

function exitRaceToHub(): void {
  pulseTransitionCurtain();
  closeSocket();
  raceEngine?.dispose();
  raceEngine = null;
  raceStage.style.display = 'none';
  showroom?.setVisible(true);
  showroom?.setDrawerOffset(false);
  showroom?.setTimeOfDay(state.settings.timeOfDay);
  showroom?.setWeather(state.settings.weather);
  showroom?.setCar(state.activeCar);
  state.screen = 'hub';
  state.finishSummary = null;
  state.finishBreakdown = null;
  renderUI();
}

function updateRaceHUD(hud: RaceHUDState): void {
  const elPos = document.getElementById('hud-pos');
  if (!elPos) return;
  if (hud.mode === 'freeroam') {
    elPos.textContent = hud.driftZoneActive
      ? `${hud.driftZoneScore.toLocaleString()} PTS`
      : hud.lastSpeedTrapKmh > 0
      ? `${hud.lastSpeedTrapKmh} KM/H`
      : 'FREE';
  } else {
    elPos.textContent = `P${hud.position} / ${hud.totalRacers}`;
  }
  const elDist = document.getElementById('hud-dist');
  if (elDist) {
    elDist.textContent =
      hud.distanceLeftM > 999 ? `${(hud.distanceLeftM / 1000).toFixed(2)} KM` : `${hud.distanceLeftM} M`;
  }
  const elLap = document.getElementById('hud-lap');
  if (elLap) {
    elLap.textContent =
      hud.mode === 'freeroam'
        ? 'جولة مفتوحة · 4 حارات'
        : hud.totalLaps > 1
        ? `اللفة ${hud.currentLap} / ${hud.totalLaps}`
        : 'سباق الجائزة الكبرى · 4 حارات';
  }
  const elSpeed = document.getElementById('hud-speed');
  if (elSpeed) elSpeed.textContent = String(hud.speedKmh);
  const elGear = document.getElementById('hud-gear');
  if (elGear) {
    elGear.textContent = hud.gearLabel === 'R' || hud.gearLabel === 'N' ? hud.gearLabel : `G${hud.gearLabel}`;
  }
  const rpmPct = Math.max(4, Math.min(100, hud.rpmNorm * 100));
  const elRpm = document.getElementById('hud-rpm');
  if (elRpm) elRpm.style.width = `${rpmPct}%`;
  const elRpmArc = document.getElementById('hud-rpm-arc');
  if (elRpmArc) {
    const arcLen = 198;
    const offset = arcLen * (1 - Math.max(0.03, Math.min(1, hud.rpmNorm)));
    elRpmArc.setAttribute('stroke-dashoffset', offset.toFixed(1));
    elRpmArc.setAttribute(
      'stroke',
      hud.rpmNorm > 0.88 ? '#ef4444' : hud.rpmNorm > 0.68 ? '#f97316' : '#e8c686'
    );
  }
  const elNitro = document.getElementById('hud-nitro');
  if (elNitro) elNitro.style.width = `${Math.max(0, Math.min(100, hud.nitroPct))}%`;
  const elProg = document.getElementById('hud-prog');
  if (elProg) elProg.style.width = `${hud.progressPct}%`;
  const elTime = document.getElementById('hud-time');
  if (elTime) elTime.textContent = formatMs(hud.elapsedMs);

  const elAbs = document.getElementById('hud-abs');
  if (elAbs) elAbs.classList.toggle('active', hud.absActive);
  const elTcs = document.getElementById('hud-tcs');
  if (elTcs) elTcs.classList.toggle('active', hud.tcsActive);
  const elEsc = document.getElementById('hud-esc');
  if (elEsc) elEsc.classList.toggle('active', hud.escActive);

  const elWheelRing = document.getElementById('touch-wheel-ring');
  if (elWheelRing) {
    elWheelRing.style.transform = `rotate(${hud.virtualWheelDeg.toFixed(1)}deg)`;
  }

  const elSurf = document.getElementById('hud-surface');
  if (elSurf) {
    elSurf.textContent = hud.isDrifting
      ? `DRIFT ${hud.driftAngleDeg}°`
      : hud.inTunnel
      ? 'نفق جبلي مضاء'
      : SURFACE_LABELS[hud.surface] || 'أسفلت جاف';
  }
  const elCamBtn = document.getElementById('btn-cam');
  if (elCamBtn) {
    elCamBtn.innerHTML = `${uiIcon('camera', 14)}<span class="nav-lbl-full">${CAMERA_MODE_LABELS[hud.cameraMode]} (C)</span>`;
  }
  const elFeelBtn = document.getElementById('btn-drift-mode');
  if (elFeelBtn) {
    elFeelBtn.innerHTML = `${uiIcon('sliders', 13)} <span>${FEEL_PROFILE_BADGE_AR[hud.feelProfile] || 'SPORT (M)'}</span>`;
    elFeelBtn.className = `btn btn-feel-mode ${hud.feelProfile} btn-sm`;
  }
  const elFps = document.getElementById('hud-fps');
  if (elFps) {
    elFps.textContent = `${hud.perf.fps} FPS · ${hud.perf.drawCalls} DC`;
  }
  document.querySelectorAll<HTMLElement>('[data-tod]').forEach((el) => {
    el.classList.toggle('active', el.dataset.tod === hud.timeOfDay);
  });
  document.querySelectorAll<HTMLElement>('[data-weather]').forEach((el) => {
    el.classList.toggle('active', el.dataset.weather === hud.weather);
  });

  const elWorldEvt = document.getElementById('hud-world-event');
  if (elWorldEvt) {
    elWorldEvt.style.opacity = hud.worldEventActive ? '1' : '0';
    if (hud.worldEventActive) elWorldEvt.textContent = hud.worldEventBanner;
  }

  const elSkillBox = document.getElementById('hud-skill');
  if (elSkillBox) {
    elSkillBox.style.opacity = hud.skillActive ? '1' : '0';
    const sc = document.getElementById('hud-skill-score');
    const lb = document.getElementById('hud-skill-label');
    if (sc) sc.textContent = `${hud.skillScore.toLocaleString()} x${hud.skillMult.toFixed(1)}`;
    if (lb) lb.textContent = hud.skillLabel || (hud.isAirborne ? 'AIR TIME' : hud.isDrafting ? 'DRAFTING' : '');
  }

  // F1/GT 5-Light Start Gantry + Interactive Launch Control RPM Sweet Spot
  const elCount = document.getElementById('hud-countdown');
  if (elCount) {
    if (hud.phase === 'countdown') {
      elCount.style.display = 'flex';
      for (let i = 1; i <= 5; i++) {
        const bulb = document.getElementById(`start-light-${i}`);
        if (bulb) {
          bulb.classList.toggle('red', hud.lightsLit >= i && hud.lightsLit <= 5);
          bulb.classList.toggle('green', hud.lightsLit >= 6);
        }
      }
      const needle = document.getElementById('launch-rpm-needle');
      if (needle) needle.style.width = `${Math.max(4, Math.min(100, hud.launchRpmNorm * 100))}%`;
      const hint = document.getElementById('launch-rpm-title');
      if (hint) {
        hint.textContent = hud.launchOverRev
          ? 'RPM مرتفع جداً — خفّف البنزين قليلاً'
          : hud.launchInSweetSpot
          ? 'نطاق مثالي — ثبّت الـ RPM داخل المنطقة الخضراء'
          : 'اضغط بنزين (W) وثبّت الـ RPM في المنطقة الخضراء للانطلاق المثالي';
      }
    } else {
      elCount.style.display = 'none';
    }
  }

  const elLaunchBanner = document.getElementById('hud-launch-banner');
  if (elLaunchBanner) {
    if (hud.launchBannerActive) {
      elLaunchBanner.style.opacity = '1';
      elLaunchBanner.className = `launch-banner ${hud.launchResult === 'wheelspin' ? 'wheelspin' : hud.launchResult === 'bog' ? 'bog' : ''}`;
      elLaunchBanner.textContent =
        hud.launchResult === 'perfect'
          ? 'انطلاقة مثالية — PERFECT LAUNCH'
          : hud.launchResult === 'wheelspin'
          ? 'انزلاق انطلاق — WHEELSPIN'
          : 'انطلاقة هادئة — ارفع الـ RPM المرة القادمة';
    } else {
      elLaunchBanner.style.opacity = '0';
    }
  }
}

function renderQualitySwitcher(): string {
  const presets: QualityPreset[] = ['low', 'medium', 'high', 'ultra'];
  return `
    <div class="seg-control" title="إعدادات الجرافيك والأداء (Low / Medium / High / Ultra)">
      ${presets
        .map(
          (p) =>
            `<button class="seg-btn ${state.qualityPreset === p ? 'active' : ''}" data-quality="${p}">${QUALITY_PRESETS[p].labelAr}</button>`
        )
        .join('')}
    </div>
  `;
}

function renderTimeOfDaySwitcher(): string {
  return `
    <div class="seg-control" title="وقت اليوم والإضاءة الجوية">
      ${TIME_OF_DAY_OPTIONS.map(
        (t) =>
          `<button class="seg-btn ${state.settings.timeOfDay === t.id ? 'active' : ''}" data-tod="${t.id}">${uiIcon(t.icon, 13)} <span>${t.labelAr}</span></button>`
      ).join('')}
    </div>
  `;
}

function renderWeatherSwitcher(): string {
  return `
    <div class="seg-control" title="حالة الطقس وانعكاس الأسفلت المبلل">
      ${WEATHER_OPTIONS.map(
        (w) =>
          `<button class="seg-btn ${state.settings.weather === w.id ? 'active' : ''}" data-weather="${w.id}">${uiIcon(w.icon, 13)} <span>${w.labelAr}</span></button>`
      ).join('')}
    </div>
  `;
}

function renderDrawerContent(): string {
  const car = state.draftCar;
  const stats = computeCarStats(car);
  if (state.drawerTab === 'builder') {
    const bumper = car.bodyConfig.bumperStyle || 'sport';
    const exhaust = car.bodyConfig.exhaustStyle || 'dual';
    const tint = car.bodyConfig.windowTint || 'smoked';
    const hl = car.bodyConfig.headlightTint || 'xenon';
    const cal = car.bodyConfig.caliperColor || '#ef4444';

    return `
      <div>
        <div class="section-label">اسم السيارة</div>
        <input id="car-name-input" class="input-text" maxlength="48" value="${car.name.replace(/"/g, '&quot;')}" />
      </div>

      <div>
        <div class="section-label">الشاسيه والماركات (${CHASSIS_LIST.length} سيارة)</div>
        <div class="chip-grid">
          ${CHASSIS_LIST.map((ch) => {
            const owned = ownsPart(`chassis:${ch.id}`, ch.price);
            return `
              <button class="chip ${car.chassis === ch.id ? 'active' : ''}" data-chassis="${ch.id}" data-price="${ch.price}">
                <span><strong class="ltr" style="color:var(--lux-champagne); font-size:10px;">${ch.brand}</strong> ${ch.nameAr}</span>
                <small>${ch.categoryAr} · ${ch.drivetrain} · ${owned ? 'متاح' : `${ch.price.toLocaleString()} CR`}</small>
              </button>
            `;
          }).join('')}
        </div>
      </div>

      <div>
        <div class="section-label">لون الطلاء الأساسي</div>
        <div class="swatch-row">
          ${PAINT_SWATCHES.map((hex) => {
            const label = COLOR_NAMES_AR[hex] || hex;
            return `<button class="swatch ${car.bodyConfig.paintColor === hex ? 'active' : ''}" style="background:${hex}" data-paint="${hex}" title="${label}" aria-label="${label}"></button>`;
          }).join('')}
        </div>
      </div>

      <div>
        <div class="section-label">اللون الرياضي الثانوي (Accent)</div>
        <div class="swatch-row">
          ${ACCENT_SWATCHES.map((hex) => {
            const label = COLOR_NAMES_AR[hex] || hex;
            return `<button class="swatch ${car.bodyConfig.accentColor === hex ? 'active' : ''}" style="background:${hex}" data-accent="${hex}" title="${label}" aria-label="${label}"></button>`;
          }).join('')}
        </div>
      </div>

      <div>
        <div class="section-label">خامة الطلاء والخطوط (Livery)</div>
        <div class="chip-grid">
          ${FINISH_OPTIONS.map((f) => {
            const owned = ownsPart(`finish:${f.id}`, f.price);
            return `<button class="chip ${car.bodyConfig.finish === f.id ? 'active' : ''}" data-finish="${f.id}" data-price="${f.price}"><span>${f.nameAr}</span><small>${owned ? 'متاح' : `${f.price.toLocaleString()} CR`}</small></button>`;
          }).join('')}
        </div>
        <div class="chip-grid" style="margin-top:6px;">
          ${LIVERY_OPTIONS.map((l) => `<button class="chip ${car.bodyConfig.livery === l.id ? 'active' : ''}" data-livery="${l.id}"><span>${l.nameAr}</span></button>`).join('')}
        </div>
      </div>

      <div>
        <div class="section-label">الصدامات والعادم (Bumpers & Exhaust)</div>
        <div class="chip-grid-3">
          ${BUMPER_OPTIONS.map((b) => `<button class="chip ${bumper === b.id ? 'active' : ''}" data-bumper="${b.id}"><span>${b.nameAr}</span></button>`).join('')}
        </div>
        <div class="chip-grid-3" style="margin-top:5px;">
          ${EXHAUST_OPTIONS.map((e) => `<button class="chip ${exhaust === e.id ? 'active' : ''}" data-exhaust="${e.id}"><span>${e.nameAr}</span></button>`).join('')}
        </div>
      </div>

      <div>
        <div class="section-label">الجناح الخلفي والمشتتات الهوائية</div>
        <div class="chip-grid">
          ${SPOILER_OPTIONS.map((s) => {
            const owned = ownsPart(`spoiler:${s.id}`, s.price);
            return `<button class="chip ${car.bodyConfig.spoiler === s.id ? 'active' : ''}" data-spoiler="${s.id}" data-price="${s.price}"><span>${s.nameAr}</span><small>${owned ? `أيرو +${s.aeroBonus}` : `${s.price.toLocaleString()} CR`}</small></button>`;
          }).join('')}
        </div>
        <div class="chip-grid" style="margin-top:5px;">
          ${SPLITTER_OPTIONS.map((s) => {
            const owned = ownsPart(`splitter:${s.id}`, s.price);
            return `<button class="chip ${car.bodyConfig.frontSplitter === s.id ? 'active' : ''}" data-splitter="${s.id}" data-price="${s.price}"><span>${s.nameAr}</span><small>${owned ? `أمامي +${s.aeroBonus}` : `${s.price.toLocaleString()} CR`}</small></button>`;
          }).join('')}
        </div>
        <div class="chip-grid" style="margin-top:5px;">
          ${DIFFUSER_OPTIONS.map((d) => {
            const owned = ownsPart(`diffuser:${d.id}`, d.price);
            return `<button class="chip ${car.bodyConfig.diffuser === d.id ? 'active' : ''}" data-diffuser="${d.id}" data-price="${d.price}"><span>${d.nameAr}</span><small>${owned ? `خلفي +${d.aeroBonus}` : `${d.price.toLocaleString()} CR`}</small></button>`;
          }).join('')}
        </div>
      </div>

      <div>
        <div class="section-label">الزجاج، المصابيح، وفرامل Calipers</div>
        <div class="chip-grid-3">
          ${WINDOW_TINT_OPTIONS.map((w) => `<button class="chip ${tint === w.id ? 'active' : ''}" data-tint="${w.id}"><span>${w.nameAr}</span></button>`).join('')}
        </div>
        <div class="chip-grid-3" style="margin-top:5px;">
          ${HEADLIGHT_TINT_OPTIONS.map((h) => `<button class="chip ${hl === h.id ? 'active' : ''}" data-headlight="${h.id}"><span>${h.nameAr}</span></button>`).join('')}
        </div>
        <div class="swatch-row" style="margin-top:7px;">
          ${CALIPER_SWATCHES.map((hex) => {
            const label = `فك فرامل — ${COLOR_NAMES_AR[hex] || hex}`;
            return `<button class="swatch ${cal === hex ? 'active' : ''}" style="background:${hex}" data-caliper="${hex}" title="${label}" aria-label="${label}"></button>`;
          }).join('')}
        </div>
      </div>

      <div>
        <div class="section-label">ارتفاع التعليق وعرض الهيكل</div>
        <div class="chip-grid-3">
          ${['منخفض', 'متوسط', 'مرتفع'].map((t, i) => `<button class="chip ${car.bodyConfig.rideHeight === i ? 'active' : ''}" data-ride="${i}"><span>${t}</span></button>`).join('')}
        </div>
        <div class="chip-grid-3" style="margin-top:5px;">
          ${['رياضي', 'عريض', 'سوبر عريض'].map((t, i) => `<button class="chip ${car.bodyConfig.bodyWidth === i ? 'active' : ''}" data-width="${i}"><span>${t}</span></button>`).join('')}
        </div>
      </div>

      <div>
        <div class="section-label">سياراتك في الجراج (${state.cars.length})</div>
        <div style="display:flex; flex-direction:column; gap:6px;">
          ${state.cars
            .map(
              (c) => `
            <button class="chip ${c.id === car.id ? 'active' : ''}" data-select-car="${c.id}" style="flex-direction:row; justify-content:space-between; align-items:center;">
              <span>${c.name}</span>
              <span class="ltr" style="color:${getTierColor(c.tier)}">${c.tier} ${c.pi}</span>
            </button>
          `
            )
            .join('')}
          <button id="btn-new-car" class="btn btn-ghost btn-sm">+ صمم سيارة جديدة من الصفر</button>
        </div>
      </div>
    `;
  }

  if (state.drawerTab === 'tires') {
    return `
      <div class="section-label">متجر الإطارات — كل نوع يغيّر الثبات والدريفت والـ PI ونقش الإطار فعلياً</div>
      ${TIRES_LIST.map((t) => {
        const owned = ownsTire(t.id);
        const equipped = car.tireId === t.id;
        return `
          <div class="upgrade-item" style="border-color:${equipped ? 'var(--accent-orange)' : 'var(--border-soft)'}">
            <div class="upgrade-top">
              <div>
                <strong>${t.nameAr}</strong>
                <div style="font-size:11px; color:var(--text-dim);">${t.descAr}</div>
              </div>
              <span class="ltr" style="color:${t.stripeColor}; font-weight:700;">+${t.piBonus} PI</span>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:11px; color:#cbd5e1;">
              <span>ثبات: ${Math.round(t.gripMult * 100)}%</span>
              <span>تحكم دريفت: ${Math.round(t.driftControl * 100)}%</span>
              <span>انطلاقة: ${Math.round(t.launchTraction * 100)}%</span>
            </div>
            <button class="btn btn-sm ${equipped ? 'btn-ghost' : 'btn-primary'}" data-tire="${t.id}">
              ${equipped ? 'مُركَّب حالياً' : owned ? 'تركيب الإطار' : `شراء بـ ${t.price.toLocaleString()} CR`}
            </button>
          </div>
        `;
      }).join('')}

      <div class="section-label" style="margin-top:6px;">تصميم الجنوط</div>
      <div class="chip-grid">
        ${RIM_OPTIONS.map((r) => {
          const owned = ownsPart(`rim:${r.id}`, r.price);
          return `<button class="chip ${car.bodyConfig.rimStyle === r.id ? 'active' : ''}" data-rim="${r.id}" data-price="${r.price}"><span>${r.nameAr}</span><small>${owned ? 'متاح' : `${r.price.toLocaleString()} CR`}</small></button>`;
        }).join('')}
      </div>
    `;
  }

  if (state.drawerTab === 'upgrades') {
    const hp = getVehicleHandlingProfile(car.chassis);
    const ap = getEngineAudioProfileForChassis(car.chassis);
    const frontPct = Math.round(hp.frontWeightFrac * 100);
    return `
      <div>
        <div class="section-label">نمط استجابة القيادة (Physics Core موحّد — لا يغيّر السرعة أو القوة)</div>
        ${renderFeelProfileSelectorHtml()}
      </div>

      <div class="upgrade-item" style="border-color:rgba(232,198,134,0.35); background:rgba(15,23,42,0.72);">
        <div class="upgrade-top">
          <strong>البصمة الميكانيكية والصوتية للسيارة</strong>
          <span class="ltr" style="color:var(--lux-champagne); font-weight:700;">${hp.drivetrain} · ${hp.massKg} KG</span>
        </div>
        <div style="font-size:11px; color:#cbd5e1; line-height:1.55;">
          <div>${uiIcon('soundOn', 13)} ${ap.labelAr} (<span class="ltr">${ap.idleRpm}–${ap.redlineRpm} RPM · ${hp.gearboxType.toUpperCase()}</span>)</div>
          <div class="ltr" style="font-size:10.5px; color:var(--text-dim);">Weight F/R ${frontPct}/${100 - frontPct}% · Tires ${hp.frontTireWidthMm}/${hp.rearTireWidthMm}mm · Steering ${hp.steeringRatio}:1 · Diff ${hp.diffType}</div>
        </div>
      </div>

      ${
        isCurrentOwnerAdmin()
          ? `
        <div class="upgrade-item" style="border-color:rgba(250,204,21,0.55); background:linear-gradient(135deg, rgba(250,204,21,0.16), rgba(15,23,42,0.85));">
          <div class="upgrade-top">
            <strong>${uiIcon('crown', 14)} ترقية إدارية فورية (Owner Admin)</strong>
            <span class="ltr" style="color:#fde68a; font-weight:800;">0 CR</span>
          </div>
          <div style="display:flex; gap:6px; margin-top:4px;">
            <button id="btn-drawer-admin-max" class="btn btn-primary btn-sm" style="flex:1;">${uiIcon('bolt', 13)} ترقية كاملة MAX (Lv.5)</button>
            <button id="btn-drawer-admin-stock" class="btn btn-ghost btn-sm" style="flex:0.8;">${uiIcon('wrench', 13)} ضبط المصنع</button>
          </div>
        </div>
      `
          : ''
      }

      <div class="section-label">تطوير الأداء — تصنيف سيارتك الحالي: <span class="ltr" style="color:${getTierColor(stats.tier)}">${stats.tier} ${stats.pi}</span></div>
      ${UPGRADE_DEFS.map((u) => {
        const lvl = car.upgrades[u.key];
        const nextCost = isCurrentOwnerAdmin() ? 0 : lvl < 5 ? u.costs[lvl] : 0;
        return `
          <div class="upgrade-item">
            <div class="upgrade-top">
              <div>
                <strong>${u.nameAr}</strong>
                <div style="font-size:11px; color:var(--text-dim);">${u.descAr}</div>
              </div>
              <span class="ltr">LV ${lvl}/5</span>
            </div>
            <div class="pips">
              ${[0, 1, 2, 3, 4].map((i) => `<span class="pip ${i < lvl ? 'on' : ''}"></span>`).join('')}
            </div>
            <button class="btn btn-sm ${lvl >= 5 ? 'btn-ghost' : 'btn-primary'}" ${lvl >= 5 ? 'disabled' : ''} data-upgrade="${u.key}">
              ${lvl >= 5 ? 'أقصى مستوى MAX' : isCurrentOwnerAdmin() ? `${uiIcon('crown', 13)} تطوير مجاني (0 CR)` : `تطوير (${nextCost.toLocaleString()} CR)`}
            </button>
          </div>
        `;
      }).join('')}
    `;
  }

  if (state.drawerTab === 'driver') {
    const snap = computeDriverSnapshot(state.profile);
    const skillItems: Array<{ label: string; val: number }> = [
      { label: 'التحكم والثبات', val: snap.skills.control },
      { label: 'المنعطفات', val: snap.skills.cornering },
      { label: 'الفرملة الدقيقة', val: snap.skills.braking },
      { label: 'الانزلاق (Drift)', val: snap.skills.drifting },
      { label: 'القيادة النظيفة', val: snap.skills.consistency },
      { label: 'الاستراتيجية والانطلاق', val: snap.skills.strategy }
    ];
    return `
      <div class="driver-license-card">
        <div class="license-head">
          <div>
            <div style="font-size:15px; font-weight:800;">${state.user?.displayName || 'سائق APEX HORIZON'}</div>
            <div style="font-size:11px; color:var(--text-dim);">المستوى ${state.profile?.level ?? 1} · ${state.profile?.racesCompleted ?? 0} سباق · ${state.profile?.wins ?? 0} فوز</div>
          </div>
          <span class="license-badge" style="background:${snap.license.color};">${snap.license.badge}</span>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; font-size:12px;">
          <strong style="color:${snap.license.color};">${snap.license.nameAr}</strong>
          <span style="color:#86efac;">السمعة: ${snap.reputation}/100</span>
        </div>
        <div style="font-size:11px; color:var(--text-dim);">${snap.reputationLabelAr}</div>
        ${
          snap.nextLicense
            ? `<div style="font-size:11px; color:#93c5fd; border-top:1px solid var(--border-soft); padding-top:6px;">
                الرخصة التالية (${snap.nextLicense.nameAr}): ${snap.nextLicense.reqAr}
              </div>`
            : `<div style="font-size:11px; color:#facc15;">${uiIcon('trophy', 13)} وصلت لأعلى رخصة قيادة في APEX HORIZON</div>`
        }
      </div>

      <div>
        <div class="section-label">مهارات السائق (تتطور بأدائك الفعلي فقط)</div>
        ${skillItems
          .map(
            (sk) =>
              `<div class="stat-row"><span>${sk.label}</span><div class="stat-bar"><div class="stat-fill" style="width:${sk.val}%"></div></div><span class="ltr">${sk.val}</span></div>`
          )
          .join('')}
      </div>

      <div>
        <div class="section-label">الأرقام المسجلة في العالم المفتوح</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px;">
          <div class="upgrade-item"><small>أعلى رادار سرعة</small><strong class="ltr" style="color:#38bdf8;">${snap.telemetry.bestSpeedTrapKmh} KM/H</strong></div>
          <div class="upgrade-item"><small>أعلى منطقة انزلاق</small><strong class="ltr" style="color:var(--accent-gold);">${snap.telemetry.bestDriftZonePts.toLocaleString()} PTS</strong></div>
        </div>
      </div>

      <div>
        <div class="section-label">التحديات اليومية (${snap.challenges.filter((c) => c.completed).length}/3)</div>
        <div style="display:flex; flex-direction:column; gap:7px;">
          ${snap.challenges
            .map((ch) => {
              const pct = Math.min(100, Math.round((ch.progress / Math.max(1, ch.target)) * 100));
              return `
                <div class="challenge-item ${ch.completed ? 'done' : ''}">
                  <div class="challenge-top">
                    <span>${ch.completed ? uiIcon('check', 13) : uiIcon('flag', 13)} ${ch.titleAr}</span>
                    <span class="ltr" style="color:${ch.completed ? '#86efac' : '#cbd5e1'};">${ch.progress}/${ch.target} ${ch.unitAr}</span>
                  </div>
                  <div style="font-size:11px; color:var(--text-dim);">${ch.descAr}</div>
                  <div class="stat-bar"><div class="stat-fill" style="width:${pct}%"></div></div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  if (state.drawerTab === 'settings') {
    const s = state.settings;
    return `
      <div>
        <div class="section-label">نمط إحساس القيادة (Simcade Driving Feel — Physics Core واحد)</div>
        ${renderFeelProfileSelectorHtml()}
      </div>

      <div>
        <div class="section-label">مساعدات القيادة والأنظمة الهندسية (Driving Assists)</div>
        <div style="display:flex; flex-direction:column; gap:7px;">
          <div class="setting-row">
            <div><strong>مانع انغلاق الفرامل (ABS)</strong><div style="font-size:10px; color:var(--text-dim);">يمنع قفل العجلات ويحافظ على قدرة التوجيه أثناء الفرملة الطارئة</div></div>
            <button class="toggle-pill ${s.abs ? 'on' : ''}" id="toggle-abs">${s.abs ? 'مُفعّل ON' : 'مُغلق OFF'}</button>
          </div>
          <div class="setting-row">
            <div><strong>التحكم في الجر (TCS)</strong><div style="font-size:10px; color:var(--text-dim);">يضبط عزم العجلات تدريجياً عبر دائرة الاحتكاك دون قفل اصطناعي</div></div>
            <button class="toggle-pill ${s.tcs ? 'on' : ''}" id="toggle-tcs">${s.tcs ? 'مُفعّل ON' : 'مُغلق OFF'}</button>
          </div>
          <div class="setting-row">
            <div><strong>الثبات الإلكتروني التدريجي (ESC)</strong><div style="font-size:10px; color:var(--text-dim);">فرملة تفاضلية للعجلة الأمامية الخارجية عند تجاوز حدود الانحراف</div></div>
            <button class="toggle-pill ${s.esc ? 'on' : ''}" id="toggle-esc">${s.esc ? 'مُفعّل ON' : 'مُغلق OFF'}</button>
          </div>
          <div class="setting-row">
            <div><strong>مساندة محاذاة الكاستر (Steering Assist)</strong><div style="font-size:10px; color:var(--text-dim);">يساعد العجلات الأمامية على المحاذاة الطبيعية عند التصحيح العكسي</div></div>
            <button class="toggle-pill ${s.steerAssist ? 'on' : ''}" id="toggle-steer-assist">${s.steerAssist ? 'مُفعّل ON' : 'مُغلق OFF'}</button>
          </div>
          <div class="setting-row">
            <div><strong>ناقل الحركة (Auto / Manual Q·E)</strong><div style="font-size:10px; color:var(--text-dim);">تبديل تلقائي ذكي أو يدوي عبر Q / E وأزرار اللمس</div></div>
            <button class="toggle-pill ${s.autoTransmission ? 'on' : ''}" id="toggle-auto-trans">${s.autoTransmission ? 'أوتوماتيك AUTO' : 'يدوي MANUAL'}</button>
          </div>
          <div class="setting-row">
            <div><strong>خط المسار والفرملة الديناميكي (Driving Line · L)</strong><div style="font-size:10px; color:var(--text-dim);">يعرض نقاط التسارع (أخضر) والفرملة الفيزيائية (أحمر) على الطريق</div></div>
            <button class="toggle-pill ${s.drivingLine ? 'on' : ''}" id="toggle-driving-line">${s.drivingLine ? 'مُفعّل ON' : 'مُغلق OFF'}</button>
          </div>
          <div class="setting-row">
            <div><strong>لوحة القياسات الهندسية الحية (Debug Telemetry · T)</strong><div style="font-size:10px; color:var(--text-dim);">تعرض زاوية العجلات، Yaw Rate، الانزلاق، الحمل، ورسوم Oscilloscope</div></div>
            <button class="toggle-pill ${s.debugTelemetry ? 'on' : ''}" id="toggle-telemetry">${s.debugTelemetry ? 'ظاهر ON' : 'مخفي OFF'}</button>
          </div>
        </div>
      </div>

      <div>
        <div class="section-label">نظام الإدخال ومعايرة التحكم (Mobile & PC / Controller Input)</div>
        <div style="display:flex; flex-direction:column; gap:7px;">
          <div class="setting-row">
            <span>نمط توجيه الموبايل</span>
            <div class="quality-seg">
              <button class="seg-btn ${s.mobileSteerMode === 'buttons' ? 'active' : ''}" data-mobile-steer="buttons">أزرار</button>
              <button class="seg-btn ${s.mobileSteerMode === 'wheel' ? 'active' : ''}" data-mobile-steer="wheel">دركسيون</button>
              <button class="seg-btn ${s.mobileSteerMode === 'tilt' ? 'active' : ''}" data-mobile-steer="tilt">إمالة</button>
            </div>
          </div>
          <div class="setting-slider-row">
            <div style="display:flex; justify-content:space-between;">
              <strong>حساسية التوجيه (Steering Sensitivity)</strong>
              <span class="ltr" id="val-steer-sens">${s.steerSensitivity.toFixed(2)}x</span>
            </div>
            <input id="slider-steer" type="range" min="0.6" max="1.5" step="0.05" value="${s.steerSensitivity}" />
          </div>
          <div class="setting-slider-row">
            <div style="display:flex; justify-content:space-between;">
              <strong>سرعة استجابة العجلات (Steering Response)</strong>
              <span class="ltr" id="val-steer-resp">${s.steerResponse.toFixed(2)}x</span>
            </div>
            <input id="slider-steer-response" type="range" min="0.6" max="1.5" step="0.05" value="${s.steerResponse}" />
          </div>
          <div class="setting-slider-row">
            <div style="display:flex; justify-content:space-between;">
              <strong>المنطقة الميتة للذراع/الدركسيون (Controller Deadzone)</strong>
              <span class="ltr" id="val-ctrl-dz">${Math.round(s.controllerDeadzone * 100)}%</span>
            </div>
            <input id="slider-deadzone" type="range" min="0.02" max="0.25" step="0.01" value="${s.controllerDeadzone}" />
          </div>
          <div class="setting-slider-row">
            <div style="display:flex; justify-content:space-between;">
              <strong>حساسية البنزين والفرملة (Throttle / Brake)</strong>
              <span class="ltr" id="val-pedal-sens">${s.throttleSensitivity.toFixed(2)}x / ${s.brakeSensitivity.toFixed(2)}x</span>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px;">
              <input id="slider-throttle" type="range" min="0.6" max="1.5" step="0.05" value="${s.throttleSensitivity}" aria-label="Throttle Sensitivity" />
              <input id="slider-brake" type="range" min="0.6" max="1.5" step="0.05" value="${s.brakeSensitivity}" aria-label="Brake Sensitivity" />
            </div>
          </div>
        </div>
      </div>

      <div>
        <div class="section-label">مازج الصوت المستقل لـ 6 قنوات (6-Bus Audio Mixer)</div>
        <div style="display:flex; flex-direction:column; gap:7px;">
          <div class="setting-slider-row">
            <div style="display:flex; justify-content:space-between;"><span>الصوت الرئيسي (Master)</span><span class="ltr" data-vol-label="master">${Math.round(s.volumes.master * 100)}%</span></div>
            <input data-vol="master" type="range" min="0" max="1" step="0.05" value="${s.volumes.master}" />
          </div>
          <div class="setting-slider-row">
            <div style="display:flex; justify-content:space-between;"><span>المحرك والعادم والتيربو (Engine)</span><span class="ltr" data-vol-label="engine">${Math.round(s.volumes.engine * 100)}%</span></div>
            <input data-vol="engine" type="range" min="0" max="1" step="0.05" value="${s.volumes.engine}" />
          </div>
          <div class="setting-slider-row">
            <div style="display:flex; justify-content:space-between;"><span>ناقل الحركة وتروس التعشيق (Transmission)</span><span class="ltr" data-vol-label="transmission">${Math.round(s.volumes.transmission * 100)}%</span></div>
            <input data-vol="transmission" type="range" min="0" max="1" step="0.05" value="${s.volumes.transmission}" />
          </div>
          <div class="setting-slider-row">
            <div style="display:flex; justify-content:space-between;"><span>احتكاك الإطارات والأسطح (Tires)</span><span class="ltr" data-vol-label="tires">${Math.round(s.volumes.tires * 100)}%</span></div>
            <input data-vol="tires" type="range" min="0" max="1" step="0.05" value="${s.volumes.tires}" />
          </div>
          <div class="setting-slider-row">
            <div style="display:flex; justify-content:space-between;"><span>البيئة والرياح والنفق (Environment)</span><span class="ltr" data-vol-label="environment">${Math.round(s.volumes.environment * 100)}%</span></div>
            <input data-vol="environment" type="range" min="0" max="1" step="0.05" value="${s.volumes.environment}" />
          </div>
          <div class="setting-slider-row">
            <div style="display:flex; justify-content:space-between;"><span>أصوات الواجهة والعد التنازلي (UI)</span><span class="ltr" data-vol-label="ui">${Math.round(s.volumes.ui * 100)}%</span></div>
            <input data-vol="ui" type="range" min="0" max="1" step="0.05" value="${s.volumes.ui}" />
          </div>
        </div>
      </div>

      <div>
        <div class="section-label">الجرافيك والإضاءة الجوية والطقس</div>
        <div style="display:flex; flex-direction:column; gap:7px;">
          <div class="setting-row">
            <span>مستوى الجرافيك (Low / Medium / High / Ultra)</span>
            ${renderQualitySwitcher()}
          </div>
          <div class="setting-row">
            <span>وقت اليوم (إضاءة طبيعية)</span>
            ${renderTimeOfDaySwitcher()}
          </div>
          <div class="setting-row">
            <span>حالة الطقس والأسفلت المبلل</span>
            ${renderWeatherSwitcher()}
          </div>
          <div class="setting-row">
            <div><strong>تقليل الحركة (Reduce Motion)</strong><div style="font-size:10px; color:var(--text-dim);">يلغي اهتزاز الكاميرا ويهدئ تغيّر الزاوية</div></div>
            <button class="toggle-pill ${s.reduceMotion ? 'on' : ''}" id="toggle-reduce-motion">${s.reduceMotion ? 'مُفعّل ON' : 'مُغلق OFF'}</button>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="section-label">أسرع السائقين (المتصلون بحساب Google)</div>
    ${
      !state.user
        ? `
      <div class="alert-banner">سجّل دخولك بحساب Google لعرض لوحة المتصدرين العالمية وتسجيل أرقامك القياسية.</div>
      <button id="btn-lb-signin" class="btn btn-online btn-sm">تسجيل الدخول بحساب Google</button>
    `
        : state.leaderboard.length === 0
        ? `
      <div style="font-size:12px; color:var(--text-dim);">لا توجد نتائج بعد — كن أول من يسجل زمناً قياسياً!</div>
    `
        : state.leaderboard
            .map(
              (row, idx) => `
      <div class="table-row ${row.ownerId === state.user?.uid ? 'me' : ''}">
        <span><strong>#${idx + 1}</strong> ${row.driverName} — <span style="color:#94a3b8">${row.carName}</span></span>
        <span class="ltr" style="color:${getTierColor(row.tier as CarBuild['tier'])}">${row.tier}${row.pi} · ${formatMs(row.finishTimeMs)}</span>
      </div>
    `
            )
            .join('')
    }
  `;
}

const EMPTY_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=';
let thumbHydrationRaf = 0;

function getDisplayCarForChassis(chassisId: ChassisId): CarBuild {
  if (state.activeCar.chassis === chassisId) {
    return state.activeCar;
  }
  const saved = state.cars.find((c) => c.chassis === chassisId && c.id !== 'starter-valkyrie');
  return saved || createPresetCarForChassis(chassisId);
}

function scheduleCarThumbnailHydration(): void {
  if (thumbHydrationRaf || state.screen !== 'hub' || !showroom) return;
  const step = () => {
    thumbHydrationRaf = 0;
    if (state.screen !== 'hub' || !showroom) return;
    const pending = Array.from(
      document.querySelectorAll<HTMLImageElement>('img.car-3d-thumb[data-car-thumb]')
    );
    if (pending.length === 0) return;

    let renderedCount = 0;
    const renderedByChassis = new Map<ChassisId, string>();
    for (const img of pending) {
      const chId = img.dataset.carThumb as ChassisId;
      let url = renderedByChassis.get(chId);
      if (!url) {
        const carObj = getDisplayCarForChassis(chId);
        const cached = showroom.getCachedCarThumbnail(carObj);
        if (cached) {
          url = cached;
        } else {
          if (renderedCount >= 1) continue;
          url = showroom.renderCarThumbnail(carObj);
          renderedCount++;
        }
        if (url) renderedByChassis.set(chId, url);
      }
      if (url) {
        img.src = url;
        img.classList.add('ready');
        img.removeAttribute('data-car-thumb');
      }
    }

    if (document.querySelector('img.car-3d-thumb[data-car-thumb]')) {
      thumbHydrationRaf = window.setTimeout(step, 20);
    }
  };
  thumbHydrationRaf = window.setTimeout(step, 20);
}

function renderCar3DThumbImg(chassisId: ChassisId, alt: string): string {
  const sample = getDisplayCarForChassis(chassisId);
  const cached = showroom?.getCachedCarThumbnail(sample);
  if (cached) {
    return `<img class="car-3d-thumb ready" src="${cached}" alt="${escapeHtml(alt)}" decoding="async" />`;
  }
  return `<img class="car-3d-thumb" data-car-thumb="${chassisId}" src="${EMPTY_PIXEL}" alt="${escapeHtml(alt)}" decoding="async" />`;
}

function renderFeelProfileSelectorHtml(): string {
  const order: DrivingFeelProfileId[] = ['comfort', 'sport', 'pro'];
  const icons: Record<DrivingFeelProfileId, UiIconName> = {
    comfort: 'shield',
    sport: 'sliders',
    pro: 'bolt'
  };
  return `
    <div class="feel-profile-grid">
      ${order
        .map((id) => {
          const p = DRIVING_FEEL_PROFILES[id];
          const active = state.settings.feelProfile === id;
          return `
            <button type="button" class="feel-profile-card ${id} ${active ? 'active' : ''}" data-feel-profile="${id}">
              <strong>${uiIcon(icons[id], 14)} ${p.nameEn}</strong>
              <small>${id === 'sport' ? 'موصى به — توازن مثالي وثبات ودريفت متوقع' : id === 'comfort' ? 'للمبتدئين — ثبات وتسامح توجيه أعلى' : 'للمحترفين — تحكم مباشر وحرية انزلاق قصوى'}</small>
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderUI(): void {
  const stats = computeCarStats(state.screen === 'hub' && state.drawerOpen ? state.draftCar : state.activeCar);
  const trackDef = getTrackDef(state.selectedTrack);

  if (state.screen === 'racing') {
    const isFreeRoam = state.driveMode === 'freeroam';
    const steerMode = state.settings.mobileSteerMode;
    const feelId = state.settings.feelProfile;
    uiLayer.innerHTML = `
      <div class="topbar race-topbar">
        <div class="brand">
          <button id="btn-exit-race" class="btn btn-ghost btn-sm">خروج</button>
          <div class="race-brand-meta">
            <div class="brand-title">${trackDef.nameAr}</div>
            <div class="brand-sub ltr">${escapeHtml(state.activeCar.name)} · ${stats.tier} ${stats.pi}</div>
          </div>
        </div>
        <div class="hud-pills">
          <span id="hud-fps" class="pill ltr desktop-only-topbar" style="font-size:11px; color:#93c5fd;">60 FPS</span>
          <span class="desktop-only-topbar">${renderTimeOfDaySwitcher()}</span>
          <span class="desktop-only-topbar">${renderWeatherSwitcher()}</span>
          <span class="desktop-only-topbar">${renderQualitySwitcher()}</span>
          <button id="btn-drift-mode" class="btn btn-feel-mode ${feelId} btn-sm" title="تبديل نمط استجابة القيادة Comfort / Sport / Pro (M)">${uiIcon('sliders', 13)} <span>${FEEL_PROFILE_BADGE_AR[feelId]}</span></button>
          <button id="btn-mobile-steer-cycle" class="btn btn-ghost btn-sm mobile-only-pill" title="تبديل تحكم التوجيه">${steerMode === 'wheel' ? `${uiIcon('wheel', 13)} دركسيون` : steerMode === 'tilt' ? `${uiIcon('phone', 13)} إمالة` : 'أزرار التوجيه'}</button>
          <button id="btn-telemetry-hud" class="btn btn-ghost btn-sm desktop-only-topbar" title="إظهار أو إخفاء لوحة القياسات الهندسية الحية (T)">${uiIcon('gauge', 14)} <span>القياسات (T)</span></button>
          <button id="btn-recover" class="btn btn-recover btn-sm" title="إعادة السيارة فوراً لمنتصف الطريق (R)">${uiIcon('reset', 14)} <span class="nav-lbl-full">للطريق (R)</span><span class="nav-lbl-compact">طريق</span></button>
          <button id="btn-cam" class="btn btn-ghost btn-sm">${uiIcon('camera', 14)} <span class="nav-lbl-full">خلفية (C)</span></button>
          <button id="btn-mute" class="btn btn-ghost btn-sm" aria-label="كتم أو تشغيل الصوت">${uiIcon(audio.isMuted() ? 'soundOff' : 'soundOn', 15)}</button>
        </div>
      </div>

      <div class="race-hud">
        <div class="hud-pos-box">
          <div style="font-size:11px; color:var(--text-dim);">${isFreeRoam ? 'أحداث العالم' : 'المركز'}</div>
          <div id="hud-pos" class="hud-pos-num">${isFreeRoam ? 'FREE' : 'P1 / 8'}</div>
          <div id="hud-time" class="ltr" style="font-size:12px; color:#93c5fd;">0:00.0</div>
        </div>

        <div class="hud-dist-box">
          <div style="font-size:11px; color:var(--text-dim);">${isFreeRoam ? 'العالم المفتوح' : 'المسافة المتبقية'}</div>
          <div id="hud-dist" class="ltr" style="font-size:20px; font-weight:700;">${trackDef.lengthLabel}</div>
          <div id="hud-lap" style="font-size:11.5px; color:#fde68a; font-weight:700;">${
            isFreeRoam
              ? 'جولة مفتوحة · 4 حارات'
              : (trackDef.defaultLaps ?? 1) > 1
              ? `اللفة 1 / ${state.raceDistanceMode === 'endurance' ? (trackDef.defaultLaps ?? 2) + 1 : trackDef.defaultLaps}`
              : 'سباق الجائزة الكبرى · 4 حارات'
          }</div>
        </div>

        <div id="hud-surface" class="hud-surface-pill">أسفلت جاف</div>
        <div id="hud-world-event" class="hud-world-event" style="opacity:0;"></div>

        <div id="hud-skill" class="hud-skill" style="opacity:0;">
          <div id="hud-skill-score" class="hud-skill-score">0 x1.0</div>
          <div id="hud-skill-label" class="hud-skill-badge">SPEED</div>
        </div>

        <div id="hud-countdown" class="countdown-center" style="display:${isFreeRoam ? 'none' : 'flex'};">
          <div class="start-lights-bar" aria-label="أضواء الانطلاق">
            <span id="start-light-1" class="start-light"></span>
            <span id="start-light-2" class="start-light"></span>
            <span id="start-light-3" class="start-light"></span>
            <span id="start-light-4" class="start-light"></span>
            <span id="start-light-5" class="start-light"></span>
          </div>
          <div class="launch-rpm-box">
            <div id="launch-rpm-title" class="launch-rpm-title">اضغط بنزين وثبّت الـ RPM في المنطقة الخضراء للانطلاق المثالي</div>
            <div class="launch-rpm-track">
              <div class="launch-sweet-zone"></div>
              <div id="launch-rpm-needle" class="launch-rpm-needle" style="width:12%;"></div>
            </div>
          </div>
        </div>

        <div id="hud-launch-banner" class="launch-banner" style="opacity:0;">انطلاقة مثالية</div>

        <div class="hud-controls-hint">W/↑ بنزين · S/↓ فرامل · A/D توجيه · Space جلنط/دريفت · Q/E غيار يدوي · M نمط القيادة · T القياسات · L خط المسار · R للطريق · C كاميرا</div>

        <div class="hud-progress-track">
          <div id="hud-prog" class="hud-progress-fill" style="width:0%;"></div>
        </div>

        <div class="hud-speedo hud-speedo-3d">
          <svg class="speedo-arc-svg" viewBox="0 0 160 100" aria-hidden="true">
            <path d="M 18 88 A 63 63 0 0 1 142 88" fill="none" stroke="rgba(148,163,184,0.18)" stroke-width="7" stroke-linecap="round"/>
            <path id="hud-rpm-arc" d="M 18 88 A 63 63 0 0 1 142 88" fill="none" stroke="#e8c686" stroke-width="7" stroke-linecap="round" stroke-dasharray="198" stroke-dashoffset="170"/>
          </svg>
          <div class="speed-top-row">
            <span id="hud-gear" class="gear-badge ltr">N</span>
            <span class="ltr speed-unit-lbl">KM/H</span>
          </div>
          <div id="hud-speed" class="speed-val">0</div>
          <div class="rpm-bar"><div id="hud-rpm" class="rpm-fill" style="width:15%;"></div></div>
          <div class="nitro-bar"><div id="hud-nitro" class="nitro-fill" style="width:100%;"></div></div>
          <div class="assist-row">
            <span id="hud-abs" class="assist-pill">ABS</span>
            <span id="hud-tcs" class="assist-pill">TCS</span>
            <span id="hud-esc" class="assist-pill">ESC</span>
          </div>
        </div>
      </div>

      <div class="touch-controls">
        <div class="touch-group">
          ${
            steerMode === 'wheel'
              ? `
            <div id="touch-wheel-pad" class="touch-wheel-pad" aria-label="دركسيون لمس افتراضي">
              <svg id="touch-wheel-ring" class="touch-wheel-ring" viewBox="0 0 100 100">
                <circle cx="50" cy="50" r="42" fill="none" stroke="rgba(232,198,134,0.88)" stroke-width="8"/>
                <line x1="50" y1="8" x2="50" y2="22" stroke="#f97316" stroke-width="5" stroke-linecap="round"/>
                <path d="M12 50 L38 50 M62 50 L88 50 M50 62 L50 90" stroke="rgba(226,232,240,0.85)" stroke-width="6" stroke-linecap="round"/>
                <circle cx="50" cy="50" r="12" fill="rgba(15,23,42,0.95)" stroke="rgba(232,198,134,0.85)" stroke-width="3"/>
              </svg>
            </div>
          `
              : steerMode === 'tilt'
              ? `<div class="touch-tilt-badge">${uiIcon('phone', 14)} توجيه بالإمالة فعّال</div>`
              : `
            <button class="touch-btn" data-touch="left">←</button>
            <button class="touch-btn" data-touch="right">→</button>
          `
          }
        </div>
        <div class="touch-group">
          ${
            !state.settings.autoTransmission
              ? `<button class="touch-btn" data-shift="-1">G-</button><button class="touch-btn" data-shift="1">G+</button>`
              : ''
          }
          <button class="touch-btn" data-touch="brake">BRAKE</button>
          <button class="touch-btn drift" data-touch="drift">HB</button>
          <button class="touch-btn nitro" data-touch="nitro">N2O</button>
          <button class="touch-btn gas" data-touch="gas">GAS</button>
        </div>
      </div>

      ${
        state.finishSummary
          ? `
        <div class="modal-backdrop">
          <div class="modal-card">
            <h2 style="font-size:21px; display:flex; align-items:center; gap:8px;">${uiIcon('trophy', 20)} <span>نتيجة السباق — المركز ${state.finishSummary.position} من ${state.finishSummary.totalRacers}</span></h2>
            <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:8px; text-align:center;">
              <div class="upgrade-item"><small>الزمن الرسمي</small><strong class="ltr">${formatMs(state.finishSummary.finishTimeMs)}</strong></div>
              <div class="upgrade-item"><small>Skill Chain</small><strong class="ltr" style="color:var(--accent-gold);">${state.finishSummary.skillScore.toLocaleString()}</strong></div>
              <div class="upgrade-item"><small>المكافأة</small><strong class="ltr" style="color:#4ade80;">+${state.finishSummary.creditsEarned.toLocaleString()} CR</strong></div>
            </div>
            ${
              state.finishBreakdown
                ? `<div style="display:flex; justify-content:space-between; font-size:11px; color:#cbd5e1; background:rgba(255,255,255,0.04); padding:6px 10px; border-radius:9px;">
                    <span>مشاركة: +${state.finishBreakdown.participation}</span>
                    <span>مركز: +${state.finishBreakdown.placement}</span>
                    <span>مهارة ونظافة: +${state.finishBreakdown.cleanBonus}</span>
                    ${state.finishBreakdown.onlineBonus > 0 ? `<span>أونلاين: +${state.finishBreakdown.onlineBonus}</span>` : ''}
                  </div>`
                : ''
            }
            <div style="display:flex; flex-direction:column; gap:5px; max-height:170px; overflow-y:auto;">
              ${state.finishSummary.standings
                .map(
                  (st, idx) => `
                <div class="table-row ${st.isPlayer ? 'me' : ''}">
                  <span>#${idx + 1} ${escapeHtml(st.name)} ${st.isOnline && !st.isPlayer ? '<em class="live-inline-tag">LIVE</em>' : ''}</span>
                  <span class="ltr">${st.tier}${st.pi} · ${formatMs(st.finishTimeMs)}</span>
                </div>
              `
                )
                .join('')}
            </div>
            ${
              !state.user
                ? `
              <button id="btn-save-race-signin" class="btn btn-online">سجّل الدخول بـ Google لحفظ المكافأة (+${state.finishSummary.creditsEarned.toLocaleString()} CR)</button>
            `
                : `
              <div style="font-size:12px; color:#4ade80; text-align:center;">${state.savedFinishResult ? 'تم حفظ نتيجتك ومكافآتك وسجل العملات في حسابك!' : 'جاري حفظ النتيجة...'}</div>
            `
            }
            <div style="display:flex; gap:8px;">
              <button id="btn-race-again" class="btn btn-primary" style="flex:1;">${uiIcon('play', 14)} سباق جديد</button>
              <button id="btn-back-hub" class="btn btn-ghost" style="flex:1;">العودة للمعرض</button>
            </div>
          </div>
        </div>
      `
          : ''
      }
    `;
    bindRaceEvents();
    renderToastOnly();
    return;
  }

  // HUB SCREEN — shift car camera left (landscape/desktop) or upward (portrait) whenever the customization drawer opens!
  showroom?.setDrawerOffset(state.drawerOpen);
  const driverSnap = computeDriverSnapshot(state.profile);
  const activeChassisDef = getChassisDef(state.activeCar.chassis);
  const activeAudioDef = getEngineAudioProfileForChassis(state.activeCar.chassis);
  const isOwnerAdmin = isCurrentOwnerAdmin();
  uiLayer.innerHTML = `
    <div class="topbar hub-topbar">
      <div class="brand">
        <div class="brand-badge">AH</div>
        <div>
          <div class="brand-title">APEX HORIZON</div>
          <div class="brand-sub desktop-only-topbar">REAL-TIME 3D MOTORSPORT • 14 SCULPTED SUPERCARS • GLOBAL & PRIVATE CIRCUITS</div>
        </div>
      </div>

      <div class="hud-pills">
        <span class="desktop-only-topbar">${renderTimeOfDaySwitcher()}</span>
        <span class="desktop-only-topbar">${renderWeatherSwitcher()}</span>
        <span class="desktop-only-topbar">${renderQualitySwitcher()}</span>
        ${
          isOwnerAdmin
            ? `<button id="btn-open-admin" class="btn btn-admin-crown btn-sm" title="لوحة تحكم المالك الشاملة">${uiIcon('crown', 14)} <span>لوحة الإدارة</span></button>`
            : ''
        }
        <div class="pill cr ltr">${isOwnerAdmin ? `${uiIcon('crown', 13)} ` : ''}CR ${getCredits().toLocaleString()}</div>
        <div class="pill tier-pill" style="border-color:${getTierColor(stats.tier)}; color:${getTierColor(stats.tier)}">${stats.tier} ${stats.pi}</div>
        <button id="btn-fullscreen" class="btn btn-ghost btn-sm" title="ملء الشاشة">${uiIcon('fullscreen', 14)}</button>
        <button id="btn-mute" class="btn btn-ghost btn-sm" aria-label="كتم أو تشغيل الصوت">${uiIcon(audio.isMuted() ? 'soundOff' : 'soundOn', 15)}</button>
        ${
          state.user
            ? `
          <button id="btn-signout" class="btn btn-ghost btn-sm">${isOwnerAdmin ? uiIcon('crown', 13) : uiIcon('driver', 13)} <span>${escapeHtml(state.user.displayName || 'سائق')}</span></button>
        `
            : `
          <button id="btn-signin" class="btn btn-online btn-sm"><span class="nav-lbl-full">تسجيل الدخول بـ Google</span><span class="nav-lbl-compact">دخول Google</span></button>
        `
        }
      </div>
    </div>

    <div class="hub-shell ${state.drawerOpen ? 'drawer-open' : ''}">
      <div class="hub-top-grid">
        <div class="car-card-floating ${state.mobileStatsExpanded ? 'mobile-expanded' : ''}">
          <div class="car-title-row">
            <div class="car-title-meta">
              <div class="ltr car-brand-kicker">${activeChassisDef.brand} · ${activeChassisDef.drivetrain} · ${state.settings.feelProfile.toUpperCase()}</div>
              <strong class="car-name-heading">${escapeHtml(state.activeCar.name)}</strong>
              <div class="car-audio-sub">${activeChassisDef.categoryAr} · ${activeAudioDef.labelAr}</div>
            </div>
            <div class="car-badge-actions">
              <span class="tier-badge" style="background:${getTierColor(stats.tier)};">${stats.tier} ${stats.pi}</span>
              <button type="button" id="btn-toggle-car-stats" class="mobile-stats-toggle">${state.mobileStatsExpanded ? 'إخفاء ▴' : `${uiIcon('gauge', 13)} المواصفات ▾`}</button>
            </div>
          </div>
          <div class="car-stats-collapsible">
            <div class="stat-row"><span>السرعة القصوى</span><div class="stat-bar"><div class="stat-fill" style="width:${Math.min(100, (stats.topSpeedKmh / 440) * 100)}%"></div></div><span class="ltr">${stats.topSpeedKmh}</span></div>
            <div class="stat-row"><span>التسارع</span><div class="stat-bar"><div class="stat-fill" style="width:${stats.accel}%"></div></div><span class="ltr">${stats.accel}</span></div>
            <div class="stat-row"><span>الثبات</span><div class="stat-bar"><div class="stat-fill" style="width:${stats.grip}%"></div></div><span class="ltr">${stats.grip}</span></div>
            <div class="stat-row"><span>النيترو</span><div class="stat-bar"><div class="stat-fill" style="width:${stats.nitroPower}%"></div></div><span class="ltr">${stats.nitroPower}</span></div>
            <div class="stat-row"><span>الديناميكا</span><div class="stat-bar"><div class="stat-fill" style="width:${stats.aero}%"></div></div><span class="ltr">${stats.aero}</span></div>
          </div>

          ${
            state.authNotice
              ? `
            <div class="alert-banner" style="margin-top:8px;">
              ${state.authNotice}
              ${state.showExternalLink ? `<div style="margin-top:6px;"><a class="btn btn-sm btn-primary" href="${getStandaloneUrl()}" target="_blank" rel="noopener noreferrer">Open in Browser to Sign In</a></div>` : ''}
            </div>
          `
              : ''
          }
        </div>

        <div class="hub-nav-strip">
          ${
            isOwnerAdmin
              ? `<button id="btn-nav-admin" class="btn btn-admin-crown">${uiIcon('crown', 15)} <span class="nav-lbl-full">لوحة الإدارة الشاملة</span><span class="nav-lbl-compact">الإدارة</span></button>`
              : ''
          }
          <button id="btn-nav-fleet-gallery" class="btn btn-fleet-highlight">${uiIcon('grid', 15)} <span class="nav-lbl-full">معرض الأسطول ثلاثي الأبعاد (14)</span><span class="nav-lbl-compact">الأسطول (14)</span></button>
          <button class="btn btn-ghost" data-open-tab="builder">${uiIcon('paint', 15)} <span class="nav-lbl-full">الجراج وهندسة الهيكل</span><span class="nav-lbl-compact">الجراج</span></button>
          <button class="btn btn-ghost" data-open-tab="tires">${uiIcon('wheel', 15)} <span class="nav-lbl-full">الإطارات والجنوط</span><span class="nav-lbl-compact">الإطارات</span></button>
          <button class="btn btn-ghost" data-open-tab="upgrades">${uiIcon('bolt', 15)} <span class="nav-lbl-full">تطوير الأداء والمحرك</span><span class="nav-lbl-compact">التطوير</span></button>
          <button class="btn btn-ghost" data-open-tab="driver">${uiIcon('driver', 15)} <span class="nav-lbl-full">ملف السائق (${driverSnap.license.badge})</span><span class="nav-lbl-compact">السائق (${driverSnap.license.badge})</span></button>
          <button class="btn btn-ghost" data-open-tab="settings">${uiIcon('sliders', 15)} <span class="nav-lbl-full">إعدادات القيادة والصوت</span><span class="nav-lbl-compact">الإعدادات</span></button>
          <button class="btn btn-ghost" data-open-tab="leaderboard">${uiIcon('trophy', 15)} <span class="nav-lbl-full">لوحة المتصدرين</span><span class="nav-lbl-compact">المتصدرون</span></button>
        </div>
      </div>

      <div class="hub-bottom">
        <div class="portrait-pro-tip">${uiIcon('phone', 14)} <strong>أفضل تجربة سباق:</strong> وضع العرض (Landscape) بكلتا اليدين — أو عدّل سيارتك والعب بالطول بحرية</div>

        <div class="showcase-cam-bar">
          ${SHOWCASE_PRESETS.map(
            (p) =>
              `<button class="seg-btn ${state.showcasePreset === p.id ? 'active' : ''}" data-cam-preset="${p.id}">${p.labelAr}</button>`
          ).join('')}
        </div>

        <div class="car-fleet-wrap" aria-label="تبديل السيارات الـ 14">
          <button id="btn-open-fleet-gallery" class="fleet-gallery-btn" title="عرض كل الـ 14 سيارة بتصيير ثلاثي الأبعاد">${uiIcon('grid', 15)} <span>معرض 3D (14)</span></button>
          <button id="btn-fleet-prev" class="fleet-arrow" title="السيارة السابقة">‹</button>
          <div id="car-fleet-strip" class="car-fleet-strip">
            ${CHASSIS_LIST.map((ch) => {
              const owned = ownsPart(`chassis:${ch.id}`, ch.price);
              const isAct = state.activeCar.chassis === ch.id;
              const dispCar = getDisplayCarForChassis(ch.id);
              const dispStats = computeCarStats(dispCar);
              return `
                <button class="fleet-pill fleet-pill-3d ${isAct ? 'active' : ''}" data-fleet-car="${ch.id}" title="${ch.brand} ${ch.nameEn} — ${ch.descAr}">
                  <div class="fleet-pill-3d-stage">
                    ${renderCar3DThumbImg(ch.id, `${ch.brand} ${ch.nameEn}`)}
                    <span class="fleet-pill-tier ltr" style="background:${getTierColor(dispStats.tier)};">${dispStats.tier}${dispStats.pi}</span>
                    <span class="fleet-pill-drive ltr">${ch.drivetrain}</span>
                  </div>
                  <div class="fleet-pill-meta">
                    <div class="fleet-pill-top">
                      <span class="fleet-brand">${ch.brand}</span>
                      <span class="fleet-dot" style="background:${dispCar.bodyConfig.paintColor};"></span>
                    </div>
                    <div class="fleet-name">${ch.nameAr}</div>
                    <div class="fleet-cat">${owned ? ch.categoryAr : `${ch.price.toLocaleString()} CR`}</div>
                  </div>
                </button>
              `;
            }).join('')}
          </div>
          <button id="btn-fleet-next" class="fleet-arrow" title="السيارة التالية">›</button>
        </div>

        <div class="hub-launch-row">
          <div class="track-cards">
            ${TRACKS.map(
              (t) => `
              <div class="track-card ${state.selectedTrack === t.id ? 'active' : ''}" data-track="${t.id}">
                ${t.biomeBadgeAr ? `<div class="track-biome-badge">${t.biomeBadgeAr}</div>` : ''}
                <div class="track-card-head">
                  <h4>${t.nameAr}</h4>
                  <span class="ltr track-len-badge">${t.lengthLabel}</span>
                </div>
                <p>${t.subtitleAr}</p>
              </div>
            `
            ).join('')}
          </div>

          <div class="hub-cta-bar">
            ${
              (trackDef.defaultLaps ?? 1) > 1
                ? `<div class="seg-group race-dist-toggle" title="طول مسافة السباق">
                    <button class="seg-btn ${state.raceDistanceMode === 'standard' ? 'active' : ''}" data-race-dist="standard">قياسي (${trackDef.defaultLaps} لفات)</button>
                    <button class="seg-btn ${state.raceDistanceMode === 'endurance' ? 'active' : ''}" data-race-dist="endurance">تحمّل (${(trackDef.defaultLaps ?? 2) + 1} لفات)</button>
                  </div>`
                : `<span class="pill race-dist-toggle" style="font-size:11px; color:#fde68a; border-color:rgba(232,198,134,0.35);">${uiIcon('layers', 13)} <span>4 حارات سريعة</span> · <strong class="ltr">${trackDef.lengthLabel}</strong></span>`
            }
            <div class="hub-cta-actions">
              <button id="btn-play-ai" class="btn btn-primary btn-cta-main">${uiIcon('play', 14)} <span class="nav-lbl-full">سباق الجائزة الكبرى</span><span class="nav-lbl-compact">سباق البطولة</span></button>
              <button id="btn-play-freeroam" class="btn btn-freeroam btn-cta-main">${uiIcon('compass', 15)} <span class="nav-lbl-full">جولة العالم المفتوح</span><span class="nav-lbl-compact">جولة حرة</span></button>
              <button id="btn-play-online" class="btn btn-online btn-cta-main">${uiIcon('globe', 15)} <span class="nav-lbl-full">السباق الأونلاين والغرف</span><span class="nav-lbl-compact">أونلاين</span></button>
            </div>
          </div>
        </div>
      </div>
    </div>

    ${
      state.drawerOpen
        ? `
      <div class="drawer-panel">
        <div class="drawer-header">
          <strong>${
            state.drawerTab === 'driver'
              ? 'ملف السائق والتحديات'
              : state.drawerTab === 'settings'
              ? 'إعدادات القيادة والصوت'
              : 'الجراج والتخصيص الهندسي'
          }</strong>
          <button id="btn-close-drawer" class="btn btn-ghost btn-sm">${uiIcon('close', 14)} إغلاق</button>
        </div>
        <div class="drawer-tabs tabs-6">
          <button class="drawer-tab ${state.drawerTab === 'builder' ? 'active' : ''}" data-tab="builder">التصميم</button>
          <button class="drawer-tab ${state.drawerTab === 'tires' ? 'active' : ''}" data-tab="tires">الإطارات</button>
          <button class="drawer-tab ${state.drawerTab === 'upgrades' ? 'active' : ''}" data-tab="upgrades">التطوير</button>
          <button class="drawer-tab ${state.drawerTab === 'driver' ? 'active' : ''}" data-tab="driver">السائق</button>
          <button class="drawer-tab ${state.drawerTab === 'settings' ? 'active' : ''}" data-tab="settings">الإعدادات</button>
          <button class="drawer-tab ${state.drawerTab === 'leaderboard' ? 'active' : ''}" data-tab="leaderboard">المتصدرون</button>
        </div>
        <div class="drawer-body">
          ${renderDrawerContent()}
        </div>
        ${
          state.drawerTab === 'builder' || state.drawerTab === 'tires' || state.drawerTab === 'upgrades'
            ? `
          <div class="drawer-footer">
            <button id="btn-save-car" class="btn btn-primary" style="flex:1;" ${state.busy ? 'disabled' : ''}>
              ${state.busy ? 'جاري الحفظ...' : `${uiIcon('save', 15)} حفظ السيارة واعتمادها`}
            </button>
          </div>
        `
            : ''
        }
      </div>
    `
        : ''
    }

    ${state.fleetGalleryOpen ? renderFleetGalleryModal() : ''}
    ${state.adminConsoleOpen && (isOwnerAdmin || state.adminPreviewDemo) ? renderAdminConsoleModal() : ''}
    ${state.lobbyOpen ? renderOnlineLobbyModal() : ''}
  `;

  bindHubEvents();
  renderToastOnly();
  scheduleCarThumbnailHydration();
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderFleetGalleryModal(): string {
  const isOwnerAdmin = isCurrentOwnerAdmin();
  const filtered = CHASSIS_LIST.filter((ch) =>
    state.fleetFilter === 'all' ? true : ch.drivetrain === state.fleetFilter
  );
  const ownedCount = CHASSIS_LIST.filter((ch) => ownsPart(`chassis:${ch.id}`, ch.price)).length;

  return `
    <div class="modal-backdrop">
      <div class="modal-card fleet-gallery-modal">
        <div class="online-hub-head">
          <div>
            <h3 style="display:flex; align-items:center; gap:8px;">${uiIcon('car', 19)} <span>معرض أسطول APEX HORIZON ثلاثي الأبعاد (${CHASSIS_LIST.length} سيارة)</span></h3>
            <div class="online-hub-sub">
              ${
                isOwnerAdmin
                  ? 'صلاحيات المالك مفعّلة — جميع السيارات الـ 14 والترقيات والإطارات مفتوحة بالكامل مجاناً'
                  : `لديك ${ownedCount} من ${CHASSIS_LIST.length} سيارة مفتوحة وجاهزة للقيادة والسباق فوراً`
              }
            </div>
          </div>
          <button id="btn-close-fleet-gallery" class="btn btn-ghost btn-sm">${uiIcon('close', 14)} إغلاق</button>
        </div>

        <div class="fleet-filter-bar">
          <div class="seg-group">
            <button class="seg-btn ${state.fleetFilter === 'all' ? 'active' : ''}" data-fleet-filter="all">الكل (${CHASSIS_LIST.length})</button>
            <button class="seg-btn ${state.fleetFilter === 'RWD' ? 'active' : ''}" data-fleet-filter="RWD">دفع خلفي RWD</button>
            <button class="seg-btn ${state.fleetFilter === 'AWD' ? 'active' : ''}" data-fleet-filter="AWD">دفع رباعي AWD</button>
            <button class="seg-btn ${state.fleetFilter === 'FWD' ? 'active' : ''}" data-fleet-filter="FWD">دفع أمامي FWD</button>
          </div>
          ${
            isOwnerAdmin
              ? `<button id="btn-gallery-open-admin" class="btn btn-admin-crown btn-sm">${uiIcon('crown', 14)} فتح لوحة الإدارة</button>`
              : ''
          }
        </div>

        <div class="fleet-cards-grid">
          ${filtered
            .map((ch) => {
              const sampleCar = getDisplayCarForChassis(ch.id);
              const cStats = computeCarStats(sampleCar);
              const audioProf = getEngineAudioProfileForChassis(ch.id);
              const owned = ownsPart(`chassis:${ch.id}`, ch.price);
              const isCurrent = state.activeCar.chassis === ch.id;
              return `
                <div class="fleet-gallery-card ${isCurrent ? 'active' : ''}" style="--car-accent:${ch.defaultAccent};">
                  <div class="fleet-card-3d-viewport">
                    ${renderCar3DThumbImg(ch.id, `${ch.brand} ${ch.nameEn}`)}
                    <div class="fleet-card-3d-badges">
                      <span class="ltr fleet-card-drive-pill">${ch.drivetrain}</span>
                      <span class="tier-badge" style="background:${getTierColor(cStats.tier)};">${cStats.tier} ${cStats.pi}</span>
                    </div>
                  </div>
                  <div class="fleet-card-top">
                    <div>
                      <div class="ltr fleet-card-brand">${ch.brand}</div>
                      <h4 class="fleet-card-title">${ch.nameAr}</h4>
                      <div class="ltr fleet-card-en">${ch.nameEn}</div>
                    </div>
                  </div>

                  <div class="fleet-card-specs">
                    <span>${uiIcon('car', 12)} ${ch.categoryAr}</span>
                    <span>${uiIcon('soundOn', 12)} ${audioProf.labelAr}</span>
                  </div>

                  <div class="fleet-card-mini-bars">
                    <div><small>سرعة</small><strong class="ltr">${cStats.topSpeedKmh} km/h</strong></div>
                    <div><small>تسارع</small><strong class="ltr">${cStats.accel}</strong></div>
                    <div><small>ثبات</small><strong class="ltr">${cStats.grip}</strong></div>
                  </div>

                  <div class="fleet-card-footer">
                    <span class="fleet-status-tag ${owned ? 'owned' : 'locked'}">
                      ${isOwnerAdmin ? `${uiIcon('crown', 12)} مفتوحة (Owner)` : owned ? `${uiIcon('check', 12)} مفتوحة جاهزة` : `${uiIcon('lock', 12)} ${ch.price.toLocaleString()} CR`}
                    </span>
                    <div class="fleet-card-btns">
                      <button class="btn btn-sm ${isCurrent ? 'btn-ghost' : 'btn-online'}" data-gallery-pick="${ch.id}">
                        ${isCurrent ? `${uiIcon('check', 13)} المختارة` : owned ? `${uiIcon('car', 13)} اختيار` : `${uiIcon('eye', 13)} معاينة 3D`}
                      </button>
                      ${
                        owned
                          ? `<button class="btn btn-sm btn-primary" data-gallery-race="${ch.id}" title="انطلق للسباق فوراً بهذه السيارة">${uiIcon('play', 12)} سباق</button>`
                          : ''
                      }
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    </div>
  `;
}

function renderAdminConsoleModal(): string {
  const ov = state.adminOverview;
  const activeChassis = getChassisDef(state.activeCar.chassis);
  const activeStats = computeCarStats(state.activeCar);
  const savedChassisCount = new Set(state.cars.map((c) => c.chassis)).size;

  return `
    <div class="modal-backdrop">
      <div class="modal-card admin-console-modal">
        <div class="online-hub-head">
          <div>
            <h3 style="display:flex; align-items:center; gap:8px;">${uiIcon('crown', 19)} <span>لوحة الإدارة الشاملة — Owner Admin Console</span></h3>
            <div class="online-hub-sub">
              المالك المعتمد: <strong class="ltr" style="color:#fde68a;">${escapeHtml(state.user?.email || OWNER_ADMIN_EMAIL)}</strong>
              · قاعدة البيانات: <span class="ltr" style="color:#86efac;">${escapeHtml(ov?.stats.databaseId || 'apex-horizon-v7-staging-db')}</span>
            </div>
          </div>
          <div style="display:flex; gap:6px; align-items:center;">
            <button id="btn-admin-refresh" class="btn btn-ghost btn-sm" ${state.adminLoading ? 'disabled' : ''}>${uiIcon('refresh', 14)} ${state.adminLoading ? 'تحديث...' : 'تحديث مباشر'}</button>
            <button id="btn-close-admin" class="btn btn-ghost btn-sm">${uiIcon('close', 14)} إغلاق</button>
          </div>
        </div>

        <div class="admin-kpi-grid">
          <div class="admin-kpi-card">
            <small>اللاعبون المسجلون</small>
            <strong class="ltr">${ov?.stats.totalProfiles ?? '—'}</strong>
          </div>
          <div class="admin-kpi-card">
            <small>السيارات السحابية</small>
            <strong class="ltr">${ov?.stats.totalCars ?? state.cars.length}</strong>
          </div>
          <div class="admin-kpi-card">
            <small>السباقات المحفوظة</small>
            <strong class="ltr">${ov?.stats.totalRaceResults ?? '—'}</strong>
          </div>
          <div class="admin-kpi-card">
            <small>الغرف الأونلاين النشطة</small>
            <strong class="ltr" style="color:#38bdf8;">${ov?.stats.activeRoomsCount ?? 0} (${ov?.stats.onlinePlayersCount ?? 0} لاعب)</strong>
          </div>
        </div>

        <div class="admin-tabs-bar">
          <button class="seg-btn ${state.adminSection === 'fleet' ? 'active' : ''}" data-admin-sec="fleet">${uiIcon('car', 14)} تحكم الأسطول والترقية</button>
          <button class="seg-btn ${state.adminSection === 'players' ? 'active' : ''}" data-admin-sec="players">${uiIcon('users', 14)} اللاعبون والأرصدة (${ov?.players.length ?? 0})</button>
          <button class="seg-btn ${state.adminSection === 'rooms' ? 'active' : ''}" data-admin-sec="rooms">${uiIcon('globe', 14)} الغرف المباشرة (${ov?.activeRooms.length ?? 0})</button>
          <button class="seg-btn ${state.adminSection === 'leaderboard' ? 'active' : ''}" data-admin-sec="leaderboard">${uiIcon('trophy', 14)} المتصدرون والسجل</button>
        </div>

        <div class="admin-section-body">
          ${
            state.adminSection === 'fleet'
              ? `
            <div class="admin-panel-box">
              <div class="admin-box-head">
                <div>
                  <strong>${uiIcon('car', 15)} السيارة المختارة حالياً: ${activeChassis.brand} · ${activeChassis.nameAr}</strong>
                  <div style="font-size:11.5px; color:var(--text-dim);">التصنيف الحالي: <span class="ltr" style="color:${getTierColor(activeStats.tier)}; font-weight:800;">${activeStats.tier} ${activeStats.pi}</span> · الإطار: <span class="ltr">${state.activeCar.tireId}</span></div>
                </div>
                <button id="btn-admin-open-gallery" class="btn btn-online btn-sm">${uiIcon('grid', 14)} استعراض الـ 14 سيارة</button>
              </div>
              <div class="admin-action-grid">
                <button id="btn-admin-max-car" class="btn btn-primary">${uiIcon('bolt', 14)} ترقية السيارة الحالية MAX (Lv.5 + إطارات Hyper Slicks)</button>
                <button id="btn-admin-stock-car" class="btn btn-ghost">${uiIcon('wrench', 14)} إعادة السيارة الحالية لضبط المصنع (Stock Lv.0)</button>
              </div>
            </div>

            <div class="admin-panel-box">
              <div class="admin-box-head">
                <div>
                  <strong>${uiIcon('trophy', 15)} إدارة أسطول المالك السحابي (${savedChassisCount} / ${CHASSIS_LIST.length} طراز محفوظ في جراجك)</strong>
                  <div style="font-size:11.5px; color:var(--text-dim);">توليد وحفظ جميع السيارات الـ 14 من الـ 11 شركة في حسابك بضغطة واحدة</div>
                </div>
              </div>
              <div class="admin-action-grid">
                <button id="btn-admin-spawn-max-fleet" class="btn btn-admin-crown" ${state.adminLoading ? 'disabled' : ''}>${uiIcon('bolt', 14)} توليد وحفظ الـ 14 سيارة بأقصى ترقية (MAX S/X-Tier)</button>
                <button id="btn-admin-spawn-stock-fleet" class="btn btn-online" ${state.adminLoading ? 'disabled' : ''}>${uiIcon('car', 14)} توليد وحفظ الـ 14 سيارة بمواصفات المصنع (Stock)</button>
              </div>
            </div>

            <div class="admin-panel-box">
              <div class="admin-box-head">
                <div>
                  <strong>${uiIcon('spark', 15)} الخزينة الإدارية والموارد</strong>
                  <div style="font-size:11.5px; color:var(--text-dim);">رصيدك الحالي: <strong class="ltr" style="color:#fde68a;">${getCredits().toLocaleString()} CR</strong> · المستوى: <strong class="ltr">Lv.${state.profile?.level ?? 99}</strong> (جميع المشتريات والترقيات بـ 0 CR تلقائياً)</div>
                </div>
                <button id="btn-admin-topup-self" class="btn btn-primary btn-sm">${uiIcon('crown', 14)} شحن 99,999,999 CR + فتح الكل</button>
              </div>
            </div>
          `
              : ''
          }

          ${
            state.adminSection === 'players'
              ? `
            <div class="admin-list-scroll">
              ${
                ov && ov.players.length > 0
                  ? ov.players
                      .map(
                        (p) => `
                    <div class="admin-row-card">
                      <div class="admin-row-info">
                        <div>
                          <strong>${p.isAdmin ? uiIcon('crown', 13) : uiIcon('driver', 13)} ${escapeHtml(p.displayName)}</strong>
                          ${p.email ? `<span class="ltr" style="font-size:11px; color:#93c5fd;"> · ${escapeHtml(p.email)}</span>` : ''}
                        </div>
                        <div class="ltr" style="font-size:11px; color:var(--text-dim);">
                          CR ${Number(p.credits || 0).toLocaleString()} · Lv.${p.level} · Cars: ${p.carsCount} · Wins: ${p.wins}/${p.racesCompleted}
                        </div>
                      </div>
                      <div class="admin-row-actions">
                        <button class="btn btn-ghost btn-sm" data-admin-grant="${p.uid}" data-delta="100000">+100K CR</button>
                        <button class="btn btn-online btn-sm" data-admin-grant="${p.uid}" data-delta="1000000">+1M CR</button>
                        <button class="btn btn-ghost btn-sm" data-admin-grant="${p.uid}" data-level="99">Lv.99</button>
                        <button class="btn btn-primary btn-sm" data-admin-grant="${p.uid}" data-unlock="1">${uiIcon('unlock', 13)} فتح كل السيارات</button>
                      </div>
                    </div>
                  `
                      )
                      .join('')
                  : `<div class="room-waiting-host">لا يوجد لاعبون مسجلون حالياً أو جاري التحميل...</div>`
              }
            </div>
          `
              : ''
          }

          ${
            state.adminSection === 'rooms'
              ? `
            <div class="admin-list-scroll">
              ${
                ov && ov.activeRooms.length > 0
                  ? ov.activeRooms
                      .map(
                        (r) => `
                    <div class="admin-row-card">
                      <div class="admin-row-info">
                        <div>
                          <strong>${r.isPrivate ? `${uiIcon('key', 13)} غرفة خاصة [${r.roomCode || '—'}]` : `${uiIcon('globe', 13)} غرفة سباق عالمية`}</strong>
                          <span style="font-size:11.5px; color:#fde68a;"> · ${getTrackDef(r.trackId).nameAr}</span>
                        </div>
                        <div style="font-size:11px; color:var(--text-dim);">
                          الحالة: <strong>${r.state === 'waiting' ? 'بانتظار الانطلاق' : 'في السباق'}</strong> · متوسط PI: <span class="ltr">${r.avgPi}</span> · اللاعبون (${r.playersCount}): ${r.players.map((pl) => escapeHtml(pl.displayName)).join('، ')}
                        </div>
                      </div>
                      <div class="admin-row-actions">
                        ${
                          r.state === 'waiting'
                            ? `<button class="btn btn-primary btn-sm" data-admin-room-act="force_start" data-room-id="${r.id}">${uiIcon('play', 12)} بدء فوري</button>`
                            : ''
                        }
                        <button class="btn btn-ghost btn-sm" style="color:#fca5a5;" data-admin-room-act="close_room" data-room-id="${r.id}">${uiIcon('close', 13)} إغلاق الغرفة</button>
                      </div>
                    </div>
                  `
                      )
                      .join('')
                  : `<div class="room-waiting-host">لا توجد غرف أونلاين نشطة في هذه اللحظة.</div>`
              }
            </div>
          `
              : ''
          }

          ${
            state.adminSection === 'leaderboard'
              ? `
            <div class="admin-list-scroll">
              <div class="section-label">أفضل النتائج المسجلة (الإشراف والحذف الفوري)</div>
              ${
                ov && ov.leaderboard.length > 0
                  ? ov.leaderboard
                      .map(
                        (row, idx) => `
                    <div class="admin-row-card">
                      <div class="admin-row-info">
                        <div>
                          <strong>#${idx + 1} ${escapeHtml(row.driverName)}</strong>
                          <span style="font-size:11px; color:var(--text-dim);"> · ${escapeHtml(row.carName)} (${getTrackDef(row.trackId).nameAr})</span>
                        </div>
                        <div class="ltr" style="font-size:11px; color:#86efac;">
                          ${row.tier}${row.pi} · ${formatMs(row.finishTimeMs)} · Skill ${row.skillScore.toLocaleString()}
                        </div>
                      </div>
                      <div class="admin-row-actions">
                        <button class="btn btn-ghost btn-sm" style="color:#fca5a5;" data-admin-del-lb="${row.id}">${uiIcon('trash', 13)} حذف</button>
                      </div>
                    </div>
                  `
                      )
                      .join('')
                  : `<div class="room-waiting-host">لا توجد نتائج متصدرين مسجلة بعد.</div>`
              }

              ${
                ov && ov.ledger.length > 0
                  ? `
                <div class="section-label" style="margin-top:10px;">آخر حركات سجل الاقتصاد (Audit Ledger)</div>
                ${ov.ledger
                  .slice(0, 10)
                  .map(
                    (lg) => `
                  <div class="table-row">
                    <span style="font-size:11px;">${escapeHtml(lg.reason || lg.type)}</span>
                    <span class="ltr" style="font-size:11px; color:${lg.delta >= 0 ? '#86efac' : '#fca5a5'};">${lg.delta >= 0 ? '+' : ''}${lg.delta.toLocaleString()} CR → ${lg.balanceAfter.toLocaleString()}</span>
                  </div>
                `
                  )
                  .join('')}
              `
                  : ''
              }
            </div>
          `
              : ''
          }
        </div>
      </div>
    </div>
  `;
}

function renderOnlineLobbyModal(): string {
  const activeStats = computeCarStats(state.activeCar);
  const activeChassis = getChassisDef(state.activeCar.chassis);
  const selectedTrackDef = getTrackDef(state.selectedTrack);
  const roomTrackDef = getTrackDef(state.lobbyTrackId);
  const myUid = state.activeOnlineUid || (state.user ? state.user.uid : state.guestId);
  const isHost = !state.lobbyHostUid || state.lobbyHostUid === myUid;
  const effectiveName = getEffectiveDriverName();

  if (state.lobbyMode === 'menu') {
    return `
      <div class="modal-backdrop">
        <div class="modal-card online-hub-modal">
          <div class="online-hub-head">
            <div>
              <h3 style="display:flex; align-items:center; gap:8px;">${uiIcon('globe', 19)} <span>السباق العالمي وغرف الأصدقاء</span></h3>
              <div class="online-hub-sub">انضم لسباقات عالمية مباشرة أو أنشئ غرفة خاصة بكود 4 أرقام وشاركها عبر واتساب</div>
            </div>
            <button id="btn-lobby-cancel" class="btn btn-ghost btn-sm">${uiIcon('close', 14)} إغلاق</button>
          </div>

          <div class="online-driver-bar">
            <div class="online-driver-field">
              <label for="input-driver-nickname">${uiIcon('driver', 13)} اسم السائق في السباق</label>
              <input
                id="input-driver-nickname"
                class="online-text-input"
                type="text"
                maxlength="32"
                value="${escapeHtml(effectiveName)}"
                placeholder="اكتب اسمك في السباق..."
              />
            </div>
            <div class="online-driver-meta">
              <span class="online-car-chip">
                ${uiIcon('car', 14)} <strong>${activeChassis.brand} · ${activeChassis.nameAr}</strong>
                <span class="ltr" style="color:${getTierColor(activeStats.tier)}">${activeStats.tier}${activeStats.pi}</span>
              </span>
              ${
                state.user
                  ? `<span class="online-auth-chip ok">${uiIcon('check', 13)} حساب Google متصل (حفظ سحابي)</span>`
                  : `<button id="btn-online-google-signin" class="online-auth-chip guest" title="اختياري لحفظ المكافآت سحابياً">${uiIcon('bolt', 13)} دخول فوري كضيف · ربط Google؟</button>`
              }
            </div>
          </div>

          <div class="online-cards-grid">
            <div class="online-mode-card pubg">
              <div class="online-mode-badge">${uiIcon('globe', 13)} شبكة انطلاق · 8 متسابقين</div>
              <h4>سباق عالمي سريع (${selectedTrackDef.nameAr})</h4>
              <p>بحث مباشر لمدة 8 ثوانٍ عن متسابقين متصلين من فئة سيارتك (<strong class="ltr">${activeStats.tier} ${activeStats.pi}</strong>) مع إكمال شبكة الانطلاق تلقائياً لـ 8 سيارات بنفس الفئة.</p>
              <button id="btn-online-pubg" class="btn btn-primary" style="width:100%;">${uiIcon('globe', 14)} ابحث عن سباق عالمي الآن</button>
            </div>

            <div class="online-mode-card private">
              <div class="online-mode-badge gold">${uiIcon('key', 13)} كود 4 أرقام + دعوة مباشرة</div>
              <h4>إنشاء غرفة خاصة مع الأصدقاء</h4>
              <p>أنشئ غرفة سباق خاصة وتحكّم في اختيار الحلبة ونظام المقاعد، ثم أرسل الكود أو رابط الدخول الفوري لأصدقائك.</p>
              <button id="btn-online-create-room" class="btn btn-online" style="width:100%;">${uiIcon('spark', 14)} إنشاء غرفة خاصة جديدة</button>
            </div>
          </div>

          <div class="online-join-box">
            <div class="online-join-info">
              <strong>${uiIcon('key', 14)} لديك كود غرفة من صديق؟</strong>
              <span>أدخل الكود المكون من 4 أرقام للانضمام فوراً بدون انتظار</span>
            </div>
            <div class="online-join-controls">
              <input
                id="input-join-room-code"
                class="room-code-input ltr"
                type="text"
                inputmode="numeric"
                pattern="[0-9]*"
                maxlength="4"
                value="${escapeHtml(state.lobbyJoinCodeDraft)}"
                placeholder="0000"
              />
              <button id="btn-online-join-room" class="btn btn-primary">${uiIcon('play', 13)} دخول الغرفة</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (state.lobbyMode === 'private_room') {
    const codeDisplay = state.lobbyRoomCode ? state.lobbyRoomCode.split('').join(' ') : '• • • •';
    const totalCars = state.lobbyPlayers.length + state.lobbyAiFill;
    const waHref = state.lobbyRoomCode ? buildWhatsAppInviteHref(state.lobbyRoomCode) : '#';

    return `
      <div class="modal-backdrop">
        <div class="modal-card online-hub-modal">
          <div class="online-hub-head">
            <div>
              <h3 style="display:flex; align-items:center; gap:8px;">${uiIcon('key', 18)} <span>غرفة سباق الأصدقاء الخاصة</span></h3>
              <div class="online-hub-sub">الحلبة المختارة: <strong>${roomTrackDef.nameAr}</strong> (<span class="ltr">${roomTrackDef.lengthLabel}</span>)</div>
            </div>
            <button id="btn-lobby-back" class="btn btn-ghost btn-sm">← رجوع</button>
          </div>

          <div class="room-code-banner">
            <div class="room-code-left">
              <span class="room-code-lbl">كود الغرفة (شاركه مع أصدقائك)</span>
              <div class="room-code-digits ltr" id="room-code-display">${codeDisplay}</div>
            </div>
            <div class="room-share-actions">
              <button id="btn-copy-room-link" class="btn btn-ghost btn-sm" ${!state.lobbyRoomCode ? 'disabled' : ''}>${uiIcon('copy', 13)} نسخ الرابط والكود</button>
              <a
                id="btn-whatsapp-room-link"
                class="btn btn-whatsapp btn-sm"
                href="${waHref}"
                target="_blank"
                rel="noopener noreferrer"
              >${uiIcon('share', 13)} دعوة عبر واتساب</a>
            </div>
          </div>

          <div class="room-host-settings">
            <div class="room-setting-block">
              <span class="room-setting-title">${uiIcon('map', 13)} اختيار حلبة السباق ${isHost ? '(مؤسس الغرفة)' : '(يحددها المؤسس)'}</span>
              <div class="room-track-pills">
                ${TRACKS.map(
                  (t) => `
                  <button
                    class="room-track-pill ${state.lobbyTrackId === t.id ? 'active' : ''}"
                    data-room-track="${t.id}"
                    ${!isHost ? 'disabled' : ''}
                  >${t.nameAr}</button>
                `
                ).join('')}
              </div>
            </div>

            <div class="room-setting-block">
              <span class="room-setting-title">${uiIcon('car', 13)} نظام شبكة الانطلاق</span>
              <div class="seg-group" style="width:100%;">
                <button
                  class="seg-btn ${state.lobbyAiFillEnabled ? 'active' : ''}"
                  style="flex:1;"
                  data-room-aifill="on"
                  ${!isHost ? 'disabled' : ''}
                >شبكة كاملة (8 سيارات)</button>
                <button
                  class="seg-btn ${!state.lobbyAiFillEnabled ? 'active' : ''}"
                  style="flex:1;"
                  data-room-aifill="off"
                  ${!isHost ? 'disabled' : ''}
                >الأصدقاء المتصلون فقط</button>
              </div>
            </div>
          </div>

          <div class="online-roster-list">
            ${state.lobbyPlayers
              .map((p) => {
                const pCh = p.chassis ? getChassisDef(p.chassis) : null;
                const meCls = p.uid === myUid ? 'me' : '';
                return `
                  <div class="table-row ${meCls}">
                    <span>${p.isHost ? uiIcon('crown', 13) : uiIcon('driver', 13)} <strong>${escapeHtml(p.displayName)}</strong> ${
                      pCh ? `<small style="color:var(--text-dim);">· ${pCh.brand} ${pCh.nameAr}</small>` : ''
                    }</span>
                    <span class="ltr" style="color:${getTierColor(p.tier as CarBuild['tier'])}">${p.tier}${p.pi}</span>
                  </div>
                `;
              })
              .join('')}
            ${
              state.lobbyAiFill > 0
                ? `
              <div class="table-row">
                <span>${uiIcon('car', 13)} متسابقو الحلبة (نفس الفئة)</span>
                <span class="ltr">× ${state.lobbyAiFill}</span>
              </div>
            `
                : ''
            }
          </div>

          <div style="display:flex; gap:8px; align-items:center;">
            ${
              isHost
                ? `<button id="btn-lobby-go" class="btn btn-primary" style="flex:1.4;">${uiIcon('flag', 14)} ابدأ السباق الآن (${totalCars} سيارات)</button>`
                : `<div class="room-waiting-host" style="flex:1.4;">بانتظار مؤسس الغرفة لبدء السباق...</div>`
            }
            <button id="btn-lobby-cancel" class="btn btn-ghost" style="flex:0.8;">خروج</button>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="modal-backdrop">
      <div class="modal-card online-hub-modal">
        <div class="online-hub-head">
          <h3 style="display:flex; align-items:center; gap:8px;">${uiIcon('globe', 18)} <span>البحث العالمي السريع (<span class="ltr" style="color:${getTierColor(state.lobbyTier as CarBuild['tier'])}">${state.lobbyTier} ${state.lobbyAvgPi}</span>)</span></h3>
          <button id="btn-lobby-back" class="btn btn-ghost btn-sm">← رجوع</button>
        </div>
        <div style="font-size:12px; color:var(--text-dim);">نجمع السائقين المتصلين على حلبة <strong>${roomTrackDef.nameAr}</strong> بتصنيف متقارب (±110 PI)، وتُستكمل المقاعد المتبقية تلقائياً لـ 8 سيارات بنفس الفئة.</div>
        <div style="font-size:11px; color:#fde68a; background:rgba(232,198,134,0.12); border:1px solid rgba(232,198,134,0.35); padding:6px 10px; border-radius:9px;">
          ${uiIcon('shield', 13)} قواعد تنافسية موحّدة: نمط الاستجابة <strong>SPORT</strong> ومساعدات الثبات القياسية (ABS / TCS / ESC) مفعّلة لجميع المتسابقين.
        </div>
        <div class="online-roster-list">
          ${state.lobbyPlayers
            .map((p) => {
              const pCh = p.chassis ? getChassisDef(p.chassis) : null;
              return `
                <div class="table-row ${p.uid === myUid ? 'me' : ''}">
                  <span>${uiIcon('driver', 13)} <strong>${escapeHtml(p.displayName)}</strong> ${
                    pCh ? `<small style="color:var(--text-dim);">· ${pCh.brand} ${pCh.nameAr}</small>` : ''
                  }</span>
                  <span class="ltr" style="color:${getTierColor(p.tier as CarBuild['tier'])}">${p.tier}${p.pi}</span>
                </div>
              `;
            })
            .join('')}
          <div class="table-row">
            <span>${uiIcon('car', 13)} متسابقو الحلبة (نفس الفئة)</span>
            <span class="ltr">× ${state.lobbyAiFill}</span>
          </div>
        </div>
        <div style="text-align:center; font-family:'Chakra Petch',sans-serif; font-size:28px; color:var(--accent-gold);">
          الانطلاق خلال ${state.lobbyCountdownS}s
        </div>
        <div style="display:flex; gap:8px;">
          <button id="btn-lobby-go" class="btn btn-primary" style="flex:1;">${uiIcon('play', 13)} انطلق الآن</button>
          <button id="btn-lobby-cancel" class="btn btn-ghost" style="flex:1;">إلغاء</button>
        </div>
      </div>
    </div>
  `;
}

function bindQualityButtons(): void {
  document.querySelectorAll<HTMLElement>('[data-quality]').forEach((el) => {
    el.addEventListener('click', () => {
      applyQualityPreset(el.dataset.quality as QualityPreset);
    });
  });
  document.querySelectorAll<HTMLElement>('[data-tod]').forEach((el) => {
    el.addEventListener('click', () => {
      applyTimeOfDay(el.dataset.tod as TimeOfDay);
    });
  });
  document.querySelectorAll<HTMLElement>('[data-weather]').forEach((el) => {
    el.addEventListener('click', () => {
      applyWeather(el.dataset.weather as WeatherMode);
    });
  });
}

function bindRaceEvents(): void {
  bindQualityButtons();
  document.getElementById('btn-exit-race')?.addEventListener('click', exitRaceToHub);
  document.getElementById('btn-drift-mode')?.addEventListener('click', () => {
    const nextFeel = raceEngine?.cycleFeelProfile();
    if (nextFeel) {
      state.settings.feelProfile = nextFeel;
      saveDriverSettings(state.settings);
      const btn = document.getElementById('btn-drift-mode');
      if (btn) {
        btn.innerHTML = `${uiIcon('sliders', 13)} <span>${FEEL_PROFILE_BADGE_AR[nextFeel]}</span>`;
        btn.className = `btn btn-feel-mode ${nextFeel} btn-sm`;
      }
    }
  });
  document.getElementById('btn-telemetry-hud')?.addEventListener('click', () => {
    const vis = raceEngine?.toggleDebugTelemetry();
    if (typeof vis === 'boolean') {
      state.settings.debugTelemetry = vis;
      saveDriverSettings(state.settings);
    }
  });
  document.getElementById('btn-recover')?.addEventListener('click', () => {
    raceEngine?.recoverToRoad();
  });
  document.getElementById('btn-cam')?.addEventListener('click', () => {
    const mode = raceEngine?.toggleCamera();
    if (mode) {
      const btn = document.getElementById('btn-cam');
      if (btn) {
        btn.innerHTML = `${uiIcon('camera', 14)} <span class="nav-lbl-full">${CAMERA_MODE_LABELS[mode]} (C)</span>`;
      }
    }
  });
  document.getElementById('btn-mobile-steer-cycle')?.addEventListener('click', () => {
    const order: MobileSteerMode[] = ['wheel', 'buttons', 'tilt'];
    const curIdx = order.indexOf(state.settings.mobileSteerMode);
    const nextMode = order[(curIdx + 1) % order.length];
    updateSettings((s) => {
      s.mobileSteerMode = nextMode;
    });
    const labels: Record<MobileSteerMode, string> = {
      wheel: 'الدركسيون الافتراضي',
      buttons: 'أزرار التوجيه',
      tilt: 'التوجيه بإمالة الهاتف'
    };
    showToast(`تحكم الموبايل: ${labels[nextMode]}`);
  });
  document.getElementById('btn-mute')?.addEventListener('click', () => {
    const nextMuted = !audio.isMuted();
    audio.setMuted(nextMuted);
    const btn = document.getElementById('btn-mute');
    if (btn) {
      btn.innerHTML = uiIcon(nextMuted ? 'soundOff' : 'soundOn', 15);
    }
  });
  document.getElementById('btn-race-again')?.addEventListener('click', startQuickAIRace);
  document.getElementById('btn-back-hub')?.addEventListener('click', exitRaceToHub);
  document.getElementById('btn-save-race-signin')?.addEventListener('click', async () => {
    if (state.finishSummary) await saveRaceOutcome(state.finishSummary);
  });

  // Clear any active touch state before re-binding fresh DOM nodes so controls never latch across HUD re-renders
  raceEngine?.resetTouchControls();

  document.querySelector('.touch-controls')?.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-touch]').forEach((btn) => {
    const key = btn.dataset.touch as 'left' | 'right' | 'gas' | 'brake' | 'nitro' | 'drift';
    let activePointerId: number | null = null;

    const releaseBtn = (e?: PointerEvent) => {
      if (e && activePointerId !== null && e.pointerId !== activePointerId) return;
      activePointerId = null;
      btn.classList.remove('is-pressed');
      raceEngine?.setTouchControl(key, false);
    };

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      activePointerId = e.pointerId;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events in automated tests work without hardware pointerId capture
      }
      btn.classList.add('is-pressed');
      raceEngine?.setTouchControl(key, true);
    });
    btn.addEventListener('pointerup', releaseBtn);
    btn.addEventListener('pointercancel', releaseBtn);
    btn.addEventListener('lostpointercapture', releaseBtn);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  });

  document.querySelectorAll<HTMLButtonElement>('[data-shift]').forEach((btn) => {
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const dir = Number(btn.dataset.shift) >= 0 ? 1 : -1;
      raceEngine?.manualShift(dir);
    });
  });

  const wheelPad = document.getElementById('touch-wheel-pad');
  if (wheelPad) {
    let draggingPointerId: number | null = null;
    const updateWheelFromEvent = (e: PointerEvent) => {
      const rect = wheelPad.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const halfSpan = Math.max(24, rect.width * 0.44);
      const norm = Math.max(-1, Math.min(1, (e.clientX - cx) / halfSpan));
      raceEngine?.setVirtualWheelSteer(norm, true);
      const ring = document.getElementById('touch-wheel-ring');
      if (ring) {
        ring.style.transform = `rotate(${(norm * 135).toFixed(1)}deg)`;
      }
    };
    wheelPad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      draggingPointerId = e.pointerId;
      try {
        wheelPad.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events without active hardware pointerId still drag cleanly
      }
      updateWheelFromEvent(e);
    });
    wheelPad.addEventListener('pointermove', (e) => {
      if (draggingPointerId === null || e.pointerId !== draggingPointerId) return;
      updateWheelFromEvent(e);
    });
    const releaseWheel = (e: PointerEvent) => {
      if (draggingPointerId !== null && e.pointerId === draggingPointerId) {
        draggingPointerId = null;
        raceEngine?.setVirtualWheelSteer(0, false);
        const ring = document.getElementById('touch-wheel-ring');
        if (ring) {
          ring.style.transform = 'rotate(0deg)';
        }
      }
    };
    wheelPad.addEventListener('pointerup', releaseWheel);
    wheelPad.addEventListener('pointercancel', releaseWheel);
    wheelPad.addEventListener('lostpointercapture', releaseWheel);
  }
}

function bindHubEvents(): void {
  bindQualityButtons();
  document.getElementById('btn-toggle-car-stats')?.addEventListener('click', () => {
    state.mobileStatsExpanded = !state.mobileStatsExpanded;
    renderUI();
  });
  document.getElementById('btn-fullscreen')?.addEventListener('click', () => {
    const docEl = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };
    const doc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => Promise<void> };
    if (document.fullscreenElement || doc.webkitFullscreenElement) {
      void (document.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
    } else if (docEl.requestFullscreen || docEl.webkitRequestFullscreen) {
      void (docEl.requestFullscreen?.() ?? docEl.webkitRequestFullscreen?.()).catch(() => {
        showToast('على آيفون Safari: اضغط زر القائمة بجانب الرابط واختر "إخفاء شريط الأدوات" لملء الشاشة');
      });
    } else {
      showToast('على آيفون Safari: اضغط زر القائمة بجانب الرابط واختر "إخفاء شريط الأدوات" لملء الشاشة');
    }
  });
  const openFleetGallery = () => {
    state.fleetGalleryOpen = true;
    state.adminConsoleOpen = false;
    state.lobbyOpen = false;
    renderUI();
  };
  document.getElementById('btn-open-fleet-gallery')?.addEventListener('click', openFleetGallery);
  document.getElementById('btn-nav-fleet-gallery')?.addEventListener('click', openFleetGallery);
  document.getElementById('btn-admin-open-gallery')?.addEventListener('click', openFleetGallery);
  document.getElementById('btn-close-fleet-gallery')?.addEventListener('click', () => {
    state.fleetGalleryOpen = false;
    renderUI();
  });
  document.querySelectorAll<HTMLElement>('[data-fleet-filter]').forEach((el) => {
    el.addEventListener('click', () => {
      state.fleetFilter = el.dataset.fleetFilter as FleetFilter;
      renderUI();
    });
  });
  document.querySelectorAll<HTMLElement>('[data-gallery-pick]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.galleryPick as ChassisId;
      state.fleetGalleryOpen = false;
      switchShowcaseFleetCar(id);
    });
  });
  document.querySelectorAll<HTMLElement>('[data-gallery-race]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.galleryRace as ChassisId;
      state.fleetGalleryOpen = false;
      switchShowcaseFleetCar(id, true);
      startQuickAIRace();
    });
  });

  // Owner Admin Console triggers & actions
  document.getElementById('btn-open-admin')?.addEventListener('click', () => void openOwnerAdminConsole());
  document.getElementById('btn-nav-admin')?.addEventListener('click', () => void openOwnerAdminConsole());
  document.getElementById('btn-gallery-open-admin')?.addEventListener('click', () => void openOwnerAdminConsole());
  document.getElementById('btn-close-admin')?.addEventListener('click', () => {
    state.adminConsoleOpen = false;
    state.adminPreviewDemo = false;
    renderUI();
  });
  document.getElementById('btn-admin-refresh')?.addEventListener('click', () => void refreshAdminOverview());
  document.querySelectorAll<HTMLElement>('[data-admin-sec]').forEach((el) => {
    el.addEventListener('click', () => {
      state.adminSection = el.dataset.adminSec as AdminSection;
      renderUI();
    });
  });
  document.getElementById('btn-admin-max-car')?.addEventListener('click', () => void handleAdminTuneCurrentCar('max'));
  document.getElementById('btn-admin-stock-car')?.addEventListener('click', () => void handleAdminTuneCurrentCar('stock'));
  document.getElementById('btn-drawer-admin-max')?.addEventListener('click', () => void handleAdminTuneCurrentCar('max'));
  document.getElementById('btn-drawer-admin-stock')?.addEventListener('click', () => void handleAdminTuneCurrentCar('stock'));
  document.getElementById('btn-admin-spawn-max-fleet')?.addEventListener('click', () => void handleAdminSpawnFullFleet(true));
  document.getElementById('btn-admin-spawn-stock-fleet')?.addEventListener('click', () => void handleAdminSpawnFullFleet(false));
  document.getElementById('btn-admin-topup-self')?.addEventListener('click', () => {
    if (state.user) {
      void handleAdminGrantPlayer({
        targetUid: state.user.uid,
        setCredits: 99999999,
        setLevel: 99,
        unlockAll: true
      });
    }
  });
  document.querySelectorAll<HTMLElement>('[data-admin-grant]').forEach((el) => {
    el.addEventListener('click', () => {
      const targetUid = el.dataset.adminGrant || '';
      const creditsDelta = el.dataset.delta ? Number(el.dataset.delta) : undefined;
      const setLevel = el.dataset.level ? Number(el.dataset.level) : undefined;
      const unlockAll = el.dataset.unlock === '1';
      void handleAdminGrantPlayer({ targetUid, creditsDelta, setLevel, unlockAll });
    });
  });
  document.querySelectorAll<HTMLElement>('[data-admin-room-act]').forEach((el) => {
    el.addEventListener('click', () => {
      const roomId = el.dataset.roomId || '';
      const act = el.dataset.adminRoomAct as 'force_start' | 'close_room';
      void handleAdminRoomAction(roomId, act);
    });
  });
  document.querySelectorAll<HTMLElement>('[data-admin-del-lb]').forEach((el) => {
    el.addEventListener('click', () => {
      const resId = el.dataset.adminDelLb || '';
      void handleAdminDeleteLeaderboard(resId);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-fleet-car]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.fleetCar as ChassisId;
      switchShowcaseFleetCar(id);
    });
  });
  document.getElementById('btn-fleet-prev')?.addEventListener('click', () => {
    const idx = CHASSIS_LIST.findIndex((c) => c.id === state.activeCar.chassis);
    const nextIdx = (idx - 1 + CHASSIS_LIST.length) % CHASSIS_LIST.length;
    switchShowcaseFleetCar(CHASSIS_LIST[nextIdx].id);
  });
  document.getElementById('btn-fleet-next')?.addEventListener('click', () => {
    const idx = CHASSIS_LIST.findIndex((c) => c.id === state.activeCar.chassis);
    const nextIdx = (idx + 1) % CHASSIS_LIST.length;
    switchShowcaseFleetCar(CHASSIS_LIST[nextIdx].id);
  });
  const activeFleetEl = document.querySelector<HTMLElement>('#car-fleet-strip .fleet-pill.active');
  activeFleetEl?.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'center' });

  document.getElementById('btn-signin')?.addEventListener('click', () => void handleSignIn());
  document.getElementById('btn-lb-signin')?.addEventListener('click', () => void handleSignIn());
  document.getElementById('btn-signout')?.addEventListener('click', async () => {
    await signOutDriver();
    showToast('تم تسجيل الخروج');
  });
  document.getElementById('btn-mute')?.addEventListener('click', () => {
    audio.setMuted(!audio.isMuted());
    renderUI();
  });
  document.getElementById('btn-play-ai')?.addEventListener('click', startQuickAIRace);
  document.getElementById('btn-play-freeroam')?.addEventListener('click', startFreeRoamDrive);
  document.getElementById('btn-play-online')?.addEventListener('click', openOnlineHubModal);

  const nickInput = document.getElementById('input-driver-nickname') as HTMLInputElement | null;
  nickInput?.addEventListener('input', () => {
    saveDriverNickname(nickInput.value);
  });

  const joinCodeInput = document.getElementById('input-join-room-code') as HTMLInputElement | null;
  joinCodeInput?.addEventListener('input', () => {
    const digits = joinCodeInput.value.replace(/\D+/g, '').slice(0, 4);
    joinCodeInput.value = digits;
    state.lobbyJoinCodeDraft = digits;
  });
  joinCodeInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void joinPrivateFriendRoom(joinCodeInput.value);
    }
  });

  document.getElementById('btn-online-google-signin')?.addEventListener('click', () => void handleSignIn());
  document.getElementById('btn-online-pubg')?.addEventListener('click', () => void startOnlinePubgQueue());
  document.getElementById('btn-online-create-room')?.addEventListener('click', () => void startCreatePrivateRoom());
  document.getElementById('btn-online-join-room')?.addEventListener('click', () => {
    const raw = (document.getElementById('input-join-room-code') as HTMLInputElement | null)?.value;
    void joinPrivateFriendRoom(raw);
  });
  document.getElementById('btn-copy-room-link')?.addEventListener('click', () => void copyRoomInviteToClipboard());
  document.getElementById('btn-lobby-back')?.addEventListener('click', backToOnlineHubMenu);

  document.querySelectorAll<HTMLElement>('[data-room-track]').forEach((el) => {
    el.addEventListener('click', () => {
      const nextTrack = el.dataset.roomTrack as TrackId;
      updatePrivateRoomOptions({ trackId: nextTrack });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-room-aifill]').forEach((el) => {
    el.addEventListener('click', () => {
      const enableAi = el.dataset.roomAifill === 'on';
      updatePrivateRoomOptions({ aiFillEnabled: enableAi });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-feel-profile]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.feelProfile as DrivingFeelProfileId;
      updateSettings((s) => {
        s.feelProfile = id;
      });
      showToast(`نمط القيادة: ${DRIVING_FEEL_PROFILES[id].nameAr}`);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-mobile-steer]').forEach((el) => {
    el.addEventListener('click', () => {
      const mode = el.dataset.mobileSteer as MobileSteerMode;
      updateSettings((s) => {
        s.mobileSteerMode = mode;
      });
    });
  });

  document.getElementById('toggle-abs')?.addEventListener('click', () => {
    updateSettings((s) => {
      s.abs = !s.abs;
    });
  });
  document.getElementById('toggle-tcs')?.addEventListener('click', () => {
    updateSettings((s) => {
      s.tcs = !s.tcs;
    });
  });
  document.getElementById('toggle-esc')?.addEventListener('click', () => {
    updateSettings((s) => {
      s.esc = !s.esc;
    });
  });
  document.getElementById('toggle-steer-assist')?.addEventListener('click', () => {
    updateSettings((s) => {
      s.steerAssist = !s.steerAssist;
    });
  });
  document.getElementById('toggle-auto-trans')?.addEventListener('click', () => {
    updateSettings((s) => {
      s.autoTransmission = !s.autoTransmission;
    });
  });
  document.getElementById('toggle-driving-line')?.addEventListener('click', () => {
    updateSettings((s) => {
      s.drivingLine = !s.drivingLine;
    });
  });
  document.getElementById('toggle-telemetry')?.addEventListener('click', () => {
    updateSettings((s) => {
      s.debugTelemetry = !s.debugTelemetry;
    });
  });
  document.getElementById('toggle-reduce-motion')?.addEventListener('click', () => {
    updateSettings((s) => {
      s.reduceMotion = !s.reduceMotion;
    });
  });

  const syncSettingsWithoutRedraw = () => {
    saveDriverSettings(state.settings);
    audio.setVolumes(state.settings.volumes);
    raceEngine?.setDriverSettings(state.settings);
  };

  const steerSlider = document.getElementById('slider-steer') as HTMLInputElement | null;
  steerSlider?.addEventListener('input', () => {
    state.settings.steerSensitivity = Number(steerSlider.value) || 1.0;
    const lbl = document.getElementById('val-steer-sens');
    if (lbl) lbl.textContent = `${state.settings.steerSensitivity.toFixed(2)}x`;
    syncSettingsWithoutRedraw();
  });

  const respSlider = document.getElementById('slider-steer-response') as HTMLInputElement | null;
  respSlider?.addEventListener('input', () => {
    state.settings.steerResponse = Number(respSlider.value) || 1.0;
    const lbl = document.getElementById('val-steer-resp');
    if (lbl) lbl.textContent = `${state.settings.steerResponse.toFixed(2)}x`;
    syncSettingsWithoutRedraw();
  });

  const dzSlider = document.getElementById('slider-deadzone') as HTMLInputElement | null;
  dzSlider?.addEventListener('input', () => {
    state.settings.controllerDeadzone = Number(dzSlider.value) || 0.07;
    const lbl = document.getElementById('val-ctrl-dz');
    if (lbl) lbl.textContent = `${Math.round(state.settings.controllerDeadzone * 100)}%`;
    syncSettingsWithoutRedraw();
  });

  const throtSlider = document.getElementById('slider-throttle') as HTMLInputElement | null;
  const brkSlider = document.getElementById('slider-brake') as HTMLInputElement | null;
  const updatePedalLabel = () => {
    const lbl = document.getElementById('val-pedal-sens');
    if (lbl) {
      lbl.textContent = `${state.settings.throttleSensitivity.toFixed(2)}x / ${state.settings.brakeSensitivity.toFixed(2)}x`;
    }
  };
  throtSlider?.addEventListener('input', () => {
    state.settings.throttleSensitivity = Number(throtSlider.value) || 1.0;
    updatePedalLabel();
    syncSettingsWithoutRedraw();
  });
  brkSlider?.addEventListener('input', () => {
    state.settings.brakeSensitivity = Number(brkSlider.value) || 1.0;
    updatePedalLabel();
    syncSettingsWithoutRedraw();
  });

  document.querySelectorAll<HTMLInputElement>('[data-vol]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const bus = inp.dataset.vol as keyof DriverSettings['volumes'];
      state.settings.volumes[bus] = Number(inp.value);
      const lbl = document.querySelector<HTMLElement>(`[data-vol-label="${bus}"]`);
      if (lbl) lbl.textContent = `${Math.round(state.settings.volumes[bus] * 100)}%`;
      syncSettingsWithoutRedraw();
    });
  });
  document.getElementById('btn-close-drawer')?.addEventListener('click', () => {
    state.drawerOpen = false;
    state.draftCar = structuredClone(state.activeCar);
    showroom?.setCar(state.activeCar);
    renderUI();
  });
  document.getElementById('btn-save-car')?.addEventListener('click', () => void saveDraftBuild());
  document.getElementById('btn-new-car')?.addEventListener('click', () => void createNewBlankCar());
  document.getElementById('btn-lobby-go')?.addEventListener('click', forceStartLobbyNow);
  document.getElementById('btn-lobby-cancel')?.addEventListener('click', cancelLobby);

  document.querySelectorAll<HTMLElement>('[data-cam-preset]').forEach((el) => {
    el.addEventListener('click', () => {
      const p = el.dataset.camPreset as ShowcaseCameraPreset;
      state.showcasePreset = p;
      showroom?.setCameraPreset(p);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-track]').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedTrack = el.dataset.track as TrackId;
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-race-dist]').forEach((el) => {
    el.addEventListener('click', () => {
      state.raceDistanceMode = el.dataset.raceDist === 'endurance' ? 'endurance' : 'standard';
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-open-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.drawerOpen = true;
      state.drawerTab = el.dataset.openTab as DrawerTab;
      state.draftCar = structuredClone(state.activeCar);
      if (state.drawerTab === 'tires') {
        state.showcasePreset = 'wheel';
        showroom?.setCameraPreset('wheel');
      }
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.drawerTab = el.dataset.tab as DrawerTab;
      if (state.drawerTab === 'tires') {
        state.showcasePreset = 'wheel';
        showroom?.setCameraPreset('wheel');
      }
      renderUI();
    });
  });

  const nameInput = document.getElementById('car-name-input') as HTMLInputElement | null;
  nameInput?.addEventListener('input', () => {
    state.draftCar.name = nameInput.value.slice(0, 48);
  });

  document.querySelectorAll<HTMLElement>('[data-paint]').forEach((el) => {
    el.addEventListener('click', () => {
      state.draftCar.bodyConfig.paintColor = el.dataset.paint!;
      showroom?.setCar(state.draftCar);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-accent]').forEach((el) => {
    el.addEventListener('click', () => {
      state.draftCar.bodyConfig.accentColor = el.dataset.accent!;
      showroom?.setCar(state.draftCar);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-livery]').forEach((el) => {
    el.addEventListener('click', () => {
      state.draftCar.bodyConfig.livery = el.dataset.livery as CarBuild['bodyConfig']['livery'];
      showroom?.setCar(state.draftCar);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-bumper]').forEach((el) => {
    el.addEventListener('click', () => {
      state.draftCar.bodyConfig.bumperStyle = el.dataset.bumper as CarBuild['bodyConfig']['bumperStyle'];
      showroom?.setCar(state.draftCar);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-exhaust]').forEach((el) => {
    el.addEventListener('click', () => {
      state.draftCar.bodyConfig.exhaustStyle = el.dataset.exhaust as CarBuild['bodyConfig']['exhaustStyle'];
      state.showcasePreset = 'rear';
      showroom?.setCameraPreset('rear');
      showroom?.setCar(state.draftCar);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-tint]').forEach((el) => {
    el.addEventListener('click', () => {
      state.draftCar.bodyConfig.windowTint = el.dataset.tint as CarBuild['bodyConfig']['windowTint'];
      showroom?.setCar(state.draftCar);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-headlight]').forEach((el) => {
    el.addEventListener('click', () => {
      state.draftCar.bodyConfig.headlightTint = el.dataset.headlight as CarBuild['bodyConfig']['headlightTint'];
      state.showcasePreset = 'front';
      showroom?.setCameraPreset('front');
      showroom?.setCar(state.draftCar);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-caliper]').forEach((el) => {
    el.addEventListener('click', () => {
      state.draftCar.bodyConfig.caliperColor = el.dataset.caliper!;
      state.showcasePreset = 'wheel';
      showroom?.setCameraPreset('wheel');
      showroom?.setCar(state.draftCar);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-ride]').forEach((el) => {
    el.addEventListener('click', () => {
      state.draftCar.bodyConfig.rideHeight = Number(el.dataset.ride);
      showroom?.setCar(state.draftCar);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-width]').forEach((el) => {
    el.addEventListener('click', () => {
      state.draftCar.bodyConfig.bodyWidth = Number(el.dataset.width);
      showroom?.setCar(state.draftCar);
      renderUI();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-chassis]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.chassis as ChassisId;
      const price = Number(el.dataset.price || 0);
      void purchasePart(`chassis:${id}`, price, () => {
        state.draftCar = createPresetCarForChassis(id, state.draftCar);
      });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-finish]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.finish as CarBuild['bodyConfig']['finish'];
      const price = Number(el.dataset.price || 0);
      void purchasePart(`finish:${id}`, price, () => {
        state.draftCar.bodyConfig.finish = id;
      });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-spoiler]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.spoiler as CarBuild['bodyConfig']['spoiler'];
      const price = Number(el.dataset.price || 0);
      void purchasePart(`spoiler:${id}`, price, () => {
        state.draftCar.bodyConfig.spoiler = id;
      });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-splitter]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.splitter as CarBuild['bodyConfig']['frontSplitter'];
      const price = Number(el.dataset.price || 0);
      void purchasePart(`splitter:${id}`, price, () => {
        state.draftCar.bodyConfig.frontSplitter = id;
      });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-diffuser]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.diffuser as CarBuild['bodyConfig']['diffuser'];
      const price = Number(el.dataset.price || 0);
      void purchasePart(`diffuser:${id}`, price, () => {
        state.draftCar.bodyConfig.diffuser = id;
      });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-rim]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.rim as CarBuild['bodyConfig']['rimStyle'];
      const price = Number(el.dataset.price || 0);
      void purchasePart(`rim:${id}`, price, () => {
        state.draftCar.bodyConfig.rimStyle = id;
      });
    });
  });

  document.querySelectorAll<HTMLElement>('[data-tire]').forEach((el) => {
    el.addEventListener('click', () => void buyOrEquipTire(el.dataset.tire!));
  });

  document.querySelectorAll<HTMLElement>('[data-upgrade]').forEach((el) => {
    el.addEventListener('click', () => void buyUpgrade(el.dataset.upgrade as keyof UpgradeLevels));
  });

  document.querySelectorAll<HTMLElement>('[data-select-car]').forEach((el) => {
    el.addEventListener('click', async () => {
      const found = state.cars.find((c) => c.id === el.dataset.selectCar);
      if (!found) return;
      state.activeCar = structuredClone(found);
      state.draftCar = structuredClone(found);
      showroom?.setCar(state.activeCar);
      if (state.user && state.profile) {
        state.profile.activeCarId = found.id;
        await setActiveCar(found.id);
      }
      renderUI();
    });
  });
}

renderUI();

// Auto-join friend room if opened via ?room=XXXX WhatsApp / share link
(function checkUrlRoomInviteOnBoot(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    const inviteCode = (params.get('room') || '').replace(/\D+/g, '').slice(0, 4);
    if (inviteCode.length === 4) {
      params.delete('room');
      const qs = params.toString();
      const cleanUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', cleanUrl);
      state.lobbyJoinCodeDraft = inviteCode;
      window.setTimeout(() => {
        void joinPrivateFriendRoom(inviteCode);
      }, 220);
    }
  } catch {
    // ignore URL parse errors
  }
})();

