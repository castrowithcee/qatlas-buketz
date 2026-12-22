import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Dependencies on the page of a task. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const ids = { editor: randomUUID(), reader: randomUUID() };
type Name = keyof typeof ids;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const project = randomUUID();
const other = randomUUID();
const tasks = {
  own: randomUUID(),
  next: randomUUID(),
  percent: randomUUID(),
  plain: randomUUID(),
  deleted: randomUUID(),
  secret: randomUUID(),
};
const titles: Record<keyof typeof tasks, string> = {
  own: `Bez Eigene ${run}`,
  next: `Bez Folge ${run}`,
  percent: `Bez 100% ${run}`,
  plain: `Bez 100 Stück ${run}`,
  deleted: `Bez Gelöscht ${run}`,
  secret: `Bez Geheim ${run}`,
};
const pathOf = (task: string) =>
  `/workspaces/${ws}/projekte/${project}/aufgaben/${task}`;

async function open(who: Name, task = tasks.own): Promise<string> {
  const response = await fetch(new URL(pathOf(task), baseUrl), {
    headers: { Cookie: cookies[who] },
  });
  expect(response.status).toBe(200);
  return response.text();
}
const send = async (
  who: Name,
  html: string,
  control: string,
  entered: Entered = {},
) =>
  (
    await postForm(
      pathOf(tasks.own),
      cookies[who],
      formOf(html, `data-control="${control}"`),
      entered,
    )
  ).text();
const search = async (query: string) =>
  send("editor", await open("editor"), "dependency-search", { query });
/** The visible hits of a search. */
const hits = (html: string) =>
  html.match(/<ul aria-label="Treffer"[\s\S]*?<\/ul>/)?.[0] ?? "";
const blockersOf = (task: string) =>
  psql(
    "postgres",
    `SELECT coalesce(string_agg(blocker_id::text, ',' ORDER BY blocker_id), '')
       FROM app.task_dependency WHERE task_id = '${task}'`,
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
      `buketz.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-bez-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Bez ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws}', 'A'), ('${other}', '${ws}', 'Verborgen');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws}', '${ids.reader}', ${role("project_viewer")});
${(Object.keys(tasks) as (keyof typeof tasks)[])
  .map(
    (name) => `BEGIN;
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id)
  VALUES ('${tasks[name]}', '${name === "secret" ? other : project}', '${ws}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws}', '${titles[name]}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' LIMIT 1) FROM assigned;
COMMIT;`,
  )
  .join("\n")}
UPDATE app.task SET deleted_at = now() WHERE id = '${tasks.deleted}';
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id, created_by)
  VALUES ('${tasks.own}', '${tasks.secret}', '${ws}', '${ids.editor}');`,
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

describe("dependencies on the page of a task", () => {
  it("finds tasks of the project by title, taking wildcards literally", async () => {
    const all = hits(await search(`bez`));
    expect(all).toContain(titles.next);
    expect(all).not.toContain(titles.own);
    expect(all).not.toContain(titles.deleted);
    expect(all).not.toContain(titles.secret);
    const percent = hits(await search("100%"));
    expect(percent).toContain(titles.percent);
    expect(percent).not.toContain(titles.plain);
    expect(hits(await search("_"))).toBe("");
  });

  it("adds and removes in both directions and refuses a cycle", async () => {
    const found = await search(titles.next);
    await send("editor", found, `add-blockedBy-${tasks.next}`);
    expect(blockersOf(tasks.own)).toContain(tasks.next);

    const cycle = await send("editor", found, `add-blocks-${tasks.next}`);
    expect(cycle).toContain("Das ergäbe einen Kreis");
    expect(cycle).toContain(`value="${titles.next}"`);
    expect(blockersOf(tasks.next)).toBe("");

    let html = await open("editor");
    expect(html).toContain(`href="${pathOf(tasks.next)}"`);
    await send("editor", html, `remove-blockedBy-${tasks.next}`);
    expect(blockersOf(tasks.own)).toBe(tasks.secret);

    await send("editor", found, `add-blocks-${tasks.next}`);
    expect(blockersOf(tasks.next)).toBe(tasks.own);
    html = await open("editor");
    await send("editor", html, `remove-blocks-${tasks.next}`);
    expect(blockersOf(tasks.next)).toBe("");
  });

  it("names a hidden task only as a number and adds none from outside", async () => {
    const found = await search(titles.plain);
    const refused = await send(
      "editor",
      found,
      `add-blockedBy-${tasks.plain}`,
      {
        otherId: tasks.secret,
        intent: "add",
      },
    );
    expect(refused).toContain("1 Aufgabe ohne Zugriff");
    expect(refused).not.toContain(titles.secret);
    expect(blockersOf(tasks.own)).toBe(tasks.secret);
  });

  it("shows a reader the dependencies without any input", async () => {
    const found = await search(titles.percent);
    const html = await open("reader");
    expect(html).toContain("1 Aufgabe ohne Zugriff");
    expect(html).not.toContain('data-control="dependency-search"');
    expect(html).not.toContain(titles.secret);
    // The form of an editor, sent by the reader.
    await send("reader", found, `add-blockedBy-${tasks.percent}`);
    expect(blockersOf(tasks.own)).toBe(tasks.secret);
  });
});
