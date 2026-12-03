import { addSample, ConfirmedStop, type MeasurementSource, type Profile, type Trip, type TripSample, type VioMeasurement } from './model';

interface SessionDependencies {
  source: MeasurementSource<VioMeasurement>;
  persist: (trip: Trip, sample?: TripSample) => Promise<void>;
  onTrip: (trip: Trip) => void;
  onError: () => void;
}

/** Serializes persistence and owns exactly one foreground capture. */
export class VioSession {
  private active?: { trip: Trip; start: number; previous?: VioMeasurement; stop?: () => Promise<void> };
  private pending = Promise.resolve();
  private readonly stopCheck = new ConfirmedStop();

  constructor(private readonly dependencies: SessionDependencies) {}

  start(id: string, profile: Profile, now: number, monotonic: number) {
    if (this.active) this.finish(monotonic, 'superseded');
    const trip: Trip = {
      id, profileId: profile.id, scale: profile.scale, startedAt: now, durationMs: 0,
      rawM: 0, correctedM: 0, trackedMs: 0, gaps: 0, samples: 0, ended: false,
    };
    const active: NonNullable<VioSession['active']> = { trip, start: monotonic };
    this.active = active;
    this.persist(trip);
    void this.dependencies.source.start(id, (measurement) => {
      if (this.active !== active || active.trip.reason) return;
      const { at, ...raw } = measurement;
      const offsetMs = Math.max(active.trip.durationMs + 1, Math.round(performance.now() - active.start));
      active.trip = addSample(active.trip, measurement, active.previous, offsetMs);
      active.previous = measurement;
      this.persist(active.trip, { id, offsetMs, raw, corrected: { distanceM: active.trip.correctedM } });
    }, (reason) => this.interrupt(id, reason)).then((stop) => {
      if (this.active === active && !active.trip.reason) active.stop = stop;
      else void stop().catch(() => {});
    }).catch(() => this.interrupt(id, 'unavailable'));
  }

  private interrupt(id: string, reason: string) {
    const active = this.active;
    if (!active || active.trip.id !== id || active.trip.reason) return;
    if (active.stop) void active.stop().catch(() => {});
    active.trip = { ...active.trip, reason };
    this.persist(active.trip);
  }

  finish(now: number, reason?: string) {
    const active = this.active;
    if (!active) return;
    this.active = undefined;
    if (active.stop) void active.stop().catch(() => {});
    const trip = {
      ...active.trip,
      ended: true,
      durationMs: Math.max(active.trip.durationMs, Math.round(now - active.start)),
      reason: active.trip.reason ?? reason,
    };
    this.persist(trip);
    void this.pending.then(() => this.dependencies.onTrip(trip));
  }

  observeStop(at: number, speedMps: number | null) { this.stopCheck.observe(at, speedMps); }

  isStopped(now: number) { return this.stopCheck.confirmed(now); }

  settled() { return this.pending; }

  private persist(trip: Trip, sample?: TripSample) {
    this.pending = this.pending.then(() => this.dependencies.persist(trip, sample)).catch(() => {
      if (this.active?.trip.id === trip.id && !this.active.trip.reason) this.interrupt(trip.id, 'storage');
      this.dependencies.onError();
    });
  }
}
