import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { nativePosition } from './geo/nativePosition';
import type { DrivingMeasurement } from './geo/hybridPosition';
import { createStore, uid } from './store';
import { neutralCalibration, trainDistance, type Calibration, type CalibrationEvidence } from './vioCalibration';

type Imu = { ns: number; xyz: [number, number, number] };
export type VioSample = {
  tripId: string; at: number; ns: number; coveredM: number; speedMps: number | null;
  stopped: boolean | null; headingDeg: number | null; turnDeg: number | null;
  quality: 'tracking' | 'limited' | 'unavailable'; reason: string; gaps: number;
  pose?: [number, number, number, number]; accelerometer: Imu | null; gyroscope: Imu | null;
  fps: number; cpu: number; pssMiB: number; thermal: number; batteryC: number | null; batteryPct: number | null;
};
type RedactedPosition = Omit<Extract<DrivingMeasurement, { kind: 'position' }>['data'], 'lat' | 'lon'>;
export type DiagnosticMeasurement =
  | { source: 'vio'; at: number; raw: Omit<VioSample, 'accelerometer' | 'gyroscope'>; correctedM: number }
  | { source: 'gnss'; at: number; data: RedactedPosition }
  | { source: 'imu'; at: number; accelerometer: Imu | null; gyroscope: Imu | null }
  | { source: 'obd'; at: number; data: Extract<DrivingMeasurement, { kind: 'odometer' }>['data'] };
interface NativeVio {
  prepare(): Promise<{ ready: boolean }>;
  start(options: { tripId: string }): Promise<{ camera: boolean; reason?: string }>;
  stop(): Promise<void>;
  addListener(event: 'sample', fn: (sample: VioSample) => void): Promise<PluginListenerHandle>;
  addListener(event: 'paused', fn: () => void): Promise<PluginListenerHandle>;
}
export const nativeVio = registerPlugin<NativeVio>('VioDiagnostics');
export const usesVio = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('VioDiagnostics');
export const vioPrefs = createStore({ enabled: false, car: 'Автомобіль', mount: 'Кріплення 1' }, 'vio-prefs-v1');
export const vioCalibration = createStore<Record<string, Calibration>>({}, 'vio-calibration-v1');
export const vioAutonomousDriving = createStore(false);
export const vioRuntime = createStore({ active: false, message: '' });
export const profileKey = ({ car, mount }: { car: string; mount: string }) => JSON.stringify([car.trim(), mount.trim()]);

export type VioTrip = CalibrationEvidence & {
  id: string; profile: string; started: number; ended: number | null; scale: number;
  stopped: boolean; feedback?: { actualM: number | null; comment: string; calibrated: boolean };
};
const MAX_TRIPS = 20;
const MAX_ROWS = 36000;
export const vioTrips = createStore<VioTrip[]>([], 'vio-trips-v1');
let db: Promise<IDBDatabase> | undefined;

function database() {
  return db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('ace-vio-v1', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('samples', { autoIncrement: true }).createIndex('tripId', 'tripId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch(error => { db = undefined; throw error; });
}

async function writeRows(id: string, rows: DiagnosticMeasurement[]) {
  const store = (await database()).transaction('samples', 'readwrite').objectStore('samples');
  await new Promise<void>((resolve, reject) => {
    store.transaction.oncomplete = () => resolve();
    store.transaction.onabort = () => reject(store.transaction.error);
    rows.forEach(row => store.add({ tripId: id, row }));
  });
}

async function trimRows(ids: string[]) {
  const store = (await database()).transaction('samples', 'readwrite').objectStore('samples');
  for (const id of ids) {
    const scan = store.index('tripId').openKeyCursor(IDBKeyRange.only(id));
    scan.onsuccess = () => {
      if (!scan.result) return;
      store.delete(scan.result.primaryKey);
      scan.result.continue();
    };
  }
}

export async function exportVioTrip(trip: VioTrip) {
  const store = (await database()).transaction('samples').objectStore('samples');
  const rows = await new Promise<{ row: DiagnosticMeasurement }[]>((resolve, reject) => {
    const req = store.index('tripId').getAll(trip.id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  // Profile names, comments and absolute positions are omitted from the export.
  const { profile: _, feedback, id: _id, started, ended: _end, ...rest } = trip;
  const measurements = rows.map(({ row }) => {
    const { at, ...data } = row;
    if (data.source === 'vio') {
      const { tripId: _trip, at: _at, ...raw } = data.raw;
      return { ...data, raw, elapsedMs: at - started };
    }
    if (data.source === 'gnss') {
      const { at: _fixTime, ...fix } = data.data;
      return { ...data, data: fix, elapsedMs: at - started };
    }
    return { ...data, elapsedMs: at - started };
  });
  await nativePosition.exportDiagnostics({ json: JSON.stringify({
    schema: 'ace-vio-trip/1', ...rest, feedback: feedback && { actualM: feedback.actualM, calibrated: feedback.calibrated }, measurements,
  }) });
}

export function saveVioFeedback(trip: VioTrip, actualM: number | null, comment: string) {
  const latest = vioTrips.get().find(item => item.id === trip.id);
  if (!latest || latest.feedback || latest.ended == null) return;
  let calibrated = false;
  if (actualM != null) {
    const current = vioCalibration.get()[latest.profile] ?? neutralCalibration;
    const update = trainDistance(current, latest, actualM);
    calibrated = update != null;
    if (update) vioCalibration.set(profiles => ({ ...profiles, [latest.profile]: update }));
  }
  vioTrips.set(trips => trips.map(item => item.id === trip.id
    ? { ...item, feedback: { actualM, comment: comment.trim().slice(0, 500), calibrated } } : item));
}

function persist(trip: VioTrip) {
  vioTrips.set(trips => [trip, ...trips.filter(item => item.id !== trip.id)].slice(0, MAX_TRIPS));
}

export function watchVioTrip(isGuiding: () => boolean, subscribe: (listener: () => void) => () => void) {
  if (!usesVio()) return () => {};
  let active: VioTrip | null = null;
  let listeners: PluginListenerHandle[] = [];
  let queue = Promise.resolve();
  let writes = Promise.resolve();
  let closed = false;
  vioTrips.set(items => items.map(item => item.ended == null
    ? { ...item, ended: item.started + item.durationMs, complete: false } : item));
  let previousAt = 0;
  let previousQuality = '';
  let count = 0;
  let lastGnss = 0;
  let pending: DiagnosticMeasurement[] = [];
  let lastFlush = 0;
  let incomplete = false;
  const flush = () => {
    const trip = active;
    if (!trip || !pending.length) return;
    const batch = pending;
    pending = [];
    writes = writes.then(() => writeRows(trip.id, batch)).catch(() => {
      incomplete = true;
      vioRuntime.set({ active: true, message: 'Не вдалося зберегти частину вимірювань' });
    });
  };
  const append = (row: DiagnosticMeasurement) => {
    if (count >= MAX_ROWS) { incomplete = true; return; }
    count++;
    pending.push(row);
    if (row.at - lastFlush >= 2000 || pending.length >= 12) {
      lastFlush = row.at;
      flush();
    }
  };
  const finish = async (complete: boolean) => {
    if (!active) return;
    const trip = active;
    flush();
    active = null;
    await nativeVio.stop().catch(() => {});
    await writes;
    const ended = Date.now();
    persist({ ...trip, ended, durationMs: ended - trip.started, complete: complete && !incomplete });
    vioRuntime.set({ active: false, message: '' });
  };
  const mayRecord = () => !closed && vioPrefs.get().enabled && isGuiding() && document.visibilityState !== 'hidden';
  const sync = () => {
    queue = queue.then(async () => {
      if (!mayRecord()) {
        await finish(!closed && vioPrefs.get().enabled && !isGuiding());
        return;
      }
      if (active) return;
      if (!listeners.length) {
        try {
          listeners.push(await nativeVio.addListener('sample', sample => {
            if (!active || sample.tripId !== active.id) return;
            const dt = sample.at - previousAt;
            const tracking = sample.quality === 'tracking' && previousQuality === 'tracking' && dt > 0 && dt <= 850;
            active = {
              ...active, rawM: sample.coveredM, gaps: Math.max(active.gaps, sample.gaps),
              trackingMs: active.trackingMs + (tracking ? dt : 0), stopped: sample.stopped === true,
            };
            if (sample.at - active.started >= active.durationMs + 5000) {
              active.durationMs = sample.at - active.started;
              persist(active);
            }
            previousAt = sample.at;
            previousQuality = sample.quality;
            const { accelerometer, gyroscope, ...raw } = sample;
            append({ source: 'vio', at: sample.at, raw, correctedM: sample.coveredM * active.scale });
            if (accelerometer || gyroscope) append({ source: 'imu', at: sample.at, accelerometer, gyroscope });
            if (sample.quality === 'unavailable') vioRuntime.set({ active: true, message: 'VIO: вимірювання недоступне' });
            else vioRuntime.set({ active: true, message: 'VIO: запис діагностики' });
          }));
          listeners.push(await nativeVio.addListener('paused', () => {
            queue = queue.then(() => finish(false));
          }));
          listeners.push(await nativePosition.addListener('position', sample => {
            if (!active || (sample.source !== 'gps' && sample.source !== 'fused')) return;
            const now = Date.now();
            if (now - lastGnss < 400) return;
            lastGnss = now;
            const { lat: _, lon: _lon, ...data } = sample;
            append({ source: 'gnss', at: now, data });
          }));
        } catch (error) {
          for (const item of listeners.splice(0)) await item.remove().catch(() => {});
          throw error;
        }
      }
      if (!mayRecord()) return;
      const profile = profileKey(vioPrefs.get());
      const started = Date.now();
      const remove = vioTrips.get().slice(MAX_TRIPS - 1).map(t => t.id);
      void trimRows(remove).catch(() => {});
      active = { id: uid(), profile, started, ended: null, scale: vioCalibration.get()[profile]?.scale ?? 1,
        rawM: 0, durationMs: 0, trackingMs: 0, gaps: 0, stopped: false, complete: false };
      previousAt = lastFlush = lastGnss = count = 0;
      previousQuality = '';
      incomplete = false;
      persist(active);
      const status = await nativeVio.start({ tripId: active.id });
      vioRuntime.set({ active: true, message: status.camera ? 'VIO: очікування відстеження' : 'Камера або ARCore недоступні' });
    }).catch(async () => {
      await finish(false);
      vioRuntime.set({ active: false, message: 'Не вдалося розпочати запис VIO' });
    });
  };
  const off = [subscribe(sync), vioPrefs.subscribe(sync)];
  document.addEventListener('visibilitychange', sync);
  sync();
  return () => {
    closed = true;
    off.forEach(fn => fn());
    document.removeEventListener('visibilitychange', sync);
    queue = queue.then(async () => {
      await finish(false);
      for (const item of listeners) await item.remove().catch(() => {});
    });
  };
}
