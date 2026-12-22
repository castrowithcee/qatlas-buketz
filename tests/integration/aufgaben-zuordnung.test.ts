import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlConnection, psqlSession, waitFor } from "./stack";

// Tasks in several projects through the API. Everything is created and removed with SQL, so the
// stack stays free of test data.
const run = randomBytes(4).toString("hex");
const roles = {
  manager: { a: "manager", b: "manager", closed: "manager", old: "manager" },
  editor: { a: "editor", b: "editor", closed: "editor", old: "editor" },
  guest: { a: "editor", b: "editor" }, // guest of the workspace
  left: { a: "editor" },
  right: { b: "editor" },
  commenter: { a: "editor", b: "commenter" },
  viewer: { a: "viewer", b: "editor" },
  reader: { b: "viewer" },
  external: { b: "commenter" }, // guest of the workspace
  watcher: { a: "viewer", b: "viewer" },
  admin: {}, // admin of the workspace
  outsider: { foreign: "editor" }, // member of another workspace
} as const satisfies Record<string, Partial<Record<Project, string>>>;
type Name = keyof typeof roles;
type Project = "a" | "b" | "closed" | "old" | "foreign";
const names = Object.keys(roles) as Name[];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const limited = createApiTokenValue(); // the editor, for the first project only
const ws = { own: randomUUID(), other: randomUUID() };
const projects: Record<Project, string> = {
  a: randomUUID(),
  b: randomUUID(),
  closed: randomUUID(), // leaves sharing to its managers
  old: randomUUID(), // archived
  foreign: randomUUID(),
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Task = {
  id: string;
  version: number;
  assignee: string | null;
  projects: { id: string; name: string }[];
  hiddenProjects: number;
};
type Page<T> = { data: T[]; nextCursor: string | null };
type Who = Name | "limited";

const request = (
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  who: Who = "editor",
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${(who === "limited" ? limited : tokens[who]).token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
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
const create = async (project: Project = "a", more: object = {}) =>
  ok(
    await request(
      "POST",
      `/api/v1/projects/${projects[project]}/tasks`,
      "manager",
      { title: "Geteilt", ...more },
    ),
    201,
  );
const url = (task: Task) => `/api/v1/tasks/${task.id}`;
const link = (task: Task, project: Project) =>
  `${url(task)}/projects/${projects[project]}`;
const read = async (task: Task, who: Who = "manager") =>
  ok(await request("GET", url(task), who));
const add = (task: Task, project: Project, who: Who = "editor") =>
  request("PUT", link(task, project), who, { version: task.version });
const added = async (task: Task, project: Project = "b", who?: Who) =>
  ok(await add(task, project, who));
const remove = (task: Task, project: Project, who: Who = "editor") =>
  request("DELETE", link(task, project), who, undefined, {
    "If-Match": String(task.version),
  });
const removed = async (task: Task, project: Project, who?: Who) =>
  expect((await remove(task, project, who)).status).toBe(204);
const preview = (task: Task, project: Project, who: Who = "editor") =>
  request("GET", `${link(task, project)}/preview`, who);
/** The names of the projects in the database. */
const stored = (task: Task) =>
  psql(
    "postgres",
    `SELECT string_agg(p.name, ',' ORDER BY p.name) FROM app.task_project tp
       JOIN app.project p ON p.id = tp.project_id WHERE tp.task_id = '${task.id}'`,
  );

const changes = `/api/v1/workspaces/${ws.own}/changes`;
const position = async (who: Who) =>
  (await ok<Page<never>>(await request("GET", changes, who))).nextCursor!;
/** kind, project and version of the entries for an object since then. */
const since = async (cursor: string, who: Who, id: string) =>
  (
    await ok<
      Page<{ id: string; projectId: string; kind: string; version: number }>
    >(await request("GET", `${changes}?limit=100&after=${cursor}`, who))
  ).data
    .filter((entry) => entry.id === id)
    .map(({ kind, projectId, version }) => {
      const key = Object.entries(projects).find(([, p]) => p === projectId);
      return `${kind} ${key?.[0]} ${version}`;
    });

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const memberRow = (project: Project, n: Name, key: string) =>
  `('${projects[project]}', '${project === "foreign" ? ws.other : ws.own}', '${ids[n]}', ${role(`project_${key}`)})`;
const setMember = (project: Project, n: Name, key: string | null) =>
  psql(
    "postgres",
    key
      ? `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id)
         VALUES ${memberRow(project, n, key)}
         ON CONFLICT (project_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id`
      : `DELETE FROM app.project_member WHERE project_id = '${projects[project]}' AND user_id = '${ids[n]}'`,
  );

beforeAll(() => {
  const workspaceRole = (n: Name) =>
    n === "admin"
      ? "admin"
      : n === "guest" || n === "external"
        ? "guest"
        : "member";
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-zuordnung-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Zuo 1 ${run}'), ('${ws.other}', 'Zuo 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role(workspaceRole(n))})`).join(",")};
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ${(Object.keys(projects) as Project[]).map((p) => `('${projects[p]}', '${p === "foreign" ? ws.other : ws.own}', '${p}', ${p === "old" ? "now()" : "NULL"})`).join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${names
    .flatMap((n) =>
      Object.entries(roles[n]).map(([p, key]) =>
        memberRow(p as Project, n, key),
      ),
    )
    .join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ${names.map((n) => `('${ids[n]}', 'zuo ${run}', '${tokens[n].hash}', 'p', NULL, NULL)`).join(",")},
  ('${ids.editor}', 'zuo limited ${run}', '${limited.hash}', 'p', '{}', '{${projects.a}}');`,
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

describe("the setting of a project", () => {
  it("starts with the editors and is changed by managers only", async () => {
    const list = `/api/v1/workspaces/${ws.own}/projects?fields=id,version,sharing`;
    type Entry = { id: string; version: number; sharing: string | null };
    const closed = async (who: Who) =>
      (await ok<Page<Entry>>(await request("GET", list, who))).data.find(
        ({ id }) => id === projects.closed,
      )!;
    const before = await closed("manager");
    expect(before.sharing).toBe("editors");
    expect((await closed("editor")).sharing).toBeNull();
    const change = (who: Who, sharing: string) =>
      request("PATCH", `/api/v1/projects/${projects.closed}`, who, {
        version: before.version,
        sharing,
      });
    await refusal(await change("editor", "managers"), 403, "forbidden");
    await refusal(await change("reader", "managers"), 404, "not_found");
    await refusal(await change("manager", "all"), 400, "invalid_request");
    expect(await ok<Entry>(await change("manager", "managers"))).toMatchObject({
      sharing: "managers",
      version: before.version + 1,
    });
  });
});

describe("who may share a task", () => {
  it("is whoever edits in both projects, also a guest", async () => {
    for (const who of ["editor", "guest", "manager"] as const) {
      const task = await create();
      const shared = await added(task, "b", who);
      expect(shared).toMatchObject({
        version: 2,
        projects: [
          { id: projects.a, name: "a" },
          { id: projects.b, name: "b" },
        ],
        hiddenProjects: 0,
      });
      await removed(shared, "a", who);
      expect(stored(task)).toBe("b");
    }
  });

  it("is nobody else", async () => {
    const task = await create();
    for (const [who, status, code] of [
      ["left", 404, "not_found"], // does not see the other project
      ["limited", 404, "not_found"], // neither does this token of the editor
      ["right", 404, "not_found"], // does not see the task
      ["commenter", 403, "forbidden"],
      ["viewer", 403, "forbidden"], // edits only in the new project
      ["watcher", 403, "forbidden"],
      ["admin", 404, "not_found"],
      ["outsider", 404, "not_found"],
    ] as const) {
      await refusal(await add(task, "b", who), status, code);
      await refusal(await preview(task, "b", who), status, code);
    }
    expect(stored(task)).toBe("a");

    const shared = await added(task);
    for (const [who, status, code] of [
      ["left", 404, "not_found"],
      ["commenter", 403, "forbidden"],
      ["reader", 403, "forbidden"],
      ["admin", 404, "not_found"],
      ["outsider", 404, "not_found"],
    ] as const) {
      await refusal(await remove(shared, "b", who), status, code);
      await refusal(await preview(shared, "b", who), status, code);
    }
    expect(stored(task)).toBe("a,b");
    // Removing needs the right only in the project the task leaves.
    await removed(shared, "b", "right");
    expect(stored(task)).toBe("a");
  });

  it("is only a manager where the project says so", async () => {
    const into = await create();
    await refusal(await add(into, "closed"), 403, "forbidden");
    const shared = await added(into, "closed", "manager");
    await refusal(await remove(shared, "closed"), 403, "forbidden");
    // The way through the open project is still there.
    const further = await added(shared, "b");
    await removed(further, "closed", "manager");

    const from = await create("closed");
    await refusal(await add(from, "b"), 403, "forbidden");
    await added(from, "b", "manager");
  });

  it("stays in the workspace and out of archived projects", async () => {
    const task = await create();
    await refusal(await add(task, "foreign"), 404, "not_found");
    expect(
      (await refusal(await add(task, "old", "manager"), 409, "conflict")).field,
    ).toBe("projectId");
    // An account in both workspaces sees the project and is told why.
    psql(
      "postgres",
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.manager}', ${role("member")})`,
    );
    setMember("foreign", "manager", "manager");
    await refusal(
      await add(task, "foreign", "manager"),
      400,
      "invalid_request",
    );
    expect(stored(task)).toBe("a");
  });

  it("holds in the database as well", () => {
    const acting = (who: Name, sql: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT set_config('buketz.acting_account', '${ids[who]}', true);\n${sql}\nCOMMIT;`,
      );
    const insertTask = (project: Project) => {
      const id = randomUUID();
      const out = psqlSession(
        "postgres",
        `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${projects[project]}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, status_id) SELECT '${id}', '${ws.own}', 'X', id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'open' LIMIT 1;
COMMIT;`,
      );
      expect(out).not.toContain("ERROR");
      return id;
    };
    const assign = (task: string, project: Project) =>
      `INSERT INTO task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${projects[project]}', '${ws.own}');`;
    const task = insertTask("a");
    for (const who of [
      "left",
      "right",
      "commenter",
      "viewer",
      "reader",
      "admin",
      "outsider",
    ] as const) {
      expect(acting(who, assign(task, "b")), who).toContain(
        "row-level security",
      );
    }
    for (const project of ["closed", "old"] as const) {
      expect(acting("editor", assign(task, project)), project).toContain(
        "row-level security",
      );
    }
    expect(acting("editor", assign(insertTask("closed"), "b"))).toContain(
      "row-level security",
    );
    const drop = (project: Project) =>
      `WITH gone AS (DELETE FROM task_project WHERE task_id = '${task}' AND project_id = '${projects[project]}' RETURNING 1) SELECT 'gone=' || count(*) FROM gone;`;
    expect(acting("editor", drop("a"))).toContain("gone=0"); // the last one
    expect(acting("editor", assign(task, "b"))).not.toContain("ERROR");
    for (const who of ["commenter", "reader", "admin", "outsider"] as const) {
      expect(acting(who, drop("b")), who).toContain("gone=0");
    }
    expect(acting("right", drop("b"))).toContain("gone=1");
    expect(
      acting(
        "outsider",
        `SELECT app.record_task_change('${task}', 'task', '${task}', 'upsert', 1);`,
      ),
    ).toContain("no member of the workspace");
  });
});

describe("what others see", () => {
  it("is the whole task, but of hidden projects only the number", async () => {
    const task = await create("a", { description: "Auftrag" });
    await ok(
      await request("POST", `${url(task)}/comments`, "left", { body: "Hallo" }),
      201,
    );
    await refusal(await request("GET", url(task), "reader"), 404, "not_found");
    const shared = await added(task);

    const response = await request("GET", url(task), "reader");
    const text = await response.text();
    expect(text).not.toContain(projects.a);
    expect(JSON.parse(text)).toMatchObject({
      description: "Auftrag",
      projects: [{ id: projects.b, name: "b" }],
      hiddenProjects: 1,
    });
    const comments = await ok<Page<{ body: string }>>(
      await request("GET", `${url(task)}/comments`, "reader"),
    );
    expect(comments.data.map(({ body }) => body)).toEqual(["Hallo"]);
    const listed = await ok<Page<Task>>(
      await request(
        "GET",
        `/api/v1/projects/${projects.b}/tasks?limit=100&order=desc&fields=id,projects,hiddenProjects`,
        "reader",
      ),
    );
    expect(listed.data.find(({ id }) => id === task.id)).toEqual({
      id: task.id,
      projects: [{ id: projects.b, name: "b" }],
      hiddenProjects: 1,
    });

    // Whoever sees only one of them does not learn the other from the history either.
    await removed(shared, "b");
    const entries = async (who: Who) =>
      (
        await ok<Page<{ field: string; hidden: boolean; newValue: unknown }>>(
          await request(
            "GET",
            `${url(task)}/history?fields=field,newValue,oldValue,hidden`,
            who,
          ),
        )
      ).data.filter(({ field }) => field === "projects");
    const hidden = {
      field: "projects",
      newValue: null,
      oldValue: null,
      hidden: true,
    };
    expect(await entries("left")).toEqual([hidden, hidden]);
    expect(await entries("editor")).toEqual([
      { ...hidden, hidden: false, newValue: projects.b },
      { ...hidden, hidden: false, oldValue: projects.b },
    ]);
  });

  it("ends only with the last membership that allows it", async () => {
    const task = await added(await create());
    setMember("a", "watcher", null);
    await read(task, "watcher");
    setMember("b", "watcher", null);
    await refusal(await request("GET", url(task), "watcher"), 404, "not_found");
    setMember("a", "watcher", "viewer");
    setMember("b", "watcher", "viewer");
  });
});

describe("the preview", () => {
  it("names exactly the people who would see the task for the first time", async () => {
    const task = await create();
    const start = stored(task);
    const { change, newReaders } = await ok<{
      change: string;
      newReaders: {
        id: string;
        name: string;
        role: string;
        external: boolean;
      }[];
    }>(await preview(task, "b"));
    expect(change).toBe("add");
    expect(
      newReaders.map(({ name, external }) => `${name} ${external}`),
    ).toEqual([
      "Konto external true",
      "Konto reader false",
      "Konto right false",
    ]);
    expect(newReaders[0]).toEqual({
      id: ids.external,
      name: "Konto external",
      role: expect.any(String),
      external: true,
    });
    expect(stored(task)).toBe(start);
    await refusal(await preview(task, "old", "manager"), 409, "conflict");
  });

  it("tells whether the assignee loses the right to edit", async () => {
    const releases = async (assignee: Name) => {
      const task = await added(
        await create("a", { assignee: ids[assignee] }),
        "b",
      );
      const result = await ok<{ change: string; releasesAssignee: boolean }>(
        await preview(task, "a"),
      );
      expect(result.change).toBe("remove");
      return result.releasesAssignee;
    };
    expect(await releases("left")).toBe(true);
    expect(await releases("commenter")).toBe(true);
    expect(await releases("guest")).toBe(false);
  });
});

describe("the projects of a task", () => {
  it("are never doubled and need the current version", async () => {
    const task = await create();
    const shared = await added(task);
    // Again, with the version from before: nothing happens.
    expect(await added(task)).toEqual(shared);
    expect(stored(task)).toBe("a,b");
    expect(
      (
        await refusal(
          await add(task, "closed", "manager"),
          409,
          "version_conflict",
        )
      ).currentVersion,
    ).toBe(2);
    await refusal(await remove(task, "b"), 409, "version_conflict");
    await removed(shared, "b");
    await refusal(
      await remove({ ...shared, version: 3 }, "b"),
      404,
      "not_found",
    );
    await refusal(
      await remove({ ...shared, version: 3 }, "a"),
      409,
      "conflict",
    );
    await refusal(await preview(task, "a"), 409, "conflict");
    expect(stored(task)).toBe("a");
  });

  it("always keep one, also when two are removed at the same time", async () => {
    for (let round = 0; round < 3; round += 1) {
      const task = await added(await create());
      const answers = await Promise.all([
        remove(task, "a"),
        remove(task, "b", "guest"),
      ]);
      expect(answers.map(({ status }) => status).sort()).toEqual([204, 409]);
      const left = await read(task);
      expect(left.projects).toHaveLength(1);
      await refusal(
        await remove(
          left,
          left.projects[0]!.id === projects.a ? "a" : "b",
          "manager",
        ),
        409,
        "conflict",
      );
    }
  });

  it("keep their own place and leave other tasks alone", async () => {
    const other = await added(await create());
    const task = await added(await create());
    const place = psql(
      "postgres",
      `SELECT position > (SELECT position FROM app.task_project WHERE task_id = '${other.id}' AND project_id = '${projects.b}')
         FROM app.task_project WHERE task_id = '${task.id}' AND project_id = '${projects.b}'`,
    );
    expect(place).toBe("t");
    await removed(task, "a");
    expect(stored(other)).toBe("a,b");
    expect((await read(other)).version).toBe(other.version);
  });
});

describe("the changes of the workspace", () => {
  it("tell everybody, also in projects the actor does not see", async () => {
    const task = await create();
    const start = await position("reader");
    const shared = await added(task);
    expect(await since(start, "reader", task.id)).toEqual(["upsert b 2"]);

    // left sees only the first project, its change has to reach the second one all the same.
    const changed = await ok(
      await request("PATCH", url(task), "left", {
        version: shared.version,
        title: "Neu",
      }),
    );
    const comment = await ok<{ id: string; version: number }>(
      await request("POST", `${url(task)}/comments`, "left", { body: "Neu" }),
      201,
    );
    await ok(await request("POST", `${url(task)}/claim`, "left", {}), 201);
    expect(await since(start, "reader", task.id)).toEqual([
      "upsert b 2",
      "upsert b 3",
      "upsert b 3",
    ]);
    expect(await since(start, "reader", comment.id)).toEqual(["upsert b 1"]);

    const before = await position("watcher");
    const lost = await position("reader");
    await removed(changed, "b");
    expect(await since(lost, "reader", task.id)).toEqual(["delete b 4"]);
    // Whoever reads it through the other project keeps it.
    expect(await since(before, "watcher", task.id)).toEqual([
      "delete b 4",
      "upsert a 4",
    ]);
    await refusal(await request("GET", url(task), "reader"), 404, "not_found");
  });

  it("name the neighbours of a task, hidden ones included", async () => {
    const [task, hidden] = [await create(), await create("b")];
    await ok(
      await request("PUT", `${url(task)}/blocked-by/${hidden.id}`, "manager"),
    );
    const start = await position("reader");
    // left does not see the blocking task.
    const trashed = await ok<{ version: number }>(
      await request("DELETE", url(task), "left", undefined, {
        "If-Match": "1",
      }),
    );
    expect(await since(start, "reader", hidden.id)).toEqual(["upsert b 1"]);
    await ok(
      await request("POST", `${url(task)}/restore`, "left", {
        version: trashed.version,
      }),
    );
    const restored = await read(task);
    await added(restored);
    expect(await since(start, "reader", hidden.id)).toEqual([
      "upsert b 1",
      "upsert b 1",
      "upsert b 1",
    ]);
  });
});

describe("the assignee", () => {
  const assigned = async (who: Name, project: Project = "a") =>
    create(project, { assignee: ids[who] });

  // The tests take these memberships away.
  beforeEach(() => {
    psql(
      "postgres",
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
       VALUES ('${ws.own}', '${ids.guest}', ${role("guest")}) ON CONFLICT DO NOTHING`,
    );
    setMember("a", "guest", "editor");
    setMember("b", "guest", "editor");
  });

  it("goes when the task leaves the only project that allows editing", async () => {
    const gone = await added(await assigned("left"));
    await removed(gone, "a");
    expect(await read(gone)).toMatchObject({ assignee: null, version: 3 });
    const history = await ok<
      Page<{ field: string; oldValue: unknown; newValue: unknown }>
    >(
      await request(
        "GET",
        `${url(gone)}/history?fields=field,oldValue,newValue`,
        "manager",
      ),
    );
    expect(history.data.slice(-1)).toEqual([
      { field: "assignee", oldValue: ids.left, newValue: null },
    ]);

    const kept = await added(await assigned("guest"));
    await removed(kept, "a");
    expect((await read(kept)).assignee).toBe(ids.guest);
  });

  it("goes with the role or the membership, unless another project keeps the right", async () => {
    const only = await assigned("guest");
    const both = await added(await assigned("guest"));
    const start = await position("watcher");
    setMember("a", "guest", "commenter");
    expect(await read(only)).toMatchObject({ assignee: null, version: 2 });
    expect((await read(both)).assignee).toBe(ids.guest);
    expect(await since(start, "watcher", only.id)).toEqual(["upsert a 2"]);
    expect(await since(start, "watcher", both.id)).toEqual([]);

    setMember("b", "guest", null);
    expect(await read(both)).toMatchObject({
      assignee: null,
      version: both.version + 1,
    });
    // The order among projects is none to rely on.
    expect((await since(start, "watcher", both.id)).sort()).toEqual([
      "upsert a 3",
      "upsert b 3",
    ]);

    // A change of role that keeps the right changes nothing.
    setMember("a", "guest", "editor");
    const stays = await assigned("guest");
    setMember("a", "guest", "manager");
    expect(await read(stays)).toMatchObject({
      assignee: ids.guest,
      version: 1,
    });
  });

  it("goes in every project when the membership in the workspace ends", async () => {
    const tasks = [
      await assigned("guest"),
      await assigned("guest", "b"),
      await added(await assigned("guest")),
    ];
    const start = await position("watcher");
    psql(
      "postgres",
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.guest}'`,
    );
    for (const task of tasks) {
      expect((await read(task)).assignee).toBeNull();
      expect(await since(start, "watcher", task.id)).toHaveLength(
        task.projects.length,
      );
    }
  });

  it("is nobody when the right goes at the same moment", async () => {
    const task = await create();
    const session = psqlConnection();
    let output = "";
    session.stdout!.on("data", (chunk) => (output += String(chunk)));
    session.stdin!.write(
      `BEGIN; SELECT set_config('buketz.acting_account', '${ids.manager}', true);
DELETE FROM project_member WHERE project_id = '${projects.a}' AND user_id = '${ids.guest}';
SELECT 'deleted';\n`,
    );
    await waitFor(
      async () => output,
      (text) => text.includes("deleted"),
      10_000,
      50,
    );
    // The operation still finds the membership and then waits for the other transaction.
    const assigning = request("PATCH", url(task), "manager", {
      version: 1,
      assignee: ids.guest,
    });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    session.stdin!.end("COMMIT;\n");
    expect((await ok(await assigning)).assignee).toBeNull();
    expect((await read(task)).assignee).toBeNull();
  });
});
// repeat evidence
