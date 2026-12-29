/** SQL expressions that the queries of this module share. */

/** An instant as ISO 8601 in UTC. */
export const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Until when something in the trash can be restored, null without an end. */
export const restorableUntil = (workspaceId: string, deletedAt: string) =>
  instant(`NULLIF(app.trash_until(${workspaceId}, ${deletedAt}), 'infinity')`);

/** The calendar date of an instant in UTC: all that readers without the history learn of it. */
export const utcDate = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;

/** The same day as bigint, for the key of a cursor. */
export const utcDayKey = (column: string) =>
  `((${column} AT TIME ZONE 'UTC')::date - DATE '1970-01-01')::bigint`;

/** The same end as restorableUntil, cut to its day in UTC: it would tell when the deletion was. */
export const restorableDay = (workspaceId: string, deletedAt: string) =>
  instant(
    `date_trunc('day', NULLIF(app.trash_until(${workspaceId}, ${deletedAt}), 'infinity'), 'UTC')`,
  );

/** An instant as bigint, as exact as the database keeps it. For the key of a cursor. */
export const micros = (value: string) =>
  `(extract(epoch FROM ${value}) * 1000000)::bigint`;

/** When the deadline of the task t is over, an all-day one at the end of its day in UTC. */
export const DEADLINE_END_SQL =
  "COALESCE(t.deadline_at, (t.deadline_date + 1)::timestamp AT TIME ZONE 'UTC')";

const DEADLINE_DAY_SQL =
  "COALESCE(t.deadline_date, (t.deadline_at AT TIME ZONE 'UTC')::date)";
// Subselects, so that they are evaluated once instead of per task.
const TODAY_SQL = "(SELECT (now() AT TIME ZONE 'UTC')::date)";
const SUNDAY_SQL =
  "(SELECT date_trunc('week', now() AT TIME ZONE 'UTC')::date + 6)";

/** The DeadlinePeriod of the task t with its status s, NULL without a deadline. */
export const DEADLINE_PERIOD_SQL = `CASE
  WHEN ${DEADLINE_END_SQL} < now() THEN CASE WHEN s.category = 'open' THEN 'overdue' ELSE 'past' END
  WHEN ${DEADLINE_DAY_SQL} <= ${TODAY_SQL} THEN 'today'
  WHEN ${DEADLINE_DAY_SQL} <= ${SUNDAY_SQL} THEN 'thisWeek'
  WHEN ${DEADLINE_DAY_SQL} <= ${SUNDAY_SQL} + 7 THEN 'nextWeek'
  WHEN ${DEADLINE_DAY_SQL} IS NOT NULL THEN 'later' END`;

/** The DueGroup of the task t with its status s. */
export const DUE_GROUP_SQL = `CASE
  WHEN ${DEADLINE_END_SQL} IS NULL THEN 'none'
  WHEN ${DEADLINE_END_SQL} < now() THEN CASE WHEN s.category = 'open' THEN 'overdue' ELSE 'past' END
  WHEN ${DEADLINE_DAY_SQL} <= ${TODAY_SQL} + 1 THEN 'soon'
  WHEN ${DEADLINE_DAY_SQL} <= ${TODAY_SQL} + 7 THEN 'week'
  ELSE 'later' END`;

/**
 * An account as id and name, NULL for none. That of an agent of a workspace says so with workspaceAgent, which all
 * others are without.
 */
export const personSql = (id: string) =>
  `(SELECT CASE WHEN u.is_agent THEN json_build_object('id', u.id, 'name', u.name, 'workspaceAgent', true)
                ELSE json_build_object('id', u.id, 'name', u.name) END
      FROM auth_user u WHERE u.id = ${id})`;

/** workspaceAgent: it is no person, but an agent of a workspace. */
export type ActorAccount = { id: string; name: string; workspaceAgent?: true };

/**
 * Who made an entry. For an agent the type and its name come first, so that its work never reads as
 * that of the account.
 */
export type EntryActor = {
  type: "agent" | "account";
  /** Of the agent. Null for an account that acted in person. */
  tokenName: string | null;
  /** A deleted account is called "Gelöschtes Konto". */
  account: ActorAccount | null;
};

/**
 * SQL condition for a row a of a table with the actors of a version: nobody before it is the same agent, which may have
 * used several tokens.
 */
export const isNewActor = (table: string, object: string) =>
  `NOT EXISTS (SELECT 1 FROM ${table} b
                WHERE b.${object} = a.${object} AND b.number = a.number AND b.position < a.position
                  AND b.account_id = a.account_id AND b.token_name = a.token_name)`;

/** SQL for the EntryActor of a row, by default from the columns that app.stamp_actor fills. */
export const entryActor = (
  row: string,
  account = "created_by",
  tokenName = "token_name",
) =>
  `json_build_object(
     'type', CASE WHEN ${row}.${tokenName} IS NULL THEN 'account' ELSE 'agent' END,
     'tokenName', ${row}.${tokenName},
     'account', ${personSql(`${row}.${account}`)})`;
