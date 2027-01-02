import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { exportedFieldValuesSql, type ExportedFieldValues } from "@/lib/fields";
import { responsibleGroupSql, type ResponsibleGroup } from "@/lib/groups";
import { inScopeSql, type ExportScope } from "@/lib/places/private";
import type { ProjectDetails } from "./details";
import type { ProjectHistoryAccess } from "./history-access";
import type { ProjectSharing } from "./sharing";

/** What an export says about a project itself. */
export type ExportedProject = Omit<ProjectDetails, "leadId"> & {
  id: string;
  name: string;
  code: string;
  hidesShortIds: boolean;
  archived: boolean;
  statusListId: string;
  typeListId: string;
  lead: { id: string; name: string } | null;
  responsibleGroup: ResponsibleGroup | null;
  /** Null unless the actor manages the project, like historyAccess. */
  sharing: ProjectSharing | null;
  historyAccess: ProjectHistoryAccess | null;
  customFields: ExportedFieldValues;
  /** What agents are told, empty without a text. */
  instructions: string;
};

/**
 * The projects of a workspace that the actor sees, without those in personal areas, archived ones included, by id. Unlike
 * listProjectsPage it does not count their tasks. An unknown workspace has none. own: those in the own personal area
 * instead.
 */
export function listProjectsForExport(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: string | null },
  scope: ExportScope = "team",
): Promise<{ items: ExportedProject[]; next: string | null }> {
  return withActingAccount(actor, async (client) => {
    // One extra row tells whether another page follows.
    const { rows } = await client.query<ExportedProject>(
      `SELECT p.id, p.name, p.code, p.hides_short_ids AS "hidesShortIds", p.archived_at IS NOT NULL AS archived,
              p.status_id AS "statusId",
              p.status_list_id AS "statusListId", p.type_list_id AS "typeListId",
              (SELECT json_build_object('id', u.id, 'name', u.name)
                 FROM auth_user u WHERE u.id = p.lead_id) AS lead,
              p.start_date::text AS "startDate", p.target_date::text AS "targetDate",
              p.color, p.description, p.web_links AS "webLinks",
              ${responsibleGroupSql("p.id")} AS "responsibleGroup",
              CASE WHEN app.has_project_permission(p.id, 'project.manage')
                   THEN p.sharing END AS sharing,
              CASE WHEN app.has_project_permission(p.id, 'project.manage')
                   THEN p.history_access END AS "historyAccess",
              ${exportedFieldValuesSql("project_id", "p.id")} AS "customFields",
              COALESCE((SELECT i.text FROM instructions i WHERE i.id = p.id), '') AS instructions
         FROM project p
        WHERE p.workspace_id = $1 AND ${inScopeSql(scope, "p.id")}
          AND ($2::uuid IS NULL OR p.id > $2::uuid)
        ORDER BY p.id
        LIMIT $3`,
      [workspaceId, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit);
    return {
      items,
      next: rows.length > input.limit ? items.at(-1)!.id : null,
    };
  });
}

/** The projects in personal areas that the actor sees, whose own fields are no part of an export either. */
export function listPrivateProjectIds(
  actor: Actor,
  workspaceId: string,
): Promise<string[]> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM place WHERE workspace_id = $1 AND area_id IS NOT NULL",
      [workspaceId],
    );
    return rows.map(({ id }) => id);
  });
}
