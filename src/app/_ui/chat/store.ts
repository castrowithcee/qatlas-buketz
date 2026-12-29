/** What useSyncExternalStore takes: a state that is replaced, never changed. */
export type Store<T> = {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => T;
};

export function createStore<T>(first: T): Store<T> & { set: (now: T) => void } {
  const listeners = new Set<() => void>();
  let state = first;
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot: () => state,
    set(now) {
      state = now;
      for (const listener of listeners) listener();
    },
  };
}
