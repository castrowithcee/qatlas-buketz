import { purgeTrashedTasks } from "@/lib/tasks";
import type { JobHandlers } from "../registry";

export const aufgabenHandlers: JobHandlers = {
  "tasks.purge": purgeTrashedTasks,
};
