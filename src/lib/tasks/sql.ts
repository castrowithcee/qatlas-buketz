/** SQL expressions that the queries of this module share. */

/** An instant as ISO 8601 in UTC. */
export const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * Who made an entry. For an agent the type and the name of its token come first, so that its work
 * never reads as that of the account.
 */
export type EntryActor = {
  type: "agent" | "account";
  /** Null for an account that acted in person. */
  tokenName: string | null;
  /** Null when the account is gone. */
  account: { id: string; name: string } | null;
};

/** SQL for the EntryActor of a row that app.stamp_actor filled. */
export const entryActor = (row: string) =>
  `json_build_object(
     'type', CASE WHEN ${row}.token_name IS NULL THEN 'account' ELSE 'agent' END,
     'tokenName', ${row}.token_name,
     'account', (SELECT json_build_object('id', u.id, 'name', u.name)
                   FROM auth_user u WHERE u.id = ${row}.created_by))`;
