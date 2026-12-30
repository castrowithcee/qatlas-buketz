import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postForm, valueFormOf } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Milestones in the views and the sheet of a task. Data is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = ["editor", "reader"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const project = randomUUID();
const task = { marked: randomUUID(), plain: randomUUID() };
const path = `/workspaces/${ws}/projekte/${project}`;
const sheet = `${path}/aufgaben/${task.plain}`;
const MARK = 'data-tip="Meilenstein"';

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
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const insert = (id: string, title: string, milestone: boolean) =>
    `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id)
  VALUES ('${id}', '${project}', '${ws}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, milestone)
  SELECT task_id, '${ws}', '${title}',
         (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' ORDER BY position LIMIT 1),
         ${milestone} FROM assigned;`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-marke-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Marke ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${ids.editor}', ${role("member")}), ('${ws}', '${ids.reader}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Marke');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.reader}', ${role("project_viewer")});
${insert(task.marked, "M-marked", true)}
${insert(task.plain, "M-plain", false)}`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psql("postgres", `DELETE FROM app.workspace WHERE id = '${ws}'`);
  psql(
    "postgres",
    `DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")})`,
  );
});

/** The page without its scripts. */
async function page(url: string, who: Name): Promise<string> {
  const response = await fetch(new URL(url, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
  expect(response.status, url).toBe(200);
  return (await response.text()).replace(/<script[\s\S]*?<\/script>/g, "");
}
const marks = (html: string) => html.split(MARK).length - 1;
const stored = () =>
  psql("postgres", `SELECT milestone FROM app.task WHERE id = '${task.plain}'`);

describe("milestones on the pages", () => {
  it("are marked in every view and can be filtered", async () => {
    for (const view of [
      path,
      `${path}?darstellung=kanban`,
      `${path}?darstellung=tabelle`,
    ]) {
      const and = view.includes("?") ? "&" : "?";
      const all = await page(view, "reader");
      expect(all, view).toContain("M-plain");
      expect(marks(all), view).toBe(1);
      const only = await page(`${view}${and}meilenstein=ja`, "reader");
      expect(only, view).toContain("M-marked");
      expect(only, view).not.toContain("M-plain");
      const others = await page(`${view}${and}meilenstein=nein`, "reader");
      expect(others, view).toContain("M-plain");
      expect(others, view).not.toContain("M-marked");
    }
  });

  it("are set and removed in the sheet, and only read by readers", async () => {
    const read = await page(`${path}/aufgaben/${task.marked}`, "reader");
    expect(marks(read)).toBe(1);
    expect(read).not.toContain('name="milestone"');

    const before = await page(sheet, "editor");
    expect(marks(before)).toBe(0);
    const form = valueFormOf(before, "milestone");
    const set = { milestone: "true" };
    await postForm(sheet, cookies.reader, form, set);
    expect(stored()).toContain("f");
    await postForm(sheet, cookies.editor, form, set);
    expect(stored()).toContain("t");
    const marked = await page(sheet, "editor");
    expect(marks(marked)).toBe(1);
    await postForm(sheet, cookies.editor, valueFormOf(marked, "milestone"), {
      milestone: "false",
    });
    expect(stored()).toContain("f");
  });
});
