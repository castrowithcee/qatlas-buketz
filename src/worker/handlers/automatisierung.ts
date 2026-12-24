import { tendAutomations } from "@/lib/automations";
import { deliverWebhook, tendWebhooks } from "@/lib/webhooks";
import type { JobHandlers } from "../registry";

export const automatisierungHandlers: JobHandlers = {
  "webhooks.deliver": deliverWebhook,
  "webhooks.cleanup": tendWebhooks,
  "automations.cleanup": tendAutomations,
};
