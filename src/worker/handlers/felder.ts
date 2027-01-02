import { purgeTrashedFields } from "@/lib/fields";
import type { JobHandlers } from "../registry";

export const felderHandlers: JobHandlers = {
  "fields.purge": (_payload, _lastAttempt, stopping) =>
    purgeTrashedFields(stopping),
};
