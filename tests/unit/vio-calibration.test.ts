import { describe, expect, it } from 'vitest';
import { neutralCalibration, odometerMeters, trainDistance } from '../../src/lib/vioCalibration';

const trip = { rawM: 1000, durationMs: 90_000, trackingMs: 86_000, gaps: 0, complete: true };

describe('local VIO distance calibration', () => {
  it('accepts metric comma notation and rejects invalid odometer entries', () => {
    expect(odometerMeters(' 1,237 ')).toBe(1237);
    for (const value of ['0', '-1', '1e3', 'NaN', '1.23456']) expect(odometerMeters(value)).toBeNull();
  });

  it('waits for three trips and applies a capped adjustment with rollback', () => {
    const a = trainDistance(neutralCalibration, trip, 1200)!;
    const b = trainDistance(a, trip, 1180)!;
    const c = trainDistance(b, trip, 1190)!;
    expect(a.scale).toBe(1);
    expect(b.scale).toBe(1);
    expect(c.scale).toBeCloseTo(1.02);
    expect(c.previous).toEqual({ scale: 1, ratios: [1.2, 1.18] });
    expect(neutralCalibration.ratios).toEqual([]);
    expect(trainDistance(c, trip, 1000)).toBeNull();
  });

  it('rejects short, interrupted, weak, implausible and non-finite reference trips', () => {
    for (const sample of [{ ...trip, rawM: 79.76 }, { ...trip, gaps: 1 }, { ...trip, trackingMs: 70_000 },
      { ...trip, durationMs: 20_000 }, { ...trip, complete: false }]) {
      expect(trainDistance(neutralCalibration, sample, 1000)).toBeNull();
    }
    expect(trainDistance(neutralCalibration, trip, 1400)).toBeNull();
    expect(trainDistance(neutralCalibration, trip, Infinity)).toBeNull();
  });
});
