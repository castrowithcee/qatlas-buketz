import { useSyncExternalStore } from "react";

/**
 * Counts the occasions on which the entries of an app may be other ones than before: nothing tells it of changes. Those
 * are its own changes, also when they are taken back from another page, and that the window is looked at again.
 */

let round = 0;
const listeners = new Set<() => void>();

/** Lets everything in sight load anew, and tells from which round on it is up to date. */
export function nextRound(): number {
  round += 1;
  for (const listener of listeners) listener();
  return round;
}

const onReturn = () => {
  if (document.visibilityState === "visible") nextRound();
};

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    document.addEventListener("visibilitychange", onReturn);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener("visibilitychange", onReturn);
    }
  };
}

export const useRound = () =>
  useSyncExternalStore(
    subscribe,
    () => round,
    () => 0,
  );
