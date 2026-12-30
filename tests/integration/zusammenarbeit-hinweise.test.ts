import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { mentionMarkdown } from "@/lib/notifications/rules";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Mentions in comments and the notifications they make, through the API. Everything is created and
// removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "author", // comments in both projects
  "reader", // reads the first project
  "grouped", // reads the first project through a group
  "owner", // of the workspace, without a role in a project
  "locked", // reads the first project
  "elsewhere", // reads the second project
  "member", // of the workspace, without a project
  "outsider", // owner of another workspace
  "stranger", // without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const narrow = createApiTokenValue(); // of reader, for the workspace of others
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const group = randomUUID();
const list = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(",");

type Notification = {
  id: string;
  taskId: string;
  commentId: string;
  readAt: string | null;
};
type Page<T> = { data: T[]; nextCursor: string | null };
type Notifications = Page<Notification> & { unread: number };
type Comment = { id: string; version: number };
type Task = { id: string; version: number };

const send = (
  method: string,
  path: string,
  token: string,
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
async function ok<T>(answer: Promise<Response>, status = 200): Promise<T> {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text || "null");
}
const create = (project: string = projects[0]) =>
  ok<Task>(
    send("POST", `/projects/${project}/tasks`, tokens.author.token, {
      title: "Erwähnt",
    }),
    201,
  );
const write = (task: Task, body: string, key: string = randomUUID()) =>
  ok<Comment>(
    send(
      "POST",
      `/tasks/${task.id}/comments`,
      tokens.author.token,
      { body },
      { "Idempotency-Key": key },
    ),
    201,
  );
const change = (comment: Comment, body: string) =>
  ok<Comment>(
    send("PATCH", `/comments/${comment.id}`, tokens.author.token, {
      body,
      version: comment.version,
    }),
  );
const notifications = (token: string, query = "") =>
  ok<Notifications>(send("GET", `/notifications${query}`, token));
/** The mention with a name that is not the one of the account. */
const mention = (n: Name) => mentionMarkdown({ id: ids[n], name: "Chef" });
/** Who has a notification about the task, whether they can see it or not. */
const notified = (task: Task) =>
  psql(
    "postgres",
    `SELECT string_agg(account_id::text, ',' ORDER BY account_id) FROM app.notification WHERE task_id = '${task.id}'`,
  )
    .split(",")
    .filter(Boolean)
    .map((id) => names.find((n) => ids[n] === id))
    .sort();
/** How many notifications about the task the account is told of, and its number of unread ones. */
async function told(token: string, task: Task): Promise<[number, number]> {
  const { data, unread } = await notifications(token);
  return [data.filter(({ taskId }) => taskId === task.id).length, unread];
}

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const inside = names.filter((n) => n !== "outsider" && n !== "stranger");
  const member = (project: string, n: Name, key: string) =>
    `('${project}', '${ws.own}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-hinweise-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Hin 1 ${run}'), ('${ws.other}', 'Hin 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inside.map((n) => `('${ws.own}', '${ids[n]}', ${role(n === "owner" ? "owner" : "member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("owner")}), ('${ws.other}', '${ids.reader}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'A'), ('${projects[1]}', '${ws.own}', 'B');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    member(projects[0], "author", "project_editor"),
    member(projects[1], "author", "project_editor"),
    member(projects[0], "reader", "project_viewer"),
    member(projects[0], "locked", "project_viewer"),
    member(projects[1], "elsewhere", "project_viewer"),
  ].join(",")};
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'G');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids.grouped}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id) VALUES
  ('${projects[0]}', '${ws.own}', 'project', '${group}', ${role("project_viewer")});
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ${names.map((n) => `('${ids[n]}', 'hin ${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', NULL, NULL)`).join(",")},
  ('${ids.reader}', 'hin eng', '${narrow.hash}', '${narrow.displayPrefix}', ARRAY['${ws.other}']::uuid[], ARRAY[]::uuid[]);
UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.locked}';`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${list(Object.values(ids))}));
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});
SELECT 'left ' || count(*) FROM app.notification WHERE account_id IN (${list(Object.values(ids))});`,
  );
  expect(out).toBe("left 0");
});

it("a mention notifies once, also when the call is repeated, and names the agent", async () => {
  const task = await create();
  const body = `${mention("reader")} und noch einmal ${mention("reader")}`;
  const key = randomUUID();
  const comment = await write(task, body, key);
  expect(await write(task, body, key)).toEqual(comment);

  const { data, unread } = await notifications(
    tokens.reader.token,
    "?fields=event,actor,workspaceId,projectId,taskId,taskTitle,commentId,readAt",
  );
  expect(unread).toBe(1);
  expect(data).toEqual([
    {
      event: "mention",
      actor: {
        type: "agent",
        tokenName: "hin author",
        account: { id: ids.author, name: "Konto author" },
      },
      workspaceId: ws.own,
      projectId: projects[0],
      taskId: task.id,
      taskTitle: "Erwähnt",
      commentId: comment.id,
      readAt: null,
    },
  ]);
});

it("only a new mention notifies when a comment changes", async () => {
  const task = await create();
  let comment = await write(task, `${mention("reader")} alt`);
  comment = await change(comment, `${mention("reader")} neu`);
  expect(notified(task)).toEqual(["reader"]);
  comment = await change(comment, `${mention("reader")} ${mention("grouped")}`);
  comment = await change(comment, "niemand");
  await change(comment, mention("reader"));
  expect(notified(task)).toEqual(["grouped", "reader"]);
  expect(await told(tokens.reader.token, task)).toEqual([1, 2]);
});

it("reaches whoever sees the task, on any way, and nobody else", async () => {
  const task = await create();
  // Also the account of the agent itself.
  await write(
    task,
    `${names.map(mention).join(" ")} [@x](qatlas-one:account/${randomUUID()})`,
  );
  expect(notified(task)).toEqual(["author", "grouped", "owner", "reader"]);
  const code = await create();
  await write(code, `\`${mention("reader")}\` @Konto reader`);
  expect(notified(code)).toEqual([]);

  const path = `/tasks/${task.id}/mentionable`;
  const people = async (query: string) =>
    ok<Page<{ id: string; name: string }>>(
      send("GET", `${path}${query}`, tokens.reader.token),
    );
  const first = await people("?limit=3");
  const rest = await people(`?limit=3&cursor=${first.nextCursor}`);
  expect([...first.data, ...rest.data]).toEqual(
    (["author", "grouped", "owner", "reader"] as const).map((n) => ({
      id: ids[n],
      name: `Konto ${n}`,
    })),
  );
  expect(rest.nextCursor).toBeNull();
  expect((await people("?name=GROUP")).data).toHaveLength(1);
  expect((await people("?name=%25")).data).toHaveLength(0);
  for (const n of ["elsewhere", "member", "outsider", "stranger"] as const) {
    await ok(send("GET", path, tokens[n].token), 404);
  }
});

it("marks as read, one or all up to the newest one seen", async () => {
  const task = await create();
  for (let i = 0; i < 3; i++) await write(task, mention("grouped"));
  const page = await notifications(tokens.grouped.token, "?limit=2");
  const next = await notifications(
    tokens.grouped.token,
    `?limit=1&cursor=${page.nextCursor}`,
  );
  const [newest, middle, oldest] = [...page.data, ...next.data];
  expect(new Set([newest!.id, middle!.id, oldest!.id]).size).toBe(3);
  const before = page.unread;

  await ok(
    send("PUT", `/notifications/${oldest!.id}/read`, tokens.grouped.token),
    204,
  );
  const { marked } = await ok<{ marked: number }>(
    send("POST", "/notifications/read", tokens.grouped.token, {
      upTo: middle!.id,
    }),
  );
  expect(marked).toBe(before - 2);
  const left = await notifications(tokens.grouped.token, "?unread=true");
  expect(left.unread).toBe(1);
  expect(left.data.map(({ id }) => id)).toEqual([newest!.id]);

  // For everybody else they do not exist.
  for (const n of ["reader", "member", "outsider", "stranger"] as const) {
    await ok(
      send("PUT", `/notifications/${newest!.id}/read`, tokens[n].token),
      404,
    );
    await ok(
      send("POST", "/notifications/read", tokens[n].token, {
        upTo: newest!.id,
      }),
      400,
    );
    const { data } = await notifications(tokens[n].token, "?limit=100");
    expect(data.map(({ id }) => id)).not.toContain(newest!.id);
  }
  await ok(send("POST", "/notifications/read", tokens.grouped.token, {}));
  expect((await notifications(tokens.grouped.token)).unread).toBe(0);
});

it("without access to the task a notification does not exist", async () => {
  await ok(send("POST", "/notifications/read", tokens.reader.token, {}));
  await ok(send("POST", "/notifications/read", tokens.elsewhere.token, {}));
  const task = await create();
  await write(task, mention("reader"));
  const other = await create(projects[1]);
  await write(other, mention("elsewhere"));
  const { data } = await notifications(tokens.reader.token);
  const { id } = data[0]!;

  // A token that does not reach the project hides it and cannot mark it.
  expect(await told(tokens.reader.token, task)).toEqual([1, 1]);
  expect(await told(narrow.token, task)).toEqual([0, 0]);
  await ok(send("PUT", `/notifications/${id}/read`, narrow.token), 404);
  expect(
    await ok(send("POST", "/notifications/read", narrow.token, {})),
  ).toEqual({ marked: 0 });

  // In the trash and back.
  const trashed = await ok<Task>(
    send("DELETE", `/tasks/${task.id}`, tokens.author.token, undefined, {
      "If-Match": `"${task.version}"`,
    }),
  );
  expect(await told(tokens.reader.token, task)).toEqual([0, 0]);
  await ok(
    send("POST", `/tasks/${task.id}/restore`, tokens.author.token, {
      version: trashed.version,
    }),
  );
  expect(await told(tokens.reader.token, task)).toEqual([1, 1]);

  // The end of the membership.
  expect(await told(tokens.elsewhere.token, other)).toEqual([1, 1]);
  psql(
    "postgres",
    `DELETE FROM app.project_member WHERE user_id = '${ids.elsewhere}'`,
  );
  expect(await told(tokens.elsewhere.token, other)).toEqual([0, 0]);
  await ok(send("POST", "/notifications/read", tokens.elsewhere.token, {}));
  expect(
    psql(
      "postgres",
      `SELECT read_at IS NULL FROM app.notification WHERE account_id = '${ids.elsewhere}'`,
    ),
  ).toBe("t");
});

it("an aborted transaction leaves nothing, a deleted comment takes its own along", async () => {
  const task = await create();
  // Fails with the last step of the operation, when the notification is there already.
  psqlSession(
    "postgres",
    `CREATE FUNCTION app.test_refuse_${run}() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'refused by test'; END $$;
CREATE TRIGGER test_refuse_${run} BEFORE INSERT ON app.change
  FOR EACH ROW WHEN (NEW.workspace_id = '${ws.own}') EXECUTE FUNCTION app.test_refuse_${run}();`,
  );
  try {
    await ok(
      send("POST", `/tasks/${task.id}/comments`, tokens.author.token, {
        body: mention("reader"),
      }),
      500,
    );
  } finally {
    psqlSession("postgres", `DROP FUNCTION app.test_refuse_${run}() CASCADE;`);
  }
  expect(notified(task)).toEqual([]);

  const comment = await write(task, mention("reader"));
  expect(notified(task)).toEqual(["reader"]);
  await ok(
    send("DELETE", `/comments/${comment.id}`, tokens.author.token, undefined, {
      "If-Match": `"${comment.version}"`,
    }),
  );
  expect(notified(task)).toEqual([]);
});

it("holds in the database as well", async () => {
  const task = await create();
  const comment = await write(task, mention("reader"));
  const as = (n: Name, sql: string) =>
    `BEGIN; SELECT set_config('buketz.acting_account', '${ids[n]}', true); ${sql} COMMIT;\n`;
  const notify = (id: string, n: Name) =>
    `SELECT app.notify_mentions('${id}', ARRAY['${ids[n]}']::uuid[]);`;
  const own = randomUUID();
  const count = `SELECT 'sees ' || count(*) FROM app.notification WHERE task_id = '${task.id}';`;
  const out = psqlSession(
    "buketz_app",
    as("stranger", count) +
      as("outsider", count) +
      as("author", count) +
      as("reader", count) +
      // Neither a foreign comment nor one of the own agent.
      as("owner", notify(comment.id, "grouped")) +
      as("author", notify(comment.id, "grouped")) +
      // Written in person: the account itself needs no notification.
      as(
        "author",
        `INSERT INTO app.task_comment (id, task_id, workspace_id, body) VALUES ('${own}', '${task.id}', '${ws.own}', 'x');
         ${notify(own, "author")} ${notify(own, "member")}`,
      ) +
      as(
        "author",
        `INSERT INTO app.notification (account_id, event, task_id, comment_id) VALUES ('${ids.grouped}', 'mention', '${task.id}', '${own}');`,
      ) +
      as("reader", `UPDATE app.notification SET account_id = '${ids.owner}';`) +
      as(
        "reader",
        `WITH d AS (DELETE FROM app.notification RETURNING 1) SELECT 'deleted ' || count(*) FROM d;`,
      ),
  );
  expect(out.match(/sees \d/g)).toEqual([
    "sees 0",
    "sees 0",
    "sees 0",
    "sees 1",
  ]);
  expect(out.match(/permission denied/g)).toHaveLength(2);
  expect(out).toContain("deleted 0");
  expect(notified(task)).toEqual(["reader"]);
});

it("much deleted in a short time is told to the owners alone, and only in person", async () => {
  const tasks = Array.from({ length: 100 }, () => randomUUID());
  const as = (n: Name, sql: string, token = "") =>
    `BEGIN; SELECT set_config('buketz.acting_account', '${ids[n]}', true), set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${sql}
COMMIT;\n`;
  const made = psqlSession(
    "postgres",
    `BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT t.id, '${ws.own}', 'Geheimes', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1)
    FROM unnest('{${tasks.join(",")}}'::uuid[]) t (id);
INSERT INTO app.task_project (task_id, project_id, workspace_id)
  SELECT t.id, '${projects[0]}', '${ws.own}' FROM unnest('{${tasks.join(",")}}'::uuid[]) t (id);
COMMIT;`,
  );
  expect(made).not.toContain("ERROR");
  const told = () =>
    psql(
      "postgres",
      `SELECT string_agg(account_id::text, ',') FROM app.notification WHERE event = 'mass_action' AND workspace_id = '${ws.own}'`,
    );
  const discard = (some: string[]) =>
    expect(
      psqlSession(
        "buketz_app",
        as(
          "author",
          `UPDATE app.task SET deleted_at = clock_timestamp() WHERE id IN (${list(some)});`,
        ),
      ),
    ).not.toContain("ERROR");
  discard(tasks.slice(0, 60));
  discard(tasks.slice(60));
  expect(await waitFor(async () => told(), Boolean, 60_000, 200)).toBe(
    ids.owner,
  );

  const count = (which: string) =>
    `SELECT '${which} ' || count(*) FROM app.notification WHERE event = 'mass_action';`;
  const agent = psql(
    "postgres",
    `SELECT id FROM app.api_token WHERE token_hash = '${tokens.owner.hash}'`,
  );
  const out = psqlSession(
    "buketz_app",
    names
      .filter((n) => n !== "owner")
      .map((n) => as(n, count("other")))
      .join("") +
      as("owner", count("agent"), agent) +
      as("owner", count("owner")) +
      as(
        "owner",
        `WITH read AS (UPDATE app.notification SET read_at = now() WHERE event = 'mass_action' RETURNING 1)
SELECT 'read ' || count(*) FROM read;`,
      ),
  );
  expect(out.split("\n")).toEqual([
    ...Array(names.length - 1).fill("other 0"),
    ...["agent 0", "owner 1", "read 1"],
  ]);
  for (const n of ["owner", "author", "outsider"] as const) {
    const { data } = await notifications(tokens[n].token, "?fields=event");
    expect(JSON.stringify(data), n).not.toContain("mass_action");
  }
});

it("the worker removes them after 90 days, read or not", async () => {
  const task = await create();
  await write(task, `${mention("reader")} ${mention("grouped")}`);
  psql(
    "postgres",
    `UPDATE app.notification SET created_at = now() - interval '91 days' WHERE task_id = '${task.id}' AND account_id = '${ids.reader}'`,
  );
  // What the job runs. Without an account the policies reach nothing else.
  psql("buketz_app", "DELETE FROM app.notification");
  expect(notified(task)).toEqual(["grouped"]);
});
