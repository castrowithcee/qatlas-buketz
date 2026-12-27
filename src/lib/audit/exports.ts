import type { Actor } from "@/lib/auth/actor";
import { withTransaction } from "@/lib/db";
import { identityStatements } from "@/lib/db/acting";

/** Every export of contents of the team, with the id of what it is of, see app.audit_export. */
export type AuditedExport = {
  of:
    | "workspace_json"
    | "workspace_archive"
    | "project_tasks"
    | "project_pages"
    | "teamspace_pages"
    | "teamspace_archive"
    | "base_archive"
    | "page"
    | "page_archive"
    /** With its subpages. */
    | "page_tree";
  id: string;
};

/**
 * Tells the audit log that the actor begins an export. It is committed when this resolves, and only
 * then the export may give anything away. false when the actor may not have the export. true without an
 * entry for something in a personal area. An export that breaks off later keeps its entry, because data
 * may have left. Not within a snapshot, whose transaction would not commit it.
 */
export function auditExport(
  actor: Actor,
  { of, id }: AuditedExport,
): Promise<boolean> {
  return withTransaction(async (client) => {
    for (const { text, values } of identityStatements(actor)) {
      await client.query(text, values);
    }
    const { rows } = await client.query<{ allowed: boolean }>(
      "SELECT app.audit_export($1, $2) AS allowed",
      [of, id],
    );
    return rows[0]!.allowed;
  });
}
