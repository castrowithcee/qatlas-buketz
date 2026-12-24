import { useSyncExternalStore } from "react";

/**
 * Lets the main action in the head of the project open a new task in the view below it. A view
 * without that offers nothing, and the action opens its sheet.
 */
let opener: (() => void) | null = null;
const listeners = new Set<() => void>();

function set(next: typeof opener) {
  opener = next;
  for (const listener of listeners) listener();
}

/** Returns how to take it back. */
export function offerNewTask(open: () => void) {
  set(open);
  return () => {
    if (opener === open) set(null);
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useNewTaskOpener = () =>
  useSyncExternalStore(
    subscribe,
    () => opener,
    () => null,
  );
