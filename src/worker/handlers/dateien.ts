import {
  cleanUpFiles,
  purgeTrashedFiles,
  READ_JOB,
  runReadJob,
  runScanJob,
  type ReadJob,
  type ScanJob,
} from "@/lib/files";
import { backfillPageFileUsages, FILE_USAGE_BACKFILL_JOB } from "@/lib/links";
import {
  runSymbolScanJob,
  SYMBOL_SCAN_JOB,
  type SymbolScanJob,
} from "@/lib/symbols/scan";
import type { JobHandlers } from "../registry";

export const dateienHandlers: JobHandlers = {
  "files.cleanup": cleanUpFiles,
  "files.purge": purgeTrashedFiles,
  [FILE_USAGE_BACKFILL_JOB]: backfillPageFileUsages,
  [READ_JOB]: (payload, lastAttempt) =>
    runReadJob(payload as ReadJob, lastAttempt),
  "files.scan": (payload, lastAttempt) =>
    runScanJob(payload as ScanJob, lastAttempt),
  [SYMBOL_SCAN_JOB]: (payload, lastAttempt) =>
    runSymbolScanJob(payload as SymbolScanJob, lastAttempt),
};
