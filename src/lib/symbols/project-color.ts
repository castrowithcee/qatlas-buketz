import type { PoolClient } from "pg";
import { recordChange } from "@/lib/sync";

/**
 * A project has one color. The one chosen for its symbol sets the nearest of the fixed palette on the
 * project (setProjectColor), and one that is set on the project itself ends that of the symbol. Call
 * it with the row of the project locked.
 */
export async function clearSymbolColor(
  client: Pick<PoolClient, "query">,
  project: { id: string; workspaceId: string },
): Promise<void> {
  const { rows } = await client.query<{ version: number }>(
    "UPDATE symbol SET color = NULL WHERE id = $1 AND color IS NOT NULL RETURNING version",
    [project.id],
  );
  if (!rows[0]) return;
  await recordChange(client, {
    workspaceId: project.workspaceId,
    projectId: project.id,
    objectType: "symbol",
    objectId: project.id,
    kind: "upsert",
    version: rows[0].version,
  });
}
