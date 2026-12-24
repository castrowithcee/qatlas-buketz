import type { PoolClient } from "pg";
import type { Color } from "@/lib/catalogs/rules";
import { recordChange } from "@/lib/sync";

/** Follows the color of the symbol. Needs project.manage and the lock of the row, both checked before. */
export async function setProjectColor(
  client: Pick<PoolClient, "query">,
  projectId: string,
  color: Color | null,
): Promise<void> {
  const { rows } = await client.query<{
    id: string;
    workspaceId: string;
    version: number;
  }>(
    `UPDATE project SET color = $2 WHERE id = $1 AND color IS DISTINCT FROM $2
     RETURNING id, workspace_id AS "workspaceId", version`,
    [projectId, color],
  );
  if (!rows[0]) return;
  const { id, workspaceId, version } = rows[0];
  await recordChange(client, {
    workspaceId,
    projectId: id,
    objectType: "project",
    objectId: id,
    kind: "upsert",
    version,
  });
}
