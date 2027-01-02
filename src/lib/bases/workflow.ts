import { TRIGGER_COMPARISONS } from "@/lib/automations/base-rules";
import {
  EVERYWHERE,
  ONE_WAY,
  type Setting,
  type StepData,
  type StepType,
  type WorkflowArea,
} from "@/lib/workflows/directory";

/** What bases and their entries bring to workflows. */

const TRIGGER: Pick<StepType, "kind" | "places" | "outlets"> & {
  data: readonly StepData[];
} = {
  kind: "trigger",
  places: ["base"],
  outlets: ONE_WAY,
  data: [
    { name: "entry", type: "entry" },
    { name: "table", type: "table" },
    { name: "base", type: "base" },
    { name: "day", type: "date" },
  ],
};
const TABLE: Setting = { name: "tableId", kind: "id", of: "table" };
const field = (of: string, fits: string): Setting => ({
  name: "fieldId",
  kind: "field",
  of,
  byId: "",
  fits,
});
const WANTED: Setting = {
  name: "value",
  kind: "value",
  of: "fieldId",
  optional: true,
};

export const BASE_WORKFLOW = {
  area: "bases",
  objects: [
    {
      type: "entry",
      fields: [{ name: "name", type: "text" }],
      byId: "values.",
    },
    { type: "table", fields: [{ name: "name", type: "text" }] },
    { type: "base", fields: [{ name: "name", type: "text" }] },
  ],
  steps: [
    { ...TRIGGER, type: "entry.created", settings: [TABLE] },
    {
      ...TRIGGER,
      type: "entry.field_changed",
      settings: [
        TABLE,
        field("tableId", "watched"),
        {
          name: "comparison",
          kind: "choice",
          choices: TRIGGER_COMPARISONS,
          optional: true,
        },
        WANTED,
      ],
    },
    {
      ...TRIGGER,
      type: "entry.choice_changed",
      settings: [TABLE, field("tableId", "choice"), WANTED],
    },
    {
      ...TRIGGER,
      type: "entry.date_reached",
      settings: [TABLE, field("tableId", "date")],
    },
    {
      ...TRIGGER,
      type: "entry.button_pressed",
      settings: [TABLE, field("tableId", "button")],
    },
    {
      type: "entry.set_field",
      kind: "action",
      places: EVERYWHERE,
      settings: [
        { name: "entry", kind: "data", objects: ["entry"] },
        field("entry", "settable"),
        { name: "value", kind: "value", of: "fieldId" },
      ],
      outlets: ONE_WAY,
      data: [],
    },
  ],
} as const satisfies WorkflowArea;
