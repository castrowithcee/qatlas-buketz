import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withSharedTransaction } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import type { FieldValues } from "@/lib/fields/values";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import { lockPlaces } from "@/lib/places/target";
import {
  holdTable,
  selectEntry,
  writeEntries,
  type WriteBaseEntryResult,
} from "./entries";
import { recordAttachments, selectAttached } from "./entry-files";
import { findEntry, unlessProtected, type BaseEntryRef } from "./shared";

/** The fields of a table whose values an entry can share with its copy. */
async function selectCopied(
  client: PoolClient,
  tableId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT f.id FROM base_field f
      WHERE f.table_id = $1
        AND f.type NOT IN ('created_at', 'updated_at', 'created_by', 'updated_by', 'lookup', 'formula')
        -- What takes one link has it with the original, and an archived or protected base keeps its entries as
        -- they are.
        AND NOT EXISTS (
          SELECT 1 FROM base_link k
            JOIN base_field o ON (o.id, f.id) IN ((k.field_id, k.target_field_id), (k.target_field_id, k.field_id))
            JOIN base b ON b.id = o.base_id
           WHERE NOT o.multiple OR b.archived_at IS NOT NULL OR app.base_refusal(b.id) IS NOT NULL)`,
    [tableId],
  );
  return rows.map(({ id }) => id);
}

/**
 * Adds a copy of an entry directly behind it, with its values, links, files and description, but without
 * comments. What the actor does not see stays with the original alone, and so do links to what takes only
 * one. Nobody is told again of the mentions in the description.
 */
export function duplicateBaseEntry(
  actor: Actor,
  ref: BaseEntryRef,
): Promise<WriteBaseEntryResult> {
  const { baseId, tableId, entryId } = ref;
  const copy = withSharedTransaction<WriteBaseEntryResult>(
    actor,
    async (client) => {
      const workspaceId = await findEntry(client, ref);
      if (!workspaceId) return { status: "not_found" };
      // Attaching files locks it as well, too late after the entries.
      await lockPlaces(client, [baseId]);
      const table = await holdTable(client, baseId, tableId);
      if (table.status !== "ok") return table;
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`base_entry_order:${tableId.toLowerCase()}`],
      );
      const original = await selectEntry(client, tableId, entryId);
      const position = await positionBehind(
        client,
        { table: "base_entry", ownerColumn: "table_id", ownerId: tableId },
        randomUUID(),
        entryId,
      );
      // Deleted meanwhile.
      if (!original || position === null) return { status: "not_found" };
      const values: FieldValues = {};
      for (const id of await selectCopied(client, tableId)) {
        if (original.values[id] !== undefined) {
          values[id] = original.values[id] as FieldValues[string];
        }
      }
      const { files } = await selectAttached(client, ref);
      const written = await withoutMentions(client, () =>
        writeEntries(client, baseId, tableId, [
          {
            values,
            description: original.description,
            original: { values, position },
          },
        ]),
      );
      if (written.status !== "written") return written;
      const result = written.results[0]!;
      if (!("id" in result)) return result;
      if (files.length > 0) {
        await client.query(
          "SELECT app.attach_entry_file($1, f.id) FROM unnest($2::uuid[]) WITH ORDINALITY f(id, n) ORDER BY f.n",
          [result.id, files.map(({ id }) => id)],
        );
        await recordAttachments(client, workspaceId, {
          ...ref,
          entryId: result.id,
        });
      }
      return {
        status: "created",
        entry: (await selectEntry(client, tableId, result.id))!,
      };
    },
  );
  return unlessProtected(copy);
}
