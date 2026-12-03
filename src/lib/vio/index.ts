import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { createStore, uid } from '../store';
import type { MeasurementSource, Profile, Trip, VioMeasurement } from './model';
import { VioSession } from './session';
import { readProfiles, readTrips, saveTrip } from './storage';

interface NativeVio {
  prepare(): Promise<void>;
  start(opts: { id: string }): Promise<void>;
  stop(opts: { id: string }): Promise<void>;
  addListener(event: 'sample', receive: (sample: VioMeasurement & { id: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'interrupted', receive: (event: { id: string; reason: string }) => void): Promise<PluginListenerHandle>;
}

const native = registerPlugin<NativeVio>('VisualOdometry');
export const hasVio = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('VisualOdometry');
export const vioSettings = createStore({ enabled: false, profileId: '' }, 'vio-settings-v1');
export const vioData = createStore({ trips: [] as Trip[], profiles: [] as Profile[], error: false });

const source: MeasurementSource<VioMeasurement> = {
  async start(id, sample, interrupted) {
    const samples = await native.addListener('sample', ({ id: current, ...value }) => {
      if (current === id) sample(value);
    });
    let interruptions: PluginListenerHandle | undefined;
    const stop = async () => {
      await Promise.allSettled([native.stop({ id }), samples.remove(), interruptions?.remove()]);
    };
    try {
      interruptions = await native.addListener('interrupted', (event) => {
        if (event.id === id) interrupted(event.reason);
      });
      await native.start({ id });
      return stop;
    } catch (error) {
      await stop();
      throw error;
    }
  },
};

export async function refreshVio() {
  const [trips, profiles] = await Promise.all([readTrips(), readProfiles()]);
  vioData.set((state) => ({ ...state, profiles, trips: trips.sort((a, b) => b.startedAt - a.startedAt) }));
}

export const reportVioStorageError = () => vioData.set((state) => ({ ...state, error: true }));
export const vioSession = new VioSession({
  source, persist: saveTrip, onTrip: () => void refreshVio().catch(reportVioStorageError),
  onError: reportVioStorageError,
});

let initializing: Promise<void> | undefined;
export function initializeVio() {
  if (!hasVio()) return Promise.resolve();
  return initializing ??= (async () => {
    const trips = await readTrips();
    for (const trip of trips) {
      if (!trip.ended) await saveTrip({ ...trip, ended: true, reason: trip.reason ?? 'restart' });
    }
    await refreshVio();
  })().catch(reportVioStorageError);
}

export async function enableVio() {
  await native.prepare();
  vioSettings.set((state) => ({ ...state, enabled: true }));
}

let guidanceGeneration = 0;
export function startVioTrip() {
  if (!hasVio() || !vioSettings.get().enabled) return;
  const generation = ++guidanceGeneration;
  const now = Date.now();
  const start = performance.now();
  void initializeVio().then(() => {
    const settings = vioSettings.get();
    if (generation !== guidanceGeneration || !settings.enabled) return;
    const profile = vioData.get().profiles.find((item) => item.id === settings.profileId);
    if (profile) vioSession.start(uid(), profile, now, start);
  });
}

export function finishVioTrip(reason?: string) {
  guidanceGeneration++;
  vioSession.finish(performance.now(), reason);
}

export function disableVio() {
  vioSettings.set((state) => ({ ...state, enabled: false }));
  finishVioTrip('disabled');
}
