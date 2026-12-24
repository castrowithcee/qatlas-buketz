import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { seesObject, type NamedKind } from "@/lib/links";

/**
 * The entries whose link fields name a task, project or page. Row level security shows those of the
 * bases that the actor sees; of the others it learns the number.
 */

type Named = { id: string; name: string };
export type LinkingEntry = {
  id: string;
  /** The value of the first field as text, null when it is empty. */
  name: string | null;
  table: Named;
  base: Named;
  /** The field with the link. An entry that links in several fields is listed for each. */
  field: Named;
};
export type LinkingEntryCursor = { fieldId: string; entryId: string };
export type LinkingEntryPage = {
  items: LinkingEntry[];
  /** Links from bases that the actor does not see, counted like items. */
  hidden: number;
  /** Where the next page starts; null on the last page. */
  next: LinkingEntryCursor | null;
};

/** One page, sorted by field and entry; null when the actor does not see the object. */
export function listLinkingEntries(
  actor: Actor,
  kind: NamedKind,
  id: string,
  { limit, after }: { limit: number; after: LinkingEntryCursor | null },
): Promise<LinkingEntryPage | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesObject(client, kind, id))) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<
      Omit<LinkingEntry, "name"> & { name: string | number | null }
    >(
      `SELECT e.id,
              (SELECT app.base_entry_name(n.id, n.type, e.doc, n.conversion_id, e.converted) FROM base_field n
                WHERE n.table_id = e.table_id ORDER BY n.position, n.id LIMIT 1) AS name,
              json_build_object('id', t.id, 'name', t.name) AS "table",
              json_build_object('id', b.id, 'name', b.name) AS base,
              json_build_object('id', f.id, 'name', f.name) AS field
         FROM base_entry_link l
         JOIN base_entry e ON e.id = l.entry_id
         JOIN base_table t ON t.id = e.table_id
         JOIN base b ON b.id = l.base_id
         JOIN base_field f ON f.id = l.field_id
        WHERE l.target_${kind}_id = $1
          AND ($2::uuid IS NULL OR (l.field_id, l.entry_id) > ($2::uuid, $3::uuid))
        ORDER BY l.field_id, l.entry_id LIMIT $4`,
      [id, after?.fieldId ?? null, after?.entryId ?? null, limit + 1],
    );
    const hidden = await client.query<{ count: number }>(
      "SELECT app.count_hidden_base_links($1, $2) AS count",
      [kind, id],
    );
    const items = rows.slice(0, limit).map((row) => ({
      ...row,
      name: row.name === null ? null : String(row.name),
    }));
    const last = items.at(-1);
    return {
      items,
      hidden: hidden.rows[0]!.count,
      next:
        last && rows.length > limit
          ? { fieldId: last.field.id, entryId: last.id }
          : null,
    };
  });
}
