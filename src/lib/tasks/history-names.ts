import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { withFieldTrash } from "@/lib/fields/definitions";
import type { FieldType } from "@/lib/fields/value";
import { listHistory, type ListHistoryResult } from "./history";
import { selectShortIds } from "./short-id";

/** What the ids in the entries of a page stand for, as far as the actor may know it. */
export type HistoryNames = {
  names: Record<string, string>;
  /** Of the tasks among them. */
  shortIds: Record<string, string>;
  /** By the id of the custom field. */
  fieldTypes: Record<string, FieldType>;
};

export type NamedHistoryResult =
  | (Extract<ListHistoryResult, { status: "ok" }> & HistoryNames)
  | Exclude<ListHistoryResult, { status: "ok" }>;

const IDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * listHistory together with the names of what its entries refer to. Only ids of the returned
 * entries are looked up, and row level security hides what the actor does not see. Accounts have
 * none, which is meant: a former assignee keeps its name in the history. So do a deleted field, option, status and
 * type.
 */
export async function listNamedHistory(
  actor: Actor,
  taskId: string,
  input: Parameters<typeof listHistory>[2],
): Promise<NamedHistoryResult> {
  const page = await listHistory(actor, taskId, input);
  if (page.status !== "ok") return page;
  const ids = [...new Set(JSON.stringify(page.items).match(IDS) ?? [])];
  return withActingAccount(actor, async (client) => {
    const found = await withFieldTrash(client, () =>
      client.query<{
        id: string;
        name: string;
        type: FieldType | null;
      }>(
        `SELECT id, name, NULL AS type FROM task_status WHERE id = ANY($1::uuid[])
       UNION ALL SELECT id, name, NULL FROM task_type WHERE id = ANY($1::uuid[])
       UNION ALL SELECT id, name, NULL FROM deleted_catalog_entry WHERE id = ANY($1::uuid[])
       UNION ALL SELECT id, name, NULL FROM label WHERE id = ANY($1::uuid[])
       UNION ALL SELECT id, name, NULL FROM field_option WHERE id = ANY($1::uuid[])
       UNION ALL SELECT id, name, NULL FROM project WHERE id = ANY($1::uuid[])
       UNION ALL SELECT id, name, NULL FROM project_section WHERE id = ANY($1::uuid[])
       UNION ALL SELECT id, name, NULL FROM auth_user WHERE id = ANY($1::uuid[])
       UNION ALL SELECT id, title, NULL FROM task WHERE id = ANY($1::uuid[])
       UNION ALL SELECT id, name, type::text FROM field_definition WHERE id = ANY($1::uuid[])`,
        [ids],
      ),
    );
    const names: HistoryNames["names"] = {};
    const fieldTypes: HistoryNames["fieldTypes"] = {};
    for (const { id, name, type } of found.rows) {
      names[id] = name;
      if (type) fieldTypes[id] = type;
    }
    const shortIds = Object.fromEntries(await selectShortIds(client, ids));
    return { ...page, names, shortIds, fieldTypes };
  });
}
