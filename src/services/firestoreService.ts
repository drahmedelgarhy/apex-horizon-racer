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

export async function createCarBuild(name?: string, paintColor?: string): Promise<CarBuild> {
  const res = await apiFetch<{ car: CarBuild }>('/api/cars', {
    method: 'POST',
    body: JSON.stringify({ name, bodyConfig: paintColor ? { paintColor } : undefined })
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
