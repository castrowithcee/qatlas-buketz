import {
  PAGE_CONTENT_JOB,
  PAGE_VERSION_JOB,
  deleteCoveredPageHistory,
  followPageContent,
  purgeTrashedPages,
  saveRestingPage,
} from "@/lib/pages";
import type { JobHandlers } from "../registry";

export const projektwissenHandlers: JobHandlers = {
  [PAGE_CONTENT_JOB]: followPageContent,
  [PAGE_VERSION_JOB]: saveRestingPage,
  "page_history.cleanup": deleteCoveredPageHistory,
  "pages.purge": purgeTrashedPages,
};
