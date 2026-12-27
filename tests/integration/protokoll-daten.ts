import { psql } from "./stack";

// How the tests of the audit log read it: with the role that owns the tables.

export type Logged = {
  action: string;
  actor: string;
  account: string | null;
  automation: string | null;
  channel: string;
  reason: string | null;
  kind: string;
  final: boolean;
  id: string;
  title: string | null;
  number: number | null;
  contents: number | null;
  place: string | null;
  others: string[] | null;
  after: Record<string, unknown> | null;
  line: string;
};

/** Where the log is now. */
export const position = (): number =>
  Number(psql("postgres", "SELECT COALESCE(max(id), 0) FROM app.audit_entry"));
/** What came to the log of the workspace after that, one by one. */
export const loggedSince = (workspace: string, after: number): Logged[] =>
  JSON.parse(
    psql(
      "postgres",
      `SELECT COALESCE(json_agg(json_build_object(
         'action', e.action, 'actor', e.actor, 'account', e.account_id, 'automation', e.automation_id,
         'channel', e.channel, 'reason', e.reason, 'kind', e.object_kind, 'final', e.is_final, 'id', i.object_id,
         'title', i.title, 'number', i.number, 'contents', i.contents, 'place', i.place_id,
         'others', i.other_place_ids, 'after', i.after, 'line', e.line_id) ORDER BY i.id), '[]')
         FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
        WHERE e.workspace_id = '${workspace}' AND e.id > ${after}`,
    ),
  );
/** What the call added to the log of the workspace. */
export async function loggedBy(
  workspace: string,
  call: () => unknown,
): Promise<Logged[]> {
  const before = position();
  await call();
  return loggedSince(workspace, before);
}
export const lines = (logged: Logged[]) => new Set(logged.map((it) => it.line));
