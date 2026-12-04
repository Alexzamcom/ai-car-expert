export type Calibration = { scale: number; ratios: number[]; previous?: { scale: number; ratios: number[] } };
export const neutralCalibration: Calibration = { scale: 1, ratios: [] };

export type CalibrationEvidence = {
  rawM: number;
  trackingMs: number;
  durationMs: number;
  gaps: number;
  complete: boolean;
};

export function trainDistance(profile: Calibration, evidence: CalibrationEvidence, actualM: number): Calibration | null {
  const { rawM, trackingMs, durationMs, gaps, complete } = evidence;
  if (!complete || gaps !== 0 || !(durationMs >= 30_000) || !(trackingMs / durationMs >= .90) ||
      !Number.isFinite(rawM) || rawM < 300 || !Number.isFinite(actualM) || actualM < 300) return null;
  const ratio = actualM / rawM;
  if (ratio < .75 || ratio > 1.25) return null;
  const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  if (profile.ratios.length >= 3 && Math.abs(ratio - median(profile.ratios)) > .12) return null;
  const ratios = [...profile.ratios, ratio].slice(-9);
  const adjustment = ratios.length >= 3 ? Math.max(-.02, Math.min(.02, (median(ratios) - profile.scale) * .25)) : 0;
  return { scale: profile.scale + adjustment, ratios, previous: { scale: profile.scale, ratios: profile.ratios } };
}

export function odometerMeters(kilometers: string): number | null {
  const normalized = kilometers.trim().replace(',', '.');
  if (!/^\d{1,5}(?:\.\d{1,3})?$/.test(normalized)) return null;
  const meters = Number(normalized) * 1000;
  return meters > 0 ? Math.round(meters) : null;
}
