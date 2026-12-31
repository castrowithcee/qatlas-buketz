import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callAction, postForm, valueFormOf, type Fields } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Incomplete tasks in the views and required fields in the sheet. Data is created with SQL.
const run = randomBytes(4).toString("hex");
const names = ["editor", "reader"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const project = { own: randomUUID(), hidden: randomUUID() };
const HIDDEN_NAME = `Geheim ${run}`;
const field = {
  own: randomUUID(),
  hidden: randomUUID(),
  optional: randomUUID(),
};
const task = { lacking: randomUUID(), full: randomUUID() };
const path = `/workspaces/${ws}/projekte/${project.own}`;
const sheet = `${path}/aufgaben/${task.lacking}`;
const MARK = '>Unvollständig<span class="sr-only">';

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
  const insert = (id: string, title: string) =>
    `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id)
  VALUES ('${id}', '${project.own}', '${ws}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws}', '${title}',
         (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' ORDER BY position LIMIT 1)
    FROM assigned;`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-feld-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Feld ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${ids.editor}', ${role("member")}), ('${ws}', '${ids.reader}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project.own}', '${ws}', 'Eigen'), ('${project.hidden}', '${ws}', '${HIDDEN_NAME}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project.own}', '${ws}', '${ids.editor}', ${role("project_editor")}),
  ('${project.own}', '${ws}', '${ids.reader}', ${role("project_viewer")});
INSERT INTO app.field_definition (id, workspace_id, project_id, name, type) VALUES
  ('${field.own}', '${ws}', NULL, 'Kunde', 'text'),
  ('${field.optional}', '${ws}', NULL, 'Notiz', 'text'),
  ('${field.hidden}', '${ws}', '${project.hidden}', 'Freigabe', 'text');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required) VALUES
  ('${ws}', '${project.own}', '${field.own}', 'task', 1, true),
  ('${ws}', '${project.own}', '${field.optional}', 'task', 2, false),
  ('${ws}', '${project.hidden}', '${field.hidden}', 'task', 1, true);
${insert(task.lacking, "P-lacking")}
${insert(task.full, "P-full")}
INSERT INTO app.task_project (task_id, project_id, workspace_id)
  VALUES ('${task.lacking}', '${project.hidden}', '${ws}');
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, text_value)
  VALUES ('${ws}', '${field.own}', 'text', '${task.full}', 'x');`,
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

/** The page without its scripts. The hidden project must not show up anywhere, also not in them. */
async function page(url: string, who: Name): Promise<string> {
  const get = (headers: Record<string, string>, target = url) =>
    fetch(new URL(target, baseUrl), {
      headers: { Cookie: cookies[who], ...headers },
      redirect: "manual",
    });
  const response = await get({});
  expect(response.status, url).toBe(200);
  const html = await response.text();
  let flight = await get({ RSC: "1" });
  // Next first redirects a request without its cache key.
  if (flight.status === 307) {
    flight = await get({ RSC: "1" }, flight.headers.get("location")!);
  }
  expect(flight.status, url).toBe(200);
  for (const body of [html, await flight.text()]) {
    expect(body, url).not.toContain(HIDDEN_NAME);
    expect(body, url).not.toContain(project.hidden);
  }
  return html.replace(/<script[\s\S]*?<\/script>/g, "");
}
const marks = (html: string) => html.split(MARK).length - 1;
const formTag = (html: string, id: string) =>
  html.match(new RegExp(`<form[^>]*data-control="field\\.${id}"[^>]*>`))![0];

describe("required fields on the pages", () => {
  it("marks incomplete tasks in every view and filters them", async () => {
    for (const view of [
      path,
      `${path}?darstellung=kanban`,
      `${path}?darstellung=tabelle`,
    ]) {
      const and = view.includes("?") ? "&" : "?";
      const all = await page(view, "reader");
      expect(all, view).toContain("P-full");
      expect(marks(all), view).toBe(1);
      const only = await page(`${view}${and}unvollstaendig=ja`, "reader");
      expect(only, view).toContain("P-lacking");
      expect(only, view).not.toContain("P-full");
      const others = await page(`${view}${and}unvollstaendig=nein`, "reader");
      expect(others, view).toContain("P-full");
      expect(others, view).not.toContain("P-lacking");
    }
  });

  it("marks them in the sheet, keeps missing ones open and lets them be filled", async () => {
    const read = await page(sheet, "reader");
    expect(marks(read)).toBe(1);
    expect(read).toContain("Kunde (Pflicht)");
    expect(read).toContain("Freigabe (Pflicht in einem weiteren Projekt)");
    expect(read).not.toContain(`name="field.${field.hidden}"`);

    const before = await page(sheet, "editor");
    expect(before).toContain("Kunde (Pflicht)");
    expect(before).toContain("Freigabe (Pflicht in einem weiteren Projekt)");
    expect(formTag(before, field.own)).not.toContain("hidden");
    expect(formTag(before, field.hidden)).not.toContain("hidden");
    expect(formTag(before, field.optional)).toContain("hidden");

    await postForm(
      sheet,
      cookies.editor,
      valueFormOf(before, `field.${field.hidden}`),
      { [`field.${field.hidden}`]: "ja" },
    );
    expect(
      psql(
        "postgres",
        `SELECT text_value FROM app.field_value WHERE task_id = '${task.lacking}' AND definition_id = '${field.hidden}'`,
      ),
    ).toBe("ja");
    expect(marks(await page(sheet, "editor"))).toBe(1);
  });
});

/** Calls an action that no server rendered form refers to, by its id in the build. */
function call(name: string, fields: Fields): Promise<string> {
  const manifest = JSON.parse(
    compose([
      "exec",
      "-T",
      "app",
      "cat",
      ".next/server/server-reference-manifest.json",
    ]),
  ) as { node: Record<string, { exportedName?: string }> };
  const id = Object.keys(manifest.node).find(
    (key) => manifest.node[key]!.exportedName === name,
  )!;
  return callAction(path, cookies.editor, [
    ["$ACTION_1:0", JSON.stringify({ id })],
    ...fields,
  ]);
}

describe("completing from the sheet", () => {
  it("saves values and status in one change or nothing, and still discards", async () => {
    const id = randomUUID();
    const [done, discarded] = psql(
      "postgres",
      `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id)
  VALUES ('${id}', '${project.own}', '${ws}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws}', 'P-fill',
         (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'open' ORDER BY position LIMIT 1)
    FROM assigned;
INSERT INTO app.task_project (task_id, project_id, workspace_id)
  VALUES ('${id}', '${project.hidden}', '${ws}');
SELECT (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'done' LIMIT 1) || ',' ||
       (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND category = 'discarded' LIMIT 1);`,
    )
      .split("\n")
      .at(-1)!
      .split(",");
    const state = () =>
      psql(
        "postgres",
        `SELECT s.category || ' ' || t.version || ' ' ||
                (SELECT count(*) FROM app.field_value v WHERE v.task_id = t.id)
           FROM app.task t JOIN app.task_status s ON s.id = t.status_id WHERE t.id = '${id}'`,
      );
    const before = state();
    const version = before.split(" ")[1]!;
    const sent = (status: string): Fields => [
      ["projectId", project.own],
      ["taskId", id],
      ["version", version],
      ["status", status],
    ];
    const complete = (own: string, hidden: string) =>
      call("completeAction", [
        ...sent(done!),
        ["fill", `field.${field.own}`],
        ["fill", `field.${field.hidden}`],
        [`field.${field.own}`, own],
        [`field.${field.hidden}`, hidden],
      ]);
    const unseen = (answer: string) => {
      expect(answer).not.toContain(HIDDEN_NAME);
      expect(answer).not.toContain(project.hidden);
    };

    const refused = await call("setStatusAction", sent(done!));
    expect(refused).toContain("Pflicht in einem weiteren Projekt");
    unseen(refused);
    for (const answer of [
      await complete("x".repeat(10_001), "ok"),
      await complete("ok", ""),
    ]) {
      expect(answer).toContain('"status":"refused"');
      unseen(answer);
      expect(state()).toBe(before);
    }

    const saved = await complete("Kunde", "ja");
    expect(saved).toContain('"status":"saved"');
    unseen(saved);
    expect(state()).toBe(`done ${Number(version) + 1} 2`);

    await call("setStatusAction", [
      ["projectId", project.own],
      ["taskId", task.lacking],
      [
        "version",
        psql(
          "postgres",
          `SELECT version FROM app.task WHERE id = '${task.lacking}'`,
        ),
      ],
      ["status", discarded!],
    ]);
    expect(
      psql(
        "postgres",
        `SELECT s.category FROM app.task t JOIN app.task_status s ON s.id = t.status_id WHERE t.id = '${task.lacking}'`,
      ),
    ).toBe("discarded");
  });
});
