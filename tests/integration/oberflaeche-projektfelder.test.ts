import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psqlSession } from "./stack";

// What the field settings of a project show to whom. Changing is covered by the unit tests of the
// page and the tests of the operations.
const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "editor",
  "viewer",
  "member", // member of the workspace, not of the project
  "outsider", // manages a project of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = { own: randomUUID(), other: randomUUID() };
const catalog = {
  text: randomUUID(),
  date: randomUUID(),
  choice: randomUUID(),
  person: randomUUID(),
};
const chosen = randomUUID();
const cookies = {} as Record<Name, string>;
const userList = names.map((n) => `'${ids[n]}'`).join(",");

const path = (workspace = ws.own, id = project.own) =>
  `/workspaces/${workspace}/projekte/${id}/einstellungen/felder`;
const get = (url: string, who: Name) =>
  fetch(new URL(url, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function page(who: Name): Promise<string> {
  const response = await get(path(), who);
  expect(response.status, who).toBe(200);
  return response.text();
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `buketz.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const workspaceMember = (workspace: string, n: Name) =>
    `('${workspace}', '${ids[n]}', ${role("member")})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const definition = (id: string, name: string, type: string) =>
    `('${id}', '${ws.own}', '${name} ${run}', '${type}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n} ${run}', '${n}-projektfelder-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'PF 1 ${run}'), ('${ws.other}', 'PF 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    workspaceMember(ws.own, "manager"),
    workspaceMember(ws.own, "editor"),
    workspaceMember(ws.own, "viewer"),
    workspaceMember(ws.own, "member"),
    workspaceMember(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project.own}', '${ws.own}', 'P ${run}'), ('${project.other}', '${ws.other}', 'Q ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(project.own, ws.own, "manager", "project_manager"),
    projectMember(project.own, ws.own, "editor", "project_editor"),
    projectMember(project.own, ws.own, "viewer", "project_viewer"),
    projectMember(project.other, ws.other, "outsider", "project_manager"),
  ].join(",")};
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ${[
    definition(catalog.text, "Notiz", "text"),
    definition(catalog.date, "Termin", "date"),
    definition(catalog.choice, "Stufe", "single_select"),
    definition(catalog.person, "Kontakt", "person"),
  ].join(",")};
INSERT INTO app.field_option (id, workspace_id, definition_id, name, position, color) VALUES
  ('${chosen}', '${ws.own}', '${catalog.choice}', 'Hoch', 1, 'red');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ('${ws.own}', '${project.own}', '${catalog.choice}', 'task', 1),
  ('${ws.own}', '${project.own}', '${catalog.text}', 'project', 1);
INSERT INTO app.field_value (workspace_id, definition_id, type, project_id, text_value) VALUES
  ('${ws.own}', '${catalog.text}', 'text', '${project.own}', 'Projektwert');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
});

describe("the field settings of a project", () => {
  it("shows the fields to who sees the project, the actions by right", async () => {
    for (const who of ["manager", "editor", "viewer"] as const) {
      const seen = await page(who);
      expect(seen, who).toContain(`Stufe ${run}`);
      expect(seen, who).toContain("Projektwert");
      expect(seen.includes("Feld hinzufügen"), who).toBe(who === "manager");
      expect(seen.includes(`Aktionen für Notiz ${run}`), who).toBe(
        who !== "viewer",
      );
      // A field of the workspace is renamed there.
      expect(seen, who).not.toContain("Umbenennen");
    }
    for (const who of ["member", "outsider"] as const) {
      expect((await get(path(), who)).status, who).toBe(404);
    }
  });
});
