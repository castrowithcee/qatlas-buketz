import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { Protected } from "@/lib/bases/shared";
import { query, withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { holdLists } from "@/lib/tasks/lists";
import { shortIdSql } from "@/lib/tasks/short-id";
import { instant, micros, personSql } from "@/lib/tasks/sql";
import { deleteWorkflow } from "@/lib/workflows/operations";
import type { Workflow } from "@/lib/workflows/schema";
import {
  insertWorkflow,
  isFull,
  refuseWorkflows,
  selectPlace,
  updateWorkflow,
  writingWorkflow,
  type WorkflowRefusal,
} from "@/lib/workflows/write";
import { ruleOfWorkflow, workflowOfRule, type AnyRule } from "./as-workflow";
import type {
  BaseAutomationAction,
  BaseAutomationRunReason,
  BaseAutomationTrigger,
  BasePauseReason,
} from "./base-rules";
import type { InvalidAutomation } from "./check";
import { checkRule } from "./check-rule";
import {
  isId,
  MAX_AUTOMATIONS,
  type AutomationAction,
  type AutomationPauseReason,
  type AutomationRunReason,
  type AutomationRunStatus,
  type AutomationTrigger,
} from "./rules";

export * from "./base-rules";
export type { InvalidAutomation } from "./check";
export * from "./rules";
export * from "./buttons";
export { carryOutNextRun } from "./run";

/**
 * Rules of a project or a base: when this happens, do that. Each is a workflow of two steps, see lib/workflows, and
 * any other workflow of the place is listed here to be read alone. Everything here needs project.manage, and whatever
 * changes a rule needs the right to automate of a token as well. Nobody else learns that there are rules, which is why
 * they are not in the sequence of changes.
 *
 * A rule acts for the account that created it or changed it last, also after the token has ended with which it did so.
 * As it could do more than that token, the token only sets up what it may do itself. What sets a rule off arises in the
 * database (app.raise_automations, app.follow_base_changes, app.raise_due_automations), the worker carries it out
 * (run.ts).
 */

type Rule = {
  id: string;
  /** Of the workflow, empty for most rules. */
  name: string;
  /** It is more than a rule or has changes that are not published: here it is only switched and deleted. */
  readOnly: boolean;
  active: boolean;
  pausedAt: string | null;
  /** The account it acts for. */
  account: { id: string; name: string };
  /** Of the agent whose token created it or changed it last, null when the account did so in person. */
  tokenName: string | null;
  /** The last time it did something or failed to, null before. */
  lastRun: { status: "done" | "failed"; finishedAt: string } | null;
  createdAt: string;
  version: number;
};
export type Automation = Rule & {
  projectId: string;
  /** Null before it is published, or when it is none of a rule. */
  trigger: AutomationTrigger | null;
  action: VisibleAction | null;
  /** Null while it is active. */
  pauseReason: AutomationPauseReason | null;
};
export type BaseAutomation = Rule & {
  baseId: string;
  trigger: BaseAutomationTrigger | null;
  action: Exclude<BaseAutomationAction, HidingAction> | HiddenPart | null;
  pauseReason: BasePauseReason | null;
};
/** Whether what runs is a rule, with both of its parts. */
export const isRule = <A extends Automation | BaseAutomation>(
  automation: A,
): automation is A & {
  trigger: NonNullable<A["trigger"]>;
  action: NonNullable<A["action"]>;
} => automation.trigger !== null && automation.action !== null;

/** The action, with null for a project or webhook the actor does not see. */
type VisibleAction = Exclude<AutomationAction, HidingAction> | HiddenPart;
type HidingAction = { type: "create_task" | "call_webhook" };
type HiddenPart =
  | { type: "create_task"; projectId: string | null; title: string }
  | { type: "call_webhook"; webhookId: string | null };

/** An entry of the log: one occasion for the rule and what became of it. */
type Run = {
  id: string;
  status: AutomationRunStatus;
  /** When the change was, or from when on the date counts as reached. */
  happenedAt: string;
  /** Null while it waits. */
  finishedAt: string | null;
};
export type AutomationRun = Run & {
  /** Why it failed, was canceled or had nothing to do. */
  reason: AutomationRunReason | null;
  /** What set the rule off, null once the actor does not see it. */
  object: {
    type: "task";
    id: string;
    shortId: string;
    title: string;
  } | null;
};
export type BaseAutomationRun = Run & {
  /** Who pressed the button, null for other triggers. */
  pressedBy: { id: string; name: string } | null;
  pressedByToken: string | null;
  reason: BaseAutomationRunReason | null;
  /** The title is empty when the entry has no name. */
  object: {
    type: "base_entry";
    id: string;
    tableId: string;
    title: string;
  } | null;
};

// Subject to the policies, so nobody learns of a project or webhook that is hidden from them.
const ACTION_SQL = `CASE a.action ->> 'type'
  WHEN 'create_task' THEN a.action || jsonb_build_object('projectId',
    (SELECT p.id FROM project p WHERE p.id = (a.action ->> 'projectId')::uuid))
  WHEN 'call_webhook' THEN a.action || jsonb_build_object('webhookId',
    (SELECT w.id FROM webhook w WHERE w.id = (a.action ->> 'webhookId')::uuid))
  ELSE a.action END`;

type OneOf = Automation | BaseAutomation;
/** Where rules are and how they are read there. */
type Shown<R extends OneOf> = {
  place: "project" | "base";
  /** SQL of the place and the trigger of the rule a. */
  columns: string;
  /** SQL of what set the run r off. */
  object: string;
  /** SQL of further columns of the run r. */
  run?: string;
  /** Only names the type. */
  rule?: R;
};
const TRIGGER_VALUE_SQL =
  "CASE WHEN a.trigger_value IS NULL THEN '{}' ELSE jsonb_build_object('value', a.trigger_value) END";
const PROJECT: Shown<Automation> = {
  place: "project",
  columns: `a.place_id AS "projectId",
  CASE WHEN a.trigger_type IS NOT NULL THEN jsonb_build_object('type', a.trigger_type)
    || CASE WHEN a.trigger_field IS NULL THEN '{}' ELSE jsonb_build_object('field', a.trigger_field) END
    || ${TRIGGER_VALUE_SQL} END AS trigger`,
  object: `(SELECT json_build_object('type', r.object_type, 'id', t.id, 'shortId', ${shortIdSql("t.id")}, 'title', t.title)
     FROM task t WHERE t.id = r.object_id AND r.object_type = 'task')`,
};
const BASE: Shown<BaseAutomation> = {
  place: "base",
  columns: `a.place_id AS "baseId",
  CASE WHEN a.trigger_type IS NOT NULL THEN jsonb_build_object('type', a.trigger_type, 'tableId', a.table_id)
    || CASE WHEN a.trigger_field IS NULL THEN '{}' ELSE jsonb_build_object('fieldId', a.trigger_field) END
    || CASE WHEN a.trigger_comparison IS NULL OR a.trigger_type <> 'entry.field_changed' THEN '{}'
            ELSE jsonb_build_object('comparison', a.trigger_comparison) END
    || ${TRIGGER_VALUE_SQL} END AS trigger`,
  object: `(SELECT json_build_object('type', r.object_type, 'id', e.id, 'tableId', e.table_id, 'title', COALESCE((
              SELECT app.base_entry_name(f.id, f.type, e.doc) #>> '{}' FROM base_field f
               WHERE f.table_id = e.table_id ORDER BY f.position, f.id LIMIT 1), ''))
     FROM base_entry e WHERE e.id = r.object_id AND r.object_type = 'base_entry')`,
  run: `${personSql("r.pressed_by")} AS "pressedBy", r.pressed_token_name AS "pressedByToken",`,
};

const ruleColumns = (kind: Shown<OneOf>) => `a.id, a.name, ${kind.columns},
  ${ACTION_SQL} AS action, a.action IS NULL OR a.draft IS NOT NULL AS "readOnly", a.paused_at IS NULL AS active, a.pause_reason AS "pauseReason",
  ${instant("a.paused_at")} AS "pausedAt", ${personSql("a.account_id")} AS account, a.token_name AS "tokenName",
  (SELECT json_build_object('status', r.status, 'finishedAt', ${instant("r.finished_at")})
     FROM automation_run r WHERE r.automation_id = a.id AND r.status IN ('done', 'failed')
    ORDER BY r.seq DESC LIMIT 1) AS "lastRun",
  ${instant("a.created_at")} AS "createdAt", a.version`;

export type AutomationRefusal = WorkflowRefusal;
type WriteRefusal<R extends OneOf> =
  AutomationRefusal | (R extends BaseAutomation ? Protected : never);

const selectAutomation = async <R extends OneOf>(
  client: PoolClient,
  kind: Shown<R>,
  placeId: string,
  automationId: string,
): Promise<R | null> =>
  (isId(automationId)
    ? (
        await client.query<R>(
          `SELECT ${ruleColumns(kind)} FROM automation a WHERE a.place_id = $1 AND a.id = $2`,
          [placeId, automationId],
        )
      ).rows[0]
    : undefined) ?? null;

/** The time of creation in microseconds and the id of the last rule of a page. */
export type AutomationCursor = { key: string; id: string };
export type ListAutomationsResult<R extends OneOf = Automation> =
  | { status: "ok"; items: R[]; next: AutomationCursor | null }
  | AutomationRefusal;

function list<R extends OneOf>(
  kind: Shown<R>,
  actor: Actor,
  placeId: string,
  input: { limit: number; after: AutomationCursor | null } = {
    limit: MAX_AUTOMATIONS,
    after: null,
  },
): Promise<ListAutomationsResult<R>> {
  return withActingAccount(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind.place, placeId, "read");
    if (refused) return refused;
    const key = micros("a.created_at");
    // One extra row tells whether another page follows.
    const { rows } = await client.query<R & { key: string }>(
      `SELECT ${ruleColumns(kind)}, ${key}::text AS key FROM automation a
        WHERE a.place_id = $1
          AND ($2::bigint IS NULL OR (${key}, a.id) > ($2::bigint, $3::uuid))
        ORDER BY a.created_at, a.id LIMIT $4`,
      [
        placeId,
        input.after?.key ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = rows.slice(0, input.limit).map(({ key, ...automation }) => ({
      key,
      automation: automation as unknown as R,
    }));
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

export type GetAutomationResult<R extends OneOf = Automation> =
  { status: "ok"; automation: R } | AutomationRefusal;

function get<R extends OneOf>(
  kind: Shown<R>,
  actor: Actor,
  placeId: string,
  automationId: string,
): Promise<GetAutomationResult<R>> {
  return withActingAccount(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind.place, placeId, "read");
    if (refused) return refused;
    const automation = await selectAutomation(
      client,
      kind,
      placeId,
      automationId,
    );
    return automation
      ? { status: "ok" as const, automation }
      : { status: "not_found" as const };
  });
}

/** Only what belongs to a base is refused because of its protection, see app.check_base_part. */
const writing = <R extends OneOf, T>(
  actor: Actor,
  work: (client: PoolClient) => Promise<T>,
) =>
  writingWorkflow(actor, work) as Promise<
    T | InvalidAutomation | WriteRefusal<R>
  >;

export type CreateAutomationResult<R extends OneOf = Automation> =
  | { status: "created"; automation: R }
  | WriteRefusal<R>
  | InvalidAutomation
  | { status: "limit_reached" };

/** Adds an active rule that acts for the acting account. */
function create<R extends OneOf>(
  kind: Shown<R>,
  actor: Actor,
  placeId: string,
  input: AnyRule,
): Promise<CreateAutomationResult<R>> {
  return writing<R, CreateAutomationResult<R>>(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind.place, placeId, "write");
    if (refused) return refused;
    // The rule is there then when a list that it names gives way to a copy.
    await holdLists(client, placeId);
    const place = await selectPlace(client, placeId);
    const rule = await checkRule(client, place, input, {
      trigger: true,
      action: true,
      reach: true,
    });
    if ("status" in rule) return rule;
    if (await isFull(client, placeId)) return { status: "limit_reached" };
    const id = await insertWorkflow(client, actor, place, {
      published: workflowOfRule(rule.ok),
    });
    const automation = (await selectAutomation(client, kind, placeId, id))!;
    return { status: "created", automation };
  });
}

export type ChangeAutomationResult<R extends OneOf = Automation> =
  | { status: "changed"; automation: R }
  | WriteRefusal<R>
  | InvalidAutomation
  | VersionConflict
  /** Its trigger and action are only changed as a workflow. */
  | { status: "read_only" }
  /** There is nothing yet to switch on. */
  | { status: "unpublished" };

/**
 * Changes what is given: trigger, action, or active to switch the rule off and on. From then on it acts
 * for the acting account. What still waits is dropped with every change, because it belongs to the rule as it
 * was, and dates that came before the rule was switched on or got its trigger or account are over. A halted
 * rule stays off until somebody switches it on, but why it was halted is over: that was about how it was.
 *
 * With a token the action that stays is checked like a new one, unless the rule is only switched off: somebody who may
 * do more can have chosen it.
 */
function change<R extends OneOf>(
  kind: Shown<R>,
  actor: Actor,
  placeId: string,
  automationId: string,
  change: Partial<AnyRule> & { active?: boolean; version: number },
): Promise<ChangeAutomationResult<R>> {
  return writing<R, ChangeAutomationResult<R>>(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind.place, placeId, "write");
    if (refused) return refused;
    if (!(await selectAutomation(client, kind, placeId, automationId))) {
      return { status: "not_found" };
    }
    // Before the rule is locked, as app.delete_entry_list does.
    await holdLists(client, placeId);
    const conflict = await lockVersion(
      client,
      "automation",
      automationId,
      change.version,
    );
    if (conflict) return conflict;
    const { published, hasDraft, ...before } = (
      await client.query<{
        published: Workflow | null;
        hasDraft: boolean;
        active: boolean;
      }>(
        `SELECT published, draft IS NOT NULL AS "hasDraft", paused_at IS NULL AS active
           FROM automation WHERE id = $1`,
        [automationId],
      )
    ).rows[0]!;
    const rule = published && ruleOfWorkflow(published);
    const isNew = change.trigger !== undefined || change.action !== undefined;
    if (isNew && (!rule || hasDraft)) return { status: "read_only" };
    const active = change.active ?? before.active;
    if (active && !published) return { status: "unpublished" };
    let next: Workflow | undefined;
    if (rule) {
      const place = await selectPlace(client, placeId);
      const checked = await checkRule(
        client,
        place,
        {
          trigger: change.trigger ?? rule.trigger,
          action: change.action ?? rule.action,
        } as AnyRule,
        {
          trigger: change.trigger !== undefined,
          action:
            change.action !== undefined ||
            (actor.tokenId !== undefined && (active || isNew)),
          reach: active,
        },
      );
      if ("status" in checked) return checked;
      // A draft that waits stays where only the switch is used.
      if (isNew) next = workflowOfRule(checked.ok, published);
    }
    await updateWorkflow(client, actor, automationId, {
      published: next,
      active,
    });
    const automation = await selectAutomation(
      client,
      kind,
      placeId,
      automationId,
    );
    return { status: "changed", automation: automation! };
  });
}

export type RemoveAutomationResult<R extends OneOf = Automation> =
  { status: "removed" } | WriteRefusal<R> | VersionConflict;

/** Puts a rule with its log into the trash and drops everything that still waits. */
async function remove<R extends OneOf>(
  kind: Shown<R>,
  actor: Actor,
  placeId: string,
  automationId: string,
  version: number,
): Promise<RemoveAutomationResult<R>> {
  const place = { kind: kind.place, id: placeId };
  const result = await deleteWorkflow(actor, place, automationId, version);
  return (
    result.status === "deleted" ? { status: "removed" } : result
  ) as RemoveAutomationResult<R>;
}

export type AutomationRunCursor = { seq: string };
export type ListAutomationRunsResult<R extends Run = AutomationRun> =
  | { status: "ok"; items: R[]; next: AutomationRunCursor | null }
  | AutomationRefusal;

/** The log of a rule, the last occasion first. Entries end after 30 days. */
function listRuns<R extends Run>(
  kind: Shown<OneOf>,
  actor: Actor,
  placeId: string,
  automationId: string,
  input: { limit: number; after: AutomationRunCursor | null },
): Promise<ListAutomationRunsResult<R>> {
  return withActingAccount(actor, async (client) => {
    const refused = await refuseWorkflows(client, kind.place, placeId, "read");
    if (refused) return refused;
    if (!(await selectAutomation(client, kind, placeId, automationId))) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<R & { seq: string }>(
      `SELECT r.id, r.status, r.reason, r.seq,
              ${kind.object} AS object, ${kind.run ?? ""}
              ${instant("r.happened_at")} AS "happenedAt", ${instant("r.finished_at")} AS "finishedAt"
         FROM automation_run r
        WHERE r.automation_id = $1 AND ($2::bigint IS NULL OR r.seq < $2)
        ORDER BY r.seq DESC LIMIT $3`,
      [automationId, input.after?.seq ?? null, input.limit + 1],
    );
    const page = rows
      .slice(0, input.limit)
      .map(({ seq, ...run }) => ({ seq, run: run as unknown as R }));
    return {
      status: "ok" as const,
      items: page.map(({ run }) => run),
      next: rows.length > input.limit ? { seq: page.at(-1)!.seq } : null,
    };
  });
}

type Page = { limit: number; after: AutomationCursor | null };
type Change<Trigger, Action> = {
  trigger?: Trigger;
  action?: Action;
  active?: boolean;
  version: number;
};

export const listAutomations = (
  actor: Actor,
  projectId: string,
  input?: Page,
) => list(PROJECT, actor, projectId, input);
export const getAutomation = (actor: Actor, projectId: string, id: string) =>
  get(PROJECT, actor, projectId, id);
export const createAutomation = (
  actor: Actor,
  projectId: string,
  input: { trigger: AutomationTrigger; action: AutomationAction },
) => create(PROJECT, actor, projectId, input);
export const changeAutomation = (
  actor: Actor,
  projectId: string,
  id: string,
  input: Change<AutomationTrigger, AutomationAction>,
) =>
  change(
    PROJECT,
    actor,
    projectId,
    id,
    input as Partial<AnyRule> & Change<never, never>,
  );
export const removeAutomation = (
  actor: Actor,
  projectId: string,
  id: string,
  version: number,
) => remove(PROJECT, actor, projectId, id, version);
export const listAutomationRuns = (
  actor: Actor,
  projectId: string,
  id: string,
  input: { limit: number; after: AutomationRunCursor | null },
) => listRuns<AutomationRun>(PROJECT, actor, projectId, id, input);

export const listBaseAutomations = (
  actor: Actor,
  baseId: string,
  input?: Page,
) => list(BASE, actor, baseId, input);
export const getBaseAutomation = (actor: Actor, baseId: string, id: string) =>
  get(BASE, actor, baseId, id);
export const createBaseAutomation = (
  actor: Actor,
  baseId: string,
  input: { trigger: BaseAutomationTrigger; action: BaseAutomationAction },
) => create(BASE, actor, baseId, input);
export const changeBaseAutomation = (
  actor: Actor,
  baseId: string,
  id: string,
  input: Change<BaseAutomationTrigger, BaseAutomationAction>,
) =>
  change(
    BASE,
    actor,
    baseId,
    id,
    input as Partial<AnyRule> & Change<never, never>,
  );
export const removeBaseAutomation = (
  actor: Actor,
  baseId: string,
  id: string,
  version: number,
) => remove(BASE, actor, baseId, id, version);
export const listBaseAutomationRuns = (
  actor: Actor,
  baseId: string,
  id: string,
  input: { limit: number; after: AutomationRunCursor | null },
) => listRuns<BaseAutomationRun>(BASE, actor, baseId, id, input);

/**
 * Lets the dates that have come by now set off their rules. For the worker, which calls it over and over:
 * each day of a task or an entry counts once for a rule.
 */
export async function raiseDueAutomations(
  at: Date = new Date(),
): Promise<void> {
  await query("SELECT app.raise_due_automations($1)", [at]);
}

/** In the trash per transaction, each with its log. */
const PURGE_BATCH = 10;

/**
 * Once an hour: the log ends after 30 days, and rules that cannot act any more are paused. What was in the trash for as
 * long as its workspace keeps it is deleted. A day to come that a
 * rule has set is kept until it is over, so that it sets off none then.
 */
export async function tendAutomations(): Promise<void> {
  await query(
    `DELETE FROM automation_run
      WHERE created_at <= now() - interval '30 days' AND happened_at <= now() - interval '4 days'`,
  );
  await query("SELECT app.tend_automations()");
  let more = true;
  while (more) {
    const { rows } = await query<{ more: boolean }>(
      "SELECT app.purge_automations($1) AS more",
      [PURGE_BATCH],
    );
    more = rows[0]!.more;
  }
}
