import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasProjectPermission } from "@/lib/permissions";
import { instant, micros, personSql } from "@/lib/tasks/sql";
import {
  checkAction,
  checkReach,
  checkTrigger,
  type InvalidAutomation,
} from "./check";
import {
  isId,
  MAX_AUTOMATIONS,
  type AutomationAction,
  type AutomationPauseReason,
  type AutomationRunReason,
  type AutomationRunStatus,
  type AutomationTrigger,
} from "./rules";

export type { InvalidAutomation } from "./check";
export * from "./rules";
export { carryOutNextRun } from "./run";

/**
 * Rules of a project: when this happens, do that. Everything here needs project.manage, and whatever changes
 * a rule a person as well, a token only reads. Nobody else learns that there are rules, which is why they are
 * not in the sequence of changes.
 *
 * A rule acts for the account that created it or changed it last. What sets it off arises in the
 * database (app.raise_automations, app.raise_due_automations), the worker carries it out (run.ts).
 */

export type Automation = {
  id: string;
  projectId: string;
  trigger: AutomationTrigger;
  action: VisibleAction;
  active: boolean;
  /** Null while it is active. */
  pauseReason: AutomationPauseReason | null;
  pausedAt: string | null;
  /** The account it acts for. */
  account: { id: string; name: string };
  /** The last time it did something or failed to, null before. */
  lastRun: { status: "done" | "failed"; finishedAt: string } | null;
  createdAt: string;
  version: number;
};

/** The action, with null for a project or webhook the actor does not see. */
type VisibleAction =
  | Exclude<AutomationAction, { type: "create_task" | "call_webhook" }>
  | { type: "create_task"; projectId: string | null; title: string }
  | { type: "call_webhook"; webhookId: string | null };

/** An entry of the log: one occasion for the rule and what became of it. */
export type AutomationRun = {
  id: string;
  status: AutomationRunStatus;
  /** Why it failed, was canceled or had nothing to do. */
  reason: AutomationRunReason | null;
  /** What set the rule off, null once the actor does not see it. */
  object: { type: "task"; id: string; title: string } | null;
  /** When the change was, or from when on the date counts as reached. */
  happenedAt: string;
  /** Null while it waits. */
  finishedAt: string | null;
};

// Subject to the policies, so nobody learns of a project or webhook that is hidden from them.
const ACTION_SQL = `CASE a.action ->> 'type'
  WHEN 'create_task' THEN a.action || jsonb_build_object('projectId',
    (SELECT p.id FROM project p WHERE p.id = (a.action ->> 'projectId')::uuid))
  WHEN 'call_webhook' THEN a.action || jsonb_build_object('webhookId',
    (SELECT w.id FROM webhook w WHERE w.id = (a.action ->> 'webhookId')::uuid))
  ELSE a.action END`;

const AUTOMATION_COLUMNS = `a.id, a.place_id AS "projectId",
  jsonb_build_object('type', a.trigger_type)
    || CASE WHEN a.trigger_field IS NULL THEN '{}' ELSE jsonb_build_object('field', a.trigger_field) END
    || CASE WHEN a.trigger_value IS NULL THEN '{}' ELSE jsonb_build_object('value', a.trigger_value) END AS trigger,
  ${ACTION_SQL} AS action, a.paused_at IS NULL AS active, a.pause_reason AS "pauseReason",
  ${instant("a.paused_at")} AS "pausedAt", ${personSql("a.account_id")} AS account,
  (SELECT json_build_object('status', r.status, 'finishedAt', ${instant("r.finished_at")})
     FROM automation_run r WHERE r.automation_id = a.id AND r.status IN ('done', 'failed')
    ORDER BY r.seq DESC LIMIT 1) AS "lastRun",
  ${instant("a.created_at")} AS "createdAt", a.version`;

export type AutomationRefusal = { status: "not_found" | "forbidden" };

/** Why the actor may not read or change the rules of the project, null when it may. */
async function refusal(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  access: "read" | "write",
): Promise<AutomationRefusal | null> {
  if (!(await clientHasProjectPermission(client, projectId, "project.view"))) {
    return { status: "not_found" };
  }
  return (access === "read" || actor.tokenId === undefined) &&
    (await clientHasProjectPermission(client, projectId, "project.manage"))
    ? null
    : { status: "forbidden" };
}

const selectAutomation = async (
  client: PoolClient,
  projectId: string,
  automationId: string,
): Promise<Automation | null> =>
  (isId(automationId)
    ? (
        await client.query<Automation>(
          `SELECT ${AUTOMATION_COLUMNS} FROM automation a WHERE a.place_id = $1 AND a.id = $2`,
          [projectId, automationId],
        )
      ).rows[0]
    : undefined) ?? null;

const selectPlace = async (client: PoolClient, projectId: string) =>
  (
    await client.query<{ projectId: string; workspaceId: string }>(
      `SELECT id AS "projectId", workspace_id AS "workspaceId" FROM project WHERE id = $1`,
      [projectId],
    )
  ).rows[0]!;

/** The time of creation in microseconds and the id of the last rule of a page. */
export type AutomationCursor = { key: string; id: string };
export type ListAutomationsResult =
  | { status: "ok"; items: Automation[]; next: AutomationCursor | null }
  | AutomationRefusal;

/** The rules of a project, the oldest first. */
export function listAutomations(
  actor: Actor,
  projectId: string,
  input: { limit: number; after: AutomationCursor | null } = {
    limit: MAX_AUTOMATIONS,
    after: null,
  },
): Promise<ListAutomationsResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId, "read");
    if (refused) return refused;
    const key = micros("a.created_at");
    // One extra row tells whether another page follows.
    const { rows } = await client.query<Automation & { key: string }>(
      `SELECT ${AUTOMATION_COLUMNS}, ${key}::text AS key FROM automation a
        WHERE a.place_id = $1
          AND ($2::bigint IS NULL OR (${key}, a.id) > ($2::bigint, $3::uuid))
        ORDER BY a.created_at, a.id LIMIT $4`,
      [
        projectId,
        input.after?.key ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = rows
      .slice(0, input.limit)
      .map(({ key, ...automation }) => ({ key, automation }));
    const last = page.at(-1);
    return {
      status: "ok" as const,
      items: page.map(({ automation }) => automation),
      next:
        last && rows.length > input.limit
          ? { key: last.key, id: last.automation.id }
          : null,
    };
  });
}

export type GetAutomationResult =
  { status: "ok"; automation: Automation } | AutomationRefusal;

export function getAutomation(
  actor: Actor,
  projectId: string,
  automationId: string,
): Promise<GetAutomationResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId, "read");
    if (refused) return refused;
    const automation = await selectAutomation(client, projectId, automationId);
    return automation
      ? { status: "ok" as const, automation }
      : { status: "not_found" as const };
  });
}

export type CreateAutomationResult =
  | { status: "created"; automation: Automation }
  | AutomationRefusal
  | InvalidAutomation
  | { status: "limit_reached" };

/** Adds an active rule that acts for the acting account. */
export function createAutomation(
  actor: Actor,
  projectId: string,
  input: { trigger: AutomationTrigger; action: AutomationAction },
): Promise<CreateAutomationResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId, "write");
    if (refused) return refused;
    const place = await selectPlace(client, projectId);
    const trigger = await checkTrigger(client, place, input.trigger);
    if ("status" in trigger) return trigger;
    const action = await checkAction(client, place, input.action);
    if ("status" in action) return action;
    const unreachable = await checkReach(
      client,
      projectId,
      trigger.ok.field,
      action.ok,
    );
    if (unreachable) return unreachable;
    // One after the other, so that two cannot both pass the limit.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`automations:${place.projectId}`],
    );
    const existing = await client.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM automation WHERE place_id = $1",
      [projectId],
    );
    if (existing.rows[0]!.count >= MAX_AUTOMATIONS) {
      return { status: "limit_reached" as const };
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO automation
         (id, workspace_id, place_id, account_id, trigger_type, trigger_field, trigger_value, action)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        place.workspaceId,
        place.projectId,
        actor.accountId,
        trigger.ok.type,
        trigger.ok.field,
        trigger.ok.value,
        JSON.stringify(action.ok),
      ],
    );
    const automation = (await selectAutomation(client, projectId, id))!;
    return { status: "created" as const, automation };
  });
}

export type ChangeAutomationResult =
  | { status: "changed"; automation: Automation }
  | AutomationRefusal
  | InvalidAutomation
  | VersionConflict;

/**
 * Changes what is given: trigger, action, or active to switch the rule off and on. From then on it acts
 * for the acting account. What still waits is dropped with every change, because it belongs to the rule as it
 * was, and dates that came before the rule was switched on or got its trigger or account are over. A halted
 * rule stays off until somebody switches it on, but why it was halted is over: that was about how it was.
 */
export function changeAutomation(
  actor: Actor,
  projectId: string,
  automationId: string,
  change: {
    trigger?: AutomationTrigger;
    action?: AutomationAction;
    active?: boolean;
    version: number;
  },
): Promise<ChangeAutomationResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId, "write");
    if (refused) return refused;
    if (!(await selectAutomation(client, projectId, automationId))) {
      return { status: "not_found" as const };
    }
    const conflict = await lockVersion(
      client,
      "automation",
      automationId,
      change.version,
    );
    if (conflict) return conflict;
    const place = await selectPlace(client, projectId);
    const trigger =
      change.trigger && (await checkTrigger(client, place, change.trigger));
    if (trigger && "status" in trigger) return trigger;
    const action =
      change.action && (await checkAction(client, place, change.action));
    if (action && "status" in action) return action;
    const before = (
      await client.query<{
        field: string | null;
        action: AutomationAction;
        active: boolean;
      }>(
        `SELECT trigger_field AS field, action, paused_at IS NULL AS active FROM automation WHERE id = $1`,
        [automationId],
      )
    ).rows[0]!;
    const active = change.active ?? before.active;
    if (active) {
      const unreachable = await checkReach(
        client,
        projectId,
        trigger ? trigger.ok.field : before.field,
        action?.ok ?? before.action,
      );
      if (unreachable) return unreachable;
    }
    const { rows } = await client.query<{ version: number }>(
      `UPDATE automation a
          SET account_id = $2, trigger_type = n.type, trigger_field = n.field, trigger_value = n.value,
              action = COALESCE($7::jsonb, a.action),
              paused_at = CASE WHEN NOT $8 THEN COALESCE(a.paused_at, now()) END,
              pause_reason = CASE WHEN NOT $8 THEN 'manual' END,
              active_since = CASE WHEN a.paused_at IS NULL
                AND (a.account_id, a.trigger_type, a.trigger_field, a.trigger_value)
                    IS NOT DISTINCT FROM ($2, n.type, n.field, n.value) THEN a.active_since ELSE now() END
         FROM automation o
        CROSS JOIN LATERAL (SELECT CASE WHEN $3 THEN $4 ELSE o.trigger_type END AS type,
                                   CASE WHEN $3 THEN $5 ELSE o.trigger_field END AS field,
                                   CASE WHEN $3 THEN $6::jsonb ELSE o.trigger_value END AS value) n
        WHERE a.id = $1 AND o.id = a.id
       RETURNING a.version`,
      [
        automationId,
        actor.accountId,
        trigger !== undefined,
        trigger?.ok.type ?? null,
        trigger?.ok.field ?? null,
        trigger?.ok.value ?? null,
        action ? JSON.stringify(action.ok) : null,
        active,
      ],
    );
    if (rows[0]!.version !== change.version) {
      await client.query(
        `UPDATE automation_run SET status = 'canceled', reason = $2, finished_at = now()
          WHERE automation_id = $1 AND status = 'waiting'`,
        [automationId, active ? "changed" : "paused"],
      );
    }
    const automation = (await selectAutomation(
      client,
      projectId,
      automationId,
    ))!;
    return { status: "changed" as const, automation };
  });
}

export type RemoveAutomationResult =
  { status: "removed" } | AutomationRefusal | VersionConflict;

/** Deletes a rule with its log and everything that still waits. */
export function removeAutomation(
  actor: Actor,
  projectId: string,
  automationId: string,
  version: number,
): Promise<RemoveAutomationResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId, "write");
    if (refused) return refused;
    if (!(await selectAutomation(client, projectId, automationId))) {
      return { status: "not_found" as const };
    }
    const conflict = await lockVersion(
      client,
      "automation",
      automationId,
      version,
    );
    if (conflict) return conflict;
    await client.query("DELETE FROM automation WHERE id = $1", [automationId]);
    return { status: "removed" as const };
  });
}

export type AutomationRunCursor = { seq: string };
export type ListAutomationRunsResult =
  | { status: "ok"; items: AutomationRun[]; next: AutomationRunCursor | null }
  | AutomationRefusal;

/** The log of a rule, the last occasion first. Entries end after 30 days. */
export function listAutomationRuns(
  actor: Actor,
  projectId: string,
  automationId: string,
  input: { limit: number; after: AutomationRunCursor | null },
): Promise<ListAutomationRunsResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId, "read");
    if (refused) return refused;
    if (!(await selectAutomation(client, projectId, automationId))) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<AutomationRun & { seq: string }>(
      `SELECT r.id, r.status, r.reason, r.seq,
              (SELECT json_build_object('type', r.object_type, 'id', t.id, 'title', t.title)
                 FROM task t WHERE t.id = r.object_id AND r.object_type = 'task') AS object,
              ${instant("r.happened_at")} AS "happenedAt", ${instant("r.finished_at")} AS "finishedAt"
         FROM automation_run r
        WHERE r.automation_id = $1 AND ($2::bigint IS NULL OR r.seq < $2)
        ORDER BY r.seq DESC LIMIT $3`,
      [automationId, input.after?.seq ?? null, input.limit + 1],
    );
    const page = rows
      .slice(0, input.limit)
      .map(({ seq, ...run }) => ({ seq, run }));
    return {
      status: "ok" as const,
      items: page.map(({ run }) => run),
      next: rows.length > input.limit ? { seq: page.at(-1)!.seq } : null,
    };
  });
}

/**
 * Lets the dates that have come by now set off their rules. For the worker, which calls it over and over:
 * each day of a task counts once for a rule.
 */
export async function raiseDueAutomations(
  at: Date = new Date(),
): Promise<void> {
  await query("SELECT app.raise_due_automations($1)", [at]);
}

/** Once an hour: the log ends after 30 days, and rules that cannot act any more are paused. */
export async function tendAutomations(): Promise<void> {
  await query(
    "DELETE FROM automation_run WHERE created_at <= now() - interval '30 days'",
  );
  await query("SELECT app.tend_automations()");
}
