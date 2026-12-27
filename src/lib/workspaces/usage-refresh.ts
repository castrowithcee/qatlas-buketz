import { query } from "@/lib/db";
import { errorFields, log } from "@/lib/log";

/**
 * Calculates what is due, one workspace after the other in a transaction of its own. The database decides what is
 * due, see the migration of app.workspace_usage. Also joins the changes that the limit of the storage goes by. Only
 * without an acting account.
 */
export async function refreshWorkspaceUsage(
  isStopping: () => boolean,
): Promise<void> {
  const { rows } = await query<{ id: string }>(
    "SELECT id FROM app.workspaces_with_usage_due() AS w (id)",
  );
  for (const { id } of rows) {
    if (isStopping()) return;
    try {
      await query("SELECT app.refresh_workspace_usage($1)", [id]);
      const { rows } = await query<{ corrected: boolean }>(
        "SELECT app.settle_workspace_storage($1) AS corrected",
        [id],
      );
      if (rows[0]!.corrected) {
        log("warn", "stored bytes of a workspace corrected");
      }
    } catch (error) {
      // The others go on, and this one is due again in the next round.
      log("error", "calculation of a usage failed", errorFields(error));
    }
  }
}

/** What is stored and belongs to no workspace. Also only when it is due. */
export async function refreshInstanceStorage(): Promise<void> {
  await query("SELECT app.refresh_instance_storage()");
}
