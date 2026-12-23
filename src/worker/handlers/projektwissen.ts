import {
  cleanUpLinkPreviews,
  FETCH_JOB,
  fetchLinkPreview,
} from "@/lib/link-previews/job";
import type { JobHandlers } from "../registry";

export const projektwissenHandlers: JobHandlers = {
  [FETCH_JOB]: fetchLinkPreview,
  "link-previews.cleanup": cleanUpLinkPreviews,
};
