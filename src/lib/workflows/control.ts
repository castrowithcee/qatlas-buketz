import { BASE_MATCHES } from "@/lib/bases/rules";
import { EVERYWHERE, ONE_WAY, type WorkflowArea } from "./directory";

/** The steps that decide how a workflow goes on. */

export const OTHERWISE = "otherwise";

export const CONTROL_WORKFLOW = {
  area: "flow",
  steps: [
    {
      type: "flow.if",
      kind: "control",
      places: EVERYWHERE,
      settings: [
        { name: "match", kind: "choice", choices: BASE_MATCHES },
        { name: "conditions", kind: "conditions" },
      ],
      outlets: [{ name: "met" }, { name: OTHERWISE }],
      data: [],
    },
    {
      type: "flow.switch",
      kind: "control",
      places: EVERYWHERE,
      settings: [
        { name: "data", kind: "data" },
        { name: "cases", kind: "cases", of: "data" },
      ],
      outlets: [{ casesOf: "cases" }, { name: OTHERWISE }],
      data: [],
    },
    {
      type: "flow.each",
      kind: "control",
      places: EVERYWHERE,
      settings: [{ name: "list", kind: "data", objects: [], list: true }],
      outlets: [{ name: "each" }, { name: "done" }],
      data: [{ name: "item", type: "value", itemOf: "list", outlet: "each" }],
    },
    {
      type: "flow.wait",
      kind: "control",
      places: EVERYWHERE,
      settings: [{ name: "time", kind: "time" }],
      outlets: ONE_WAY,
      data: [],
    },
  ],
} as const satisfies WorkflowArea;
