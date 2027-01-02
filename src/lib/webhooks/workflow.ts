import { ONE_WAY, type WorkflowArea } from "@/lib/workflows/directory";

/** What webhooks bring to workflows. Only projects and bases have some. */
export const WEBHOOK_WORKFLOW = {
  area: "webhooks",
  steps: [
    {
      type: "webhook.call",
      kind: "action",
      places: ["project", "base"],
      settings: [
        { name: "webhookId", kind: "id", of: "webhook" },
        { name: "about", kind: "data", objects: ["task", "entry"] },
      ],
      outlets: ONE_WAY,
      data: [],
    },
  ],
} as const satisfies WorkflowArea;
