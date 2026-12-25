import { useEffect } from "react";
import { CONTENT_ID } from "./content-id";

/** For a sheet that may take away what has opened it, and the focus with it. */
export function useFocusAfter() {
  useEffect(
    () => () =>
      void setTimeout(() => {
        if (document.activeElement !== document.body) return;
        document.getElementById(CONTENT_ID)?.focus({ preventScroll: true });
      }),
    [],
  );
}
