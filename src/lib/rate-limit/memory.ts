const MAX_KEYS = 10_000;

/** Sets the entry and forgets the oldest ones, so that nobody can fill the memory. */
export function remember<T>(
  entries: Map<string, T>,
  key: string,
  value: T,
  maxKeys = MAX_KEYS,
): void {
  entries.delete(key);
  entries.set(key, value);
  if (entries.size > maxKeys) entries.delete(entries.keys().next().value!);
}

/**
 * Counts per key like consumeLimits, but only in this process and without the database. Tells how
 * many seconds to wait, 0 if the request fits.
 */
export function memoryLimit(windowSeconds = 60, maxKeys = MAX_KEYS) {
  const counters = new Map<string, { available: number; at: number }>();
  return (key: string, capacity: number): number => {
    const now = performance.now() / 1000;
    const perSecond = capacity / windowSeconds;
    const last = counters.get(key);
    const available = last
      ? Math.min(capacity, last.available + (now - last.at) * perSecond)
      : capacity;
    const isAllowed = available >= 1;
    remember(
      counters,
      key,
      { available: isAllowed ? available - 1 : available, at: now },
      maxKeys,
    );
    return isAllowed ? 0 : (1 - available) / perSecond;
  };
}
