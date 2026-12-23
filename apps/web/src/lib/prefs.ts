/** Remembered choices for this browser. Storage can be missing or full, so nothing depends on it. */
export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`interject:${key}`);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(`interject:${key}`, JSON.stringify(value));
  } catch {}
}
