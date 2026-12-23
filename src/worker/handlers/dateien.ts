import {
  cleanUpFiles,
  runReadJob,
  runScanJob,
  type ReadJob,
  type ScanJob,
} from "@/lib/files";
import type { JobHandlers } from "../registry";

export const dateienHandlers: JobHandlers = {
  "files.cleanup": cleanUpFiles,
  "files.read": (payload, lastAttempt) =>
    runReadJob(payload as ReadJob, lastAttempt),
  "files.scan": (payload, lastAttempt) =>
    runScanJob(payload as ScanJob, lastAttempt),
};
