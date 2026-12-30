import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psqlSession } from "./stack";

// Milestones through the API. Everything is created and removed with SQL, so the stack stays free
// of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits the project
  "commenter", // comments in the project
  "reader", // reads the project
  "stranger", // account without any membership
  "outsider", // manages a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Task = {
  id: string;
  title: string;
  version: number;
  milestone: boolean;
  status: string;
  planned: unknown;
  deadline: unknown;
};
type Page<T> = { data: T[]; nextCursor: string | null };

const request = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  who: Name = "editor",
  body?: object,
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
    },
    body: body && JSON.stringify(body),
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
}
const tasks = `/api/v1/projects/${project}/tasks`;
const taskUrl = (id: string) => `/api/v1/tasks/${id}`;
const create = async (title: string, more: object = {}) =>
  ok(await request("POST", tasks, "editor", { title, ...more }), 201);
const change = async (task: Task, body: object) =>
  ok(
    await request("PATCH", taskUrl(task.id), "editor", {
      version: task.version,
      ...body,
    }),
  );
const read = async (id: string) => ok(await request("GET", taskUrl(id)));
const titles = async (query: string) =>
  (
    await ok<Page<Task>>(await request("GET", `${tasks}?${query}&limit=100`))
  ).data
    .map(({ title }) => title)
    .sort();
const next = async () =>
  (
    await ok<{ task: Task | null }>(
      await request("GET", `/api/v1/next-task?project=${project}`),
    )
  ).task;

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-meilensteine-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Meilensteine 1 ${run}'), ('${ws.other}', 'Meilensteine 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.editor}', ${role("member")}),
  ('${ws.own}', '${ids.commenter}', ${role("guest")}),
  ('${ws.own}', '${ids.reader}', ${role("guest")}),
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'A'), ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws.own}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${ws.own}', '${ids.commenter}', ${role("project_commenter")}),
  ('${project}', '${ws.own}', '${ids.reader}', ${role("project_viewer")}),
  ('${foreignProject}', '${ws.other}', '${ids.outsider}', ${role("project_manager")});
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'meilensteine ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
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
SELECT 'left ' || count(*) FROM app.task WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("milestones", () => {
  it("marks and unmarks a task without touching anything else", async () => {
    const task = await create("Ziel", {
      planned: { date: "2027-03-01" },
      deadline: { date: "2027-03-31" },
    });
    expect(task.milestone).toBe(false);
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const cursor = (await ok<Page<never>>(await request("GET", changes)))
      .nextCursor!;

    const marked = await change(task, { milestone: true });
    expect(marked).toMatchObject({
      milestone: true,
      version: task.version + 1,
      status: task.status,
      planned: task.planned,
      deadline: task.deadline,
    });
    expect(await read(task.id)).toEqual(marked);
    const unmarked = await change(marked, { milestone: false });
    expect(unmarked).toMatchObject({
      milestone: false,
      version: task.version + 2,
      status: task.status,
      planned: task.planned,
      deadline: task.deadline,
    });

    const delta = await ok<Page<{ id: string; version: number }>>(
      await request("GET", `${changes}?limit=100&after=${cursor}`),
    );
    expect(
      delta.data.filter(({ id }) => id === task.id).map((e) => e.version),
    ).toContain(unmarked.version);
    const history = await ok<
      Page<{ field: string; oldValue: unknown; newValue: unknown }>
    >(
      await request(
        "GET",
        `${taskUrl(task.id)}/history?fields=field,oldValue,newValue`,
      ),
    );
    expect(history.data.slice(1)).toEqual([
      { field: "milestone", oldValue: false, newValue: true },
      { field: "milestone", oldValue: true, newValue: false },
    ]);

    await refusal(
      await request("PATCH", taskUrl(task.id), "editor", {
        version: marked.version,
        milestone: true,
      }),
      409,
      "version_conflict",
    );
    expect((await read(task.id)).milestone).toBe(false);
  });

  it("lets only who may edit the task change the mark", async () => {
    const task = await create("Rechte", { milestone: true });
    expect(task.milestone).toBe(true);
    const unmark = { version: task.version, milestone: false };
    for (const who of ["commenter", "reader"] as const) {
      await refusal(
        await request("PATCH", taskUrl(task.id), who, unmark),
        403,
        "forbidden",
      );
    }
    for (const who of ["stranger", "outsider"] as const) {
      await refusal(
        await request("GET", taskUrl(task.id), who),
        404,
        "not_found",
      );
      await refusal(
        await request("PATCH", taskUrl(task.id), who, unmark),
        404,
        "not_found",
      );
      await refusal(
        await request("GET", `${tasks}?milestone=true`, who),
        404,
        "not_found",
      );
    }
    expect(await read(task.id)).toEqual(task);
  });

  it("filters the list and the counts", async () => {
    await create("Filter Meilenstein", { milestone: true });
    await create("Filter Aufgabe");
    const marked = await titles("milestone=true");
    const plain = await titles("milestone=false");
    expect(marked).toContain("Filter Meilenstein");
    expect(marked).not.toContain("Filter Aufgabe");
    expect(plain).toContain("Filter Aufgabe");
    expect(plain).not.toContain("Filter Meilenstein");
    const counts = await ok<{ data: { count: number }[] }>(
      await request(
        "GET",
        `/api/v1/projects/${project}/task-counts?groupBy=status&milestone=true`,
      ),
    );
    expect(counts.data.reduce((sum, group) => sum + group.count, 0)).toBe(
      marked.length,
    );
  });

  it("never names a milestone as the next task", async () => {
    const milestone = await create("Dringend", {
      milestone: true,
      priority: "urgent",
    });
    await create("Nachrangig", { priority: "low" });
    const first = await next();
    expect(first?.id).not.toBe(milestone.id);
    expect(first?.milestone).toBe(false);
    const claimed = await ok<{ task: Task | null }>(
      await request("POST", "/api/v1/next-task", "editor", {
        project: [project],
      }),
    );
    expect(claimed.task?.milestone).toBe(false);
  });
});
