import { useSyncExternalStore } from "react";

/**
 * False in what the server renders: controls that only work with a script appear with it. Their
 * room is kept, so nothing moves.
 */
export const useScript = () =>
  useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
