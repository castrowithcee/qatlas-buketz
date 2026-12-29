import { useEffect, useState } from "react";

/**
 * Makes a hook for code that is loaded when it is needed for the first time, and is there at once from then on. A
 * failure lasts until the component is there anew.
 */
export function loadedOnce<T>(load: () => Promise<T>) {
  let part: T | undefined;
  return function useLoaded() {
    const [state, setState] = useState<"loading" | "ready" | "failed">(
      part ? "ready" : "loading",
    );
    useEffect(() => {
      if (state !== "loading") return;
      load().then(
        (loaded) => {
          part = loaded;
          setState("ready");
        },
        () => setState("failed"),
      );
    }, [state]);
    return { state, part: state === "ready" ? part : undefined };
  };
}
