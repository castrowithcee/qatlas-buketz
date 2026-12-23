import { LINK_BACKFILL_JOB, backfillTaskLinks } from "@/lib/links";
import {
  deleteCoveredDescriptions,
  followTaskDescription,
  purgeTrashedTasks,
  saveRestingDescription,
  TASK_DESCRIPTION_JOB,
  TASK_VERSION_JOB,
} from "@/lib/tasks";
import type { JobHandlers } from "../registry";

export const aufgabenHandlers: JobHandlers = {
  "tasks.purge": purgeTrashedTasks,
  [LINK_BACKFILL_JOB]: backfillTaskLinks,
  [TASK_DESCRIPTION_JOB]: followTaskDescription,
  [TASK_VERSION_JOB]: saveRestingDescription,
  "task_descriptions.cleanup": deleteCoveredDescriptions,
};
