import { deleteExpiredImports, runExecution, runPreview } from "@/lib/import";
import type { JobHandlers } from "../registry";

export const uebernahmeHandlers: JobHandlers = {
  "imports.cleanup": deleteExpiredImports,
  "imports.execute": runExecution,
  "imports.preview": runPreview,
};
