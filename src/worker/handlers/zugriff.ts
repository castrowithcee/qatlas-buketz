import { INSPECTION_MAIL_JOB } from "@/lib/inspection/job";
import { mailInspectedMember, purgeInspections } from "@/lib/inspection/worker";
import { PLACE_PURGE_JOB, purgeTrashedPlaces } from "@/lib/places/purge";
import type { JobHandlers } from "../registry";

export const zugriffHandlers: JobHandlers = {
  [PLACE_PURGE_JOB]: (_payload, _lastAttempt, stopping) =>
    purgeTrashedPlaces(stopping),
  "inspections.cleanup": purgeInspections,
  [INSPECTION_MAIL_JOB]: (payload) => mailInspectedMember(payload),
};
