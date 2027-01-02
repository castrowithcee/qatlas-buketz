import { randomUUID } from "node:crypto";
import {
  admin,
  call,
  ids,
  ok,
  role,
  sql,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";

// Lists of statuses and types for tests, made with SQL. For the operations see status-lists-managed.test.ts.

export type Lists = { status: string; type: string };

/** A project of the team that the member manages and the colleague edits, or with other people. */
export function newProject(
  name: string,
  people: Partial<Record<Name, string>> = {
    member: "project_manager",
    colleague: "project_editor",
  },
): string {
  const id = randomUUID();
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws.own}', '${name}');
${Object.entries(people)
  .map(
    ([n, key]) =>
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${id}', '${ws.own}', 'project', '${ids[n as Name]}', ${role(key)});`,
  )
  .join("\n")}`);
  return id;
}
/** A list of each with entries, of the workspace or of a project alone. */
export function newLists(
  project: string | null = null,
  workspace = ws.own,
): Lists {
  const its = { status: randomUUID(), type: randomUUID() };
  const owner = `'${workspace}', ${project ? `'${project}'` : "NULL"}, 'Liste'`;
  const status = `'${workspace}', '${its.status}'`;
  const type = `'${workspace}', '${its.type}'`;
  admin(`INSERT INTO app.status_list (id, workspace_id, project_id, name) VALUES ('${its.status}', ${owner});
INSERT INTO app.type_list (id, workspace_id, project_id, name) VALUES ('${its.type}', ${owner});
INSERT INTO app.task_status (workspace_id, list_id, name, position, category, is_default_done) VALUES
  (${status}, 'Idee', 101, 'open', false), (${status}, 'Live', 102, 'done', true),
  (${status}, 'Erledigt', 103, 'done', false), (${status}, 'Verworfen', 104, 'discarded', false);
INSERT INTO app.task_type (workspace_id, list_id, name, position) VALUES
  (${type}, 'Kampagne', 101), (${type}, 'Fehler', 102);`);
  return its;
}
export const assign = (project: string, { status, type }: Lists) =>
  admin(
    `UPDATE app.project SET status_list_id = '${status}', type_list_id = '${type}' WHERE id = '${project}';`,
  );
export function withOwnLists(project: string): Lists {
  const its = newLists(project);
  assign(project, its);
  return its;
}
export const first = (): Lists => ({
  status: sql(`SELECT app.first_status_list('${ws.own}')`),
  type: sql(`SELECT app.first_type_list('${ws.own}')`),
});
export const usedBy = (project: string) =>
  sql(
    `SELECT status_list_id || ' ' || type_list_id FROM app.project WHERE id = '${project}'`,
  );
export const both = ({ status, type }: Lists) => `${status} ${type}`;

export const newTask = (project: string) =>
  ok(
    call("member", "POST", `/projects/${project}/tasks`, { title: "Aufgabe" }),
    201,
  );
export const versionOf = (table: string, id: string) =>
  sql(`SELECT version FROM app.${table} WHERE id = '${id}'`);
export const share = (task: Doc, project: string) =>
  ok(
    call("member", "PUT", `/tasks/${task.id}/projects/${project}`, {
      version: Number(versionOf("task", task.id)),
    }),
  );
export const leave = (task: Doc, project: string) =>
  ok(
    call(
      "member",
      "DELETE",
      `/tasks/${task.id}/projects/${project}`,
      undefined,
      { "If-Match": versionOf("task", task.id) },
    ),
  );
export const entry = (kind: "status" | "type", list: string, name: string) =>
  sql(
    `SELECT id FROM app.task_${kind} WHERE list_id = '${list}' AND name = '${name}'`,
  );
export const give = (task: Doc, { status, type }: Lists, ...names: string[]) =>
  sql(
    `UPDATE app.task SET status_id = '${entry("status", status, names[0]!)}', type_id = '${entry("type", type, names[1]!)}'
      WHERE id = '${task.id}'`,
  );
