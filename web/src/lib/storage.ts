/** localStorage that never throws (private mode, quota): reads fall back, writes are best effort. */
export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`polovnijiautomobili.${key}`);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(`polovnijiautomobili.${key}`, JSON.stringify(value));
  } catch {
    // best effort
  }
}
