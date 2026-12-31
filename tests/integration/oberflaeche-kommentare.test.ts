import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Comments and history on the page of a task. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const ids = { editor: randomUUID(), reader: randomUUID() };
type Name = keyof typeof ids;
const cookies = {} as Record<Name, string>;
const token = createApiTokenValue();
const ws = randomUUID();
const project = randomUUID();
const tasks = [randomUUID(), randomUUID()] as const;
const label = randomUUID();
const pathOf = (task: string) =>
  `/workspaces/${ws}/projekte/${project}/aufgaben/${task}`;

async function open(
  who: Name,
  task: string = tasks[0],
  below = "",
): Promise<string> {
  const response = await fetch(new URL(pathOf(task) + below, baseUrl), {
    headers: { Cookie: cookies[who] },
  });
  expect(response.status).toBe(200);
  return response.text();
}
const api = (method: string, path: string, body: object, version?: number) =>
  fetch(new URL(path, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      ...(version ? { "If-Match": `"${version}"` } : {}),
    },
    body: JSON.stringify(body),
  });
const send = async (
  who: Name,
  html: string,
  control: string,
  entered: Entered = {},
  task: string = tasks[0],
) =>
  (
    await postForm(
      pathOf(task),
      cookies[who],
      formOf(html, `data-control="${control}"`),
      entered,
    )
  ).text();
const bodies = (task: string) =>
  psql(
    "postgres",
    `SELECT coalesce(string_agg(body, ',' ORDER BY created_at), '') FROM app.task_comment
      WHERE task_id = '${task}' AND deleted_at IS NULL`,
  );
const commentId = (body: string) =>
  psql(
    "postgres",
    `SELECT id FROM app.task_comment WHERE task_id IN ('${tasks[0]}', '${tasks[1]}') AND body = '${body}'`,
  );
/** The visible text of the history, without the comparison beside it. */
const history = (html: string) =>
  html
    .match(/<main[\s\S]*<\/main>/)![0]
    .split('aria-label="Vergleich"')[0]!
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]*>/g, " ");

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
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-komui-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'KomUi ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'A');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.reader}', ${role("project_viewer")});
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.editor}', 'komui ${run}', '${token.hash}', '${token.displayPrefix}');
INSERT INTO app.label (id, workspace_id, name, color, position) VALUES
  ('${label}', '${ws}', 'Wichtig ${run}', 'red', 1);
${tasks
  .map(
    (task) => `BEGIN;
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${project}', '${ws}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws}', 'KomUi Aufgabe', (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' LIMIT 1) FROM assigned;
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
    `DELETE FROM app.auth_user WHERE id IN ('${ids.editor}', '${ids.reader}')`,
  );
});

describe("comments on the page of a task", () => {
  it("writes a comment once, also when the same form arrives again", async () => {
    const html = await open("editor");
    const body = `Einmal ${run}`;
    await send("editor", html, "comment-new", { body });
    const again = await send("editor", html, "comment-new", { body });
    expect(again).toContain(body);
    expect(bodies(tasks[0])).toBe(body);
  });

  it("changes and deletes an own comment, but none of another task", async () => {
    const body = `Vorher ${run}`;
    await send("editor", await open("editor"), "comment-new", { body });
    const id = commentId(body);
    let html = await open("editor");

    // The form of this task, posted to the other one.
    const foreign = await send(
      "editor",
      html,
      `comment-${id}`,
      { body: "Fremd", taskId: tasks[1] },
      tasks[1],
    );
    expect(foreign).not.toContain(">Fremd<");
    await send("editor", html, `delete-${id}`, { taskId: tasks[1] }, tasks[1]);
    expect(bodies(tasks[0])).toContain(body);

    const changed = `Nachher ${run}`;
    await send("editor", html, `comment-${id}`, { body: changed });
    expect(bodies(tasks[0])).toContain(changed);
    html = await open("editor");
    expect(html).toContain("bearbeitet");
    await send("editor", html, `delete-${id}`);
    expect(bodies(tasks[0])).not.toContain(changed);
    expect(await open("editor")).toContain("Kommentar gelöscht.");
  });

  it("names token and account of an agent and cleans its Markdown", async () => {
    const created = await api("POST", `/api/v1/tasks/${tasks[1]}/comments`, {
      body: "<script>alert(1)</script>\n\n[x](javascript:alert(1)) **fett**",
    });
    expect(created.status).toBe(201);
    const html = await open("editor", tasks[1]);
    expect(html).toContain(`Agent ‚komui ${run}‘ für Konto editor`);
    expect(html).toContain("<strong>fett</strong>");
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain('href="javascript:');
    // What an agent wrote, its account deletes but does not change.
    expect(html).not.toMatch(/data-control="comment-[0-9a-f]{8}-/);
    expect(html).toMatch(/data-control="delete-[0-9a-f]{8}-/);
  });

  it("shows a reader the comments, but no input and no history", async () => {
    const html = await open("reader", tasks[1]);
    expect(html).toContain("fett");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("/verlauf");
  });

  it("starts with the newest comments", async () => {
    psql(
      "postgres",
      `INSERT INTO app.task_comment (task_id, workspace_id, body, created_at)
       SELECT '${tasks[1]}', '${ws}', 'Nummer-' || n || '-${run}', now() + n * interval '1 second'
         FROM generate_series(1, 25) n`,
    );
    const html = await open("editor", tasks[1]);
    expect(html).toContain(`Nummer-25-${run}`);
    expect(html).not.toContain(`Nummer-1-${run}`);
    expect(html).toContain("Ältere Kommentare laden");
  });
});

describe("the page with the history of a task", () => {
  it("tells names instead of ids, also for kinds it does not know", async () => {
    const changed = await api(
      "PATCH",
      `/api/v1/tasks/${tasks[0]}`,
      { labels: [label], assignee: ids.editor, description: "geheim" },
      1,
    );
    expect(changed.status).toBe(200);
    psql(
      "postgres",
      `INSERT INTO app.task_history (task_id, workspace_id, field, new_value)
       VALUES ('${tasks[0]}', '${ws}', 'neueArt', '"${randomUUID()}"')`,
    );
    const text = history(await open("editor", tasks[0], "/verlauf"));
    expect(text).toContain(`„Wichtig ${run}“`);
    expect(text).toContain("„Konto editor“");
    expect(text).toContain("vorher 0, jetzt 6 Zeichen");
    expect(text).toContain("hat etwas an der Aufgabe geändert");
    expect(text).toContain(`Agent ‚komui ${run}‘ für Konto editor`);
    expect(text).not.toContain("geheim");
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });
});
