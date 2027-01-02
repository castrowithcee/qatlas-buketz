import type { Finding } from "@/lib/workflows/check";
import { readValue, textParts } from "@/lib/workflows/data";
import {
  NEXT,
  WORKFLOW_FORMAT_VERSION,
  type Workflow,
  type WorkflowStep,
} from "@/lib/workflows/schema";
import {
  BASE_TRIGGER_TYPES,
  type BASE_PLACEHOLDERS,
  type BaseAutomationAction,
  type BaseAutomationTrigger,
} from "./base-rules";
import {
  TRIGGER_TYPES,
  type AutomationAction,
  type AutomationTrigger,
  type PLACEHOLDERS,
} from "./rules";

/**
 * A rule as a workflow of two steps and back, and what of a workflow goes beyond a rule. Without database access and
 * without a check: what is wrong with a rule stays wrong with its workflow.
 */

type OrHidden<Action> = Action extends { type: "create_task" }
  ? Omit<Action, "projectId"> & { projectId: string | null }
  : Action extends { type: "call_webhook" }
    ? Omit<Action, "webhookId"> & { webhookId: string | null }
    : Action;
/** Null stands for a project or webhook that is hidden from whoever reads the rule. */
export type ProjectRule = {
  trigger: AutomationTrigger;
  action: OrHidden<AutomationAction>;
};
export type BaseRule = {
  trigger: BaseAutomationTrigger;
  action: OrHidden<BaseAutomationAction>;
};
export type AnyRule = ProjectRule | BaseRule;

type Settings = WorkflowStep["settings"];
type Names<Placeholders extends readonly string[]> = Record<
  Placeholders[number],
  string
>;
/** What the placeholders of a title are called in a workflow. */
const IN_PROJECT: Names<typeof PLACEHOLDERS> = {
  Name: "task.title",
  Projekt: "project.name",
  Datum: "day",
};
const IN_BASE: Names<typeof BASE_PLACEHOLDERS> = {
  Name: "entry.name",
  Tabelle: "table.name",
  Base: "base.name",
  Datum: "day",
};
const VALUES = "entry.values.";

const isOfBase = (trigger: string) =>
  (BASE_TRIGGER_TYPES as readonly string[]).includes(trigger);
const isOfProject = (trigger: string) =>
  (TRIGGER_TYPES as readonly string[]).includes(trigger);

/** Without parts that are undefined, which JSON does not have. */
const given = (settings: Settings): Settings =>
  Object.fromEntries(
    Object.entries(settings).filter(([, value]) => value !== undefined),
  );

function stepOf(
  { trigger, action }: AnyRule,
  triggerId: string,
): Pick<WorkflowStep, "type" | "settings"> {
  const [object, names]: [string, Record<string, string>] = isOfBase(
    trigger.type,
  )
    ? ["entry", IN_BASE]
    : ["task", IN_PROJECT];
  const about = `${triggerId}.${object}`;
  switch (action.type) {
    case "set_field":
      return {
        type: `${object}.set_field`,
        settings: { [object]: about, ...action, type: undefined },
      };
    case "create_task": {
      const title = action.title.replace(/\{([^{}]*)\}/g, (found, name) =>
        Object.hasOwn(names, name) ? `{{${triggerId}.${names[name]}}}` : found,
      );
      return {
        type: "task.create",
        settings: { projectId: action.projectId, title },
      };
    }
    case "notify":
      return {
        type: "notification.send",
        settings: {
          to:
            "fieldId" in action
              ? { data: `${triggerId}.${VALUES}${action.fieldId}` }
              : (action.accountId ?? { data: `${triggerId}.task.assignee` }),
          about,
        },
      };
    case "call_webhook":
      return {
        type: "webhook.call",
        settings: { webhookId: action.webhookId, about },
      };
  }
}

/** With the ids and positions of `like`, a workflow that is a rule already. */
export function workflowOfRule(rule: AnyRule, like?: Workflow): Workflow {
  const { type, ...settings } = rule.trigger;
  const former = like && beginning(like);
  const { id: trigger = "trigger", ...triggerAt } = placeOf(former?.trigger);
  const { id: next = "action", ...nextAt } = placeOf(former?.next);
  const action = stepOf(rule, trigger);
  return {
    version: WORKFLOW_FORMAT_VERSION,
    steps: [
      { id: trigger, type, settings: given(settings), ...triggerAt },
      {
        ...{ id: next, type: action.type, settings: given(action.settings) },
        ...nextAt,
      },
    ],
    connections: [{ from: trigger, outlet: NEXT, to: next }],
  };
}

const placeOf = (
  step: WorkflowStep | undefined,
): Partial<Pick<WorkflowStep, "id" | "position">> =>
  step
    ? { id: step.id, ...(step.position && { position: step.position }) }
    : {};

/** The title with placeholders in place of data, null when a rule has none for it or would read the text otherwise. */
function titleOf(
  text: unknown,
  trigger: string,
  names: Record<string, string>,
): string | null {
  if (typeof text !== "string") return null;
  const parts = textParts(text).map((part) => {
    if ("text" in part) return /\{[^{}]*\}/.test(part.text) ? null : part.text;
    const name = Object.keys(names).find(
      (placeholder) => part.data === `${trigger}.${names[placeholder]}`,
    );
    return name === undefined ? null : `{${name}}`;
  });
  return parts.includes(null) ? null : parts.join("");
}

function actionOf(
  { type, settings }: WorkflowStep,
  trigger: WorkflowStep,
): AnyRule["action"] | null {
  const [object, names] = isOfBase(trigger.type)
    ? (["entry", IN_BASE] as const)
    : (["task", IN_PROJECT] as const);
  const about = `${trigger.id}.${object}`;
  switch (type) {
    case `${object}.set_field`: {
      const { [object]: target, ...rest } = settings;
      const value = readValue(rest.value);
      return target === about && value && "literal" in value
        ? ({ type: "set_field", ...rest } as AnyRule["action"])
        : null;
    }
    case "task.create": {
      const title = titleOf(settings.title, trigger.id, names);
      return title === null
        ? null
        : {
            type: "create_task",
            projectId: settings.projectId as string | null,
            title,
          };
    }
    case "notification.send": {
      const to = readValue(settings.to);
      if (settings.about !== about || !to || "text" in to) return null;
      if ("literal" in to) {
        return { type: "notify", accountId: to.literal as string };
      }
      if (object === "task") {
        return to.data === `${about}.assignee`
          ? { type: "notify", accountId: null }
          : null;
      }
      const values = `${trigger.id}.${VALUES}`;
      return to.data.startsWith(values)
        ? { type: "notify", fieldId: to.data.slice(values.length) }
        : null;
    }
    case "webhook.call":
      return settings.about === about
        ? {
            type: "call_webhook",
            webhookId: settings.webhookId as string | null,
          }
        : null;
    default:
      return null;
  }
}

/** The trigger of a rule and the step after it, as far as the workflow has them. */
function beginning({ steps, connections }: Workflow) {
  const trigger = steps.find(({ type }) => isOfProject(type) || isOfBase(type));
  const way = connections.find(({ from }) => from === trigger?.id);
  return { trigger, next: steps.find(({ id }) => id === way?.to) };
}

/** The rule that does the same as a workflow without findings, null when there is none. */
export function ruleOfWorkflow(workflow: Workflow): AnyRule | null {
  const { trigger, next } = beginning(workflow);
  if (!trigger || !next) return null;
  if (workflow.steps.length > 2 || workflow.connections.length > 1) return null;
  const action = actionOf(next, trigger);
  const { type, settings } = trigger;
  return action && ({ trigger: { type, ...settings }, action } as AnyRule);
}

/**
 * The steps that nothing carries out yet, because the worker knows rules alone. The only place that keeps such a
 * workflow from being published.
 */
export function findNotRunnable(workflow: Workflow): Finding[] {
  const { trigger, next } = beginning(workflow);
  const runs = trigger && next && actionOf(next, trigger) ? next : null;
  return workflow.steps
    .filter((step) => step !== trigger && step !== runs)
    .map(({ id }) => ({
      code: "not_runnable",
      stepId: id,
      setting: null,
      value: null,
    }));
}
