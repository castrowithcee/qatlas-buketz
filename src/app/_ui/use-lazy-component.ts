import { useEffect, useState, type ComponentType } from "react";

/**
 * A component whose code is loaded once it is needed. By hand, because one of next/dynamic takes the page with it when
 * that fails. `load` stays the same one.
 */
export function useLazyComponent<P>(
  isNeeded: boolean,
  load: () => Promise<ComponentType<P>>,
) {
  const [Component, setComponent] = useState<ComponentType<P>>();
  const [hasFailed, setFailed] = useState(false);
  useEffect(() => {
    if (!isNeeded) return;
    let isGone = false;
    load().then(
      (loaded) => isGone || setComponent(() => loaded),
      () => isGone || setFailed(true),
    );
    return () => void (isGone = true);
  }, [isNeeded, load]);
  return { Component, hasFailed };
}
