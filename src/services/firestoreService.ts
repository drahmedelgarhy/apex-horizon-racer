import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  type Unsubscribe
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType, signInWithGoogle } from '../firebase';
import type { CarBuild, TrackId, UpgradeLevels } from '../game/catalog';

export interface DriverProfile {
  uid: string;
  email?: string;
  isAdmin?: boolean;
  role?: 'owner_admin' | 'driver' | string;
  displayName: string;
  credits: number;
  xp: number;
  level: number;
  activeCarId: string;
  ownedTires: string[];
  ownedParts: string[];
  racesCompleted: number;
  wins: number;
  bestSkillChain: number;
}

export interface RaceResultRecord {
  id?: string;
  ownerId: string;
  driverName: string;
  trackId: TrackId;
  carName: string;
  chassis: string;
  pi: number;
  tier: string;
  finishTimeMs: number;
  position: number;
  skillScore: number;
  maxMultiplier: number;
  creditsEarned: number;
  xpEarned: number;
  isOnline: boolean;
  opponentsCount: number;
}

export interface AdminActiveRoomSummary {
  id: string;
  isPrivate: boolean;
  roomCode: string | null;
  trackId: TrackId;
  state: string;
  avgPi: number;
  playersCount: number;
  players: Array<{
    uid: string;
    displayName: string;
    chassis: string;
    pi: number;
    isGuest: boolean;
  }>;
}

export interface AdminPlayerRow extends DriverProfile {
  carsCount: number;
  updatedAtMs: number;
}

export interface AdminLedgerRow {
  id: string;
  uid: string;
  type: string;
  delta: number;
  balanceAfter: number;
  reason: string;
  createdAtMs: number;
}

export interface AdminOverviewData {
  stats: {
    totalProfiles: number;
    totalCars: number;
    totalRaceResults: number;
    activeRoomsCount: number;
    onlinePlayersCount: number;
    databaseId: string;
  };
  activeRooms: AdminActiveRoomSummary[];
  players: AdminPlayerRow[];
  leaderboard: Array<{
    id: string;
    ownerId: string;
    driverName: string;
    trackId: TrackId;
    carName: string;
    chassis: string;
    pi: number;
    tier: string;
    finishTimeMs: number;
    position: number;
    skillScore: number;
    isOnline: boolean;
    createdAtMs: number;
  }>;
  ledger: AdminLedgerRow[];
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required');
  const token = await user.getIdToken();
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function ensureAuthenticatedUser() {
  if (auth.currentUser) return auth.currentUser;
  const res = await signInWithGoogle();
  return res.user;
}

export async function ensureProfileAndCars(): Promise<{
  profile: DriverProfile;
  cars: CarBuild[];
}> {
  return apiFetch<{ profile: DriverProfile; cars: CarBuild[] }>('/api/bootstrap');
}

export async function setActiveCar(carId: string): Promise<void> {
  await apiFetch('/api/profile/active-car', {
    method: 'POST',
    body: JSON.stringify({ carId })
  });
}

export async function createCarBuild(name?: string, paintColor?: string, presetCar?: CarBuild): Promise<CarBuild> {
  const res = await apiFetch<{ car: CarBuild }>('/api/cars', {
    method: 'POST',
    body: JSON.stringify({
      name,
      bodyConfig: paintColor ? { paintColor } : undefined,
      presetCar
    })
  });
  return res.car;
}

export async function saveCarBuild(car: CarBuild): Promise<CarBuild> {
  const res = await apiFetch<{ car: CarBuild }>(`/api/cars/${encodeURIComponent(car.id)}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: car.name,
      chassis: car.chassis,
      tireId: car.tireId,
      upgrades: car.upgrades,
      bodyConfig: car.bodyConfig
    })
  });
  return res.car;
}

export async function purchasePartApi(partKey: string): Promise<DriverProfile> {
  const res = await apiFetch<{ profile: DriverProfile }>('/api/shop/part', {
    method: 'POST',
    body: JSON.stringify({ partKey })
  });
  return res.profile;
}

export async function purchaseTireApi(tireId: string, carId: string): Promise<{ profile: DriverProfile; car: CarBuild }> {
  return apiFetch<{ profile: DriverProfile; car: CarBuild }>('/api/shop/tire', {
    method: 'POST',
    body: JSON.stringify({ tireId, carId })
  });
}

export async function purchaseUpgradeApi(
  carId: string,
  key: keyof UpgradeLevels
): Promise<{ profile: DriverProfile; car: CarBuild }> {
  return apiFetch<{ profile: DriverProfile; car: CarBuild }>('/api/shop/upgrade', {
    method: 'POST',
    body: JSON.stringify({ carId, key })
  });
}

export async function startRaceSessionApi(opts: {
  trackId: TrackId;
  carId: string;
  isOnline: boolean;
  opponentsCount: number;
}): Promise<string> {
  const res = await apiFetch<{ sessionId: string }>('/api/races/start', {
    method: 'POST',
    body: JSON.stringify(opts)
  });
  return res.sessionId;
}

export interface RaceRewardBreakdown {
  participation: number;
  placement: number;
  cleanBonus: number;
  onlineBonus: number;
}

export async function finishRaceSessionApi(payload: {
  sessionId: string;
  finishTimeMs: number;
  position: number;
  skillScore: number;
  maxMultiplier: number;
}): Promise<{
  profile: DriverProfile;
  creditsEarned: number;
  rewardBreakdown?: RaceRewardBreakdown;
  xpEarned: number;
  resultId: string;
}> {
  return apiFetch('/api/races/finish', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

// ─── Owner Admin Console Client APIs ─────────────────────────────────────────

export async function fetchAdminOverviewApi(): Promise<AdminOverviewData> {
  return apiFetch<AdminOverviewData>('/api/admin/overview');
}

export async function adminTuneCarApi(carId: string, mode: 'max' | 'stock'): Promise<{ car: CarBuild }> {
  return apiFetch<{ car: CarBuild }>('/api/admin/self/tune-car', {
    method: 'POST',
    body: JSON.stringify({ carId, mode })
  });
}

export async function adminSpawnAllFleetApi(
  presets: CarBuild[],
  maxed: boolean
): Promise<{ profile: DriverProfile; cars: CarBuild[] }> {
  return apiFetch<{ profile: DriverProfile; cars: CarBuild[] }>('/api/admin/self/spawn-fleet', {
    method: 'POST',
    body: JSON.stringify({ presets, maxed })
  });
}

export async function adminGrantPlayerApi(payload: {
  targetUid: string;
  creditsDelta?: number;
  setCredits?: number;
  setLevel?: number;
  unlockAll?: boolean;
}): Promise<{ profile: DriverProfile }> {
  return apiFetch<{ profile: DriverProfile }>('/api/admin/players/grant', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function adminRoomActionApi(
  roomId: string,
  action: 'force_start' | 'close_room'
): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>('/api/admin/rooms/action', {
    method: 'POST',
    body: JSON.stringify({ roomId, action })
  });
}

export async function adminDeleteLeaderboardEntryApi(resultId: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/api/admin/leaderboard/${encodeURIComponent(resultId)}`, {
    method: 'DELETE'
  });
}

export function subscribeLeaderboard(
  onData: (rows: RaceResultRecord[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'race_results'), orderBy('finishTimeMs', 'asc'), limit(25));
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs.map((d) => {
        const x = d.data();
        return {
          id: d.id,
          ownerId: String(x.ownerId),
          driverName: String(x.driverName || 'Driver'),
          trackId: x.trackId as TrackId,
          carName: String(x.carName || 'Car'),
          chassis: String(x.chassis || 'valkyrie'),
          pi: Number(x.pi || 600),
          tier: String(x.tier || 'B'),
          finishTimeMs: Number(x.finishTimeMs || 0),
          position: Number(x.position || 1),
          skillScore: Number(x.skillScore || 0),
          maxMultiplier: Number(x.maxMultiplier || 1),
          creditsEarned: Number(x.creditsEarned || 0),
          xpEarned: Number(x.xpEarned || 0),
          isOnline: Boolean(x.isOnline),
          opponentsCount: Number(x.opponentsCount || 5)
        };
      });
      onData(rows);
    },
    (err) => {
      if (onError) onError(err);
      handleFirestoreError(err, OperationType.LIST, 'race_results');
    }
  );
}
