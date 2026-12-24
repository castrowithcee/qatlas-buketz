import {
  deleteExpiredNotifications,
  deliverNotification,
} from "@/lib/notifications";
import { deliverPush } from "@/lib/notifications/push/deliver";
import { PUSH_JOB } from "@/lib/notifications/push/job";
import type { JobHandlers } from "../registry";

export const zusammenarbeitHandlers: JobHandlers = {
  "notifications.cleanup": deleteExpiredNotifications,
  "notifications.deliver": deliverNotification,
  [PUSH_JOB]: deliverPush,
};
