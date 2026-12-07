// 보스 / 녹화본 / 영상 저장소 (브라우저 IndexedDB).
// 영상은 수백 MB가 될 수 있어서 localStorage 대신 IndexedDB에 둔다. 이 브라우저 안에만 저장된다.
//
// bosses     : { id, name, patterns, settings, createdAt }
// recordings : { id, bossId, name, createdAt, duration, size, mime, events, fightStart, hasVideo }
// videos     : key = recording id, value = Blob

const DB_NAME = 'aion2-helper';
const DB_VERSION = 1;
let dbPromise;

function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('bosses')) d.createObjectStore('bosses', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('recordings')) {
          d.createObjectStore('recordings', { keyPath: 'id' }).createIndex('bossId', 'bossId');
        }
        if (!d.objectStoreNames.contains('videos')) d.createObjectStore('videos');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbPromise;
}

const req = (r) =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const done = (t) =>
  new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = t.onabort = () => reject(friendly(t.error));
  });

function friendly(err) {
  if (err?.name === 'QuotaExceededError') {
    return new Error('저장 공간이 부족해요. 오래된 녹화본을 다운로드한 뒤 지워 주세요.');
  }
  return err ?? new Error('저장에 실패했어요');
}

async function put(store, value, key) {
  const t = (await db()).transaction(store, 'readwrite');
  t.objectStore(store).put(value, key);
  return done(t);
}

export async function listBosses() {
  const list = await req((await db()).transaction('bosses').objectStore('bosses').getAll());
  return list.sort((a, b) => a.createdAt - b.createdAt);
}
export const putBoss = (boss) => put('bosses', boss);

export async function listRecordings(bossId) {
  const list = await req((await db()).transaction('recordings').objectStore('recordings').index('bossId').getAll(bossId));
  return list.sort((a, b) => b.createdAt - a.createdAt);
}
export const putRecording = (rec) => put('recordings', rec);

export async function getVideo(id) {
  return req((await db()).transaction('videos').objectStore('videos').get(id));
}

/** 영상과 녹화본 정보를 한 번에 저장 (둘 중 하나만 남는 일이 없게) */
export async function saveRecordingWithVideo(rec, blob) {
  const t = (await db()).transaction(['recordings', 'videos'], 'readwrite');
  t.objectStore('videos').put(blob, rec.id);
  t.objectStore('recordings').put(rec);
  return done(t);
}

export async function deleteRecording(id) {
  const t = (await db()).transaction(['recordings', 'videos'], 'readwrite');
  t.objectStore('recordings').delete(id);
  t.objectStore('videos').delete(id);
  return done(t);
}

/** 보스와 그 보스의 녹화본·영상을 모두 지운다 */
export async function deleteBoss(id) {
  const t = (await db()).transaction(['bosses', 'recordings', 'videos'], 'readwrite');
  t.objectStore('bosses').delete(id);
  const keys = t.objectStore('recordings').index('bossId').getAllKeys(id);
  keys.onsuccess = () =>
    keys.result.forEach((k) => {
      t.objectStore('recordings').delete(k);
      t.objectStore('videos').delete(k);
    });
  return done(t);
}

export async function storageEstimate() {
  try {
    const { usage = 0, quota = 0 } = (await navigator.storage?.estimate?.()) ?? {};
    return { usage, quota };
  } catch {
    return null;
  }
}

/** 브라우저가 공간이 모자랄 때 임의로 지우지 않도록 요청 (거절될 수 있음) */
export async function requestPersist() {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
