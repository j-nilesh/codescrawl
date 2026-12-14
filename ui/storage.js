export const STORAGE_KEYS = [
  "codescrawl.preset",
  "codescrawl.theme",
  "codescrawl.hideDetails",
  "codescrawl.compact",
];

export function readPref(storage, key, fallback) {
  if (!STORAGE_KEYS.includes(key)) return fallback;
  const value = storage.getItem(key);
  return value == null || value === "" ? fallback : value;
}

export function writePref(storage, key, value) {
  if (!STORAGE_KEYS.includes(key)) {
    throw new Error("refused");
  }
  storage.setItem(key, String(value));
}
