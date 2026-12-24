import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  selectEntries,
  type EntryCursor,
  type EntryInput,
} from "@/lib/db/entries";
import { MAX_LINKS } from "@/lib/fields/value";
import { entryActor, instant, type EntryActor } from "@/lib/tasks/sql";
import { getBaseEntry } from "./entries";
import {
  selectEntryFiles,
  shownFile,
  type BaseEntry,
  type BaseEntryFiles,
} from "./entry";
import { listBaseEntries, type BaseEntryCursor } from "./entry-query";
import type { FormulaReading } from "./formula-live";
import { MAX_NAMED_LINKS } from "./rules";

/**
 * The entries of a table for an export of its base, page by page and with everything that hangs on them.
 * The account reads with its own rights: of what it does not see an entry tells the number, as everywhere.
 */

export type ExportedBaseEntry = BaseEntry & {
  /** ISO 8601 in UTC, like updatedAt. */
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
  /** The formulas whose results are missing because calculating them takes too long, by their id. */
  notCalculated: string[];
  attachments: BaseEntryFiles;
  hasComments: boolean;
};

const NO_FILES: BaseEntryFiles = { files: [], hidden: 0, unavailable: 0 };

const notCalculatedOf = ({ formulas = {} }: BaseEntry): string[] =>
  Object.entries(formulas).flatMap(([id, formula]) =>
    formula.status === "not_calculated" ||
    (formula.status === "error" && formula.code === "limit")
      ? id
      : [],
  );

/**
 * One page of the entries in the order of the table, with their descriptions. Null when the table is not
 * there for the actor.
 */
export async function listBaseEntriesForExport(
  actor: Actor,
  { baseId, tableId }: { baseId: string; tableId: string },
  input: {
    limit: number;
    after: BaseEntryCursor | null;
    /** The same for all pages, so that formulas agree about the time. */
    reading: FormulaReading;
    /** What is left for all pages to calculate entries by themselves, goes down with each of them. */
    budget: { ms: number };
  },
): Promise<{
  items: ExportedBaseEntry[];
  next: BaseEntryCursor | null;
} | null> {
  const { limit, after, reading, budget } = input;
  const page = await listBaseEntries(actor, baseId, tableId, {
    ...{ limit, after, reading },
    descriptions: true,
  });
  if (page.status !== "ok") return null;
  const entries: BaseEntry[] = [];
  for (const entry of page.items) {
    // A page spends little time on formulas. By itself an entry gets more, as long as the table has some left.
    if (budget.ms <= 0 || notCalculatedOf(entry).length === 0) {
      entries.push(entry);
      continue;
    }
    const start = performance.now();
    const alone = await getBaseEntry(actor, baseId, tableId, entry.id, reading);
    budget.ms -= performance.now() - start;
    entries.push(alone ?? entry);
  }
  return withActingAccount(actor, async (client) => {
    const ids = entries.map(({ id }) => id);
    const { rows } = await client.query<
      Pick<
        ExportedBaseEntry,
        | "id"
        | "createdAt"
        | "createdBy"
        | "updatedAt"
        | "updatedBy"
        | "hasComments"
      >
    >(
      `SELECT e.id, ${instant("e.created_at")} AS "createdAt", e.created_by AS "createdBy",
              ${instant("e.updated_at")} AS "updatedAt", e.updated_by AS "updatedBy",
              EXISTS (SELECT 1 FROM base_comment c WHERE c.entry_id = e.id AND c.deleted_at IS NULL) AS "hasComments"
         FROM base_entry e WHERE e.id = ANY ($1::uuid[])`,
      [ids],
    );
    const written = new Map(rows.map((row) => [row.id, row]));
    const attached = new Map(
      (await selectEntryFiles(client, tableId, ids, null)).map(
        ({ entryId, files, hidden, unavailable }) => [
          entryId,
          { files: files.map(shownFile), hidden, unavailable },
        ],
      ),
    );
    const items = entries.map((entry) => ({
      ...entry,
      ...written.get(entry.id)!,
      notCalculated: notCalculatedOf(entry),
      attachments: attached.get(entry.id) ?? NO_FILES,
    }));

    // Beyond the first links an entry only has the ids of what they lead to.
    const long = items.filter(({ values, links = {} }) =>
      Object.keys(links).some(
        (id) => ((values[id] ?? []) as string[]).length > MAX_NAMED_LINKS,
      ),
    );
    if (long.length > 0) {
      const { rows: named } = await client.query<{
        entryId: string;
        fieldId: string;
        targets: { id: string; name: string | number | null }[];
      }>(
        `SELECT entry_id AS "entryId", field_id AS "fieldId", named AS targets
           FROM app.base_entry_links($1, $2::uuid[], NULL, $3::integer)`,
        [tableId, long.map(({ id }) => id), MAX_LINKS],
      );
      for (const { entryId, fieldId, targets } of named) {
        const links = long.find(({ id }) => id === entryId)!.links!;
        if (links[fieldId]) {
          links[fieldId].targets = targets.map(({ id, name }) => ({
            id,
            name: name === null ? null : String(name),
          }));
        }
      }
    }
    return { items, next: page.next };
  });
}

export type ExportedBaseComment = {
  id: string;
  author: EntryActor;
  /** Markdown, untrusted. */
  body: string;
  createdAt: string;
  editedAt: string | null;
};

/** The comments of an entry, the oldest first, without deleted ones. */
export function listBaseCommentsForExport(
  actor: Actor,
  entryId: string,
  input: EntryInput,
): Promise<{ items: ExportedBaseComment[]; next: EntryCursor | null }> {
  return withActingAccount(actor, async (client) => {
    const { rows, next } = await selectEntries<ExportedBaseComment>(
      client,
      [entryId],
      input,
      {
        columns: `c.id, ${entryActor("c")} AS author, c.body,
          ${instant("c.created_at")} AS "createdAt", ${instant("c.edited_at")} AS "editedAt"`,
        from: "(SELECT * FROM base_comment WHERE deleted_at IS NULL) c",
        ownerId: "c.entry_id",
        key: [
          ["c.created_at", "timestamptz"],
          ["c.id", "uuid"],
        ],
      },
    );
    const items = rows.map(({ id, author, body, createdAt, editedAt }) => ({
      ...{ id, author, body, createdAt, editedAt },
    }));
    return { items, next };
  });
}

export type BaseTargetNames = {
  tables: Map<string, { name: string; baseId: string; baseName: string }>;
  fields: Map<string, string>;
  /** Of the fields with options the name of each, by its id. */
  options: Map<string, string>;
};

/** What the tables and fields that others lead to are called, as far as the actor sees them. */
export function getBaseTargetNames(
  actor: Actor,
  tableIds: string[],
  fieldIds: string[],
): Promise<BaseTargetNames> {
  return withActingAccount(actor, async (client) => {
    const tables = await client.query<{
      id: string;
      name: string;
      baseId: string;
      baseName: string;
    }>(
      `SELECT bt.id, bt.name, b.id AS "baseId", b.name AS "baseName"
         FROM base_table bt JOIN base b ON b.id = bt.base_id WHERE bt.id = ANY ($1::uuid[])`,
      [tableIds],
    );
    const named = async (sql: string) => {
      const { rows } = await client.query<{ id: string; name: string }>(sql, [
        fieldIds,
      ]);
      return new Map(rows.map(({ id, name }) => [id, name]));
    };
    return {
      tables: new Map(tables.rows.map(({ id, ...table }) => [id, table])),
      fields: await named(
        "SELECT id, name FROM base_field WHERE id = ANY ($1::uuid[])",
      ),
      options: await named(
        "SELECT id, name FROM base_field_option WHERE field_id = ANY ($1::uuid[])",
      ),
    };
  });
}

/** The names of accounts that entries name. One that is not there any more is left out. */
export function getAccountNames(
  actor: Actor,
  accountIds: string[],
): Promise<Map<string, string>> {
  if (accountIds.length === 0) return Promise.resolve(new Map());
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM auth_user WHERE id = ANY ($1::uuid[])",
      [accountIds],
    );
    return new Map(rows.map(({ id, name }) => [id, name]));
  });
}
