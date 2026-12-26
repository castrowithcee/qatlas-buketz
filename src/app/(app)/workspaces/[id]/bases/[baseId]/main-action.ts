import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

/** Lets the page of a table put its main action into the head of the base, which its layout shows. */
type MainAction = { label: string; run: () => void };

let offered: MainAction | null = null;
const listeners = new Set<() => void>();

function offer(next: MainAction | null) {
  offered = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useMainAction = () =>
  useSyncExternalStore(
    subscribe,
    () => offered,
    () => null,
  );

/** `label`: what is created, null when nothing can be. */
export function useOfferMainAction(label: string | null, run: () => void) {
  const latest = useEffectEvent(run);
  useEffect(() => {
    if (label === null) return;
    const action = { label, run: () => latest() };
    offer(action);
    return () => {
      if (offered === action) offer(null);
    };
  }, [label]);
}
