import { learnDistance, type Profile, type Trip, type TripSample } from './model';

let opening: Promise<IDBDatabase> | undefined;

function db() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('ace-vio', 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore('trips', { keyPath: 'id' });
      database.createObjectStore('profiles', { keyPath: 'id' });
      database.createObjectStore('samples', { keyPath: ['id', 'offsetMs'] }).createIndex('trip', 'id');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    opening = undefined;
    throw error;
  });
  return opening;
}

async function write(stores: string[], update: (tx: IDBTransaction) => void) {
  const database = await db();
  return new Promise<void>((resolve, reject) => {
    const tx = database.transaction(stores, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('VIO storage transaction aborted'));
    update(tx);
  });
}

async function readAll<T>(store: string, index?: string, key?: string) {
  const database = await db();
  return new Promise<T[]>((resolve, reject) => {
    const data = database.transaction(store).objectStore(store);
    const request = (index ? data.index(index) : data).getAll(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const readTrips = () => readAll<Trip>('trips');
export const readProfiles = () => readAll<Profile>('profiles');
export const readSamples = (id: string) => readAll<TripSample>('samples', 'trip', id);

export const saveProfile = (profile: Profile) => write(['profiles'], (tx) => tx.objectStore('profiles').put(profile));

export function saveTrip(trip: Trip, sample?: TripSample) {
  return write(sample ? ['trips', 'samples'] : ['trips'], (tx) => {
    tx.objectStore('trips').put(trip);
    if (sample) tx.objectStore('samples').put(sample);
  });
}

export function saveFeedback(id: string, feedback: NonNullable<Trip['feedback']>) {
  return write(['trips', 'profiles'], (tx) => {
    const trips = tx.objectStore('trips');
    const request = trips.get(id);
    request.onsuccess = () => {
      const trip: Trip | undefined = request.result;
      if (!trip?.ended || trip.feedback) return;
      trips.put({ ...trip, feedback });
      if (feedback.actualM == null) return;
      const profiles = tx.objectStore('profiles');
      const profileRequest = profiles.get(trip.profileId);
      profileRequest.onsuccess = () => {
        const profile: Profile | undefined = profileRequest.result;
        if (profile) profiles.put(learnDistance(profile, trip, feedback.actualM!));
      };
    };
  });
}
