import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { navStore } from '../lib/nav';
import { tripSensors } from '../lib/autonomy/native';
import { disableVio, enableVio, hasVio, initializeVio, refreshVio, vioData, vioSession, vioSettings } from '../lib/vio';
import { diagnosticExport, reliable, resetProfile, rollbackProfile, type Trip } from '../lib/vio/model';
import { readSamples, saveFeedback, saveProfile } from '../lib/vio/storage';
import { uid, useStore } from '../lib/store';

const decimal = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });
const distance = (meters: number) => `${decimal.format(meters / 1000)} км`;
const duration = (ms: number) => `${Math.floor(ms / 60000)} хв ${Math.floor(ms / 1000) % 60} с`;
const errorText = 'Не вдалося зберегти або прочитати дані одометрії.';

function TripDistance({ trip }: { trip: Trip }) {
  return <>
    <strong>{trip.samples ? distance(trip.correctedM) : 'Відстань недоступна'}</strong>
    {trip.samples > 0 && <> · {reliable(trip) ? 'Експериментальна оцінка' : 'Низька достовірність, відстань може бути неповною'}</>}
    {' · '}{duration(trip.durationMs)}
  </>;
}

export function VioSettings() {
  const settings = useStore(vioSettings);
  const { profiles, trips, error } = useStore(vioData);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [vehicle, setVehicle] = useState('');
  const [mount, setMount] = useState('');
  useEffect(() => { void initializeVio(); }, []);
  if (!hasVio()) return null;
  const current = profiles.find((profile) => profile.id === settings.profileId);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try { await action(); } catch { setMessage(errorText); } finally { setBusy(false); }
  };

  function addProfile(event: FormEvent) {
    event.preventDefault();
    if (!vehicle.trim() || !mount.trim()) return;
    void run(async () => {
      const existing = profiles.find((profile) => profile.vehicle === vehicle.trim() && profile.mount === mount.trim());
      const profile = existing ?? { id: uid(), vehicle: vehicle.trim(), mount: mount.trim(), scale: 1, ratios: [] };
      if (!existing) await saveProfile(profile);
      await refreshVio();
      vioSettings.set((state) => ({ ...state, profileId: profile.id }));
      setVehicle('');
      setMount('');
    });
  }

  return <details lang="uk" className="vio-settings">
    <summary>Візуальна одометрія (експеримент)</summary>
    <p>Під час ведення маршрутом задня камера записує вимірювання паралельно з GPS. Закріпіть телефон так, щоб камера бачила дорогу.</p>
    <fieldset disabled={busy}>
      <legend>Профіль автомобіля та кріплення</legend>
      <label>Активний профіль <select value={current?.id ?? ''} onChange={(event) => {
        const profileId = event.target.value;
        vioSettings.set((state) => ({ ...state, profileId }));
      }}>
        <option value="">Оберіть профіль</option>
        {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.vehicle} · {profile.mount}</option>)}
      </select></label>
      <form onSubmit={addProfile}>
        <label>Автомобіль <input required maxLength={60} value={vehicle} onChange={(event) => setVehicle(event.target.value)} /></label>
        <label>Положення кріплення <input required maxLength={60} value={mount} onChange={(event) => setMount(event.target.value)} /></label>
        <button type="submit" className="btn">Додати профіль</button>
      </form>
      {current && <>
        <p>Множник відстані {decimal.format(current.scale)} · Ураховано поїздок {current.ratios.length}</p>
        <button type="button" className="btn" onClick={() => void run(async () => {
          await saveProfile(resetProfile(current));
          await refreshVio();
        })}>Скинути калібрування</button>{' '}
        <button type="button" className="btn" disabled={!current.previous} onClick={() => void run(async () => {
          await saveProfile(rollbackProfile(current));
          await refreshVio();
        })}>Повернути попереднє калібрування</button>
      </>}
    </fieldset>
    <p><button type="button" disabled={busy || (!current && !settings.enabled)} className="btn"
      onClick={() => {
        if (settings.enabled) { disableVio(); return; }
        void run(async () => {
          try { await enableVio(); } catch (failure) {
            const reason = (failure as Error).message;
            setMessage(reason === 'install' ? 'Встановіть Сервіси Google Play для AR і повторіть спробу.'
              : reason === 'checking' ? 'Перевіряємо підтримку ARCore. Спробуйте ще раз.'
              : reason === 'permission' ? 'Надайте доступ до камери в налаштуваннях Android.'
              : 'ARCore недоступний на цьому пристрої.');
          }
        });
      }}>{settings.enabled ? 'Вимкнути одометрію' : 'Увімкнути одометрію'}</button></p>
    {(message || error) && <p role="status">{message || errorText}</p>}
    <h3>Історія записів</h3>
    {trips.length === 0 && <p>Записів поки немає.</p>}
    {trips.map((trip) => <article key={trip.id}>
      <p>{new Date(trip.startedAt).toLocaleString('uk-UA')} · <TripDistance trip={trip} /></p>
      {trip.feedback?.actualM != null && <p>За одометром {distance(trip.feedback.actualM)}
        {trip.samples > 0 && <> · Різниця {decimal.format((trip.correctedM / trip.feedback.actualM - 1) * 100)}%</>}
      </p>}
      {trip.feedback?.comment && <p>{trip.feedback.comment}</p>}
      {trip.ended && trip.samples > 0 && <button type="button" className="btn" disabled={busy}
        onClick={() => void run(async () => {
          const data = diagnosticExport(trip, await readSamples(trip.id));
          await tripSensors.exportTrip({ data: JSON.stringify(data), title: 'Експорт діагностики одометрії' });
        })}>Експортувати діагностику</button>}
    </article>)}
  </details>;
}

export function VioFeedback({ allow }: { allow: boolean }) {
  const status = useSyncExternalStore(navStore.subscribe, () => navStore.get().status);
  const { trips } = useStore(vioData);
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    if (!hasVio()) return;
    void initializeVio();
    const check = () => setStopped(document.visibilityState === 'visible' && vioSession.isStopped(Date.now()));
    check();
    const timer = window.setInterval(check, 500);
    return () => window.clearInterval(timer);
  }, []);
  const trip = trips.find((item) => item.ended && !item.feedback && item.samples > 0);
  if (!stopped || !allow || !trip || (status !== 'arrived' && status !== 'idle')) return null;
  return <FeedbackForm key={trip.id} trip={trip} />;
}

function FeedbackForm({ trip }: { trip: Trip }) {
  const [input, setInput] = useState('');
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const actualM = Number(input.trim().replace(',', '.')) * 1000;
  const valid = /^\d+(?:[.,]\d{1,3})?$/.test(input.trim()) && Number.isFinite(actualM) && actualM > 0 && actualM <= 2000000;
  async function save(skip: boolean) {
    if (saving || !vioSession.isStopped(Date.now()) || (!skip && !valid)) return;
    setSaving(true);
    try {
      await saveFeedback(trip.id, skip ? {} : { actualM, comment: comment.trim() || undefined });
      await refreshVio();
    } catch {
      setSaving(false);
      setError(true);
    }
  }
  return <div className="vio-feedback" lang="uk" role="dialog" aria-labelledby="vio-feedback-title">
    <form onSubmit={(event) => { event.preventDefault(); void save(false); }}>
      <h2 id="vio-feedback-title">Вимірювання поїздки</h2>
      <p><TripDistance trip={trip} /></p>
      <label>Пробіг цієї поїздки за одометром, км
        <input type="text" inputMode="decimal" maxLength={12} value={input} onChange={(event) => setInput(event.target.value)} />
      </label>
      {valid && <p>Різниця між розрахунком і одометром {decimal.format((trip.correctedM / actualM - 1) * 100)}%</p>}
      <label>Коментар (необов’язково)
        <textarea maxLength={500} value={comment} onChange={(event) => setComment(event.target.value)} />
      </label>
      {error && <p role="alert">{errorText}</p>}
      <button type="submit" className="btn" disabled={!valid || saving}>Зберегти</button>{' '}
      <button type="button" className="btn" disabled={saving} onClick={() => void save(true)}>Пропустити</button>
    </form>
  </div>;
}
