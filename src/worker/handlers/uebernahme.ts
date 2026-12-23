import { deleteExpiredImports, runExecution, runPreview } from "@/lib/import";
import {
  deleteExpiredPageImports,
  PAGE_IMPORT_JOB,
  runPageImport,
} from "@/lib/import/pages";
import type { JobHandlers } from "../registry";

export const uebernahmeHandlers: JobHandlers = {
  "imports.cleanup": async () => {
    await deleteExpiredImports();
    await deleteExpiredPageImports();
  },
  "imports.execute": runExecution,
  "imports.preview": runPreview,
  [PAGE_IMPORT_JOB]: runPageImport,
};
