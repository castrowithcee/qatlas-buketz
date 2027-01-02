import { BASE_WORKFLOW } from "@/lib/bases/workflow";
import { NOTIFICATION_WORKFLOW } from "@/lib/notifications/workflow";
import { TASK_WORKFLOW } from "@/lib/tasks/workflow";
import { WEBHOOK_WORKFLOW } from "@/lib/webhooks/workflow";
import { CONTROL_WORKFLOW } from "./control";
import { createDirectory } from "./directory";

/** The areas that take part. A further one is added here, and nowhere else in this folder. */
export const WORKFLOW_DIRECTORY = createDirectory([
  CONTROL_WORKFLOW,
  TASK_WORKFLOW,
  BASE_WORKFLOW,
  NOTIFICATION_WORKFLOW,
  WEBHOOK_WORKFLOW,
]);
