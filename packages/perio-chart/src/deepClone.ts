/**
 * Deep clone for plain chart/layout data.
 *
 * structuredClone is unavailable in older Chromium kernels (e.g. the
 * 360 browser build used on hospital intranets, pre-Chrome 98), where
 * calling it throws and blanks the workbench. Use it when present and
 * fall back to a recursive clone that preserves undefined values, NaN,
 * Date, Map and Set (a JSON round-trip would drop undefined keys).
 */
export function deepClone<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return cloneValue(value, new WeakMap()) as T;
}

function cloneValue(value: unknown, seen: WeakMap<object, unknown>): unknown {
  if (value === null || typeof value !== 'object') return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Map) {
    const copy = new Map();
    seen.set(value, copy);
    value.forEach((v, k) => copy.set(cloneValue(k, seen), cloneValue(v, seen)));
    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set();
    seen.set(value, copy);
    value.forEach((v) => copy.add(cloneValue(v, seen)));
    return copy;
  }
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    value.forEach((item) => copy.push(cloneValue(item, seen)));
    return copy;
  }
  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  Object.keys(value as Record<string, unknown>).forEach((key) => {
    copy[key] = cloneValue((value as Record<string, unknown>)[key], seen);
  });
  return copy;
}
