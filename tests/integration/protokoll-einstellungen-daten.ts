import {
  listAuditContents,
  listAuditLines,
  type AuditContent,
  type AuditFilter,
} from "@/lib/audit";
import { ids, ws, type Name } from "./ort-loeschen-daten";
import { position } from "./protokoll-daten";
import { psql } from "./stack";

// How the tests of settings, webhooks and rules look at the audit log. Whoever uses this mocks "@/lib/db".

export type Change = {
  action: string;
  kind: string;
  actor: string;
  account: string | null;
  channel: string;
  reason: string | null;
  id: string;
  title: string | null;
  place: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};
/** What the call added to the log of the workspace, with the value before and after. */
export async function changedBy(
  call: () => unknown,
  workspace: string = ws.own,
): Promise<Change[]> {
  const before = position();
  await call();
  return JSON.parse(
    psql(
      "postgres",
      `SELECT COALESCE(json_agg(json_build_object('action', e.action, 'kind', e.object_kind, 'actor', e.actor,
         'account', e.account_id, 'channel', e.channel, 'reason', e.reason, 'id', i.object_id, 'title', i.title,
         'place', i.place_id, 'before', i.before, 'after', i.after) ORDER BY i.id), '[]')
         FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
        WHERE e.workspace_id = '${workspace}' AND e.id > ${before}`,
    ),
  );
}

/** All that somebody reads in the log of the workspace. Throws for whoever may not. */
export async function readLog(
  who: Name,
  filter: AuditFilter = {},
  workspace = ws.own,
): Promise<AuditContent[]> {
  const reader = { accountId: ids[who] };
  const page = { limit: 100, after: null };
  const found = await listAuditLines(reader, workspace, { ...filter, ...page });
  if (found.status !== "ok") throw new Error(found.status);
  const contents: AuditContent[] = [];
  for (const { id } of found.items) {
    const line = await listAuditContents(reader, workspace, id, page);
    if (line.status !== "ok") throw new Error(line.status);
    contents.push(...line.items);
  }
  return contents;
}

/** Everything that the log of the workspace holds, as text. */
export const keptOf = (workspace = ws.own) =>
  psql(
    "postgres",
    `SELECT concat((SELECT string_agg(e::text, ' ') FROM app.audit_entry e WHERE e.workspace_id = '${workspace}'),
                   (SELECT string_agg(i::text, ' ') FROM app.audit_item i WHERE i.workspace_id = '${workspace}'))`,
  );
