import {
  cleanUpLinkPreviews,
  FETCH_JOB,
  fetchLinkPreview,
} from "@/lib/link-previews/job";
import {
  PAGE_CONTENT_JOB,
  deleteCoveredPageHistory,
  followPageContent,
  purgeTrashedPages,
} from "@/lib/pages";
import type { JobHandlers } from "../registry";

export const projektwissenHandlers: JobHandlers = {
  [PAGE_CONTENT_JOB]: followPageContent,
  "page_history.cleanup": deleteCoveredPageHistory,
  "pages.purge": purgeTrashedPages,
  [FETCH_JOB]: fetchLinkPreview,
  "link-previews.cleanup": cleanUpLinkPreviews,
};
