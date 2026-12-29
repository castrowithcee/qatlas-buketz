import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { mentionMarkdown } from "@/lib/notifications/rules";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  compose,
  psql,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// Notifications that the worker makes and what an account watches or mutes, through the API.
// Accounts, sessions and places are created and removed with SQL. An account alone acts in person with
// its session, bot() stands for its agent.
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // manages project a, edits project b
  "ben", // edits project a
  "rita", // reads project a, without the history
  "both", // edits both projects
  "leaver", // reads project a
  "member", // of the workspace, without a project
  "outsider", // manages the project of another workspace
  "stranger", // without any workspace
] as const;
type Name = (typeof names)[number];
type Who = Name | { token: string };
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const narrow = createApiTokenValue(); // of ben, for project b only
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const bot = (n: Name): Who => ({ token: tokens[n].token });
const ws = { own: randomUUID(), other: randomUUID() };
const projects = { a: randomUUID(), b: randomUUID(), foreign: randomUUID() };
const teamspace = randomUUID();
let statuses: string[];
let pageType: string;
const list = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(",");
const accounts = list(Object.values(ids));
const sql = (text: string) => psql("postgres", text);

type Task = { id: string; version: number };
type Page = { id: string; version: number; revision: number };
type Comment = { id: string; version: number };
type Actor = {
  type: string;
  tokenName: string | null;
  account: { id: string; name: string } | null;
};
type Notification = {
  id: string;
  event: string;
  events: string[];
  count: number;
  actor: Actor | null;
  workspaceId: string;
  projectId: string | null;
  projectName: string | null;
  teamspaceId: string | null;
  personalId: string | null;
  taskId: string | null;
  taskTitle: string | null;
  pageId: string | null;
  pageTitle: string | null;
  commentId: string | null;
  createdOn: string;
  createdAt: string | null;
  readAt: string | null;
};
type Notifications = {
  data: Notification[];
  nextCursor: string | null;
  unread: number;
};
const FIELDS =
  "id,event,events,count,actor,workspaceId,projectId,projectName,teamspaceId,personalId,taskId,taskTitle,pageId,pageTitle,commentId,createdOn,createdAt,readAt";

const send = (method: string, path: string, who: Who, body?: object) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...(typeof who === "string"
        ? { Cookie: cookies[who], Origin: origin }
        : { Authorization: `Bearer ${who.token}` }),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
    },
    body: body && JSON.stringify(body),
  });
async function ok<T>(answer: Promise<Response>, status = 200): Promise<T> {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text || "null");
}

const createTask = (who: Who, fields: object = {}, project = projects.a) =>
  ok<Task>(
    send("POST", `/projects/${project}/tasks`, who, {
      title: "Dach",
      status: statuses[0],
      ...fields,
    }),
    201,
  );
const change = (who: Who, task: Task, fields: object) =>
  ok<Task>(
    send("PATCH", `/tasks/${task.id}`, who, {
      version: task.version,
      ...fields,
    }),
  );
const comment = (who: Who, task: Task, body = "Text") =>
  ok<Comment>(send("POST", `/tasks/${task.id}/comments`, who, { body }), 201);
const createPage = (path = `/projects/${projects.a}/pages`) =>
  ok<Page>(
    send("POST", path, "anna", {
      title: "Plan",
      type: pageType,
      content: "eins",
    }),
    201,
  );
const writePage = async (who: Who, page: Page, content: string) =>
  (
    await ok<{ revision: number }>(
      send("PUT", `/pages/${page.id}/content`, who, {
        content,
        revision: page.revision,
      }),
    )
  ).revision;
const watch = (who: Who, path: string, state: string) =>
  ok(send("PUT", `${path}/watch`, who, { state }));
const taskPath = (task: Task) => `/tasks/${task.id}`;
const PROJECT = `/projects/${projects.a}`;

/** Waits until the worker has told of everything that the accounts of this file did. */
async function settle() {
  const count = (status: string) =>
    sql(
      `SELECT count(*) FROM app.job WHERE type = 'notifications.deliver' AND status IN (${status})
          AND payload ->> 'accountId' IN (${accounts})`,
    );
  expect(
    await waitFor(
      async () => count("'queued', 'running'"),
      (left) => left === "0",
      60_000,
      100,
    ),
  ).toBe("0");
  expect(count("'failed'")).toBe("0");
}
/** Lets the worker follow the content of the page now instead of some seconds later. */
async function settleContent(page: Page) {
  const job = `type = 'page_content' AND key = '${page.id}'`;
  sql(`UPDATE app.job SET run_at = now() WHERE ${job} AND status = 'queued'`);
  expect(
    await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.job WHERE ${job} AND status IN ('queued', 'running')`,
        ),
      (left) => left === "0",
      60_000,
      100,
    ),
  ).toBe("0");
}

const notifications = (who: Who, query = "") =>
  ok<Notifications>(
    send("GET", `/notifications?fields=${FIELDS}&limit=100${query}`, who),
  );
/** What the account is told about an object, the newest first. */
const told = async (who: Who, object: string) =>
  (await notifications(who)).data.filter(
    ({ taskId, pageId, projectId }) =>
      (taskId ?? pageId ?? projectId) === object,
  );
const readAll = (who: Who) => ok(send("POST", "/notifications/read", who, {}));
/** Who has notifications about the object, and how many events they stand for. */
const counts = (object: string) =>
  Object.fromEntries(
    sql(
      `SELECT account_id || '=' || sum(count) FROM app.notification
        WHERE COALESCE(task_id, page_id, project_id) = '${object}' GROUP BY account_id`,
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("="))
      .map(([id, count]) => [names.find((n) => ids[n] === id), Number(count)]),
  );
/** Statements of the runtime role for an account in person, in one transaction. */
const inPerson = (n: Name, statements: string) =>
  `BEGIN; SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statements}
COMMIT;\n`;

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `buketz.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (place: string, n: Name, key: string, kind = "project") =>
    `('${place}', '${n === "outsider" ? ws.other : ws.own}', '${kind}', '${ids[n]}', ${role(`project_${key}`)})`;
  const inside = names.filter((n) => n !== "outsider" && n !== "stranger");
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-ereignisse-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Ereignisse 1 ${run}'), ('${ws.other}', 'Ereignisse 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inside.map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects.a}', '${ws.own}', 'A'), ('${projects.b}', '${ws.own}', 'B'), ('${projects.foreign}', '${ws.other}', 'F');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(projects.a, "anna", "manager"),
    at(projects.b, "anna", "manager"),
    at(projects.a, "ben", "editor"),
    at(projects.a, "rita", "viewer"),
    at(projects.a, "both", "editor"),
    at(projects.b, "both", "editor"),
    at(projects.a, "leaver", "viewer"),
    at(projects.foreign, "outsider", "manager"),
    at(teamspace, "anna", "manager", "teamspace"),
    at(teamspace, "ben", "viewer", "teamspace"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ${names.map((n) => `('${ids[n]}', 'Bot ${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', NULL, NULL)`).join(",")},
  ('${ids.ben}', 'eng', '${narrow.hash}', '${narrow.displayPrefix}', ARRAY[]::uuid[], ARRAY['${projects.b}']::uuid[]);`,
  );
  expect(out).not.toContain("ERROR");
  statuses = sql(
    `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 2`,
  ).split("\n");
  pageType = sql(
    `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1`,
  );
});

// Every test starts without notifications, without anything watched and with a full rate limit.
beforeEach(async () => {
  await settle();
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND (split_part(key, '|', 1) IN (${accounts})
        OR split_part(key, '|', 1) IN (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts})))`,
  );
  sql(`DELETE FROM app.notification WHERE account_id IN (${accounts})`);
  sql(`DELETE FROM app.watch WHERE account_id IN (${accounts})`);
});

afterAll(async () => {
  await settle();
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND (split_part(key, '|', 1) IN (${accounts})
  OR split_part(key, '|', 1) IN (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts})));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}')
  OR (type = 'notifications.deliver' AND payload ->> 'accountId' IN (${accounts}));
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${accounts});
SELECT 'left ' || (SELECT count(*) FROM app.notification WHERE account_id IN (${accounts}))
  + (SELECT count(*) FROM app.watch WHERE account_id IN (${accounts}));`,
  );
  expect(out).toBe("left 0");
});

describe("watching", () => {
  it("is for whoever sees the task, page or project, and personal", async () => {
    const task = await createTask("anna");
    const page = await createPage();
    for (const path of [taskPath(task), `/pages/${page.id}`, PROJECT]) {
      expect(await ok(send("GET", `${path}/watch`, "ben"))).toEqual({
        state: "none",
      });
      for (const state of ["watching", "muted", "none", "watching"]) {
        expect(await watch("ben", path, state)).toEqual({ state });
        expect(await ok(send("GET", `${path}/watch`, bot("ben")))).toEqual({
          state,
        });
      }
      expect(await watch("rita", path, "muted")).toEqual({ state: "muted" });
      expect(await ok(send("GET", `${path}/watch`, "ben"))).toEqual({
        state: "watching",
      });
      for (const who of [
        "member",
        "outsider",
        "stranger",
        { token: narrow.token },
      ] as const) {
        await ok(send("GET", `${path}/watch`, who), 404);
        await ok(send("PUT", `${path}/watch`, who, { state: "muted" }), 404);
      }
      await ok(send("PUT", `${path}/watch`, "ben", { state: "all" }), 400);
    }
    // Neither a teamspace nor something in the trash.
    await ok(send("GET", `/projects/${teamspace}/watch`, "ben"), 404);
    await ok(
      send("PUT", `/projects/${teamspace}/watch`, "ben", { state: "watching" }),
      404,
    );
    sql(`UPDATE app.task SET deleted_at = now() WHERE id = '${task.id}'`);
    await ok(send("GET", `${taskPath(task)}/watch`, "ben"), 404);
    expect(
      sql(
        `SELECT count(*) FROM app.change WHERE workspace_id = '${ws.own}' AND object_type LIKE '%watch%'`,
      ),
    ).toBe("0");
  });

  it("holds in the database as well", async () => {
    const task = await createTask("anna");
    const page = await createPage();
    await watch("ben", taskPath(task), "watching");
    const insert = (of: Name, column: string, object: string) =>
      `INSERT INTO app.watch (account_id, ${column}, state) VALUES ('${ids[of]}', '${object}', 'watching');`;
    const seen = "SELECT 'sees ' || count(*) FROM app.watch;";
    const out = psqlSession(
      "buketz_app",
      inPerson("ben", seen) +
        inPerson("rita", seen) +
        inPerson("rita", insert("ben", "project_id", projects.a)) +
        ["member", "outsider", "stranger"]
          .flatMap((n) => [
            inPerson(n as Name, insert(n as Name, "task_id", task.id)),
            inPerson(n as Name, insert(n as Name, "page_id", page.id)),
            inPerson(n as Name, insert(n as Name, "project_id", projects.a)),
          ])
          .join("") +
        inPerson("ben", "SELECT count(*) FROM app.page_notified;") +
        inPerson("ben", "SELECT app.deliver_notification('{}');") +
        inPerson("ben", `SELECT app.notify_page_content('${page.id}');`) +
        inPerson(
          "ben",
          `INSERT INTO app.notification (account_id, event, events, task_id) VALUES ('${ids.ben}', 'status', '{status}', '${task.id}');`,
        ),
    );
    expect(out.match(/sees \d/g)).toEqual(["sees 1", "sees 0"]);
    expect(out.match(/violates row-level security/g)).toHaveLength(10);
    expect(out.match(/permission denied for table/g)).toHaveLength(2);
    expect(out.match(/only the worker/g)).toHaveLength(2);
  });

  it("ends with the account, and the name of a token follows", async () => {
    const task = await createTask("anna", { assignee: ids.ben });
    await change(bot("anna"), task, { status: statuses[1] });
    await watch("leaver", PROJECT, "watching");
    await watch("leaver", taskPath(task), "watching");
    await comment("ben", task);
    await settle();
    expect(counts(task.id)).toEqual({ ben: 2, leaver: 1 });
    sql(
      `UPDATE app.agent SET name = 'Neu' WHERE id = (SELECT agent_id FROM app.api_token WHERE token_hash = '${tokens.anna.hash}')`,
    );
    onTestFinished(() => {
      sql(
        `UPDATE app.agent SET name = 'Bot anna' WHERE id = (SELECT agent_id FROM app.api_token WHERE token_hash = '${tokens.anna.hash}');
UPDATE app.auth_user SET deleted_at = NULL, locked_at = NULL WHERE id = '${ids.leaver}'`,
      );
    });
    expect((await told("ben", task.id))[0]!.actor!.tokenName).toBe("Neu");
    sql(
      `UPDATE app.auth_user SET deleted_at = now(), locked_at = now() WHERE id = '${ids.leaver}'`,
    );
    expect(counts(task.id)).toEqual({ ben: 2 });
    expect(
      sql(`SELECT count(*) FROM app.watch WHERE account_id = '${ids.leaver}'`),
    ).toBe("0");
  });
});

describe("tasks", () => {
  it("tells the person a task is assigned to, and nobody of what they did themselves", async () => {
    const task = await createTask("anna", { assignee: ids.ben });
    const own = await createTask("anna", { assignee: ids.anna });
    const byBot = await createTask(bot("anna"), { assignee: ids.anna });
    await settle();
    expect(counts(task.id)).toEqual({ ben: 1 });
    expect(counts(own.id)).toEqual({});
    expect(counts(byBot.id)).toEqual({ anna: 1 });
    expect(await told("ben", task.id)).toEqual([
      {
        id: expect.any(String),
        event: "assignment",
        events: ["assignment"],
        count: 1,
        actor: {
          type: "account",
          tokenName: null,
          account: { id: ids.anna, name: "Konto anna" },
        },
        workspaceId: ws.own,
        projectId: projects.a,
        projectName: "A",
        teamspaceId: null,
        personalId: null,
        taskId: task.id,
        taskTitle: "Dach",
        pageId: null,
        pageTitle: null,
        commentId: null,
        createdOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        createdAt: expect.stringMatching(/T.*Z$/),
        readAt: null,
      },
    ]);
    expect((await told("anna", byBot.id))[0]!.actor).toMatchObject({
      type: "agent",
      tokenName: "Bot anna",
    });
    // Only the new one hears of it.
    await change("anna", task, { assignee: ids.both });
    await settle();
    expect(counts(task.id)).toEqual({ ben: 1, both: 1 });
  });

  it("makes one notification of twenty changes, and a new one once it is read", async () => {
    let task = await createTask("ben", { assignee: ids.ben });
    await watch("rita", taskPath(task), "watching");
    for (let i = 1; i <= 20; i++) {
      task = await change(bot("anna"), task, { status: statuses[i % 2] });
    }
    await settle();
    expect(counts(task.id)).toEqual({ ben: 20, rita: 20 });
    const [bundle, ...more] = await told("ben", task.id);
    expect(more).toEqual([]);
    expect(bundle).toMatchObject({
      event: "status",
      events: ["status"],
      count: 20,
      actor: { type: "agent", tokenName: "Bot anna" },
    });
    expect((await notifications("ben")).unread).toBe(1);

    await comment("anna", task);
    await settle();
    const [longer] = await told("ben", task.id);
    expect(longer).toMatchObject({
      id: bundle!.id,
      event: "comment",
      events: ["status", "comment"],
      count: 21,
      actor: { type: "account", account: { id: ids.anna } },
    });
    expect(longer!.createdAt! > bundle!.createdAt!).toBe(true);

    await ok(send("PUT", `/notifications/${bundle!.id}/read`, "rita"), 404);
    await ok(send("PUT", `/notifications/${bundle!.id}/read`, "ben"), 204);
    await change("anna", task, { status: statuses[1] });
    await settle();
    const after = await told("ben", task.id);
    expect(after.map(({ count, readAt }) => [count, readAt === null])).toEqual([
      [1, true],
      [21, false],
    ]);
    expect((await notifications("ben")).unread).toBe(1);
  });

  it("tells of a new comment those responsible and watching, a mention only once", async () => {
    const task = await createTask("anna", { assignee: ids.anna });
    for (const n of ["ben", "rita", "both"] as const) {
      await watch(n, taskPath(task), "watching");
    }
    const written = await comment(
      "ben",
      task,
      mentionMarkdown({ id: ids.both, name: "Both" }),
    );
    await ok(
      send("PATCH", `/comments/${written.id}`, "ben", {
        body: "anders",
        version: written.version,
      }),
    );
    // Gone before the worker comes to it.
    const gone = randomUUID();
    expect(
      psqlSession(
        "buketz_app",
        inPerson(
          "ben",
          `INSERT INTO app.task_comment (id, task_id, workspace_id, body) VALUES ('${gone}', '${task.id}', '${ws.own}', 'weg');
UPDATE app.task_comment SET body = '', deleted_at = now() WHERE id = '${gone}';`,
        ),
      ),
    ).not.toContain("ERROR");
    await settle();
    expect(counts(task.id)).toEqual({ anna: 1, rita: 1, both: 1 });
    expect((await told("both", task.id))[0]).toMatchObject({
      event: "mention",
      commentId: written.id,
    });
    expect((await told("rita", task.id))[0]).toMatchObject({
      event: "comment",
      commentId: null,
    });
  });

  it("keeps quiet about what is muted, except for mentions and assignments", async () => {
    let task = await createTask("anna", { assignee: ids.ben });
    await watch("ben", taskPath(task), "muted");
    await settle();
    task = await change("anna", task, { status: statuses[1] });
    await comment("anna", task);
    await settle();
    expect(counts(task.id)).toEqual({ ben: 1 });
    await comment("anna", task, mentionMarkdown({ id: ids.ben, name: "Ben" }));
    task = await change("anna", task, { assignee: null });
    await change("anna", task, { assignee: ids.ben });
    await settle();
    expect(
      (await told("ben", task.id)).map(({ event, count }) => [event, count]),
    ).toEqual([
      ["assignment", 2],
      ["mention", 1],
    ]);
  });

  it("keeps quiet in a muted project unless the account sees the task in another one", async () => {
    let task = await createTask("anna", { assignee: ids.both });
    // ben sees project a alone, also of the task that is in both.
    await watch("both", PROJECT, "muted");
    await watch("ben", PROJECT, "muted");
    await watch("ben", taskPath(task), "watching");
    task = await change("anna", task, { status: statuses[1] });
    await settle();
    expect(counts(task.id)).toEqual({ both: 1 });
    const added = psqlSession(
      "postgres",
      `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task.id}', '${projects.b}', '${ws.own}');`,
    );
    expect(added).not.toContain("ERROR");
    await change("anna", task, { status: statuses[0] });
    await settle();
    expect(counts(task.id)).toEqual({ both: 2 });
  });

  it("tells nobody of an import or without an acting account", async () => {
    const task = await createTask("ben", { assignee: ids.ben });
    await watch("ben", PROJECT, "watching");
    const added = randomUUID();
    const statements = `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${added}', '${projects.a}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, status_id, assignee_id, created_by)
  VALUES ('${added}', '${ws.own}', 'Übernommen', '${statuses[0]}', '${ids.ben}', '${ids.anna}');
INSERT INTO app.task_comment (task_id, workspace_id, body) VALUES ('${added}', '${ws.own}', 'x');
UPDATE app.task SET status_id = '${statuses[1]}' WHERE id IN ('${added}', '${task.id}');`;
    expect(
      psqlSession(
        "buketz_app",
        inPerson(
          "anna",
          `SELECT set_config('buketz.webhooks', 'off', true) \\g /dev/null\n${statements}`,
        ),
      ),
    ).not.toContain("ERROR");
    sql(
      `UPDATE app.task SET status_id = '${statuses[0]}' WHERE id = '${added}'`,
    );
    await settle();
    expect(counts(added)).toEqual({});
    expect(counts(task.id)).toEqual({});
    expect(counts(projects.a)).toEqual({});
  });

  it("does not flood whoever is responsible for many tasks", async () => {
    const results = await ok<{ results: { status: number }[] }>(
      send("POST", "/batch", bot("anna"), {
        operations: Array.from({ length: 23 }, (_, i) => ({
          method: "POST",
          path: `/api/v1/projects/${projects.a}/tasks`,
          body: { title: `Viele ${i}`, assignee: ids.ben },
        })),
      }),
    );
    expect(results.results.every(({ status }) => status === 201)).toBe(true);
    await settle();
    const { data, unread } = await notifications("ben");
    expect(unread).toBe(21);
    expect(data.filter(({ taskId }) => taskId !== null)).toHaveLength(20);
    expect(data.filter(({ taskId }) => taskId === null)).toMatchObject([
      {
        projectId: projects.a,
        projectName: "A",
        event: "assignment",
        events: ["assignment"],
        count: 3,
      },
    ]);
  });
});

describe("projects and pages", () => {
  it("tells of a new task in a watched project, also of one that comes from elsewhere", async () => {
    await watch("rita", PROJECT, "watching");
    await watch("anna", PROJECT, "watching");
    await createTask("anna");
    const task = await createTask("anna", {}, projects.b);
    await settle();
    expect(counts(projects.a)).toEqual({ rita: 1 });
    await ok(
      send("PUT", `/tasks/${task.id}/projects/${projects.a}`, bot("anna"), {
        version: task.version,
      }),
    );
    await settle();
    expect(counts(projects.a)).toEqual({ rita: 2, anna: 1 });
    expect(await told("rita", projects.a)).toMatchObject([
      {
        event: "new_task",
        events: ["new_task"],
        projectName: "A",
        taskId: null,
        pageId: null,
      },
    ]);
  });

  it("tells of title and content of a watched page", async () => {
    const page = await createPage();
    await settleContent(page);
    await watch("rita", `/pages/${page.id}`, "watching");
    await watch("anna", `/pages/${page.id}`, "watching");
    await settleContent(page);
    expect(counts(page.id)).toEqual({});
    await ok(
      send("PATCH", `/pages/${page.id}`, "anna", {
        version: page.version,
        title: "Plan 2",
      }),
    );
    await settle();
    expect(counts(page.id)).toEqual({ rita: 1 });
    page.revision = await writePage("anna", page, "zwei");
    page.revision = await writePage("anna", page, "drei");
    await settleContent(page);
    expect(counts(page.id)).toEqual({ rita: 2 });
    expect(await told("rita", page.id)).toMatchObject([
      {
        event: "page_change",
        events: ["page_change"],
        pageTitle: "Plan 2",
        projectId: projects.a,
        teamspaceId: null,
      },
    ]);

    // A repeated job has nothing left to tell.
    await readAll("rita");
    psql("buketz_app", `SELECT app.notify_page_content('${page.id}')`);
    expect(counts(page.id)).toEqual({ rita: 2 });
    // The project is muted.
    await watch("rita", PROJECT, "muted");
    await writePage("anna", page, "vier");
    await settleContent(page);
    expect(counts(page.id)).toEqual({ rita: 2 });
  });

  it("tells two people who write at the same time of each other", async () => {
    const page = await createPage();
    await settleContent(page);
    for (const n of ["anna", "ben"] as const) {
      await watch(n, `/pages/${page.id}`, "watching");
    }
    page.revision = await writePage("anna", page, "von Anna");
    page.revision = await writePage("ben", page, "von Ben");
    page.revision = await writePage("anna", page, "wieder von Anna");
    await settleContent(page);
    expect((await told("anna", page.id))[0]).toMatchObject({
      actor: { account: { id: ids.ben } },
    });
    expect((await told("ben", page.id))[0]).toMatchObject({
      actor: { account: { id: ids.anna } },
    });
  });

  it("names the teamspace of a page", async () => {
    const page = await createPage(`/teamspaces/${teamspace}/pages`);
    await watch("ben", `/pages/${page.id}`, "watching");
    await ok(
      send("PATCH", `/pages/${page.id}`, "anna", {
        version: page.version,
        title: "Regeln",
      }),
    );
    await settle();
    expect(await told("ben", page.id)).toMatchObject([
      {
        workspaceId: ws.own,
        projectId: null,
        projectName: null,
        teamspaceId: teamspace,
        pageTitle: "Regeln",
        // Only reads there.
        actor: null,
        createdAt: null,
      },
    ]);
  });
});

describe("what a notification tells", () => {
  const HIDDEN = { actor: null, createdAt: null };

  it("names person and time only with the history, or for a comment", async () => {
    const project = async () =>
      ok<{ version: number }>(send("GET", `${PROJECT}?fields=version`, "anna"));
    const restrict = async (historyAccess: string) =>
      ok(
        send("PATCH", PROJECT, "anna", {
          version: (await project()).version,
          historyAccess,
        }),
      );
    let task = await createTask("anna", { assignee: ids.ben });
    await watch("rita", taskPath(task), "watching");
    await watch("rita", PROJECT, "watching");
    task = await change("anna", task, { status: statuses[1] });
    await createTask("anna");
    await settle();
    for (const object of [task.id, projects.a]) {
      const [entry] = await told("rita", object);
      expect(entry).toMatchObject(HIDDEN);
      expect(entry!.createdOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    // Neither does the cursor, and paging misses nothing.
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Notifications = await ok<Notifications>(
        send(
          "GET",
          `/notifications?limit=1${cursor ? `&cursor=${cursor}` : ""}`,
          "rita",
        ),
      );
      seen.push(...page.data.map(({ id }) => id));
      cursor = page.nextCursor;
      if (cursor) {
        const { at } = JSON.parse(Buffer.from(cursor, "base64url").toString());
        expect(Number(at) % 86_400_000_000).toBe(0);
      }
    } while (cursor && seen.length < 5);
    expect(new Set(seen).size).toBe(2);
    expect(seen).toHaveLength(2);

    const actor = { account: { id: ids.anna } };
    expect((await told("ben", task.id))[0]).toMatchObject({ actor });
    onTestFinished(async () => {
      await restrict("editors");
    });
    await restrict("managers");
    expect((await told("ben", task.id))[0]).toMatchObject(HIDDEN);

    await comment("anna", task);
    await settle();
    for (const n of ["ben", "rita"] as const) {
      expect((await told(n, task.id))[0]).toMatchObject({
        event: "comment",
        actor,
        createdAt: expect.any(String),
      });
    }
    await change("anna", task, { status: statuses[0] });
    await settle();
    expect((await told("rita", task.id))[0]).toMatchObject({
      event: "status",
      events: ["status", "comment"],
      ...HIDDEN,
    });
    // By the same order that the list has.
    const { data } = await notifications("rita");
    expect(
      await ok(
        send("POST", "/notifications/read", "rita", { upTo: data[0]!.id }),
      ),
    ).toEqual({ marked: 2 });
    expect((await notifications("rita")).unread).toBe(0);
  });

  it("exists only while the account sees the object", async () => {
    let task = await createTask("anna");
    const page = await createPage();
    for (const path of [taskPath(task), `/pages/${page.id}`, PROJECT]) {
      await watch("leaver", path, "watching");
    }
    task = await change("anna", task, { status: statuses[1] });
    await createTask("anna");
    await ok(
      send("PATCH", `/pages/${page.id}`, "anna", {
        version: page.version,
        title: "Neu",
      }),
    );
    await settle();
    const { data, unread } = await notifications("leaver");
    expect(unread).toBe(3);
    expect(data).toHaveLength(3);
    for (const { id } of data) {
      for (const who of ["ben", "member", "outsider", "stranger"] as const) {
        await ok(send("PUT", `/notifications/${id}/read`, who), 404);
        await ok(send("POST", "/notifications/read", who, { upTo: id }), 400);
      }
    }
    for (const who of ["member", "outsider", "stranger"] as const) {
      expect(await notifications(who)).toMatchObject({ data: [], unread: 0 });
    }

    const membership = `place_id = '${projects.a}' AND user_id = '${ids.leaver}'`;
    const role = sql(
      `DELETE FROM app.place_member WHERE ${membership} RETURNING role_id`,
    );
    onTestFinished(() => {
      sql(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
        VALUES ('${projects.a}', '${ws.own}', 'project', '${ids.leaver}', '${role}') ON CONFLICT DO NOTHING`);
    });
    expect(await notifications("leaver")).toMatchObject({
      data: [],
      unread: 0,
    });
    await ok(send("PUT", `/notifications/${data[0]!.id}/read`, "leaver"), 404);
    await change("anna", task, { status: statuses[0] });
    await settle();
    expect(counts(task.id)).toEqual({ leaver: 1 });
  });
});

describe("at the same time", () => {
  /** Runs the scripts in sessions of their own, all at once. */
  const together = (scripts: string[]) =>
    Promise.all(
      scripts.map(
        (script) =>
          new Promise<string>((resolve) => {
            const session = psqlConnection();
            let out = "";
            session.stdout!.on("data", (chunk) => (out += chunk));
            session.on("close", () => resolve(out));
            session.stdin!.end(script);
          }),
      ),
    );

  it("adds to one notification, and to none that is being read", async () => {
    const task = await createTask("ben", { assignee: ids.ben });
    const start = Date.now();
    const deliver = (n: number) =>
      `BEGIN; SELECT app.deliver_notification('${JSON.stringify({
        event: "status",
        taskId: task.id,
        accountId: ids.anna,
        tokenId: null,
        at: new Date(start + n).toISOString(),
      })}'); SELECT pg_sleep(0.5); COMMIT;\n`;
    const first = await together([1, 2, 3, 4, 5].map(deliver));
    expect(first.join("\n")).not.toContain("ERROR");
    const state = () =>
      sql(
        `SELECT count(*) FILTER (WHERE read_at IS NULL) || ' ' || sum(count) FROM app.notification WHERE task_id = '${task.id}'`,
      );
    expect(state()).toBe("1 5");
    // The same event again, as after a lost connection.
    await together([deliver(5)]);
    expect(state()).toBe("1 5");

    const read = inPerson(
      "ben",
      "UPDATE app.notification SET read_at = now() WHERE read_at IS NULL; SELECT pg_sleep(0.5);",
    );
    const second = await together([deliver(6), read, deliver(7)]);
    expect(second.join("\n")).not.toContain("ERROR");
    expect(state()).toMatch(/^[01] 7$/);
    await together([deliver(8)]);
    expect(state()).toBe("1 8");
  });
});
