import { PLACE_PURGE_JOB, purgeTrashedPlaces } from "@/lib/places/purge";
import type { JobHandlers } from "../registry";

export const zugriffHandlers: JobHandlers = {
  [PLACE_PURGE_JOB]: (_payload, _lastAttempt, stopping) =>
    purgeTrashedPlaces(stopping),
};
