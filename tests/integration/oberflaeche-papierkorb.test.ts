import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formOf, postForm } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The trash of a project in the browser. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const ids = {
  editor: randomUUID(),
  commenter: randomUUID(),
  reader: randomUUID(),
};
type Name = keyof typeof ids;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const project = randomUUID();
const tasks = { restored: randomUUID(), expired: randomUUID() };
const base = `/workspaces/${ws}/projekte/${project}`;
const trashPath = `${base}/einstellungen/papierkorb`;

const get = (who: Name, path: string) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function open(who: Name, path: string): Promise<string> {
  const response = await get(who, path);
  expect(response.status).toBe(200);
  return response.text();
}
const restore = async (html: string, task: string) =>
  (
    await postForm(
      trashPath,
      cookies.editor,
      formOf(html, `data-control="restore-${task}"`),
    )
  ).text();
const isDeleted = (task: string) =>
  psql(
    "postgres",
    `SELECT deleted_at IS NOT NULL FROM app.task WHERE id = '${task}'`,
  );
const trash = (task: string, ago: string) =>
  psql(
    "postgres",
    `UPDATE app.task SET deleted_at = now() - interval '${ago}', deleted_with = id WHERE id = '${task}'`,
  );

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
      `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-papui-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'PapUi ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'A');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.commenter}', ${role("project_commenter")}),
  ('${project}', '${ws}', '${ids.reader}', ${role("project_viewer")});
${Object.entries(tasks)
  .map(
    ([name, task]) => `BEGIN;
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${project}', '${ws}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws}', 'PapUi ${name} ${run}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' LIMIT 1) FROM assigned;
COMMIT;`,
  )
  .join("\n")}`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psql("postgres", `DELETE FROM app.workspace WHERE id = '${ws}'`);
  psql(
    "postgres",
    `DELETE FROM app.auth_user WHERE id IN (${Object.values(ids)
      .map((id) => `'${id}'`)
      .join(",")})`,
  );
});

describe("the trash of a project in the browser", () => {
  it("is there only for who may edit", async () => {
    const task = `${base}/aufgaben/${tasks.restored}`;
    expect(await open("editor", `${base}/einstellungen`)).toContain(
      `href="${trashPath}"`,
    );
    // The entry of the menu that deletes the task.
    expect(await open("editor", task)).toContain('data-danger="true"');
    expect(await open("editor", trashPath)).toContain("Keine gelöschten");
    for (const who of ["commenter", "reader"] as const) {
      expect(await open(who, `${base}/einstellungen`)).not.toContain(trashPath);
      expect(await open(who, task)).not.toContain('data-danger="true"');
      const page = await get(who, trashPath);
      expect(await page.text()).not.toContain("Keine gelöschten");
    }
  });

  it("lists what was deleted and restores it", async () => {
    trash(tasks.restored, "1 day");
    const html = await open("editor", trashPath);
    expect(html).toContain(`PapUi restored ${run}`);
    expect(html).toContain("Wiederherstellbar bis");
    expect(await restore(html, tasks.restored)).toContain(
      "ist wiederhergestellt",
    );
    expect(isDeleted(tasks.restored)).toBe("f");
  });

  it("says that an expired task cannot come back", async () => {
    trash(tasks.expired, "1 day");
    const html = await open("editor", trashPath);
    trash(tasks.expired, "31 days");
    expect(await restore(html, tasks.expired)).toContain(
      "lässt sich nicht mehr wiederherstellen",
    );
    // The worker may have deleted it for good meanwhile; in no case is it back.
    expect(isDeleted(tasks.expired)).not.toBe("f");
  });
});
