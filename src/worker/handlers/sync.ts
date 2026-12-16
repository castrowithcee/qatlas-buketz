import { deleteExpiredChanges } from "@/lib/sync";
import type { JobHandlers } from "../registry";

export const syncHandlers: JobHandlers = {
  "changes.cleanup": deleteExpiredChanges,
};
