import { useEffect, useState } from 'react';
import { navStore, geoStore } from '../lib/nav';
import { activePlannedTrip } from '../lib/routePlanner';
import { useStore } from '../lib/store';
import { odometerMeters, neutralCalibration } from '../lib/vioCalibration';
import {
  exportVioTrip, nativeVio, profileKey, saveVioFeedback, usesVio, vioCalibration, vioPrefs,
  vioAutonomousDriving, vioRuntime, vioTrips, watchVioTrip, type VioTrip,
} from '../lib/vioDiagnostics';

export function VioTripRecorder({ hud }: { hud: boolean }) {
  useEffect(() => watchVioTrip(
    () => navStore.get().status === 'guiding' || vioAutonomousDriving.get() || activePlannedTrip.get().position != null,
    listener => {
      const offNav = navStore.subscribe(listener);
      const offPlanner = activePlannedTrip.subscribe(listener);
      const offAutonomous = vioAutonomousDriving.subscribe(listener);
      return () => { offNav(); offPlanner(); offAutonomous(); };
    },
  ), []);
  const trip = useStore(vioTrips).find(item => item.ended != null && item.complete && !item.feedback);
  const active = useStore(vioRuntime).active;
  const gps = useStore(geoStore);
  const moving = gps.updated != null && Date.now() - gps.updated < 2500 && (gps.speedKmh ?? 0) > 2;
  return usesVio() && !hud && !active && trip && !moving ? <Feedback key={trip.id} trip={trip} /> : null;
}

function Feedback({ trip }: { trip: VioTrip }) {
  const [actual, setActual] = useState('');
  const [comment, setComment] = useState('');
  const [stopped, setStopped] = useState(trip.stopped);
  const meters = odometerMeters(actual);
  const corrected = trip.rawM * trip.scale;
  return <dialog open className="card vio-feedback" aria-labelledby="vio-feedback-title"
    style={{ position: 'fixed', bottom: 'max(12px, env(safe-area-inset-bottom))', top: 'auto', width: 'min(92vw, 32rem)', zIndex: 2000 }}>
    <form onSubmit={event => { event.preventDefault(); if (stopped && meters != null) saveVioFeedback(trip, meters, comment); }}>
      <h3 id="vio-feedback-title">Оцінка поїздки VIO</h3>
      <p>Виміряно {(corrected / 1000).toFixed(3)} км · {Math.round(trip.durationMs / 1000)} с</p>
      <p>Це оцінка за ділянками з доступним відстеженням.</p>
      <label><input type="checkbox" checked={stopped} onChange={e => setStopped(e.target.checked)} /> Автомобіль зупинено</label>
      <label className="field"><span>Пробіг за одометром, км</span>
        <input className="input" inputMode="decimal" value={actual} onChange={e => setActual(e.target.value)} />
      </label>
      {meters != null && <p>Розбіжність {Math.abs(corrected - meters).toFixed(0)} м ({(100 * Math.abs(corrected - meters) / meters).toFixed(1)}%)</p>}
      <label className="field"><span>Коментар (необов’язково)</span>
        <textarea className="input" maxLength={500} value={comment} onChange={e => setComment(e.target.value)} />
      </label>
      <button className="btn" disabled={!stopped || meters == null}>Зберегти</button>
      <button className="btn" type="button" onClick={() => saveVioFeedback(trip, null, '')}>Пропустити</button>
    </form>
  </dialog>;
}

export function VioDiagnosticsSettings() {
  const prefs = useStore(vioPrefs);
  const runtime = useStore(vioRuntime);
  const calibration = useStore(vioCalibration);
  const trips = useStore(vioTrips);
  const [message, setMessage] = useState('');
  if (!usesVio()) return null;
  const key = profileKey(prefs);
  const profile = calibration[key] ?? neutralCalibration;
  const setProfile = (value: typeof profile) => vioCalibration.set(profiles => ({ ...profiles, [key]: value }));
  const toggle = async () => {
    if (prefs.enabled) { vioPrefs.set(p => ({ ...p, enabled: false })); setMessage(''); return; }
    try {
      const { ready } = await nativeVio.prepare();
      if (ready) vioPrefs.set(p => ({ ...p, enabled: true }));
      setMessage(ready ? '' : 'Після встановлення ARCore увімкніть VIO ще раз');
    } catch { setMessage('Перевірте дозвіл камери та доступність Google Play Services for AR'); }
  };
  return <section className="card">
    <h3>Візуальна одометрія · експеримент</h3>
    <p>Під час ведення локально записуються оцінки VIO та показання датчиків. Відео не зберігається.</p>
    <button className="btn" onClick={() => void toggle()}>{prefs.enabled ? 'Вимкнути VIO' : 'Увімкнути VIO'}</button>
    <p role="status">{message || runtime.message}</p>
    <label className="field"><span>Автомобіль</span>
      <input className="input" maxLength={48} disabled={runtime.active} value={prefs.car} onChange={e => vioPrefs.set(p => ({ ...p, car: e.target.value }))} />
    </label>
    <label className="field"><span>Положення кріплення</span>
      <input className="input" maxLength={48} disabled={runtime.active} value={prefs.mount} onChange={e => vioPrefs.set(p => ({ ...p, mount: e.target.value }))} />
    </label>
    <p>Коефіцієнт відстані {profile.scale.toFixed(3)} · прийнято поїздок {profile.ratios.length}</p>
    <button className="btn" disabled={runtime.active || !profile.previous} onClick={() => { if (profile.previous) setProfile(profile.previous); }}>Відкотити</button>
    <button className="btn" disabled={runtime.active || !profile.ratios.length} onClick={() => setProfile({ ...neutralCalibration, previous: { scale: profile.scale, ratios: profile.ratios } })}>Скинути калібрування</button>
    <h4>Історія діагностики</h4>
    {trips.filter(item => item.ended != null).map(item => <div key={item.id}>
      <p>{new Date(item.started).toLocaleString('uk-UA')} · {(item.rawM * item.scale / 1000).toFixed(3)} км
        {item.complete ? '' : ' · неповний запис'}</p>
      {item.feedback?.actualM != null && <p>Одометр {(item.feedback.actualM / 1000).toFixed(3)} км
        {item.feedback.calibrated ? ' · враховано для калібрування' : ' · без калібрування'}</p>}
      {item.feedback?.comment && <p>{item.feedback.comment}</p>}
      <button className="btn" disabled={runtime.active} onClick={() => void exportVioTrip(item).catch(() => setMessage('Не вдалося експортувати діагностику'))}>Експорт JSON</button>
    </div>)}
  </section>;
}
