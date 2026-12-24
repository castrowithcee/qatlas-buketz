import {
  deleteExpiredNotifications,
  deliverNotification,
} from "@/lib/notifications";
import {
  MENTIONS_JOB,
  tellTextMentions,
} from "@/lib/notifications/text-mentions";
import type { JobHandlers } from "../registry";

export const zusammenarbeitHandlers: JobHandlers = {
  "notifications.cleanup": deleteExpiredNotifications,
  "notifications.deliver": deliverNotification,
  [MENTIONS_JOB]: tellTextMentions,
};
