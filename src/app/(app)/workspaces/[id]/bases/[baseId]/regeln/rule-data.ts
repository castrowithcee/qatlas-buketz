import type { RuleEntry, RunItem, WorkflowEntry } from "@/app/_ui/rules/types";
import type { Actor } from "@/lib/auth/actor";
import { baseEntryPath } from "@/lib/auth/routes";
import {
  isRule,
  listBaseAutomationRuns,
  listBaseAutomations,
  type BaseAutomation,
  type BaseAutomationRun,
} from "@/lib/automations";
import { nameBasePeople, type BaseTable } from "@/lib/bases";
import { comparedAs, isMoment } from "@/lib/bases/entry";
import { hasOptions, holdsNoValue, isComputed } from "@/lib/fields/value";
import type { PeopleScope } from "@/lib/people/rules";
import { hasProjectPermission } from "@/lib/permissions";
import { listProjects } from "@/lib/projects";
import { listBaseWebhooks } from "@/lib/webhooks";
import { entryTime } from "../../../projekte/[projectId]/aufgaben/detail/entry-time";
import { loadFields } from "../tabellen/[tableId]/data";
import type { EntryField } from "../tabellen/[tableId]/types";
import type { RuleChoices, StoredRule } from "./draft";
import {
  actionText,
  pauseText,
  runText,
  triggerText,
  type RuleContext,
  type RuleField,
} from "./sentence";

export const RUN_PAGE = 10;

/** What the browser gets of a rule: what the window needs, and ready to show. */
export type RuleItem = StoredRule & RuleEntry;

export type RuleData = {
  rules: RuleItem[];
  /** What is no rule, or has changes that are not published. */
  workflows: WorkflowEntry[];
  choices: RuleChoices;
};

/** What a rule can do with a field, as the check of a rule sees it. */
export function ruleField(field: EntryField): RuleField {
  const as = comparedAs(field);
  const isList = field.type === "link" || field.type === "file";
  const watched =
    field.type === "formula"
      ? field.isKept === true && field.result != null
      : !isComputed(field.type) && !holdsNoValue(field.type);
  const settable =
    !isComputed(field.type) && !holdsNoValue(field.type) && !isList;
  const valued = as && !isList && !isMoment(as.type) ? as.type : null;
  return {
    id: field.id,
    name: field.name,
    type: valued,
    options: field.options.map(({ id, name, active, color, icon }) => ({
      id,
      name,
      color,
      icon,
      active,
    })),
    canEmpty: !field.required && valued !== "checkbox",
    watched,
    choice: hasOptions(field.type),
    dated: watched && as?.type === "date" && !as.list,
    settable,
    isPerson: field.type === "person",
    label: field.type === "button" ? (field.label ?? field.name) : null,
  };
}

/** The rules of a base with what their window offers. */
export async function loadRules(
  actor: Actor,
  workspaceId: string,
  baseId: string,
  tables: Pick<BaseTable, "id" | "name">[],
): Promise<RuleData | "not_found" | "forbidden"> {
  const result = await listBaseAutomations(actor, baseId);
  if (result.status !== "ok") return result.status;
  const stored = result.items.filter(isRule);
  const [fields, projects, accounts, webhooks] = await Promise.all([
    Promise.all(tables.map(({ id }) => loadFields(actor, baseId, id))),
    listProjects(actor, workspaceId),
    nameBasePeople(
      actor,
      baseId,
      [],
      // Of all values only the ids of accounts find somebody.
      stored
        .flatMap(({ trigger, action }) => [
          "value" in trigger ? trigger.value : null,
          action.type === "set_field" ? action.value : null,
          "accountId" in action ? action.accountId : null,
        ])
        .filter((value) => typeof value === "string"),
    ),
    listBaseWebhooks(actor, baseId),
  ]);
  if (webhooks.status !== "ok") return webhooks.status;
  const editable = await Promise.all(
    projects.map(
      async (project) =>
        !project.archived &&
        (await hasProjectPermission(actor, project.id, "project.edit")),
    ),
  );
  const named = ({ id, name }: { id: string; name: string }) => ({ id, name });
  const people = accounts.map(named);
  // A person field offers who sees the base, as everywhere in it.
  const peopleScope: PeopleScope = {
    kind: "viewers",
    at: { placeIds: [baseId] },
  };
  const choices: RuleChoices = {
    tables: tables.map((table, at) => ({
      ...named(table),
      fields: (fields[at] ?? []).map((field) => {
        const read = ruleField(field);
        return field.type === "person"
          ? { ...read, options: people, people: peopleScope }
          : read;
      }),
    })),
    projects: projects.filter((_, at) => editable[at]).map(named),
    people,
    peopleScope,
    webhooks: webhooks.items.map(({ id, url }) => ({ id, name: url })),
    taken: Object.fromEntries(
      stored.flatMap(({ id, trigger }) =>
        trigger.type === "entry.button_pressed" ? [[trigger.fieldId, id]] : [],
      ),
    ),
  };
  const context = { ...choices, projects: projects.map(named) };
  return {
    choices,
    rules: stored
      .filter(({ readOnly }) => !readOnly)
      .map((rule) => ruleItem(rule, context)),
    workflows: result.items
      .filter(({ readOnly }) => readOnly)
      .map((workflow) => ({
        ...entryOf(workflow),
        name: workflow.name,
        published: workflow.trigger !== null,
      })),
  };
}

/** What a list shows of both. */
function entryOf(rule: BaseAutomation) {
  const { lastRun } = rule;
  return {
    id: rule.id,
    version: rule.version,
    active: rule.active,
    account: rule.account,
    tokenName: rule.tokenName,
    halted: rule.pauseReason && pauseText(rule.pauseReason, rule.account.name),
    last: lastRun
      ? `${lastRun.status === "done" ? "Zuletzt ausgeführt" : "Zuletzt fehlgeschlagen"}: ${entryTime(lastRun.finishedAt)}`
      : "Noch nicht ausgeführt",
  };
}

function ruleItem(
  rule: BaseAutomation & StoredRule,
  context: RuleContext,
): RuleItem {
  const { trigger, action } = rule;
  return {
    ...entryOf(rule),
    trigger,
    action,
    when: triggerText(trigger, context),
    then: actionText(action, trigger.tableId, context),
  };
}

const runItem = (
  run: BaseAutomationRun,
  workspaceId: string,
  baseId: string,
): RunItem => ({
  id: run.id,
  time: entryTime(run.finishedAt ?? run.happenedAt),
  ...runText(run),
  failed: run.status === "failed",
  target: run.object && {
    title: run.object.title || "Ohne Namen",
    href: baseEntryPath(workspaceId, baseId, run.object.tableId, run.object.id),
  },
  by: run.pressedBy
    ? `Gedrückt von ${run.pressedBy.name}${run.pressedByToken ? ` über den Agent „${run.pressedByToken}“` : ""}`
    : undefined,
});

/** A page of the log, the newest first. Null without the right to read it. */
export async function runPage(
  actor: Actor,
  workspaceId: string,
  baseId: string,
  ruleId: string,
  after: string | null,
) {
  const page = await listBaseAutomationRuns(actor, baseId, ruleId, {
    limit: RUN_PAGE,
    after: after === null ? null : { seq: after },
  });
  if (page.status !== "ok") return null;
  return {
    items: page.items.map((run) => runItem(run, workspaceId, baseId)),
    next: page.next?.seq ?? null,
  };
}
