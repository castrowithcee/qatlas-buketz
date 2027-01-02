import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { changingBase, type Protected } from "@/lib/bases/shared";
import { query, withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasPlacePermission, clientMayAutomate } from "@/lib/permissions";
import { holdLists } from "@/lib/tasks/lists";
import { shortIdSql } from "@/lib/tasks/short-id";
import { instant, micros, personSql } from "@/lib/tasks/sql";
import type {
  BaseAutomationAction,
  BaseAutomationRunReason,
  BaseAutomationTrigger,
  BasePauseReason,
} from "./base-rules";
import {
  checkAction,
  checkReach,
  checkTrigger,
  invalid,
  type InvalidAutomation,
  type Place,
  type StoredTrigger,
} from "./check";
import {
  checkBaseAction,
  checkBaseReach,
  checkBaseTrigger,
} from "./check-base";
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
 * Rules of a project or a base: when this happens, do that. Everything here needs project.manage, and whatever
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
  trigger: AutomationTrigger;
  action: VisibleAction;
  /** Null while it is active. */
  pauseReason: AutomationPauseReason | null;
};
export type BaseAutomation = Rule & {
  baseId: string;
  trigger: BaseAutomationTrigger;
  action: Exclude<BaseAutomationAction, HidingAction> | HiddenPart;
  pauseReason: BasePauseReason | null;
};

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
type Kind<R extends OneOf, Trigger, Action> = Shown<R> & {
  checkTrigger: (
    client: PoolClient,
    place: Place,
    trigger: Trigger,
  ) => Promise<{ ok: StoredTrigger } | InvalidAutomation>;
  checkAction: (
    client: PoolClient,
    place: Place,
    trigger: StoredTrigger,
    action: Action,
  ) => Promise<{ ok: Action } | InvalidAutomation>;
  checkReach: (
    client: PoolClient,
    place: Place,
    trigger: StoredTrigger,
    action: Action,
  ) => Promise<InvalidAutomation | null>;
};

const TRIGGER_VALUE_SQL =
  "CASE WHEN a.trigger_value IS NULL THEN '{}' ELSE jsonb_build_object('value', a.trigger_value) END";
const PROJECT: Kind<Automation, AutomationTrigger, AutomationAction> = {
  place: "project",
  columns: `a.place_id AS "projectId",
  jsonb_build_object('type', a.trigger_type)
    || CASE WHEN a.trigger_field IS NULL THEN '{}' ELSE jsonb_build_object('field', a.trigger_field) END
    || ${TRIGGER_VALUE_SQL} AS trigger`,
  object: `(SELECT json_build_object('type', r.object_type, 'id', t.id, 'shortId', ${shortIdSql("t.id")}, 'title', t.title)
     FROM task t WHERE t.id = r.object_id AND r.object_type = 'task')`,
  checkTrigger,
  checkAction,
  checkReach,
};
const BASE: Kind<BaseAutomation, BaseAutomationTrigger, BaseAutomationAction> =
  {
    place: "base",
    columns: `a.place_id AS "baseId",
  jsonb_build_object('type', a.trigger_type, 'tableId', a.table_id)
    || CASE WHEN a.trigger_field IS NULL THEN '{}' ELSE jsonb_build_object('fieldId', a.trigger_field) END
    || CASE WHEN a.trigger_comparison IS NULL OR a.trigger_type <> 'entry.field_changed' THEN '{}'
            ELSE jsonb_build_object('comparison', a.trigger_comparison) END
    || ${TRIGGER_VALUE_SQL} AS trigger`,
    object: `(SELECT json_build_object('type', r.object_type, 'id', e.id, 'tableId', e.table_id, 'title', COALESCE((
              SELECT app.base_entry_name(f.id, f.type, e.doc) #>> '{}' FROM base_field f
               WHERE f.table_id = e.table_id ORDER BY f.position, f.id LIMIT 1), ''))
     FROM base_entry e WHERE e.id = r.object_id AND r.object_type = 'base_entry')`,
    run: `${personSql("r.pressed_by")} AS "pressedBy", r.pressed_token_name AS "pressedByToken",`,
    checkTrigger: checkBaseTrigger,
    checkAction: checkBaseAction,
    checkReach: checkBaseReach,
  };

const ruleColumns = (kind: Shown<OneOf>) => `a.id, ${kind.columns},
  ${ACTION_SQL} AS action, a.paused_at IS NULL AS active, a.pause_reason AS "pauseReason",
  ${instant("a.paused_at")} AS "pausedAt", ${personSql("a.account_id")} AS account, a.token_name AS "tokenName",
  (SELECT json_build_object('status', r.status, 'finishedAt', ${instant("r.finished_at")})
     FROM automation_run r WHERE r.automation_id = a.id AND r.status IN ('done', 'failed')
    ORDER BY r.seq DESC LIMIT 1) AS "lastRun",
  ${instant("a.created_at")} AS "createdAt", a.version`;

export type AutomationRefusal = { status: "not_found" | "forbidden" };
type WriteRefusal<R extends OneOf> =
  AutomationRefusal | (R extends BaseAutomation ? Protected : never);

/** Why the actor may not read or change the rules of the place, null when it may. */
async function refusal(
  client: PoolClient,
  { place }: Shown<OneOf>,
  placeId: string,
  access: "read" | "write",
): Promise<AutomationRefusal | null> {
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, place, placeId, permission);
  if (!(await may("project.view"))) return { status: "not_found" };
  if (
    !(await may("project.manage")) ||
    (access === "write" && !(await clientMayAutomate(client)))
  ) {
    return { status: "forbidden" };
  }
  // Before what the rule names is checked, which would only tell that the rule cannot act.
  if (access === "write" && place === "base") {
    await client.query("SELECT app.check_base_writable($1)", [placeId]);
  }
  return null;
}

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

const selectPlace = async (
  client: PoolClient,
  placeId: string,
): Promise<Place> =>
  (
    await client.query<Place>(
      `SELECT id AS "placeId", workspace_id AS "workspaceId" FROM place WHERE id = $1`,
      [placeId],
    )
  ).rows[0]!;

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
    const refused = await refusal(client, kind, placeId, "read");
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
    const refused = await refusal(client, kind, placeId, "read");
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
) => changingBase(actor, work) as Promise<T | WriteRefusal<R>>;

/** Turns a second rule for a button, which the database refuses, into an answer about the trigger. */
async function unlessTaken<R extends OneOf, T>(
  actor: Actor,
  work: (client: PoolClient) => Promise<T>,
): Promise<T | InvalidAutomation | WriteRefusal<R>> {
  try {
    return await writing<R, T>(actor, work);
  } catch (error) {
    const { code, constraint } = error as {
      code?: string;
      constraint?: string;
    };
    if (code !== "23505" || constraint !== "automation_button_idx") throw error;
    return invalid("trigger", "The button has a rule already.");
  }
}

export type CreateAutomationResult<R extends OneOf = Automation> =
  | { status: "created"; automation: R }
  | WriteRefusal<R>
  | InvalidAutomation
  | { status: "limit_reached" };

/** Adds an active rule that acts for the acting account. */
function create<R extends OneOf, Trigger, Action>(
  kind: Kind<R, Trigger, Action>,
  actor: Actor,
  placeId: string,
  input: { trigger: Trigger; action: Action },
): Promise<CreateAutomationResult<R>> {
  return unlessTaken<R, CreateAutomationResult<R>>(actor, async (client) => {
    const refused = await refusal(client, kind, placeId, "write");
    if (refused) return refused;
    // The rule is there then when a list that it names gives way to a copy.
    await holdLists(client, placeId);
    const place = await selectPlace(client, placeId);
    const trigger = await kind.checkTrigger(client, place, input.trigger);
    if ("status" in trigger) return trigger;
    const action = await kind.checkAction(
      client,
      place,
      trigger.ok,
      input.action,
    );
    if ("status" in action) return action;
    const unreachable = await kind.checkReach(
      client,
      place,
      trigger.ok,
      action.ok,
    );
    if (unreachable) return unreachable;
    // One after the other, so that two cannot both pass the limit.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`automations:${place.placeId}`],
    );
    const existing = await client.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM automation WHERE place_id = $1",
      [placeId],
    );
    if (existing.rows[0]!.count >= MAX_AUTOMATIONS) {
      return { status: "limit_reached" as const };
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO automation
         (id, workspace_id, place_id, account_id, table_id, trigger_type, trigger_field, trigger_comparison,
          trigger_value, action)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        place.workspaceId,
        place.placeId,
        actor.accountId,
        trigger.ok.tableId,
        trigger.ok.type,
        trigger.ok.field,
        trigger.ok.comparison,
        trigger.ok.value,
        JSON.stringify(action.ok),
      ],
    );
    const automation = (await selectAutomation(client, kind, placeId, id))!;
    return { status: "created" as const, automation };
  });
}

export type ChangeAutomationResult<R extends OneOf = Automation> =
  | { status: "changed"; automation: R }
  | WriteRefusal<R>
  | InvalidAutomation
  | VersionConflict;

/**
 * Changes what is given: trigger, action, or active to switch the rule off and on. From then on it acts
 * for the acting account. What still waits is dropped with every change, because it belongs to the rule as it
 * was, and dates that came before the rule was switched on or got its trigger or account are over. A halted
 * rule stays off until somebody switches it on, but why it was halted is over: that was about how it was.
 *
 * With a token the action that stays is checked like a new one, unless the rule is only switched off: somebody who may
 * do more can have chosen it.
 */
function change<R extends OneOf, Trigger, Action>(
  kind: Kind<R, Trigger, Action>,
  actor: Actor,
  placeId: string,
  automationId: string,
  change: {
    trigger?: Trigger;
    action?: Action;
    active?: boolean;
    version: number;
  },
): Promise<ChangeAutomationResult<R>> {
  return unlessTaken<R, ChangeAutomationResult<R>>(actor, async (client) => {
    const refused = await refusal(client, kind, placeId, "write");
    if (refused) return refused;
    if (!(await selectAutomation(client, kind, placeId, automationId))) {
      return { status: "not_found" as const };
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
    const place = await selectPlace(client, placeId);
    const before = (
      await client.query<{
        trigger: StoredTrigger;
        action: Action;
        active: boolean;
      }>(
        `SELECT json_build_object('type', trigger_type, 'tableId', table_id, 'field', trigger_field,
                                  'comparison', trigger_comparison, 'value', trigger_value::text) AS trigger,
                action, paused_at IS NULL AS active FROM automation WHERE id = $1`,
        [automationId],
      )
    ).rows[0]!;
    const checked = change.trigger
      ? await kind.checkTrigger(client, place, change.trigger)
      : { ok: before.trigger };
    if ("status" in checked) return checked;
    const trigger = checked.ok;
    const active = change.active ?? before.active;
    const isChecked =
      change.action !== undefined ||
      (actor.tokenId !== undefined && (active || change.trigger !== undefined));
    const action = isChecked
      ? await kind.checkAction(
          client,
          place,
          trigger,
          change.action ?? before.action,
        )
      : { ok: before.action };
    if ("status" in action) return action;
    if (active) {
      const unreachable = await kind.checkReach(
        client,
        place,
        trigger,
        action.ok,
      );
      if (unreachable) return unreachable;
    }
    const { rows } = await client.query<{ version: number }>(
      `UPDATE automation a
          SET account_id = $2, trigger_type = $3, table_id = $4, trigger_field = $5, trigger_comparison = $6,
              trigger_value = $7::jsonb, action = $8::jsonb,
              paused_at = CASE WHEN NOT $9 THEN COALESCE(a.paused_at, now()) END,
              pause_reason = CASE WHEN NOT $9 THEN 'manual' END,
              active_since = CASE WHEN a.paused_at IS NULL
                AND (a.account_id, a.trigger_type, a.table_id, a.trigger_field, a.trigger_comparison, a.trigger_value)
                    IS NOT DISTINCT FROM ($2::uuid, $3::text, $4::uuid, $5::text, $6::text, $7::jsonb)
                THEN a.active_since ELSE now() END
        WHERE a.id = $1
       RETURNING a.version`,
      [
        automationId,
        actor.accountId,
        trigger.type,
        trigger.tableId,
        trigger.field,
        trigger.comparison,
        trigger.value,
        JSON.stringify(action.ok),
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
      kind,
      placeId,
      automationId,
    ))!;
    return { status: "changed" as const, automation };
  });
}

export type RemoveAutomationResult<R extends OneOf = Automation> =
  { status: "removed" } | WriteRefusal<R> | VersionConflict;

/** Deletes a rule with its log and everything that still waits. */
function remove<R extends OneOf>(
  kind: Shown<R>,
  actor: Actor,
  placeId: string,
  automationId: string,
  version: number,
): Promise<RemoveAutomationResult<R>> {
  return writing<R, RemoveAutomationResult<R>>(actor, async (client) => {
    const refused = await refusal(client, kind, placeId, "write");
    if (refused) return refused;
    if (!(await selectAutomation(client, kind, placeId, automationId))) {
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
    const refused = await refusal(client, kind, placeId, "read");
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
type Change<Trigger, Action> = Parameters<
  typeof change<OneOf, Trigger, Action>
>[4];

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
) => change(PROJECT, actor, projectId, id, input);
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
) => change(BASE, actor, baseId, id, input);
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

/**
 * Once an hour: the log ends after 30 days, and rules that cannot act any more are paused. A day to come that a
 * rule has set is kept until it is over, so that it sets off none then.
 */
export async function tendAutomations(): Promise<void> {
  await query(
    `DELETE FROM automation_run
      WHERE created_at <= now() - interval '30 days' AND happened_at <= now() - interval '4 days'`,
  );
  await query("SELECT app.tend_automations()");
}
