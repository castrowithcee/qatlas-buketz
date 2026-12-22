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
// All three of the editor.
const second = newToken();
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
  method: "GET" | "POST" | "DELETE",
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
  cookie = `buketz.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key = "member") =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-import-${run}@buketz.test', true)`).join(",")};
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
    const [expired, kept, executed] = [
      await upload(),
      await upload(),
      await upload(),
    ];
    sql(
      `UPDATE app.task_import SET expires_at = now() - interval '1 second' WHERE id = '${expired.id}'`,
    );
    sql(
      `UPDATE app.task_import SET status = 'executed', expires_at = NULL WHERE id = '${executed.id}'`,
    );
    // All that a transaction without an account reaches.
    expect(
      acting(
        null,
        `SELECT string_agg(id::text, ',') FROM task_import WHERE workspace_id = '${ws.own}';`,
      ),
    ).toBe(expired.id);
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
          WHERE import_id IN ('${expired.id}', '${kept.id}', '${executed.id}')`,
      ),
    ).toBe([kept.id, executed.id].sort().join(","));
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
