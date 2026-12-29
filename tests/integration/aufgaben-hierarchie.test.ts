import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Subtasks through the API. Everything is created and removed with SQL, so the stack stays free of
// test data.
const run = randomBytes(4).toString("hex");
const names = [
  "both", // edits both projects
  "editor", // edits the first project
  "right", // edits the second project
  "reader", // reads the first project
  "commenter", // comments in the first project
  "mixed", // edits the first project and reads the second
  "outsider", // edits a project of another workspace
  "two", // edits the first project and the one of the other workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Linked = { id: string; title: string; statusCategory: string };
type Task = {
  id: string;
  title: string;
  version: number;
  statusCategory: string;
  assignee: string | null;
  projects: { id: string }[];
  parent: Linked | null;
  hiddenParent: boolean;
  subtasks: Linked[];
  hiddenSubtasks: number;
  openSubtasks: number;
};
type Page<T> = { data: T[]; nextCursor: string | null };
type Entry = {
  field: string;
  oldValue: string | null;
  newValue: string | null;
  hidden: boolean;
};

const request = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  who: Name = "both",
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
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
type Ref = { id: string };
const path = ({ id }: Ref) => `/api/v1/tasks/${id}`;
const create = async (
  title: string,
  project: string = projects[0],
  who: Name = "both",
) =>
  ok(
    await request("POST", `/api/v1/projects/${project}/tasks`, who, { title }),
    201,
  );
/** A task in both projects. */
const createShared = async (title: string) => {
  const { id, version } = await create(title);
  return ok(
    await request("PUT", `${path({ id })}/projects/${projects[1]}`, "both", {
      version,
    }),
  );
};
const read = async (task: Ref, who: Name = "both") =>
  ok(await request("GET", path(task), who));
const addBelow = (
  parent: Ref,
  title: string,
  who: Name = "both",
  more: object = {},
) => request("POST", `${path(parent)}/subtasks`, who, { title, ...more });
const move = (
  task: { id: string; version: number },
  parent: Ref | null,
  who: Name = "both",
) =>
  request("PUT", `${path(task)}/parent`, who, {
    version: task.version,
    parent: parent && parent.id,
  });
const linked = ({ id, title, statusCategory }: Task) => ({
  id,
  shortId: expect.any(String),
  title,
  statusCategory,
});
const setStatus = async (task: Ref, status: string, who: Name = "both") =>
  ok(
    await request("PATCH", path(task), who, {
      version: (await read(task, who)).version,
      status,
    }),
  );
const status: Record<string, string> = {};

const changes = `/api/v1/workspaces/${ws.own}/changes`;
const position = async () =>
  (await ok<{ nextCursor: string }>(await request("GET", changes))).nextCursor;
const since = async (cursor: string) =>
  (
    await ok<
      Page<{ kind: string; id: string; projectId: string; version: number }>
    >(await request("GET", `${changes}?limit=100&after=${cursor}`))
  ).data
    .map(
      ({ kind, id, projectId, version }) =>
        `${kind} ${id} ${projectId} ${version}`,
    )
    .sort();
const upserts = (...tasks: [task: Task, ...projects: string[]][]) =>
  tasks
    .flatMap(([{ id, version }, ...within]) =>
      within.map((project) => `upsert ${id} ${project} ${version}`),
    )
    .sort();
/** Entries about the hierarchy only. */
const history = async (task: Ref, who: Name = "both") =>
  (
    await ok<Page<Entry>>(
      await request(
        "GET",
        `${path(task)}/history?limit=100&fields=field,oldValue,newValue,hidden`,
        who,
      ),
    )
  ).data.filter(({ field }) => field === "parent" || field === "subtasks");
const entry = (
  field: "parent" | "subtasks",
  oldTask: Ref | null,
  newTask: Ref | null,
) => ({
  field,
  oldValue: oldTask && oldTask.id,
  newValue: newTask && newTask.id,
  hidden: false,
});
const hiddenEntry = (field: "parent" | "subtasks") => ({
  field,
  oldValue: null,
  newValue: null,
  hidden: true,
});
const listed = async (
  parent: string,
  who: Name = "both",
  project: string = projects[0],
) =>
  (
    await ok<Page<Ref>>(
      await request(
        "GET",
        `/api/v1/projects/${project}/tasks?limit=100&parent=${parent}`,
        who,
      ),
    )
  ).data.map(({ id }) => id);
const counted = async (parent: string, who: Name = "both") =>
  (
    await ok<{ data: { count: number }[] }>(
      await request(
        "GET",
        `/api/v1/projects/${projects[0]}/task-counts?groupBy=status&parent=${parent}`,
        who,
      ),
    )
  ).data.reduce((sum, { count }) => sum + count, 0);
const state = () =>
  psql(
    "postgres",
    `SELECT coalesce(string_agg(h::text, ';' ORDER BY h::text), '') || (SELECT count(*) || '/' || sum(version) FROM app.task WHERE workspace_id = '${ws.own}')
       FROM app.task_parent h WHERE workspace_id = '${ws.own}'`,
  );

const forgetRequests = `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));`;

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name) =>
    `('${workspace}', '${ids[n]}', ${role("member")})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(`project_${key}`)})`;
  const [a, b] = projects;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-hierarchie-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Hier 1 ${run}'), ('${ws.other}', 'Hier 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...names.filter((n) => n !== "outsider").map((n) => member(ws.own, n)),
    member(ws.other, "two"),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${a}', '${ws.own}', 'A'), ('${b}', '${ws.own}', 'B'), ('${foreignProject}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(a, ws.own, "both", "editor"),
    projectMember(b, ws.own, "both", "editor"),
    projectMember(a, ws.own, "editor", "editor"),
    projectMember(b, ws.own, "right", "editor"),
    projectMember(a, ws.own, "reader", "viewer"),
    projectMember(a, ws.own, "commenter", "commenter"),
    projectMember(a, ws.own, "mixed", "editor"),
    projectMember(b, ws.own, "mixed", "viewer"),
    projectMember(a, ws.own, "two", "editor"),
    projectMember(foreignProject, ws.other, "two", "editor"),
    projectMember(foreignProject, ws.other, "outsider", "editor"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'hier ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
  for (const category of ["open", "done", "discarded"]) {
    status[category] = psql(
      "postgres",
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = '${category}' AND active ORDER BY position, id LIMIT 1`,
    );
  }
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `${forgetRequests}
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.task_parent WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

// Together the tests send more requests than a token has per minute.
beforeEach(() => {
  psql("postgres", forgetRequests);
});

describe("creating a subtask", () => {
  it("puts it into the projects of the parent in which the account edits", async () => {
    const parent = await createShared("Haupt");
    const start = await position();
    const first = await ok(
      await addBelow(parent, "eins", "both", { assignee: ids.right }),
      201,
    );
    expect(first).toMatchObject({
      version: 1,
      assignee: ids.right,
      parent: linked(parent),
      hiddenParent: false,
      subtasks: [],
    });
    expect(first.projects.map(({ id }) => id).sort()).toEqual(
      [...projects].sort(),
    );
    // The parent keeps its version, but its subtasks changed.
    expect(await since(start)).toEqual(
      upserts([first, ...projects], [parent, ...projects]),
    );

    const second = await ok(await addBelow(parent, "zwei", "mixed"), 201);
    expect(second.projects.map(({ id }) => id)).toEqual([projects[0]]);
    expect(second).toMatchObject({ parent: linked(parent) });
    expect(await read(parent)).toMatchObject({
      version: parent.version,
      subtasks: [linked(first), linked(second)],
      hiddenSubtasks: 0,
      openSubtasks: 2,
    });
    expect(await history(first)).toEqual([entry("parent", null, parent)]);
    expect(await history(parent)).toEqual([
      entry("subtasks", null, first),
      entry("subtasks", null, second),
    ]);
  });

  it("happens once per idempotency key", async () => {
    const parent = await create("Einmal");
    const headers = { "Idempotency-Key": randomUUID() };
    const send = () =>
      request(
        "POST",
        `${path(parent)}/subtasks`,
        "both",
        { title: "nur eine" },
        headers,
      );
    const first = await ok(await send(), 201);
    expect(await ok(await send(), 201)).toEqual(first);
    expect((await read(parent)).subtasks).toEqual([linked(first)]);
  });

  it("needs the permission to edit the parent", async () => {
    const parent = await create("Geschützt");
    const hidden = await create("Fern", projects[1]);
    const before = state();
    for (const who of ["reader", "commenter"] as const) {
      await refusal(await addBelow(parent, "x", who), 403, "forbidden");
    }
    await refusal(await addBelow(hidden, "x", "mixed"), 403, "forbidden");
    for (const who of ["outsider", "right"] as const) {
      await refusal(await addBelow(parent, "x", who), 404, "not_found");
    }
    await refusal(await addBelow({ id: randomUUID() }, "x"), 404, "not_found");
    await refusal(await addBelow(parent, " "), 400, "invalid_request");
    expect(state()).toBe(before);
  });
});

describe("moving a task", () => {
  it("changes its parent and nothing about projects", async () => {
    const [a, b] = [await create("a"), await create("b", projects[1])];
    const task = await create("wandert");
    const below = await ok(await addBelow(task, "geht mit"), 201);

    let start = await position();
    const first = await ok(await move(task, a));
    expect(first).toMatchObject({
      version: 2,
      parent: linked(a),
      projects: [{ id: projects[0] }],
      subtasks: [linked(below)],
    });
    expect(await since(start)).toEqual(
      upserts([first, projects[0]], [a, projects[0]]),
    );

    start = await position();
    const second = await ok(await move(first, b));
    expect(second).toMatchObject({ version: 3, parent: linked(b) });
    expect(second.projects.map(({ id }) => id)).toEqual([projects[0]]);
    expect(await since(start)).toEqual(
      upserts([second, projects[0]], [a, projects[0]], [b, projects[1]]),
    );
    expect(await read(a)).toMatchObject({ version: 1, subtasks: [] });

    // Nothing to do, so the version stays.
    start = await position();
    expect(await ok(await move(second, b))).toEqual(second);
    expect(await since(start)).toEqual([]);

    const third = await ok(await move(second, null));
    expect(third).toMatchObject({
      version: 4,
      parent: null,
      hiddenParent: false,
      subtasks: [linked(below)],
    });
    expect((await read(b)).subtasks).toEqual([]);
    expect(await history(task)).toEqual([
      entry("subtasks", null, below),
      entry("parent", null, a),
      entry("parent", a, null),
      entry("parent", null, b),
      entry("parent", b, null),
    ]);
    expect(await history(a)).toEqual([
      entry("subtasks", null, task),
      entry("subtasks", task, null),
    ]);
  });

  it("needs the current version and an idempotency key", async () => {
    const [task, parent] = [await create("t"), await create("p")];
    const conflict = await refusal(
      await move({ ...task, version: 9 }, parent),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(1);
    await refusal(
      await request("PUT", `${path(task)}/parent`, "both", {
        parent: parent.id,
      }),
      400,
      "invalid_request",
    );
    await refusal(
      await fetch(new URL(`${path(task)}/parent`, baseUrl), {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${tokens.both.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ version: 1, parent: parent.id }),
      }),
      400,
      "idempotency_key_required",
    );
    const headers = { "Idempotency-Key": randomUUID() };
    const send = () =>
      request(
        "PUT",
        `${path(task)}/parent`,
        "both",
        { version: 1, parent: parent.id },
        headers,
      );
    const moved = await ok(await send());
    expect(await ok(await send())).toEqual(moved);
  });

  it("needs the permission to edit the task and the new parent only", async () => {
    const [task, parent] = [await create("t"), await create("p")];
    const readable = await create("nur lesbar", projects[1]);
    const foreign = await create("fremd", foreignProject, "two");
    const before = state();
    for (const who of ["reader", "commenter"] as const) {
      await refusal(await move(task, parent, who), 403, "forbidden");
      await refusal(await move(task, null, who), 403, "forbidden");
    }
    await refusal(await move(task, readable, "mixed"), 403, "forbidden");
    await refusal(await move(readable, task, "mixed"), 403, "forbidden");
    for (const who of ["outsider", "right"] as const) {
      await refusal(await move(task, parent, who), 404, "not_found");
    }
    // Never across workspaces, even for an editor of both.
    const error = await refusal(
      await move(task, foreign, "two"),
      400,
      "invalid_request",
    );
    expect(error.field).toBe("parent");
    // A hidden parent is refused like one that does not exist at all.
    const [hidden, missing] = [
      await refusal(await move(task, readable, "editor"), 404, "not_found"),
      await refusal(
        await move(task, { id: randomUUID() }, "editor"),
        404,
        "not_found",
      ),
    ];
    expect(hidden).toEqual(missing);
    expect(state()).toBe(before);
  });
});

describe("cycles", () => {
  it("refuses direct and indirect ones", async () => {
    const top = await create("oben");
    const middle = await create("Mitte", projects[1]);
    const bottom = await create("unten");
    await ok(await move(middle, top));
    await ok(await move(bottom, middle));
    const before = state();
    for (const parent of [top, middle, bottom]) {
      const error = await refusal(await move(top, parent), 409, "conflict");
      expect(error.field).toBe("parent");
    }
    // Also through a task the account does not see.
    const error = await refusal(
      await move(top, bottom, "editor"),
      409,
      "conflict",
    );
    expect(JSON.stringify(error)).not.toContain(middle.id);
    expect(state()).toBe(before);
  });

  it("refuses them when moved at the same time", async () => {
    for (let round = 0; round < 5; round++) {
      const [a, b] = [await create("r1"), await create("r2")];
      const direct = await Promise.all([move(a, b), move(b, a, "editor")]);
      expect(direct.map((response) => response.status).sort()).toEqual([
        200, 409,
      ]);
      const [c, d, e] = [
        await create("r3"),
        await create("r4"),
        await create("r5"),
      ];
      const indirect = await Promise.all([
        move(c, d),
        move(d, e, "editor"),
        move(e, c, "two"),
      ]);
      expect(indirect.map((response) => response.status).sort()).toEqual([
        200, 200, 409,
      ]);
    }
  }, 60_000);
});

describe("hidden tasks", () => {
  it("show only a hint and a number", async () => {
    const parent = await create("geheim oben", projects[1]);
    const task = await create("sichtbar");
    const shown = await create("sichtbar unten");
    const child = await create("geheim unten", projects[1]);
    const moved = await ok(await move(task, parent));
    await ok(await move(shown, moved));
    await ok(await move(child, moved));

    for (const who of ["editor", "reader"] as const) {
      const response = await request("GET", path(task), who);
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({
        parent: null,
        hiddenParent: true,
        subtasks: [linked(shown)],
        hiddenSubtasks: 1,
        openSubtasks: 2,
      });
      for (const secret of [parent.id, child.id, "geheim"]) {
        expect(text).not.toContain(secret);
      }
    }
    expect(await read(task)).toMatchObject({
      parent: linked(parent),
      hiddenParent: false,
      hiddenSubtasks: 0,
    });
    expect(await history(task, "editor")).toEqual([
      hiddenEntry("parent"),
      entry("subtasks", null, shown),
      hiddenEntry("subtasks"),
    ]);

    // Leaving a hidden parent needs no permission there, and its members learn of it.
    const start = await position();
    const response = await move(moved, null, "editor");
    const text = await response.clone().text();
    const free = await ok(response);
    expect(free).toMatchObject({ version: 3, hiddenParent: false });
    expect(text).not.toContain(parent.id);
    expect(await since(start)).toEqual(
      upserts([free, projects[0]], [parent, projects[1]]),
    );
    expect(await history(parent)).toEqual([
      entry("subtasks", null, task),
      entry("subtasks", task, null),
    ]);
    expect(await history(parent, "right")).toEqual([
      hiddenEntry("subtasks"),
      hiddenEntry("subtasks"),
    ]);
  });
});

describe("the filter by parent", () => {
  it("finds the subtasks of a task and tasks without a parent", async () => {
    const [free, parent] = [await create("frei"), await create("oben")];
    const hidden = await create("verborgen", projects[1]);
    const child = await ok(await addBelow(parent, "unten"), 201);
    const deeper = await ok(await addBelow(child, "tiefer"), 201);
    const orphan = await create("unter verborgener");
    await ok(await move(orphan, hidden));

    expect(await listed(parent.id)).toEqual([child.id]);
    expect(await listed(`${parent.id},${child.id}`)).toEqual([
      child.id,
      deeper.id,
    ]);
    expect(await counted(parent.id, "reader")).toBe(1);
    for (const who of ["both", "editor"] as const) {
      const none = await listed("none", who);
      expect(none).toContain(free.id);
      expect(none).toContain(parent.id);
      for (const { id } of [child, deeper, orphan]) {
        expect(none).not.toContain(id);
      }
      expect(await counted("none", who)).toBe(none.length);
      const either = await listed(`none,${parent.id}`, who);
      expect(either).toContain(child.id);
      expect(either).toHaveLength(none.length + 1);
    }

    // A hidden parent answers like one that does not exist.
    expect(await listed(hidden.id)).toEqual([orphan.id]);
    expect(await counted(hidden.id)).toBe(1);
    for (const id of [hidden.id, randomUUID()]) {
      expect(await listed(id, "editor")).toEqual([]);
      expect(await counted(id, "editor")).toBe(0);
    }
    await refusal(
      await request("GET", `/api/v1/projects/${projects[0]}/tasks?parent=oben`),
      400,
      "invalid_request",
    );
  });
});

describe("the status of a parent", () => {
  it("changes alone and tells how many subtasks are open", async () => {
    const parent = await create("fertig");
    const open = await ok(await addBelow(parent, "offen"), 201);
    const finished = await ok(await addBelow(parent, "erledigt"), 201);
    const dropped = await ok(await addBelow(parent, "verworfen"), 201);
    const hidden = await create("verborgen offen", projects[1]);
    await ok(await move(hidden, parent));
    await setStatus(finished, status.done!);
    await setStatus(dropped, status.discarded!);

    expect(await setStatus(parent, status.done!, "editor")).toMatchObject({
      statusCategory: "done",
      openSubtasks: 2,
      hiddenSubtasks: 1,
    });
    expect(await read(open)).toMatchObject({
      statusCategory: "open",
      version: 1,
    });
    await setStatus(open, status.done!);
    await setStatus(hidden, status.done!);
    expect((await read(parent)).openSubtasks).toBe(0);
  });
});

describe("a parent in the trash", () => {
  const remove = async (task: Ref) =>
    ok(
      await request("DELETE", path(task), "both", undefined, {
        "If-Match": `"${(await read(task)).version}"`,
      }),
    );
  /** Below a task that is in the trash, whatever deleting does to its subtasks. */
  const strand = (task: Ref, parent: Ref) =>
    psql(
      "postgres",
      `INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES ('${task.id}', '${parent.id}', '${ws.own}')`,
    );

  it("counts as none, takes no subtasks and still closes a cycle", async () => {
    const [parent, task] = [await create("weg"), await create("bleibt")];
    const target = await create("Ziel");
    await remove(parent);
    strand(task, parent);
    expect(await read(task)).toMatchObject({
      parent: null,
      hiddenParent: false,
    });
    expect(await listed("none")).toContain(task.id);
    await refusal(await addBelow(parent, "x"), 404, "not_found");
    await refusal(await move(target, parent), 404, "not_found");
    strand(parent, target);
    await refusal(await move(target, task), 409, "conflict");
  });

  it("can be deleted for good while a subtask remains", async () => {
    const [parent, task] = [await create("läuft ab"), await create("bleibt")];
    await remove(parent);
    strand(task, parent);
    psql(
      "postgres",
      `UPDATE app.task SET deleted_at = now() - interval '30 days 1 minute' WHERE id = '${parent.id}'`,
    );
    const start = await position();
    psql("buketz_app", "INSERT INTO job (type) VALUES ('tasks.purge')");
    expect(
      await waitFor(
        async () =>
          psql(
            "postgres",
            `SELECT (SELECT count(*) FROM app.task WHERE id = '${parent.id}')
                  + (SELECT count(*) FROM app.task_parent WHERE task_id = '${task.id}')`,
          ),
        (count) => count === "0",
        30_000,
        500,
      ),
    ).toBe("0");
    expect(await read(task)).toEqual(task);
    expect((await since(start)).map((change) => change.split(" ", 2))).toEqual([
      ["delete", parent.id],
    ]);
  });
});

describe("the database", () => {
  it("holds the same lines", async () => {
    const [task, parent] = [await create("t"), await create("p")];
    const below = await ok(await addBelow(task, "unten"), 201);
    const hidden = await create("verborgen", projects[1]);
    const foreign = await create("fremd", foreignProject, "two");
    const before = state();
    const as = (n: Name, sql: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) <> '';
${sql}
COMMIT;`,
      );
    const set = (child: Ref, above: Ref) =>
      `SELECT app.set_task_parent('${child.id}', '${above.id}');`;

    // Cycles, for an account that may edit all of it.
    for (const above of [task, below]) {
      expect(as("both", set(task, above))).toContain("below itself");
    }
    expect(
      psqlSession(
        "postgres",
        `INSERT INTO app.task_parent VALUES ('${task.id}', '${task.id}', '${ws.own}');`,
      ),
    ).toContain("check constraint");
    // Other workspaces and missing permissions.
    expect(as("two", set(task, foreign))).toContain("foreign key");
    for (const n of ["reader", "commenter", "right", "outsider"] as const) {
      expect(as(n, set(task, parent)), n).toContain("no permission");
    }
    expect(as("editor", set(task, hidden))).toContain("no permission");
    expect(as("editor", set(hidden, task))).toContain("no permission");
    // No way around the function.
    expect(
      as(
        "both",
        `INSERT INTO task_parent VALUES ('${task.id}', '${parent.id}', '${ws.own}');`,
      ),
    ).toContain("row-level security");
    as("both", `UPDATE task_parent SET parent_id = '${parent.id}';`);
    as("both", "DELETE FROM task_parent;");
    // Nothing for whoever sees none of the tasks.
    const seen = `SELECT 'sees ' || count(*) FROM task_parent;
SELECT 'told ' || app.has_task_parent('${below.id}') || app.count_hidden_subtasks('${task.id}') || app.count_open_subtasks('${task.id}') || app.task_is_within('${below.id}', '${task.id}');`;
    expect(as("outsider", seen)).toMatch(/sees 0\s+told false00false/);
    expect(
      as(
        "outsider",
        `SELECT app.record_task_changes(ARRAY['${task.id}']::uuid[]);`,
      ),
    ).toContain("no member");
    expect(state()).toBe(before);
  });
});
