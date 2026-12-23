/** SQL expressions that the queries of this module share. */

/** An instant as ISO 8601 in UTC. */
export const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Until when something in the trash can be restored, null without an end. */
export const restorableUntil = (workspaceId: string, deletedAt: string) =>
  instant(`NULLIF(app.trash_until(${workspaceId}, ${deletedAt}), 'infinity')`);

/** An instant as bigint, as exact as the database keeps it. For the key of a cursor. */
export const micros = (value: string) =>
  `(extract(epoch FROM ${value}) * 1000000)::bigint`;

/** When the deadline of the task t is over, an all-day one at the end of its day in UTC. */
export const DEADLINE_END_SQL =
  "COALESCE(t.deadline_at, (t.deadline_date + 1)::timestamp AT TIME ZONE 'UTC')";

/**
 * Who made an entry. For an agent the type and the name of its token come first, so that its work
 * never reads as that of the account.
 */
export type EntryActor = {
  type: "agent" | "account";
  /** Null for an account that acted in person. */
  tokenName: string | null;
  /** A deleted account is called "Gelöschtes Konto". */
  account: { id: string; name: string } | null;
};

/** SQL for the EntryActor of a row, by default from the columns that app.stamp_actor fills. */
export const entryActor = (
  row: string,
  account = "created_by",
  tokenName = "token_name",
) =>
  `json_build_object(
     'type', CASE WHEN ${row}.${tokenName} IS NULL THEN 'account' ELSE 'agent' END,
     'tokenName', ${row}.${tokenName},
     'account', (SELECT json_build_object('id', u.id, 'name', u.name)
                   FROM auth_user u WHERE u.id = ${row}.${account}))`;
