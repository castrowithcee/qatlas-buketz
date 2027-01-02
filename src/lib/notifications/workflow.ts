import {
  EVERYWHERE,
  ONE_WAY,
  type WorkflowArea,
} from "@/lib/workflows/directory";

/** What notifications bring to workflows. */
export const NOTIFICATION_WORKFLOW = {
  area: "notifications",
  steps: [
    {
      type: "notification.send",
      kind: "action",
      places: EVERYWHERE,
      settings: [
        { name: "to", kind: "person" },
        { name: "about", kind: "data", objects: ["task", "entry"] },
      ],
      outlets: ONE_WAY,
      data: [],
    },
  ],
} as const satisfies WorkflowArea;
