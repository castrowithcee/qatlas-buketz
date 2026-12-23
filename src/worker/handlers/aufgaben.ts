import { LINK_BACKFILL_JOB, backfillTaskLinks } from "@/lib/links";
import { purgeTrashedTasks } from "@/lib/tasks";
import type { JobHandlers } from "../registry";

export const aufgabenHandlers: JobHandlers = {
  "tasks.purge": purgeTrashedTasks,
  [LINK_BACKFILL_JOB]: backfillTaskLinks,
};
