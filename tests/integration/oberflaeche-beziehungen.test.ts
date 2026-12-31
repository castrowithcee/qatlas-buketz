import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Dependencies and projects on the page of a task. Everything is created and removed with SQL.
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
/** Accounts beside those in ids, removed with them. */
const extra: string[] = [];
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
      `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-bez-${run}@qatlas-one.test', true)`).join(",")};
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
    `DELETE FROM app.auth_user WHERE id IN (${[...Object.values(ids), ...extra].map((id) => `'${id}'`).join(",")})`,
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

describe("projects on the page of a task", () => {
  const people = { newcomer: randomUUID(), guest: randomUUID() };
  const projects = {
    target: randomUUID(),
    quiet: randomUUID(),
    managed: randomUUID(),
    unseen: randomUUID(),
  };
  const names: Record<keyof typeof projects, string> = {
    target: `Bez Ziel ${run}`,
    quiet: `Bez Still ${run}`,
    managed: `Bez Verwaltet ${run}`,
    unseen: `Bez Unsichtbar ${run}`,
  };
  const own = {
    shared: randomUUID(),
    changing: randomUUID(),
    partly: randomUUID(),
    below: randomUUID(),
    leaving: randomUUID(),
  };
  const childTitle = `Bez Verdeckte Unteraufgabe ${run}`;

  const page = async (task: string) => {
    const response = await fetch(new URL(pathOf(task), baseUrl), {
      headers: { Cookie: cookies.editor },
    });
    expect(response.status).toBe(200);
    return response.text();
  };
  const post = (
    task: string,
    html: string,
    control: string,
    entered: Entered = {},
  ) =>
    postForm(
      pathOf(task),
      cookies.editor,
      formOf(html, `data-control="${control}"`),
      entered,
    );
  const previewAdd = async (task: string, target: string) =>
    (
      await post(task, await page(task), "share-add", { targetId: target })
    ).text();
  const projectsOf = (task: string) =>
    psql(
      "postgres",
      `SELECT coalesce(string_agg(project_id::text, ',' ORDER BY project_id), '')
         FROM app.task_project WHERE task_id = '${task}'`,
    );
  const sorted = (...list: string[]) => [...list].sort().join(",");

  beforeAll(() => {
    extra.push(...Object.values(people));
    const role = (key: string) =>
      `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
    const member = (at: string, who: string, key: string) =>
      `('${at}', '${ws}', '${who}', ${role(key)})`;
    const task = (id: string, title: string, at: string[]) => `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES
  ${at.map((p) => `('${id}', '${p}', '${ws}')`).join(",")};
INSERT INTO app.task (id, workspace_id, title, status_id) VALUES ('${id}', '${ws}', '${title}',
  (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' LIMIT 1));
COMMIT;`;
    const child = randomUUID();
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ('${people.newcomer}', 'Neu ${run}', 'neu-bez-${run}@qatlas-one.test', true),
  ('${people.guest}', 'Gast ${run}', 'gast-bez-${run}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${people.newcomer}', ${role("member")}), ('${ws}', '${people.guest}', ${role("guest")});
INSERT INTO app.project (id, workspace_id, name, sharing) VALUES
  ${Object.entries(projects)
    .map(
      ([key, id]) =>
        `('${id}', '${ws}', '${names[key as keyof typeof projects]}', '${key === "managed" ? "managers" : "editors"}')`,
    )
    .join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    member(projects.target, ids.editor, "project_editor"),
    member(projects.target, ids.reader, "project_viewer"),
    member(projects.target, people.newcomer, "project_viewer"),
    member(projects.target, people.guest, "project_viewer"),
    member(projects.quiet, ids.editor, "project_editor"),
    member(projects.managed, ids.editor, "project_editor"),
  ].join(",")};
${task(own.shared, `Bez Teilen ${run}`, [project])}
${task(own.changing, `Bez Wandel ${run}`, [project])}
${task(own.partly, `Bez Teils ${run}`, [project, projects.unseen])}
${task(own.below, `Bez Oben ${run}`, [project])}
${task(child, childTitle, [projects.unseen])}
INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES ('${child}', '${own.below}', '${ws}');
${task(own.leaving, `Bez Gehen ${run}`, [project, projects.target])}`,
    );
    expect(out).not.toContain("ERROR");
  });

  it("names exactly who is new before adding, and says when nobody is", async () => {
    const quiet = await previewAdd(own.shared, projects.quiet);
    expect(quiet).toContain("Niemand kommt neu dazu.");

    const html = await previewAdd(own.shared, projects.target);
    const readers =
      html.match(/<ul aria-label="Neu lesen können"[\s\S]*?<\/ul>/)?.[0] ?? "";
    expect(readers.match(/<li/g)).toHaveLength(2);
    expect(readers).toContain(`Neu ${run}`);
    expect(readers).toContain(`Gast ${run}`);
    expect(readers.match(/Extern/g)).toHaveLength(1);
    expect(projectsOf(own.shared)).toBe(project);

    await post(own.shared, html, "share-confirm");
    expect(projectsOf(own.shared)).toBe(sorted(project, projects.target));
  });

  it("shows the new circle instead of adding when it changed", async () => {
    const html = await previewAdd(own.changing, projects.quiet);
    expect(html).toContain("Niemand kommt neu dazu.");
    const where = `project_id = '${projects.quiet}' AND user_id = '${people.newcomer}'`;
    psql(
      "postgres",
      `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id)
       SELECT '${projects.quiet}', '${ws}', '${people.newcomer}', id FROM app.role
        WHERE workspace_id IS NULL AND key = 'project_viewer'`,
    );
    const again = await (
      await post(own.changing, html, "share-confirm")
    ).text();
    psql("postgres", `DELETE FROM app.project_member WHERE ${where}`);
    expect(again).toContain("Seit der Vorschau");
    expect(again).toContain(`Neu ${run}`);
    expect(projectsOf(own.changing)).toBe(project);
  });

  it("offers no project that only managers share with", async () => {
    const html = await page(own.shared);
    const options =
      html.match(/<select[^>]*name="targetId"[\s\S]*?<\/select>/)?.[0] ?? "";
    expect(options).toContain(names.quiet);
    expect(options).not.toContain(names.managed);
    const refused = await (
      await post(own.shared, html, "share-add", { targetId: projects.managed })
    ).text();
    expect(refused).toContain("nicht mehr wählbar");
    expect(projectsOf(own.shared)).not.toContain(projects.managed);
  });

  it("shows no hidden project name or task title, also not in messages", async () => {
    const html = await page(own.partly);
    expect(html).toContain("1 Projekt ohne Zugriff");
    expect(html).not.toContain(names.unseen);
    const refused = await (
      await post(own.partly, html, "share-add", { targetId: projects.unseen })
    ).text();
    expect(refused).not.toContain(names.unseen);

    const below = await previewAdd(own.below, projects.target);
    expect(below).toContain("Für Unteraufgaben fehlt dir die Berechtigung");
    expect(below).not.toContain(childTitle);
    expect(below).not.toContain(names.unseen);
    expect(below).not.toContain('data-control="share-confirm"');
    const alone = await (
      await post(own.below, below, "share-scope-task")
    ).text();
    await post(own.below, alone, "share-confirm");
    expect(projectsOf(own.below)).toBe(sorted(project, projects.target));
  });

  it("leads back to the view after leaving the project of the address", async () => {
    const html = await (
      await post(
        own.leaving,
        await page(own.leaving),
        `remove-project-${project}`,
      )
    ).text();
    expect(projectsOf(own.leaving)).toBe(sorted(project, projects.target));
    const response = await post(own.leaving, html, "share-confirm");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain(
      `/workspaces/${ws}/projekte/${project}`,
    );
    expect(response.headers.get("location")).not.toContain("/aufgaben/");
    expect(projectsOf(own.leaving)).toBe(projects.target);
  });
});
