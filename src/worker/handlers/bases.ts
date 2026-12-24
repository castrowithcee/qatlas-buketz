import { calculateTable } from "@/lib/bases/formula-job";
import { FORMULA_JOB } from "@/lib/bases/formula-results";
import { BASE_PURGE_JOB, purgeBaseTrash } from "@/lib/bases/purge";
import type { JobHandlers } from "../registry";

export const basesHandlers: JobHandlers = {
  [FORMULA_JOB]: calculateTable,
  [BASE_PURGE_JOB]: (_payload, _lastAttempt, stopping) =>
    purgeBaseTrash(stopping),
};
