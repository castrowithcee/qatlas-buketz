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
import { mentionDirective } from "@/lib/notifications/rules";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Mentions on pages and in descriptions, through the API. A mention counts a minute after the last
// change: settle() makes the changes older and the job due instead of waiting for that. Accounts,
// sessions and places are created and removed with SQL. An account alone acts in person with its
// session, bot() stands for its agent.
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // manages projects a and b
  "ben", // edits project a
  "carl", // reads project a, without the history
  "dora", // edits project b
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
const narrow = createApiTokenValue(); // of anna, for project a only
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const bot = (n: Name): Who => ({ token: tokens[n].token });
const ws = { own: randomUUID(), other: randomUUID() };
const projects = { a: randomUUID(), b: randomUUID(), foreign: randomUUID() };
const teamspace = randomUUID();
let pageType: string;
const list = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(",");
const accounts = list(Object.values(ids));
const sql = (text: string) => psql("postgres", text);
const mention = (n: Name) =>
  mentionDirective({ id: ids[n], name: `Konto ${n}` });

type Task = { id: string; version: number; descriptionRevision: number };
type Page = { id: string; version: number; revision: number };
type Notification = {
  id: string;
  event: string;
  count: number;
  actor: {
    type: string;
    tokenName: string | null;
    account: { id: string } | null;
  } | null;
  projectId: string | null;
  teamspaceId: string | null;
  taskId: string | null;
  pageId: string | null;
  pageTitle: string | null;
  commentId: string | null;
  blockId: string | null;
  createdAt: string | null;
};

const send = (
  method: string,
  path: string,
  who: Who,
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...(typeof who === "string"
        ? { Cookie: cookies[who], Origin: origin }
        : { Authorization: `Bearer ${who.token}` }),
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

const createPage = (
  content = "eins",
  who: Who = "anna",
  place = `projects/${projects.a}`,
) =>
  ok<Page>(
    send("POST", `/${place}/pages`, who, {
      title: "Plan",
      type: pageType,
      content,
    }),
    201,
  );
/** Replaces the content, whatever gets lost, and goes on from there. */
async function writePage(who: Who, page: Page, content: string) {
  const put = (more: object = {}) =>
    send("PUT", `/pages/${page.id}/content`, who, {
      content,
      revision: page.revision,
      ...more,
    });
  let answer = await put();
  if (answer.status === 409) {
    const { error } = (await answer.json()) as {
      error: { code: string; losses: object[] };
    };
    expect(error.code).toBe("content_would_be_lost");
    answer = await put({ allow_loss: error.losses });
  }
  const { revision } = await ok<{ revision: number }>(Promise.resolve(answer));
  page.revision = revision;
}
const blocksOf = async (page: Page) =>
  (
    await ok<{ content: { type: string; attrs: { id: string } }[] }>(
      send("GET", `/pages/${page.id}/content?format=json`, "anna"),
    )
  ).content;
const createTask = (description: string, who: Who = "anna") =>
  ok<Task>(
    send("POST", `/projects/${projects.a}/tasks`, who, {
      title: "Dach",
      description,
    }),
    201,
  );
/** Changes the description and leaves the version, as an editor does. */
async function writeTask(who: Who, task: Task, description: string) {
  task.descriptionRevision = (
    await ok<Task>(
      send("PATCH", `/tasks/${task.id}`, who, {
        description,
        descriptionRevision: task.descriptionRevision,
      }),
    )
  ).descriptionRevision;
}

const JOB = "notifications.mentions";
const jobOf = ({ id }: { id: string }) => `type = '${JOB}' AND key = '${id}'`;
const jobs = (object: { id: string }, status: string) =>
  sql(
    `SELECT count(*) FROM app.job WHERE ${jobOf(object)} AND status IN (${status})`,
  );
/** Lets the worker do the job now that waits for a pause. */
async function runJob(object: { id: string }, isDone: () => boolean) {
  sql(
    `UPDATE app.job SET run_at = now() WHERE ${jobOf(object)} AND status = 'queued'`,
  );
  expect(await waitFor(async () => isDone(), Boolean, 60_000, 100)).toBe(true);
}
/** As if nobody had written for a minute. */
async function settle(...objects: { id: string }[]) {
  for (const object of objects) {
    // Without triggers, for which this would be a change.
    const aged = psqlSession(
      "postgres",
      `SET session_replication_role = replica;
UPDATE app.page_change SET created_at = created_at - interval '1 minute' WHERE page_id = '${object.id}';
UPDATE app.task_description_change SET created_at = created_at - interval '1 minute' WHERE task_id = '${object.id}';
UPDATE app.task SET created_at = created_at - interval '1 minute' WHERE id = '${object.id}';`,
    );
    expect(aged).not.toContain("ERROR");
    await runJob(object, () => jobs(object, "'queued', 'running'") === "0");
  }
}
/** Who is told of mentions, by whom, the first one first. */
const told = ({ id }: { id: string }) =>
  sql(
    `SELECT concat_ws(' ', account_id, actor_id, CASE WHEN actor_token_id IS NOT NULL THEN 'agent' END)
       FROM app.notification WHERE COALESCE(task_id, page_id) = '${id}' AND event = 'mention'
      ORDER BY created_at, account_id`,
  )
    .split("\n")
    .filter(Boolean)
    .map((line) =>
      line.replace(
        /[0-9a-f-]{36}/g,
        (account) => names.find((n) => ids[n] === account) ?? account,
      ),
    );
const notifications = async (who: Who, { id }: { id: string }) =>
  (
    await ok<{ data: Notification[] }>(
      send(
        "GET",
        "/notifications?limit=100&fields=id,event,count,actor,projectId,teamspaceId,taskId,pageId,pageTitle,commentId,blockId,createdAt",
        who,
      ),
    )
  ).data.filter(({ taskId, pageId }) => (taskId ?? pageId) === id);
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
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-erwaehnt-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Erwähnt 1 ${run}'), ('${ws.other}', 'Erwähnt 2 ${run}');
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
    at(projects.a, "carl", "viewer"),
    at(projects.b, "dora", "editor"),
    at(projects.foreign, "outsider", "manager"),
    at(teamspace, "anna", "manager", "teamspace"),
    at(teamspace, "ben", "viewer", "teamspace"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ${names.map((n) => `('${ids[n]}', 'Bot ${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', NULL, NULL)`).join(",")},
  ('${ids.anna}', 'eng', '${narrow.hash}', '${narrow.displayPrefix}', ARRAY[]::uuid[], ARRAY['${projects.a}']::uuid[]);`,
  );
  expect(out).not.toContain("ERROR");
  pageType = sql(
    `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1`,
  );
});

const LIMITS = `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND (split_part(key, '|', 1) IN (${accounts})
  OR split_part(key, '|', 1) IN (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts})))`;
beforeEach(() => {
  sql(LIMITS);
});

afterAll(() => {
  const objects = ["page", "task"]
    .map(
      (kind) =>
        `SELECT id::text FROM app.${kind} WHERE workspace_id = '${ws.own}'`,
    )
    .join(" UNION ALL ");
  const out = psqlSession(
    "postgres",
    `${LIMITS};
DELETE FROM app.job WHERE key IN (${objects});
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${accounts});
SELECT 'left ' || (SELECT count(*) FROM app.notification WHERE account_id IN (${accounts}));`,
  );
  expect(out).toBe("left 0");
});

describe("a mention on a page", () => {
  it("tells once who wrote it and where, whatever happens to the text later", async () => {
    const page = await createPage();
    await writePage("anna", page, `eins\n\nFür ${mention("ben")}`);
    // Nothing before the pause.
    expect(jobs(page, "'queued'")).toBe("1");
    expect(told(page)).toEqual([]);
    await settle(page);
    expect(told(page)).toEqual(["ben anna"]);
    const [entry, ...more] = await notifications("ben", page);
    expect(more).toEqual([]);
    expect(entry).toMatchObject({
      event: "mention",
      count: 1,
      actor: { type: "account", account: { id: ids.anna } },
      projectId: projects.a,
      pageTitle: "Plan",
      taskId: null,
      commentId: null,
      blockId: (await blocksOf(page))[1]!.attrs.id,
    });

    // The job again, as after a lost connection.
    sql(
      `INSERT INTO app.job (type, key, payload) VALUES ('${JOB}', '${page.id}', '{"pageId": "${page.id}", "taskId": null}')`,
    );
    await settle(page);
    // Written on, moved and written anew.
    await writePage("ben", page, `Für ${mention("ben")}, bitte\n\neins`);
    await settle(page);
    await writePage("anna", page, "eins");
    await writePage("anna", page, `zwei\n\n- ${mention("ben")}`);
    await settle(page);
    expect(told(page)).toEqual(["ben anna"]);
    // One more in another part is new.
    await writePage(
      "anna",
      page,
      `zwei\n\n- ${mention("ben")}\n\nund ${mention("ben")}`,
    );
    await settle(page);
    expect(told(page)).toEqual(["ben anna", "ben anna"]);
    // Gone for longer than a pause, it is new again.
    await writePage("anna", page, "zwei");
    await settle(page);
    await writePage("anna", page, mention("ben"));
    await settle(page);
    expect(told(page)).toHaveLength(3);
  });

  it("tells nobody when it is taken back before the pause", async () => {
    const page = await createPage();
    await writePage("anna", page, mention("ben"));
    // The job comes early, as when somebody writes without a pause: it waits on.
    await runJob(
      page,
      () =>
        jobs(page, "'running'") === "0" &&
        sql(
          `SELECT count(*) FROM app.job WHERE ${jobOf(page)} AND status = 'queued' AND run_at > now()`,
        ) === "1",
    );
    expect(told(page)).toEqual([]);
    await writePage("anna", page, "doch nicht");
    await settle(page);
    expect(told(page)).toEqual([]);
  });

  it("names who added it, not who wrote last", async () => {
    const page = await createPage("eins\n\nzwei");
    await writePage("anna", page, `eins ${mention("carl")}\n\nzwei`);
    await writePage(
      bot("ben"),
      page,
      `eins ${mention("carl")}\n\nzwei ${mention("carl")}`,
    );
    await writePage(
      "ben",
      page,
      `neu\n\neins ${mention("carl")}\n\nzwei ${mention("carl")}`,
    );
    await settle(page);
    expect(told(page).toSorted()).toEqual(["carl anna", "carl ben agent"]);
    // Whoever does not see the history learns neither person nor time.
    for (const entry of await notifications("carl", page)) {
      expect(entry).toMatchObject({ actor: null, createdAt: null });
    }
  });

  it("tells nobody of themselves, but of their agent", async () => {
    const page = await createPage(mention("anna"));
    await settle(page);
    expect(told(page)).toEqual([]);
    await writePage(bot("anna"), page, `${mention("anna")} ${mention("anna")}`);
    await settle(page);
    expect(told(page)).toEqual(["anna anna agent"]);
    expect((await notifications("anna", page))[0]!.actor).toMatchObject({
      type: "agent",
      tokenName: "Bot anna",
    });
  });

  it("stands beside what watching tells", async () => {
    const page = await createPage();
    await ok(
      send("PUT", `/pages/${page.id}/watch`, "ben", { state: "watching" }),
    );
    await ok(
      send("PATCH", `/pages/${page.id}`, "anna", {
        version: page.version,
        title: "Plan 2",
      }),
    );
    await writePage("anna", page, mention("ben"));
    await settle(page);
    const events = async () =>
      (await notifications("ben", page)).map(({ event }) => event).toSorted();
    expect(
      await waitFor(events, ({ length }) => length > 1, 60_000, 200),
    ).toEqual(["mention", "page_change"]);
  });

  it("works in a teamspace", async () => {
    const page = await createPage(
      mention("ben"),
      "anna",
      `teamspaces/${teamspace}`,
    );
    await settle(page);
    expect(told(page)).toEqual(["ben anna"]);
    expect((await notifications("ben", page))[0]).toMatchObject({
      projectId: null,
      teamspaceId: teamspace,
    });
  });
});

describe("a mention in a description", () => {
  it("tells of the text a task comes with, and later only of what is new", async () => {
    const task = await createTask(`Bitte ${mention("ben")}`);
    expect(told(task)).toEqual([]);
    await settle(task);
    expect(told(task)).toEqual(["ben anna"]);
    expect((await notifications("ben", task))[0]).toMatchObject({
      event: "mention",
      taskId: task.id,
      projectId: projects.a,
      pageId: null,
      commentId: null,
      blockId: null,
    });
    await writeTask("ben", task, `${mention("ben")} und ${mention("anna")}`);
    await writeTask(
      "anna",
      task,
      `So: ${mention("ben")} und ${mention("anna")}`,
    );
    await settle(task);
    expect(told(task)).toEqual(["ben anna", "anna ben"]);
  });

  it("is no mention in the notation of comments or as code", async () => {
    const task = await createTask(
      `[@Ben](buketz:account/${ids.ben}) \`${mention("ben")}\``,
    );
    await settle(task);
    expect(told(task)).toEqual([]);
  });

  it("counts a change with the version of the task as well", async () => {
    const task = await createTask("ohne");
    await ok(
      send("PATCH", `/tasks/${task.id}`, bot("ben"), {
        version: task.version,
        description: `mit ${mention("anna")}`,
      }),
    );
    await settle(task);
    expect(told(task)).toEqual(["anna ben agent"]);
  });
});

describe("what was there before", () => {
  it("tells nobody when it is changed for the first time", async () => {
    const page = await createPage(mention("ben"));
    const task = await createTask(mention("ben"));
    // As the migration finds them.
    sql(
      `DELETE FROM app.mention_count WHERE page_id = '${page.id}' OR task_id = '${task.id}'`,
    );
    sql(`DELETE FROM app.job WHERE ${jobOf(page)} OR ${jobOf(task)}`);
    await writePage("anna", page, `${mention("ben")} weiter`);
    await writeTask("anna", task, `${mention("ben")} weiter`);
    await settle(page, task);
    expect(told(page)).toEqual([]);
    expect(told(task)).toEqual([]);
    await writePage(
      "anna",
      page,
      `${mention("ben")} weiter ${mention("carl")}`,
    );
    await writeTask(
      "anna",
      task,
      `${mention("ben")} weiter ${mention("carl")}`,
    );
    await settle(page, task);
    expect(told(page)).toEqual(["carl anna"]);
    expect(told(task)).toEqual(["carl anna"]);
  });

  it("tells nobody of an import", async () => {
    const source = await createPage(mention("ben"));
    const page = await createPage("");
    const task = randomUUID();
    // What an import does, in its transaction.
    const out = psqlSession(
      "buketz_app",
      inPerson(
        "anna",
        `SELECT set_config('buketz.webhooks', 'off', true) \\g /dev/null
UPDATE app.page_head SET revision = 1 WHERE page_id = '${page.id}';
INSERT INTO app.page_change (page_id, workspace_id, revision, yjs_update, blocks, created_by)
  SELECT '${page.id}', workspace_id, 1, yjs_update, blocks, created_by
    FROM app.page_change WHERE page_id = '${source.id}' AND revision = 1;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${projects.a}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, description, status_id, created_by)
  SELECT '${task}', '${ws.own}', 'Übernommen', '${mention("ben")}', id, '${ids.anna}'
    FROM app.task_status WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1;`,
      ),
    );
    expect(out).not.toContain("ERROR");
    page.revision = 1;
    const taken = { id: task, version: 1, descriptionRevision: 0 };
    expect(jobs(page, "'queued'")).toBe("0");
    expect(jobs(taken, "'queued'")).toBe("0");
    await writePage("ben", page, `${mention("ben")} ${mention("anna")}`);
    await writeTask("ben", taken, `${mention("ben")} ${mention("anna")}`);
    await settle(page, taken);
    expect(told(page)).toEqual(["anna ben"]);
    expect(told(taken)).toEqual(["anna ben"]);
  });

  it("tells nobody again when a version is restored", async () => {
    type Versions = { data: { number: number; description?: string }[] };
    const page = await createPage();
    // The step of an agent is a version of its own.
    await writePage(bot("anna"), page, `alt ${mention("ben")}`);
    const { data } = await ok<Versions>(
      send("GET", `/pages/${page.id}/versions?fields=number&limit=100`, "anna"),
    );
    const number = Math.max(...data.map((it) => it.number));
    await writePage(bot("anna"), page, "neu");
    await settle(page);
    expect(told(page)).toEqual([]);
    page.revision = (
      await ok<{ revision: number }>(
        send(
          "POST",
          `/pages/${page.id}/versions/${number}/restore`,
          "anna",
          {},
          { "If-Match": `"${page.revision}"` },
        ),
      )
    ).revision;
    expect(JSON.stringify(await blocksOf(page))).toContain(ids.ben);
    await settle(page);
    expect(told(page)).toEqual([]);

    const task = await createTask(mention("ben"));
    await settle(task);
    const changed = await ok<Task>(
      send("PATCH", `/tasks/${task.id}`, bot("anna"), {
        version: task.version,
        description: "neu",
      }),
    );
    await settle(task);
    const restored = await ok<Task & { description: string }>(
      send("POST", `/tasks/${task.id}/versions/1/restore`, "anna", {
        version: changed.version,
      }),
    );
    expect(restored.description).toBe(mention("ben"));
    await settle(task);
    expect(told(task)).toEqual(["ben anna"]);

    // Both go on from there.
    await writePage("anna", page, `alt ${mention("ben")} ${mention("ben")}`);
    await writeTask("anna", restored, `${mention("ben")} ${mention("ben")}`);
    await settle(page, task);
    expect(told(page)).toEqual(["ben anna"]);
    expect(told(task)).toEqual(["ben anna", "ben anna"]);
  });

  it("waits in the trash", async () => {
    const page = await createPage(mention("ben"));
    const { version } = await ok<Page>(
      send("DELETE", `/pages/${page.id}`, "anna", undefined, {
        "If-Match": `"${page.version}"`,
      }),
    );
    await settle(page);
    expect(told(page)).toEqual([]);
    await ok(send("POST", `/pages/${page.id}/restore`, "anna", { version }));
    await settle(page);
    expect(told(page)).toEqual(["ben anna"]);
  });
});

describe("access", () => {
  const people = async (who: Who, path: string, query = "") =>
    (
      await ok<{ data: { id: string }[]; nextCursor: string | null }>(
        send("GET", `${path}/mentionable${query}`, who),
      )
    ).data.map(({ id }) => names.find((n) => ids[n] === id));

  it("offers whoever has access to a place that the writer sees", async () => {
    const page = await createPage();
    const own = await createPage("x", "anna", `teamspaces/${teamspace}`);
    const task = await createTask("x");
    const path = `/pages/${page.id}`;
    expect(await people("ben", path)).toEqual(["anna", "ben", "carl"]);
    expect(await people("carl", path, "?name=KONTO%20B")).toEqual(["ben"]);
    expect(await people("ben", `/pages/${own.id}`)).toEqual(["anna", "ben"]);
    const first = await ok<{ data: unknown[]; nextCursor: string }>(
      send("GET", `${path}/mentionable?limit=2`, "ben"),
    );
    expect(first.data).toEqual([
      { id: ids.anna, name: "Konto anna" },
      { id: ids.ben, name: "Konto ben" },
    ]);
    expect(
      await people("ben", path, `?limit=2&cursor=${first.nextCursor}`),
    ).toEqual(["carl"]);
    for (const who of ["member", "outsider", "stranger"] as const) {
      for (const at of [path, `/pages/${own.id}`, `/tasks/${task.id}`]) {
        await ok(send("GET", `${at}/mentionable`, who), 404);
        await ok(send("GET", `${at}/mentionable`, bot(who)), 404);
      }
    }
    // Who may not write there cannot mention anybody either.
    for (const who of ["member", "outsider", "stranger"] as const) {
      await ok(
        send("PUT", `${path}/content`, who, { content: "x", revision: 1 }),
        404,
      );
    }
    sql(`DELETE FROM app.job WHERE ${jobOf(page)} OR ${jobOf(own)}`);
  });

  it("tells nobody without it, and the writer does not learn that", async () => {
    // Also in project b, which ben does not see.
    const task = await createTask("x");
    await ok(
      send("PUT", `/tasks/${task.id}/projects/${projects.b}`, "anna", {
        version: task.version,
      }),
    );
    const all = names.map(mention).join(" ");
    await writeTask("ben", task, all);
    await settle(task);
    expect(told(task).toSorted()).toEqual(["anna ben", "carl ben"]);
    // The token of anna only includes project a.
    await writeTask({ token: narrow.token }, task, `${all} ${mention("dora")}`);
    await settle(task);
    expect(told(task)).toHaveLength(2);
    await writeTask(
      "anna",
      task,
      `${all} ${mention("dora")} ${mention("dora")} ${mention("member")}`,
    );
    await settle(task);
    expect(told(task).toSorted()).toEqual([
      "anna ben",
      "carl ben",
      "dora anna",
    ]);
    for (const who of ["member", "outsider", "stranger"] as const) {
      expect(await notifications(who, task)).toEqual([]);
    }

    // A page takes no object that its writer does not see, whether it exists or not.
    const page = await createPage();
    const refused = async (account: string) => {
      const { error } = await ok<{ error: { message: string } }>(
        send("PUT", `/pages/${page.id}/content`, "ben", {
          content: `:mention[x]{account="${account}"}`,
          revision: page.revision,
        }),
        400,
      );
      return error.message.replace(account, "");
    };
    const unknown = await refused(randomUUID());
    for (const n of ["dora", "member", "outsider", "stranger"] as const) {
      expect(await refused(ids[n])).toBe(unknown);
    }
  });

  it("is what it is when the worker tells", async () => {
    const page = await createPage(mention("carl"));
    const task = await createTask(mention("carl"));
    const membership = `place_id = '${projects.a}' AND user_id = '${ids.carl}'`;
    const role = sql(
      `SELECT role_id FROM app.place_member WHERE ${membership}`,
    );
    const come = () =>
      sql(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
        VALUES ('${projects.a}', '${ws.own}', 'project', '${ids.carl}', '${role}') ON CONFLICT DO NOTHING`);
    onTestFinished(() => void come());
    sql(`DELETE FROM app.place_member WHERE ${membership}`);
    await settle(page, task);
    expect(told(page)).toEqual([]);
    expect(told(task)).toEqual([]);
    come();
    // It was counted, so it is not told later either.
    await writePage("anna", page, `${mention("carl")} weiter`);
    await settle(page);
    expect(told(page)).toEqual([]);

    await writePage("anna", page, `${mention("carl")} ${mention("carl")}`);
    await settle(page);
    expect(await notifications("carl", page)).toHaveLength(1);
    sql(`DELETE FROM app.place_member WHERE ${membership}`);
    expect(await notifications("carl", page)).toEqual([]);
  });

  it("holds in the database as well", async () => {
    const page = await createPage(mention("ben"));
    const tell = `SELECT app.tell_mentions(NULL, '${page.id}', 0, 1, '{}', '[{"account": "${ids.ben}", "block": null, "revision": 1}]');`;
    const out = psqlSession(
      "buketz_app",
      (["anna", "ben", "member", "outsider", "stranger"] as const)
        .map(
          (n) =>
            inPerson(n, tell) +
            inPerson(
              n,
              `SELECT 'reads ' || count(*) FROM app.uncounted_mentions(NULL, '${page.id}');`,
            ) +
            inPerson(n, "SELECT count(*) FROM app.mention_count;") +
            inPerson(
              n,
              `SELECT app.may_mention('${ids.anna}', NULL, '${ids.ben}', NULL, '${page.id}');`,
            ) +
            inPerson(n, `SELECT app.queue_mentions(NULL, '${page.id}');`),
        )
        .join(""),
    );
    expect(out.match(/only the worker/g)).toHaveLength(5);
    expect(out.match(/reads \d/g)).toEqual(Array(5).fill("reads 0"));
    expect(out.match(/permission denied for table/g)).toHaveLength(5);
    expect(out.match(/permission denied for function/g)).toHaveLength(10);
    expect(told(page)).toEqual([]);
    await settle(page);
    expect(told(page)).toEqual(["ben anna"]);
  });
});
