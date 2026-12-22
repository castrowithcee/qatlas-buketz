import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Claims of tasks through the API. Everything is created and removed with SQL, so the stack stays
// free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the first project
  "editor", // edits both projects
  "partner", // edits the first project
  "reader", // reads the first project
  "member", // member of the workspace without a project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
// The editor has further agents: a second one, one that only reads and one for the second project.
const agents = [...names, "second", "reading", "scoped"] as const;
type Agent = (typeof agents)[number];
const tokens = Object.fromEntries(
  agents.map((n) => [n, createApiTokenValue()]),
) as Record<Agent, ReturnType<typeof createApiTokenValue>>;
const accountOf = (n: Agent): Name =>
  n === "second" || n === "reading" || n === "scoped" ? "editor" : n;
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Claim = {
  claimant: {
    type: string;
    tokenName: string | null;
    account: { id: string; name: string } | null;
  };
  expiresAt: string;
};
type Task = { id: string; version: number; claim: Claim | null };
type Page<T> = { data: T[]; nextCursor: string | null };

const request = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  who: Agent = "editor",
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
const tasks = `/api/v1/projects/${projects[0]}/tasks`;
const path = (task: Task) => `/api/v1/tasks/${task.id}/claim`;
const create = async (title = "A") =>
  ok<Task>(await request("POST", tasks, "editor", { title }), 201);
const read = async (task: Task, who: Agent = "manager") =>
  ok<Task>(await request("GET", `/api/v1/tasks/${task.id}`, who));
const claim = (task: Task, who: Agent = "editor", body: object = {}) =>
  request("POST", path(task), who, body);
const claimed = async (task: Task, who: Agent = "editor", body?: object) =>
  ok<Claim>(await claim(task, who, body), 201);
const release = (task: Task, who: Agent) => request("DELETE", path(task), who);
const minutesLeft = ({ expiresAt }: Claim) =>
  Math.round((Date.parse(expiresAt) - Date.now()) / 60_000);

const changes = `/api/v1/workspaces/${ws.own}/changes`;
const position = async () =>
  (await ok<{ nextCursor: string }>(await request("GET", changes, "manager")))
    .nextCursor;
const since = async (cursor: string) =>
  (
    await ok<Page<{ type: string; id: string; kind: string; version: number }>>(
      await request("GET", `${changes}?limit=100&after=${cursor}`, "manager"),
    )
  ).data
    .filter(({ type }) => type === "task")
    .map(({ kind, id, version }) => `${kind} ${id} ${version}`);

/** Runs SQL as the runtime role for an account that acts in person. */
const acting = (who: Name, sql: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN; SELECT set_config('buketz.acting_account', '${ids[who]}', true);\n${sql}\nCOMMIT;`,
  );
const rows = (task: Task) =>
  psql(
    "postgres",
    `SELECT count(*) FROM app.task_claim WHERE task_id = '${task.id}'`,
  );
const swept = (task: Task) =>
  waitFor(
    async () => rows(task),
    (count) => count === "0",
    30_000,
    300,
  );

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const memberRow = (id: string, workspace: string, n: Name, key: string) =>
  `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
const setMember = (project: string, n: Name, key: string | null) =>
  psql(
    "postgres",
    key
      ? `INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id)
         VALUES ${memberRow(project, ws.own, n, key)}
         ON CONFLICT (project_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id`
      : `DELETE FROM app.project_member WHERE project_id = '${project}' AND user_id = '${ids[n]}'`,
  );
const assign = (task: Task) =>
  psql(
    "postgres",
    `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task.id}', '${projects[1]}', '${ws.own}')`,
  );

beforeAll(() => {
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-uebernahme-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Ueb 1 ${run}'), ('${ws.other}', 'Ueb 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${projects.map((id) => `('${id}', '${ws.own}', 'P')`).join(",")}, ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    memberRow(projects[0], ws.own, "manager", "project_manager"),
    memberRow(projects[0], ws.own, "editor", "project_editor"),
    memberRow(projects[1], ws.own, "editor", "project_editor"),
    memberRow(projects[0], ws.own, "partner", "project_editor"),
    memberRow(projects[0], ws.own, "reader", "project_viewer"),
    memberRow(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${agents
    .map(
      (n) =>
        `('${ids[accountOf(n)]}', 'ueb ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', ${n === "reading"},
          ${n === "scoped" ? `'{}', '{${projects[1]}}'` : "NULL, NULL"})`,
    )
    .join(",")};`,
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

describe("claiming a task", () => {
  it("shows everybody who works on it, without a new version of the task", async () => {
    const task = await create();
    expect(task.claim).toBeNull();
    const start = await position();
    const made = await claimed(task);
    expect(made.claimant).toEqual({
      type: "agent",
      tokenName: `ueb editor ${run}`,
      account: { id: ids.editor, name: "Konto editor" },
    });
    expect(minutesLeft(made)).toBe(30);
    for (const who of ["manager", "reader"] as const) {
      expect(await read(task, who)).toMatchObject({ version: 1, claim: made });
    }
    expect(await since(start)).toEqual([`upsert ${task.id} 1`]);
  });

  it("needs the permission to edit and a duration of 1 to 120 minutes", async () => {
    const task = await create();
    await refusal(await claim(task, "reader"), 403, "forbidden");
    await refusal(await claim(task, "reading"), 403, "token_read_only");
    for (const who of ["member", "outsider", "scoped"] as const) {
      await refusal(await claim(task, who), 404, "not_found");
    }
    for (const minutes of [0, 121, 1.5]) {
      const error = await refusal(
        await claim(task, "editor", { minutes }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("minutes");
    }
    expect((await read(task)).claim).toBeNull();
    expect(minutesLeft(await claimed(task, "editor", { minutes: 120 }))).toBe(
      120,
    );
  });

  it("refuses a second claim, also of the same account or token", async () => {
    const task = await create();
    const made = await claimed(task);
    for (const who of ["partner", "manager", "second", "editor"] as const) {
      const error = await refusal(await claim(task, who), 409, "task_claimed");
      expect(error.message).toContain(made.expiresAt);
    }
    expect((await read(task)).claim).toEqual(made);
  });

  it("lets exactly one of several win at the same time", async () => {
    for (let round = 0; round < 3; round += 1) {
      const task = await create();
      const who = ["editor", "second", "partner", "manager"] as const;
      const answers = await Promise.all(who.map((n) => claim(task, n)));
      expect(answers.map(({ status }) => status).sort()).toEqual([
        201, 409, 409, 409,
      ]);
      const winner = who[answers.findIndex(({ status }) => status === 201)]!;
      expect((await read(task)).claim?.claimant.tokenName).toBe(
        `ueb ${winner} ${run}`,
      );
    }
  });

  it("answers a repeated call with the same key from its first run", async () => {
    const task = await create();
    const headers = { "Idempotency-Key": randomUUID() };
    const call = () => request("POST", path(task), "editor", {}, headers);
    const first = await ok<Claim>(await call(), 201);
    expect(await ok<Claim>(await call(), 201)).toEqual(first);
  });

  it("filters the tasks of a project", async () => {
    const [free, taken] = [await create(), await create()];
    await claimed(taken);
    const list = async (value: string) =>
      (
        await ok<Page<Task>>(
          await request(
            "GET",
            `${tasks}?limit=100&order=desc&claimed=${value}`,
            "reader",
          ),
        )
      ).data.map(({ id }) => id);
    expect(await list("true")).toContain(taken.id);
    expect(await list("true")).not.toContain(free.id);
    expect(await list("false")).toContain(free.id);
    expect(await list("false")).not.toContain(taken.id);
  });
});

describe("extending and releasing", () => {
  it("is for the claimant and for those who manage the project", async () => {
    const task = await create();
    for (const response of [
      await request("PATCH", path(task), "editor", {}),
      await release(task, "editor"),
    ]) {
      await refusal(response, 404, "not_found");
    }
    await claimed(task);
    for (const who of ["partner", "second", "reader"] as const) {
      await refusal(
        await request("PATCH", path(task), who, { minutes: 60 }),
        403,
        "forbidden",
      );
      await refusal(await release(task, who), 403, "forbidden");
    }
    await refusal(await release(task, "outsider"), 404, "not_found");

    const extend = async (who: Agent, minutes: number) =>
      ok<Claim>(await request("PATCH", path(task), who, { minutes }));
    expect(minutesLeft(await extend("editor", 90))).toBe(90);
    const byManager = await extend("manager", 60);
    expect(minutesLeft(byManager)).toBe(60);
    expect(byManager.claimant.tokenName).toBe(`ueb editor ${run}`);

    const start = await position();
    expect((await release(task, "editor")).status).toBe(204);
    expect((await read(task)).claim).toBeNull();
    expect(await since(start)).toEqual([`upsert ${task.id} 1`]);
    await claimed(task, "partner");
    expect((await release(task, "manager")).status).toBe(204);

    const history = await ok<
      Page<{
        field: string;
        oldValue: object | null;
        newValue: object | null;
        actor: { tokenName: string };
      }>
    >(await request("GET", `/api/v1/tasks/${task.id}/history`, "manager"));
    expect(
      history.data
        .slice(1)
        .map(
          ({ field, oldValue, newValue, actor }) =>
            `${field} ${oldValue !== null} ${newValue !== null} ${actor.tokenName.split(" ")[1]}`,
        ),
    ).toEqual([
      "claim false true editor",
      "claim true true editor",
      "claim true true manager",
      "claim true false editor",
      "claim false true partner",
      "claim true false manager",
    ]);
  });

  it("lets the account in person change the claim of its agent, but no other", async () => {
    const task = await create();
    await claimed(task, "second");
    const change = `WITH changed AS (UPDATE task_claim SET expires_at = expires_at WHERE task_id = '${task.id}' RETURNING 1) SELECT 'n=' || count(*) FROM changed;`;
    expect(acting("partner", change)).toContain("n=0");
    expect(acting("editor", change)).toContain("n=1");
    const remove = `WITH gone AS (DELETE FROM task_claim WHERE task_id = '${task.id}' RETURNING 1) SELECT 'n=' || count(*) FROM gone;`;
    expect(acting("partner", remove)).toContain("n=0");
    expect(acting("editor", remove)).toContain("n=1");
  });
});

describe("the end of a claim", () => {
  it("comes when it expires, and tells the other clients", async () => {
    const task = await create();
    await claimed(task);
    const start = await position();
    psql(
      "postgres",
      `UPDATE app.task_claim SET expires_at = now() + interval '1 second' WHERE task_id = '${task.id}'`,
    );
    expect(await swept(task)).toBe("0");
    expect(await since(start)).toEqual([`upsert ${task.id} 1`]);
    expect((await read(task)).claim).toBeNull();
    await claimed(task, "partner");
  });

  it("does not wait for the worker", async () => {
    const task = await create();
    await claimed(task);
    // Without its triggers the row stays, as if no worker had looked yet.
    psqlSession(
      "postgres",
      `SET session_replication_role = replica;
UPDATE app.task_claim SET expires_at = now() - interval '1 second' WHERE task_id = '${task.id}';`,
    );
    expect((await read(task)).claim).toBeNull();
    await refusal(await release(task, "editor"), 404, "not_found");
    const next = await claimed(task, "partner");
    expect(next.claimant.tokenName).toBe(`ueb partner ${run}`);
  });

  it("comes at once when the role no longer allows editing, and for good", async () => {
    const task = await create();
    await claimed(task, "partner");
    const start = await position();
    setMember(projects[0], "partner", "project_commenter");
    expect((await read(task)).claim).toBeNull();
    expect(await swept(task)).toBe("0");
    setMember(projects[0], "partner", "project_editor");
    expect((await read(task)).claim).toBeNull();
    // Claims of the partner from other tests end as well.
    expect(await since(start)).toContain(`upsert ${task.id} 1`);
    await claimed(task, "editor");
  });

  it("comes at once when the membership in the project or workspace ends", async () => {
    const task = await create();
    await claimed(task, "partner");
    setMember(projects[0], "partner", null);
    await claimed(task, "editor");
    expect((await release(task, "editor")).status).toBe(204);

    setMember(projects[0], "partner", "project_editor");
    await claimed(task, "partner");
    const workspaceMember = (sql: string) => psql("postgres", sql);
    workspaceMember(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.partner}'`,
    );
    expect((await read(task)).claim).toBeNull();
    await claimed(task, "editor");
    workspaceMember(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids.partner}', ${role("member")})`,
    );
    setMember(projects[0], "partner", "project_editor");
  });

  it("does not come while another project of the task still gives the right", async () => {
    const task = await create();
    assign(task);
    const made = await claimed(task);
    setMember(projects[0], "editor", "project_viewer");
    expect((await read(task)).claim).toEqual(made);
    await refusal(await claim(task, "partner"), 409, "task_claimed");
    // The task leaves the project that gave the right.
    psql(
      "postgres",
      `DELETE FROM app.task_project WHERE task_id = '${task.id}' AND project_id = '${projects[1]}'`,
    );
    expect((await read(task)).claim).toBeNull();
    await claimed(task, "partner");
    setMember(projects[0], "editor", "project_editor");
  });

  it("follows the projects of the token, its withdrawal and the trash", async () => {
    const task = await create();
    assign(task);
    const made = await claimed(task, "scoped");
    expect((await read(task)).claim).toEqual(made);
    psql(
      "postgres",
      `DELETE FROM app.task_project WHERE task_id = '${task.id}' AND project_id = '${projects[1]}'`,
    );
    expect((await read(task)).claim).toBeNull();

    await claimed(task, "second");
    const deleted = await ok<{ version: number }>(
      await request("DELETE", `/api/v1/tasks/${task.id}`, "editor", undefined, {
        "If-Match": "1",
      }),
    );
    expect(await swept(task)).toBe("0");
    await ok(
      await request("POST", `/api/v1/tasks/${task.id}/restore`, "editor", {
        version: deleted.version,
      }),
    );
    expect((await read(task)).claim).toBeNull();

    await claimed(task, "second");
    psql(
      "postgres",
      `UPDATE app.api_token SET revoked_at = now() WHERE token_hash = '${tokens.second.hash}'`,
    );
    expect((await read(task)).claim).toBeNull();
    expect(await swept(task)).toBe("0");
  });
});

describe("the runtime role", () => {
  it("cannot claim for another account, and not twice", async () => {
    const task = await create();
    const insert = `INSERT INTO task_claim (task_id, workspace_id, created_by, expires_at) VALUES ('${task.id}', '${ws.own}', '${ids.manager}', now() + interval '5 minutes');`;
    for (const who of ["reader", "member", "outsider"] as const) {
      expect(acting(who, insert)).toContain("row-level security");
    }
    expect(acting("editor", insert)).not.toContain("ERROR");
    expect((await read(task)).claim?.claimant).toEqual({
      type: "account",
      tokenName: null,
      account: { id: ids.editor, name: "Konto editor" },
    });
    expect(acting("partner", insert)).toContain("duplicate key");
    expect(
      acting("outsider", "SELECT 'n=' || count(*) FROM task_claim;"),
    ).toContain("n=0");
  });
});
// repeat evidence
