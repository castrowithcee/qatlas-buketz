import { cleanUpFiles } from "@/lib/files";
import type { JobHandlers } from "../registry";

export const dateienHandlers: JobHandlers = {
  "files.cleanup": cleanUpFiles,
};
