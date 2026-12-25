import {
  deleteExpiredNotifications,
  deliverNotification,
} from "@/lib/notifications";
import { deliverPush } from "@/lib/notifications/push/deliver";
import { PUSH_JOB } from "@/lib/notifications/push/job";
import {
  MENTIONS_JOB,
  tellTextMentions,
} from "@/lib/notifications/text-mentions";
import { DOMAIN_MAIL_JOB, mailDomainManagers } from "@/lib/shares/domain-job";
import type { JobHandlers } from "../registry";

export const zusammenarbeitHandlers: JobHandlers = {
  "notifications.cleanup": deleteExpiredNotifications,
  "notifications.deliver": deliverNotification,
  [PUSH_JOB]: deliverPush,
  [MENTIONS_JOB]: tellTextMentions,
  [DOMAIN_MAIL_JOB]: (payload) => mailDomainManagers(payload),
};
