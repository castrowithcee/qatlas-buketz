import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The next task to work on through the API. Each test uses a project of its own. Everything is
// created and removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits every project
  "reader", // reads every project
  "member", // member of the workspace without a project
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
// The editor has further agents: one that only reads and one for a single project.
const agents = [...names, "reading", "scoped"] as const;
type Agent = (typeof agents)[number];
const tokens = Object.fromEntries(
  agents.map((n) => [n, createApiTokenValue()]),
) as Record<Agent, ReturnType<typeof createApiTokenValue>>;
const accountOf = (n: Agent): Name =>
  n === "reading" || n === "scoped" ? "editor" : n;
const ws = { own: randomUUID(), other: randomUUID() };
const projectNames = [
  "rule",
  "order",
  "filter",
  "race",
  "claim",
  "scoped",
] as const;
type Project = (typeof projectNames)[number];
const projects = Object.fromEntries(
  projectNames.map((n) => [n, randomUUID()]),
) as Record<Project, string>;
const foreignProject = randomUUID();
const type = randomUUID();
const label = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Task = {
  id: string;
  title: string;
  version: number;
  claim: { claimant: { tokenName: string }; expiresAt: string } | null;
};
type Next = { task: Task | null };

const request = (
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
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
const NEXT = "/api/v1/next-task";
const create = async (project: Project, title: string, more: object = {}) =>
  ok<Task>(
    await request(
      "POST",
      `/api/v1/projects/${projects[project]}/tasks`,
      "editor",
      { title, ...more },
    ),
    201,
  );
const next = async (project: Project, query = "", who: Agent = "editor") =>
  (
    await ok<Next>(
      await request("GET", `${NEXT}?project=${projects[project]}${query}`, who),
    )
  ).task;
const claimNext = (project: Project, body: object = {}, who?: Agent) =>
  request("POST", NEXT, who, { project: [projects[project]], ...body });

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

/** The cookie of a new session of the editor. */
function sessionCookie(): string {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const token = randomBytes(24).toString("hex");
  psql(
    "postgres",
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
     VALUES ('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids.editor}')`,
  );
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
}

beforeAll(() => {
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-naechste-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Nae 1 ${run}'), ('${ws.other}', 'Nae 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${projectNames.map((n) => `('${projects[n]}', '${ws.own}', '${n}')`).join(",")}, ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${projectNames
    .flatMap((n) => [
      `('${projects[n]}', '${ws.own}', '${ids.editor}', ${role("project_editor")})`,
      `('${projects[n]}', '${ws.own}', '${ids.reader}', ${role("project_viewer")})`,
    ])
    .join(
      ",",
    )}, ('${foreignProject}', '${ws.other}', '${ids.outsider}', ${role("project_editor")});
INSERT INTO app.task_type (id, workspace_id, name, position) VALUES ('${type}', '${ws.own}', 'T', 1000);
INSERT INTO app.label (id, workspace_id, name, color, position) VALUES ('${label}', '${ws.own}', 'L', 'gray', 1000);
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${agents
    .map(
      (n) =>
        `('${ids[accountOf(n)]}', 'nae ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', ${n === "reading"},
          ${n === "scoped" ? `'{}', '{${projects.scoped}}'` : "NULL, NULL"})`,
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

describe("reading the next task", () => {
  it("leaves out what is done, blocked, claimed or deleted", async () => {
    expect(await next("rule")).toBeNull();
    const last = await create("rule", "last");
    const blocker = await create("rule", "blocker", { priority: "low" });
    const blocked = await create("rule", "blocked", { priority: "urgent" });
    await ok(
      await request(
        "PUT",
        `/api/v1/tasks/${blocked.id}/blocked-by/${blocker.id}`,
      ),
    );
    const claimed = await create("rule", "claimed", { priority: "urgent" });
    await ok(
      await request("POST", `/api/v1/tasks/${claimed.id}/claim`, "editor", {}),
      201,
    );
    const deleted = await create("rule", "deleted", { priority: "urgent" });
    await ok(
      await request(
        "DELETE",
        `/api/v1/tasks/${deleted.id}`,
        "editor",
        undefined,
        { "If-Match": "1" },
      ),
    );
    expect((await next("rule"))?.id).toBe(blocker.id);

    const done = psql(
      "postgres",
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'done' AND active LIMIT 1`,
    );
    await ok(
      await request("PATCH", `/api/v1/tasks/${blocker.id}`, "editor", {
        version: 1,
        status: done,
      }),
    );
    // Without its open blocker the task is free.
    expect((await next("rule"))?.id).toBe(blocked.id);
    await ok(
      await request("PATCH", `/api/v1/tasks/${blocked.id}`, "editor", {
        version: 1,
        status: done,
      }),
    );
    expect((await next("rule"))?.id).toBe(last.id);
  });

  it("follows priority, then deadline, then age", async () => {
    const expected = [
      "urgent",
      "high timed",
      "high all day",
      "high later",
      "high older",
      "high newer",
      "none",
    ];
    const day = (date: string) => ({ priority: "high", deadline: { date } });
    await create("order", "none", { deadline: { date: "2020-01-01" } });
    await create("order", "high older", { priority: "high" });
    await create("order", "high later", day("2030-01-03"));
    await create("order", "high all day", day("2030-01-02"));
    await create("order", "high timed", {
      priority: "high",
      deadline: { at: "2030-01-02T23:00:00Z", timeZone: "UTC" },
    });
    await create("order", "high newer", { priority: "high" });
    await create("order", "urgent", { priority: "urgent" });
    const order: string[] = [];
    for (;;) {
      const { task } = await ok<Next>(await claimNext("order"));
      if (!task) break;
      order.push(task.title);
    }
    expect(order).toEqual(expected);
  });

  it("filters by project, type, label and assignee", async () => {
    const plain = await create("filter", "plain");
    const typed = await create("filter", "typed", { type });
    const labelled = await create("filter", "labelled", { labels: [label] });
    const mine = await create("filter", "mine", {
      assignee: ids.editor,
      priority: "urgent",
    });
    const found = async (query: string) => (await next("filter", query))?.id;
    expect(await found("")).toBe(mine.id);
    expect(await found(`&type=${type}`)).toBe(typed.id);
    expect(await found(`&label=${label}`)).toBe(labelled.id);
    expect(await found("&assignee=none")).toBe(plain.id);
    expect(await found("&assignee=me")).toBe(mine.id);
    expect(await found("&assignee=me,none")).toBe(mine.id);
    expect(await found(`&assignee=${ids.editor}`)).toBe(mine.id);
    expect(await found(`&assignee=${ids.reader}`)).toBeUndefined();
    expect(await found(`&type=${type}&label=${label}`)).toBeUndefined();
    expect(await next("filter", "&assignee=none&fields=id,title")).toEqual({
      id: plain.id,
      title: "plain",
    });
    for (const [query, field] of [
      ["assignee=all", "assignee"],
      ["type=x", "type"],
      ["fields=secret", "fields"],
    ]) {
      const error = await refusal(
        await request("GET", `${NEXT}?${query}`),
        400,
        "invalid_request",
      );
      expect(error.field).toContain(field);
    }
  });

  it("shows nothing without the permission to edit", async () => {
    const task = await create("claim", "for editors");
    for (const who of ["reader", "member", "outsider"] as const) {
      expect(await next("claim", "", who)).toBeNull();
      expect(
        await ok<Next>(await request("GET", NEXT, who)),
        `${who} without a filter`,
      ).toEqual({ task: null, instructions: [] });
      expect(await ok<Next>(await claimNext("claim", {}, who))).toEqual({
        task: null,
        instructions: [],
      });
    }
    expect((await next("claim"))?.id).toBe(task.id);
  });

  it("keeps a token to its projects", async () => {
    await create("claim", "elsewhere", { priority: "urgent" });
    expect(
      await ok<Next>(await request("GET", NEXT, "scoped")),
      "nothing in its project",
    ).toEqual({ task: null, instructions: [] });
    const own = await create("scoped", "own");
    const { task } = await ok<Next>(await request("GET", NEXT, "scoped"));
    expect(task?.id).toBe(own.id);
    expect(await next("claim", "", "scoped")).toBeNull();
  });
});

describe("claiming the next task", () => {
  it("gives ten agents at the same time ten different tasks", async () => {
    const made: string[] = [];
    for (let index = 0; index < 11; index += 1) {
      made.push((await create("race", `${index}`)).id);
    }
    const answers = await Promise.all(
      Array.from({ length: 10 }, async () =>
        ok<Next>(await claimNext("race", { fields: "id" })),
      ),
    );
    // The oldest ten, each once.
    expect(answers.map(({ task }) => task?.id).sort()).toEqual(
      made.slice(0, 10).sort(),
    );
    expect((await next("race"))?.id).toBe(made[10]);
  });

  it("answers with the claimed task, also to a repetition", async () => {
    const top = await create("claim", "top", { priority: "urgent" });
    psql(
      "postgres",
      `UPDATE app.task SET created_at = now() - interval '1 day' WHERE id = '${top.id}'`,
    );
    const headers = { "Idempotency-Key": randomUUID() };
    const body = { project: [projects.claim], minutes: 60 };
    const call = () => request("POST", NEXT, "editor", body, headers);
    const first = await ok<Next>(await call());
    expect(first.task?.id).toBe(top.id);
    expect(first.task?.claim?.claimant.tokenName).toBe(`nae editor ${run}`);
    const left = Date.parse(first.task!.claim!.expiresAt) - Date.now();
    expect(Math.round(left / 60_000)).toBe(60);
    expect(await ok<Next>(await call())).toEqual(first);
    await refusal(
      await request("POST", `/api/v1/tasks/${top.id}/claim`, "editor", {}),
      409,
      "task_claimed",
    );
  });

  it("needs POST, a writing token, an Idempotency-Key and a valid duration", async () => {
    const before = await next("claim", "&fields=id");
    expect(before).not.toBeNull();
    const error = await refusal(
      await request("GET", `${NEXT}?claim=true`),
      400,
      "invalid_request",
    );
    expect(error).toMatchObject({ field: "claim" });
    expect(error.next).toContain("POST");
    expect(await next("claim", "&fields=id", "reading")).toEqual(before);
    await refusal(
      await claimNext("claim", {}, "reading"),
      403,
      "token_read_only",
    );
    await refusal(
      await claimNext("claim", { minutes: 121 }),
      400,
      "invalid_request",
    );
    const bare = await fetch(new URL(NEXT, baseUrl), {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.editor.token}` },
      body: "{}",
    });
    await refusal(bare, 400, "idempotency_key_required");
    const foreign = await fetch(new URL(NEXT, baseUrl), {
      method: "POST",
      headers: {
        Cookie: sessionCookie(),
        Origin: "https://elsewhere.test",
        "Idempotency-Key": randomUUID(),
      },
      body: "{}",
    });
    await refusal(foreign, 403, "origin_mismatch");
    expect(await next("claim", "&fields=id")).toEqual(before);
  });
});
