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

// Executing imports of tasks with the worker of the stack. Accounts, workspaces and projects are
// created and removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the project
  "editor", // edits the project, imports
  "colleague", // edits the project
  "commenter", // comments in the project
  "reader", // reads the project
  "owner", // owner of the workspace without a project membership
  "member", // member of the workspace without a project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const newToken = () => ({ id: randomUUID(), ...createApiTokenValue() });
const tokens = byName(newToken);
// Both of the editor.
const second = newToken();
const readOnly = newToken();
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const hiddenProject = randomUUID();
const foreignProject = randomUUID();
const hiddenTitle = `Verborgen ${run}`;
const catalog = {
  open: randomUUID(),
  done: randomUUID(),
  going: randomUUID(), // deactivated between preview and execution
  web: randomUUID(),
  effort: randomUUID(), // number
  preset: randomUUID(), // text with a default value
  required: randomUUID(), // text, required
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);

type Who = Name | { token: string };
const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  who: Who = "editor",
  body?: object,
  version?: number,
) =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${typeof who === "string" ? tokens[who].token : who.token}`,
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
  return body.error;
}

type Import = {
  id: string;
  status: string;
  version: number;
  errorCode: string | null;
  expiresAt: string | null;
  summary: Record<string, number> | null;
  execution: Record<string, number> | null;
};
type Item = {
  number: number;
  id: string;
  title: string;
  result: string | null;
  taskId: string | null;
  newComments: number;
  problems: {
    code: string;
    field: string | null;
    message: string | null;
    references: string[];
  }[];
};
type Task = {
  id: string;
  title: string;
  version: number;
  parent: { id: string } | null;
  blockedBy: { id: string }[];
  customFields: Record<string, unknown>;
};
const read = async (id: string, who?: Who) =>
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
async function prepare(source: string, tasks: object[], who?: Who) {
  const created = await ok<Import>(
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
  expect(previewed).toMatchObject({ status: "previewed", execution: null });
  return previewed;
}
const request = (of: { id: string; version: number }, who?: Who) =>
  send("POST", `/imports/${of.id}/execution`, who, undefined, of.version);
/** Executes a preview and waits until the worker is done with it. */
async function execute(of: { id: string; version: number }) {
  const requested = await ok<Import>(await request(of));
  expect(requested).toMatchObject({
    status: "executing",
    version: of.version + 1,
  });
  await settled(of.id, "executing");
  const state = await read(of.id);
  expect(state).toMatchObject({ status: "executed", expiresAt: null });
  expect(state.execution?.remaining).toBe(0);
  return state;
}
const itemsOf = async (id: string, query = "", who?: Who) =>
  (
    await ok<{ data: Item[] }>(
      await send(
        "GET",
        `/imports/${id}/execution?limit=100&fields=number,id,title,result,taskId,newComments,problems${query}`,
        who,
      ),
    )
  ).data;
const getTask = async (id: string) =>
  ok<Task & Record<string, unknown>>(await send("GET", `/tasks/${id}`));
/** The task made of an id of the source. */
const taskOf = (source: string, id: string) =>
  sql(
    `SELECT task_id FROM app.task_origin
      WHERE project_id = '${project}' AND source = '${source}' AND kind = 'task' AND origin_id = '${id}'`,
  );
const tasksOf = (source: string) =>
  sql(
    `SELECT count(*) FROM app.task t WHERE workspace_id = '${ws.own}' AND title LIKE '${source}%'`,
  );
const comment = (id: string, more: object = {}) => ({
  id,
  author: "Mia",
  createdAt: "2020-01-02T10:00:00+02:00",
  body: `Text ${id}`,
  ...more,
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
const jobOf = (of: { id: string; version: number }, token = tokens.editor) =>
  `INSERT INTO app.job (type, payload) VALUES ('imports.execute', '${JSON.stringify(
    {
      actor: { accountId: ids.editor, tokenId: token.id },
      importId: of.id,
      version: of.version,
    },
  )}') RETURNING id`;
/** Runs one job of the worker for an import as it was at the version. */
async function runJob(
  of: { id: string; version: number },
  token?: typeof second,
) {
  const job = sql(jobOf(of, token));
  return waitFor(
    async () =>
      sql(`SELECT status || ' ' || attempts FROM app.job WHERE id = ${job}`),
    (status) => !/queued|running/.test(status),
    30_000,
    200,
  );
}
const setRole = (who: Name, key: string) =>
  sql(
    `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')
      WHERE place_id = '${project}' AND user_id = '${ids[who]}'`,
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key = "member") =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-execute-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Execute 1 ${run}'), ('${ws.other}', 'Execute 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(
      [
        "manager",
        "editor",
        "colleague",
        "commenter",
        "reader",
        "member",
      ] as const
    ).map((n) => member(ws.own, n)),
    member(ws.own, "owner", "owner"),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'P'), ('${hiddenProject}', '${ws.own}', '${hiddenTitle}'), ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(project, ws.own, "manager", "project_manager"),
    projectMember(project, ws.own, "editor", "project_editor"),
    projectMember(project, ws.own, "colleague", "project_editor"),
    projectMember(project, ws.own, "commenter", "project_commenter"),
    projectMember(project, ws.own, "reader", "project_viewer"),
    projectMember(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only) VALUES
  ${[
    ...names.map((n) => [ids[n], tokens[n], false] as const),
    [ids.editor, second, false] as const,
    [ids.editor, readOnly, true] as const,
  ]
    .map(
      ([user, token, only]) =>
        `('${token.id}', '${user}', 'execute ${run}', '${token.hash}', '${token.displayPrefix}', ${only})`,
    )
    .join(",")};
INSERT INTO app.task_status (id, workspace_id, name, position, category) VALUES
  ('${catalog.open}', '${ws.own}', 'Liegt', 10, 'open'),
  ('${catalog.going}', '${ws.own}', 'Geht', 11, 'open'),
  ('${catalog.done}', '${ws.own}', 'Fertig', 12, 'done');
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${catalog.web}', '${ws.own}', 'Web', 1, 'red');
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ('${catalog.effort}', '${ws.own}', 'Aufwand', 'number'),
  ('${catalog.preset}', '${ws.own}', 'Vorgabe', 'text'),
  ('${catalog.required}', '${ws.own}', 'Abnahme', 'text');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required, default_value) VALUES
  ('${ws.own}', '${project}', '${catalog.effort}', 'task', 1, false, NULL),
  ('${ws.own}', '${project}', '${catalog.preset}', 'task', 2, false, '"Standard"'),
  ('${ws.own}', '${project}', '${catalog.required}', 'task', 3, true, NULL);`,
  );
  expect(out).not.toContain("ERROR");
});
// More requests than a token may send in a minute.
beforeEach(() => {
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
      (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
  );
});
afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.job WHERE type LIKE 'imports.%' AND payload->'actor'->>'accountId' IN (${userList});
DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

const importer = () => ({
  type: "agent",
  tokenName: `execute ${run}`,
  account: { id: ids.editor, name: "editor" },
});

describe("executing a preview", () => {
  const source = "neu";
  const tasks = [
    {
      id: "child",
      title: "neu Kind",
      description: "Text",
      status: "Liegt",
      priority: "high",
      milestone: true,
      labels: ["Web"],
      assignee: "colleague",
      planned: { date: "2026-01-02" },
      deadline: { at: "2026-01-03T10:00:00.000Z", timeZone: "Europe/Berlin" },
      // Both come later in the upload.
      parent: "epic",
      blockedBy: ["later"],
      customFields: [{ name: "Aufwand", value: 0 }],
      comments: [comment("c1"), comment("c2", { author: "Ben" })],
    },
    { id: "epic", title: "neu Epic" },
    { id: "later", title: "neu Später", status: "Unbekannt" },
  ];

  it("creates tasks with everything the preview names, without events for webhooks and notifications", async () => {
    sql(`INSERT INTO app.webhook (workspace_id, project_id, account_id, url, events, secret)
      VALUES ('${ws.own}', '${project}', '${ids.manager}', 'http://127.0.0.1/', '{task.created,comment.created}', 'x')`);
    const state = await execute(await prepare(source, tasks));
    expect(
      sql(`WITH sent AS (SELECT count(*) FROM app.webhook_delivery WHERE workspace_id = '${ws.own}'),
        gone AS (DELETE FROM app.webhook WHERE workspace_id = '${ws.own}' RETURNING 1)
        SELECT sent.count, (SELECT count(*) FROM gone) FROM sent`),
    ).toBe("0|1");
    expect(
      sql(
        `SELECT count(*) FROM app.job WHERE type = 'notifications.deliver' AND payload ->> 'accountId' = '${ids.editor}'`,
      ),
    ).toBe("0");
    expect(state.execution).toEqual({
      remaining: 0,
      created: 3,
      unchanged: 0,
      overwritten: 0,
      trashed: 0,
      rejected: 0,
      newComments: 2,
      problems: 0,
    });
    const [child, epic, later] = tasks.map(({ id }) => taskOf(source, id));
    expect(await itemsOf(state.id)).toEqual(
      tasks.map(({ id, title }, index) => ({
        number: index + 1,
        id,
        title,
        result: "created",
        taskId: [child, epic, later][index],
        newComments: index === 0 ? 2 : 0,
        problems: [],
      })),
    );
    expect(await itemsOf(state.id, "&result=rejected")).toEqual([]);
    const task = await getTask(child!);
    expect(task).toMatchObject({
      title: "neu Kind",
      description: "Text",
      status: catalog.open,
      priority: "high",
      milestone: true,
      labels: [catalog.web],
      assignee: ids.colleague,
      planned: { date: "2026-01-02" },
      deadline: { at: "2026-01-03T10:00:00.000Z", timeZone: "Europe/Berlin" },
      parent: { id: epic },
    });
    expect(task.blockedBy.map(({ id }) => id)).toEqual([later]);
    // Nothing that the preview did not tell, such as the default of a field.
    expect(task.customFields).toEqual({ [catalog.effort]: 0 });

    const history = await ok<{ data: { field: string; actor: object }[] }>(
      await send("GET", `/tasks/${child}/history?limit=100`),
    );
    expect(history.data.map(({ field }) => field)).toEqual([
      "created",
      "parent",
      "blockedBy",
    ]);
    for (const { actor } of history.data) expect(actor).toEqual(importer());
    const changes = (type: string) =>
      Number(
        sql(
          `SELECT count(DISTINCT object_id) FROM app.change WHERE workspace_id = '${ws.own}' AND project_id = '${project}'
            AND object_type = '${type}' AND (object_id IN ('${child}', '${epic}', '${later}')
              OR object_id IN (SELECT id FROM app.task_comment WHERE task_id = '${child}'))`,
        ),
      );
    expect([changes("task"), changes("task_comment")]).toEqual([3, 2]);
  });

  it("keeps the name and time of a comment, which is nobody's own", async () => {
    const child = taskOf(source, "child");
    const list = await ok<{
      data: { id: string; version: number; author: { name: string } }[];
    }>(await send("GET", `/tasks/${child}/comments`));
    expect(list.data).toHaveLength(2);
    const mine = list.data.find(({ author }) => author.name === "Mia")!;
    expect(mine).toEqual({
      id: mine.id,
      author: { type: "import", name: "Mia", importedBy: importer() },
      body: "Text c1",
      createdAt: "2020-01-02T08:00:00.000Z",
      version: 1,
    });
    for (const who of ["editor", "manager", "commenter"] as const) {
      await refusal(
        await send("PATCH", `/comments/${mine.id}`, who, {
          body: "Anders",
          version: 1,
        }),
        403,
        "forbidden",
      );
    }
    await refusal(
      await send("DELETE", `/comments/${mine.id}`, "editor", undefined, 1),
      403,
      "forbidden",
    );
    // Neither in the database.
    const acting = (who: Name, set: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
SELECT set_config('buketz.acting_token', '${tokens[who].id}', true) \\g /dev/null
WITH changed AS (UPDATE task_comment SET ${set} WHERE id = '${mine.id}' RETURNING 1) SELECT count(*) FROM changed;
COMMIT;`,
      );
    expect(acting("editor", "body = 'Anders'")).toBe("0");
    expect(acting("editor", "body = '', deleted_at = now()")).toBe("0");
    expect(acting("manager", "body = 'Anders'")).toContain(
      "row-level security",
    );
    expect(
      await ok(
        await send("DELETE", `/comments/${mine.id}`, "manager", undefined, 1),
      ),
    ).toMatchObject({ body: null, version: 2 });
  });

  it("changes nothing the second time, not even a deleted comment", async () => {
    const again = await prepare(source, tasks);
    expect(again.summary).toMatchObject({ same: 3, newComments: 0 });
    const before = written();
    const state = await execute(again);
    expect(state.execution).toMatchObject({
      created: 0,
      unchanged: 3,
      newComments: 0,
      problems: 0,
    });
    expect(written()).toBe(before);
  });

  it("connects new tasks with present ones and leaves those as they are", async () => {
    const [child, epic, later] = tasks.map(({ id }) => taskOf(source, id));
    const trashed = await getTask(later!);
    await ok(
      await send(
        "DELETE",
        `/tasks/${later}`,
        "editor",
        undefined,
        trashed.version,
      ),
    );
    const before = await getTask(child!);
    const state = await execute(
      await prepare(source, [
        {
          id: "child",
          title: "neu Anders",
          parent: "added",
          blockedBy: [],
          comments: [...tasks[0]!.comments!, comment("c3")],
        },
        { id: "added", title: "neu Dazu", parent: "epic", blockedBy: ["epic"] },
        { id: "later", title: "neu Anders", comments: [comment("c4")] },
      ]),
    );
    expect(state.execution).toMatchObject({
      created: 1,
      unchanged: 1,
      trashed: 1,
      newComments: 1,
      problems: 0,
    });
    expect(await getTask(child!)).toEqual(before);
    const added = await getTask(taskOf(source, "added"));
    expect(added.parent?.id).toBe(epic);
    expect(added.blockedBy.map(({ id }) => id)).toEqual([epic]);
    expect(
      sql(`SELECT count(*) FROM app.task_comment WHERE task_id = '${child}'`),
    ).toBe("3");
    expect(
      sql(
        `SELECT (deleted_at IS NOT NULL) || ' ' || title || ' ' ||
                (SELECT count(*) FROM app.task_comment c WHERE c.task_id = t.id)
           FROM app.task t WHERE id = '${later}'`,
      ),
    ).toBe("true neu Später 0");
  });

  it("goes on without what cannot be taken over and says why", async () => {
    const own = await prepare("abgelehnt", [
      { id: "gone", title: "abgelehnt 1", status: "Geht" },
      { id: "empty", title: "abgelehnt 2", status: "Fertig" },
      { id: "lost", title: "abgelehnt 3", blockedBy: ["nirgends"] },
      { id: "below", title: "abgelehnt 4", parent: "gone", blockedBy: ["ok"] },
      {
        id: "ok",
        title: "abgelehnt 5",
        status: "Fertig",
        customFields: [{ name: "Abnahme", value: "ja" }],
      },
    ]);
    sql(
      `UPDATE app.task_status SET active = false WHERE id = '${catalog.going}'`,
    );
    const state = await execute(own);
    expect(state.execution).toMatchObject({
      created: 2,
      rejected: 3,
      problems: 4,
    });
    const items = await itemsOf(own.id);
    expect(
      items.map(({ id, result, taskId, problems }) => [
        id,
        result,
        taskId === null,
        problems.map(({ code, field, references }) => [
          code,
          field,
          references,
        ]),
      ]),
    ).toEqual([
      ["gone", "rejected", true, [["invalid_value", "status", []]]],
      [
        "empty",
        "rejected",
        true,
        [["incomplete", `customFields.${catalog.required}`, []]],
      ],
      [
        "lost",
        "rejected",
        true,
        [["missing_reference", "blockedBy", ["nirgends"]]],
      ],
      ["below", "created", false, [["missing_reference", "parent", ["gone"]]]],
      ["ok", "created", false, []],
    ]);
    const below = await getTask(items[3]!.taskId!);
    expect(below.parent).toBeNull();
    expect(below.blockedBy.map(({ id }) => id)).toEqual([items[4]!.taskId]);
    expect(tasksOf("abgelehnt")).toBe("2");
  });

  it("tells nothing of hidden tasks and keeps what connects to them", async () => {
    const source = "verdeckt";
    await execute(await prepare(source, [{ id: "a", title: "verdeckt A" }]));
    const a = taskOf(source, "a");
    const hidden = randomUUID();
    const out = psqlSession(
      "postgres",
      `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${hidden}', '${hiddenProject}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', '${hiddenTitle}', '${catalog.open}' FROM assigned;
INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES ('${a}', '${hidden}', '${ws.own}');
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id) VALUES ('${a}', '${hidden}', '${ws.own}');`,
    );
    expect(out).not.toContain("ERROR");
    const own = await prepare(source, [
      { id: "a", title: "verdeckt A", parent: null, blockedBy: [] },
      { id: "b", title: "verdeckt B", parent: "a", blockedBy: ["a"] },
    ]);
    const state = await execute(own);
    expect(state.execution).toMatchObject({ created: 1, unchanged: 1 });
    const raw = JSON.stringify([state, await itemsOf(own.id)]);
    for (const secret of [hidden, hiddenTitle, hiddenProject]) {
      expect(raw).not.toContain(secret);
    }
    expect(
      sql(
        `SELECT (SELECT parent_id FROM app.task_parent WHERE task_id = '${a}')
             || ' ' || (SELECT blocker_id FROM app.task_dependency WHERE task_id = '${a}')`,
      ),
    ).toBe(`${hidden} ${hidden}`);
  });
});

describe("an interrupted execution", () => {
  /** As if the worker had died with this import in the middle of it. */
  const rewind = (of: Import, changes: string) => {
    const out = psqlSession(
      "postgres",
      `BEGIN;
UPDATE app.task_import SET status = 'executing', expires_at = now() + interval '1 day' WHERE id = '${of.id}';
${changes}
COMMIT;`,
    );
    expect(out).not.toContain("ERROR");
    return { id: of.id, version: of.version + 1 };
  };

  it("goes on where it stopped, also when a job arrives twice", async () => {
    const source = "weiter";
    const own = await execute(
      await prepare(source, [
        {
          id: "a",
          title: "weiter A",
          comments: [comment("a1"), comment("a2")],
        },
        { id: "b", title: "weiter B", parent: "a", blockedBy: ["a", "c"] },
        { id: "c", title: "weiter C" },
        { id: "d", title: "weiter D", blockedBy: ["c"] },
      ]),
    );
    const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => taskOf(source, id));
    const stuck = rewind(
      own,
      `DELETE FROM app.task WHERE id = '${d}';
DELETE FROM app.task_parent WHERE task_id = '${b}';
DELETE FROM app.task_dependency WHERE task_id = '${b}';
DELETE FROM app.task_comment WHERE task_id = '${a}' AND body = 'Text a2';
-- Somebody made it wait in the meantime, so that the way back would close a cycle.
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id) VALUES ('${c}', '${b}', '${ws.own}');
UPDATE app.task_import_item SET step = 'comments', comments_added = 1 WHERE import_id = '${own.id}' AND number = 1;
UPDATE app.task_import_item SET step = 'links' WHERE import_id = '${own.id}' AND number = 2;
UPDATE app.task_import_item SET step = 'task', executed = NULL WHERE import_id = '${own.id}' AND number = 4;`,
    );
    expect((await read(own.id)).execution).toMatchObject({ remaining: 3 });
    // Nothing else may change the import now.
    await refusal(
      await send(
        "POST",
        `/imports/${own.id}/preview`,
        "editor",
        undefined,
        stuck.version,
      ),
      409,
      "conflict",
    );
    const requested = await ok<Import>(await request(stuck));
    for (let i = 0; i < 3; i++) sql(jobOf(requested));
    // One of an earlier request.
    sql(jobOf(stuck));
    await settled(own.id, "executing");
    expect(await read(own.id)).toMatchObject({
      status: "executed",
      execution: { remaining: 0, created: 4, newComments: 2, problems: 1 },
    });
    expect(tasksOf(source)).toBe("4");
    expect(
      sql(`SELECT count(*) FROM app.task_comment WHERE task_id = '${a}'`),
    ).toBe("2");
    const task = await getTask(b!);
    expect(task.parent?.id).toBe(a);
    expect(task.blockedBy.map(({ id }) => id)).toEqual([a]);
    expect((await itemsOf(own.id))[1]!.problems).toMatchObject([
      { code: "cycle", field: "blockedBy", references: ["c"] },
    ]);
    const restored = await getTask(taskOf(source, "d"));
    expect(restored.blockedBy.map(({ id }) => id)).toEqual([c]);
  });

  it("leaves a parent that somebody chose in the meantime", async () => {
    const source = "eltern";
    const own = await execute(
      await prepare(source, [
        { id: "a", title: "eltern A" },
        { id: "b", title: "eltern B", parent: "a" },
        { id: "c", title: "eltern C" },
      ]),
    );
    const [b, c] = ["b", "c"].map((id) => taskOf(source, id));
    const stuck = rewind(
      own,
      `UPDATE app.task_parent SET parent_id = '${c}' WHERE task_id = '${b}';
UPDATE app.task_import_item SET step = 'links' WHERE import_id = '${own.id}' AND number = 2;`,
    );
    await execute(stuck);
    expect((await getTask(b!)).parent?.id).toBe(c);
    expect((await itemsOf(own.id))[1]!.problems).toMatchObject([
      { code: "conflict", field: "parent", references: ["a"] },
    ]);
  });

  it("survives a killed worker without doubles and gaps", async () => {
    const source = "abbruch";
    const total = 80;
    const own = await prepare(
      source,
      Array.from({ length: total }, (_, i) => ({
        id: `t${i}`,
        title: `abbruch ${i}`,
        parent: i % 10 === 0 ? null : `t${i - (i % 10)}`,
        blockedBy: i > 0 ? [`t${i - 1}`] : [],
        comments: i === 0 ? [] : [comment(`k${i}`)],
      })).concat({
        id: "viele",
        title: "abbruch viele",
        parent: null,
        blockedBy: [],
        // More than one part.
        comments: Array.from({ length: 230 }, (_, i) => comment(`v${i}`)),
      }),
    );
    const count = (table: string, column = "task_id") =>
      Number(
        sql(
          `SELECT count(*) FROM app.${table} x JOIN app.task t ON t.id = x.${column}
            WHERE t.workspace_id = '${ws.own}' AND t.title LIKE '${source}%'`,
        ),
      );
    await ok(await request(own));
    await waitFor(
      async () => Number(tasksOf(source)),
      (created) => created > 0,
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
    await settled(own.id, "executing");
    expect(await read(own.id)).toMatchObject({
      status: "executed",
      execution: {
        remaining: 0,
        created: total + 1,
        newComments: total - 1 + 230,
        problems: 0,
      },
    });
    expect(tasksOf(source)).toBe(String(total + 1));
    expect({
      parents: count("task_parent"),
      dependencies: count("task_dependency"),
      comments: count("task_comment"),
    }).toEqual({
      parents: total - total / 10,
      dependencies: total - 1,
      comments: total - 1 + 230,
    });
  });

  it("says when it failed and can be requested again", async () => {
    const own = await prepare("fehler", [{ id: "x", title: "fehler X" }]);
    const changes = sql(
      `SELECT result->'changes' FROM app.task_import_item WHERE import_id = '${own.id}'`,
    );
    const setChanges = (value: string) =>
      sql(
        `UPDATE app.task_import_item SET result = jsonb_set(result, '{changes}', '${value}') WHERE import_id = '${own.id}'`,
      );
    setChanges("5");
    await ok(await request(own));
    const job = `type = 'imports.execute' AND payload->>'importId' = '${own.id}'`;
    await waitFor(
      async () => {
        // Without the pause between the attempts.
        sql(
          `UPDATE app.job SET run_at = now() WHERE status = 'queued' AND ${job}`,
        );
        return sql(`SELECT status FROM app.job WHERE ${job}`);
      },
      (status) => status === "failed",
      60_000,
      200,
    );
    sql(`DELETE FROM app.job WHERE ${job}`);
    const state = await read(own.id);
    expect(state).toMatchObject({
      status: "failed",
      errorCode: "internal",
      execution: { remaining: 1, created: 0 },
    });
    expect(state.expiresAt).not.toBeNull();
    setChanges(changes);
    expect((await execute(state)).execution).toMatchObject({ created: 1 });
  });

  it("can be previewed and executed again once it is over", async () => {
    const own = await execute(
      await prepare("nochmal", [{ id: "x", title: "nochmal X" }]),
    );
    await refusal(await request(own), 409, "conflict");
    await ok(
      await send(
        "POST",
        `/imports/${own.id}/preview`,
        "editor",
        undefined,
        own.version,
      ),
    );
    await settled(own.id, "previewing");
    const previewed = await read(own.id);
    expect(previewed).toMatchObject({
      status: "previewed",
      summary: { same: 1 },
      execution: null,
    });
    expect(previewed.expiresAt).not.toBeNull();
    await refusal(
      await send("GET", `/imports/${own.id}/execution`),
      409,
      "conflict",
    );
    expect((await execute(previewed)).execution).toMatchObject({
      unchanged: 1,
    });
    expect(tasksOf("nochmal")).toBe("1");
  });
});

describe("rights", () => {
  it("only let whoever uploaded an import execute it", async () => {
    const own = await prepare("rechte", [{ id: "x", title: "rechte X" }]);
    const unknown = await (
      await request({ id: randomUUID(), version: own.version })
    ).json();
    for (const who of [
      second,
      "manager",
      "colleague",
      "commenter",
      "reader",
      "owner",
      "member",
      "outsider",
    ] as const) {
      const hidden = await request(own, who);
      expect(hidden.status).toBe(404);
      expect(await hidden.json()).toEqual(unknown);
      await refusal(
        await send("GET", `/imports/${own.id}/execution`, who),
        404,
        "not_found",
      );
    }
    await refusal(await request(own, readOnly), 403, "token_read_only");
    await refusal(
      await request({ ...own, version: own.version + 1 }),
      409,
      "version_conflict",
    );
    // Without a preview.
    const uploaded = await ok<Import>(
      await send("POST", `/projects/${project}/imports`, "editor", {
        formatVersion: 1,
        source: "rechte",
        tasks: [{ id: "x", title: "rechte X" }],
      }),
      201,
    );
    await refusal(await request(uploaded), 409, "conflict");
    // Nothing for a job that names somebody else.
    expect(await runJob({ id: own.id, version: own.version }, second)).toBe(
      "done 1",
    );
    expect(tasksOf("rechte")).toBe("0");
    expect((await read(own.id)).status).toBe("previewed");
  });

  it("count at the time of the execution", async () => {
    /** As after the request, without its job. */
    const waiting = async (source: string, who?: Who) => {
      const own = await prepare(
        source,
        [{ id: "x", title: `${source} X` }],
        who,
      );
      sql(
        `UPDATE app.task_import SET status = 'executing' WHERE id = '${own.id}'`,
      );
      return { id: own.id, version: own.version + 1 };
    };
    const own = await waiting("verlust");
    setRole("editor", "project_commenter");
    try {
      expect(await runJob(own)).toBe("done 1");
      expect(tasksOf("verlust")).toBe("0");
      await refusal(await request(own), 404, "not_found");
    } finally {
      setRole("editor", "project_editor");
    }
    // It waits until it is requested again, or its time is over.
    expect(await read(own.id)).toMatchObject({
      status: "executing",
      execution: { remaining: 1 },
    });
    expect((await read(own.id)).expiresAt).not.toBeNull();
    expect((await execute(own)).execution).toMatchObject({ created: 1 });

    const revoked = await waiting("widerruf", second);
    sql(
      `UPDATE app.api_token SET revoked_at = now() WHERE id = '${second.id}'`,
    );
    expect(await runJob(revoked, second)).toBe("done 1");
    expect(tasksOf("widerruf")).toBe("0");
    expect(
      sql(
        `SELECT expires_at IS NOT NULL FROM app.task_import WHERE id = '${revoked.id}'`,
      ),
    ).toBe("t");
  });
});
