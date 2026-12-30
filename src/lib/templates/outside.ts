import type { PoolClient } from "pg";
import type { Target } from "@/lib/pages/collab";
import { selectTitles } from "@/lib/pages/content-titles";
import { selectCopyable, type CopySource } from "@/lib/files";

/** The kind and id of an object as a key, whatever the case of the id. */
export const keyOf = ({ kind, id }: { kind: string; id: string }) =>
  `${kind} ${id.toLowerCase()}`;

/**
 * Which of the objects the actor sees from the place, and those of the files among them that have to be copied to be
 * shown elsewhere: with a released version, and not in the place `except`.
 */
export async function selectOutside(
  client: PoolClient,
  placeId: string,
  targets: Target[],
  { except }: { except: string | null },
): Promise<{ seen: Set<string>; sources: CopySource[] }> {
  const each = [...new Map(targets.map((it) => [keyOf(it), it])).values()];
  const titles = await selectTitles(client, placeId, each);
  // Without a title it was deleted for good.
  const visible = titles.filter(({ title }) => title !== null);
  const files = await client.query<{ id: string }>(
    "SELECT id FROM file WHERE id = ANY ($1::uuid[]) AND place_id IS DISTINCT FROM $2",
    [visible.filter(({ kind }) => kind === "file").map(({ id }) => id), except],
  );
  return {
    seen: new Set(visible.map(keyOf)),
    sources: await selectCopyable(
      client,
      files.rows.map(({ id }) => id),
    ),
  };
}
