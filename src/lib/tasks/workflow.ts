import { SETTABLE_FIELDS, TRIGGER_FIELDS } from "@/lib/automations/rules";
import {
  EVERYWHERE,
  ONE_WAY,
  type StepData,
  type StepType,
  type WorkflowArea,
} from "@/lib/workflows/directory";

/** What projects and their tasks bring to workflows. */

const BY_ID = "customFields.";
/** Longer than a title, as the places for data take more room than what they stand for. */
const MAX_TITLE_TEXT = 5_000;

const TRIGGER: Pick<StepType, "kind" | "places" | "outlets"> & {
  data: readonly StepData[];
} = {
  kind: "trigger",
  places: ["project"],
  outlets: ONE_WAY,
  data: [
    { name: "task", type: "task" },
    { name: "project", type: "project" },
    { name: "day", type: "date" },
  ],
};

export const TASK_WORKFLOW = {
  area: "tasks",
  objects: [
    {
      type: "task",
      fields: [
        { name: "title", type: "text" },
        { name: "status", type: "option" },
        { name: "type", type: "option" },
        { name: "priority", type: "option" },
        { name: "milestone", type: "boolean" },
        { name: "labels", type: "option", list: true },
        { name: "assignee", type: "person" },
        { name: "agent", type: "person" },
        { name: "planned", type: "date" },
        { name: "deadline", type: "date" },
      ],
      byId: BY_ID,
    },
    { type: "project", fields: [{ name: "name", type: "text" }] },
  ],
  steps: [
    { ...TRIGGER, type: "task.created", settings: [] },
    {
      ...TRIGGER,
      type: "task.status_changed",
      settings: [
        { name: "value", kind: "value", field: "status", optional: true },
      ],
    },
    {
      ...TRIGGER,
      type: "task.field_changed",
      settings: [
        {
          name: "field",
          kind: "field",
          names: TRIGGER_FIELDS,
          byId: BY_ID,
          fits: "watched",
        },
        { name: "value", kind: "value", of: "field", optional: true },
      ],
    },
    { ...TRIGGER, type: "task.planned_reached", settings: [] },
    { ...TRIGGER, type: "task.deadline_reached", settings: [] },
    {
      type: "task.set_field",
      kind: "action",
      places: EVERYWHERE,
      settings: [
        { name: "task", kind: "data", objects: ["task"] },
        {
          name: "field",
          kind: "field",
          of: "task",
          names: SETTABLE_FIELDS,
          byId: BY_ID,
          fits: "settable",
        },
        { name: "value", kind: "value", of: "field" },
      ],
      outlets: ONE_WAY,
      data: [],
    },
    {
      type: "task.create",
      kind: "action",
      places: EVERYWHERE,
      settings: [
        { name: "projectId", kind: "id", of: "project" },
        { name: "title", kind: "text", maxLength: MAX_TITLE_TEXT },
      ],
      outlets: ONE_WAY,
      data: [{ name: "task", type: "task" }],
    },
  ],
} as const satisfies WorkflowArea;
