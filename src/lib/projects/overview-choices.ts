import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { FieldOption, FieldType } from "@/lib/fields";
import { IS_TEAM_PROJECT, type ProjectLead } from "./index";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the projects of the team that the actor sees can be filtered and grouped by, besides their status. */
export type ProjectChoices = {
  /** Members, own or through a group, leads and whom a field of a project names, by name. */
  people: ProjectLead[];
  /** The responsible groups, by name. */
  groups: { id: string; name: string }[];
  /** The custom fields of the projects themselves, not of their tasks. */
  fields: {
    fieldId: string;
    name: string;
    description: string;
    type: FieldType;
    archived: boolean;
    options: FieldOption[];
  }[];
};

/** SQL that selects "id", the accounts that the projects of the team in the workspace name as people. */
export const projectPeopleSql = (workspaceId: string) =>
  `WITH own AS MATERIALIZED (SELECT id, lead_id FROM project
                              WHERE workspace_id = ${workspaceId} AND ${IS_TEAM_PROJECT})
   SELECT m.user_id AS id FROM own JOIN place_member m ON m.place_id = own.id
   UNION
   SELECT gm.user_id FROM own
     JOIN place_group pg ON pg.place_id = own.id
     JOIN account_group_member gm ON gm.group_id = pg.group_id
   UNION
   SELECT lead_id FROM own WHERE lead_id IS NOT NULL
   UNION
   SELECT v.account_id FROM own JOIN field_value v ON v.project_id = own.id
    WHERE v.account_id IS NOT NULL`;

/**
 * Read as sets over all projects of the workspace; row level security decides which those are. Null
 * when the actor is no member of the workspace.
 */
export function getProjectChoices(
  actor: Actor,
  workspaceId: string,
): Promise<ProjectChoices | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]!.allowed) return null;
    const people = await client.query<ProjectLead>(
      `SELECT u.id, u.name FROM auth_user u
        WHERE u.id IN (${projectPeopleSql("$1")})
        ORDER BY lower(u.name), u.id`,
      [workspaceId],
    );
    const groups = await client.query<{ id: string; name: string }>(
      `SELECT g.id, g.name
         FROM account_group g
        WHERE g.id IN (SELECT pg.group_id FROM project p
                         JOIN place_group pg ON pg.place_id = p.id AND pg.responsible
                        WHERE p.workspace_id = $1 AND p.${IS_TEAM_PROJECT})
        ORDER BY lower(g.name), g.id`,
      [workspaceId],
    );
    const fields = await client.query<ProjectChoices["fields"][number]>(
      `SELECT f.id AS "fieldId", f.name, f.description, f.type, f.archived,
              (SELECT COALESCE(json_agg(json_build_object(
                        'id', o.id, 'name', o.name, 'color', o.color,
                        'active', o.active, 'version', o.version)
                      ORDER BY o.position, o.id), '[]'::json)
                 FROM field_option o WHERE o.definition_id = f.id) AS options
         FROM field_definition f
        WHERE f.id IN (SELECT b.definition_id FROM project p
                         JOIN project_field b ON b.project_id = p.id
                        WHERE p.workspace_id = $1 AND b.target = 'project'
                          AND p.${IS_TEAM_PROJECT})
        ORDER BY lower(f.name), f.id`,
      [workspaceId],
    );
    return { people: people.rows, groups: groups.rows, fields: fields.rows };
  });
}
