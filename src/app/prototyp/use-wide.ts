"use client";

import { useSyncExternalStore } from "react";

const QUERY = "(min-width: 64rem)";

/** True where sidebar and detail panel fit beside the content (Tailwind's lg). */
export function useWide(): boolean {
  return useSyncExternalStore(
    (listener) => {
      const media = matchMedia(QUERY);
      media.addEventListener("change", listener);
      return () => media.removeEventListener("change", listener);
    },
    () => matchMedia(QUERY).matches,
    () => false,
  );
}
