import { afterEach, describe, expect, it, vi } from 'vitest';

const listeners = vi.hoisted(() => new Map<string, (data: unknown) => void>());
const bridge = vi.hoisted(() => ({
  start: vi.fn(async () => ({ camera: true })),
  stop: vi.fn(async () => {}),
  addListener: vi.fn(async (name: string, handler: (data: unknown) => void) => {
    listeners.set(name, handler);
    return { remove: async () => { listeners.delete(name); } };
  }),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true },
  registerPlugin: () => bridge,
}));

import { vioPrefs, vioTrips, watchVioTrip } from '../../src/lib/vioDiagnostics';
afterEach(() => vi.unstubAllGlobals());

describe('parallel VIO recording', () => {
  it('follows guidance start/finish and shuts down immediately when disabled', async () => {
    const events = new EventTarget();
    vi.stubGlobal('document', Object.assign(events, { visibilityState: 'visible' }));
    vi.stubGlobal('indexedDB', { open: () => {
      const req: { onerror?: () => void; error: Error } = { error: new Error('Simulated storage failure') };
      queueMicrotask(() => req.onerror?.());
      return req;
    } });
    let guiding = false;
    let changed = () => {};
    const cleanup = watchVioTrip(() => guiding, fn => { changed = fn; return () => {}; });
    vioPrefs.set({ enabled: false, car: 'Car', mount: 'Mount' });
    await Promise.resolve();
    expect(bridge.start).not.toHaveBeenCalled();

    vioPrefs.set(p => ({ ...p, enabled: true }));
    guiding = true;
    changed();
    await vi.waitFor(() => expect(bridge.start).toHaveBeenCalledTimes(1));
    guiding = false;
    changed();
    await vi.waitFor(() => expect(vioTrips.get()[0]).toMatchObject({ complete: true, ended: expect.any(Number) }));

    guiding = true;
    changed();
    await vi.waitFor(() => expect(bridge.start).toHaveBeenCalledTimes(2));
    const id = vioTrips.get()[0].id;
    listeners.get('sample')?.({ tripId: id, at: Date.now(), coveredM: 55, stopped: true, gaps: 0, quality: 'tracking' });
    vioPrefs.set(p => ({ ...p, enabled: false }));
    await vi.waitFor(() => expect(vioTrips.get()[0]).toMatchObject({ complete: false, rawM: 55, stopped: true }));
    expect(bridge.stop).toHaveBeenCalledTimes(2);
    cleanup();
    await vi.waitFor(() => expect(listeners.size).toBe(0));
  });
});
