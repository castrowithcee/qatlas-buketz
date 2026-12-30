import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IMPORT_MAX_BYTES } from "@/lib/import/format";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Imports of tasks through the API, and the policies of their tables. Everything is created and
// removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits both projects
  "colleague", // edits the first project
  "commenter", // comments in the first project
  "reader", // reads the first project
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
// All four of the editor.
const second = newToken();
const planner = newToken(); // for mapping and preview, which ask often
const limited = newToken(); // for the second project
const readOnly = newToken();
let cookie = ""; // session of the editor
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);

type Who = Name | { token: string } | "person";
const headersOf = (who: Who): Record<string, string> =>
  who === "person"
    ? { Cookie: cookie, Origin: new URL(baseUrl).origin }
    : {
        Authorization: `Bearer ${typeof who === "string" ? tokens[who].token : who.token}`,
      };
const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  who: Who = "editor",
  body?: string,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      ...headersOf(who),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body,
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
  source: string;
  status: string;
  version: number;
  createdAt: string;
  expiresAt: string;
};
type Page = { data: Import[]; nextCursor: string | null };
const importsOf = (project: string = projects[0]) =>
  `/api/v1/projects/${project}/imports`;
const path = (id: string) => `/api/v1/imports/${id}`;
const SECRET = `Vertraulich ${run}`;
const file = (more: object = {}) => ({
  formatVersion: 1,
  source: "github:acme/website",
  tasks: [
    {
      id: "12",
      title: SECRET,
      status: "In Progress",
      assignee: "mia",
      parent: "fehlt",
      customFields: [{ name: "Aufwand", value: 0 }],
      comments: [
        {
          id: "c1",
          author: "Mia",
          createdAt: "2026-01-02T10:00:00+02:00",
          body: SECRET,
        },
      ],
    },
    { id: "13", title: " Zweite " },
  ],
  ...more,
});
const post = (
  body: object = file(),
  who?: Who,
  project?: string,
  key = randomUUID() as string,
) =>
  send("POST", importsOf(project), who, JSON.stringify(body), {
    "Idempotency-Key": key,
  });
const upload = async (who?: Who, project?: string, body?: object) =>
  ok<Import>(await post(body, who, project), 201);
const discard = ({ id, version }: { id: string; version: number }, who?: Who) =>
  send("DELETE", path(id), who, undefined, { "If-Match": `"${version}"` });
const listed = async (who?: Who, project?: string, query = "?limit=100") =>
  ok<Page>(await send("GET", `${importsOf(project)}${query}`, who));
const count = (table: string) =>
  sql(`SELECT count(*) FROM app.${table} WHERE workspace_id = '${ws.own}'`);
const storedAnswer = (key: string) =>
  sql(`SELECT response_body FROM app.idempotency_key WHERE key = '${key}'`);

/** Runs statements of the runtime role as the account, or for no account at all. */
function acting(who: Name | null, statements: string, token = ""): string {
  return psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${who ? ids[who] : ""}', true) \\g /dev/null
SELECT set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${statements}
COMMIT;`,
  );
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const session = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  cookie = `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key = "member") =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-import-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.editor}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Import 1 ${run}'), ('${ws.other}', 'Import 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["editor", "colleague", "commenter", "reader", "member"] as const).map(
      (n) => member(ws.own, n),
    ),
    member(ws.own, "owner", "owner"),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'P0'), ('${projects[1]}', '${ws.own}', 'P1'), ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(projects[0], ws.own, "editor", "project_editor"),
    projectMember(projects[1], ws.own, "editor", "project_editor"),
    projectMember(projects[0], ws.own, "colleague", "project_editor"),
    projectMember(projects[0], ws.own, "commenter", "project_commenter"),
    projectMember(projects[0], ws.own, "reader", "project_viewer"),
    projectMember(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${[
    ...names.map((n) => [ids[n], tokens[n], "false, NULL, NULL"] as const),
    [ids.editor, second, "false, NULL, NULL"] as const,
    [ids.editor, planner, "false, NULL, NULL"] as const,
    [ids.editor, limited, `false, '{}', '{${projects[1]}}'`] as const,
    [ids.editor, readOnly, "true, NULL, NULL"] as const,
  ]
    .map(
      ([user, token, scope]) =>
        `('${token.id}', '${user}', 'import ${run}', '${token.hash}', '${token.displayPrefix}', ${scope})`,
    )
    .join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}) UNION SELECT '${ids.editor}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("uploading", () => {
  it("keeps the tasks for later and writes none", async () => {
    const key = randomUUID();
    const created = await ok<Import>(
      await post(file(), "editor", projects[0], key),
      201,
    );
    expect(created).toEqual({
      id: created.id,
      projectId: projects[0],
      status: "uploaded",
      errorCode: null,
      taskCount: 2,
      commentCount: 1,
      version: 1,
      createdAt: created.createdAt,
      expiresAt: created.expiresAt,
    });
    expect(Date.parse(created.expiresAt) - Date.parse(created.createdAt)).toBe(
      7 * 24 * 3600 * 1000,
    );
    expect(await ok(await send("GET", path(created.id)))).toEqual({
      ...created,
      source: "github:acme/website",
      summary: null,
      execution: null,
      reconciliation: null,
      csv: null,
    });
    expect(
      JSON.parse(
        sql(
          `SELECT json_agg(json_build_array(number, data) ORDER BY number) FROM app.task_import_item WHERE import_id = '${created.id}'`,
        ),
      ),
    ).toEqual([
      [
        1,
        {
          ...file().tasks[0],
          comments: [
            {
              ...file().tasks[0]!.comments![0],
              createdAt: "2026-01-02T08:00:00.000Z",
            },
          ],
        },
      ],
      [2, { id: "13", title: "Zweite" }],
    ]);
    expect(`${count("task")} ${count("task_origin")}`).toBe("0 0");
    expect(
      sql(
        `SELECT count(*) FROM app.change WHERE workspace_id = '${ws.own}' AND object_id = '${created.id}'`,
      ),
    ).toBe("0");

    // The stored answer carries nothing of the upload, and the repetition creates no second one.
    expect(storedAnswer(key)).not.toMatch(/Vertraulich|acme/);
    expect(
      await ok(await post(file(), "editor", projects[0], key), 201),
    ).toEqual(created);
    expect((await listed()).data).toHaveLength(1);
  });

  it("refuses another version of the format with the next step", async () => {
    // Whatever else is in it.
    for (const body of [file({ formatVersion: 2 }), { formatVersion: 0 }]) {
      const error = await refusal(
        await post(body),
        422,
        "unsupported_format_version",
      );
      expect(error.field).toBe("formatVersion");
      expect(error.next).toContain("format version 1");
    }
    for (const formatVersion of [undefined, "1"]) {
      const error = await refusal(
        await post(file({ formatVersion })),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("formatVersion");
    }
  });

  it("refuses what is too large or wrong and keeps nothing of it", async () => {
    const before = count("task_import");
    const large = "x".repeat(IMPORT_MAX_BYTES);
    // The second is so large that it arrives cut off.
    for (const description of [large, large + large]) {
      const error = await refusal(
        await post(file({ tasks: [{ id: "1", title: "A", description }] })),
        413,
        "too_large",
      );
      expect(error.next).toContain("Split");
    }
    const many = Array.from({ length: 5001 }, (_, i) => ({
      id: String(i),
      title: "T",
    }));
    const tooMany = await refusal(
      await post(file({ tasks: many })),
      400,
      "invalid_request",
    );
    expect(tooMany).toMatchObject({
      field: "tasks",
      message: expect.stringContaining("At most 5000 tasks"),
    });
    const key = randomUUID();
    const wrong = [
      { id: "1", title: SECRET },
      { id: "2", title: "B", description: SECRET, status: "" },
    ];
    const error = await refusal(
      await post(file({ tasks: wrong }), "editor", projects[0], key),
      400,
      "invalid_request",
    );
    expect(error.field).toBe("tasks.1.status");
    expect(storedAnswer(key)).not.toMatch(/Vertraulich|acme/);
    expect(count("task_import")).toBe(before);
  });
});

describe("rights", () => {
  it("need the permission to edit in the project", async () => {
    const before = count("task_import");
    for (const [who, project, status, code] of [
      ["reader", projects[0], 403, "forbidden"],
      ["commenter", projects[0], 403, "forbidden"],
      ["member", projects[0], 404, "not_found"],
      ["outsider", projects[0], 404, "not_found"],
      ["colleague", projects[1], 404, "not_found"],
      ["editor", foreignProject, 404, "not_found"],
      ["editor", randomUUID(), 404, "not_found"],
      [limited, projects[0], 404, "not_found"],
    ] as const) {
      await refusal(await post(file(), who, project), status, code);
      await refusal(await send("GET", importsOf(project), who), status, code);
    }
    await refusal(await post(file(), readOnly), 403, "token_read_only");
    expect(count("task_import")).toBe(before);
  });

  it("show an import only to the token or person that uploaded it", async () => {
    const byToken = await upload("editor");
    const byPerson = await upload("person");
    for (const [found, own, others] of [
      [byToken, "editor", ["person"]],
      [byPerson, "person", ["editor"]],
    ] as const) {
      const strangers: Who[] = [
        ...others,
        second,
        limited,
        "colleague",
        "commenter",
        "reader",
        "owner",
        "member",
        "outsider",
      ];
      const unknown = await (
        await send("GET", path(randomUUID()), "editor")
      ).json();
      for (const who of strangers) {
        const hidden = await send("GET", path(found.id), who);
        expect(hidden.status).toBe(404);
        expect(await hidden.json()).toEqual(unknown);
        await refusal(await discard(found, who), 404, "not_found");
      }
      expect(
        (await ok<Import>(await send("GET", path(found.id), own))).id,
      ).toBe(found.id);
    }
    const idsFor = async (who: Who) =>
      (await listed(who)).data.map(({ id }) => id);
    expect(await idsFor("editor")).toContain(byToken.id);
    expect(await idsFor("editor")).not.toContain(byPerson.id);
    expect(await idsFor("person")).toEqual([byPerson.id]);
    for (const who of [second, "colleague", "owner"] as const) {
      expect(await idsFor(who)).toEqual([]);
    }
  });

  it("end with the permission in the project", async () => {
    const own = await upload("colleague");
    const setRole = (key: string) =>
      sql(
        `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')
          WHERE place_id = '${projects[0]}' AND user_id = '${ids.colleague}'`,
      );
    setRole("project_commenter");
    await refusal(
      await send("GET", path(own.id), "colleague"),
      404,
      "not_found",
    );
    await refusal(await discard(own, "colleague"), 404, "not_found");
    await refusal(
      await send("GET", importsOf(), "colleague"),
      403,
      "forbidden",
    );
    setRole("project_editor");
    await ok(await send("GET", path(own.id), "colleague"));
  });

  it("hold in the database as well", async () => {
    const own = await upload("editor");
    const rows = `SELECT (SELECT count(*) FROM task_import WHERE id = '${own.id}')
      || ' ' || (SELECT count(*) FROM task_import_item WHERE import_id = '${own.id}');`;
    const change = `UPDATE task_import SET source = 'x' WHERE id = '${own.id}';
UPDATE task_import_item SET outcome = 'new' WHERE import_id = '${own.id}';
DELETE FROM task_import_item WHERE import_id = '${own.id}';
DELETE FROM task_import WHERE id = '${own.id}';`;
    expect(acting("editor", rows, tokens.editor.id)).toBe("1 2");
    for (const [who, token] of [
      ["editor", ""],
      ["editor", second.id],
      ["editor", limited.id],
      ["colleague", ""],
      ["reader", ""],
      ["owner", ""],
      ["outsider", ""],
      [null, ""],
    ] as const) {
      expect(acting(who, rows, token), `${who} ${token}`).toBe("0 0");
      acting(who, change, token);
    }
    expect(
      sql(
        `SELECT source || ' ' || version FROM app.task_import WHERE id = '${own.id}'`,
      ),
    ).toBe("github:acme/website 1");
    expect(
      sql(
        `SELECT count(*) || ' ' || count(outcome) FROM app.task_import_item WHERE import_id = '${own.id}'`,
      ),
    ).toBe("2 0");
    const insert = (who: Name, by: Name, project: string) =>
      acting(
        who,
        `INSERT INTO task_import (workspace_id, project_id, created_by, source, format_version, task_count, comment_count)
  VALUES ('${ws.own}', '${project}', '${ids[by]}', 'x', 1, 0, 0);`,
      );
    for (const [who, by, project] of [
      ["reader", "reader", projects[0]],
      ["colleague", "editor", projects[0]],
      ["colleague", "colleague", projects[1]],
    ] as const) {
      expect(insert(who, by, project)).toContain("row-level security");
    }
    expect(
      acting(
        "colleague",
        `INSERT INTO task_import_item (import_id, workspace_id, number, data) VALUES ('${own.id}', '${ws.own}', 9, '{}');`,
      ),
    ).toContain("row-level security");
  });
});

describe("the list", () => {
  it("pages through the own imports of the project, the last one first", async () => {
    const made: string[] = [];
    for (const source of ["a", "b", "c"]) {
      made.unshift((await upload(second, projects[1], file({ source }))).id);
    }
    const first = await listed(second, projects[1], "?limit=2");
    expect(first.data).toEqual([
      {
        id: made[0],
        source: "c",
        status: "uploaded",
        taskCount: 2,
        version: 1,
      },
      {
        id: made[1],
        source: "b",
        status: "uploaded",
        taskCount: 2,
        version: 1,
      },
    ]);
    const rest = await listed(
      second,
      projects[1],
      `?limit=2&fields=id&cursor=${encodeURIComponent(first.nextCursor!)}`,
    );
    expect(rest).toEqual({ data: [{ id: made[2] }], nextCursor: null });
    expect((await listed(limited, projects[1])).data).toEqual([]);
  });
});

describe("discarding", () => {
  it("deletes the import with everything uploaded, against its version", async () => {
    const own = await upload();
    await refusal(await send("DELETE", path(own.id)), 400, "invalid_request");
    const conflict = await refusal(
      await discard({ ...own, version: 7 }),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(1);
    expect((await discard(own)).status).toBe(204);
    await refusal(await send("GET", path(own.id)), 404, "not_found");
    await refusal(await discard(own), 404, "not_found");
    expect(
      sql(
        `SELECT count(*) FROM app.task_import_item WHERE import_id = '${own.id}'`,
      ),
    ).toBe("0");
  });
});

describe("the cleanup", () => {
  it("deletes what was not executed in time and nothing else", async () => {
    const [expired, kept, executed, ownerless] = [
      await upload(),
      await upload(),
      await upload(),
      await upload(),
    ];
    const gone = randomUUID();
    sql(
      `UPDATE app.task_import SET expires_at = now() - interval '1 second' WHERE id = '${expired.id}'`,
    );
    sql(
      `UPDATE app.task_import SET status = 'executed', expires_at = NULL WHERE id IN ('${executed.id}', '${ownerless.id}')`,
    );
    sql(
      `INSERT INTO app.auth_user (id, name, email, email_verified, locked_at, deleted_at) VALUES ('${gone}', 'Weg', 'deleted:${gone}', false, now(), now())`,
    );
    sql(
      `UPDATE app.task_import SET created_by = '${gone}', created_by_token = NULL WHERE id = '${ownerless.id}'`,
    );
    // All that a transaction without an account reaches.
    expect(
      acting(
        null,
        `SELECT string_agg(id::text, ',' ORDER BY id::text) FROM task_import WHERE workspace_id = '${ws.own}';`,
      ),
    ).toBe([expired.id, ownerless.id].sort().join(","));
    const job = psql(
      "buketz_app",
      "INSERT INTO job (type) VALUES ('imports.cleanup') RETURNING id",
    );
    expect(
      await waitFor(
        async () => sql(`SELECT status FROM app.job WHERE id = ${job}`),
        (status) => status === "done",
        30_000,
        500,
      ),
    ).toBe("done");
    expect(
      sql(
        `SELECT string_agg(DISTINCT import_id::text, ',' ORDER BY import_id::text) FROM app.task_import_item
          WHERE import_id IN ('${expired.id}', '${kept.id}', '${executed.id}', '${ownerless.id}')`,
      ),
    ).toBe([kept.id, executed.id].sort().join(","));
    sql(`DELETE FROM app.auth_user WHERE id = '${gone}'`);
  });
});

describe("the origin of tasks and comments", () => {
  const originOf = (task: string) =>
    `SELECT COALESCE(string_agg(project_id || ' ' || kind || ' ' || origin_id, ',' ORDER BY project_id, kind DESC), '')
       FROM task_origin WHERE task_id = '${task}';`;
  const insert = (
    task: string,
    project: string,
    origin: string,
    comment?: string,
  ) =>
    `INSERT INTO task_origin (workspace_id, project_id, source, origin_id, task_id, comment_id)
  VALUES ('${ws.own}', '${project}', 'csv', '${origin}', '${task}', ${comment ? `'${comment}'` : "NULL"});`;
  /** A task in both projects with a comment. */
  async function createTask() {
    const task = await ok<{ id: string; version: number }>(
      await send(
        "POST",
        `/api/v1/projects/${projects[0]}/tasks`,
        "editor",
        JSON.stringify({ title: "Importiert" }),
      ),
      201,
    );
    sql(
      `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task.id}', '${projects[1]}', '${ws.own}')`,
    );
    const comment = await ok<{ id: string }>(
      await send(
        "POST",
        `/api/v1/tasks/${task.id}/comments`,
        "editor",
        JSON.stringify({ body: "Hallo" }),
      ),
      201,
    );
    return { ...task, comment: comment.id };
  }

  it("is unique within project, source and kind, and only editors add it", async () => {
    const task = await createTask();
    const other = await createTask();
    expect(
      acting(
        "editor",
        insert(task.id, projects[0], "1") +
          insert(task.id, projects[1], "1") +
          insert(task.id, projects[0], "1", task.comment),
      ),
    ).toBe("");
    expect(acting("editor", insert(other.id, projects[0], "1"))).toContain(
      "task_origin_pkey",
    );
    for (const [who, statement] of [
      ["reader", insert(other.id, projects[0], "2")],
      ["commenter", insert(other.id, projects[0], "2")],
      ["colleague", insert(other.id, projects[1], "2")],
      ["outsider", insert(other.id, projects[0], "2")],
      // The comment belongs to another task.
      ["editor", insert(other.id, projects[0], "2", task.comment)],
    ] as const) {
      expect(acting(who, statement), who).toContain("row-level security");
    }
    // Nobody changes or removes an entry.
    acting(
      "editor",
      `UPDATE task_origin SET origin_id = 'x' WHERE task_id = '${task.id}'; DELETE FROM task_origin WHERE task_id = '${task.id}';`,
    );

    const here = `${projects[0]} task 1,${projects[0]} comment 1`;
    const both = [here, `${projects[1]} task 1`];
    if (projects[1] < projects[0]) both.reverse();
    expect(acting("editor", originOf(task.id))).toBe(both.join(","));
    for (const who of ["colleague", "commenter", "reader"] as const) {
      expect(acting(who, originOf(task.id)), who).toBe(here);
    }
    for (const who of ["member", "outsider", null] as const) {
      expect(acting(who, originOf(task.id)), `${who}`).toBe("");
    }
  });

  it("stays while the task is in the trash and goes when it is deleted for good", async () => {
    const task = await createTask();
    acting(
      "editor",
      insert(task.id, projects[0], "t") +
        insert(task.id, projects[0], "t", task.comment),
    );
    await ok(
      await send("DELETE", `/api/v1/tasks/${task.id}`, "editor", undefined, {
        "If-Match": String(task.version),
      }),
    );
    // Only for those who can open the trash of the project.
    const here = `${projects[0]} task t,${projects[0]} comment t`;
    expect(acting("colleague", originOf(task.id))).toBe(here);
    expect(acting("reader", originOf(task.id))).toBe("");
    expect(
      acting("colleague", `SELECT count(*) FROM task WHERE id = '${task.id}';`),
    ).toBe("0");

    sql(
      `UPDATE app.task SET deleted_at = now() - interval '31 days' WHERE id = '${task.id}'`,
    );
    expect(acting(null, `DELETE FROM task WHERE id = '${task.id}';`)).toBe("");
    expect(sql(`SELECT count(*) FROM app.task WHERE id = '${task.id}'`)).toBe(
      "0",
    );
    expect(
      sql(`SELECT count(*) FROM app.task_origin WHERE task_id = '${task.id}'`),
    ).toBe("0");
  });

  it("goes when the task leaves the project", async () => {
    const task = await createTask();
    acting(
      "editor",
      insert(task.id, projects[0], "g") + insert(task.id, projects[1], "g"),
    );
    acting(
      "editor",
      `DELETE FROM task_project WHERE task_id = '${task.id}' AND project_id = '${projects[0]}';`,
    );
    expect(
      sql(
        `SELECT project_id FROM app.task_origin WHERE task_id = '${task.id}'`,
      ),
    ).toBe(projects[1]);
  });
});

// What the source below names and what there is in Qatlas One.
const catalog = {
  open: randomUUID(),
  inactive: randomUUID(),
  web: randomUUID(),
  size: randomUUID(), // single_select
  small: randomUUID(),
  large: randomUUID(),
  channel: randomUUID(), // multi_select
  print: randomUUID(),
  effort: randomUUID(), // number
  checked: randomUUID(), // checkbox
  reviewer: randomUUID(), // person
  archived: randomUUID(),
  ofProject: randomUUID(), // carried by the project itself, not by its tasks
  elsewhere: randomUUID(), // only in the second project
};
const hiddenProject = randomUUID();
const hiddenTitle = `Verborgen ${run}`;
const task = Object.fromEntries(
  [
    "same",
    "different",
    "trashed",
    "waiting",
    "waited",
    "child",
    "stranger",
    "middle",
    "above",
  ].map((name) => [name, randomUUID()]),
) as Record<string, string>;
const SOURCE = "github:acme/app";

function createCatalog() {
  const field = (id: string, name: string, type: string, more = "false") =>
    `('${id}', '${ws.own}', '${name}', '${type}', ${more})`;
  const bound = (id: string, project: string, target = "task") =>
    `('${ws.own}', '${project}', '${id}', '${target}', 1)`;
  const insertTask = (id: string, project: string, title: string) =>
    `WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${project}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', '${title}', '${catalog.open}' FROM assigned;`;
  const origin = (id: string, of: string, comment = "NULL") =>
    `INSERT INTO app.task_origin (workspace_id, project_id, source, origin_id, task_id, comment_id)
  VALUES ('${ws.own}', '${projects[0]}', '${SOURCE}', '${of}', '${id}', ${comment});`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.task_status (id, workspace_id, name, position, category, active) VALUES
  ('${catalog.open}', '${ws.own}', 'Todo', 10, 'open', true),
  ('${catalog.inactive}', '${ws.own}', 'Alt', 11, 'open', false);
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${catalog.web}', '${ws.own}', 'Web', 1, 'red');
INSERT INTO app.field_definition (id, workspace_id, name, type, archived) VALUES
  ${[
    field(catalog.size, "Größe", "single_select"),
    field(catalog.channel, "Kanal", "multi_select"),
    field(catalog.effort, "Aufwand", "number"),
    field(catalog.checked, "Geprüft", "checkbox"),
    field(catalog.reviewer, "Prüfer", "person"),
    field(catalog.archived, "Archiv", "text", "true"),
    field(catalog.ofProject, "Budget", "number"),
    field(catalog.elsewhere, "Anderswo", "text"),
  ].join(",")};
INSERT INTO app.field_option (id, workspace_id, definition_id, name, position, color) VALUES
  ('${catalog.small}', '${ws.own}', '${catalog.size}', 'Klein', 1, 'red'),
  ('${catalog.large}', '${ws.own}', '${catalog.size}', 'Groß', 2, 'red'),
  ('${catalog.print}', '${ws.own}', '${catalog.channel}', 'Print', 1, 'red');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES
  ${[
    ...[
      catalog.size,
      catalog.channel,
      catalog.effort,
      catalog.checked,
      catalog.reviewer,
      catalog.archived,
    ].map((id) => bound(id, projects[0])),
    bound(catalog.ofProject, projects[0], "project"),
    bound(catalog.elsewhere, projects[1]),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${hiddenProject}', '${ws.own}', '${hiddenTitle}');
${["same", "different", "trashed", "waiting", "waited", "child"]
  .map((name) => insertTask(task[name]!, projects[0], `Titel ${name}`))
  .join("\n")}
${insertTask(task.stranger!, projects[0], "Von Hand")}
${insertTask(task.middle!, hiddenProject, hiddenTitle)}
${insertTask(task.above!, hiddenProject, hiddenTitle)}
${["same", "different", "trashed", "waiting", "waited", "child"].map((name) => origin(task[name]!, name)).join("\n")}
INSERT INTO app.task_label (task_id, label_id, workspace_id) VALUES ('${task.same}', '${catalog.web}', '${ws.own}');
UPDATE app.task SET assignee_id = '${ids.colleague}', description = 'Text', planned_date = '2026-01-02',
  deadline_at = '2026-01-03T10:00:00Z', deadline_time_zone = 'Europe/Berlin' WHERE id = '${task.same}';
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, number_value) VALUES
  ('${ws.own}', '${catalog.effort}', 'number', '${task.same}', 0),
  ('${ws.own}', '${catalog.effort}', 'number', '${task.different}', 0);
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, option_ids) VALUES
  ('${ws.own}', '${catalog.channel}', 'multi_select', '${task.same}', '{${catalog.print}}');
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id) VALUES
  ('${task.same}', '${task.stranger}', '${ws.own}'), ('${task.different}', '${task.stranger}', '${ws.own}'),
  ('${task.waiting}', '${task.middle}', '${ws.own}'), ('${task.middle}', '${task.waited}', '${ws.own}');
INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES ('${task.child}', '${task.above}', '${ws.own}');
INSERT INTO app.task_comment (id, task_id, workspace_id, body) VALUES ('${task.same}', '${task.same}', '${ws.own}', 'K');
${origin(task.same!, "c1", `'${task.same}'`)}
UPDATE app.task SET deleted_at = now() WHERE id = '${task.trashed}';`,
  );
  expect(out).not.toContain("ERROR");
}

type Entry = {
  kind: string;
  field?: string | null;
  source: string;
  target: string | null;
  decided?: boolean;
};
type Item = {
  number: number;
  id: string;
  title: string;
  outcome: string;
  taskId: string | null;
  changes: { field: string; oldValue: unknown; newValue: unknown }[];
  unmapped: {
    field: string;
    name: string | null;
    value: unknown;
    reason: string;
    message: string | null;
  }[];
  errors: { code: string; field: string; references: string[] }[];
  comments: { id: string; outcome: string }[];
};
const start = (tasks: object[], who: Who = planner) =>
  upload(who, projects[0], { formatVersion: 1, source: SOURCE, tasks });
const mapping = async (id: string, query = "?limit=100", who: Who = planner) =>
  ok<{ data: Entry[]; nextCursor: string | null; version: number }>(
    await send("GET", `${path(id)}/mapping${query}`, who),
  );
const map = (
  of: { id: string; version: number },
  entries: Entry[],
  who: Who = planner,
  headers: Record<string, string> = {},
) =>
  send(
    "PATCH",
    `${path(of.id)}/mapping`,
    who,
    JSON.stringify({ version: of.version, entries }),
    headers,
  );
const request = (
  of: { id: string; version: number },
  who: Who = planner,
  headers: Record<string, string> = {},
) =>
  send("POST", `${path(of.id)}/preview`, who, undefined, {
    "If-Match": `"${of.version}"`,
    ...headers,
  });
const PREVIEW_FIELDS =
  "number,id,title,outcome,taskId,changes,unmapped,errors,comments";
const preview = (id: string, query = "", who: Who = planner) =>
  send(
    "GET",
    `${path(id)}/preview?limit=100&fields=${PREVIEW_FIELDS}${query}`,
    who,
  );
type Previewed = Import & { summary: Record<string, number> | null };
const statusOf = (id: string) =>
  sql(
    `SELECT status || ' ' || version FROM app.task_import WHERE id = '${id}'`,
  );
/** Requests the preview and waits until the worker is done with it. */
async function previewed(of: { id: string; version: number }) {
  const requested = await ok<Import>(await request(of));
  expect(requested.status).toBe("previewing");
  await waitFor(
    async () => statusOf(of.id),
    (status) => !status.startsWith("previewing"),
    60_000,
    300,
  );
  const state = await ok<Previewed>(await send("GET", path(of.id), planner));
  expect(state.status).toBe("previewed");
  return state;
}
const itemsOf = async (id: string, query = "") =>
  (await ok<{ data: Item[] }>(await preview(id, query))).data;
/** Runs a job of the worker for an import as it was at the version. */
async function runJob(importId: string, version: number, tokenId: string) {
  const payload = JSON.stringify({
    actor: { accountId: ids.editor, tokenId },
    importId,
    version,
  });
  const job = psql(
    "buketz_app",
    `INSERT INTO job (type, payload) VALUES ('imports.preview', '${payload}') RETURNING id`,
  );
  return waitFor(
    async () =>
      sql(`SELECT status || ' ' || attempts FROM app.job WHERE id = ${job}`),
    (status) => !/queued|running/.test(status),
    30_000,
    300,
  );
}
/** Everything a preview must leave as it is. */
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

describe("the mapping", () => {
  const tasks = [
    {
      id: "m1",
      title: SECRET,
      status: "todo",
      type: "Epic",
      labels: ["web", "Neu"],
      assignee: "colleague",
      customFields: [
        { name: "größe", value: "Klein" },
        { name: "Aufwand", value: 3 },
        { name: "Archiv", value: "x" },
        { name: "Budget", value: 1 },
      ],
    },
    { id: "m2", title: "B", status: "Alt", assignee: "reader" },
  ];
  beforeAll(createCatalog);

  it("suggests what has the same name and can be chosen in the project", async () => {
    const own = await start(tasks);
    const all = await mapping(own.id);
    expect(all).toEqual({
      data: [
        ["status", null, "Alt", null],
        ["status", null, "todo", catalog.open],
        ["type", null, "Epic", null],
        ["label", null, "Neu", null],
        ["label", null, "web", catalog.web],
        ["field", null, "Archiv", null],
        ["field", null, "Aufwand", catalog.effort],
        ["field", null, "Budget", null],
        ["field", null, "größe", catalog.size],
        ["option", "größe", "Klein", catalog.small],
        ["person", null, "colleague", ids.colleague],
        ["person", null, "reader", null],
      ].map(([kind, field, source, target]) => ({
        kind,
        field,
        source,
        target,
        decided: false,
      })),
      nextCursor: null,
      version: 1,
    });
    const paged: Entry[] = [];
    let cursor = "";
    do {
      const page = await mapping(own.id, `?limit=5${cursor}`);
      paged.push(...page.data);
      cursor = page.nextCursor
        ? `&cursor=${encodeURIComponent(page.nextCursor)}`
        : "";
    } while (cursor);
    expect(paged).toEqual(all.data);
  });

  it("takes decisions against its version and stores nothing of the source elsewhere", async () => {
    const own = await start(tasks);
    const key = randomUUID();
    const changed = await ok<Import>(
      await map(
        own,
        [
          { kind: "status", source: "todo", target: null },
          { kind: "type", source: "Epic", target: await typeId() },
          {
            kind: "option",
            field: "größe",
            source: "Klein",
            target: catalog.large.toUpperCase(),
          },
        ],
        planner,
        { "Idempotency-Key": key },
      ),
    );
    expect(changed).toMatchObject({ status: "uploaded", version: 2 });
    expect(storedAnswer(key)).not.toMatch(/Epic|Klein|größe|acme|Vertraulich/);
    const { data } = await mapping(own.id);
    expect(
      data
        .filter(({ decided }) => decided)
        .map(({ source, target }) => [source, target]),
    ).toEqual([
      ["todo", null],
      ["Epic", await typeId()],
      ["Klein", catalog.large],
    ]);
    const conflict = await refusal(
      await map(own, [{ kind: "label", source: "Neu", target: null }]),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(2);
  });
  const typeId = async () =>
    sql(
      `SELECT id FROM app.task_type WHERE workspace_id = '${ws.own}' AND name = 'Aufgabe'`,
    );

  it("refuses every target that cannot be chosen in the same words", async () => {
    const own = await start(tasks);
    const foreignStatus = sql(
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.other}' LIMIT 1`,
    );
    for (const [entry, wrong] of [
      [
        { kind: "status", source: "todo" },
        [catalog.inactive, foreignStatus, catalog.web],
      ],
      [
        { kind: "field", source: "größe" },
        [catalog.archived, catalog.ofProject, catalog.elsewhere],
      ],
      [
        { kind: "option", field: "größe", source: "Klein" },
        [catalog.print, catalog.size],
      ],
      [
        { kind: "person", source: "reader" },
        [ids.reader, ids.commenter, ids.member, ids.outsider],
      ],
    ] as const) {
      const messages = new Set<string>();
      for (const target of [randomUUID(), ...wrong]) {
        const error = await refusal(
          await map(own, [{ ...entry, target }]),
          400,
          "invalid_request",
        );
        expect(error.field).toBe("entries.0.target");
        messages.add(error.message);
      }
      expect(messages.size, entry.kind).toBe(1);
    }
    const unknown = await refusal(
      await map(own, [{ kind: "label", source: SECRET, target: null }]),
      400,
      "invalid_request",
    );
    expect(unknown.field).toBe("entries.0.source");
    expect(JSON.stringify(unknown)).not.toContain(SECRET);
    expect(statusOf(own.id)).toBe("uploaded 1");
  });

  it("and the preview are only for whoever uploaded the import", async () => {
    const own = await start(tasks);
    const unknown = { id: randomUUID() as string, version: 1 };
    const calls = [
      (of: typeof unknown, who: Who) =>
        send("GET", `${path(of.id)}/mapping`, who),
      (of: typeof unknown, who: Who) =>
        map(of, [{ kind: "type", source: "Epic", target: null }], who),
      (of: typeof unknown, who: Who) => request(of, who),
      (of: typeof unknown, who: Who) => preview(of.id, "", who),
    ];
    for (const call of calls) {
      const expected = await (await call(unknown, planner)).json();
      for (const who of [
        "person",
        limited,
        "colleague",
        "commenter",
        "reader",
        "owner",
        "member",
        "outsider",
      ] as const) {
        const hidden = await call(own, who);
        expect(hidden.status).toBe(404);
        expect(await hidden.json()).toEqual(expected);
      }
    }
    await refusal(await request(own, readOnly), 403, "token_read_only");
    expect(statusOf(own.id)).toBe("uploaded 1");
  });
});

describe("the preview", () => {
  const byId = (items: Item[]) =>
    Object.fromEntries(items.map((item) => [item.id, item]));

  it("tells every outcome and writes nothing", async () => {
    const own = await start([
      {
        id: "neu",
        title: "Neu",
        status: "Todo",
        priority: "none",
        parent: "same",
        blockedBy: ["different"],
        customFields: [
          { name: "Aufwand", value: 0 },
          { name: "Geprüft", value: false },
          { name: "Größe", value: null },
          { name: "Prüfer", value: "colleague" },
        ],
        comments: [
          {
            id: "c2",
            author: "Mia",
            createdAt: "2026-01-02T10:00:00Z",
            body: "K",
          },
        ],
      },
      {
        id: "same",
        title: "Titel same",
        description: "Text",
        status: "Todo",
        type: null,
        labels: ["Web"],
        assignee: "colleague",
        planned: { date: "2026-01-02" },
        deadline: {
          at: "2026-01-03T11:00:00+01:00",
          timeZone: "Europe/Berlin",
        },
        milestone: false,
        parent: null,
        customFields: [
          { name: "Aufwand", value: 0 },
          { name: "Kanal", value: ["Print"] },
          { name: "Geprüft", value: null },
        ],
        comments: ["c1", "c3"].map((id) => ({
          id,
          author: "Mia",
          createdAt: "2026-01-02T10:00:00Z",
          body: "K",
        })),
      },
      {
        id: "different",
        title: "Anders",
        priority: "high",
        labels: ["Web", "Fremd"],
        assignee: "Unbekannt",
        blockedBy: [],
        customFields: [
          { name: "Aufwand", value: null },
          { name: "Geprüft", value: "ja" },
          { name: "Kanal", value: ["Print", "Funk"] },
          { name: "Größe", value: "Riesig" },
        ],
      },
      { id: "trashed", title: "Anders", status: "Nie" },
      { id: "child", title: "Titel child", parent: null },
    ]);
    const before = written();
    const state = await previewed(own);
    expect(written()).toBe(before);
    expect(state.summary).toEqual({
      new: 1,
      same: 1,
      different: 2,
      trashed: 1,
      invalid: 0,
      newComments: 2,
      importedComments: 1,
      unmapped: 6,
      errors: 0,
    });

    const raw = await (await preview(own.id)).text();
    for (const hidden of [hiddenTitle, hiddenProject, task.above!]) {
      expect(raw).not.toContain(hidden);
    }
    const list = await itemsOf(own.id);
    expect(list.map(({ number }) => number)).toEqual([1, 2, 3, 4, 5]);
    const items = byId(list);
    const refer = (originId: string | null, taskId: string | null) => ({
      originId,
      taskId,
      hidden: false,
    });
    const lost = (
      field: string,
      name: string | null,
      value: unknown,
      message: string | null = null,
    ) => ({
      field,
      name,
      value,
      reason: message ? "invalid_value" : "not_mapped",
      message,
    });
    expect(items.neu).toEqual({
      number: 1,
      id: "neu",
      title: "Neu",
      outcome: "new",
      taskId: null,
      changes: [
        ["title", "Neu"],
        ["status", catalog.open],
        [`customFields.${catalog.effort}`, 0],
        [`customFields.${catalog.checked}`, false],
        [`customFields.${catalog.reviewer}`, ids.colleague],
        ["parent", refer("same", task.same!)],
        ["blockedBy", [refer("different", task.different!)]],
      ].map(([field, newValue]) => ({ field, oldValue: null, newValue })),
      unmapped: [],
      errors: [],
      comments: [{ id: "c2", outcome: "new" }],
    });
    // It waits for another task in Qatlas One, which the source does not mention.
    expect(items.same).toMatchObject({
      outcome: "same",
      taskId: task.same,
      changes: [],
      comments: [
        { id: "c1", outcome: "imported" },
        { id: "c3", outcome: "new" },
      ],
    });
    expect(items.different).toMatchObject({
      outcome: "different",
      changes: [
        { field: "title", oldValue: "Titel different", newValue: "Anders" },
        { field: "priority", oldValue: "none", newValue: "high" },
        { field: "labels", oldValue: [], newValue: [catalog.web] },
        {
          field: `customFields.${catalog.effort}`,
          oldValue: 0,
          newValue: null,
        },
        {
          field: `customFields.${catalog.channel}`,
          oldValue: null,
          newValue: [catalog.print],
        },
        {
          field: "blockedBy",
          oldValue: [refer(null, task.stranger!)],
          newValue: [],
        },
      ],
      unmapped: [
        lost("assignee", null, "Unbekannt"),
        lost("labels", null, "Fremd"),
        lost("customFields", "Geprüft", "ja", "Expected true or false."),
        lost("customFields", "Kanal", "Funk"),
        lost("customFields", "Größe", "Riesig"),
      ],
    });
    expect(items.trashed).toMatchObject({
      outcome: "trashed",
      taskId: task.trashed,
      changes: [],
      unmapped: [lost("status", null, "Nie")],
    });
    // Only that there is one.
    expect(items.child).toMatchObject({
      outcome: "different",
      changes: [
        {
          field: "parent",
          oldValue: { originId: null, taskId: null, hidden: true },
          newValue: null,
        },
      ],
    });
    expect(
      (await itemsOf(own.id, "&outcome=different")).map(({ id }) => id),
    ).toEqual(["different", "child"]);
  });

  it("reports cycles and missing references, also through what is hidden", async () => {
    const own = await start([
      { id: "a", title: "A", parent: "b", blockedBy: ["a"] },
      { id: "b", title: "B", parent: "a", blockedBy: ["fehlt", "trashed"] },
      { id: "c", title: "C", parent: "fehlt", blockedBy: ["same"] },
      // waiting waits for a hidden task, and that one for this.
      { id: "waited", title: "Titel waited", blockedBy: ["waiting"] },
      { id: "d", title: "D", blockedBy: ["waiting"] },
    ]);
    const state = await previewed(own);
    expect(state.summary).toMatchObject({ new: 1, invalid: 4, errors: 6 });
    const items = await itemsOf(own.id);
    expect(items.map(({ id, errors }) => [id, errors])).toEqual([
      [
        "a",
        [
          { code: "cycle", field: "parent", references: ["b"] },
          { code: "cycle", field: "blockedBy", references: ["a"] },
        ],
      ],
      [
        "b",
        [
          { code: "cycle", field: "parent", references: ["a"] },
          {
            code: "missing_reference",
            field: "blockedBy",
            references: ["fehlt"],
          },
        ],
      ],
      [
        "c",
        [{ code: "missing_reference", field: "parent", references: ["fehlt"] }],
      ],
      [
        "waited",
        [{ code: "cycle", field: "blockedBy", references: ["waiting"] }],
      ],
      ["d", []],
    ]);
    expect(items[1]!.unmapped).toEqual([
      {
        field: "blockedBy",
        name: null,
        value: "trashed",
        reason: "trashed",
        message: null,
      },
    ]);
    const raw = JSON.stringify(items);
    for (const hidden of [hiddenTitle, hiddenProject, task.middle!]) {
      expect(raw).not.toContain(hidden);
    }
  });

  it("follows the mapping and does not count once that changes", async () => {
    const own = await start([
      { id: "x", title: "X", status: "Todo", labels: ["Fremd"] },
    ]);
    await refusal(await preview(own.id), 409, "conflict");
    const mapped = await ok<Import>(
      await map(own, [
        { kind: "status", source: "Todo", target: null },
        { kind: "label", source: "Fremd", target: catalog.web },
      ]),
    );
    const key = randomUUID();
    await ok(await request(mapped, planner, { "Idempotency-Key": key }));
    // The repetition adds no second job.
    await ok(await request(mapped, planner, { "Idempotency-Key": key }));
    expect(
      sql(
        `SELECT count(*) FROM app.job WHERE type = 'imports.preview' AND payload->>'importId' = '${own.id}'`,
      ),
    ).toBe("1");
    await waitFor(
      async () => statusOf(own.id),
      (status) => status === "previewed 4",
      60_000,
      300,
    );
    const [item] = await itemsOf(own.id);
    expect(item).toMatchObject({
      changes: [
        { field: "title", newValue: "X" },
        { field: "labels", newValue: [catalog.web] },
      ],
      unmapped: [{ field: "status", value: "Todo", reason: "not_mapped" }],
    });
    await refusal(await request(mapped), 409, "version_conflict");

    const again = await ok<Import>(
      await map({ id: own.id, version: 4 }, [
        { kind: "status", source: "Todo", target: catalog.open },
      ]),
    );
    expect(again).toMatchObject({ status: "uploaded", version: 5 });
    expect(
      (await ok<Previewed>(await send("GET", path(own.id), planner))).summary,
    ).toBeNull();
    await refusal(await preview(own.id), 409, "conflict");
  });

  it("loses against a newer mapping and can be requested again when it got stuck", async () => {
    const own = await start([{ id: "x", title: "X" }]);
    // As if the mapping changed after the preview of version 1 had started.
    expect(await runJob(own.id, 1, planner.id)).toBe("done 1");
    expect(statusOf(own.id)).toBe("uploaded 1");
    sql(
      `UPDATE app.task_import SET status = 'previewing' WHERE id = '${own.id}'`,
    );
    expect(await runJob(own.id, 1, planner.id)).toBe("done 1");
    expect(statusOf(own.id)).toBe("previewing 2");
    expect(
      sql(
        `SELECT count(outcome) FROM app.task_import_item WHERE import_id = '${own.id}'`,
      ),
    ).toBe("0");
    expect((await previewed({ id: own.id, version: 2 })).summary?.new).toBe(1);
  });

  it("ends silently without the token, the permission or the import", async () => {
    const own = await start([{ id: "x", title: "X" }], second);
    sql(
      `UPDATE app.task_import SET status = 'previewing' WHERE id = '${own.id}'`,
    );
    const setRole = (key: string) =>
      sql(
        `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')
          WHERE place_id = '${projects[0]}' AND user_id = '${ids.editor}'`,
      );
    // Another token of the account.
    expect(await runJob(own.id, 2, planner.id)).toBe("done 1");
    setRole("project_commenter");
    expect(await runJob(own.id, 2, second.id)).toBe("done 1");
    setRole("project_editor");
    sql(
      `UPDATE app.api_token SET revoked_at = now() WHERE id = '${second.id}'`,
    );
    expect(await runJob(own.id, 2, second.id)).toBe("done 1");
    expect(statusOf(own.id)).toBe("previewing 2");
    expect(await runJob(randomUUID(), 1, planner.id)).toBe("done 1");
  });

  it("says when it could not be made and can be requested again", async () => {
    const own = await start([{ id: "x", title: "X" }]);
    const setLabels = (value: string) =>
      sql(
        `UPDATE app.task_import_item SET data = data || '{"labels": ${value}}' WHERE import_id = '${own.id}'`,
      );
    setLabels("5");
    const requested = await ok<Import>(await request(own));
    const job = `type = 'imports.preview' AND payload->>'importId' = '${own.id}'`;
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
      300,
    );
    sql(`DELETE FROM app.job WHERE ${job}`);
    const state = await ok<Previewed>(await send("GET", path(own.id), planner));
    expect(state).toMatchObject({
      status: "failed",
      errorCode: "internal",
      summary: null,
      version: requested.version + 1,
    });
    setLabels("[]");
    expect((await previewed(state)).summary?.new).toBe(1);
  });

  it("goes through a large import in parts", async () => {
    const own = await start(
      Array.from({ length: 450 }, (_, i) => ({
        id: `g${i}`,
        title: `G ${i}`,
        blockedBy: i > 0 ? [`g${i - 1}`] : [],
        comments: [
          {
            id: `g${i}`,
            author: "Mia",
            createdAt: "2026-01-02T10:00:00Z",
            body: "K",
          },
        ],
      })),
    );
    expect((await previewed(own)).summary).toMatchObject({
      new: 450,
      newComments: 450,
      errors: 0,
    });
    const first = await ok<{ data: object[]; nextCursor: string }>(
      await send("GET", `${path(own.id)}/preview?limit=1`, planner),
    );
    expect(first.data).toEqual([
      { number: 1, id: "g0", title: "G 0", outcome: "new", taskId: null },
    ]);
    const second = await ok<{ data: { number: number }[] }>(
      await send(
        "GET",
        `${path(own.id)}/preview?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`,
        planner,
      ),
    );
    expect(second.data[0]!.number).toBe(2);
  });
});
