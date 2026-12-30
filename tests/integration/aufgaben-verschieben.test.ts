import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Moving a task to another project through the API. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const roles = {
  editor: { a: "editor", b: "editor", c: "editor", old: "editor" },
  second: { a: "editor", b: "editor" },
  source: { a: "editor" },
  sourceReader: { a: "viewer" },
  targetReader: { b: "viewer" },
  manager: { a: "manager", b: "manager", closed: "manager" },
  plain: { a: "editor", closed: "editor" },
  outsider: { foreign: "editor" }, // member of another workspace
} as const satisfies Record<string, Partial<Record<Project, string>>>;
type Name = keyof typeof roles;
type Project = "a" | "b" | "c" | "closed" | "old" | "foreign";
const names = Object.keys(roles) as Name[];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const stranger = { id: randomUUID(), token: createApiTokenValue() };
const ws = { own: randomUUID(), other: randomUUID() };
const projects: Record<Project, string> = {
  a: randomUUID(),
  b: randomUUID(),
  c: randomUUID(), // requires a field
  closed: randomUUID(), // leaves sharing to its managers
  old: randomUUID(), // archived
  foreign: randomUUID(),
};
const field = randomUUID();

type Task = {
  id: string;
  version: number;
  assignee: string | null;
  customFields: Record<string, unknown>;
  projects: { id: string }[];
};
type Undo = {
  from: string;
  to: string;
  scope: string;
  version: number;
  revert: { tasks: string[]; stayed: string[] };
};
type Moved = Task & {
  released: { taskId: string; assignee: string }[];
  subtree: { affected: { id: string }[] };
  undo: Undo;
};
type Who = Name | "stranger";

const request = (
  method: "GET" | "POST" | "PUT" | "PATCH",
  url: string,
  who: Who = "editor",
  body?: object,
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${(who === "stranger" ? stranger.token : tokens[who]).token}`,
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
  return body.error;
}

const create = async (more: object = {}, project: Project = "a") =>
  ok(
    await request(
      "POST",
      `/api/v1/projects/${projects[project]}/tasks`,
      project === "closed" ? "manager" : "editor",
      { title: "Verschoben", ...more },
    ),
    201,
  );
const below = async (parent: Task) =>
  ok(
    await request("POST", `/api/v1/tasks/${parent.id}/subtasks`, "editor", {
      title: "Unter",
    }),
    201,
  );
const read = async (task: { id: string }) =>
  ok(await request("GET", `/api/v1/tasks/${task.id}`));
const link = (task: { id: string }, project: Project) =>
  `/api/v1/tasks/${task.id}/projects/${projects[project]}`;
const move = (
  task: Task,
  to: Project,
  who: Who = "editor",
  more: object = {},
  from: Project = "a",
) =>
  request("POST", `${link(task, from)}/move`, who, {
    version: task.version,
    to: projects[to],
    ...more,
  });
const moved = async (task: Task, to: Project = "b", more: object = {}) =>
  ok<Moved>(await move(task, to, "editor", more));
const revert = async ({ undo: { from, to, ...body }, id }: Moved) =>
  ok<Moved>(
    await request(
      "POST",
      `/api/v1/tasks/${id}/projects/${from}/move`,
      "editor",
      { ...body, to },
    ),
  );
const preview = (
  task: Task,
  to: Project,
  who: Who = "editor",
  from: Project = "a",
) => request("GET", `${link(task, from)}/move/preview?to=${projects[to]}`, who);
/** The names of the projects in the database. */
const stored = (task: { id: string }) =>
  psql(
    "postgres",
    `SELECT string_agg(p.name, ',' ORDER BY p.name) FROM app.task_project tp
       JOIN app.project p ON p.id = tp.project_id WHERE tp.task_id = '${task.id}'`,
  );

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const accounts = [
  ...names.map((n) => ({ name: n, id: ids[n], token: tokens[n] })),
  { name: "stranger", ...stranger },
];
const userList = accounts.map(({ id }) => `'${id}'`).join(",");

beforeAll(() => {
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${accounts.map(({ name, id }) => `('${id}', 'Konto ${name}', '${name}-verschieben-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Ver 1 ${run}'), ('${ws.other}', 'Ver 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name, archived_at, sharing) VALUES
  ${(Object.keys(projects) as Project[]).map((p) => `('${projects[p]}', '${p === "foreign" ? ws.other : ws.own}', '${p}', ${p === "old" ? "now()" : "NULL"}, '${p === "closed" ? "managers" : "editors"}')`).join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${names
    .flatMap((n) =>
      Object.entries(roles[n]).map(
        ([p, key]) =>
          `('${projects[p as Project]}', '${p === "foreign" ? ws.other : ws.own}', '${ids[n]}', ${role(`project_${key}`)})`,
      ),
    )
    .join(",")};
INSERT INTO app.field_definition (id, workspace_id, project_id, name, type) VALUES
  ('${field}', '${ws.own}', NULL, 'Aufwand ${run}', 'number');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, required)
  VALUES ('${ws.own}', '${projects.c}', '${field}', 'task', 1, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ${accounts.map(({ id, token }) => `('${id}', 'ver ${run}', '${token.hash}', 'p', NULL, NULL)`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("moving a task to another project", () => {
  it("leaves the source, joins the target and can be undone", async () => {
    const task = await create();
    const answer = await moved(task);
    expect(stored(task)).toBe("b");
    expect(answer.undo.revert).toEqual({ tasks: [task.id], stayed: [] });
    await revert(answer);
    expect(stored(task)).toBe("a");
  });

  it("is refused without the rights in both projects", async () => {
    const task = await create();
    for (const [who, status, code] of [
      ["source", 404, "not_found"], // does not see the target
      ["sourceReader", 403, "forbidden"],
      ["targetReader", 404, "not_found"], // does not see the task
      ["outsider", 404, "not_found"],
      ["stranger", 404, "not_found"],
    ] as const) {
      await refusal(await move(task, "b", who), status, code);
      await refusal(await preview(task, "b", who), status, code);
    }
    // Sharing is left to the managers of that project.
    await refusal(await move(task, "closed", "plain"), 403, "forbidden");
    const closed = await create({}, "closed");
    await refusal(
      await move(closed, "a", "plain", {}, "closed"),
      403,
      "forbidden",
    );
    expect(stored(task)).toBe("a");
    expect(stored(closed)).toBe("closed");
  });

  it("has a clear answer where there is nothing to do", async () => {
    const task = await create();
    await refusal(await move(task, "a"), 400, "invalid_request");
    await refusal(await move(task, "b", "editor", {}, "c"), 404, "not_found");
    await refusal(await move(task, "old"), 409, "conflict");
    await refusal(await move(task, "foreign"), 404, "not_found");
    await refusal(
      await move({ ...task, version: task.version + 1 }, "b"),
      409,
      "version_conflict",
    );
    expect(stored(task)).toBe("a");
  });

  it("only leaves the source where it is in the target, and undo keeps that", async () => {
    const task = await create();
    const shared = await ok(
      await request("PUT", link(task, "b"), "editor", { version: 1 }),
    );
    const answer = await moved(shared);
    expect(stored(task)).toBe("b");
    expect(answer.undo.revert).toEqual({
      tasks: [task.id],
      stayed: [task.id],
    });
    await revert(answer);
    expect(stored(task)).toBe("a,b");
  });

  it("does not undo over a change by somebody else", async () => {
    const task = await create();
    const answer = await moved(task);
    await ok(
      await request("PATCH", `/api/v1/tasks/${task.id}`, "second", {
        version: answer.version,
        title: "Anders",
      }),
    );
    const { from, to, ...body } = answer.undo;
    await refusal(
      await request(
        "POST",
        `/api/v1/tasks/${task.id}/projects/${from}/move`,
        "editor",
        { ...body, to },
      ),
      409,
      "version_conflict",
    );
    expect(stored(task)).toBe("b");
  });

  it("asks for what the target requires and takes it along", async () => {
    const task = await create();
    await refusal(await move(task, "c"), 409, "required_fields_missing");
    expect(stored(task)).toBe("a");
    const answer = await moved(task, "c", { customFields: { [field]: 0 } });
    expect(answer.customFields).toEqual({ [field]: 0 });
    expect(stored(task)).toBe("c");

    const parent = await create();
    const child = await below(parent);
    await refusal(
      await move(await read(parent), "c", "editor", {
        customFields: { [field]: 1 },
      }),
      409,
      "required_fields_missing",
    );
    expect(stored(parent)).toBe("a");
    expect(stored(child)).toBe("a");
  });

  it("moves the tasks below that are in the source, and only those come back", async () => {
    const parent = await create();
    const child = await below(parent);
    const elsewhere = await below(parent);
    await ok(
      await request("POST", `${link(elsewhere, "a")}/move`, "editor", {
        version: elsewhere.version,
        to: projects.b,
      }),
    );
    const answer = await moved(await read(parent));
    expect(answer.subtree.affected.map(({ id }) => id)).toEqual([child.id]);
    expect(stored(child)).toBe("b");
    await revert(answer);
    expect(stored(parent)).toBe("a");
    expect(stored(child)).toBe("a");
    expect(stored(elsewhere)).toBe("b");
  });

  it("keeps the assignee who may edit in the target and names the other", async () => {
    const kept = await create({ assignee: ids.second });
    expect(await ok(await preview(kept, "b"))).toMatchObject({
      releasesAssignee: false,
    });
    expect((await moved(kept)).assignee).toBe(ids.second);

    const gone = await create({ assignee: ids.source });
    expect(await ok(await preview(gone, "b"))).toMatchObject({
      releasesAssignee: true,
    });
    const answer = await moved(gone);
    expect(answer.assignee).toBeNull();
    expect(answer.released).toEqual([
      { taskId: gone.id, assignee: ids.source },
    ]);
  });

  it("tells beforehand who sees the task anew and who no longer does", async () => {
    const task = await create();
    const change = await ok<{
      newReaders: { id: string }[];
      losesAccess: boolean;
    }>(await preview(task, "b"));
    expect(change.newReaders.map(({ id }) => id)).toContain(ids.targetReader);
    expect(change.newReaders.map(({ id }) => id)).not.toContain(ids.editor);
    expect(change.losesAccess).toBe(true);
    await moved(task);
    const path = `/api/v1/tasks/${task.id}`;
    await ok(await request("GET", path, "targetReader"));
    await refusal(await request("GET", path, "sourceReader"), 404, "not_found");
  });
});
