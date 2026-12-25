import { useCallback, useSyncExternalStore } from "react";

const none = () => false;
const unknown = () => null;

/** Whether a media query matches now. On the server none does. */
export function useMedia(query: string): boolean {
  return useQuery(query, none);
}

/** Null on the server, so that it can render for both answers and leave the choice to the styles. */
export function useKnownMedia(query: string): boolean | null {
  return useQuery(query, unknown);
}

function useQuery<T>(query: string, onServer: () => T): boolean | T {
  const watch = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore<boolean | T>(
    watch,
    () => window.matchMedia(query).matches,
    onServer,
  );
}
