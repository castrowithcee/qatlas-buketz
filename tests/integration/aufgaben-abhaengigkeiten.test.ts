import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Dependencies between tasks through the API. Everything is created and removed with SQL, so the
// stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "both", // edits both projects
  "editor", // edits the first project
  "reader", // reads the first project
  "outsider", // edits a project of another workspace
  "two", // edits the first project and the one of the other workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Task = { id: string; title: string; version: number };
type Dependencies = {
  blocked: boolean;
  blockedBy: object[];
  blocks: object[];
  hiddenDependencies: { blockedBy: number; blocks: number };
};
const FIELDS = "blocked,blockedBy,blocks,hiddenDependencies";
const NONE: Dependencies = {
  blocked: false,
  blockedBy: [],
  blocks: [],
  hiddenDependencies: { blockedBy: 0, blocks: 0 },
};

const request = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  who: Name = "both",
  body?: object,
  key: string = randomUUID(),
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": key }),
    },
    body: body && JSON.stringify(body),
  });
async function ok<T = Dependencies>(
  response: Response,
  status = 200,
): Promise<T> {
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
const create = async (
  title: string,
  project: string = projects[0],
  who: Name = "both",
) =>
  ok<Task>(
    await request("POST", `/api/v1/projects/${project}/tasks`, who, { title }),
    201,
  );
const link = (task: Task, blocker: Task) =>
  `/api/v1/tasks/${task.id}/blocked-by/${blocker.id}`;
const add = async (task: Task, blocker: Task, who: Name = "both") =>
  ok(await request("PUT", link(task, blocker), who));
const read = async (task: Task, who: Name = "both") =>
  ok(await request("GET", `/api/v1/tasks/${task.id}?fields=${FIELDS}`, who));
const seen = ({ id, title }: Task, statusCategory = "open") => ({
  id,
  shortId: expect.any(String),
  title,
  statusCategory,
});
const state = () =>
  psql(
    "postgres",
    `SELECT coalesce(string_agg(d::text, ';' ORDER BY d::text), '') FROM app.task_dependency d WHERE workspace_id = '${ws.own}'`,
  );
let done = "";
const finish = async (task: Task, who: Name = "both") =>
  ok<Task>(
    await request("PATCH", `/api/v1/tasks/${task.id}`, who, {
      version: task.version,
      status: done,
    }),
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name) =>
    `('${workspace}', '${ids[n]}', ${role("member")})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-abhaengig-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Abh 1 ${run}'), ('${ws.other}', 'Abh 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "both"),
    member(ws.own, "editor"),
    member(ws.own, "reader"),
    member(ws.own, "two"),
    member(ws.other, "two"),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'A'), ('${projects[1]}', '${ws.own}', 'B'), ('${foreignProject}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(projects[0], ws.own, "both", "project_editor"),
    projectMember(projects[1], ws.own, "both", "project_editor"),
    projectMember(projects[0], ws.own, "editor", "project_editor"),
    projectMember(projects[0], ws.own, "reader", "project_viewer"),
    projectMember(projects[0], ws.own, "two", "project_editor"),
    projectMember(foreignProject, ws.other, "two", "project_editor"),
    projectMember(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'abh ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
  done = psql(
    "postgres",
    `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND name = 'Erledigt'`,
  );
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.task_dependency WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("adding and removing", () => {
  it("shows both directions and whether the task is blocked", async () => {
    const [a, b, c] = [
      await create("a"),
      await create("b"),
      await create("c"),
    ] as const;
    expect(await read(a)).toEqual(NONE);
    await add(a, b);
    const both = {
      ...NONE,
      blocked: true,
      blockedBy: [seen(b), seen(c)],
    };
    expect(await add(a, c)).toEqual(both);
    expect(await read(a, "reader")).toEqual(both);
    expect(await read(b)).toEqual({ ...NONE, blocks: [seen(a)] });

    await finish(b);
    expect((await read(a)).blocked).toBe(true);
    await finish(c);
    expect(await read(a)).toEqual({
      ...NONE,
      blockedBy: [seen(b, "done"), seen(c, "done")],
    });

    expect(await ok(await request("DELETE", link(a, b)))).toEqual({
      ...NONE,
      blockedBy: [seen(c, "done")],
    });
    await refusal(await request("DELETE", link(a, b)), 404, "not_found");
    expect(await read(b)).toEqual(NONE);
  });

  it("is repeatable and recorded for both tasks", async () => {
    const [a, b] = [await create("x"), await create("y", projects[1])];
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const { nextCursor } = await ok<{ nextCursor: string }>(
      await request("GET", changes),
    );
    const key = randomUUID();
    const first = await ok(
      await request("PUT", link(a, b), "both", undefined, key),
    );
    expect(
      await ok(await request("PUT", link(a, b), "both", undefined, key)),
    ).toEqual(first);
    expect(await add(a, b)).toEqual(first); // another key, nothing to do
    await ok(await request("DELETE", link(a, b)));
    const { data } = await ok<{ data: object[] }>(
      await request("GET", `${changes}?after=${nextCursor}`),
    );
    const entry = (task: Task, projectId: string) => ({
      type: "task",
      id: task.id,
      projectId,
      kind: "upsert",
      version: task.version,
    });
    const once = [entry(a, projects[0]), entry(b, projects[1])];
    expect(data).toEqual([...once, ...once]);
    await refusal(
      await fetch(new URL(link(a, b), baseUrl), {
        method: "PUT",
        headers: { Authorization: `Bearer ${tokens.both.token}` },
      }),
      400,
      "idempotency_key_required",
    );
  });

  it("filters the list", async () => {
    const [free, waiting, blocker] = [
      await create("frei", projects[1]),
      await create("wartet", projects[1]),
      await create("bremst"),
    ];
    await add(waiting, blocker);
    const listed = async (blocked: string) =>
      (
        await ok<{ data: Task[] }>(
          await request(
            "GET",
            `/api/v1/projects/${projects[1]}/tasks?limit=100&blocked=${blocked}`,
          ),
        )
      ).data.map(({ id }) => id);
    expect(await listed("true")).toEqual([waiting.id]);
    const open = await listed("false");
    expect(open).toContain(free.id);
    expect(open).not.toContain(waiting.id);
    await refusal(
      await request(
        "GET",
        `/api/v1/projects/${projects[1]}/tasks?blocked=maybe`,
      ),
      400,
      "invalid_request",
    );
  });
});

describe("cycles", () => {
  it("refuses direct and indirect ones", async () => {
    const [a, b, c] = [
      await create("1"),
      await create("2", projects[1]),
      await create("3"),
    ] as const;
    await add(a, b);
    await add(b, c);
    const before = state();
    for (const [task, blocker] of [
      [a, a],
      [b, a],
      [c, a],
      [c, b],
    ] as const) {
      const error = await refusal(
        await request("PUT", link(task, blocker)),
        409,
        "conflict",
      );
      expect(error.field).toBe("blockerId");
    }
    // Also through a task the account does not see.
    await refusal(await request("PUT", link(c, a), "editor"), 409, "conflict");
    expect(state()).toBe(before);
    await add(a, c); // a second way in the same direction is none
  });

  it("refuses them when added at the same time", async () => {
    for (let round = 0; round < 5; round++) {
      const [a, b, c] = [
        await create("r1"),
        await create("r2"),
        await create("r3"),
      ] as const;
      const direct = await Promise.all([
        request("PUT", link(a, b)),
        request("PUT", link(b, a), "editor"),
      ]);
      expect(direct.map(({ status }) => status).sort()).toEqual([200, 409]);
      await psql(
        "postgres",
        `DELETE FROM app.task_dependency WHERE workspace_id = '${ws.own}'`,
      );
      const indirect = await Promise.all([
        request("PUT", link(a, b)),
        request("PUT", link(b, c), "editor"),
        request("PUT", link(c, a), "two"),
      ]);
      expect(indirect.map(({ status }) => status).sort()).toEqual([
        200, 200, 409,
      ]);
    }
  }, 60_000);
});

describe("rights", () => {
  it("shows hidden tasks only as a number", async () => {
    const [shown, hidden, hiddenWaiting] = [
      await create("sichtbar"),
      await create("geheim", projects[1]),
      await create("geheim zwei", projects[1]),
    ] as const;
    await add(shown, hidden);
    await add(hiddenWaiting, shown);
    const response = await request(
      "GET",
      `/api/v1/tasks/${shown.id}`,
      "editor",
    );
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({
      blocked: true, // it is, even if the account does not see by what
      blockedBy: [],
      blocks: [],
      hiddenDependencies: { blockedBy: 1, blocks: 1 },
    });
    for (const secret of [hidden.id, hiddenWaiting.id, "geheim"]) {
      expect(text).not.toContain(secret);
    }
    const before = state();
    const visible = await create("eigene", projects[0], "editor");
    for (const [method, task] of [
      ["PUT", visible],
      ["DELETE", shown],
    ] as const) {
      const real = await refusal(
        await request(method, link(task, hidden), "editor"),
        404,
        "not_found",
      );
      // The same answer as for a task that does not exist at all.
      const missing = await refusal(
        await request(
          method,
          link(task, { ...hidden, id: randomUUID() }),
          "editor",
        ),
        404,
        "not_found",
      );
      expect(real).toEqual(missing);
    }
    expect(state()).toBe(before);
    await finish(hidden);
    expect((await read(shown, "editor")).blocked).toBe(false);
  });

  it("a reader changes nothing, others do not find the task", async () => {
    const [a, b, c] = [
      await create("l1"),
      await create("l2"),
      await create("l3"),
    ] as const;
    await add(a, b);
    const foreign = await create("fremd", foreignProject, "two");
    const before = state();
    await refusal(await request("PUT", link(a, c), "reader"), 403, "forbidden");
    await refusal(
      await request("DELETE", link(a, b), "reader"),
      403,
      "forbidden",
    );
    for (const method of ["PUT", "DELETE"] as const) {
      await refusal(
        await request(method, link(a, b), "outsider"),
        404,
        "not_found",
      );
    }
    await refusal(
      await request("GET", `/api/v1/tasks/${a.id}`, "outsider"),
      404,
      "not_found",
    );
    // Never across workspaces, even for a member of both.
    await refusal(
      await request("PUT", link(a, foreign), "two"),
      400,
      "invalid_request",
    );

    // The database holds the same line.
    const as = (n: Name, sql: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true);
${sql}
COMMIT;`,
      );
    expect(
      as(
        "outsider",
        `SELECT 'sees ' || count(*) FROM task_dependency;
SELECT 'number ' || app.count_hidden_dependencies('${a.id}', true) || app.is_task_blocked('${a.id}') || app.task_waits_for('${a.id}', '${b.id}');`,
      ),
    ).toMatch(/sees 0\s+number 0falsefalse/);
    const insert = (n: Name, blocker: Task) =>
      `INSERT INTO task_dependency (task_id, blocker_id, workspace_id, created_by) VALUES ('${a.id}', '${blocker.id}', '${ws.own}', '${ids[n]}');`;
    for (const n of ["reader", "outsider"] as const) {
      as(n, "DELETE FROM task_dependency;");
      expect(as(n, insert(n, c)), n).toContain("row-level security");
    }
    expect(as("editor", insert("both", c))).toContain("row-level security");
    expect(as("two", insert("two", foreign))).toContain("foreign key");
    expect(state()).toBe(before);
  });
});
