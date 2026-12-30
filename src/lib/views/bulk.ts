import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { recordViewChange } from "@/lib/sync";
import type { Presentation, StoredViewOptions } from "./rules";

/**
 * Adds shared views to a new project in their order. The caller has made the project in this transaction and has checked
 * the options. Apart from index.ts, which needs the display options of the interface, so that the worker can use it.
 */
export async function insertSharedViews(
  client: PoolClient,
  actor: Actor,
  { workspaceId, projectId }: { workspaceId: string; projectId: string },
  views: {
    name: string;
    presentation: Presentation;
    options: StoredViewOptions;
  }[],
): Promise<void> {
  for (const [index, { name, presentation, options }] of views.entries()) {
    const viewId = randomUUID();
    await client.query(
      `INSERT INTO saved_view
         (id, workspace_id, project_id, created_by, name, presentation, options, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [
        ...[viewId, workspaceId, projectId, actor.accountId, name],
        ...[presentation, JSON.stringify(options), index + 1],
      ],
    );
    // Every view begins as a personal one.
    const { rows } = await client.query<{ version: number }>(
      "UPDATE saved_view SET shared = true WHERE id = $1 RETURNING version",
      [viewId],
    );
    await recordViewChange(client, {
      ...{ workspaceId, projectId, viewId, kind: "upsert", onlyFor: null },
      version: rows[0]!.version,
    });
  }
}
