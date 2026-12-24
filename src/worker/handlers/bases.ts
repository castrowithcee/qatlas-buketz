import { calculateTable } from "@/lib/bases/formula-job";
import { FORMULA_JOB } from "@/lib/bases/formula-results";
import type { JobHandlers } from "../registry";

export const basesHandlers: JobHandlers = {
  [FORMULA_JOB]: calculateTable,
};
