import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SUBTREE_MAX_TASKS } from "@/lib/tasks/rules";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlConnection, psqlSession, waitFor } from "./stack";

// Sharing, removing, deleting and restoring a task with everything below it, and the next task,
// through the API. Everything is created and removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const roles = {
  both: { a: "editor", b: "editor", c: "editor", next: "editor" },
  left: { a: "editor", c: "editor", next: "editor" }, // sees nothing of b
  right: { b: "editor" },
  viewer: { a: "viewer", b: "viewer", c: "editor" },
  commenter: { a: "commenter", b: "commenter" },
  outsider: { foreign: "editor" }, // member of another workspace
} as const satisfies Record<string, Partial<Record<Project, string>>>;
type Name = keyof typeof roles;
type Project = "a" | "b" | "c" | "next" | "foreign";
const names = Object.keys(roles) as Name[];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const projects: Record<Project, string> = {
  a: randomUUID(),
  b: randomUUID(),
  c: randomUUID(),
  next: randomUUID(),
  foreign: randomUUID(),
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Ref = { id: string };
type Linked = Ref & { title: string };
type Task = Linked & {
  version: number;
  assignee: string | null;
  parent: Linked | null;
  hiddenParent: boolean;
  subtasks: Linked[];
};
type Subtree = { subtree: { affected: Linked[]; hidden: number } };
type Trashed = Linked & { version: number; deletedWith: string | null };
type Page<T> = { data: T[]; nextCursor: string | null };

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
  return body.error as { message: string; next: string };
}
const path = ({ id }: Ref) => `/api/v1/tasks/${id}`;
const read = async (task: Ref, who: Name = "both") =>
  ok(await request("GET", path(task), who));
const version = (task: Ref) =>
  Number(
    psql("postgres", `SELECT version FROM app.task WHERE id = '${task.id}'`),
  );
const create = async (title: string, project: Project = "a", more = {}) =>
  ok(
    await request(
      "POST",
      `/api/v1/projects/${projects[project]}/tasks`,
      "both",
      { title, ...more },
    ),
    201,
  );
/** A task of one project below another one, whatever the projects of that one are. */
const below = async (
  parent: Ref,
  title: string,
  project: Project = "a",
  more = {},
) => {
  const task = await create(title, project, more);
  return ok(
    await request("PUT", `${path(task)}/parent`, "both", {
      version: 1,
      parent: parent.id,
    }),
  );
};
const link = (task: Ref, project: Project) =>
  `${path(task)}/projects/${projects[project]}`;
const share = (task: Ref, project: Project, who: Name = "both", more = {}) =>
  request("PUT", link(task, project), who, { version: version(task), ...more });
const unshare = (task: Ref, project: Project, who: Name = "both", query = "") =>
  request("DELETE", `${link(task, project)}${query}`, who, undefined, {
    "If-Match": String(version(task)),
  });
const preview = (task: Ref, project: Project, who: Name = "both", query = "") =>
  request("GET", `${link(task, project)}/preview${query}`, who);
const remove = (task: Ref, who: Name = "both") =>
  request("DELETE", path(task), who, undefined, {
    "If-Match": String(version(task)),
  });
const deletionPreview = (task: Ref, who: Name = "both") =>
  request("GET", `${path(task)}/deletion-preview`, who);
const restore = (task: Ref, who: Name = "both") =>
  request("POST", `${path(task)}/restore`, who, { version: version(task) });
const trash = async (project: Project = "a", who: Name = "both") =>
  (
    await ok<Page<Trashed>>(
      await request(
        "GET",
        `/api/v1/projects/${projects[project]}/trash/tasks?limit=100`,
        who,
      ),
    )
  ).data;
const inTrash = async (project?: Project, who?: Name) =>
  (await trash(project, who)).map(({ id }) => id);
const titles = ({ subtree }: Subtree) =>
  subtree.affected.map(({ title }) => title);
/** The projects of a task in the database. */
const stored = (task: Ref) =>
  psql(
    "postgres",
    `SELECT string_agg(p.name, ',' ORDER BY p.name) FROM app.task_project tp
       JOIN app.project p ON p.id = tp.project_id WHERE tp.task_id = '${task.id}'`,
  );
/** Everything a refused call could have changed. */
const state = () =>
  psql(
    "postgres",
    `SELECT md5((SELECT string_agg(t::text, ';' ORDER BY t.id) FROM app.task t WHERE workspace_id = '${ws.own}')
          || (SELECT string_agg(p::text, ';' ORDER BY p.task_id, p.project_id) FROM app.task_project p WHERE workspace_id = '${ws.own}')
          || (SELECT count(*) FROM app.task_history WHERE workspace_id = '${ws.own}')
          || '/' || (SELECT count(*) FROM app.change WHERE workspace_id = '${ws.own}'))`,
  );

const changes = `/api/v1/workspaces/${ws.own}/changes`;
const position = async () =>
  (await ok<{ nextCursor: string }>(await request("GET", changes))).nextCursor;
/** kind, task and project of each entry since then. */
const since = async (cursor: string, tasks: Linked[]) =>
  (
    await ok<Page<{ kind: string; id: string; projectId: string }>>(
      await request("GET", `${changes}?limit=100&after=${cursor}`),
    )
  ).data
    .map(({ kind, id, projectId }) => {
      const task = tasks.find((other) => other.id === id);
      const project = Object.entries(projects).find(([, p]) => p === projectId);
      return `${kind} ${task?.title} ${project?.[0]}`;
    })
    .sort();
const history = async (task: Ref) =>
  (
    await ok<Page<{ field: string }>>(
      await request("GET", `${path(task)}/history?limit=100&fields=field`),
    )
  ).data.map(({ field }) => field);

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const forgetRequests = `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));`;

beforeAll(() => {
  const workspaceOf = (foreign: boolean) => (foreign ? ws.other : ws.own);
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-teilbaum-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Teil 1 ${run}'), ('${ws.other}', 'Teil 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${workspaceOf(n === "outsider")}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${Object.entries(projects)
    .map(([p, id]) => `('${id}', '${workspaceOf(p === "foreign")}', '${p}')`)
    .join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${names
    .flatMap((n) =>
      Object.entries(roles[n]).map(
        ([p, key]) =>
          `('${projects[p as Project]}', '${workspaceOf(p === "foreign")}', '${ids[n]}', ${role(`project_${key}`)})`,
      ),
    )
    .join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'teil ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `${forgetRequests}
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

// Together the tests send more requests than a token has per minute.
beforeEach(() => {
  psql("postgres", forgetRequests);
});

describe("adding to a project", () => {
  it("takes everything below along", async () => {
    const top = await create("oben");
    const middle = await below(top, "Mitte");
    const already = await below(middle, "schon da", "b");
    const bottom = await below(already, "unten");
    const tasks = [top, middle, already, bottom];

    const plan = await ok<{
      change: string;
      subtasks: number;
      newReaders: { name: string }[];
    }>(await preview(top, "b"));
    expect(plan).toMatchObject({ change: "add", subtasks: 2 });
    expect(plan.newReaders.map(({ name }) => name)).toEqual(["Konto right"]);

    const start = await position();
    const shared = await ok<Task & Subtree>(await share(top, "b"));
    expect(shared).toMatchObject({ id: top.id, version: top.version + 1 });
    expect(shared.subtree).toEqual({
      affected: [
        {
          id: middle.id,
          shortId: expect.any(String),
          title: "Mitte",
          statusCategory: "open",
        },
        {
          id: bottom.id,
          shortId: expect.any(String),
          title: "unten",
          statusCategory: "open",
        },
      ],
      hidden: 0,
    });
    expect(tasks.map(stored)).toEqual(["a,b", "a,b", "b", "a,b"]);
    expect(await since(start, tasks)).toEqual([
      "upsert Mitte a",
      "upsert Mitte b",
      "upsert oben a",
      "upsert oben b",
      // Its parent and its subtask appeared.
      "upsert schon da b",
      "upsert unten a",
      "upsert unten b",
    ]);
    expect(version(already)).toBe(already.version);
    expect((await history(bottom)).at(-1)).toBe("projects");
    expect(await read(bottom, "right")).toMatchObject({
      parent: { id: already.id },
    });

    // Once more there is nothing to do.
    const before = state();
    expect(titles(await ok<Subtree>(await share(top, "b")))).toEqual([]);
    expect(state()).toBe(before);
  });

  it("takes only the task on request, and the rest later", async () => {
    const top = await create("allein");
    const child = await below(top, "bleibt");
    expect(
      await ok(await preview(top, "b", "both", "?scope=task")),
    ).toMatchObject({ change: "add", subtasks: 0 });
    const alone = await ok<Task & Subtree>(
      await share(top, "b", "both", { scope: "task" }),
    );
    expect(alone.subtree).toEqual({ affected: [], hidden: 0 });
    expect([stored(top), stored(child)]).toEqual(["a,b", "a"]);

    expect(
      await ok(await preview(top, "b", "both", "?change=add")),
    ).toMatchObject({
      change: "add",
      subtasks: 1,
      newReaders: [{ name: "Konto right" }],
    });
    const rest = await ok<Task & Subtree>(await share(top, "b"));
    expect(titles(rest)).toEqual(["bleibt"]);
    expect(rest.version).toBe(alone.version);
    expect(stored(child)).toBe("a,b");
  });

  it("changes nothing without the permission for one task below", async () => {
    const top = await create("geteilt");
    const middle = await below(top, "sichtbar");
    const hidden = await below(middle, "geheim", "b");
    const before = state();
    // left does not see the lowest one.
    for (const response of [
      await share(top, "c", "left"),
      await preview(top, "c", "left"),
    ]) {
      const error = await refusal(response, 403, "forbidden");
      expect(error.message).toContain("1 that the account does not see");
      expect(JSON.stringify(error)).not.toContain(hidden.id);
      expect(JSON.stringify(error)).not.toContain("geheim");
    }
    expect(state()).toBe(before);
    // viewer edits in c and sees all of it, but may share none of the others.
    const own = await create("eigene", "c");
    await ok(
      await request("PUT", `${path(top)}/parent`, "both", {
        version: top.version,
        parent: own.id,
      }),
    );
    await ok(await share(own, "b", "both", { scope: "task" }));
    const setRole = (key: string) =>
      psql(
        "postgres",
        `UPDATE app.project_member SET role_id = ${role(key)} WHERE project_id = '${projects.b}' AND user_id = '${ids.viewer}'`,
      );
    setRole("project_editor");
    const second = state();
    const error = await refusal(
      await share(own, "b", "viewer"),
      403,
      "forbidden",
    );
    expect(state()).toBe(second);
    setRole("project_viewer");
    expect(error.message).toContain(`"geteilt" (${top.id})`);
    expect(error.message).toContain(`"sichtbar" (${middle.id})`);
    expect(error.message).not.toContain("does not see");
    expect(stored(top)).toBe("a");
    await ok(await share(top, "c", "left", { scope: "task" }));
  });

  it("is limited in its size", async () => {
    const top = await create("groß");
    const grow = (count: number) =>
      psql(
        "postgres",
        `WITH new AS (SELECT gen_random_uuid() AS id FROM generate_series(1, ${count})),
  placed AS (INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${projects.a}', '${ws.own}' FROM new),
  made AS (INSERT INTO app.task (id, workspace_id, title, status_id)
           SELECT new.id, '${ws.own}', 'eine von vielen', t.status_id FROM new, app.task t WHERE t.id = '${top.id}')
INSERT INTO app.task_parent (task_id, parent_id, workspace_id) SELECT id, '${top.id}', '${ws.own}' FROM new`,
      );
    grow(SUBTREE_MAX_TASKS);
    expect(
      titles(await ok<Task & Subtree>(await share(top, "b"))),
    ).toHaveLength(SUBTREE_MAX_TASKS);
    grow(1);
    const before = state();
    for (const response of [
      await share(top, "c"),
      await unshare(top, "b"),
      await remove(top),
      await deletionPreview(top),
    ]) {
      const error = await refusal(response, 409, "conflict");
      expect(error.message).toContain(String(SUBTREE_MAX_TASKS));
    }
    expect(state()).toBe(before);
    await ok(await share(top, "c", "both", { scope: "task" }));
  });
});

describe("removing from a project", () => {
  /** In a and b, with an assignee who may edit in a only. */
  const tree = async (name: string) => {
    const top = await create(`${name} oben`);
    const middle = await below(top, `${name} Mitte`, "a", {
      assignee: ids.left,
    });
    const bottom = await below(middle, `${name} unten`, "a", {
      assignee: ids.both,
    });
    await ok(await share(top, "b"));
    return [top, middle, bottom] as const;
  };

  it("takes everything below out and releases who loses the right", async () => {
    const tasks = await tree("raus");
    const [top, middle, bottom] = tasks;
    // Never was in the project it leaves, and left does not see it.
    const elsewhere = await below(bottom, "woanders", "b");
    expect(await ok(await preview(top, "a", "left"))).toEqual({
      change: "remove",
      newReaders: [],
      releasesAssignee: true,
      personalAndTeam: false,
      subtasks: 2,
    });
    const start = await position();
    const response = await unshare(top, "a", "left");
    const text = await response.clone().text();
    const { subtree } = await ok<Subtree>(response);
    expect(subtree.affected.map(({ id }) => id)).toEqual([
      middle.id,
      bottom.id,
    ]);
    expect(subtree.hidden).toBe(1);
    expect(text).not.toContain(elsewhere.id);
    expect(text).not.toContain("woanders");
    expect([...tasks, elsewhere].map(stored)).toEqual(["b", "b", "b", "b"]);
    expect((await read(middle)).assignee).toBeNull();
    expect((await read(bottom)).assignee).toBe(ids.both);
    expect(await since(start, [...tasks, elsewhere])).toEqual([
      "delete raus Mitte a",
      "delete raus oben a",
      "delete raus unten a",
      "upsert raus Mitte b",
      "upsert raus oben b",
      "upsert raus unten b",
      "upsert woanders b",
    ]);
    expect((await history(middle)).slice(-2)).toEqual(["projects", "assignee"]);
    expect((await history(bottom)).at(-1)).toBe("projects");
    expect(version(elsewhere)).toBe(elsewhere.version);
  });

  it("takes only the task on request", async () => {
    const [top, middle] = await tree("einzeln");
    expect(await ok(await preview(top, "a", "both", "?scope=task"))).toEqual({
      change: "remove",
      newReaders: [],
      releasesAssignee: false,
      personalAndTeam: false,
      subtasks: 0,
    });
    const { subtree } = await ok<Subtree>(
      await unshare(top, "a", "both", "?scope=task"),
    );
    expect(subtree).toEqual({ affected: [], hidden: 0 });
    expect([stored(top), stored(middle)]).toEqual(["b", "a,b"]);
    await refusal(
      await unshare(middle, "a", "both", "?scope=all"),
      400,
      "invalid_request",
    );
  });

  it("changes nothing when a task below would be left without a project", async () => {
    const [top, , bottom] = await tree("zuletzt");
    await ok(await unshare(bottom, "b"));
    const before = state();
    for (const response of [await unshare(top, "a"), await preview(top, "a")]) {
      const error = await refusal(response, 409, "conflict");
      expect(error.message).toContain(`"zuletzt unten" (${bottom.id})`);
    }
    expect(state()).toBe(before);
    // Out of the other project it goes, because the lowest one is not in there.
    expect(titles(await ok<Subtree>(await unshare(top, "b")))).toEqual([
      "zuletzt Mitte",
    ]);
  });

  it("is not for others", async () => {
    const [top] = await tree("fremd");
    const before = state();
    for (const who of ["viewer", "commenter"] as const) {
      await refusal(await unshare(top, "a", who), 403, "forbidden");
      await refusal(
        await share(top, "c", who),
        who === "viewer" ? 403 : 404,
        who === "viewer" ? "forbidden" : "not_found",
      );
      await refusal(await remove(top, who), 403, "forbidden");
      await refusal(await deletionPreview(top, who), 403, "forbidden");
    }
    await refusal(await unshare(top, "a", "right"), 404, "not_found");
    for (const response of [
      await unshare(top, "a", "outsider"),
      await share(top, "c", "outsider"),
      await remove(top, "outsider"),
      await deletionPreview(top, "outsider"),
    ]) {
      await refusal(response, 404, "not_found");
    }
    expect(state()).toBe(before);
  });
});

describe("deleting and restoring", () => {
  it("takes everything below, and brings back exactly that", async () => {
    const top = await create("weg");
    const middle = await below(top, "weg Mitte");
    const bottom = await below(middle, "weg unten");
    const earlier = await below(middle, "früher weg");
    const free = await create("bleibt");
    const tasks = [top, middle, bottom, earlier, free];
    await ok(
      await request("PUT", `${path(free)}/blocked-by/${bottom.id}`, "both"),
    );
    await ok(await remove(earlier));

    expect(await ok(await deletionPreview(top, "left"))).toEqual({
      subtasks: 2,
    });
    let start = await position();
    const deleted = await ok<Trashed & Subtree>(await remove(top, "left"));
    expect(titles(deleted)).toEqual(["weg Mitte", "weg unten"]);
    expect(deleted).toMatchObject({ id: top.id, deletedWith: null });
    expect(await since(start, tasks)).toEqual([
      "delete weg Mitte a",
      "delete weg a",
      "delete weg unten a",
      "upsert bleibt a",
    ]);
    for (const task of [top, middle, bottom]) {
      await refusal(await request("GET", path(task)), 404, "not_found");
    }
    const entries = await trash();
    const deletedWith = ({ id }: Ref) =>
      entries.find((entry) => entry.id === id)?.deletedWith;
    expect([top, middle, bottom, earlier].map(deletedWith)).toEqual([
      null,
      top.id,
      top.id,
      null,
    ]);

    for (const who of ["viewer", "commenter", "right", "outsider"] as const) {
      await refusal(await restore(top, who), 404, "not_found");
    }
    start = await position();
    const restored = await ok<Task & Subtree>(await restore(top, "left"));
    expect(titles(restored)).toEqual(["weg Mitte", "weg unten"]);
    expect(restored.subtasks.map(({ id }) => id)).toEqual([middle.id]);
    expect((await read(middle)).subtasks.map(({ id }) => id)).toEqual([
      bottom.id,
    ]);
    expect(await since(start, tasks)).toEqual([
      "upsert bleibt a",
      "upsert weg Mitte a",
      "upsert weg a",
      "upsert weg unten a",
    ]);
    expect((await history(bottom)).slice(-2)).toEqual(["deleted", "restored"]);
    expect(await inTrash()).toContain(earlier.id);
    expect(await inTrash()).not.toContain(bottom.id);
    // The one deleted before finds its place again.
    expect((await ok(await restore(earlier))).parent?.id).toBe(middle.id);
  });

  it("changes nothing without the permission for one task below", async () => {
    const top = await create("bleibt da");
    const middle = await below(top, "auch in b");
    const hidden = await below(middle, "geheim", "b");
    await ok(await share(middle, "b", "both", { scope: "task" }));
    const before = state();
    for (const response of [
      await remove(top, "left"),
      await deletionPreview(top, "left"),
    ]) {
      const error = await refusal(response, 403, "forbidden");
      expect(error.message).toContain(`"auch in b" (${middle.id})`);
      expect(error.message).toContain("1 that the account does not see");
      expect(JSON.stringify(error)).not.toContain(hidden.id);
      expect(JSON.stringify(error)).not.toContain("geheim");
    }
    expect(state()).toBe(before);

    expect(await ok(await deletionPreview(top))).toEqual({ subtasks: 2 });
    await ok(await remove(top));
    const gone = state();
    const error = await refusal(await restore(top, "left"), 403, "forbidden");
    expect(error.message).toContain("1 that the account does not see");
    expect(JSON.stringify(error)).not.toContain(hidden.id);
    expect(state()).toBe(gone);
    // The trash of b tells nothing about the task it was deleted with.
    const entry = (await trash("b", "right")).find(
      ({ id }) => id === hidden.id,
    );
    expect(entry).toMatchObject({ title: "geheim", deletedWith: null });
    expect(titles(await ok<Task & Subtree>(await restore(top)))).toEqual([
      "auch in b",
      "geheim",
    ]);
  });

  it("can bring back a subtask alone, with what is below it", async () => {
    const top = await create("bleibt weg");
    const middle = await below(top, "zurück");
    const bottom = await below(middle, "darunter");
    const other = await below(top, "daneben");
    await ok(await remove(top));
    const back = await ok<Task & Subtree>(await restore(middle));
    expect(titles(back)).toEqual(["darunter"]);
    expect(back).toMatchObject({ parent: null, hiddenParent: false });
    // From now on it is deleted on its own again.
    await ok(await remove(bottom));
    expect(titles(await ok<Task & Subtree>(await restore(top)))).toEqual([
      "daneben",
    ]);
    expect((await read(top)).subtasks.map(({ id }) => id)).toEqual([
      middle.id,
      other.id,
    ]);
    expect(await inTrash()).toContain(bottom.id);
  });

  it("ends for good for all of it after 30 days", async () => {
    const top = await create("läuft ab");
    const middle = await below(top, "läuft mit ab");
    const bottom = await below(middle, "auch");
    const saved = await below(bottom, "gerettet");
    await ok(await remove(top));
    await ok(await restore(saved));
    const gone = [top, middle, bottom].map(({ id }) => `'${id}'`).join(",");
    psql(
      "postgres",
      `UPDATE app.task SET deleted_at = now() - interval '30 days 1 minute' WHERE id IN (${gone})`,
    );
    const start = await position();
    psql("buketz_app", "INSERT INTO job (type) VALUES ('tasks.purge')");
    expect(
      await waitFor(
        async () =>
          psql(
            "postgres",
            `SELECT (SELECT count(*) FROM app.task WHERE id IN (${gone}))
                  + (SELECT count(*) FROM app.task_parent WHERE task_id = '${saved.id}' OR parent_id IN (${gone}))`,
          ),
        (count) => count === "0",
        30_000,
        500,
      ),
    ).toBe("0");
    expect(await since(start, [top, middle, bottom, saved])).toEqual([
      "delete auch a",
      "delete läuft ab a",
      "delete läuft mit ab a",
    ]);
    expect((await read(saved)).parent).toBeNull();
  });
});

describe("at the same time", () => {
  it("a new subtask comes along or is refused", async () => {
    for (let round = 0; round < 5; round += 1) {
      const top = await create("r oben");
      const middle = await below(top, "r Mitte");
      const [deleted, added] = await Promise.all([
        remove(top),
        request("POST", `${path(middle)}/subtasks`, "left", { title: "neu" }),
      ]);
      const { subtree } = await ok<Trashed & Subtree>(deleted);
      expect([201, 404]).toContain(added.status);
      expect(subtree.affected).toHaveLength(added.status === 201 ? 2 : 1);
      expect(
        psql(
          "postgres",
          `SELECT count(*) FROM app.task_parent h JOIN app.task t ON t.id = h.task_id
            WHERE h.parent_id = '${middle.id}' AND t.deleted_at IS NULL`,
        ),
      ).toBe("0");
    }
  });

  it("nobody waits for a person while an operation waits for a task", async () => {
    const top = await create("w oben");
    const first = await below(top, "w eins", "a", { assignee: ids.left });
    await below(top, "w zwei", "a", { assignee: ids.both });
    await ok(await share(top, "b"));
    const session = psqlConnection("postgres");
    let output = "";
    session.stdout!.on("data", (chunk) => (output += String(chunk)));
    const says = (word: string) =>
      waitFor(
        async () => output,
        (text) => text.includes(word) || text.includes("ERROR"),
        10_000,
        50,
      );
    // Like a change of the assignee: first the task, then the person, here one of another task.
    session.stdin!.write(
      `BEGIN; SELECT 'task' FROM app.task WHERE id = '${first.id}' FOR UPDATE;\n`,
    );
    await says("task");
    const removing = unshare(top, "a");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    session.stdin!.write(
      `SELECT app.lock_assignee('${ids.both}'); SELECT 'person';\n`,
    );
    expect(await says("person")).not.toContain("ERROR");
    session.stdin!.end("COMMIT;\n");
    expect(titles(await ok<Subtree>(await removing))).toEqual([
      "w eins",
      "w zwei",
    ]);
  });
});

describe("the next task", () => {
  const next = async (who: Name = "both") =>
    (
      await ok<{ task: Linked | null }>(
        await request(
          "GET",
          `/api/v1/next-task?project=${projects.next}&fields=id,title`,
          who,
        ),
      )
    ).task?.title;
  const finish = async (task: Ref, category: "done" | "discarded") =>
    ok(
      await request("PATCH", path(task), "both", {
        version: version(task),
        status: psql(
          "postgres",
          `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = '${category}' AND active ORDER BY position, id LIMIT 1`,
        ),
      }),
    );

  it("is an open subtask, and its parent only after all of them", async () => {
    const parent = await create("Haupt", "next", { priority: "urgent" });
    const first = await below(parent, "erste", "next", { priority: "high" });
    const second = await below(parent, "zweite", "next");
    const hidden = await below(parent, "verborgen", "b");
    expect(await next()).toBe("erste");
    await finish(first, "done");
    expect(await next()).toBe("zweite");
    await finish(second, "discarded");
    // left does not see what is still open.
    expect(await next("left")).toBeUndefined();
    expect(
      await ok(
        await request("POST", "/api/v1/next-task", "left", {
          project: [projects.next],
        }),
      ),
    ).toEqual({ task: null, instructions: [] });
    await finish(hidden, "done");
    expect(await next("left")).toBe("Haupt");
    expect(await next()).toBe("Haupt");
  });
});

describe("the database", () => {
  it("names no hidden task and answers only who sees the first one", async () => {
    const top = await create("db oben");
    const middle = await below(top, "db Mitte", "b");
    const bottom = await below(middle, "db unten");
    const as = (n: Name, sql: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) <> '';
${sql}
COMMIT;`,
      );
    const subtree = `SELECT 'found ' || count(*) || ' ' || coalesce(string_agg(id::text, ','), 'none')
  FROM app.task_subtree('${top.id}', 10) AS id;`;
    // Follows the hidden one down to what is visible again.
    expect(as("left", subtree)).toContain(`found 2 ${bottom.id}`);
    expect(as("left", subtree)).not.toContain(middle.id);
    for (const n of ["right", "outsider"] as const) {
      expect(as(n, subtree)).toContain("found 0 none");
    }
    await ok(await remove(top));
    const together = `SELECT 'found ' || count(*) || ' ' || coalesce(string_agg(id::text, ','), 'none')
  FROM app.tasks_deleted_with('${top.id}') AS id;`;
    const open = "SELECT set_config('buketz.task_trash', 'on', true) = 'on';";
    expect(as("left", together)).toContain("found 0 none");
    expect(as("left", `${open}\n${together}`)).toContain(
      `found 2 ${bottom.id}`,
    );
    for (const n of ["viewer", "right", "outsider"] as const) {
      expect(as(n, `${open}\n${together}`)).toContain("found 0 none");
    }
  });
});
