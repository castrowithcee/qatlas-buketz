import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { Color } from "@/lib/catalogs/rules";
import type { FieldOption, FieldType } from "@/lib/fields";
import type { Person } from "./view";
import { selectViewAgents, type OfferedAgent } from "./agent";

/** What the page with the tasks of an account needs of the projects, each read as a set. */

export type MyTaskField = {
  fieldId: string;
  name: string;
  description: string;
  type: FieldType;
  archived: boolean;
  options: FieldOption[];
};

export type MyTaskProject = {
  id: string;
  name: string;
  color: Color | null;
  canEdit: boolean;
  /** The personal area it lies in, null for a project of the team. */
  personalAreaId: string | null;
  /** The custom fields of its tasks. */
  fieldIds: string[];
};

export type MyTaskSetup = {
  /** The visible projects of the workspace that are not archived, by name. */
  projects: MyTaskProject[];
  fields: MyTaskField[];
  /** The account and whom the person fields of its tasks name, by name. */
  people: { id: string; name: string }[];
  /** Those of the own tasks and the own ones to enter, see selectViewAgents. */
  agents: OfferedAgent[];
};

/** Null when the actor is no member of the workspace. */
export function getMyTaskSetup(
  actor: Actor,
  workspaceId: string,
): Promise<MyTaskSetup | null> {
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]!.allowed) return null;
    const found = await client.query<{
      id: string;
      name: string;
      color: Color | null;
      canEdit: boolean;
      personalAreaId: string | null;
    }>(
      `SELECT p.id, p.name, p.color, pl.area_id AS "personalAreaId",
              p.id IN (SELECT app.places_with_permission('project.edit')) AS "canEdit"
         FROM project p JOIN place pl ON pl.id = p.id
        WHERE p.workspace_id = $1 AND p.archived_at IS NULL
          AND p.id IN (SELECT app.places_with_permission('project.view'))
        ORDER BY lower(p.name), p.id`,
      [workspaceId],
    );
    const ids = found.rows.map(({ id }) => id);
    const bound = await client.query<MyTaskField & { projectId: string }>(
      `SELECT b.project_id AS "projectId", f.id AS "fieldId", f.name, f.description, f.type, f.archived,
              (SELECT COALESCE(json_agg(json_build_object(
                        'id', o.id, 'name', o.name, 'color', o.color,
                        'active', o.active, 'version', o.version)
                      ORDER BY o.position, o.id), '[]'::json)
                 FROM field_option o WHERE o.definition_id = f.id) AS options
         FROM project_field b JOIN field_definition f ON f.id = b.definition_id
        WHERE b.project_id = ANY ($1::uuid[]) AND b.target = 'task'
        ORDER BY b.position, lower(f.name), f.id`,
      [ids],
    );
    const people = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM auth_user WHERE id = $2
       UNION
       SELECT u.id, u.name
         FROM task t
         JOIN task_project tp ON tp.task_id = t.id AND tp.project_id = ANY ($1::uuid[])
         JOIN project_field b
           ON b.project_id = tp.project_id AND b.target = 'task'
         JOIN field_value v ON v.task_id = t.id AND v.definition_id = b.definition_id
         JOIN auth_user u ON u.id = v.account_id
        WHERE t.assignee_id = $2`,
      [ids, actor.accountId],
    );
    const agents = await selectViewAgents(client, ids, actor.accountId);
    return {
      agents,
      projects: found.rows.map((project) => ({
        ...project,
        fieldIds: bound.rows
          .filter(({ projectId }) => projectId === project.id)
          .map(({ fieldId }) => fieldId),
      })),
      fields: [
        ...new Map(
          bound.rows.map(
            ({ fieldId, name, description, type, archived, options }) => [
              fieldId,
              { fieldId, name, description, type, archived, options },
            ],
          ),
        ).values(),
      ],
      people: people.rows.sort((a, b) => a.name.localeCompare(b.name, "de")),
    };
  });
}

/** Everybody who sees each of the projects, by name; nobody for one the actor does not see. */
export function getProjectPeople(
  actor: Actor,
  projectIds: string[],
): Promise<Record<string, Person[]>> {
  const found = Object.fromEntries(
    projectIds.map((id): [string, Person[]] => [id, []]),
  );
  if (projectIds.length === 0) return Promise.resolve(found);
  return withActingAccount(actor, async (client) => {
    const accounts = (permission: string) =>
      `SELECT p.id AS project_id, a.id
         FROM unnest($1::uuid[]) p(id),
              LATERAL app.accounts_with_permission(p.id, '${permission}') a(id)`;
    const people = await client.query<Person & { projectId: string }>(
      `SELECT v.project_id AS "projectId", u.id, u.name, e.id IS NOT NULL AS assignable
         FROM (${accounts("project.view")}) v
         JOIN auth_user u ON u.id = v.id
         LEFT JOIN (${accounts("project.edit")}) e
           ON e.project_id = v.project_id AND e.id = v.id
        ORDER BY lower(u.name), u.id`,
      [projectIds],
    );
    for (const { projectId, ...person } of people.rows) {
      found[projectId]!.push(person);
    }
    return found;
  });
}
