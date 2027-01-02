import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { LinkTarget } from "@/lib/links";
import {
  linksOfDescription,
  recordLinkChanges,
  setEntryReferences,
} from "@/lib/links/store";
import type { Target } from "@/lib/pages/collab";
import { selectTitles, type TargetTitle } from "@/lib/pages/content-titles";
import { isDescription } from "@/lib/tasks/rules";
import { UUID, type BaseEntry } from "./entry";
import { trimEnds } from "@/lib/pages/format/trim-ends";

/**
 * The descriptions of entries: Markdown by the rules of the description of a task, each with a revision of
 * its own. Whoever changes one names the revision that the new text was made from. Unlike at a task nobody
 * joins two texts: when another one came in between, the change is refused with that.
 */

export type NewDescription = {
  text: string;
  /** The one that the text was made from, 0 for an entry that never had a description. */
  revision: number;
};
export type CurrentEntryDescription = Required<
  Pick<BaseEntry, "description" | "descriptionRevision">
>;
export type DescriptionRefusal =
  /** unknown_revision: there is no such one yet. */
  | { status: "invalid_description" | "unknown_revision" }
  | { status: "description_conflict"; current: CurrentEntryDescription };

/** The titles of what an open description of the entry names, as readTargetTitles of the pages. */
export async function readEntryTargetTitles(
  actor: Actor,
  entryId: string,
  targets: Target[],
): Promise<TargetTitle[]> {
  if (!UUID.test(entryId)) return [];
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ baseId: string }>(
      `SELECT base_id AS "baseId" FROM base_entry WHERE id = $1 AND app.sees_base_entry(id)`,
      [entryId],
    );
    return rows[0] ? selectTitles(client, rows[0].baseId, targets) : [];
  });
}

/** Null when it can be stored. */
export const refuseDescription = (text = ""): DescriptionRefusal | null =>
  isDescription(text) ? null : { status: "invalid_description" };

/** Those of the entries that are there, whether they have one or not. */
async function selectDescriptions(
  client: PoolClient,
  entryIds: string[],
): Promise<Map<string, CurrentEntryDescription>> {
  const { rows } = await client.query<CurrentEntryDescription & { id: string }>(
    `SELECT e.id, COALESCE(d.text, '') AS description, COALESCE(d.revision, 0) AS "descriptionRevision"
       FROM base_entry e LEFT JOIN base_entry_description d ON d.entry_id = e.id
      WHERE e.id = ANY ($1::uuid[])`,
    [entryIds],
  );
  return new Map(rows.map(({ id, ...current }) => [id, current]));
}

/** Adds the descriptions to entries that the actor sees. */
export async function addDescriptions(
  client: PoolClient,
  entries: BaseEntry[],
): Promise<(BaseEntry & CurrentEntryDescription)[]> {
  if (entries.length === 0) return [];
  const found = await selectDescriptions(
    client,
    entries.map(({ id }) => id),
  );
  const none = { description: "", descriptionRevision: 0 };
  return entries.map((entry) => ({
    ...entry,
    ...(found.get(entry.id) ?? none),
  }));
}

/** The new description of an entry, and what holdDescriptions found that it links to. */
export type Described = {
  description?: NewDescription;
  references?: LinkTarget[];
};

/**
 * Takes all locks that writing these entries needs up to those of files, and tells which descriptions cannot
 * be written. The others do not change until the end of the transaction. One that is the same already is
 * taken out, whatever revision it was made from.
 */
export async function holdDescriptions(
  client: PoolClient,
  tableId: string,
  entries: ({ id: string; links: Record<string, string[]> } & Described)[],
): Promise<Map<string, DescriptionRefusal>> {
  const refused = new Map<string, DescriptionRefusal>();
  if (!entries.some(({ description }) => description)) return refused;
  await client.query("SELECT app.hold_base_entries($1, $2::jsonb)", [
    tableId,
    JSON.stringify(entries.map(({ id, links }) => ({ id, links }))),
  ]);
  const found = await selectDescriptions(
    client,
    entries.flatMap(({ id, description }) => (description ? [id] : [])),
  );
  for (const entry of entries) {
    if (!entry.description) continue;
    const { text, revision } = entry.description;
    // Of a new entry and of one that was deleted meanwhile, which is refused with its values.
    const current = found.get(entry.id);
    // Who read it may have got it without the whitespace at the ends.
    if (current && trimEnds(text) === trimEnds(current.description)) {
      delete entry.description;
    } else if (current && revision > current.descriptionRevision) {
      refused.set(entry.id, { status: "unknown_revision" });
    } else if (current && revision < current.descriptionRevision) {
      refused.set(entry.id, { status: "description_conflict", current });
    } else entry.references = linksOfDescription(text);
  }
  const targets = entries.flatMap(({ references = [] }) => references);
  if (targets.length > 0) {
    await client.query("SELECT app.hold_entry_references($1, $2::uuid[])", [
      tableId,
      targets.map(({ id }) => id),
    ]);
  }
  return refused;
}

/**
 * Writes the descriptions of these entries, after holdDescriptions in the same transaction, with SQL for the
 * columns of the answer. counted: the entry has its new version by this call already.
 */
export async function writeDescriptions<Row extends object>(
  client: PoolClient,
  tableId: string,
  entries: ({ id: string; counted: boolean } & Required<Described>)[],
  columns: string,
): Promise<{ rows: Row[]; recordLinks: () => Promise<void> }> {
  if (entries.length === 0) return { rows: [], recordLinks: async () => {} };
  const { rows } = await client.query<Row>(
    `SELECT ${columns} FROM app.set_entry_descriptions($1, $2::jsonb)`,
    [
      tableId,
      JSON.stringify(
        entries.map(({ id, description, counted }) => ({
          id,
          ...description,
          counted,
        })),
      ),
    ],
  );
  const ends = await setEntryReferences(client, tableId, entries);
  return {
    rows,
    /** Call it last, like recordChanges. */
    recordLinks: () => recordLinkChanges(client, ends, entries[0]!.id),
  };
}
