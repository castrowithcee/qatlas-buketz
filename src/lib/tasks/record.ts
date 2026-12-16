import type { PoolClient } from "pg";
import { recordChange } from "@/lib/sync";

/** Records a change of a task for the members of these projects. Call it last, like recordChange. */
export async function recordTask(
  client: Pick<PoolClient, "query">,
  workspaceId: string,
  projectIds: string[],
  task: { id: string; version: number },
  kind: "upsert" | "delete" = "upsert",
): Promise<void> {
  for (const projectId of projectIds) {
    await recordChange(client, {
      workspaceId,
      projectId,
      objectType: "task",
      objectId: task.id,
      kind,
      version: task.version,
    });
  }
}
