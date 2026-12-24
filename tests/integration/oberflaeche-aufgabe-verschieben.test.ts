import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectMoveAnswer } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/project-move-actions";
import { callAction, formOf, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Moving a task to another project from a view, sent as the scripts of the page do. Data is created
// and removed with SQL; every case works on tasks of its own.
const run = randomBytes(4).toString("hex");
const project = {
  a: randomUUID(),
  b: randomUUID(), // the same people as a
  c: randomUUID(), // one more reader, and a required field
  e: randomUUID(), // where the helper edits, and only there
  foreign: randomUUID(), // of the other workspace
};
type Project = keyof typeof project;
const roles = {
  editor: { a: "editor", b: "editor", c: "editor", e: "editor" },
  reader: { a: "viewer", b: "viewer", c: "viewer" },
  helper: { e: "editor" },
  late: { c: "viewer" },
  plain: {}, // member of the workspace only
  outsider: { foreign: "editor" }, // member of another workspace
} as const satisfies Record<string, Partial<Record<Project, string>>>;
type Name = keyof typeof roles;
const names = Object.keys(roles) as Name[];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const section = randomUUID();
const status = randomUUID();
const field = randomUUID();
const wsOf = (of: string) => (of === "foreign" ? ws.other : ws.own);
const pathOf = (of: Project) => `/workspaces/${ws.own}/projekte/${project[of]}`;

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
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-ziehen-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Ziehen 1 ${run}'), ('${ws.other}', 'Ziehen 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${Object.entries(project)
    .map(([key, id]) => `('${id}', '${wsOf(key)}', 'P-${key}')`)
    .join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${names
    .flatMap((n) =>
      Object.entries(roles[n]).map(
        ([key, is]) =>
          `('${project[key as Project]}', '${wsOf(key)}', '${ids[n]}', ${role(`project_${is}`)})`,
      ),
    )
    .join(",")};
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES
  ('${section}', '${ws.own}', '${project.a}', 'Planung', 1);
INSERT INTO app.task_status (id, workspace_id, name, position, category, active) VALUES
  ('${status}', '${ws.own}', 'Z-Neu', 101, 'open', true);
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Aufwand', 'number');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required)
  VALUES ('${ws.own}', '${project.c}', '${field}', 'task', 1, true);`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`,
  );
  expect(out).not.toContain("ERROR");
});

type Made = { into?: Project; section?: boolean; assignee?: Name };
function addTask(title: string, made: Made = {}) {
  const id = randomUUID();
  const { into = "a", assignee } = made;
  const out = psqlSession(
    "postgres",
    `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id, section_id)
  VALUES ('${id}', '${project[into]}', '${ws.own}', ${made.section ? `'${section}'` : "NULL"}) RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, assignee_id)
  SELECT task_id, '${ws.own}', '${title}', '${status}', ${assignee ? `'${ids[assignee]}'` : "NULL"}::uuid FROM assigned;`,
  );
  expect(out).not.toContain("ERROR");
  return id;
}
const read = (sql: string) => psql("postgres", sql);
const versionOf = (id: string) =>
  read(`SELECT version FROM app.task WHERE id = '${id}'`);
/** The projects of the task by name. */
const placesOf = (id: string) =>
  read(
    `SELECT string_agg(p.name, ',' ORDER BY p.name) FROM app.task_project tp
       JOIN app.project p ON p.id = tp.project_id WHERE tp.task_id = '${id}'`,
  );
const assigneeOf = (id: string) =>
  read(
    `SELECT coalesce(assignee_id::text, '') FROM app.task WHERE id = '${id}'`,
  );

async function page(path: string, who: Name = "editor") {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
  expect(response.status, path).toBe(200);
  return (await response.text()).replace(/<script[\s\S]*?<\/script>/g, "");
}

/** What the action answers, called from the page of the project the task leaves. */
async function send(
  taskId: string,
  from: Project,
  entered: Entered,
  who: Name = "editor",
): Promise<ProjectMoveAnswer> {
  const text = await callAction(
    pathOf(from),
    cookies[who],
    formOf(await page(pathOf("a")), "data-project-move"),
    { projectId: project[from], taskId, ...entered },
  );
  const answer = text
    .split("\n")
    .map((row) => /^[0-9a-f]+:(\{.*"status":.*\})$/.exec(row)?.[1])
    .find((row) => row !== undefined);
  expect(answer, text).toBeDefined();
  return JSON.parse(answer!);
}
const move = (
  taskId: string,
  to: Project,
  {
    from = "a",
    who,
    ...entered
  }: Entered & { from?: Project; who?: Name } = {},
) =>
  send(
    taskId,
    from,
    { targetId: project[to], version: versionOf(taskId), ...entered },
    who,
  );
type Of<Status> = Extract<ProjectMoveAnswer, { status: Status }>;
function expectStatus<Status extends ProjectMoveAnswer["status"]>(
  answer: ProjectMoveAnswer,
  status: Status,
): asserts answer is Of<Status> {
  expect(answer.status, answer.message).toBe(status);
}

describe("moving a task from a view to another project", () => {
  it("is offered to whoever may edit, in every presentation", async () => {
    const task = addTask(`Angebot ${run}`);
    for (const [query, menu] of [
      ["", "Aktionen für"],
      ["?gruppe=status", "Aktionen für"],
      ["?darstellung=kanban", "Verschieben:"],
      ["?darstellung=tabelle", "Verschieben:"],
    ] as const) {
      const html = await page(pathOf("a") + query);
      expect(html, query).toContain(`data-drag-item="${task}"`);
      expect(html, query).toContain(`${menu} Angebot ${run}`);
      const seen = await page(pathOf("a") + query, "reader");
      expect(seen, query).toContain(`Angebot ${run}`);
      expect(seen, query).not.toContain("data-drag-item");
      expect(seen, query).not.toContain("data-project-move");
    }
  });

  it("happens at once for the same readers, and goes back to its place", async () => {
    addTask(`Davor ${run}`, { section: true });
    const task = addTask(`Bewegt ${run}`, { section: true });
    const order = () =>
      read(
        `SELECT string_agg(t.title, ',' ORDER BY tp.position) FROM app.task_project tp
           JOIN app.task t ON t.id = tp.task_id WHERE tp.section_id = '${section}'`,
      );
    const before = order();
    const answer = await move(task, "b", { openTaskId: task });
    expectStatus(answer, "moved");
    expect(answer.left).toBe(true);
    expect(answer.message).toBe(
      `„Bewegt ${run}“ liegt jetzt in „P-b“ statt in „P-a“.`,
    );
    expect(placesOf(task)).toBe("P-b");

    const undo = { undo: answer.undo! };
    for (const [who, reason] of [
      ["reader", "Dir fehlt die Berechtigung"],
      ["plain", "gelöscht oder weiter verschoben"],
      ["outsider", "gelöscht oder weiter verschoben"],
    ] as const) {
      const refusal = await send(task, "b", undo, who);
      expectStatus(refusal, "refused");
      expect(refusal.message, who).toContain(reason);
    }
    expect(placesOf(task)).toBe("P-b");
    const back = await send(task, "b", undo);
    expectStatus(back, "moved");
    expect(back.message).toBe(`„Bewegt ${run}“ liegt wieder in „P-a“.`);
    expect(placesOf(task)).toBe("P-a");
    expect(order()).toBe(before);
  });

  it("is refused without the right, and for a project that takes nothing", async () => {
    const task = addTask(`Verwehrt ${run}`);
    for (const [to, who, reason] of [
      ["b", "reader", "Dir fehlt die Berechtigung"],
      ["b", "plain", "gibt es hier nicht mehr"],
      ["b", "outsider", "gibt es hier nicht mehr"],
      ["foreign", "editor", "Dorthin lässt sich"],
      ["a", "editor", "Dorthin lässt sich"],
    ] as const) {
      const answer = await move(task, to, { who });
      expectStatus(answer, "refused");
      expect(answer.message, `${to} ${who}`).toContain(reason);
    }
    const stale = await move(task, "b", { version: "99" });
    expectStatus(stale, "refused");
    expect(stale.message).toContain("inzwischen geändert");
    expect(String(stale.version)).toBe(versionOf(task));
    expect(placesOf(task)).toBe("P-a");
  });

  it("stays where it is when somebody has changed it since", async () => {
    const task = addTask(`Geändert ${run}`);
    const answer = await move(task, "b");
    expectStatus(answer, "moved");
    const out = psqlSession(
      "postgres",
      `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.editor}', true);
UPDATE app.task SET title = 'Fremd ${run}' WHERE id = '${task}';
COMMIT;`,
    );
    expect(out).not.toContain("ERROR");
    const back = await send(task, "b", { undo: answer.undo! });
    expectStatus(back, "refused");
    expect(back.message).toContain("seitdem geändert");
    expect(back.message).toContain("bleibt sie in „P-b“");
    expect(placesOf(task)).toBe("P-b");
  });

  it("waits for new readers to be confirmed and for required fields", async () => {
    const task = addTask(`Pflicht ${run}`);
    const preview = await move(task, "c");
    expectStatus(preview, "preview");
    expect(preview.newReaders.map(({ name }) => name)).toEqual(["Konto late"]);
    expect(preview.losesAccess).toBe(false);
    const { seen } = preview;
    const asking = await move(task, "c", { seen });
    expectStatus(asking, "fill");
    expect(asking.fill.controls.map(({ label }) => label)).toEqual(["Aufwand"]);
    const name = asking.fill.controls[0]!.name;
    const empty = await move(task, "c", { seen, fill: name, [name]: "" });
    expectStatus(empty, "fill");
    expect(empty.message).toContain("Noch sind Felder leer.");
    expect(placesOf(task)).toBe("P-a");
    const answer = await move(task, "c", { seen, fill: name, [name]: "5" });
    expectStatus(answer, "moved");
    expect(placesOf(task)).toBe("P-c");
    const stored = read(
      `SELECT count(*) FROM app.field_value WHERE task_id = '${task}' AND definition_id = '${field}'`,
    );
    expect(stored).toBe("1");
  });

  it("names the subtasks that lack a required field", async () => {
    const task = addTask(`Ober ${run}`);
    const part = addTask(`Teil ${run}`);
    read(
      `INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES ('${part}', '${task}', '${ws.own}') RETURNING task_id`,
    );
    const preview = await move(task, "c");
    expectStatus(preview, "preview");
    expect(preview.subtasks).toBe(1);
    const answer = await move(task, "c", { seen: preview.seen });
    expectStatus(answer, "refused");
    expect(answer.message).toContain(`fehlen: „Teil ${run}“`);
    expect([task, part].map(placesOf)).toEqual(["P-a", "P-a"]);
    const along = await move(task, "b", { openTaskId: part });
    expectStatus(along, "moved");
    expect(along.message).toContain("1 Unteraufgabe kam mit.");
    expect(along.left).toBe(true);
    expect([task, part].map(placesOf)).toEqual(["P-b", "P-b"]);
  });

  it("ends an assignment that is not possible there, until it is taken back", async () => {
    const task = addTask(`Zuständig ${run}`, { into: "e", assignee: "helper" });
    const preview = await move(task, "b", { from: "e" });
    expectStatus(preview, "preview");
    expect(preview.losesAccess).toBe(true);
    expect(preview.releasesAssignee).toBe(true);
    const answer = await move(task, "b", { from: "e", seen: preview.seen });
    expectStatus(answer, "moved");
    expect(answer.message).toContain("wurde ausgetragen");
    expect(assigneeOf(task)).toBe("");
    const back = await send(task, "b", { undo: answer.undo! });
    expectStatus(back, "moved");
    expect(placesOf(task)).toBe("P-e");
    expect(assigneeOf(task)).toBe(ids.helper);
  });
});
