import type { RuleEntry, RunItem, WorkflowEntry } from "@/app/_ui/rules/types";
import type { Actor } from "@/lib/auth/actor";
import { taskPath } from "@/lib/auth/routes";
import {
  isRule,
  listAutomationRuns,
  listAutomations,
  type Automation,
  type AutomationRun,
} from "@/lib/automations";
import { getWorkspaceCatalogs, type CatalogEntry } from "@/lib/catalogs";
import { getProjectCatalogs } from "@/lib/catalogs/lists";
import { getProjectFields } from "@/lib/fields";
import { checkPeople } from "@/lib/people";
import { hasProjectPermission } from "@/lib/permissions";
import { listProjects } from "@/lib/projects";
import { listWebhooks } from "@/lib/webhooks";
import { entryTime } from "../../aufgaben/detail/entry-time";
import type { RuleChoices, StoredRule } from "./draft";
import {
  actionText,
  pauseText,
  ruleFields,
  runText,
  triggerText,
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

/** The rules of a project with what their window offers. */
export async function loadRules(
  actor: Actor,
  workspaceId: string,
  projectId: string,
): Promise<RuleData | "not_found" | "forbidden"> {
  const result = await listAutomations(actor, projectId);
  if (result.status !== "ok") return result.status;
  const stored = result.items.filter(isRule);
  const peopleAt = { placeIds: [projectId] };
  const peopleScope = { kind: "viewers", at: peopleAt } as const;
  const [people, data, lists, custom, projects, webhooks] = await Promise.all([
    // Of all values only the ids of accounts find somebody.
    checkPeople(
      actor,
      peopleScope,
      stored
        .flatMap(({ trigger, action }) => [
          "value" in trigger ? trigger.value : null,
          action.type === "set_field" ? action.value : null,
          action.type === "notify" ? action.accountId : null,
        ])
        .filter((value) => typeof value === "string"),
    ),
    getWorkspaceCatalogs(actor, workspaceId),
    getProjectCatalogs(actor, projectId),
    getProjectFields(actor, projectId, "task"),
    listProjects(actor, workspaceId),
    listWebhooks(actor, projectId),
  ]);
  if (!data || !lists || webhooks.status !== "ok") return "forbidden";
  const editable = await Promise.all(
    projects.map(
      async (project) =>
        !project.archived &&
        (await hasProjectPermission(actor, project.id, "project.edit")),
    ),
  );
  const named = ({ id, name }: { id: string; name: string }) => ({ id, name });
  const fieldsWith = (statuses: CatalogEntry[], types: CatalogEntry[]) =>
    ruleFields({
      statuses,
      types,
      labels: data.catalogs.labels,
      people: people.map(named),
      peopleAt,
      custom,
    });
  const { statuses, "task-types": types } = data.catalogs;
  const choices: RuleChoices = {
    fields: fieldsWith(
      statuses.filter(({ listId }) => listId === lists.statuses.listId),
      types.filter(({ listId }) => listId === lists.taskTypes.listId),
    ),
    projects: projects.filter((_, at) => editable[at]).map(named),
    people: people.map(named),
    peopleScope,
    webhooks: webhooks.items.map(({ id, url }) => ({ id, name: url })),
  };
  // A rule keeps its value when the project takes another list, so its name can be in any.
  const context = {
    ...choices,
    fields: fieldsWith(statuses, types),
    projects: projects.map(named),
  };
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
function entryOf(rule: Automation) {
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
  rule: Automation & StoredRule,
  context: Parameters<typeof triggerText>[1],
): RuleItem {
  const { trigger, action } = rule;
  return {
    ...entryOf(rule),
    trigger,
    action,
    when: triggerText(trigger, context),
    then: actionText(action, context),
  };
}

const runItem = (
  run: AutomationRun,
  workspaceId: string,
  projectId: string,
): RunItem => ({
  id: run.id,
  time: entryTime(run.finishedAt ?? run.happenedAt),
  ...runText(run),
  failed: run.status === "failed",
  target: run.object && {
    title: run.object.title,
    href: taskPath(workspaceId, projectId, run.object.id),
  },
});

/** A page of the log, the newest first. Null without the right to read it. */
export async function runPage(
  actor: Actor,
  workspaceId: string,
  projectId: string,
  ruleId: string,
  after: string | null,
) {
  const page = await listAutomationRuns(actor, projectId, ruleId, {
    limit: RUN_PAGE,
    after: after === null ? null : { seq: after },
  });
  if (page.status !== "ok") return null;
  return {
    items: page.items.map((run) => runItem(run, workspaceId, projectId)),
    next: page.next?.seq ?? null,
  };
}
