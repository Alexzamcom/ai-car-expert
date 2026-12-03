import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmedStop, diagnosticExport, learnDistance, reliable, resetProfile, rollbackProfile, type MeasurementSource, type Profile, type Trip, type VioMeasurement } from '../../src/lib/vio/model';
import { VioSession } from '../../src/lib/vio/session';
import { readProfiles, readSamples, readTrips, saveFeedback, saveProfile, saveTrip } from '../../src/lib/vio/storage';

const profile: Profile = { id: 'car-one', vehicle: 'Приватне авто', mount: 'Панель', scale: 1, ratios: [] };
const trip: Trip = {
  id: 'trip-one', profileId: profile.id, scale: 1, startedAt: 12345, durationMs: 100000,
  rawM: 1000, correctedM: 1000, trackedMs: 96000, gaps: 0, samples: 180, ended: true,
};
const sample: VioMeasurement = {
  at: 5000, distanceM: 15, speedMps: 8, turnDeg: 18, headingDeg: 25, quality: 'tracking',
  reason: '', stopped: false, gaps: 0, pose: { xM: 4, yM: 1, zM: 15, yawDeg: 25 },
  fps: 25, cpuPct: 42, memoryMiB: 100, thermal: 0, batteryC: 30, batteryCurrentMa: -300,
};

afterEach(() => vi.restoreAllMocks());

describe('VIO calibration', () => {
  it('needs several independent trips and bounds changes without rewriting historical estimates', () => {
    const once = learnDistance(profile, trip, 1120);
    const twice = learnDistance(once, trip, 1100);
    const updated = learnDistance(twice, trip, 1120);
    expect(once.scale).toBe(1);
    expect(twice.scale).toBe(1);
    expect(updated.scale).toBeCloseTo(1.02);
    expect(updated.ratios).toHaveLength(3);
    expect(trip.correctedM).toBe(1000);
    expect(learnDistance(updated, trip, 960)).toBe(updated);
    expect(rollbackProfile(updated)).toEqual({ ...twice, previous: undefined });
    const reset = resetProfile(updated);
    expect(reset.scale).toBe(1);
    expect(reset.ratios).toEqual([]);
    expect(rollbackProfile(reset)).toMatchObject({ scale: updated.scale, ratios: updated.ratios });
  });

  it('rejects invalid answers, short routes, tracking gaps, interruption and other profiles', () => {
    for (const actual of [0, 10000, Infinity, NaN]) expect(learnDistance(profile, trip, actual)).toBe(profile);
    for (const changes of [{ trackedMs: 60000 }, { gaps: 1 }, { reason: 'thermal' }, { rawM: 200 }, { profileId: 'other' }, { ended: false }]) {
      expect(learnDistance(profile, { ...trip, ...changes }, 1100)).toBe(profile);
    }
  });

  it('requires consecutive fresh zero-speed observations for feedback', () => {
    const stop = new ConfirmedStop();
    for (const at of [1000, 2000, 3000, 4000]) stop.observe(at, 0);
    expect(stop.confirmed(4000)).toBe(true);
    expect(stop.confirmed(7000)).toBe(false);
    stop.observe(5100, 5);
    stop.observe(5200, 0);
    stop.observe(8200, 0);
    expect(stop.confirmed(8200)).toBe(false);
    stop.observe(9100, null);
    expect(stop.confirmed(9200)).toBe(false);
  });
});

describe('VIO trip integration', () => {
  it('records two streams, closes on interruption, persists a trip, and exports only allowed fields', async () => {
    let receive: (sample: VioMeasurement) => void = () => {};
    let failure: (reason: string) => void = () => {};
    const stop = vi.fn(async () => {});
    const source: MeasurementSource<VioMeasurement> = {
      start: vi.fn(async (_id, report, interrupt) => {
        receive = report;
        failure = interrupt;
        return stop;
      }),
    };
    const onTrip = vi.fn();
    const onError = vi.fn();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1500);
    const session = new VioSession({ source, persist: saveTrip, onTrip, onError });
    session.start('vio-session', { ...profile, scale: 1.05 }, 150000, 1000);
    await Promise.resolve();
    receive(sample);
    clock.mockReturnValue(2000);
    receive({ ...sample, at: 5500, distanceM: 19 });
    failure('thermal');
    receive({ ...sample, at: 6000, distanceM: 50 });
    session.finish(2500);
    await session.settled();

    expect(source.start).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onTrip).toHaveBeenCalledOnce();
    const stored = (await readTrips()).find(({ id }) => id === 'vio-session')!;
    expect(stored).toMatchObject({ reason: 'thermal', ended: true, samples: 2, rawM: 19, trackedMs: 500 });
    expect(reliable(stored)).toBe(false);
    const saved = await readSamples(stored.id);
    expect(saved[0].raw.pose).toEqual(sample.pose);
    expect(saved[0].corrected).toEqual({ distanceM: 15 * 1.05 });
    expect(saved[0].raw.speedMps).toBe(8);
    const exported = diagnosticExport({ ...stored, feedback: { comment: 'Приватний коментар' } }, saved);
    const serialized = JSON.stringify(exported);
    for (const excluded of [stored.id, profile.id, 'Приватний коментар', 'pose', 'headingDeg', 'startedAt']) {
      expect(serialized).not.toContain(excluded);
    }
    expect(exported.measurements[0]).toMatchObject({ offsetMs: 500, rawDistanceM: 15, correctedDistanceM: 15 * 1.05 });
  });

  it('commits feedback and profile updates together and accepts only one answer per trip', async () => {
    const other = { ...profile, id: 'different-mount' };
    await saveProfile(profile);
    await saveProfile(other);
    await saveTrip(trip);
    await Promise.all([
      saveFeedback(trip.id, { actualM: 1100, comment: 'Показник одометра' }),
      saveFeedback(trip.id, { actualM: 1150 }),
    ]);
    await saveTrip({ ...trip, id: 'skipped' });
    await saveFeedback('skipped', {});
    expect((await readTrips()).find(({ id }) => id === trip.id)?.feedback).toEqual({ actualM: 1100, comment: 'Показник одометра' });
    expect((await readTrips()).find(({ id }) => id === 'skipped')?.feedback).toEqual({});
    expect((await readProfiles()).find(({ id }) => id === profile.id)?.ratios).toEqual([1.1]);
    expect((await readProfiles()).find(({ id }) => id === other.id)).toEqual(other);
  });
});
