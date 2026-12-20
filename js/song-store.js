// Keeps text (the song file, progress, settings) on this device: IndexedDB,
// with localStorage as a second copy. Never throws; missing storage just
// means nothing is remembered.

const DB = "piano-practice";
const STORE = "kv";
let dbPromise = null;

function openDb() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

const db = () => (dbPromise ||= openDb());

export async function loadText(key) {
  try {
    const d = await db();
    if (d) {
      const value = await new Promise((resolve) => {
        const req = d.transaction(STORE, "readonly").objectStore(STORE).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      });
      if (value !== null) return value;
    }
  } catch {
    // fall through to localStorage
  }
  try {
    return localStorage.getItem(`pp:${key}`);
  } catch {
    return null;
  }
}

export async function saveText(key, text) {
  try {
    const d = await db();
    if (d) {
      await new Promise((resolve) => {
        const tx = d.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put(text, key);
        tx.oncomplete = resolve;
        tx.onerror = resolve;
        tx.onabort = resolve;
      });
    }
  } catch {
    // keep going: localStorage below
  }
  try {
    localStorage.setItem(`pp:${key}`, text);
  } catch {
    // storage full or blocked
  }
}
