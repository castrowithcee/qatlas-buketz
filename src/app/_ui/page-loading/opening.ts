import { createContext, useContext } from "react";
import type { KnownTask } from "./known-task";

/** A task that opens over the shown page and has not arrived yet. */
export type Opening = {
  pathname: string;
  known: KnownTask | null;
  /** Stays at what was shown before. */
  giveUp: () => void;
};

export const OpeningContext = createContext<Opening | null>(null);
export const useOpening = () => useContext(OpeningContext);
