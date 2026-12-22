import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Comments and history of tasks through the API. Everything is created and removed with SQL, so
// the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the first project
  "editor", // edits the first project and the second one
  "guest", // edits the first project as a guest of the workspace
  "commenter", // comments in the first project
  "reader", // reads the first project
  "member", // member of the workspace without a project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const second = createApiTokenValue(); // another token of commenter
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Author = {
  type: string;
  tokenName: string | null;
  account: { id: string; name: string } | null;
};
type Comment = {
  id: string;
  task: string;
  author: Author;
  body: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  version: number;
};
type Entry = {
  id: string;
  field: string;
  oldValue: unknown;
  newValue: unknown;
  hidden?: boolean;
  actor: Author;
  createdAt: string;
};
type Page<T> = { data: T[]; nextCursor: string | null };
type Task = { id: string; title: string; version: number };

const send = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  token: string,
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
const request = (
  method: Parameters<typeof send>[0],
  url: string,
  who: Name = "editor",
  body?: object,
  headers?: Record<string, string>,
) => send(method, url, tokens[who].token, body, headers);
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
const create = async (title: string, project: string = projects[0]) =>
  ok<Task>(
    await request("POST", `/api/v1/projects/${project}/tasks`, "editor", {
      title,
    }),
    201,
  );
const comments = (task: Task) => `/api/v1/tasks/${task.id}/comments`;
const history = (task: Task) => `/api/v1/tasks/${task.id}/history`;
const one = (comment: Comment) => `/api/v1/comments/${comment.id}`;
const write = async (task: Task, who: Name, body = "Hallo") =>
  ok<Comment>(await request("POST", comments(task), who, { body }), 201);
const remove = (comment: Comment, who: Name, version = comment.version) =>
  request("DELETE", one(comment), who, undefined, {
    "If-Match": `"${version}"`,
  });
const entries = async (task: Task, who: Name = "editor") =>
  (await ok<Page<Entry>>(await request("GET", history(task), who))).data;
const agent = (who: Name): Author => ({
  type: "agent",
  tokenName: `kom ${who} ${run}`,
  account: { id: ids[who], name: `Konto ${who}` },
});

/** Runs SQL as the runtime role for an account that acts in person. */
const acting = (who: Name, sql: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN; SELECT set_config('buketz.acting_account', '${ids[who]}', true);\n${sql}\nCOMMIT;`,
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
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-kommentare-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Kom 1 ${run}'), ('${ws.other}', 'Kom 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "editor", "commenter", "reader", "member"] as const).map(
      (n) => member(ws.own, n),
    ),
    member(ws.own, "guest", "guest"),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'A'), ('${projects[1]}', '${ws.own}', 'B'), ('${foreignProject}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(projects[0], ws.own, "manager", "project_manager"),
    projectMember(projects[0], ws.own, "editor", "project_editor"),
    projectMember(projects[1], ws.own, "editor", "project_editor"),
    projectMember(projects[0], ws.own, "guest", "project_editor"),
    projectMember(projects[0], ws.own, "commenter", "project_commenter"),
    projectMember(projects[0], ws.own, "reader", "project_viewer"),
    projectMember(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'kom ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")},
  ('${ids.commenter}', 'kom zwei ${run}', '${second.hash}', '${second.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || (SELECT count(*) FROM app.task_comment WHERE workspace_id IN ('${ws.own}', '${ws.other}'))
  + (SELECT count(*) FROM app.task_history WHERE workspace_id IN ('${ws.own}', '${ws.other}'));`,
  );
  expect(out).toBe("left 0");
});

describe("comments", () => {
  it("are written from project.comment on and read by everybody who sees the task", async () => {
    const task = await create("Kommentare");
    await refusal(
      await request("POST", comments(task), "reader", { body: "nein" }),
      403,
      "forbidden",
    );
    const written = await write(task, "commenter", "**Text**");
    expect(written).toEqual({
      id: expect.any(String),
      task: task.id,
      author: agent("commenter"),
      body: "**Text**",
      createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
      editedAt: null,
      deletedAt: null,
      version: 1,
    });
    expect(await ok(await request("GET", one(written), "reader"))).toEqual(
      written,
    );
    const { data } = await ok<Page<Comment>>(
      await request("GET", comments(task), "reader"),
    );
    expect(data).toHaveLength(1);
    expect(Object.keys(data[0]!).sort()).toEqual(
      ["author", "body", "createdAt", "id", "version"].sort(),
    );
    // A comment does not change the task.
    expect(
      (await ok<Task>(await request("GET", `/api/v1/tasks/${task.id}`)))
        .version,
    ).toBe(task.version);
    for (const body of ["", "  \n", "a\0b", "x".repeat(50_001)]) {
      const error = await refusal(
        await request("POST", comments(task), "commenter", { body }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("body");
    }
  });

  it("change only through whoever wrote them, with their version", async () => {
    const task = await create("Ändern");
    const comment = await write(task, "commenter");
    const change = (version: number) => ({ body: "Neu", version });
    for (const who of ["manager", "editor", "reader"] as const) {
      await refusal(
        await request("PATCH", one(comment), who, change(1)),
        403,
        "forbidden",
      );
    }
    // The same account, but another agent.
    await refusal(
      await send("PATCH", one(comment), second.token, change(1)),
      403,
      "forbidden",
    );
    await refusal(
      await request("PATCH", one(comment), "commenter", { body: "Neu" }),
      400,
      "invalid_request",
    );
    const changed = await ok<Comment>(
      await request("PATCH", one(comment), "commenter", change(1)),
    );
    expect(changed).toMatchObject({ body: "Neu", version: 2 });
    expect(changed.editedAt).not.toBeNull();
    const conflict = await refusal(
      await request("PATCH", one(comment), "commenter", change(1)),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(2);
  });

  it("are deleted by their account or a manager and stay without their text", async () => {
    const task = await create("Löschen");
    const own = await write(task, "commenter", "geheim");
    const foreign = await write(task, "commenter", "geheim");
    const byAgent = await write(task, "commenter", "geheim");
    for (const who of ["editor", "reader"] as const) {
      await refusal(await remove(own, who), 403, "forbidden");
    }
    await refusal(
      await request("DELETE", one(own), "commenter"),
      400,
      "invalid_request",
    );
    await refusal(await remove(own, "commenter", 7), 409, "version_conflict");
    const gone = await ok<Comment>(await remove(own, "commenter"));
    expect(gone).toMatchObject({ body: null, version: 2 });
    expect(gone.deletedAt).not.toBeNull();
    await ok(await remove(foreign, "manager"));
    await ok(
      await send("DELETE", one(byAgent), second.token, undefined, {
        "If-Match": "1",
      }),
    );
    await refusal(await remove(gone, "commenter"), 409, "conflict");
    await refusal(
      await request("PATCH", one(gone), "commenter", { body: "x", version: 2 }),
      409,
      "conflict",
    );
    const { data } = await ok<Page<Comment>>(
      await request("GET", `${comments(task)}?fields=id,body`, "reader"),
    );
    expect(data.map(({ id }) => id)).toEqual([own.id, foreign.id, byAgent.id]);
    expect(data.every(({ body }) => body === null)).toBe(true);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.task_comment WHERE task_id = '${task.id}' AND body <> ''`,
      ),
    ).toBe("0");
  });

  it("page in both directions, and a cursor fits its order only", async () => {
    const task = await create("Seiten");
    const written = [];
    for (const body of ["1", "2", "3"]) {
      written.push((await write(task, "editor", body)).id);
    }
    for (const order of ["asc", "desc"]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: Page<Comment> = await ok(
          await request(
            "GET",
            `${comments(task)}?limit=2&order=${order}${cursor ? `&cursor=${cursor}` : ""}`,
          ),
        );
        seen.push(...page.data.map(({ id }) => id));
        cursor = page.nextCursor;
        if (cursor) {
          const other = order === "asc" ? "desc" : "asc";
          await refusal(
            await request(
              "GET",
              `${comments(task)}?order=${other}&cursor=${cursor}`,
            ),
            400,
            "invalid_request",
          );
        }
      } while (cursor);
      expect(seen).toEqual(order === "asc" ? written : written.toReversed());
    }
  });

  it("appear in the changes of the workspace", async () => {
    const task = await create("Folge");
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const { nextCursor } = await ok<Page<object>>(
      await request("GET", changes, "reader"),
    );
    const comment = await write(task, "commenter");
    await ok(await remove(comment, "commenter"));
    const { data } = await ok<Page<object>>(
      await request("GET", `${changes}?after=${nextCursor}`, "reader"),
    );
    expect(data).toEqual(
      [1, 2].map((version) => ({
        type: "task_comment",
        id: comment.id,
        projectId: projects[0],
        kind: "upsert",
        version,
      })),
    );
  });
});

describe("history", () => {
  it("names every change with the agent, its account and both values", async () => {
    const task = await create("Alt");
    const changed = await ok<Task>(
      await request("PATCH", `/api/v1/tasks/${task.id}`, "guest", {
        version: task.version,
        title: "Neu",
        description: "streng geheim",
        priority: "high",
        deadline: { date: "2026-12-31" },
        assignee: ids.editor,
      }),
    );
    // Sending what is already there changes nothing.
    await ok(
      await request("PATCH", `/api/v1/tasks/${task.id}`, "guest", {
        version: changed.version,
        title: "Neu",
      }),
    );
    const list = await entries(task);
    expect(
      list.map(({ field, oldValue, newValue }) => [field, oldValue, newValue]),
    ).toEqual([
      ["created", null, "Alt"],
      ["title", "Alt", "Neu"],
      ["priority", "none", "high"],
      ["assignee", null, ids.editor],
      ["deadline", null, { date: "2026-12-31" }],
      ["description", { length: 0 }, { length: 13 }],
    ]);
    expect(list[0]!.actor).toEqual(agent("editor"));
    for (const entry of list.slice(1)) {
      expect(entry.actor).toEqual(agent("guest"));
    }
    expect(JSON.stringify(list)).not.toContain("geheim");
    const newest = await ok<Page<Entry>>(
      await request("GET", `${history(task)}?order=desc&limit=1`),
    );
    expect(newest.data[0]!.id).toBe(list.at(-1)!.id);
    const next = await ok<Page<Entry>>(
      await request(
        "GET",
        `${history(task)}?order=desc&limit=1&cursor=${newest.nextCursor}`,
      ),
    );
    expect(next.data[0]!.id).toBe(list.at(-2)!.id);
  });

  it("covers labels and field values", async () => {
    const label = randomUUID();
    const field = randomUUID();
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${label}', '${ws.own}', 'L', 1, 'red');
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'F', 'number');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES ('${ws.own}', '${projects[0]}', '${field}', 'task', 1);`,
    );
    expect(out).not.toContain("ERROR");
    const task = await create("Werte");
    await ok(
      await request("PATCH", `/api/v1/tasks/${task.id}`, "editor", {
        version: task.version,
        labels: [label],
        customFields: { [field]: 0 },
      }),
    );
    expect((await entries(task)).slice(1)).toMatchObject([
      { field: "labels", oldValue: [], newValue: [label] },
      { field: `customFields.${field}`, oldValue: null, newValue: 0 },
    ]);
  });

  it("names dependencies at both tasks, but no task the account does not see", async () => {
    const task = await create("Wartet");
    const blocker = await create("Verborgen", projects[1]);
    const link = `/api/v1/tasks/${task.id}/blocked-by/${blocker.id}`;
    await ok(await request("PUT", link));
    await ok(await request("PUT", link)); // exists already
    await ok(await request("DELETE", link));
    expect((await entries(task)).slice(1)).toMatchObject([
      { field: "blockedBy", oldValue: null, newValue: blocker.id },
      { field: "blockedBy", oldValue: blocker.id, newValue: null },
    ]);
    expect((await entries(blocker)).slice(1)).toMatchObject([
      { field: "blocks", oldValue: null, newValue: task.id },
      { field: "blocks", oldValue: task.id, newValue: null },
    ]);
    const { data } = await ok<Page<Entry>>(
      await request(
        "GET",
        `${history(task)}?fields=field,oldValue,newValue,hidden`,
        "guest",
      ),
    );
    const hidden = {
      field: "blockedBy",
      oldValue: null,
      newValue: null,
      hidden: true,
    };
    expect(data.slice(1)).toEqual([hidden, hidden]);
  });

  it("tells an account in person apart from its agents", () => {
    const task = randomUUID();
    const out = acting(
      "editor",
      `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${projects[0]}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, status_id, created_by)
  SELECT '${task}', '${ws.own}', 'Person', id, '${ids.editor}' FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1;
INSERT INTO app.task_history (task_id, workspace_id, field, created_by, token_name) VALUES ('${task}', '${ws.own}', 'created', '${ids.guest}', 'falsch');
SELECT 'by ' || (created_by = '${ids.editor}') || ' ' || (token_name IS NULL) FROM app.task_history WHERE task_id = '${task}';`,
    );
    expect(out).toContain("by true true");
  });
});

describe("rights", () => {
  it("the history is for editors and managers, also as a guest", async () => {
    const task = await create("Rechte");
    for (const who of ["reader", "commenter"] as const) {
      await refusal(await request("GET", history(task), who), 403, "forbidden");
    }
    for (const who of ["editor", "guest", "manager"] as const) {
      expect(await entries(task, who)).toHaveLength(1);
    }
  });

  it("without the project neither comments nor history exist", async () => {
    const task = await create("Fremd");
    const comment = await write(task, "editor");
    for (const who of ["member", "outsider"] as const) {
      for (const response of [
        await request("GET", comments(task), who),
        await request("GET", history(task), who),
        await request("GET", one(comment), who),
        await request("POST", comments(task), who, { body: "x" }),
        await request("PATCH", one(comment), who, { body: "x", version: 1 }),
        await remove(comment, who),
      ]) {
        await refusal(response, 404, "not_found");
      }
    }
  });

  it("holds in the database as well", async () => {
    const task = await create("Datenbank");
    await write(task, "commenter");
    const count = (table: string) =>
      `SELECT '${table}=' || count(*) FROM app.${table} WHERE task_id = '${task.id}';`;
    const both = count("task_comment") + count("task_history");
    for (const who of ["member", "outsider"] as const) {
      const out = acting(who, both);
      expect(out).toContain("task_comment=0");
      expect(out).toContain("task_history=0");
    }
    for (const who of ["reader", "commenter"] as const) {
      const out = acting(who, both);
      expect(out).toContain("task_comment=1");
      expect(out).toContain("task_history=0");
    }
    const add = (table: string, columns: string, values: string) =>
      `INSERT INTO app.${table} (task_id, workspace_id, ${columns}) VALUES ('${task.id}', '${ws.own}', ${values});`;
    expect(acting("reader", add("task_comment", "body", "'x'"))).toContain(
      "row-level security",
    );
    expect(
      acting("commenter", add("task_history", "field", "'title'")),
    ).toContain("row-level security");
    // Nobody rewrites the history or the words of somebody else.
    const rewritten = acting(
      "manager",
      `WITH u AS (UPDATE app.task_history SET field = 'x' WHERE task_id = '${task.id}' RETURNING 1) SELECT 'changed=' || count(*) FROM u;
WITH d AS (DELETE FROM app.task_history WHERE task_id = '${task.id}' RETURNING 1) SELECT 'deleted=' || count(*) FROM d;`,
    );
    expect(rewritten).toContain("changed=0");
    expect(rewritten).toContain("deleted=0");
    expect(
      acting(
        "manager",
        `UPDATE app.task_comment SET body = 'x' WHERE task_id = '${task.id}';`,
      ),
    ).toContain("row-level security");
  });
});
// repeat evidence
