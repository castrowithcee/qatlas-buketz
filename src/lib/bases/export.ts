import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  selectEntries,
  type EntryInput,
  type EntryPage,
} from "@/lib/db/entries";
import type { Target } from "@/lib/pages/collab";
import { selectTitles } from "@/lib/pages/content-titles";
import { personSql } from "@/lib/tasks/sql";
import { BASE_COMMENT_COLUMNS, type BaseComment } from "./comments";
import {
  addLinked,
  ENTRY_COLUMNS,
  loadShape,
  selectEntryFiles,
  toEntry,
  withoutPending,
  type BaseEntry,
  type EntryRow,
  type EntryShape,
} from "./entry";
import { addDescriptions } from "./entry-descriptions";
import { targetKey, type ExportTarget } from "./export-target";
import { seesTable } from "./fields";
import type { FormulaReading } from "./formula-live";
import { addFormulas, TOO_LONG } from "./formula-results";
import { UUID } from "./shared";

/**
 * What the export of a base reads beside the lists that everybody uses: the same rights and the same functions
 * of the database, for many entries at once. Whatever the actor does not see is only a number here as well.
 */

export type BaseExportHead = {
  /** The time of the transaction. */
  asOf: Date;
  workspaceId: string;
  base: {
    id: string;
    name: string;
    description: string;
    archived: boolean;
    timeZone: string;
  };
  exportedBy: { id: string; name: string };
  /** Whether the actor may know who worked on an entry and when. */
  seesHistory: boolean;
};

/** Null when the base does not exist for the actor. */
export async function getBaseExportHead(
  actor: Actor,
  baseId: string,
): Promise<BaseExportHead | null> {
  if (!UUID.test(baseId)) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<BaseExportHead>(
      `SELECT now() AS "asOf", b.workspace_id AS "workspaceId",
              json_build_object('id', b.id, 'name', b.name, 'description', b.description,
                                'archived', b.archived_at IS NOT NULL, 'timeZone', b.time_zone) AS base,
              ${personSql("app.acting_account()")} AS "exportedBy",
              app.has_place_permission(b.id, 'project.history') AS "seesHistory"
         FROM base b WHERE b.id = $1 AND app.has_place_permission(b.id, 'project.view')`,
      [baseId],
    );
    return rows[0] ?? null;
  });
}

export type ExportedEntry = BaseEntry & {
  description: string;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
  /** The files attached to the entry itself. */
  attachments: {
    files: { id: string; name: string }[];
    hidden: number;
    unavailable: number;
  };
};
/** Where a page of entries ended. */
export type ExportedEntryCursor = { position: string; id: string };

/** A page of the entries in the order of the table. Without isWhole their documents are empty. */
async function selectPage(
  client: PoolClient,
  tableId: string,
  { limit, after }: { limit: number; after: ExportedEntryCursor | null },
  isWhole: boolean,
) {
  // One extra row tells whether another page follows.
  const { rows } = await client.query<EntryRow & { position: string }>(
    `SELECT $1::uuid AS "tableId", ${ENTRY_COLUMNS}, e.sort_position AS position
       FROM app.base_entry_page($1, $2::jsonb) e`,
    [
      tableId,
      JSON.stringify({
        limit: limit + 1,
        ...(after && { after: { keys: [], ...after } }),
        ...(!isWhole && { fields: [] }),
      }),
    ],
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    page,
    next:
      last && rows.length > limit
        ? { position: last.position, id: last.id }
        : null,
  };
}

/**
 * The entries of a table in its order with all that belongs to them, and every link with the name of its target.
 * reading: the same for all pages, so that they agree on the time. Null when the actor does not see the table.
 */
export function listBaseEntriesForExport(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: {
    limit: number;
    after: ExportedEntryCursor | null;
    reading: FormulaReading;
  },
): Promise<{
  items: ExportedEntry[];
  next: ExportedEntryCursor | null;
} | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) return null;
    const shape = await loadShape(client, tableId);
    if (shape.fields.length === 0) return null;
    const { page, next } = await selectPage(client, tableId, input, true);
    const rows = await withoutPending(client, shape, page);
    const linked = await addLinked(
      client,
      tableId,
      shape,
      await addDescriptions(
        client,
        rows.map((row) => toEntry(row, shape)),
      ),
      undefined,
      2 ** 31 - 1,
    );
    const entries = await addAllFormulas(
      client,
      tableId,
      shape,
      linked,
      input.reading,
    );
    const attached = new Map(
      (
        await selectEntryFiles(
          client,
          tableId,
          rows.map(({ id }) => id),
          null,
        )
      ).map((files) => [files.entryId, files]),
    );
    return {
      items: rows.map((row, i): ExportedEntry => {
        const {
          files = [],
          hidden = 0,
          unavailable = 0,
        } = attached.get(row.id) ?? {};
        return {
          ...entries[i]!,
          description: entries[i]!.description ?? "",
          createdAt: new Date(row.createdAt).toISOString(),
          createdBy: row.createdBy,
          updatedAt: new Date(row.updatedAt).toISOString(),
          updatedBy: row.updatedBy,
          attachments: {
            files: files.map(({ id, name }) => ({ id, name })),
            hidden,
            unavailable,
          },
        };
      }),
      next,
    };
  });
}

/** Whether a formula may only lack its value because the call has spent its time on others. */
const isCutShort = ({ formulas = {} }: BaseEntry) =>
  Object.values(formulas).some(
    (told) =>
      told.status === "not_calculated" ||
      (told.status === "error" && told.message === TOO_LONG.message),
  );

/** Asks again for the entries that one call does not reach, as long as that gets any further. */
async function addAllFormulas(
  client: PoolClient,
  tableId: string,
  shape: EntryShape,
  entries: BaseEntry[],
  reading: FormulaReading,
): Promise<BaseEntry[]> {
  const found = new Map<string, BaseEntry>();
  let left = entries;
  for (let before = Infinity; left.length > 0 && left.length < before;) {
    before = left.length;
    const told = await addFormulas(
      client,
      tableId,
      shape,
      left,
      undefined,
      reading,
    );
    for (const entry of told) found.set(entry.id, entry);
    left = left.filter(({ id }) => isCutShort(found.get(id)!));
  }
  return entries.map(({ id }) => found.get(id)!);
}

/** The ids of the entries of a table in its order. Null when the actor does not see it. */
export function listBaseEntryIdsForExport(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: { limit: number; after: ExportedEntryCursor | null },
): Promise<{ items: string[]; next: ExportedEntryCursor | null } | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) return null;
    const { page, next } = await selectPage(client, tableId, input, false);
    return { items: page.map(({ id }) => id), next };
  });
}

export type ExportedBaseComment = Omit<BaseComment, "version">;

/** The comments on these entries by their time, deleted ones without their text. */
export function listBaseCommentsForExport(
  actor: Actor,
  entryIds: string[],
  input: EntryInput,
): Promise<EntryPage<ExportedBaseComment>> {
  return withActingAccount(actor, async (client) => {
    const { rows, next } = await selectEntries<BaseComment>(
      client,
      entryIds.toSorted(),
      input,
      {
        columns: BASE_COMMENT_COLUMNS,
        from: "base_comment c",
        ownerId: "c.entry_id",
        key: [
          ["c.created_at", "timestamptz"],
          ["c.id", "uuid"],
        ],
      },
    );
    const items = rows.map(
      ({ owner, id, entry, author, body, createdAt, editedAt, deletedAt }) => ({
        owner,
        entry: { id, entry, author, body, createdAt, editedAt, deletedAt },
      }),
    );
    return { items, next };
  });
}

type Named = { id: string; name: string };

/**
 * The names of accounts: of all of `named`, which has to come from entries that the actor reads, and of those of
 * `mentioned` that see the base. Whatever else a view or a rule holds stays without one.
 */
export function namePeopleForExport(
  actor: Actor,
  baseId: string,
  named: string[],
  mentioned: string[] = [],
): Promise<Named[]> {
  const [known, asked] = [named, mentioned].map((ids) =>
    ids.filter((id) => UUID.test(id)),
  );
  if (known!.length + asked!.length === 0) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<Named>(
      `SELECT u.id, u.name FROM auth_user u WHERE u.id = ANY ($1::uuid[])
        UNION
       SELECT u.id, u.name FROM auth_user u
        WHERE u.id = ANY ($2::uuid[]) AND u.id IN (SELECT app.accounts_with_permission($3, 'project.view'))`,
      [known, asked, baseId],
    );
    return rows;
  });
}

export type NamedTable = Named & { base: Named };
/** The names of tables and fields of any base, by their id. What the actor does not see is missing. */
export function nameTablesForExport(
  actor: Actor,
  tableIds: string[],
  fieldIds: string[],
): Promise<{ tables: Map<string, NamedTable>; fields: Map<string, Named> }> {
  return withActingAccount(actor, async (client) => {
    const tables = await client.query<NamedTable>(
      `SELECT t.id, t.name, json_build_object('id', b.id, 'name', b.name) AS base
         FROM base_table t JOIN base b ON b.id = t.base_id WHERE t.id = ANY ($1::uuid[])`,
      [tableIds],
    );
    const fields = await client.query<Named>(
      "SELECT id, name FROM base_field WHERE id = ANY ($1::uuid[])",
      [fieldIds],
    );
    return {
      tables: new Map(tables.rows.map((row) => [row.id, row])),
      fields: new Map(fields.rows.map((row) => [row.id, row])),
    };
  });
}

/** The keys (targetKey) of those that the actor sees from the base. Nothing tells why another one is not among them. */
export function findSeenTargets(
  actor: Actor,
  baseId: string,
  targets: ExportTarget[],
): Promise<Set<string>> {
  if (targets.length === 0) return Promise.resolve(new Set());
  return withActingAccount(actor, async (client) => {
    const seen = new Set<string>();
    const others: Target[] = [];
    for (const [kind, some] of Map.groupBy(targets, (target) => target.kind)) {
      if (kind !== "entry" && kind !== "base") {
        others.push(...some.map(({ id }) => ({ kind, id })));
        continue;
      }
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM ${kind === "entry" ? "base_entry" : "base"} WHERE id = ANY ($1::uuid[])`,
        [some.map(({ id }) => id).filter((id) => UUID.test(id))],
      );
      for (const { id } of rows) seen.add(targetKey({ kind, id }));
    }
    for (const { kind, id, title } of await selectTitles(
      client,
      baseId,
      others,
    )) {
      if (title !== null) seen.add(targetKey({ kind, id }));
    }
    return seen;
  });
}
