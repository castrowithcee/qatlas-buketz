import { useSyncExternalStore } from "react";

let path: string | null = null;
const listeners = new Set<() => void>();

export function setPathAhead(next: string | null) {
  path = next;
  for (const tell of listeners) tell();
}

/** Of the page whose form is shown already, for what marks the current page. Else null. */
export const usePathAhead = () =>
  useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    () => path,
    () => null,
  );
