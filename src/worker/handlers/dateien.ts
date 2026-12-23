import { cleanUpFiles, runScanJob, type ScanJob } from "@/lib/files";
import type { JobHandlers } from "../registry";

export const dateienHandlers: JobHandlers = {
  "files.cleanup": cleanUpFiles,
  "files.scan": (payload, lastAttempt) =>
    runScanJob(payload as ScanJob, lastAttempt),
};
