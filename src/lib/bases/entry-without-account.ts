import type { PoolClient } from "pg";
import type { BaseEntry } from "./entry";

/**
 * Entries that somebody without an account added through a public app. They carry that for good, in the trash and back
 * from it, and a copy of one does not. See app.base_entry_without_account.
 */

/** Adds withoutAccount to those of the entries that have it. */
export async function addWithoutAccount<Entry extends BaseEntry>(
  client: PoolClient,
  entries: Entry[],
): Promise<Entry[]> {
  if (entries.length === 0) return entries;
  const { rows } = await client.query<{
    id: string;
    app: NonNullable<BaseEntry["withoutAccount"]>["app"];
  }>(
    `SELECT u.entry_id AS id, CASE WHEN a.id IS NOT NULL THEN json_build_object('id', a.id, 'name', a.name) END AS app
       FROM base_entry_without_account u LEFT JOIN published_base_app a ON a.id = u.app_id
      WHERE u.entry_id = ANY ($1::uuid[])`,
    [entries.map(({ id }) => id)],
  );
  if (rows.length === 0) return entries;
  const found = new Map(rows.map(({ id, app }) => [id, { app }]));
  return entries.map((entry) => {
    const withoutAccount = found.get(entry.id);
    return withoutAccount ? { ...entry, withoutAccount } : entry;
  });
}
