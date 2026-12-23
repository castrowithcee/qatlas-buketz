import { cleanUpFiles, scanVersion, type ScanJob } from "@/lib/files";
import type { JobHandlers } from "../registry";

export const dateienHandlers: JobHandlers = {
  "files.cleanup": cleanUpFiles,
  "files.scan": (payload) => scanVersion(payload as ScanJob),
};
