import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { clientHasPlacePermission } from "@/lib/permissions";
import { trashEntries } from "./entry-trash";
import { recordBase, selectBase } from "./index";
import { unlessProtected, UUID, type Refused } from "./shared";

/**
 * The example entries of a base that was made of a template which comes with the app. Until somebody ends that, whoever
 * may delete entries in it can delete all of them at once.
 */

/** All entries that the base has now are examples. For a new one, by whoever makes it. */
export async function markBaseExamples(
  client: PoolClient,
  baseId: string,
): Promise<void> {
  await client.query(
    `UPDATE base SET example_entries = ARRAY(SELECT e.id FROM base_entry e WHERE e.base_id = $1) WHERE id = $1`,
    [baseId],
  );
  await recordBase(client, (await selectBase(client, baseId))!);
}

/** Whether there is an example for the actor to delete. Says nothing of the protection of the base. */
export function hasBaseExamples(
  actor: Actor,
  baseId: string,
): Promise<boolean> {
  if (!UUID.test(baseId)) return Promise.resolve(false);
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(client, "base", baseId, "project.edit"))
    ) {
      return false;
    }
    const { rows } = await client.query<{ has: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM base b CROSS JOIN LATERAL unnest(b.example_entries) x (id)
                        JOIN base_entry e ON e.id = x.id WHERE b.id = $1) AS has`,
      [baseId],
    );
    return rows[0]!.has;
  });
}

export type EndBaseExamplesResult =
  | {
      status: "ended";
      /** How many are in the trash now. */
      deleted: number;
      /** How many are still there. When they were to be deleted, somebody had changed these. */
      kept: number;
    }
  | Refused;

/**
 * Ends for everybody that the base has examples. They become entries like all others, or go to the trash, but for those
 * that somebody has changed. Doing it again changes nothing. Needs project.edit in the base.
 */
export function endBaseExamples(
  actor: Actor,
  baseId: string,
  { deletes }: { deletes: boolean },
): Promise<EndBaseExamplesResult> {
  if (!UUID.test(baseId)) return Promise.resolve({ status: "not_found" });
  return unlessProtected(
    withSharedTransaction<EndBaseExamplesResult>(actor, async (client) => {
      const may = (permission: "project.view" | "project.edit") =>
        clientHasPlacePermission(client, "base", baseId, permission);
      if (!(await may("project.view"))) return { status: "not_found" };
      if (!(await may("project.edit"))) return { status: "forbidden" };
      const { rows } = await client.query<{
        id: string;
        tableId: string;
        untouched: boolean;
      }>(
        `SELECT entry_id AS id, table_id AS "tableId", untouched FROM app.end_base_examples($1)`,
        [baseId],
      );
      // Behind its lock.
      const base = (await selectBase(client, baseId))!;
      if (base.archived) return { status: "archived" };
      let deleted = 0;
      const doomed = deletes ? rows.filter((row) => row.untouched) : [];
      for (const [tableId, some] of Map.groupBy(doomed, (row) => row.tableId)) {
        // Only now, because an entry has another version once one that it was linked with is gone.
        const { rows: entries } = await client.query<{
          id: string;
          version: number;
        }>("SELECT id, version FROM base_entry WHERE id = ANY ($1::uuid[])", [
          some.map(({ id }) => id),
        ]);
        const done = await trashEntries(client, baseId, tableId, entries);
        if (done.status !== "written") {
          throw new Error(`The examples were not deleted: ${done.status}`);
        }
        deleted += done.results.filter(
          ({ status }) => status === "deleted",
        ).length;
      }
      await recordBase(client, base);
      return { status: "ended", deleted, kept: rows.length - deleted };
    }),
  );
}
