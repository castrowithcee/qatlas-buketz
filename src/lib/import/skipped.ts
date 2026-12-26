import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { SkippedRow } from "./columns";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ListSkippedRowsResult =
  | {
      status: "ok";
      items: SkippedRow[];
      next: number | null;
      version: number;
    }
  | { status: "not_found" };

/** The rows of a CSV file that were left out, in the order of the file. Empty for other imports. */
export async function listSkippedRows(
  actor: Actor,
  importId: string,
  { limit, after }: { limit: number; after: number | null },
  table: "task_import" | "base_import" = "task_import",
): Promise<ListSkippedRowsResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    // One extra row tells whether another page follows.
    const { rows } = await client.query<{
      version: number;
      items: { number: number; row: SkippedRow }[] | null;
    }>(
      `SELECT i.version,
              (SELECT json_agg(json_build_object('number', e.number, 'row', e.row) ORDER BY e.number)
                 FROM (SELECT s.row, s.number
                         FROM jsonb_array_elements(COALESCE(i.csv->'skipped', '[]'::jsonb))
                              WITH ORDINALITY AS s (row, number)
                        WHERE s.number > $2
                        ORDER BY s.number LIMIT $3) e) AS items
         FROM ${table} i WHERE i.id = $1`,
      [importId, after ?? 0, limit + 1],
    );
    const found = rows[0];
    if (!found) return { status: "not_found" as const };
    const all = found.items ?? [];
    const page = all.slice(0, limit);
    return {
      status: "ok" as const,
      items: page.map(({ row }) => row),
      next: all.length > limit ? page.at(-1)!.number : null,
      version: found.version,
    };
  });
}
