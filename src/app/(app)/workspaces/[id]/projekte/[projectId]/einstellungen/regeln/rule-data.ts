import type { Actor } from "@/lib/auth/actor";
import { taskPath } from "@/lib/auth/routes";
import {
  listAutomationRuns,
  listAutomations,
  type Automation,
  type AutomationRun,
} from "@/lib/automations";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { getProjectFields } from "@/lib/fields";
import { hasProjectPermission } from "@/lib/permissions";
import { listProjects } from "@/lib/projects";
import { getTaskView } from "@/lib/tasks";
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
export type RuleItem = StoredRule & {
  id: string;
  version: number;
  active: boolean;
  account: { id: string; name: string };
  when: string;
  then: string;
  /** Why it was halted, null for one that runs or that somebody switched off. */
  halted: string | null;
  /** The last time it did something or failed to. */
  last: string;
};

export type RuleData = { rules: RuleItem[]; choices: RuleChoices };

/** The rules of a project with what their window offers. */
export async function loadRules(
  actor: Actor,
  workspaceId: string,
  projectId: string,
): Promise<RuleData | "not_found" | "forbidden"> {
  const result = await listAutomations(actor, projectId);
  if (result.status !== "ok") return result.status;
  const [view, data, custom, projects, webhooks] = await Promise.all([
    getTaskView(actor, projectId, null),
    getWorkspaceCatalogs(actor, workspaceId),
    getProjectFields(actor, projectId, "task"),
    listProjects(actor, workspaceId),
    listWebhooks(actor, projectId),
  ]);
  if (!view || !data || webhooks.status !== "ok") return "forbidden";
  const editable = await Promise.all(
    projects.map(
      async (project) =>
        !project.archived &&
        (await hasProjectPermission(actor, project.id, "project.edit")),
    ),
  );
  const named = ({ id, name }: { id: string; name: string }) => ({ id, name });
  const people = view.people.map(named);
  const choices: RuleChoices = {
    fields: ruleFields({
      statuses: data.catalogs.statuses,
      types: data.catalogs["task-types"],
      labels: data.catalogs.labels,
      assignable: view.people.filter(({ assignable }) => assignable).map(named),
      people,
      custom,
    }),
    projects: projects.filter((_, at) => editable[at]).map(named),
    people,
    webhooks: webhooks.items.map(({ id, url }) => ({ id, name: url })),
  };
  const context = { ...choices, projects: projects.map(named) };
  return {
    choices,
    rules: result.items.map((rule) => ruleItem(rule, context)),
  };
}

function ruleItem(
  rule: Automation,
  context: Parameters<typeof triggerText>[1],
): RuleItem {
  const { lastRun } = rule;
  return {
    id: rule.id,
    version: rule.version,
    active: rule.active,
    account: rule.account,
    trigger: rule.trigger,
    action: rule.action,
    when: triggerText(rule.trigger, context),
    then: actionText(rule.action, context),
    halted: rule.pauseReason && pauseText(rule.pauseReason, rule.account.name),
    last: lastRun
      ? `${lastRun.status === "done" ? "Zuletzt ausgeführt" : "Zuletzt fehlgeschlagen"}: ${entryTime(lastRun.finishedAt)}`
      : "Noch nicht ausgeführt",
  };
}

export type RunItem = {
  id: string;
  time: string;
  result: string;
  reason: string | null;
  failed: boolean;
  /** Null once the person does not see it. */
  task: { title: string; href: string } | null;
};

const runItem = (
  run: AutomationRun,
  workspaceId: string,
  projectId: string,
): RunItem => ({
  id: run.id,
  time: entryTime(run.finishedAt ?? run.happenedAt),
  ...runText(run),
  failed: run.status === "failed",
  task: run.object && {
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
