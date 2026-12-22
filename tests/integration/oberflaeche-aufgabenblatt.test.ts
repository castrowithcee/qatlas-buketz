import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The two ways to a task: the address as a whole page, and the route that the router intercepts
// when the task is opened from within the project. Data is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const ids = { member: randomUUID(), foreign: randomUUID() };
type Name = keyof typeof ids;
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const task = randomUUID();
const title = `Blatt Aufgabe ${run}`;

const projectPath = `/workspaces/${ws.own}/projekte/${projects[0]}`;
const taskPath = `${projectPath}/aufgaben/${task}`;

const get = (path: string, who: Name, headers: Record<string, string> = {}) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who], ...headers },
    redirect: "manual",
  });

/** What the router asks for on a click in a view of the project `from`. */
async function intercepted(path: string, from: string, who: Name) {
  const headers = { RSC: "1", "Next-Url": from };
  let response = await get(path, who, headers);
  // Next first redirects a request without its cache key.
  if (response.status === 307) {
    response = await get(response.headers.get("location")!, who, headers);
  }
  return { status: response.status, body: await response.text() };
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const names = Object.keys(ids) as Name[];
  const sessions = names.map((n) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(value)
      .digest("base64");
    cookies[n] =
      `buketz.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-blatt-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Blatt 1 ${run}'), ('${ws.other}', 'Blatt 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.member}', ${role("member")}), ('${ws.other}', '${ids.foreign}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'A'), ('${projects[1]}', '${ws.own}', 'B');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${projects[0]}', '${ws.own}', '${ids.member}', ${role("project_editor")}),
  ('${projects[1]}', '${ws.own}', '${ids.member}', ${role("project_editor")});
BEGIN;
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${projects[0]}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', '${title}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'open' LIMIT 1) FROM assigned;
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const list = Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",");
  psql(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}')`,
  );
  psql("postgres", `DELETE FROM app.auth_user WHERE id IN (${list})`);
});

describe("the sheet of a task", () => {
  it("is a whole page on a direct call, and closing leads to the tasks of the project", async () => {
    const response = await get(taskPath, "member");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(title);
    expect(html).toContain(`Erledigt: ${title}`);
    expect(html).toMatch(
      new RegExp(`<a[^>]*href="${projectPath}"[^>]*>Schließen</a>`),
    );
    expect(html).not.toContain("<dialog");
    expect(html).not.toContain(">Aktionen<");
  });

  it("is intercepted when opened from within the project", async () => {
    const { status, body } = await intercepted(taskPath, projectPath, "member");
    expect(status).toBe(200);
    expect(body).toContain("(.)aufgaben");
    expect(body).toContain(title);
  });

  it("leaves the form for a new task alone", async () => {
    const path = `${projectPath}/aufgaben/neu`;
    const { status, body } = await intercepted(path, projectPath, "member");
    expect(status).toBe(200);
    expect(body).not.toContain("NEXT_HTTP_ERROR_FALLBACK;404");
  });

  it("is not found for a foreign account and in another project, on both ways", async () => {
    const elsewhere = `/workspaces/${ws.own}/projekte/${projects[1]}`;
    const inOtherWorkspace = `/workspaces/${ws.other}/projekte/${projects[0]}`;
    for (const [project, who] of [
      [projectPath, "foreign"],
      [elsewhere, "member"],
      [inOtherWorkspace, "member"],
    ] as const) {
      const path = `${project}/aufgaben/${task}`;
      expect((await get(path, who)).status, path).toBe(404);
      const { status, body } = await intercepted(path, project, who);
      expect(body, path).not.toContain(title);
      // A response that has started streaming carries the 404 in its payload.
      expect(
        status === 404 || body.includes("NEXT_HTTP_ERROR_FALLBACK;404"),
        path,
      ).toBe(true);
    }
  });
});
