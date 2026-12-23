import { deleteExpiredNotifications } from "@/lib/notifications";
import type { JobHandlers } from "../registry";

export const zusammenarbeitHandlers: JobHandlers = {
  "notifications.cleanup": deleteExpiredNotifications,
};
