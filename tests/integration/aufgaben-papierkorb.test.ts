import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// The trash for tasks, through the API. Everything is created and removed with SQL, so the stack
// stays free of test data. Only tasks of this run are ever old enough to be deleted for good.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits both projects
  "partner", // edits the first project only
  "reader", // reads the first project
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
// The third one is for the test that counts the tasks of its project.
const projects = [randomUUID(), randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Task = {
  id: string;
  title: string;
  version: number;
  blocked: boolean;
  blockedBy: { id: string }[];
  hiddenDependencies: { blockedBy: number; blocks: number };
};
type Trashed = {
  id: string;
  title: string;
  deletedAt: string;
  deletedBy: unknown;
  restorableUntil: string;
  version: number;
  subtree?: unknown;
};
type Page<T> = { data: T[]; nextCursor: string | null };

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
) => send(method, url, tokens[who].token, body);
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
const tasks = (project: string) => `/api/v1/projects/${project}/tasks`;
const path = ({ id }: { id: string }) => `/api/v1/tasks/${id}`;
const create = async (title: string, project: string = projects[0]) =>
  ok<Task>(await request("POST", tasks(project), "editor", { title }), 201);
const read = async (task: { id: string }, who: Name = "editor") =>
  ok<Task>(await request("GET", path(task), who));
const remove = (
  task: { id: string; version: number },
  who: Name = "editor",
  token = tokens[who].token,
) =>
  send("DELETE", path(task), token, undefined, {
    "If-Match": `"${task.version}"`,
  });
const restore = (
  { id, version }: { id: string; version: number },
  who: Name = "editor",
) => request("POST", `${path({ id })}/restore`, who, { version });
const trash = async (
  query = "?limit=100",
  who: Name = "editor",
  project: string = projects[0],
) =>
  ok<Page<Trashed>>(
    await request(
      "GET",
      `/api/v1/projects/${project}/trash/tasks${query}`,
      who,
    ),
  );
const listed = async (
  project: string,
  query = "?limit=100",
  who: Name = "editor",
) => ok<Page<Task>>(await request("GET", `${tasks(project)}${query}`, who));
const idsOf = (page: Page<{ id: string }>) => page.data.map(({ id }) => id);

const changes = `/api/v1/workspaces/${ws.own}/changes`;
const position = async () =>
  (await ok<{ nextCursor: string }>(await request("GET", changes))).nextCursor;
const since = async (cursor: string, who: Name = "editor") =>
  (
    await ok<
      Page<{ type: string; id: string; projectId: string; kind: string }>
    >(await request("GET", `${changes}?limit=100&after=${cursor}`, who))
  ).data.map(({ kind, id, projectId }) => `${kind} ${id} ${projectId}`);

/** Adds the second project to a task, for which the API has no way. */
const assign = (task: Task) =>
  psql(
    "postgres",
    `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task.id}', '${projects[1]}', '${ws.own}')`,
  );
const backdate = (task: { id: string }, interval: string) =>
  psql(
    "postgres",
    `UPDATE app.task SET deleted_at = now() - interval '${interval}' WHERE id = '${task.id}' AND workspace_id = '${ws.own}'`,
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
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-papierkorb-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Pap 1 ${run}'), ('${ws.other}', 'Pap 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["editor", "partner", "reader", "member"] as const).map((n) =>
      member(ws.own, n),
    ),
    member(ws.other, "outsider"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${projects.map((id) => `('${id}', '${ws.own}', 'P')`).join(",")}, ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    ...projects.map((id) =>
      projectMember(id, ws.own, "editor", "project_editor"),
    ),
    projectMember(projects[0], ws.own, "partner", "project_editor"),
    projectMember(projects[0], ws.own, "reader", "project_viewer"),
    projectMember(projects[2], ws.own, "reader", "project_viewer"),
    projectMember(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'pap ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only)
  VALUES ('${ids.editor}', 'pap lesen ${run}', '${readOnly.hash}', '${readOnly.displayPrefix}', true);`,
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

describe("deleting a task", () => {
  it("needs the permission to edit and the current version", async () => {
    const task = await create("Bleibt");
    await refusal(await remove(task, "reader"), 403, "forbidden");
    await refusal(
      await remove(task, "editor", readOnly.token),
      403,
      "token_read_only",
    );
    for (const who of ["member", "outsider"] as const) {
      await refusal(await remove(task, who), 404, "not_found");
    }
    await refusal(await request("DELETE", path(task)), 400, "invalid_request");
    const conflict = await refusal(
      await remove({ ...task, version: 7 }),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(1);
    expect(await read(task)).toEqual(task);
    expect(idsOf(await trash())).not.toContain(task.id);
  });

  it("hides the task everywhere but in the trash", async () => {
    const task = await create("Weg");
    const waiting = await create("Wartet");
    await ok(
      await request("PUT", `${path(waiting)}/blocked-by/${task.id}`, "editor"),
    );
    const comment = await ok<{ id: string }>(
      await request("POST", `${path(task)}/comments`, "editor", {
        body: "Hallo",
      }),
      201,
    );
    const start = await position();
    const deleted = await ok<Trashed>(await remove(task));
    expect(deleted).toMatchObject({
      id: task.id,
      title: "Weg",
      version: 2,
      deletedBy: {
        type: "agent",
        tokenName: `pap editor ${run}`,
        account: { id: ids.editor, name: "Konto editor" },
      },
    });
    expect(
      Date.parse(deleted.restorableUntil) - Date.parse(deleted.deletedAt),
    ).toBe(30 * 24 * 3600 * 1000);

    expect(idsOf(await listed(projects[0]))).not.toContain(task.id);
    for (const url of [
      path(task),
      `${path(task)}/comments`,
      `${path(task)}/history`,
      `/api/v1/comments/${comment.id}`,
      `${tasks(projects[0])}/${task.id}`,
    ]) {
      await refusal(await request("GET", url), 404, "not_found");
    }
    await refusal(
      await request("PATCH", path(task), "editor", { version: 2, title: "X" }),
      404,
      "not_found",
    );
    await refusal(await remove(deleted), 404, "not_found");

    expect(await read(waiting)).toMatchObject({
      blocked: false,
      blockedBy: [],
      hiddenDependencies: { blockedBy: 0, blocks: 0 },
    });
    expect(await since(start)).toEqual([
      `delete ${task.id} ${projects[0]}`,
      `upsert ${waiting.id} ${projects[0]}`,
    ]);
    const { subtree, ...entry } = deleted;
    expect(subtree).toEqual({ affected: [], hidden: 0 });
    expect((await trash()).data).toContainEqual(entry);
  });

  it("takes a task of two projects only with the permission in both", async () => {
    const task = await create("Geteilt");
    assign(task);
    const error = await refusal(
      await remove(task, "partner"),
      403,
      "forbidden",
    );
    expect(error.next).toContain("Remove the assignment");
    expect(idsOf(await listed(projects[0]))).toContain(task.id);

    const start = await position();
    const deleted = await ok<Trashed>(await remove(task));
    expect((await since(start)).sort()).toEqual(
      [projects[0], projects[1]]
        .map((project) => `delete ${task.id} ${project}`)
        .sort(),
    );
    for (const project of [projects[0], projects[1]]) {
      expect(idsOf(await listed(project))).not.toContain(task.id);
      expect(idsOf(await trash(undefined, "editor", project))).toContain(
        task.id,
      );
    }
    // Restoring needs the permission in one of them.
    await ok(await restore(deleted, "partner"));
    for (const project of [projects[0], projects[1]]) {
      expect(idsOf(await listed(project))).toContain(task.id);
    }
  });

  it("does not break a list that is being paged through", async () => {
    const project = projects[2];
    const created = [];
    for (const title of ["1", "2", "3"]) {
      created.push(await create(title, project));
    }
    for (const who of ["editor", "reader"] as const) {
      const first = await listed(project, "?limit=1", who);
      const last = first.data[0]!;
      const deleted = await ok<Trashed>(await remove(await read(last)));
      const rest = await listed(
        project,
        `?limit=100&cursor=${first.nextCursor}`,
        who,
      );
      expect(idsOf(rest)).toEqual(created.slice(1).map(({ id }) => id));
      await ok(await restore(deleted));
    }
  });
});

describe("the trash of a project", () => {
  it("is only for those who may edit there", async () => {
    const url = `/api/v1/projects/${projects[0]}/trash/tasks`;
    await refusal(await request("GET", url, "reader"), 403, "forbidden");
    for (const who of ["member", "outsider"] as const) {
      await refusal(await request("GET", url, who), 404, "not_found");
    }
  });

  it("lists the last deleted task first, in pages", async () => {
    const deleted: string[] = [];
    for (const title of ["a", "b", "c"]) {
      const task = await create(title);
      await ok(await remove(task));
      deleted.unshift(task.id);
    }
    const first = await trash("?limit=2&fields=id");
    expect(first.data).toEqual(deleted.slice(0, 2).map((id) => ({ id })));
    const second = await trash(`?limit=1&cursor=${first.nextCursor}`);
    expect(idsOf(second)).toEqual(deleted.slice(2));
    expect(idsOf(await trash(undefined, "partner"))).toEqual(
      idsOf(await trash()),
    );
  });
});

describe("restoring a task", () => {
  it("brings it back with everything that belongs to it", async () => {
    const blocker = await create("Blockiert");
    const task = await create("Zurück");
    await ok(await request("PUT", `${path(task)}/blocked-by/${blocker.id}`));
    await ok(
      await request("POST", `${path(task)}/comments`, "editor", {
        body: "Bleibt",
      }),
      201,
    );
    const before = await read(task);
    const deleted = await ok<Trashed>(await remove(before));

    for (const who of ["reader", "member", "outsider"] as const) {
      await refusal(await restore(deleted, who), 404, "not_found");
    }
    const conflict = await refusal(
      await restore({ ...deleted, version: 1 }),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(2);

    const start = await position();
    const restored = await ok<Task>(await restore(deleted, "partner"));
    expect(restored).toMatchObject({
      id: task.id,
      version: 3,
      blocked: true,
      blockedBy: [{ id: blocker.id }],
    });
    expect(await since(start)).toEqual([
      `upsert ${task.id} ${projects[0]}`,
      `upsert ${blocker.id} ${projects[0]}`,
    ]);
    expect(idsOf(await listed(projects[0]))).toContain(task.id);
    expect(idsOf(await trash())).not.toContain(task.id);
    const comments = await ok<Page<{ body: string }>>(
      await request("GET", `${path(task)}/comments`),
    );
    expect(comments.data.map(({ body }) => body)).toEqual(["Bleibt"]);
    const history = await ok<
      Page<{ field: string; actor: { tokenName: string } }>
    >(await request("GET", `${path(task)}/history`));
    expect(
      history.data.map(({ field, actor }) => `${field} ${actor.tokenName}`),
    ).toEqual([
      `created pap editor ${run}`,
      `blockedBy pap editor ${run}`,
      `deleted pap editor ${run}`,
      `restored pap partner ${run}`,
    ]);
    await refusal(await restore({ id: task.id, version: 3 }), 404, "not_found");
  });

  it("cannot close a cycle", async () => {
    const [a, b] = [await create("A"), await create("B")];
    await ok(await request("PUT", `${path(a)}/blocked-by/${b.id}`));
    const middle = await create("Mitte");
    await ok(await request("PUT", `${path(b)}/blocked-by/${middle.id}`));
    const deleted = await ok<Trashed>(await remove(b));
    await refusal(
      await request("PUT", `${path(middle)}/blocked-by/${a.id}`),
      409,
      "conflict",
    );
    await ok(await restore(deleted));
  });
});

describe("the end of the 30 days", () => {
  it("deletes the task for good with everything that belongs to it", async () => {
    const expired = await create("Abgelaufen");
    const recent = await create("Frisch");
    const waiting = await create("Nachfolger");
    await ok(await request("PUT", `${path(waiting)}/blocked-by/${expired.id}`));
    await ok(
      await request("POST", `${path(expired)}/comments`, "editor", {
        body: "Fällt mit",
      }),
      201,
    );
    const gone = await ok<Trashed>(await remove(expired));
    const kept = await ok<Trashed>(await remove(recent));
    backdate(expired, "30 days 1 minute");
    backdate(recent, "29 days 23 hours");

    // The time is over, whether the job has run or not.
    const inTrash = idsOf(await trash());
    expect(inTrash).toContain(recent.id);
    expect(inTrash).not.toContain(expired.id);
    await refusal(await restore(gone), 404, "not_found");

    const start = await position();
    psql("buketz_app", "INSERT INTO job (type) VALUES ('tasks.purge')");
    const rows = (id: string) =>
      psql(
        "postgres",
        `SELECT (SELECT count(*) FROM app.task WHERE id = '${id}')
              + (SELECT count(*) FROM app.task_project WHERE task_id = '${id}')
              + (SELECT count(*) FROM app.task_comment WHERE task_id = '${id}')
              + (SELECT count(*) FROM app.task_history WHERE task_id = '${id}')
              + (SELECT count(*) FROM app.task_dependency WHERE '${id}' IN (task_id, blocker_id))`,
      );
    expect(
      await waitFor(
        async () => rows(expired.id),
        (count) => count === "0",
        30_000,
        500,
      ),
    ).toBe("0");
    expect(await since(start)).toEqual([`delete ${expired.id} ${projects[0]}`]);
    expect(await read(waiting)).toMatchObject({
      version: waiting.version,
      blockedBy: [],
    });
    await ok(
      await restore({
        ...kept,
        version: Number(
          psql(
            "postgres",
            `SELECT version FROM app.task WHERE id = '${recent.id}'`,
          ),
        ),
      }),
    );
  });

  it("is all the runtime role can delete, and only without an account", async () => {
    const task = await create("Geschützt");
    const as = (who: Name | null, sql: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN; ${who ? `SELECT set_config('buketz.acting_account', '${ids[who]}', true) <> '';` : ""}
${sql} ROLLBACK;`,
      )
        .split("\n")
        .at(-1);
    const count = `SELECT count(*) FROM task WHERE id = '${task.id}';`;
    const purge = `WITH gone AS (DELETE FROM task WHERE id = '${task.id}' RETURNING 1) SELECT count(*) FROM gone;`;
    expect(as("editor", count)).toBe("1");
    expect(as(null, count)).toBe("0");
    await ok(await remove(task));
    for (const who of ["editor", null] as const) {
      expect(as(who, count)).toBe("0");
      expect(as(who, purge)).toBe("0");
    }
    backdate(task, "31 days");
    expect(as("editor", count)).toBe("0");
    expect(as("editor", purge)).toBe("0");
    expect(as(null, purge)).toBe("1");
    // Not even with the setting of the trash does an account reach what is not its own.
    const open = "SELECT set_config('buketz.task_trash', 'on', true) = 'on';";
    const own = await create("Im Papierkorb");
    await ok(await remove(own));
    const inTrash = `${open} SELECT count(*) FROM task WHERE id = '${own.id}';`;
    expect(as("editor", inTrash)).toBe("1");
    for (const who of ["reader", "member", "outsider", null] as const) {
      expect(as(who, inTrash)).toBe("0");
    }
  });
});
