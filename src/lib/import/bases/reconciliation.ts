import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/entry";
import { withActingAccount } from "@/lib/db";
import { getStorage } from "@/lib/storage";
import {
  listItems,
  type ImportJob,
  type ItemPage,
  type ItemQuery,
} from "../job";
import { startBaseComparison, type BaseComparison } from "./comparison";
import { startResults } from "./results";
import {
  countBaseEntry,
  nothingCounted,
  reconcileBaseEntry,
  type BaseReconciliation,
  type ReconciledBaseEntry,
} from "./count";
import { countFiles, selectKnownFiles } from "./files";
import { selectBaseMapping, whileCurrent, type ImportBase } from "./job";
import type { BaseReconciledOutcome } from "./rules";
import { selectStructureGaps } from "./structure";
import { countViews } from "./take-views";

/**
 * The end of an execution: reads everything that was to be imported from the base once more and
 * compares it with the source. It trusts nothing that the execution has counted.
 */

/**
 * Entries o of earlier imports that are in the base and that this one does not name. OFFSET 0 looks each
 * of them up through an index instead of joining them, which takes minutes with outdated statistics.
 */
const ABSENT_SQL = `base_import_origin o
  WHERE o.base_id = $1 AND o.source = $2 AND o.kind = 'entry'
    AND EXISTS (SELECT 1 FROM base_entry e JOIN base_table t ON t.id = e.table_id
                 WHERE e.id = o.entry_id OFFSET 0)
    AND NOT EXISTS (SELECT 1 FROM base_import_item x
                     WHERE x.import_id = $3 AND x.origin_table = o.origin_table
                       AND x.origin_id = o.origin_id OFFSET 0)`;

/** Compares all entries and ends the execution with the result. Starts over when it is interrupted. */
export async function reconcileBaseImport(job: ImportJob): Promise<void> {
  const { importId } = job;
  const comparison = await startBaseComparison(job);
  if (!comparison) return;
  const { plan, context, next } = comparison;
  const total = nothingCounted(plan);
  const compareResults = await startResults(job, comparison);
  if (!compareResults) return;
  for (let done = 0; ;) {
    const last = await whileCurrent(job, async (client, base) => {
      const items = await next(client, base, done);
      if (items.length === 0) return 0;
      const others = await compareResults(client, items);
      total.results.compared += others.compared;
      const results = items.map((item) => {
        const other = others.different.get(item.number) ?? [];
        total.results.different += other.length;
        const comparison = reconcileBaseEntry({
          ...item,
          exceptions: [...item.exceptions, ...other],
        });
        countBaseEntry(total, plan.tables.get(item.table)!, item, comparison);
        return { number: item.number, comparison };
      });
      await client.query(
        `UPDATE base_import_item i SET comparison = r.comparison
           FROM jsonb_to_recordset($2::jsonb) AS r (number integer, comparison jsonb)
          WHERE i.import_id = $1 AND i.number = r.number`,
        [importId, JSON.stringify(results)],
      );
      return items.at(-1)!.number;
    });
    if (last === null) return;
    if (last === 0) break;
    done = last;
  }
  if (!(await reconcileFiles(job, comparison, total))) return;
  await whileCurrent(job, async (client, base) => {
    const { baseId, source } = base;
    const { rows } = await client.query<{ table: string; count: number }>(
      `SELECT o.origin_table AS "table", count(*)::integer AS count FROM ${ABSENT_SQL}
        GROUP BY o.origin_table`,
      [baseId, source, importId],
    );
    for (const { table, count } of rows) {
      total.absentEntries += count;
      const own = total.tables.find((one) => one.table === table);
      if (own) own.absentEntries = count;
    }
    total.views = await countViews(client, job.actor, base, comparison);
    const { decisions } = (await selectBaseMapping(client, importId))!;
    total.structure = await selectStructureGaps(
      client,
      decisions,
      plan,
      context,
    );
    await client.query(
      `UPDATE base_import SET status = 'executed', expires_at = NULL, reconciliation = $2
        WHERE id = $1`,
      [importId, JSON.stringify(total)],
    );
  });
}

const STATS = 8;

/** Adds the files of an archive. False when the import no longer waits for this job. */
async function reconcileFiles(
  job: ImportJob,
  { structure, namedFiles }: BaseComparison,
  { contents, folders }: BaseReconciliation,
): Promise<boolean> {
  if (!structure.folders) return true;
  const found = await whileCurrent(job, async (client, base) => ({
    ...(await countFiles(client, base, structure, namedFiles)),
    known: await selectKnownFiles(client, base),
    folders: await countFolders(client, base, structure.folders!),
  }));
  if (!found) return false;
  folders.source = structure.folders.length;
  folders.base = found.folders;
  const { resolved, known } = found;
  const there = [...resolved].filter(([, { fileId }]) => fileId !== null);
  contents.source = resolved.size;
  contents.base = there.length;
  contents.missing = resolved.size - there.length;
  for (let at = 0; at < there.length; at += STATS) {
    const whole = await Promise.all(
      there.slice(at, at + STATS).map(async ([id, { state }]) => {
        if (state !== "same") return false;
        const { storageKey, size } = known.get(id)!;
        return (await getStorage().stat(storageKey!))?.size === size;
      }),
    );
    contents.different += whole.filter((isWhole) => !isWhole).length;
  }
  return true;
}

/** Those of the source that are in the base. */
async function countFolders(
  client: PoolClient,
  { baseId, source }: ImportBase,
  folders: readonly { id: string }[],
): Promise<number> {
  const { rows } = await client.query<{ count: number }>(
    `SELECT count(*)::integer AS count
       FROM base_import_origin o JOIN file_folder d ON d.id = o.folder_id AND d.place_id = o.base_id
      WHERE o.base_id = $1 AND o.source = $2 AND o.kind = 'folder' AND o.origin_id = ANY ($3::text[])`,
    [baseId, source, folders.map(({ id }) => id)],
  );
  return rows[0]!.count;
}

export type BaseReconciledItem = {
  /** From 1, in the order of the source. */
  number: number;
  /** Ids in the source. */
  table: string;
  id: string;
  title: string;
} & ReconciledBaseEntry;
export type BaseReconciledItemField = keyof BaseReconciledItem;

const compared = (name: keyof ReconciledBaseEntry) => `t.comparison->'${name}'`;
const ITEM_SQL: Record<BaseReconciledItemField, string> = {
  number: "t.number",
  table: "t.origin_table",
  id: "t.origin_id",
  title: "t.title",
  outcome: compared("outcome"),
  entryId: compared("entryId"),
  changes: compared("changes"),
  exceptions: compared("exceptions"),
};

/** How the entries of an executed import compared with the source at the end of the execution. */
export const listBaseReconciliation = (
  actor: Actor,
  importId: string,
  input: ItemQuery & {
    /** Id of a table in the source. */
    table?: string;
    outcome?: BaseReconciledOutcome;
    /** Only entries of which something did not come. */
    withExceptions?: boolean;
    fields: readonly BaseReconciledItemField[];
  },
): Promise<ItemPage<Partial<BaseReconciledItem>>> =>
  listItems(actor, importId, input, {
    table: "base_import",
    fields: Object.fromEntries(input.fields.map((f) => [f, ITEM_SQL[f]])),
    shown: "i.status = 'executed'",
    filters: [
      { by: "t.origin_table", value: input.table },
      { by: "t.comparison->>'outcome'", value: input.outcome },
      {
        by: "(t.comparison->'exceptions' <> '[]')::text",
        value: input.withExceptions ? "true" : undefined,
      },
    ],
  });

/** An entry that an earlier import from the same source made. */
export type AbsentBaseEntry = {
  /** Ids in the source. */
  table: string;
  id: string;
  entryId: string;
};
export type AbsentBaseEntryPage =
  | {
      status: "ok";
      items: AbsentBaseEntry[];
      /** Id of the last entry of the page, null on the last page. */
      next: string | null;
      /** Of the import. */
      version: number;
    }
  | { status: "not_found" | "not_shown" };

/** The entries that are in the base, but not in the source, as they are now. In no order that says anything. */
export async function listAbsentBaseEntries(
  actor: Actor,
  importId: string,
  { limit, after }: { limit: number; after: string | null },
): Promise<AbsentBaseEntryPage> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount<AbsentBaseEntryPage>(actor, async (client) => {
    const found = await client.query<{
      baseId: string;
      source: string;
      status: string;
      version: number;
    }>(
      `SELECT base_id AS "baseId", source, status, version FROM base_import WHERE id = $1`,
      [importId],
    );
    const own = found.rows[0];
    if (!own) return { status: "not_found" };
    if (own.status !== "executed") return { status: "not_shown" };
    // One extra row tells whether another page follows.
    const { rows } = await client.query<AbsentBaseEntry>(
      `SELECT o.origin_table AS "table", o.origin_id AS id, o.entry_id AS "entryId" FROM ${ABSENT_SQL}
          AND ($4::uuid IS NULL OR o.entry_id > $4)
        ORDER BY o.entry_id LIMIT $5`,
      [own.baseId, own.source, importId, after, limit + 1],
    );
    const items = rows.slice(0, limit);
    return {
      status: "ok",
      items,
      next: rows.length > limit ? items.at(-1)!.entryId : null,
      version: own.version,
    };
  });
}
