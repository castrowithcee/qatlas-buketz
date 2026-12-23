import { cleanUpFiles, runReadJob, type ReadJob } from "@/lib/files";
import type { JobHandlers } from "../registry";

export const dateienHandlers: JobHandlers = {
  "files.cleanup": cleanUpFiles,
  "files.read": (payload, lastAttempt) =>
    runReadJob(payload as ReadJob, lastAttempt),
};
