// Small per-browser preferences in localStorage, under the "rumb." prefix.
// Storage can be missing or full (private windows, blocked site data), so
// every read falls back and every write is allowed to fail quietly.
const PREFIX = "rumb.";

export function load(key, fallback) {
  try {
    const raw = globalThis.localStorage?.getItem(PREFIX + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function save(key, value) {
  try {
    globalThis.localStorage?.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* Preferences are a convenience; the app works without them. */
  }
}

/** Removes every rumb.* preference without touching other apps on the same host. */
export function clearPrefs(storage = globalThis.localStorage) {
  try {
    if (!storage) return 0;
    const keys = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
    return keys.length;
  } catch {
    return 0;
  }
}
