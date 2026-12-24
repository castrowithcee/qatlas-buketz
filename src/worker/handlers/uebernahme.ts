import {
  BASE_IMPORT_JOB,
  deleteExpiredBaseImports,
  runBaseImport,
} from "@/lib/import/bases";
import { PERSONAL_EXPORT_JOB } from "@/lib/export/personal-export";
import { runPersonalExport } from "@/lib/export/personal-export-job";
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
    await deleteExpiredBaseImports();
  },
  "imports.execute": runExecution,
  "imports.preview": runPreview,
  [PAGE_IMPORT_JOB]: runPageImport,
  [BASE_IMPORT_JOB]: runBaseImport,
  [PERSONAL_EXPORT_JOB]: runPersonalExport,
};
