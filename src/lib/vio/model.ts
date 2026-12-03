export type MeasurementQuality = 'tracking' | 'limited' | 'unavailable';

export interface DriveMeasurement {
  at: number;
  distanceM: number;
  speedMps: number | null;
  turnDeg: number | null;
  stopped: boolean | null;
  quality: MeasurementQuality;
}

export interface MeasurementSource<T extends DriveMeasurement> {
  start(id: string, sample: (value: T) => void, interrupted: (reason: string) => void): Promise<() => Promise<void>>;
}

export interface VioMeasurement extends DriveMeasurement {
  headingDeg: number | null;
  reason: string;
  gaps: number;
  pose?: { xM: number; yM: number; zM: number; yawDeg: number };
  fps: number;
  cpuPct: number;
  memoryMiB: number;
  thermal: number;
  batteryC: number | null;
  batteryCurrentMa: number | null;
}

export interface Profile {
  id: string;
  vehicle: string;
  mount: string;
  scale: number;
  ratios: number[];
  previous?: { scale: number; ratios: number[] };
}

export interface Trip {
  id: string;
  profileId: string;
  scale: number;
  startedAt: number;
  durationMs: number;
  rawM: number;
  correctedM: number;
  trackedMs: number;
  gaps: number;
  samples: number;
  reason?: string;
  ended: boolean;
  feedback?: { actualM?: number; comment?: string };
}

export interface TripSample {
  id: string;
  offsetMs: number;
  raw: Omit<VioMeasurement, 'at'>;
  corrected: { distanceM: number };
}

export function addSample(trip: Trip, measurement: VioMeasurement, previous: VioMeasurement | undefined, offsetMs: number): Trip {
  const interval = previous ? measurement.at - previous.at : 0;
  const tracked = previous?.quality === 'tracking' && measurement.quality === 'tracking' && interval > 0 && interval <= 900;
  return {
    ...trip,
    durationMs: offsetMs,
    rawM: measurement.distanceM,
    correctedM: measurement.distanceM * trip.scale,
    trackedMs: trip.trackedMs + (tracked ? interval : 0),
    gaps: measurement.gaps,
    samples: trip.samples + 1,
  };
}

export function reliable(trip: Trip): boolean {
  return trip.samples > 0 && !trip.reason && trip.gaps === 0 &&
    trip.durationMs > 0 && trip.trackedMs / trip.durationMs >= .9;
}

export function learnDistance(profile: Profile, trip: Trip, actualM: number): Profile {
  if (profile.id !== trip.profileId || !trip.ended || !reliable(trip) || trip.rawM < 500 || !Number.isFinite(actualM)) return profile;
  const ratio = actualM / trip.rawM;
  if (ratio < .8 || ratio > 1.2) return profile;
  const mid = median(profile.ratios);
  if (profile.ratios.length >= 3 && Math.abs(ratio / mid - 1) > .10) return profile;
  const ratios = [...profile.ratios, ratio].slice(-15);
  const delta = ratios.length < 3 ? 0 : Math.max(-.02, Math.min(.02, (median(ratios) - profile.scale) * .25));
  return { ...profile, ratios, scale: profile.scale + delta, previous: { scale: profile.scale, ratios: profile.ratios } };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

export function resetProfile(profile: Profile): Profile {
  return { ...profile, scale: 1, ratios: [], previous: { scale: profile.scale, ratios: profile.ratios } };
}

export function rollbackProfile(profile: Profile): Profile {
  return profile.previous ? { ...profile, ...profile.previous, previous: undefined } : profile;
}

/** Export allowlist. Excludes the recorded trajectory, identifiers, timestamps and feedback text. */
export function diagnosticExport(trip: Trip, samples: TripSample[]) {
  return {
    schema: 'ace.vio.diagnostics.v1',
    durationMs: trip.durationMs,
    rawDistanceM: trip.rawM,
    correctedDistanceM: trip.correctedM,
    trackedFraction: trip.durationMs > 0 ? Math.min(1, trip.trackedMs / trip.durationMs) : 0,
    gaps: trip.gaps,
    interrupted: Boolean(trip.reason),
    measurements: samples.map(({ offsetMs, raw, corrected }) => ({
      offsetMs,
      rawDistanceM: raw.distanceM,
      correctedDistanceM: corrected.distanceM,
      speedMps: raw.speedMps,
      turnDeg: raw.turnDeg,
      stopped: raw.stopped,
      quality: raw.quality,
      fps: raw.fps,
      cpuPct: raw.cpuPct,
      memoryMiB: raw.memoryMiB,
      thermal: raw.thermal,
      batteryC: raw.batteryC,
      batteryCurrentMa: raw.batteryCurrentMa,
    })),
  };
}

export class ConfirmedStop {
  private since: number | null = null;
  private last = -Infinity;

  observe(at: number, speedMps: number | null) {
    if (at <= this.last) return;
    if (speedMps == null || !Number.isFinite(speedMps) || speedMps < 0 || speedMps > .35) this.since = null;
    else if (at - this.last > 2500 || this.since == null) this.since = at;
    this.last = at;
  }

  confirmed(now: number) {
    return this.since != null && this.last - this.since >= 3000 && now - this.last <= 2500 && now - this.last >= 0;
  }
}
