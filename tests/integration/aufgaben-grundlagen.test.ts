import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Tasks through the API. Everything is created and removed with SQL, so the stack stays free of
// test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages both projects
  "editor", // edits the first project
  "commenter", // comments in the first project
  "reader", // reads the first project
  "admin", // admin of the workspace with TOTP, no project membership
  "outsider", // admin with TOTP of another workspace, manages a project there
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const limited = createApiTokenValue(); // the manager, for the second project
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const label = { a: randomUUID(), b: randomUUID(), foreign: randomUUID() };
const inactive = { status: randomUUID(), type: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Task = { id: string; version: number; [key: string]: unknown };
type Who = Name | { token: string };
const tokenOf = (who: Who) =>
  typeof who === "string" ? tokens[who].token : who.token;
const tasksOf = (project: string = projects[0]) =>
  `/api/v1/projects/${project}/tasks`;
const taskUrl = (id: string) => `/api/v1/tasks/${id}`;

const get = (url: string, who: Who = "editor") =>
  fetch(new URL(url, baseUrl), {
    headers: { Authorization: `Bearer ${tokenOf(who)}` },
  });
const send = (
  method: "POST" | "PATCH",
  url: string,
  body: object,
  who: Who = "editor",
  key: string = randomUUID(),
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokenOf(who)}`,
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });
async function ok<T = Task>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}
const create = async (body: object, project?: string, who: Who = "editor") =>
  ok(await send("POST", tasksOf(project), body, who), 201);
const change = async (task: Task, body: object, who: Who = "editor") =>
  ok(
    await send(
      "PATCH",
      taskUrl(task.id),
      { version: task.version, ...body },
      who,
    ),
  );
type Page = { data: Task[]; nextCursor: string | null };
const list = async (query = "", who: Who = "editor", project?: string) =>
  ok<Page>(await get(`${tasksOf(project)}?${query}`, who));
const titles = (page: Page) => page.data.map(({ title }) => title);
/** Every task of the workspace, to show that a refusal changed nothing. */
const state = () =>
  psql(
    "postgres",
    `SELECT ${["task", "task_project", "task_label"]
      .map(
        (table) =>
          `(SELECT coalesce(string_agg(t::text, ';' ORDER BY t::text), '') FROM app.${table} t WHERE workspace_id = '${ws.own}')`,
      )
      .join(" || ")}`,
  );
const catalogId = (table: string, name: string) =>
  psql(
    "postgres",
    `SELECT id FROM app.${table} WHERE workspace_id = '${ws.own}' AND name = '${name}'`,
  );
const status: Record<"open" | "working" | "done", string> = {
  open: "",
  working: "",
  done: "",
};
let bug = "";

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-aufgaben-${run}@qatlas-one.test', true, ${n === "admin" || n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ('x', 'x', '${ids.admin}', true), ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Aufgaben 1 ${run}'), ('${ws.other}', 'Aufgaben 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "editor", "member"),
    member(ws.own, "commenter", "guest"),
    member(ws.own, "reader", "guest"),
    member(ws.own, "admin", "admin"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'A'), ('${projects[1]}', '${ws.own}', 'B'), ('${foreignProject}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(projects[0], ws.own, "manager", "project_manager"),
    projectMember(projects[1], ws.own, "manager", "project_manager"),
    projectMember(projects[0], ws.own, "editor", "project_editor"),
    projectMember(projects[0], ws.own, "commenter", "project_commenter"),
    projectMember(projects[0], ws.own, "reader", "project_viewer"),
    projectMember(foreignProject, ws.other, "outsider", "project_manager"),
  ].join(",")};
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${label.a}', '${ws.own}', 'A', 1, 'red'), ('${label.b}', '${ws.own}', 'B', 2, 'blue'),
  ('${label.foreign}', '${ws.other}', 'C', 1, 'red');
INSERT INTO app.task_status (id, workspace_id, name, position, category, active) VALUES
  ('${inactive.status}', '${ws.own}', 'Alt', 0, 'open', false);
INSERT INTO app.task_type (id, workspace_id, name, position, active) VALUES
  ('${inactive.type}', '${ws.own}', 'Alt', 9, false);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'aufgaben ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.manager}', 'p ${run}', '${limited.hash}', 'p', '{}', '{${projects[1]}}');`,
  );
  expect(out).not.toContain("ERROR");
  status.open = catalogId("task_status", "Offen");
  status.working = catalogId("task_status", "In Arbeit");
  status.done = catalogId("task_status", "Erledigt");
  bug = catalogId("task_type", "Fehler");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.task WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("create, read and change", () => {
  it("fills in what is not given", async () => {
    const task = await create({ title: "  Ein \n Titel " });
    const tokenId = psql(
      "postgres",
      `SELECT id FROM app.api_token WHERE token_hash = '${tokens.editor.hash}'`,
    );
    expect(task).toEqual({
      id: task.id,
      shortId: expect.stringMatching(/^A\d+-\d+$/),
      title: "Ein Titel",
      description: "",
      descriptionRevision: 0,
      status: status.open, // not the inactive one, which comes first
      statusCategory: "open",
      type: null,
      priority: "none",
      milestone: false,
      labels: [],
      assignee: null,
      agent: null,
      planned: null,
      deadline: null,
      customFields: {},
      blocked: false,
      blockedBy: [],
      blocks: [],
      hiddenDependencies: { blockedBy: 0, blocks: 0 },
      parent: null,
      hiddenParent: false,
      subtasks: [],
      hiddenSubtasks: 0,
      openSubtasks: 0,
      projects: [{ id: projects[0], name: "A" }],
      hiddenProjects: 0,
      incomplete: false,
      missingFields: [],
      claim: null,
      attachments: [],
      version: 1,
      updatedOn: (task.updatedAt as string).slice(0, 10),
      createdOn: (task.createdAt as string).slice(0, 10),
      createdBy: ids.editor,
      createdByToken: tokenId,
      createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
      updatedAt: expect.stringMatching(/^\d{4}-.*Z$/),
    });
    expect(await ok(await get(taskUrl(task.id)))).toEqual(task);
  });

  it("changes every part, and only what is sent", async () => {
    const task = await create({ title: "Alles" });
    const content = {
      title: "Alles neu",
      description: "# Auftrag\n\n*Text* mit 'Anführung'",
      status: status.working,
      type: bug,
      priority: "urgent",
      labels: [label.b, label.a],
      assignee: ids.manager,
      planned: { date: "2027-01-31" },
      deadline: { at: "2027-02-01T09:30:00+01:00", timeZone: "Europe/Berlin" },
    };
    const changed = await change(task, content);
    expect(changed).toMatchObject({
      ...content,
      labels: [label.a, label.b], // in the order of the catalog
      // All day and with a time stay apart.
      planned: { date: "2027-01-31" },
      deadline: { at: "2027-02-01T08:30:00.000Z", timeZone: "Europe/Berlin" },
      version: 2,
    });
    const switched = await change(changed, {
      planned: { at: "2027-01-31T00:00:00Z", timeZone: "UTC" },
      deadline: { date: "2027-02-01" },
    });
    expect(switched).toEqual({
      ...changed,
      planned: { at: "2027-01-31T00:00:00.000Z", timeZone: "UTC" },
      deadline: { date: "2027-02-01" },
      version: 3,
      updatedAt: switched.updatedAt,
    });
    const cleared = await change(switched, {
      type: null,
      assignee: null,
      labels: [],
      planned: null,
      deadline: null,
    });
    expect(cleared).toMatchObject({
      title: "Alles neu",
      type: null,
      assignee: null,
      labels: [],
      planned: null,
      deadline: null,
      version: 4,
    });
  });

  it("counts a change of labels alone, and no change not at all", async () => {
    const task = await create({ title: "Etiketten", labels: [label.a] });
    const changed = await change(task, { labels: [label.a, label.b] });
    expect(changed.version).toBe(2);
    const same = await change(changed, {
      title: "Etiketten",
      labels: [label.b, label.a, label.a],
      status: status.open,
      deadline: null,
    });
    expect(same).toEqual(changed);
  });

  it("refuses what is not valid, naming the field", async () => {
    const task = await create({ title: "Bleibt" });
    const before = state();
    for (const [field, value] of [
      ["title", " "],
      ["title", "x".repeat(501)],
      ["title", "a\u0000b"],
      ["description", "x".repeat(100_001)],
      ["priority", "highest"],
      ["status", inactive.status],
      ["status", randomUUID()],
      ["type", inactive.type],
      ["labels", [label.a, label.foreign]],
      ["assignee", ids.reader],
      ["assignee", ids.commenter],
      ["assignee", ids.admin],
      ["assignee", ids.outsider],
      ["deadline", { date: "2027-02-29" }],
      ["deadline", { at: "2027-02-01T09:30:00", timeZone: "Europe/Berlin" }],
      ["deadline", { at: "2027-02-01T09:30:00Z", timeZone: "Berlin" }],
      ["deadline", { at: "2027-02-01T09:30:00Z" }],
    ] as const) {
      for (const response of [
        await send("POST", tasksOf(), { title: "Neu", [field]: value }),
        await send("PATCH", taskUrl(task.id), { version: 1, [field]: value }),
      ]) {
        const error = await refusal(response, 400, "invalid_request");
        expect(error.field, JSON.stringify(value)?.slice(0, 80)).toBe(field);
      }
    }
    expect(state()).toBe(before);
  }, 30_000);

  it("keeps an entry that became inactive, but does not offer it", async () => {
    const own = randomUUID();
    psql(
      "postgres",
      `INSERT INTO app.task_status (id, workspace_id, name, position, category) VALUES ('${own}', '${ws.own}', 'Kurz', 7, 'open')`,
    );
    const task = await create({ title: "Alter Status", status: own });
    psql(
      "postgres",
      `UPDATE app.task_status SET active = false WHERE id = '${own}'`,
    );
    const kept = await change(task, { status: own, priority: "low" });
    expect(kept).toMatchObject({ status: own, priority: "low", version: 2 });
    const left = await change(kept, { status: status.done });
    await refusal(
      await send("PATCH", taskUrl(task.id), {
        version: left.version,
        status: own,
      }),
      400,
      "invalid_request",
    );
  });

  it("repeats with the same key and refuses an outdated version", async () => {
    const key = randomUUID();
    const body = { title: "Einmal" };
    const first = await ok(
      await send("POST", tasksOf(), body, "editor", key),
      201,
    );
    const second = await ok(
      await send("POST", tasksOf(), body, "editor", key),
      201,
    );
    expect(second).toEqual(first);
    const changed = await change(first, { priority: "high" });
    const before = state();
    const error = await refusal(
      await send("PATCH", taskUrl(first.id), { version: 1, title: "Still" }),
      409,
      "version_conflict",
    );
    expect(error.currentVersion).toBe(changed.version);
    expect(state()).toBe(before);
    await refusal(
      await send("PATCH", taskUrl(first.id), { title: "Ohne" }),
      400,
      "invalid_request",
    );
  });

  it("records every change for the members of the project", async () => {
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const start = async (who: Who) =>
      (await ok<Page>(await get(changes, who))).nextCursor;
    const cursors = {
      reader: await start("reader"),
      admin: await start("admin"),
    };
    const task = await create({ title: "Delta" });
    const changed = await change(task, { labels: [label.a] });
    await change(changed, { labels: [label.a] }); // changes nothing
    const since = async (who: "reader" | "admin") =>
      (await ok<Page>(await get(`${changes}?after=${cursors[who]}`, who))).data;
    const entry = { type: "task", id: task.id, projectId: projects[0] };
    expect(await since("reader")).toEqual([
      { ...entry, kind: "upsert", version: 1 },
      { ...entry, kind: "upsert", version: 2 },
    ]);
    expect(await since("admin")).toEqual([]);
  });
});

describe("rights", () => {
  let task: Task;
  let second: Task;
  beforeAll(async () => {
    task = await create({ title: "Rechte", description: "Auftrag" });
    second = await create({ title: "Zweites" }, projects[1], "manager");
  });

  it("a reader and a commenter read, but change nothing", async () => {
    const before = state();
    for (const who of ["reader", "commenter"] as const) {
      const seen = await ok(await get(taskUrl(task.id), who));
      // Who worked when stays with those who may edit.
      expect(seen).toEqual({
        ...task,
        createdBy: null,
        createdByToken: null,
        createdAt: null,
        updatedAt: null,
      });
      expect(titles(await list("limit=100", who))).toContain("Rechte");
      await refusal(
        await send("POST", tasksOf(), { title: "X" }, who),
        403,
        "forbidden",
      );
      await refusal(
        await send("PATCH", taskUrl(task.id), { version: 1, title: "X" }, who),
        403,
        "forbidden",
      );
    }
    expect(state()).toBe(before);
  });

  it("without the project it does not exist", async () => {
    const before = state();
    for (const who of ["admin", "outsider", limited] as const) {
      await refusal(await get(taskUrl(task.id), who), 404, "not_found");
      await refusal(await get(tasksOf(), who), 404, "not_found");
      await refusal(
        await send("POST", tasksOf(), { title: "X" }, who),
        404,
        "not_found",
      );
      await refusal(
        await send("PATCH", taskUrl(task.id), { version: 1, title: "X" }, who),
        404,
        "not_found",
      );
    }
    await refusal(await get(taskUrl(second.id)), 404, "not_found");
    expect((await ok(await get(taskUrl(second.id), limited))).title).toBe(
      "Zweites",
    );
    expect(state()).toBe(before);
  });

  it("holds in the database as well", () => {
    const before = state();
    const as = (n: Name, sql: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true);
${sql}
COMMIT;`,
      );
    const count =
      "SELECT 'sees ' || (SELECT count(*) FROM task) + (SELECT count(*) FROM task_project) + (SELECT count(*) FROM task_label);";
    for (const n of ["admin", "outsider"] as const) {
      expect(as(n, count), n).toContain("sees 0");
    }
    const id = randomUUID();
    const assign = (taskId: string, project: string, workspace = ws.own) =>
      `INSERT INTO task_project (task_id, project_id, workspace_id) VALUES ('${taskId}', '${project}', '${workspace}');`;
    const insert = (by: Name) =>
      `INSERT INTO task (id, workspace_id, title, status_id, created_by) VALUES ('${id}', '${ws.own}', 'X', '${status.open}', '${ids[by]}');`;
    for (const n of ["reader", "commenter", "admin", "outsider"] as const) {
      expect(as(n, assign(id, projects[0])), n).toContain("row-level security");
      expect(as(n, insert(n)), n).toContain("row-level security");
      as(
        n,
        "UPDATE task SET title = 'Hacked'; DELETE FROM task_label; DELETE FROM task;",
      );
    }
    // No task without a project, none in the name of somebody else.
    expect(as("editor", insert("editor"))).toContain("row-level security");
    expect(as("editor", assign(id, projects[0]) + insert("manager"))).toContain(
      "row-level security",
    );
    // Nobody pulls an existing task into a project of their own.
    expect(as("outsider", assign(task.id, foreignProject, ws.other))).toContain(
      "row-level security",
    );
    expect(as("editor", assign(second.id, projects[0]))).toContain(
      "row-level security",
    );
    // Assignment and status stay inside the workspace.
    expect(as("editor", assign(id, projects[0], ws.other))).toContain(
      "foreign key",
    );
    expect(state()).toBe(before);
  });
});

describe("list", () => {
  const made: Record<string, Task> = {};
  const query = (text: string, who: Who = "manager") =>
    list(`fields=id,title&${text}`, who, projects[1]);
  beforeAll(async () => {
    for (const body of [
      { title: "eins", priority: "low", deadline: { date: "2027-03-02" } },
      {
        title: "zwei",
        priority: "urgent",
        labels: [label.a],
        deadline: { at: "2027-03-02T10:00:00Z", timeZone: "UTC" },
      },
      { title: "drei", status: status.done, type: bug, priority: "low" },
      {
        title: "vier",
        status: status.working,
        assignee: ids.manager,
        labels: [label.a, label.b],
        deadline: { date: "2027-03-01" },
      },
    ]) {
      made[body.title] = await create(body, projects[1], "manager");
    }
    // The only task the rights above left here.
    psqlSession(
      "postgres",
      `DELETE FROM app.task t USING app.task_project p
        WHERE p.task_id = t.id AND p.project_id = '${projects[1]}' AND t.title = 'Zweites';`,
    );
  });

  it("carries core fields, or those asked for", async () => {
    const core = await list("limit=1", "manager", projects[1]);
    expect(core.data).toEqual([
      {
        id: made.eins!.id,
        shortId: made.eins!.shortId,
        title: "eins",
        status: status.open,
        version: 1,
      },
    ]);
    const all = await list(
      `fields=${Object.keys(made.zwei!).join(",")}&label=${label.a}&priority=`,
      "manager",
      projects[1],
    ).catch(() => null);
    expect(all).toBeNull(); // unknown parameters are refused
    const more = await list(
      `fields=${Object.keys(made.zwei!).join(",")}&status=${status.open}&label=${label.a}`,
      "manager",
      projects[1],
    );
    expect(more.data).toEqual([made.zwei]);
    await refusal(
      await get(`${tasksOf(projects[1])}?fields=secret`, "manager"),
      400,
      "invalid_request",
    );
    const toon = await get(`${tasksOf(projects[1])}?format=toon`, "manager");
    expect(await toon.text()).toContain(
      "data[4]{id,shortId,title,status,version}:",
    );
  });

  it("filters", async () => {
    for (const [filter, expected] of [
      [`status=${status.done}`, ["drei"]],
      [`status=${status.done},${status.working}`, ["drei", "vier"]],
      ["statusCategory=open", ["eins", "zwei", "vier"]],
      ["statusCategory=done,discarded", ["drei"]],
      [`type=${bug}`, ["drei"]],
      [`label=${label.a}`, ["zwei", "vier"]],
      [`label=${label.b}`, ["vier"]],
      [`assignee=${ids.manager}`, ["vier"]],
      [`label=${label.a}&status=${status.open}`, ["zwei"]],
      [`assignee=${randomUUID()}`, []],
    ] as const) {
      expect(titles(await query(filter)), filter).toEqual(expected);
    }
    for (const bad of ["status=x", "statusCategory=closed", "sort=title"]) {
      await refusal(
        await get(`${tasksOf(projects[1])}?${bad}`, "manager"),
        400,
        "invalid_request",
      );
    }
  });

  it("sorts, also across pages", async () => {
    await change(made.eins!, { description: "zuletzt" }, "manager");
    for (const [sort, asc, descLast] of [
      ["createdAt", ["eins", "zwei", "drei", "vier"], null],
      ["updatedAt", ["zwei", "drei", "vier", "eins"], null],
      // An all-day deadline counts to the end of its day, none comes last either way.
      ["deadline", ["vier", "zwei", "eins", "drei"], "drei"],
    ] as const) {
      for (const order of ["asc", "desc"] as const) {
        const expected = descLast
          ? order === "asc"
            ? asc
            : [...asc.filter((t) => t !== descLast).reverse(), descLast]
          : order === "asc"
            ? asc
            : [...asc].reverse();
        const seen: unknown[] = [];
        let cursor = "";
        do {
          const page = await query(
            `limit=1&sort=${sort}&order=${order}${cursor && `&cursor=${cursor}`}`,
          );
          seen.push(...titles(page));
          cursor = page.nextCursor ?? "";
        } while (cursor);
        expect(seen, `${sort} ${order}`).toEqual(expected);
      }
    }
    const byPriority = titles(await query("sort=priority&order=desc"));
    expect(byPriority[0]).toBe("zwei");
    expect(byPriority.slice(1, 3).sort()).toEqual(["drei", "eins"]);
    expect(byPriority[3]).toBe("vier");
  }, 30_000);

  it("a cursor fits its order only and tells a reader no time", async () => {
    const { nextCursor } = await query("limit=1&sort=priority");
    await refusal(
      await get(
        `${tasksOf(projects[1])}?sort=deadline&cursor=${nextCursor}`,
        "manager",
      ),
      400,
      "invalid_request",
    );
    const keyOf = async (sort: string, who: Who) => {
      const page = await list(`limit=1&sort=${sort}`, who);
      return JSON.parse(
        Buffer.from(page.nextCursor!, "base64url").toString("utf8"),
      ).key as string | null;
    };
    expect(await keyOf("createdAt", "reader")).toBeNull();
    const day = Math.floor(Date.now() / 86_400_000);
    expect(
      Math.abs(Number(await keyOf("updatedAt", "reader")) - day),
    ).toBeLessThanOrEqual(1);
  });
});
