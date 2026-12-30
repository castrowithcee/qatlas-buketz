import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { UUID } from "@/lib/pages/read";
import { startPageComparison } from "./comparison";
import {
  countPage,
  nothingCounted,
  reconcilePage,
  type PageReconciliation,
} from "./count";
import { whileCurrent, type PageImportJob } from "./job";
import type { PageImportKind } from "./rules";

export type { PageReconciliation, ReconciledPageOutcome } from "./count";

/**
 * The end of an execution: reads everything that was to be imported from the tables once more and
 * compares it with the source. It trusts nothing that the execution has counted.
 */

/**
 * Pages and files o of earlier imports that the source does not hold; p is null in the trash. An archive
 * of pages is only a part of its source, so nothing is missing from it.
 */
const ABSENT_SQL = `page_import_origin o LEFT JOIN page p ON p.id = o.page_id
  WHERE o.place_id = $1 AND o.source = $2
    AND EXISTS (SELECT 1 FROM page_import i WHERE i.id = $3 AND i.format = 'markdown')
    AND NOT EXISTS (SELECT 1 FROM page_import_item x
                     WHERE x.import_id = $3 AND x.kind = o.kind AND x.path = o.path)`;

/**
 * Compares everything and ends the execution with the result. Starts over when it is interrupted.
 * What is left of the upload goes.
 */
export async function finishPageExecution(job: PageImportJob): Promise<void> {
  const { importId } = job;
  const compareNext = await startPageComparison(job, true);
  if (!compareNext) return;
  const total = nothingCounted();
  for (let done = 0; ;) {
    const items = await whileCurrent(job, async (client, place) => {
      const compared = await compareNext(client, place, done);
      await client.query(
        `UPDATE page_import_item i SET comparison = r.comparison
           FROM jsonb_to_recordset($2::jsonb) AS r (number integer, comparison jsonb)
          WHERE i.import_id = $1 AND i.number = r.number`,
        [
          importId,
          JSON.stringify(
            compared.map((item) => ({
              number: item.number,
              comparison: {
                outcome: reconcilePage(item),
                changes: item.changes,
                openLinks: item.openLinks,
                openLinkCount: item.openLinkCount,
              },
            })),
          ),
        ],
      );
      return compared;
    });
    if (!items) return;
    if (items.length === 0) break;
    done = items.at(-1)!.number;
    for (const item of items) countPage(total, item);
  }
  await whileCurrent(job, async (client, place) => {
    const absent = await client.query<PageReconciliation["absent"]>(
      `SELECT count(p.id)::integer AS pages, count(o.file_id)::integer AS files,
              (count(o.page_id) - count(p.id))::integer AS trashed FROM ${ABSENT_SQL}`,
      [place.placeId, place.source, importId],
    );
    total.absent = absent.rows[0]!;
    // Triggers put them on the list of what the worker removes from the storage.
    await client.query("DELETE FROM page_import_content WHERE import_id = $1", [
      importId,
    ]);
    await client.query(
      `UPDATE page_import SET status = 'executed', expires_at = NULL, reconciliation = $2
        WHERE id = $1`,
      [importId, JSON.stringify(total)],
    );
  });
}

/** A page or file that an earlier import from the same source made. */
export type AbsentEntry = {
  objectId: string;
  kind: PageImportKind;
  /** In the source. */
  path: string;
};
export type AbsentEntryPage =
  | {
      status: "ok";
      items: AbsentEntry[];
      /** Id of the last page or file, null on the last page. */
      next: string | null;
      /** Of the import. */
      version: number;
    }
  | { status: "not_found" | "not_shown" };

/** What is in Qatlas One, but not in the source, as it is now. In no order that says anything. */
export async function listAbsentEntries(
  actor: Actor,
  importId: string,
  { limit, after }: { limit: number; after: string | null },
): Promise<AbsentEntryPage> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const found = await client.query<{
      placeId: string;
      source: string;
      status: string;
      version: number;
    }>(
      `SELECT place_id AS "placeId", source, status, version FROM page_import WHERE id = $1`,
      [importId],
    );
    const own = found.rows[0];
    if (!own) return { status: "not_found" as const };
    if (own.status !== "executed") return { status: "not_shown" as const };
    const id = "COALESCE(p.id, o.file_id)";
    // One extra row tells whether another page follows.
    const { rows } = await client.query<AbsentEntry>(
      `SELECT ${id} AS "objectId", o.kind, o.path FROM ${ABSENT_SQL}
          AND ${id} IS NOT NULL AND ($4::uuid IS NULL OR ${id} > $4)
        ORDER BY ${id} LIMIT $5`,
      [own.placeId, own.source, importId, after, limit + 1],
    );
    const items = rows.slice(0, limit);
    return {
      status: "ok" as const,
      items,
      next: rows.length > limit ? items.at(-1)!.objectId : null,
      version: own.version,
    };
  });
}
