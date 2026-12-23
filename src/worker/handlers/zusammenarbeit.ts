import {
  deleteExpiredNotifications,
  deliverNotification,
} from "@/lib/notifications";
import type { JobHandlers } from "../registry";

export const zusammenarbeitHandlers: JobHandlers = {
  "notifications.cleanup": deleteExpiredNotifications,
  "notifications.deliver": deliverNotification,
};
