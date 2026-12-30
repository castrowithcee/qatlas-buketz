import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Subtasks on the page of a task. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const editor = randomUUID();
let cookie = "";
const ws = randomUUID();
const project = randomUUID();
const secretProject = randomUUID();
const target = randomUUID();
const tasks = {
  main: randomUUID(),
  part: randomUUID(),
  secretPart: randomUUID(),
  secretMain: randomUUID(),
  orphan: randomUUID(),
};
const titles: Record<keyof typeof tasks, string> = {
  main: `Unt Haupt ${run}`,
  part: `Unt Teil ${run}`,
  secretPart: `Unt Geheimteil ${run}`,
  secretMain: `Unt Geheimhaupt ${run}`,
  orphan: `Unt Waise ${run}`,
};
const pathOf = (task: string) =>
  `/workspaces/${ws}/projekte/${project}/aufgaben/${task}`;

async function open(task: string): Promise<string> {
  const response = await fetch(new URL(pathOf(task), baseUrl), {
    headers: { Cookie: cookie },
  });
  expect(response.status).toBe(200);
  return response.text();
}
const send = async (
  task: string,
  html: string,
  control: string,
  entered: Entered = {},
) =>
  (
    await postForm(
      pathOf(task),
      cookie,
      formOf(html, `data-control="${control}"`),
      entered,
    )
  ).text();
const parentOf = (task: string) =>
  psql(
    "postgres",
    `SELECT coalesce(max(parent_id::text), '') FROM app.task_parent WHERE task_id = '${task}'`,
  );
const projectsOf = (task: string) =>
  psql(
    "postgres",
    `SELECT count(*) FROM app.task_project WHERE task_id = '${task}'`,
  );

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const value = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret).update(value).digest("base64");
  cookie = `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ('${editor}', 'Konto ${run}', 'unt-${run}@qatlas-one.test', true);
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${editor}');
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Unt ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${editor}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws}', 'A'), ('${secretProject}', '${ws}', 'Verborgen'), ('${target}', '${ws}', 'Ziel');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws}', '${editor}', ${role("project_editor")}),
  ('${target}', '${ws}', '${editor}', ${role("project_editor")});
${(Object.keys(tasks) as (keyof typeof tasks)[])
  .map(
    (name) => `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id)
  VALUES ('${tasks[name]}', '${name.startsWith("secret") ? secretProject : project}', '${ws}');
INSERT INTO app.task (id, workspace_id, title, status_id) VALUES ('${tasks[name]}', '${ws}', '${titles[name]}',
  (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' LIMIT 1));
COMMIT;`,
  )
  .join("\n")}
INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES
  ('${tasks.part}', '${tasks.main}', '${ws}'),
  ('${tasks.secretPart}', '${tasks.main}', '${ws}'),
  ('${tasks.orphan}', '${tasks.secretMain}', '${ws}');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psql("postgres", `DELETE FROM app.workspace WHERE id = '${ws}'`);
  psql("postgres", `DELETE FROM app.auth_user WHERE id = '${editor}'`);
});

describe("subtasks on the page of a task", () => {
  it("shows hidden parts and parents only as number or hint", async () => {
    const main = await open(tasks.main);
    expect(main).toContain(titles.part);
    expect(main).toContain("1 Unteraufgabe ohne Zugriff");
    expect(main).not.toContain(titles.secretPart);
    const orphan = await open(tasks.orphan);
    expect(orphan).toContain("Hauptaufgabe ohne Zugriff");
    expect(orphan).not.toContain(titles.secretMain);
  });

  it("creates one and leads back to the main task", async () => {
    const title = `Unt Neu ${run}`;
    await send(tasks.main, await open(tasks.main), "subtask-add", { title });
    const id = psql(
      "postgres",
      `SELECT id FROM app.task WHERE title = '${title}'`,
    );
    expect(parentOf(id)).toBe(tasks.main);
    expect(await open(id)).toContain(`href="${pathOf(tasks.main)}"`);
  });

  it("refuses a cycle, moves a task and takes it out", async () => {
    const search = async (query: string) =>
      send(tasks.main, await open(tasks.main), "parent-search", { query });
    const cycle = await send(
      tasks.main,
      await search(titles.part),
      `parent-set-${tasks.part}`,
    );
    expect(cycle).toContain("Das ergäbe einen Kreis");
    expect(parentOf(tasks.main)).toBe("");

    await send(
      tasks.main,
      await search(titles.orphan),
      `parent-set-${tasks.orphan}`,
    );
    expect(parentOf(tasks.main)).toBe(tasks.orphan);
    await send(tasks.main, await open(tasks.main), "parent-remove");
    expect(parentOf(tasks.main)).toBe("");
  });

  it("changes nothing without the right at a subtask and names no title", async () => {
    const preview = await send(
      tasks.main,
      await open(tasks.main),
      "share-add",
      { targetId: target },
    );
    expect(preview).toContain("Für Unteraufgaben fehlt dir die Berechtigung");
    expect(preview).not.toContain(titles.secretPart);
    expect(preview).not.toContain('data-control="share-confirm"');
    expect(projectsOf(tasks.main)).toBe("1");
  });

  it("names the open parts of a done task and keeps their status", async () => {
    await postForm(
      pathOf(tasks.main),
      cookie,
      formOf(await open(tasks.main), `Erledigt: ${titles.main}`),
    );
    const html = await open(tasks.main);
    expect(html).toMatch(/Unteraufgaben sind noch offen, ihr Status bleibt/);
    expect(
      psql(
        "postgres",
        `SELECT s.category FROM app.task t JOIN app.task_status s ON s.id = t.status_id
          WHERE t.id = '${tasks.part}'`,
      ),
    ).toBe("open");
  });
});

describe("subtasks in list and board", () => {
  const page = async (path: string) => {
    const response = await fetch(
      new URL(`/workspaces/${ws}/projekte/${project}${path}`, baseUrl),
      { headers: { Cookie: cookie } },
    );
    expect(response.status).toBe(200);
    return response.text();
  };

  // The last case above has set the main task to done, which only shows on request.
  it.each(["?zeige=erledigt", "?darstellung=kanban&zeige=erledigt"])(
    "shows progress and names no hidden task at %s",
    async (path) => {
      const html = await page(path);
      expect(html).toContain(titles.part);
      expect(html).toMatch(/Unteraufgaben: (<!-- -->)?\d+ von \d+/);
      expect(html).not.toContain(titles.secretPart);
      expect(html).not.toContain(titles.secretMain);
      expect(html).toContain(
        path.includes("kanban")
          ? "Hauptaufgabe ohne Zugriff"
          : "1 Unteraufgabe ohne Zugriff",
      );
    },
  );

  it("folds out parts that the filter leaves out", async () => {
    const done = psql(
      "postgres",
      `SELECT status_id FROM app.task WHERE id = '${tasks.main}'`,
    );
    const html = await page(`?status=${done}`);
    expect(html).toContain(titles.main);
    expect(html).toContain(titles.part);
  });

  it("leads from a card to its main task", async () => {
    expect(await page("?darstellung=kanban&zeige=erledigt")).toMatch(
      new RegExp(
        `Hauptaufgabe:</span></span><a [^>]*href="${pathOf(tasks.main)}"`,
      ),
    );
  });
});
