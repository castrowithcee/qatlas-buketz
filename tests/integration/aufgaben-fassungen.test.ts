import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Earlier versions of title and description, through the API. Everything is created and removed
// with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits the project
  "commenter", // comments in the project
  "reader", // reads the project
  "auditor", // own role: sees the history, may not edit
  "writer", // own role: edits, may not see the history
  "member", // member of the workspace without a project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const readOnly = createApiTokenValue(); // of the editor
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const foreignProject = randomUUID();
const roles = { auditor: randomUUID(), writer: randomUUID() };
const field = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Author = {
  type: string;
  tokenName: string | null;
  account: { id: string; name: string } | null;
};
type Version = {
  number: number;
  title: string;
  description: string;
  author: Author | null;
  actors: Author[];
  createdAt: string | null;
};
type Comparison = {
  from: number;
  to: number;
  unified: string;
  blocks: { lines: { type: string; text: string }[] }[];
};
type Page<T> = { data: T[]; nextCursor: string | null };
type Task = {
  id: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  customFields: Record<string, unknown>;
  version: number;
};

const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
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
const path = ({ id }: { id: string }) => `/api/v1/tasks/${id}`;
const versions = (task: Task) => `${path(task)}/versions`;
const restoreUrl = (task: Task, number: number) =>
  `${versions(task)}/${number}/restore`;
const create = async (title: string, more: object = {}) =>
  ok<Task>(
    await request("POST", `/api/v1/projects/${project}/tasks`, "editor", {
      title,
      ...more,
    }),
    201,
  );
const change = async (task: Task, body: object) =>
  ok<Task>(
    await request("PATCH", path(task), "editor", {
      version: task.version,
      ...body,
    }),
  );
const listed = async (task: Task, query = "?fields=number,title,description") =>
  (await ok<Page<Version>>(await request("GET", `${versions(task)}${query}`)))
    .data;
const agent = (who: Name): Author => ({
  type: "agent",
  tokenName: `fas ${who} ${run}`,
  account: { id: ids[who], name: `Konto ${who}` },
});

/** Runs SQL as the runtime role for an account that acts in person. */
const acting = (who: Name, sql: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN; SELECT set_config('buketz.acting_account', '${ids[who]}', true);\n${sql}\nCOMMIT;`,
  );
const count = (task: Task) =>
  psql(
    "postgres",
    `SELECT count(*) FROM app.task_version WHERE task_id = '${task.id}'`,
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name) =>
    `('${workspace}', '${ids[n]}', ${role("member")})`;
  const projectMember = (
    id: string,
    workspace: string,
    n: Name,
    roleSql: string,
  ) => `('${id}', '${workspace}', '${ids[n]}', ${roleSql})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-fassungen-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Fas 1 ${run}'), ('${ws.other}', 'Fas 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(
      ["editor", "commenter", "reader", "auditor", "writer", "member"] as const
    ).map((n) => member(ws.own, n)),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.role (id, workspace_id, key, name, level) VALUES
  ('${roles.auditor}', '${ws.own}', 'auditor_${run}', 'Pruefer', 'project'),
  ('${roles.writer}', '${ws.own}', 'writer_${run}', 'Schreiber', 'project');
INSERT INTO app.role_permission (role_id, permission) VALUES
  ('${roles.auditor}', 'project.view'), ('${roles.auditor}', 'project.history'),
  ('${roles.writer}', 'project.view'), ('${roles.writer}', 'project.edit');
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'A'), ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(project, ws.own, "editor", role("project_editor")),
    projectMember(project, ws.own, "commenter", role("project_commenter")),
    projectMember(project, ws.own, "reader", role("project_viewer")),
    projectMember(project, ws.own, "auditor", `'${roles.auditor}'`),
    projectMember(project, ws.own, "writer", `'${roles.writer}'`),
    projectMember(foreignProject, ws.other, "outsider", role("project_editor")),
  ].join(",")};
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Zahl', 'number');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position)
  VALUES ('${ws.own}', '${project}', '${field}', 'task', 1);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'fas ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only)
  VALUES ('${ids.editor}', 'fas lesen ${run}', '${readOnly.hash}', '${readOnly.displayPrefix}', true);`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
-- A role in use cannot be deleted, and the workspace would reach it before the memberships.
DELETE FROM app.project_member WHERE role_id IN ('${roles.auditor}', '${roles.writer}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.task_version WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("versions", () => {
  it("are written for every change by an agent, with who wrote them", async () => {
    const created = await create("Erste", { description: "eins" });
    const titled = await change(created, { title: "Zweite" });
    await change(titled, { description: "zwei" });
    const { data } = await ok<Page<Version>>(
      await request("GET", `${versions(created)}?order=desc`, "auditor"),
    );
    expect(data.map(({ number, title }) => [number, title])).toEqual([
      [3, "Zweite"],
      [2, "Zweite"],
      [1, "Erste"],
    ]);
    expect(Object.keys(data[0]!).sort()).toEqual(
      ["actors", "author", "createdAt", "number", "title"].sort(),
    );
    expect(await ok(await request("GET", `${versions(created)}/1`))).toEqual({
      number: 1,
      title: "Erste",
      description: "eins",
      author: agent("editor"),
      actors: [agent("editor")],
      createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
    });
  });

  it("tell a person apart from an agent", async () => {
    const task = await create("Vom Agenten");
    expect(
      acting(
        "editor",
        `UPDATE app.task SET title = 'Von Hand' WHERE id = '${task.id}';`,
      ),
    ).not.toContain("ERROR");
    const person: Author = {
      type: "account",
      tokenName: null,
      account: { id: ids.editor, name: "Konto editor" },
    };
    const data = await listed(task, "?fields=title,author,actors");
    expect(data).toEqual([
      {
        title: "Vom Agenten",
        author: agent("editor"),
        actors: [agent("editor")],
      },
      { title: "Von Hand", author: person, actors: [person] },
    ]);
  });

  it("are not written for other changes or the same content", async () => {
    const task = await create("Gleich", { description: "Text" });
    const status = psql(
      "postgres",
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND active AND category <> 'open' LIMIT 1`,
    );
    const moved = await change(task, { status, priority: "high" });
    const same = await change(moved, {
      title: "  Gleich ",
      description: "Text",
      customFields: { [field]: 4 },
    });
    expect(same.version).toBeGreaterThan(moved.version);
    expect(count(task)).toBe("1");
  });

  it("are written by operations of a batch, also in an atomic group", async () => {
    const task = await create("Batch");
    const { results } = await ok<{ results: { status: number }[] }>(
      await request("POST", "/api/v1/batch", "editor", {
        operations: [
          {
            atomic: true,
            operations: [
              {
                method: "PATCH",
                path: path(task),
                body: { version: task.version, title: "Batch 2" },
              },
              {
                method: "PATCH",
                path: path(task),
                body: { version: task.version + 1, description: "neu" },
              },
            ],
          },
        ],
      }),
    );
    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    expect(
      (await listed(task)).map(({ title, description }) => [
        title,
        description,
      ]),
    ).toEqual([
      ["Batch", ""],
      ["Batch 2", ""],
      ["Batch 2", "neu"],
    ]);
  });

  it("page with a cursor that fits its order only", async () => {
    let task = await create("1");
    for (const title of ["2", "3"]) task = await change(task, { title });
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<Version> = await ok(
        await request(
          "GET",
          `${versions(task)}?limit=2${cursor ? `&cursor=${cursor}` : ""}`,
        ),
      );
      seen.push(...page.data.map(({ number }) => number));
      cursor = page.nextCursor;
      if (cursor) {
        await refusal(
          await request("GET", `${versions(task)}?order=desc&cursor=${cursor}`),
          400,
          "invalid_request",
        );
      }
    } while (cursor);
    expect(seen).toEqual([1, 2, 3]);
  });

  it("are compared line by line, title included", async () => {
    const task = await create("Alt", { description: "a\nb" });
    await change(task, { title: "Neu", description: "a\nc" });
    const compared = await ok<Comparison>(
      await request("GET", `${versions(task)}/compare?from=1&to=2`),
    );
    expect(compared).toMatchObject({
      from: 1,
      to: 2,
      unified:
        "--- version 1\n+++ version 2\n@@ -1,4 +1,4 @@\n-Alt\n+Neu\n \n a\n-b\n+c\n",
    });
    expect(compared.blocks).toHaveLength(1);
    await refusal(
      await request("GET", `${versions(task)}/compare?from=1&to=9`),
      404,
      "not_found",
    );
    await refusal(
      await request("GET", `${versions(task)}/compare?from=1`),
      400,
      "invalid_request",
    );
  });

  it("are restored as a new version that keeps status and fields", async () => {
    const task = await create("Alt", { description: "früher" });
    const status = psql(
      "postgres",
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND active AND category <> 'open' LIMIT 1`,
    );
    const changed = await change(task, {
      title: "Neu",
      description: "jetzt",
      status,
      priority: "urgent",
      customFields: { [field]: 7 },
    });
    const restored = await ok<Task>(
      await request("POST", restoreUrl(task, 1), "editor", {
        version: changed.version,
      }),
    );
    expect(restored).toMatchObject({
      title: "Alt",
      description: "früher",
      status,
      priority: "urgent",
      customFields: { [field]: 7 },
      version: changed.version + 1,
    });
    expect((await listed(task)).map(({ title }) => title)).toEqual([
      "Alt",
      "Neu",
      "Alt",
    ]);
    // With the text it has already, nothing changes. The version also comes with If-Match.
    const again = await ok<Task>(
      await request(
        "POST",
        restoreUrl(task, 3),
        "editor",
        {},
        { "If-Match": `"${restored.version}"` },
      ),
    );
    expect(again.version).toBe(restored.version);
    expect(count(task)).toBe("3");
  });

  it("are not restored against an outdated version", async () => {
    const task = await create("Konflikt");
    const changed = await change(task, { title: "Weiter" });
    const conflict = await refusal(
      await request("POST", restoreUrl(task, 1), "editor", {
        version: task.version,
      }),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(changed.version);
    await refusal(
      await request("POST", restoreUrl(task, 1), "editor", {}),
      400,
      "invalid_request",
    );
    await refusal(
      await request("POST", restoreUrl(task, 9), "editor", {
        version: changed.version,
      }),
      404,
      "not_found",
    );
    expect(count(task)).toBe("2");
  });
});

describe("rights", () => {
  const reads = (task: Task, who: Name) => [
    request("GET", versions(task), who),
    request("GET", `${versions(task)}/1`, who),
    request("GET", `${versions(task)}/compare?from=1&to=1`, who),
  ];
  const restore = (task: Task, who: Name) =>
    request("POST", restoreUrl(task, 1), who, { version: task.version });

  it("readers and commenters reach no version, not even by its number", async () => {
    const task = await create("Verborgen");
    for (const who of ["reader", "commenter", "writer"] as const) {
      for (const response of await Promise.all(reads(task, who))) {
        await refusal(response, 403, "forbidden");
      }
      await refusal(await restore(task, who), 403, "forbidden");
    }
  });

  it("restoring also needs the permission to edit and a token that may write", async () => {
    const task = await create("Nur lesen");
    const changed = await change(task, { title: "Geändert" });
    for (const response of await Promise.all(reads(task, "auditor"))) {
      await ok(response);
    }
    await refusal(await restore(changed, "auditor"), 403, "forbidden");
    await refusal(
      await send("POST", restoreUrl(task, 1), readOnly.token, {
        version: changed.version,
      }),
      403,
      "token_read_only",
    );
    expect(count(task)).toBe("2");
  });

  it("without the project nothing exists", async () => {
    const task = await create("Fremd");
    for (const who of ["member", "outsider"] as const) {
      for (const response of await Promise.all(reads(task, who))) {
        await refusal(response, 404, "not_found");
      }
      await refusal(await restore(task, who), 404, "not_found");
    }
  });

  it("hold in the database, where no version can be written or changed", async () => {
    const task = await create("Datenbank");
    const rows = `SELECT 'rows=' || count(*) FROM app.task_version WHERE task_id = '${task.id}';`;
    for (const who of [
      "reader",
      "commenter",
      "writer",
      "member",
      "outsider",
    ] as const) {
      expect(acting(who, rows)).toContain("rows=0");
    }
    expect(acting("editor", rows)).toContain("rows=1");
    const touch = (statement: string) =>
      `WITH touched AS (${statement} WHERE task_id = '${task.id}' RETURNING 1) SELECT 'touched=' || count(*) FROM touched;`;
    expect(
      acting("editor", touch("UPDATE app.task_version SET title = 'x'")),
    ).toContain("touched=0");
    expect(acting("editor", touch("DELETE FROM app.task_version"))).toContain(
      "touched=0",
    );
    expect(
      acting(
        "editor",
        `INSERT INTO app.task_version (task_id, workspace_id, number, title, description)
  VALUES ('${task.id}', '${ws.own}', 2, 'x', '');`,
      ),
    ).toContain("row-level security");
    expect(count(task)).toBe("1");
  });

  it("go away with the task, and are out of reach while it is in the trash", async () => {
    const task = await create("Weg");
    await ok(
      await request("DELETE", path(task), "editor", undefined, {
        "If-Match": `"${task.version}"`,
      }),
    );
    await refusal(
      await request("GET", `${versions(task)}/1`),
      404,
      "not_found",
    );
    expect(count(task)).toBe("1");
    psql(
      "postgres",
      `UPDATE app.task SET deleted_at = now() - interval '31 days' WHERE id = '${task.id}'`,
    );
    psql("buketz_app", "INSERT INTO job (type) VALUES ('tasks.purge')");
    expect(
      await waitFor(
        async () => count(task),
        (left) => left === "0",
        30_000,
        500,
      ),
    ).toBe("0");
  }, 60_000);
});
