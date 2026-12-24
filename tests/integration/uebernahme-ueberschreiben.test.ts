import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  killWorker,
  psql,
  psqlSession,
  startWorker,
  waitFor,
} from "./stack";

// Repeating imports of tasks: overwriting what was chosen, and the comparison with the source at the
// end. Accounts, workspaces and projects are created and removed with SQL, so the stack stays free
// of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the project, imports
  "colleague", // manages the project
  "editor", // edits the project, imports
  "reader", // reads the project
  "owner", // owner of the workspace without a project membership
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const hiddenProject = randomUUID();
const foreignProject = randomUUID();
const hiddenTitle = `Verborgen ${run}`;
const catalog = {
  open: randomUUID(),
  done: randomUUID(),
  bug: randomUUID(),
  web: randomUUID(),
  app: randomUUID(),
  effort: randomUUID(), // number
  required: randomUUID(), // text, required
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const session = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out).not.toContain("ERROR");
};

const send = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  who: Name = "manager",
  body?: object,
  version?: number,
) =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
    },
    body: body && JSON.stringify(body),
  });
async function ok<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error as { field?: string; next: string; message: string };
}

type Both = { source: number; buketz: number };
type Import = {
  id: string;
  status: string;
  version: number;
  summary: Record<string, number> | null;
  execution: Record<string, number> | null;
  reconciliation: {
    tasks: Both & { different: number; missing: number; trashed: number };
    subtasks: Both;
    dependencies: Both;
    fieldValues: Both;
    comments: Both & { deleted: number };
    unmapped: number;
    absentTasks: { tasks: number; trashed: number };
  } | null;
};
type Item = {
  id: string;
  result: string | null;
  taskId: string | null;
  problems: { code: string; field: string | null; references: string[] }[];
};
type Reconciled = {
  id: string;
  outcome: string;
  taskId: string | null;
  changes: { field: string; oldValue: unknown; newValue: unknown }[];
  unmapped: { field: string; value: unknown; reason: string }[];
  missingReferences: { field: string; references: string[] }[];
  missingComments: string[];
};
type Page<T> = { data: T[]; nextCursor: string | null };
type Task = Record<string, unknown> & {
  id: string;
  title: string;
  version: number;
  parent: { id: string } | null;
  hiddenParent: boolean;
  blockedBy: { id: string }[];
};
type Ref = { id: string; version: number };

const read = async (id: string, who?: Name) =>
  ok<Import>(await send("GET", `/imports/${id}`, who));
const settled = (id: string, status: string) =>
  waitFor(
    async () =>
      sql(`SELECT status FROM app.task_import WHERE id = '${id}'`) !== status,
    Boolean,
    90_000,
    200,
  );
/** Uploads the tasks and waits for their preview. */
async function prepare(source: string, tasks: object[], who?: Name) {
  const created = await ok<Ref>(
    await send("POST", `/projects/${project}/imports`, who, {
      formatVersion: 1,
      source,
      tasks,
    }),
    201,
  );
  await ok(
    await send(
      "POST",
      `/imports/${created.id}/preview`,
      who,
      undefined,
      created.version,
    ),
  );
  await settled(created.id, "previewing");
  const previewed = await read(created.id, who);
  expect(previewed).toMatchObject({
    status: "previewed",
    reconciliation: null,
  });
  return previewed;
}
const request = (of: Ref, overwrite?: "different" | string[], who?: Name) =>
  send(
    "POST",
    `/imports/${of.id}/execution`,
    who,
    overwrite && { overwrite },
    of.version,
  );
async function finished(of: { id: string }, who?: Name) {
  await settled(of.id, "executing");
  const state = await read(of.id, who);
  expect(state).toMatchObject({
    status: "executed",
    execution: { remaining: 0 },
  });
  return state;
}
/** Executes a preview and waits until the worker is done with it. */
async function execute(
  of: Ref,
  overwrite?: "different" | string[],
  who?: Name,
) {
  await ok(await request(of, overwrite, who));
  return finished(of, who);
}
const importTasks = async (
  source: string,
  tasks: object[],
  overwrite?: "different" | string[],
) => execute(await prepare(source, tasks), overwrite);
const itemsOf = async (id: string, who?: Name) =>
  (
    await ok<Page<Item>>(
      await send("GET", `/imports/${id}/execution?limit=100`, who),
    )
  ).data;
/** What became of each task, with its problems in short. */
const resultsOf = async (id: string, who?: Name) =>
  Object.fromEntries(
    (await itemsOf(id, who)).map(({ id, result, problems }) => [
      id,
      [
        result,
        ...problems.map(({ code, field, references }) =>
          [code, field ?? "-", ...references].join(" "),
        ),
      ],
    ]),
  );
const reconciled = async (id: string, query = "") =>
  (
    await ok<Page<Reconciled>>(
      await send(
        "GET",
        `/imports/${id}/reconciliation?limit=100&fields=id,outcome,taskId,changes,unmapped,missingReferences,missingComments${query}`,
      ),
    )
  ).data;
const taskOf = (source: string, id: string) =>
  sql(
    `SELECT task_id FROM app.task_origin
      WHERE project_id = '${project}' AND source = '${source}' AND kind = 'task' AND origin_id = '${id}'`,
  );
const getTask = async (id: string) =>
  ok<Task>(await send("GET", `/tasks/${id}`));
const historyOf = (id: string) =>
  sql(
    `SELECT string_agg(field, ',' ORDER BY seq) FROM app.task_history WHERE task_id = '${id}'`,
  ).split(",");
const change = async (id: string, body: object, who: Name = "editor") =>
  ok(
    await send("PATCH", `/tasks/${id}`, who, body, (await getTask(id)).version),
  );
const comment = (id: string) => ({
  id,
  author: "Mia",
  createdAt: "2020-01-02T10:00:00.000Z",
  body: `Text ${id}`,
});
/** Everything that belongs to the tasks of the workspace, and the changes told about them. */
const written = () =>
  [
    "task",
    "task_project",
    "task_label",
    "task_parent",
    "task_dependency",
    "task_comment",
    "task_history",
    "task_origin",
    "field_value",
    "change",
  ]
    .map((table) =>
      sql(
        `SELECT md5(COALESCE(string_agg(x::text, ',' ORDER BY x::text), '')) FROM app.${table} x WHERE workspace_id = '${ws.own}'`,
      ),
    )
    .join(" ");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const setRole = (who: Name, key: string) =>
  sql(
    `UPDATE app.place_member SET role_id = ${role(key)} WHERE place_id = '${project}' AND user_id = '${ids[who]}'`,
  );
/** Adds the job that a request for the execution adds. */
const addJob = (of: Ref) =>
  sql(
    `INSERT INTO app.job (type, payload) VALUES ('imports.execute', '${JSON.stringify(
      {
        actor: { accountId: ids.manager, tokenId: tokens.manager.id },
        importId: of.id,
        version: of.version,
      },
    )}')`,
  );
/** Lets the import be executed from the given state of its items on, without a job yet. */
function rewind(of: Ref, changes: string): Ref {
  session(`BEGIN;
UPDATE app.task_import SET status = 'executing', expires_at = now() + interval '1 day' WHERE id = '${of.id}';
${changes}
COMMIT;`);
  return { id: of.id, version: of.version + 1 };
}

beforeAll(() => {
  const member = (workspace: string, n: Name, key = "member") =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  session(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-overwrite-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Overwrite 1 ${run}'), ('${ws.other}', 'Overwrite 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "colleague", "editor", "reader"] as const).map((n) =>
      member(ws.own, n),
    ),
    member(ws.own, "owner", "owner"),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'P'), ('${hiddenProject}', '${ws.own}', '${hiddenTitle}'), ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(project, ws.own, "manager", "project_manager"),
    projectMember(project, ws.own, "colleague", "project_manager"),
    projectMember(project, ws.own, "editor", "project_editor"),
    projectMember(project, ws.own, "reader", "project_viewer"),
    projectMember(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only) VALUES
  ${names
    .map(
      (n) =>
        `('${tokens[n].id}', '${ids[n]}', 'overwrite ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', false)`,
    )
    .join(",")};
INSERT INTO app.task_status (id, workspace_id, name, position, category) VALUES
  ('${catalog.open}', '${ws.own}', 'Liegt', 10, 'open'),
  ('${catalog.done}', '${ws.own}', 'Fertig', 11, 'done');
INSERT INTO app.task_type (id, workspace_id, name, position) VALUES ('${catalog.bug}', '${ws.own}', 'Panne', 10);
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${catalog.web}', '${ws.own}', 'Web', 1, 'red'), ('${catalog.app}', '${ws.own}', 'App', 2, 'red');
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ('${catalog.effort}', '${ws.own}', 'Aufwand', 'number'),
  ('${catalog.required}', '${ws.own}', 'Abnahme', 'text');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required) VALUES
  ('${ws.own}', '${project}', '${catalog.effort}', 'task', 1, false),
  ('${ws.own}', '${project}', '${catalog.required}', 'task', 2, true);`);
});
// More requests than a token may send in a minute.
beforeEach(() => {
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
      (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
  );
});
afterAll(() => {
  session(`DELETE FROM app.job WHERE type LIKE 'imports.%' AND payload->'actor'->>'accountId' IN (${userList});
DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`);
});

/** One task with everything the format knows, and what it is connected to. */
const full = {
  id: "a",
  title: "Alt",
  description: "Text",
  status: "Liegt",
  type: "Panne",
  priority: "high",
  milestone: true,
  labels: ["Web"],
  assignee: "colleague",
  planned: { date: "2026-01-02" },
  deadline: { at: "2026-01-03T10:00:00.000Z", timeZone: "Europe/Berlin" },
  parent: "p1",
  blockedBy: ["b1", "b2"],
  customFields: [
    { name: "Aufwand", value: 0 },
    { name: "Abnahme", value: "ja" },
  ],
  comments: [comment("c1"), comment("c2")],
};
const around = [
  { id: "p1", title: "P1" },
  { id: "p2", title: "P2" },
  { id: "b1", title: "B1" },
  { id: "b2", title: "B2" },
  { id: "b3", title: "B3", parent: "p2" },
];
/** The same task after a lot has happened in the source. */
const changed = {
  id: "a",
  title: "Neu",
  description: "",
  status: "Fertig",
  type: null,
  priority: "none",
  milestone: false,
  labels: ["App"],
  assignee: null,
  planned: null,
  deadline: { date: "2026-02-03" },
  parent: "p2",
  blockedBy: ["b2", "b3"],
  customFields: [{ name: "Aufwand", value: null }],
  comments: [comment("c1"), comment("c2"), comment("c3")],
};
describe("importing again", () => {
  const source = "wieder";
  const first = [full, ...around];
  const complete = {
    tasks: { source: 6, buketz: 6, different: 0, missing: 0, trashed: 0 },
    subtasks: { source: 2, buketz: 2 },
    dependencies: { source: 2, buketz: 2 },
    fieldValues: { source: 2, buketz: 2 },
    comments: { source: 2, buketz: 2, deleted: 0 },
    unmapped: 0,
    absentTasks: { tasks: 0, trashed: 0 },
  };

  it("proves with the tasks themselves that everything has arrived", async () => {
    const state = await importTasks(source, first);
    expect(state.reconciliation).toEqual(complete);
    const table = (name: string) =>
      Number(
        sql(
          `SELECT count(*) FROM app.${name} x JOIN app.task_origin o ON o.task_id = x.task_id AND o.kind = 'task' WHERE o.source = '${source}' AND o.project_id = '${project}'`,
        ),
      );
    expect(
      ["task_parent", "task_dependency", "field_value", "task_comment"].map(
        table,
      ),
    ).toEqual([2, 2, 2, 2]);
    const items = await reconciled(state.id);
    expect(items).toHaveLength(6);
    expect(items[0]).toEqual({
      id: "a",
      outcome: "complete",
      taskId: taskOf(source, "a"),
      changes: [],
      unmapped: [],
      missingReferences: [],
      missingComments: [],
    });
  });

  it("changes nothing with the same data, whatever is chosen", async () => {
    const before = written();
    const again = await prepare(source, first);
    expect(again.summary).toMatchObject({ same: 6, different: 0 });
    const state = await execute(again, "different");
    expect(state.execution).toMatchObject({ unchanged: 6, overwritten: 0 });
    expect(state.reconciliation).toEqual(complete);
    expect(written()).toBe(before);
  });

  it("changes nothing of a changed source that nobody chose", async () => {
    const before = written();
    const changes = [
      { ...changed, comments: full.comments },
      ...around.map((task) => ({ ...task, title: `${task.title} neu` })),
    ];
    const state = await importTasks(source, changes);
    expect(state.execution).toMatchObject({
      unchanged: 6,
      overwritten: 0,
      problems: 0,
    });
    expect(written()).toBe(before);
    // The comparison tells what is still different.
    expect(state.reconciliation).toMatchObject({
      tasks: { source: 6, buketz: 6, different: 6 },
      fieldValues: { source: 0, buketz: 1 },
    });
    const [a, p1] = await reconciled(state.id, "&outcome=different");
    expect(a!.changes.map(({ field }) => field).sort()).toEqual(
      [
        "title",
        "description",
        "status",
        "type",
        "priority",
        "milestone",
        "labels",
        "assignee",
        "planned",
        "deadline",
        "parent",
        "blockedBy",
        `customFields.${catalog.effort}`,
      ].sort(),
    );
    expect(p1!.changes).toEqual([
      { field: "title", oldValue: "P1", newValue: "P1 neu" },
    ]);
    expect(await reconciled(state.id, "&outcome=complete")).toEqual([]);
  });
});

describe("overwriting", () => {
  it("gives the chosen tasks what the preview showed and leaves the others", async () => {
    const source = "auswahl";
    await importTasks(source, [full, ...around]);
    const [a, p1, p2, b1, b2, b3] = ["a", "p1", "p2", "b1", "b2", "b3"].map(
      (id) => taskOf(source, id),
    );
    // A further project, and a dependency there. The importer sees neither.
    const hidden = randomUUID();
    session(`WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${hidden}', '${hiddenProject}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', '${hiddenTitle}', '${catalog.open}' FROM assigned;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${a}', '${hiddenProject}', '${ws.own}');
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id) VALUES ('${a}', '${hidden}', '${ws.own}');`);
    const others = await Promise.all(
      [p1, p2, b1, b2, b3].map((t) => getTask(t!)),
    );
    const historyBefore = historyOf(a!);

    const own = await prepare(source, [
      changed,
      ...around.map((task) => ({ ...task, title: `${task.title} neu` })),
    ]);
    const state = await execute(own, ["a"]);
    expect(state.execution).toEqual({
      remaining: 0,
      created: 0,
      unchanged: 5,
      overwritten: 1,
      trashed: 0,
      rejected: 0,
      newComments: 1,
      problems: 0,
    });
    const task = await getTask(a!);
    expect(task).toMatchObject({
      title: "Neu",
      description: "",
      status: catalog.done,
      type: null,
      priority: "none",
      milestone: false,
      labels: [catalog.app],
      assignee: null,
      planned: null,
      deadline: { date: "2026-02-03" },
      parent: { id: p2 },
      // The upload does not name the other field.
      customFields: { [catalog.required]: "ja" },
      hiddenProjects: 1,
      hiddenDependencies: { blockedBy: 1 },
    });
    expect(task.blockedBy.map(({ id }) => id).sort()).toEqual([b2, b3].sort());
    expect(
      sql(
        `SELECT count(*) FROM app.task_dependency WHERE task_id = '${a}' AND blocker_id = '${hidden}'`,
      ),
    ).toBe("1");
    expect(historyOf(a!).slice(historyBefore.length).sort()).toEqual(
      [
        "title",
        "description",
        "status",
        "type",
        "priority",
        "milestone",
        "labels",
        "assignee",
        "planned",
        "deadline",
        `customFields.${catalog.effort}`,
        "blockedBy", // b1 gone
        "parent", // p1 gone
        "parent",
        "blockedBy", // b3 added
      ].sort(),
    );
    // What they carry about others may name the new title or hierarchy, their own values stay.
    for (const [index, id] of [p1, p2, b1, b2, b3].entries()) {
      expect(await getTask(id!)).toMatchObject({
        title: others[index]!.title,
        version: others[index]!.version,
      });
    }

    const items = await reconciled(state.id);
    expect(items.map(({ outcome }) => outcome)).toEqual([
      "complete",
      ...around.map(() => "different"),
    ]);
    expect(state.reconciliation).toMatchObject({
      subtasks: { source: 2, buketz: 2 },
      dependencies: { source: 2, buketz: 2 },
      fieldValues: { source: 0, buketz: 0 },
      comments: { source: 3, buketz: 3, deleted: 0 },
    });
    const raw = JSON.stringify([state, items, await itemsOf(own.id)]);
    for (const secret of [hidden, hiddenTitle, hiddenProject]) {
      expect(raw).not.toContain(secret);
    }
    // Now they agree, so that nothing is left to choose.
    const last = await prepare(source, [changed]);
    expect(last.summary).toMatchObject({ same: 1 });
  });

  it("turns hierarchy and dependencies round without a cycle on the way", async () => {
    const source = "umgedreht";
    const chain = (order: string[]) =>
      order.map((id, index) => ({
        id,
        title: id,
        parent: order[index - 1] ?? null,
        blockedBy: index > 0 ? [order[index - 1]] : [],
      }));
    await importTasks(source, chain(["1", "2", "3", "4"]));
    // One that is new comes in between.
    const turned = chain(["4", "3", "neu", "2", "1"]).reverse();
    const own = await prepare(source, turned);
    expect(own.summary).toMatchObject({ different: 4, new: 1, invalid: 0 });
    const state = await execute(own, "different");
    expect(state.execution).toMatchObject({
      created: 1,
      overwritten: 4,
      problems: 0,
    });
    expect(state.reconciliation).toMatchObject({
      tasks: { source: 5, buketz: 5, different: 0 },
      subtasks: { source: 4, buketz: 4 },
      dependencies: { source: 4, buketz: 4 },
    });
    expect((await getTask(taskOf(source, "4"))).parent).toBeNull();
    expect((await getTask(taskOf(source, "1"))).parent?.id).toBe(
      taskOf(source, "2"),
    );
  });

  it("refuses what is a cycle with those that stay, and says so", async () => {
    const source = "kreis";
    await importTasks(source, [
      { id: "1", title: "1", parent: null, blockedBy: [] },
      { id: "2", title: "2", parent: "1", blockedBy: ["1"] },
    ]);
    const own = await prepare(source, [
      { id: "1", title: "1 neu", parent: "2", blockedBy: ["2"] },
      { id: "2", title: "2", parent: null, blockedBy: [] },
    ]);
    const state = await execute(own, ["1"]);
    expect(await resultsOf(own.id)).toEqual({
      1: ["overwritten", "cycle parent 2", "cycle blockedBy 2"],
      2: ["unchanged"],
    });
    expect(await getTask(taskOf(source, "1"))).toMatchObject({
      title: "1 neu",
      parent: null,
      blockedBy: [],
    });
    const [one] = await reconciled(own.id);
    expect(one!.changes.map(({ field }) => field)).toEqual([
      "parent",
      "blockedBy",
    ]);
    expect(state.reconciliation).toMatchObject({
      tasks: { different: 2 },
      subtasks: { source: 1, buketz: 1 },
    });
  });

  it("leaves a task that has changed since the preview", async () => {
    const source = "seither";
    const others = ["titel", "wartet", "nicht mehr", "weg", "gleich"];
    await importTasks(source, [
      { id: "x", title: "X" },
      ...others.map((id) => ({
        id,
        title: id,
        blockedBy: id === "nicht mehr" ? ["x"] : [],
      })),
    ]);
    const [x, title, waits, noMore, gone, same] = ["x", ...others].map((id) =>
      taskOf(source, id),
    );
    const own = await prepare(
      source,
      others.map((id) => ({
        id,
        title: `${id} neu`,
        parent: "x",
        comments: id === "titel" ? [comment(`${source} 1`)] : [],
      })),
    );
    await change(title!, { priority: "urgent" });
    // The version of a task does not tell about these two.
    const version = (await getTask(waits!)).version;
    await ok(await send("PUT", `/tasks/${waits}/blocked-by/${x}`, "editor"));
    await ok(
      await send("DELETE", `/tasks/${noMore}/blocked-by/${x}`, "editor"),
    );
    expect((await getTask(waits!)).version).toBe(version);
    await ok(
      await send(
        "DELETE",
        `/tasks/${gone}`,
        "editor",
        undefined,
        (await getTask(gone!)).version,
      ),
    );
    const before = await Promise.all(
      [title, waits, noMore].map((t) => getTask(t!)),
    );
    const state = await execute(own, "different");
    expect(await resultsOf(own.id)).toEqual({
      titel: ["unchanged", "conflict -"],
      wartet: ["unchanged", "conflict -"],
      "nicht mehr": ["unchanged", "conflict -"],
      weg: ["trashed"],
      gleich: ["overwritten"],
    });
    expect(
      await Promise.all([title, waits, noMore].map((t) => getTask(t!))),
    ).toEqual(before);
    expect(await getTask(same!)).toMatchObject({
      title: "gleich neu",
      parent: { id: x },
    });
    expect(sql(`SELECT title FROM app.task WHERE id = '${gone}'`)).toBe("weg");
    expect(state.reconciliation).toMatchObject({
      tasks: { source: 5, buketz: 4, different: 3, missing: 0, trashed: 1 },
      comments: { source: 1, buketz: 1 },
      absentTasks: { tasks: 1, trashed: 0 },
    });
  });

  it("writes nothing of a task whose values are refused", async () => {
    const source = "pflicht";
    await importTasks(source, [
      { id: "x", title: "X", status: "Liegt" },
      { id: "y", title: "Y", blockedBy: ["x"], status: "Liegt" },
    ]);
    const y = taskOf(source, "y");
    const before = [await getTask(y), historyOf(y)];
    const own = await prepare(source, [
      { id: "x", title: "X" },
      { id: "y", title: "Y neu", status: "Fertig", parent: "x", blockedBy: [] },
    ]);
    const state = await execute(own, ["y"]);
    expect((await resultsOf(own.id)).y).toEqual([
      "unchanged",
      `incomplete customFields.${catalog.required}`,
    ]);
    expect([await getTask(y), historyOf(y)]).toEqual(before);
    expect(state.execution).toMatchObject({ overwritten: 0, problems: 1 });
  });
});

describe("choosing", () => {
  it("only takes tasks that the preview shows as different", async () => {
    const source = "waehlen";
    await importTasks(source, [
      { id: "a", title: "A" },
      { id: "b", title: "B" },
    ]);
    const own = await prepare(source, [
      { id: "a", title: "A neu" },
      { id: "b", title: "B" },
      { id: "Neues", title: "C" },
    ]);
    const before = written();
    for (const [overwrite, index, message] of [
      [["a", "nirgends"], 1, "No task of the import"],
      [["b"], 0, "not different"],
      [["a", "a", "Neues"], 2, "not different"],
    ] as const) {
      const error = await refusal(
        await request(own, [...overwrite]),
        400,
        "invalid_request",
      );
      expect(error.field).toBe(`overwrite.${index}`);
      expect(error.message).toContain(message);
      expect(error.next).toContain("outcome=different");
      // The answer is stored.
      expect(JSON.stringify(error)).not.toMatch(/nirgends|Neues/);
    }
    for (const body of [
      { overwrite: [] },
      { overwrite: "all" },
      { all: true },
    ]) {
      await refusal(
        await send(
          "POST",
          `/imports/${own.id}/execution`,
          "manager",
          body,
          own.version,
        ),
        400,
        "invalid_request",
      );
    }
    expect(await read(own.id)).toMatchObject({
      status: "previewed",
      version: own.version,
    });
    expect(written()).toBe(before);
    // The version may be in the body too.
    await ok(
      await send("POST", `/imports/${own.id}/execution`, "manager", {
        version: own.version,
        overwrite: ["a", "a"],
      }),
    );
    expect((await finished(own)).execution).toMatchObject({
      created: 1,
      unchanged: 1,
      overwritten: 1,
    });
  });

  it("needs the permission to manage the project", async () => {
    const source = "bearbeiter";
    await importTasks(source, [{ id: "a", title: "A" }]);
    const tasks = [
      { id: "a", title: "A neu" },
      { id: "b", title: "B" },
    ];
    const own = await prepare(source, tasks, "editor");
    for (const overwrite of ["different" as const, ["a"], ["nirgends"]]) {
      const error = await refusal(
        await request(own, overwrite, "editor"),
        403,
        "forbidden",
      );
      expect(error.message).toContain("manage the project");
      expect(error.next).not.toBe("");
    }
    expect(await read(own.id, "editor")).toMatchObject({
      status: "previewed",
      version: own.version,
    });
    expect(
      sql(
        `SELECT count(*) FROM app.job WHERE type = 'imports.execute' AND payload->>'importId' = '${own.id}'`,
      ),
    ).toBe("0");
    // Nobody else learns that there is an import, whatever they manage.
    for (const who of [
      "manager",
      "colleague",
      "reader",
      "owner",
      "outsider",
    ] as const) {
      await refusal(await request(own, "different", who), 404, "not_found");
    }
    const state = await execute(own, undefined, "editor");
    expect(state.execution).toMatchObject({ created: 1, unchanged: 1 });
    expect((await getTask(taskOf(source, "a"))).title).toBe("A");
    for (const list of ["reconciliation", "absent-tasks"]) {
      for (const who of ["manager", "reader", "owner", "outsider"] as const) {
        await refusal(
          await send("GET", `/imports/${own.id}/${list}`, who),
          404,
          "not_found",
        );
      }
      await ok(await send("GET", `/imports/${own.id}/${list}`, "editor"));
    }
  });

  it("ends with the permission, before and while a task is overwritten", async () => {
    const source = "entzug";
    await importTasks(source, [
      { id: "x", title: "X" },
      { id: "a", title: "A" },
      { id: "b", title: "B" },
    ]);
    const [x, a, b] = ["x", "a", "b"].map((id) => taskOf(source, id));
    const own = await prepare(source, [
      { id: "a", title: "A neu", parent: "x", blockedBy: ["x"] },
      { id: "b", title: "B neu", parent: "x", blockedBy: ["x"] },
      { id: "c", title: "C", parent: "a" },
    ]);
    // a is where the worker was when the permission ended: its values are written.
    await change(a!, { title: "A neu" }, "manager");
    const stuck = rewind(
      own,
      `UPDATE app.task_import_item SET overwrite = true WHERE import_id = '${own.id}' AND number < 3;
UPDATE app.task_import_item SET step = 'links', executed = 'overwritten', task_version = task_version + 1
 WHERE import_id = '${own.id}' AND number = 1;`,
    );
    const before = await getTask(b!);
    setRole("manager", "project_editor");
    try {
      addJob(stuck);
      await finished(own);
    } finally {
      setRole("manager", "project_manager");
    }
    expect(await resultsOf(own.id)).toEqual({
      a: ["overwritten", "forbidden parent x", "forbidden blockedBy x"],
      b: ["unchanged", "forbidden -"],
      c: ["created"],
    });
    expect(await getTask(b!)).toEqual(before);
    expect((await getTask(a!)).parent).toBeNull();
    expect((await getTask(taskOf(source, "c"))).parent?.id).toBe(a);
    expect((await getTask(x!)).version).toBe(1);
  });
});

describe("an interrupted execution that overwrites", () => {
  it("goes on with the first choice and does nothing twice", async () => {
    const source = "weiter";
    await importTasks(source, [
      { id: "x", title: "X" },
      { id: "a", title: "A" },
      { id: "b", title: "B" },
      { id: "c", title: "C" },
    ]);
    const [x, a, b, c] = ["x", "a", "b", "c"].map((id) => taskOf(source, id));
    const own = await prepare(source, [
      { id: "a", title: "A neu", parent: "x", blockedBy: ["x"] },
      { id: "b", title: "B neu", parent: "x" },
      { id: "c", title: "C neu" },
    ]);
    // The worker has written the values of both and not yet what connects them.
    await change(a!, { title: "A neu" }, "manager");
    await change(b!, { title: "B neu" }, "manager");
    const stuck = rewind(
      own,
      `UPDATE app.task_import_item SET overwrite = true WHERE import_id = '${own.id}' AND number < 3;
UPDATE app.task_import_item SET step = 'links', executed = 'overwritten', task_version = task_version + 1
 WHERE import_id = '${own.id}' AND number < 3;`,
    );
    // Somebody else gets in between.
    await change(b!, { title: "B anders" });
    const error = await refusal(await request(stuck, ["c"]), 409, "conflict");
    expect(error.field).toBe("overwrite");
    const requested = await ok<Ref>(await request(stuck));
    for (let i = 0; i < 3; i++) addJob(requested);
    addJob(stuck);
    await finished(own);
    expect(await resultsOf(own.id)).toEqual({
      a: ["overwritten"],
      b: ["overwritten", "conflict parent x"],
      c: ["unchanged"],
    });
    expect(await getTask(a!)).toMatchObject({
      title: "A neu",
      parent: { id: x },
      blockedBy: [{ id: x }],
    });
    expect(historyOf(a!)).toEqual(["created", "title", "parent", "blockedBy"]);
    expect(await getTask(b!)).toMatchObject({
      title: "B anders",
      parent: null,
    });
    expect((await getTask(c!)).title).toBe("C");
  });

  it("survives a killed worker without a second change", async () => {
    const source = "abbruch";
    const total = 25;
    const tasks = (more: string, parent: (i: number) => string | null) =>
      Array.from({ length: total }, (_, i) => ({
        id: `t${i}`,
        title: `abbruch ${i}${more}`,
        parent: parent(i),
        blockedBy: i > 0 && !more ? [`t${i - 1}`] : [],
      }));
    await importTasks(
      source,
      tasks("", (i) => (i > 0 ? `t${i - 1}` : null)),
    );
    // The chain the other way round.
    const own = await prepare(
      source,
      tasks(" neu", (i) => (i < total - 1 ? `t${i + 1}` : null)),
    );
    await ok(await request(own, "different"));
    await waitFor(
      async () =>
        Number(
          sql(
            `SELECT count(*) FROM app.task WHERE workspace_id = '${ws.own}' AND title LIKE 'abbruch % neu'`,
          ),
        ),
      (count) => count > 0,
      60_000,
      50,
    );
    await killWorker();
    try {
      // The job it was at is taken over after minutes, so let them have passed.
      sql(
        `UPDATE app.job SET locked_at = now() - interval '1 hour' WHERE type = 'imports.execute' AND status = 'running'`,
      );
    } finally {
      await startWorker();
    }
    const state = await finished(own);
    expect(state.execution).toMatchObject({ overwritten: total, problems: 0 });
    expect(state.reconciliation).toMatchObject({
      tasks: { source: total, buketz: total, different: 0 },
      subtasks: { source: total - 1, buketz: total - 1 },
      dependencies: { source: 0, buketz: 0 },
    });
    // One entry per change: the title, the old parent gone and the new one there.
    expect(
      sql(
        `SELECT string_agg(DISTINCT n::text, ',') FROM (
           SELECT count(*) FILTER (WHERE h.field = 'title') AS n
             FROM app.task_history h JOIN app.task t ON t.id = h.task_id
            WHERE t.workspace_id = '${ws.own}' AND t.title LIKE 'abbruch % neu' GROUP BY t.id) x`,
      ),
    ).toBe("1");
  });
});

describe("the comparison at the end", () => {
  it("tells what is missing, not mapped, deleted, in the trash or no longer in the source", async () => {
    const source = "abgleich";
    const first = await importTasks(source, [
      { id: "a", title: "A", comments: [comment("ab1"), comment("ab2")] },
      { id: "weg", title: "Weg" },
      { id: "fort 1", title: "Fort 1" },
      { id: "fort 2", title: "Fort 2" },
      { id: "fort weg", title: "Fort weg" },
    ]);
    expect(first.reconciliation).toMatchObject({
      absentTasks: { tasks: 0, trashed: 0 },
    });
    for (const id of ["weg", "fort weg"]) {
      const task = taskOf(source, id);
      await ok(
        await send(
          "DELETE",
          `/tasks/${task}`,
          "manager",
          undefined,
          (await getTask(task)).version,
        ),
      );
    }
    const deleted = sql(
      `SELECT comment_id FROM app.task_origin WHERE source = '${source}' AND project_id = '${project}' AND origin_id = 'ab2'`,
    );
    await ok(
      await send("DELETE", `/comments/${deleted}`, "manager", undefined, 1),
    );

    const own = await prepare(source, [
      {
        id: "a",
        title: "A",
        status: "Unbekannt",
        labels: ["Web", "Fremd"],
        parent: "weg",
        customFields: [
          { name: "Aufwand", value: "viel" },
          { name: "Unbekannt", value: 1 },
        ],
        comments: [comment("ab1"), comment("ab2")],
      },
      { id: "weg", title: "Weg", comments: [comment("ab3")] },
      { id: "kaputt", title: "Kaputt", blockedBy: ["nirgends"] },
    ]);
    const state = await execute(own);
    expect(state.reconciliation).toEqual({
      tasks: { source: 3, buketz: 1, different: 1, missing: 1, trashed: 1 },
      subtasks: { source: 1, buketz: 0 },
      dependencies: { source: 1, buketz: 0 },
      fieldValues: { source: 2, buketz: 0 },
      comments: { source: 3, buketz: 1, deleted: 1 },
      unmapped: 5,
      absentTasks: { tasks: 2, trashed: 1 },
    });
    const [a, trashed, missing] = await reconciled(own.id);
    expect(a).toMatchObject({
      outcome: "different",
      changes: [{ field: "labels", oldValue: [], newValue: [catalog.web] }],
      missingReferences: [],
      missingComments: [],
    });
    expect(
      a!.unmapped.map(({ field, value, reason }) => [field, value, reason]),
    ).toEqual([
      ["status", "Unbekannt", "not_mapped"],
      ["labels", "Fremd", "not_mapped"],
      ["customFields", "viel", "invalid_value"],
      ["customFields", 1, "not_mapped"],
      ["parent", "weg", "trashed"],
    ]);
    expect(trashed).toMatchObject({
      outcome: "trashed",
      taskId: taskOf(source, "weg"),
      changes: [],
    });
    expect(missing).toMatchObject({
      outcome: "missing",
      taskId: null,
      changes: [],
    });

    // Only the ids, page by page.
    const absent: object[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<object> = await ok(
        await send(
          "GET",
          `/imports/${own.id}/absent-tasks?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        ),
      );
      expect(page.data).toHaveLength(1);
      absent.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    expect(absent).toHaveLength(2);
    expect(absent).toEqual(
      expect.arrayContaining(
        ["fort 1", "fort 2"].map((id) => ({ id, taskId: taskOf(source, id) })),
      ),
    );
  });

  it("is there once the import is executed", async () => {
    const own = await prepare("davor", [{ id: "x", title: "X" }]);
    for (const list of ["reconciliation", "absent-tasks"]) {
      await refusal(
        await send("GET", `/imports/${own.id}/${list}`),
        409,
        "conflict",
      );
    }
    const state = await execute(own);
    await ok(
      await send(
        "POST",
        `/imports/${own.id}/preview`,
        "manager",
        undefined,
        state.version,
      ),
    );
    await settled(own.id, "previewing");
    expect(await read(own.id)).toMatchObject({
      status: "previewed",
      reconciliation: null,
    });
  });
});
