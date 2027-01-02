import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Automation, AutomationRun } from "@/lib/automations";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  compose,
  killWorker,
  psql,
  psqlConnection,
  psqlSession,
  startWorker,
  waitFor,
} from "./stack";

// Rules of a project, from the change of a task or a date to what they do, through the API and the
// worker. Everything is created and removed with SQL. Dates lie in 2090 and the test gives the moment
// itself, so the worker of the stack, which looks with the real time, leaves them alone.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages a and target, reads team, owns a project of its own
  "editor", // edits a, manages b: a member of a without project.manage there
  "boss", // owner of the workspace, manages all of its team projects
  "foreign", // in no workspace
  "elsewhere", // manages a project of another workspace
] as const;
type Name = (typeof names)[number];
type Who = Name | "managerToken" | "editorToken";
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = {
  managerToken: { id: randomUUID(), ...createApiTokenValue() },
  editorToken: { id: randomUUID(), ...createApiTokenValue() },
};
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const projects = {
  a: randomUUID(),
  b: randomUUID(),
  target: randomUUID(), // where rules create tasks
  team: randomUUID(), // manager only reads
  hidden: randomUUID(), // manager is not a member
  foreign: randomUUID(),
  own: randomUUID(),
};
const field = randomUUID();
const list = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(",");
const accounts = list(Object.values(ids));
const workspaces = list(Object.values(ws));
const sql = (text: string) => psql("postgres", text);
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
let done = "";
let open = "";

const send = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  who: Who,
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...(who === "managerToken" || who === "editorToken"
        ? { Authorization: `Bearer ${tokens[who].token}` }
        : { Cookie: cookies[who], Origin: new URL(baseUrl).origin }),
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
  return body.error as { field?: string };
}

const rules = (project: string = projects.a) =>
  `/projects/${project}/automations`;
const rule = (of: Automation) => `${rules(of.projectId)}/${of.id}`;
const addRule = async (
  trigger: object,
  action: object,
  project: string = projects.a,
  who: Who = "manager",
) =>
  ok<Automation>(
    await send("POST", rules(project), who, { trigger, action }),
    201,
  );
const readRule = async (of: Automation, who: Who = "manager") =>
  ok<Automation>(await send("GET", rule(of), who));
const change = async (of: Automation, body: object, who: Who = "manager") =>
  send("PATCH", rule(of), who, {
    version: (await readRule(of, who)).version,
    ...body,
  });
const runs = async (of: Automation, who: Who = "manager") =>
  (
    await ok<{ data: AutomationRun[] }>(
      await send(
        "GET",
        `${rule(of)}/runs?limit=100&fields=id,status,reason,object,happenedAt,finishedAt`,
        who,
      ),
    )
  ).data;
/** The log once it has this many entries and none of them waits. */
async function finished(of: Automation, count = 1, who: Who = "manager") {
  const log = await waitFor(
    () => runs(of, who),
    (all) =>
      all.length >= count && all.every(({ status }) => status !== "waiting"),
    60_000,
    200,
  );
  expect(log).toHaveLength(count);
  return log;
}
const paused = async (of: Automation, who: Who = "boss") => {
  const seen = await waitFor(
    () => readRule(of, who),
    ({ active }) => !active,
    60_000,
    200,
  );
  expect(seen.active).toBe(false);
  return seen.pauseReason;
};

type Task = {
  id: string;
  version: number;
  priority: string;
  status: string;
  customFields: Record<string, unknown>;
};
const addTask = async (
  title: string,
  made: object = {},
  project: string = projects.a,
  who: Who = "boss",
) =>
  ok<Task>(
    await send("POST", `/projects/${project}/tasks`, who, { title, ...made }),
    201,
  );
const readTask = async (id: string, who: Who = "boss") =>
  ok<Task>(
    await send(
      "GET",
      `/tasks/${id}?fields=id,version,priority,status,customFields`,
      who,
    ),
  );
const changeTask = async (id: string, body: object, who: Who = "boss") =>
  ok<Task>(
    await send("PATCH", `/tasks/${id}`, who, {
      version: (await readTask(id, who)).version,
      ...body,
    }),
  );
type Entry = {
  field: string;
  actor: { account: { id: string } | null };
  automation: { id: string | null; projectId: string | null } | null;
};
const history = async (task: string, of: string, who: Who = "manager") =>
  (
    await ok<{ data: Entry[] }>(
      await send("GET", `/tasks/${task}/history?limit=100`, who),
    )
  ).data.filter((entry) => entry.field === of);
const tasksNamed = (title: string) =>
  Number(
    sql(
      `SELECT count(*) FROM app.task WHERE workspace_id = '${ws.own}' AND title = '${title}'`,
    ),
  );

/** A task of a with a date, written directly so that no change sets anything off. */
function datedTask(
  title: string,
  dates: { day?: string; at?: string; status?: string },
  column: "planned" | "deadline" = "deadline",
) {
  const id = randomUUID();
  const out = psqlSession(
    "postgres",
    `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${projects.a}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, status_id, ${column}_date, ${column}_at, ${column}_time_zone)
  VALUES ('${id}', '${ws.own}', '${title}', '${dates.status ?? open}',
    ${dates.day ? `'${dates.day}'` : "NULL"},
    ${dates.at ? `'${dates.at}', 'Europe/Berlin'` : "NULL, NULL"});
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
  return id;
}
const raise = (moment: string) =>
  sql(`SELECT app.raise_due_automations('${moment}')`);
const zone = (n: Name, name: string) =>
  sql(
    `INSERT INTO app.account_time_zone (account_id, time_zone, chosen) VALUES ('${ids[n]}', '${name}', true)
     ON CONFLICT (account_id) DO UPDATE SET time_zone = excluded.time_zone`,
  );

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const session = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(session)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids[n]}')`;
  });
  const member = (project: string, n: Name, key: string, inWs = ws.own) =>
    `('${project}', '${inWs}', 'project', '${ids[n]}', ${role(`project_${key}`)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-rules-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Regeln ${run}'), ('${ws.other}', 'Regeln fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.manager}', ${role("member")}), ('${ws.own}', '${ids.editor}', ${role("member")}),
  ('${ws.own}', '${ids.boss}', ${role("owner")}), ('${ws.other}', '${ids.elsewhere}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects.a}', '${ws.own}', 'A'), ('${projects.b}', '${ws.own}', 'B'),
  ('${projects.target}', '${ws.own}', 'Ziel'), ('${projects.team}', '${ws.own}', 'Team'),
  ('${projects.hidden}', '${ws.own}', 'Verborgen'), ('${projects.foreign}', '${ws.other}', 'Fremd');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    member(projects.a, "manager", "manager"),
    member(projects.a, "boss", "manager"),
    member(projects.a, "editor", "editor"),
    member(projects.b, "boss", "manager"),
    member(projects.b, "editor", "manager"),
    member(projects.target, "manager", "manager"),
    member(projects.target, "boss", "manager"),
    member(projects.team, "manager", "viewer"),
    member(projects.team, "boss", "manager"),
    member(projects.hidden, "boss", "manager"),
    member(projects.foreign, "elsewhere", "manager", ws.other),
  ].join(",")};
BEGIN;
SELECT set_config('buketz.acting_account', '${ids.manager}', true);
SELECT app.create_own_project('${ws.own}', '${projects.own}', 'Eigenes');
COMMIT;
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Zahl ${run}', 'number');
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${tokens.managerToken.id}', '${ids.manager}', 'Verwalter ${run}', '${tokens.managerToken.hash}', '${tokens.managerToken.displayPrefix}'),
  ('${tokens.editorToken.id}', '${ids.editor}', 'Bearbeiter ${run}', '${tokens.editorToken.hash}', '${tokens.editorToken.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
  const status = (category: string) =>
    sql(
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = '${category}' ORDER BY position LIMIT 1`,
    );
  open = status("open");
  done = status("done");
});

const bindField = () =>
  sql(
    `INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position)
     VALUES ('${ws.own}', '${projects.a}', '${field}', 'task', 1) ON CONFLICT DO NOTHING`,
  );

// Every test starts without rules.
afterEach(() => {
  sql(`DELETE FROM app.automation WHERE workspace_id IN (${workspaces})`);
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (${accounts}, '${tokens.managerToken.id}', '${tokens.editorToken.id}');
DELETE FROM app.job WHERE type = 'webhooks.deliver'
   AND payload ->> 'webhookId' IN (SELECT id::text FROM app.webhook WHERE workspace_id IN (${workspaces}));
DELETE FROM app.workspace WHERE id IN (${workspaces});
DELETE FROM app.auth_user WHERE id IN (${accounts});`,
  );
  expect(out).not.toContain("ERROR");
});

const HIGH = { type: "set_field", field: "priority", value: "high" };
const CREATED = { type: "task.created" };
const NOTIFY = { type: "notify", accountId: null };

describe("managing", () => {
  it("is for managers, and a token without the right only reads", async () => {
    const own = await addRule(CREATED, HIGH);
    expect(own).toMatchObject({
      projectId: projects.a,
      active: true,
      account: { id: ids.manager },
    });
    const body = { trigger: CREATED, action: HIGH };
    const reads = [rules(), rule(own), `${rule(own)}/runs`];
    const writes = [
      ["POST", rules(), body],
      ["PATCH", rule(own), { version: own.version, active: false }],
      ["DELETE", rule(own), undefined],
    ] as const;
    const version = { "If-Match": `"${own.version}"` };

    for (const [who, status, code] of [
      ["editor", 403, "forbidden"],
      ["foreign", 404, "not_found"],
      ["elsewhere", 404, "not_found"],
      ["editorToken", 403, "forbidden"],
    ] as const) {
      for (const path of reads) {
        await refusal(await send("GET", path, who), status, code);
      }
      if (who === "editorToken") continue;
      for (const [method, path, payload] of writes) {
        await refusal(
          await send(method, path, who, payload, version),
          status,
          code,
        );
      }
    }
    for (const path of reads) {
      await ok(await send("GET", path, "managerToken"));
    }
    for (const [method, path, payload] of writes) {
      await refusal(
        await send(method, path, "managerToken", payload, version),
        403,
        "token_right_missing",
      );
    }
    // A rule is only found in its own project.
    await refusal(
      await send("GET", `${rules(projects.target)}/${own.id}`, "manager"),
      404,
      "not_found",
    );
    expect(await readRule(own)).toEqual(own);
  });

  it("keeps versions, idempotency and tells which part is invalid", async () => {
    const key = { "Idempotency-Key": randomUUID() };
    const body = { trigger: CREATED, action: HIGH };
    const create = async () =>
      ok<Automation>(await send("POST", rules(), "manager", body, key), 201);
    const first = await create();
    expect(await create()).toEqual(first);
    expect(
      (await ok<{ data: Automation[] }>(await send("GET", rules(), "manager")))
        .data,
    ).toHaveLength(1);

    for (const [trigger, action, part] of [
      [{ type: "task.status_changed", value: randomUUID() }, HIGH, "trigger"],
      [CREATED, { ...HIGH, value: "sofort" }, "action"],
      [
        CREATED,
        { type: "create_task", projectId: projects.hidden, title: "x" },
        "action",
      ],
      [
        CREATED,
        { type: "create_task", projectId: projects.target, title: "{Foo}" },
        "action",
      ],
      [CREATED, { type: "notify", accountId: ids.foreign }, "action"],
    ] as const) {
      const error = await refusal(
        await send("POST", rules(), "manager", { trigger, action }),
        400,
        "invalid_request",
      );
      expect(error.field, JSON.stringify(action)).toBe(part);
    }

    await refusal(
      await send("PATCH", rule(first), "manager", {
        version: first.version + 1,
        active: false,
      }),
      409,
      "version_conflict",
    );
    const off = await ok<Automation>(await change(first, { active: false }));
    expect(off).toMatchObject({ active: false, pauseReason: "manual" });
    await addTask("Ausgeschaltet");
    expect(await runs(off)).toEqual([]);
    await refusal(
      await send("DELETE", rule(off), "manager", undefined, {
        "If-Match": `"${first.version}"`,
      }),
      409,
      "version_conflict",
    );
    const removed = await send("DELETE", rule(off), "manager", undefined, {
      "If-Match": `"${off.version}"`,
    });
    expect(removed.status).toBe(204);
    await refusal(await send("GET", rule(off), "manager"), 404, "not_found");
  });
});

describe("carrying out", () => {
  it("does every action exactly once", async () => {
    bindField();
    const hook = randomUUID();
    sql(
      `INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
       VALUES ('${hook}', '${ws.own}', '${projects.a}', '${ids.manager}', 'https://webhook.invalid/', '{task.deleted}', 'x')`,
    );
    const title = `Folge ${run}`;
    const all = [
      await addRule(CREATED, {
        type: "set_field",
        field: `customFields.${field}`,
        value: 5,
      }),
      await addRule(CREATED, {
        type: "create_task",
        projectId: projects.target,
        title: `${title} {Name}`,
      }),
      await addRule(CREATED, { type: "notify", accountId: ids.editor }),
      await addRule(CREATED, NOTIFY),
      await addRule(CREATED, { type: "call_webhook", webhookId: hook }),
    ];
    const task = await addTask("Auftrag", { assignee: ids.manager });
    for (const of of all) {
      const [entry] = await finished(of);
      expect(entry).toMatchObject({
        status: "done",
        reason: null,
        object: { type: "task", id: task.id },
      });
    }
    expect((await readTask(task.id)).customFields).toMatchObject({
      [field]: 5,
    });
    expect(tasksNamed(`${title} Auftrag`)).toBe(1);
    for (const n of ["editor", "manager"] as const) {
      const told = await waitFor(
        async () =>
          sql(
            `SELECT count(*) FROM app.notification WHERE account_id = '${ids[n]}'
               AND task_id = '${task.id}' AND 'automation' = ANY (events)`,
          ),
        (count) => count !== "0",
        60_000,
        200,
      );
      expect(told, n).toBe("1");
    }
    expect(
      sql(
        `SELECT count(*) || ' ' || string_agg(DISTINCT event, ',') FROM app.webhook_delivery WHERE webhook_id = '${hook}'`,
      ),
    ).toBe("1 automation.triggered");
    sql(`DELETE FROM app.job WHERE payload ->> 'webhookId' = '${hook}'`);
    sql(`DELETE FROM app.webhook WHERE id = '${hook}'`);
  });

  it("tells when there was nothing to do", async () => {
    const same = await addRule(CREATED, HIGH);
    const nobody = await addRule(CREATED, NOTIFY);
    await addTask("Schon hoch", { priority: "high" });
    expect((await finished(same))[0]).toMatchObject({
      status: "done",
      reason: "unchanged",
    });
    expect((await finished(nobody))[0]).toMatchObject({
      status: "done",
      reason: "no_recipient",
    });
  });

  it("ends after one step when two rules would set each other off", async () => {
    const first = await addRule(
      { type: "task.status_changed", value: done },
      HIGH,
    );
    const second = await addRule(
      { type: "task.field_changed", field: "priority" },
      { type: "set_field", field: "status", value: open },
    );
    const task = await addTask("Kette");
    await changeTask(task.id, { status: done });
    expect((await finished(first))[0]).toMatchObject({ status: "done" });
    expect(await readTask(task.id)).toMatchObject({
      priority: "high",
      status: done,
    });
    expect(await runs(second)).toEqual([]);

    // A person sets the second one off as usual.
    await changeTask(task.id, { priority: "low" });
    expect((await finished(second))[0]).toMatchObject({ status: "done" });
    expect((await readTask(task.id)).status).toBe(open);
    expect(await runs(first)).toHaveLength(1);
  });

  it("names the rule in the history only to who may manage its project", async () => {
    const inA = await addRule({ type: "task.status_changed" }, HIGH);
    const inB = await addRule(
      { type: "task.status_changed" },
      NOTIFY,
      projects.b,
      "boss",
    );
    const task = await addTask("Zwei", { assignee: ids.editor });
    await ok(
      await send("PUT", `/tasks/${task.id}/projects/${projects.b}`, "boss", {
        version: (await readTask(task.id)).version,
      }),
    );
    await changeTask(task.id, { status: done });
    // Each rule of each project runs for itself.
    expect((await finished(inA))[0]).toMatchObject({ status: "done" });
    expect((await finished(inB, 1, "boss"))[0]).toMatchObject({
      status: "done",
    });
    const byRule = async (who: Who) =>
      (await history(task.id, "priority", who))[0]!;
    expect(await byRule("manager")).toMatchObject({
      actor: { account: { id: ids.manager } },
      automation: { id: inA.id, projectId: projects.a },
    });
    expect((await byRule("editor")).automation).toEqual({
      id: null,
      projectId: null,
    });
  });
});

describe("dates", () => {
  const reached = { type: "task.planned_reached" };

  it("sets a rule off once per task and day, also when the date moves", async () => {
    zone("manager", "Europe/Berlin");
    const of = await addRule(reached, HIGH);
    const task = datedTask("Termin", { at: "2090-05-10T08:00:00Z" }, "planned");
    datedTask("Erledigt", { day: "2090-05-10", status: done }, "planned");
    const calls = [psqlConnection("postgres"), psqlConnection("postgres")];
    await Promise.all(
      calls.map((call) => {
        const exit = once(call, "exit");
        call.stdout!.resume();
        call.stdin!.end(
          `SELECT app.raise_due_automations('2090-05-10T09:00:00Z');\n`,
        );
        return exit;
      }),
    );
    expect((await finished(of))[0]).toMatchObject({
      status: "done",
      object: { id: task },
      happenedAt: "2090-05-10T08:00:00.000Z",
    });
    sql(
      `UPDATE app.task SET planned_at = '2090-05-10T15:00:00Z' WHERE id = '${task}'`,
    );
    raise("2090-05-10T16:00:00Z");
    expect(await runs(of)).toHaveLength(1);
    sql(
      `UPDATE app.task SET planned_at = '2090-05-11T08:00:00Z' WHERE id = '${task}'`,
    );
    raise("2090-05-11T09:00:00Z");
    expect(await finished(of, 2)).toHaveLength(2);
  });

  it("takes the time zone of the account, also across summer time", async () => {
    zone("manager", "Europe/Berlin");
    const of = await addRule({ type: "task.deadline_reached" }, HIGH);
    // Summer time starts on 26 March 2090 at 2 o'clock.
    datedTask("Winter", { day: "2090-03-26" });
    raise("2090-03-25T22:59:00Z");
    expect(await runs(of)).toEqual([]);
    raise("2090-03-25T23:00:00Z");
    expect((await finished(of))[0]).toMatchObject({
      happenedAt: "2090-03-25T23:00:00.000Z",
    });
    datedTask("Sommer", { day: "2090-03-27" });
    raise("2090-03-26T21:59:00Z");
    expect(await runs(of)).toHaveLength(1);
    raise("2090-03-26T22:00:00Z");
    expect((await finished(of, 2))[0]).toMatchObject({
      happenedAt: "2090-03-26T22:00:00.000Z",
    });

    zone("manager", "Pacific/Auckland");
    datedTask("Fern", { day: "2090-05-20" });
    raise("2090-05-19T12:30:00Z");
    expect((await finished(of, 3))[0]).toMatchObject({
      happenedAt: "2090-05-19T12:00:00.000Z",
    });
    zone("manager", "Europe/Berlin");
  });
});

describe("what a rule names goes away", () => {
  it("pauses the rule with a reason", async () => {
    bindField();
    const hook = randomUUID();
    sql(
      `INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
       VALUES ('${hook}', '${ws.own}', '${projects.a}', '${ids.manager}', 'https://webhook.invalid/', '{task.deleted}', 'x')`,
    );
    const sets = await addRule(CREATED, {
      type: "set_field",
      field: `customFields.${field}`,
      value: 1,
    });
    const watches = await addRule(
      { type: "task.field_changed", field: `customFields.${field}` },
      HIGH,
    );
    const calls = await addRule(CREATED, {
      type: "call_webhook",
      webhookId: hook,
    });
    const creates = await addRule(CREATED, {
      type: "create_task",
      projectId: projects.target,
      title: `Nie ${run}`,
    });
    sql(`DELETE FROM app.project_field WHERE definition_id = '${field}'`);
    sql(`DELETE FROM app.webhook WHERE id = '${hook}'`);
    sql(
      `UPDATE app.project SET archived_at = now() WHERE id = '${projects.target}'`,
    );
    try {
      // The worker finds what has something to do, the hourly round the rest.
      await addTask("Auslöser");
      expect(await paused(sets)).toBe("field_unavailable");
      expect(await paused(calls)).toBe("webhook_unavailable");
      expect(await paused(creates)).toBe("project_unavailable");
      sql("SELECT app.tend_automations()");
      expect(await paused(watches)).toBe("field_unavailable");
      expect(tasksNamed(`Nie ${run}`)).toBe(0);
      // None waits or ran. The hourly round may also have paused it before the task.
      for (const entry of await runs(sets, "boss")) {
        expect(entry).toMatchObject({
          status: "canceled",
          reason: "field_unavailable",
        });
      }
    } finally {
      sql(
        `UPDATE app.project SET archived_at = NULL WHERE id = '${projects.target}'`,
      );
    }
  });

  it("is the right of the account: another manager takes over in their own name", async () => {
    const of = await addRule(CREATED, HIGH);
    const member = `WHERE place_id = '${projects.a}' AND user_id = '${ids.manager}'`;
    sql(
      `UPDATE app.place_member SET role_id = ${role("project_editor")} ${member}`,
    );
    try {
      const without = await addTask("Ohne Recht");
      expect(await paused(of)).toBe("access_lost");
      expect((await readTask(without.id)).priority).toBe("none");
      // Changed by somebody else, it is not halted for the first account any more, but still off.
      expect(
        await ok<Automation>(await change(of, { action: HIGH }, "boss")),
      ).toMatchObject({
        active: false,
        pauseReason: "manual",
        account: { id: ids.boss },
      });
      const taken = await ok<Automation>(
        await change(of, { active: true }, "boss"),
      );
      expect(taken).toMatchObject({ active: true, account: { id: ids.boss } });
      const task = await addTask("Mit Recht");
      // The one without the right may or may not have left an entry: the hourly round pauses as well.
      const log = await waitFor(
        () => runs(of, "boss"),
        ([last]) => last?.object?.id === task.id && last.status !== "waiting",
        60_000,
        200,
      );
      expect(log[0]).toMatchObject({ status: "done" });
      const [entry] = await history(task.id, "priority", "boss");
      expect(entry).toMatchObject({
        actor: { account: { id: ids.boss } },
        automation: { id: of.id },
      });
    } finally {
      sql(
        `UPDATE app.place_member SET role_id = ${role("project_manager")} ${member}`,
      );
    }
  });
});

describe("a project of one's own", () => {
  it("shows its rules to nobody else, and they change nothing it gives no right to", async () => {
    const trigger = { type: "task.status_changed", value: done };
    const of = await addRule(trigger, HIGH, projects.own);
    for (const who of ["boss", "editor", "foreign", "elsewhere"] as const) {
      for (const path of [rules(projects.own), rule(of), `${rule(of)}/runs`]) {
        await refusal(await send("GET", path, who), 404, "not_found");
      }
    }

    const own = await addTask("Eigene", {}, projects.own, "manager");
    const read = await addTask("Nur lesen", {}, projects.team);
    const unseen = await addTask("Nicht zu sehen", {}, projects.hidden);
    for (const task of [read, unseen]) {
      sql(
        `INSERT INTO app.task_project (task_id, project_id, workspace_id)
         VALUES ('${task.id}', '${projects.own}', '${ws.own}')`,
      );
    }
    await changeTask(read.id, { status: done });
    await changeTask(unseen.id, { status: done });
    await changeTask(own.id, { status: done }, "manager");
    const log = await finished(of, 2);
    const by = (id: string) => log.find((entry) => entry.object?.id === id);
    expect(by(own.id)).toMatchObject({ status: "done" });
    expect(by(read.id)).toMatchObject({
      status: "failed",
      reason: "not_editable",
    });
    expect((await readTask(read.id)).priority).toBe("none");
    expect((await readTask(unseen.id)).priority).toBe("none");
  });
});

describe("a deleted project", () => {
  it("rests and goes on after it is back, without what came in between", async () => {
    const of = await addRule(
      { type: "task.status_changed" },
      HIGH,
      projects.b,
      "boss",
    );
    const task = await addTask("Ruhe", {}, projects.a);
    await ok(
      await send("PUT", `/tasks/${task.id}/projects/${projects.b}`, "boss", {
        version: (await readTask(task.id)).version,
      }),
    );
    sql(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${projects.b}', '${ws.own}', 'project')`,
    );
    try {
      await changeTask(task.id, { status: done });
    } finally {
      sql(`DELETE FROM app.trashed_place WHERE place_id = '${projects.b}'`);
    }
    expect(await readRule(of, "boss")).toMatchObject({ active: true });
    expect(await runs(of, "boss")).toEqual([]);
    await changeTask(task.id, { status: open });
    expect((await finished(of, 1, "boss"))[0]).toMatchObject({
      status: "done",
    });
  });
});

describe("an import", () => {
  it("sets nothing off", async () => {
    const of = await addRule(CREATED, HIGH);
    type Import = { id: string; version: number };
    const settled = (id: string, running: string) =>
      waitFor(
        async () =>
          sql(`SELECT status FROM app.task_import WHERE id = '${id}'`),
        (status) => status !== running,
        90_000,
        200,
      );
    const created = await ok<Import>(
      await send("POST", `/projects/${projects.a}/imports`, "managerToken", {
        formatVersion: 1,
        source: `regeln-${run}`,
        tasks: [{ id: "1", title: `Import ${run}` }],
      }),
      201,
    );
    await ok(
      await send(
        "POST",
        `/imports/${created.id}/preview`,
        "managerToken",
        undefined,
        { "If-Match": `"${created.version}"` },
      ),
    );
    expect(await settled(created.id, "previewing")).toBe("previewed");
    const previewed = await ok<Import>(
      await send("GET", `/imports/${created.id}`, "managerToken"),
    );
    await ok(
      await send(
        "POST",
        `/imports/${created.id}/execution`,
        "managerToken",
        undefined,
        { "If-Match": `"${previewed.version}"` },
      ),
    );
    expect(await settled(created.id, "executing")).toBe("executed");
    expect(tasksNamed(`Import ${run}`)).toBe(1);
    expect(await runs(of)).toEqual([]);
  });
});

describe("a crash of the worker", () => {
  it("after the action leaves nothing, and the task arises once", async () => {
    const title = `Nach Absturz ${run}`;
    const of = await addRule(CREATED, {
      type: "create_task",
      projectId: projects.target,
      title,
    });
    // Holds the worker between what the rule did and the end of its transaction.
    const key = Number.parseInt(run.slice(0, 7), 16);
    const hold = `hold_rule_${run}`;
    sql(
      `CREATE FUNCTION app.${hold}() RETURNS trigger LANGUAGE plpgsql AS
         $$ BEGIN PERFORM pg_advisory_xact_lock(${key}); RETURN NEW; END $$;
       CREATE TRIGGER ${hold} BEFORE UPDATE ON app.automation_run
         FOR EACH ROW WHEN (NEW.status = 'done' AND NEW.automation_id = '${of.id}')
         EXECUTE FUNCTION app.${hold}()`,
    );
    const holder = psqlConnection("postgres");
    const waiting = `FROM pg_stat_activity WHERE wait_event = 'advisory' AND query LIKE '%finish_automation_run%'`;
    try {
      const locked = new Promise<void>((resolve) =>
        holder.stdout!.on("data", (data) => {
          if (String(data).includes("locked")) resolve();
        }),
      );
      holder.stdin!.write(
        `SELECT 'locked' FROM (SELECT pg_advisory_lock(${key})) l;\n`,
      );
      await locked;
      await addTask("Absturz");
      const held = await waitFor(
        async () => sql(`SELECT count(*) ${waiting}`),
        (count) => count === "1",
        60_000,
        200,
      );
      expect(held).toBe("1");
      try {
        await killWorker();
        // The server would only notice the lost connection once the lock is free.
        sql(`SELECT pg_terminate_backend(pid) ${waiting}`);
        expect(tasksNamed(title)).toBe(0);
        expect((await runs(of))[0]).toMatchObject({ status: "waiting" });
      } finally {
        sql(`DROP TRIGGER ${hold} ON app.automation_run`);
        holder.stdin!.end();
        await startWorker();
      }
      expect((await finished(of))[0]).toMatchObject({ status: "done" });
      expect(tasksNamed(title)).toBe(1);
    } finally {
      holder.stdin!.end();
      sql(`DROP TRIGGER IF EXISTS ${hold} ON app.automation_run`);
      sql(`DROP FUNCTION app.${hold}()`);
    }
  });
});

describe("lists of statuses and types", () => {
  /** The entry of the name in a list that the project uses. */
  const entry = (kind: "status" | "type", name: string, project: string) =>
    sql(
      `SELECT e.id FROM app.task_${kind} e JOIN app.project p ON p.${kind}_list_id = e.list_id
        WHERE p.id = '${project}' AND e.name = '${name}'`,
    );
  /** Own lists for the project: Idee, In Arbeit and Fertig, and Kampagne and Fehler. */
  function giveOwnLists(project: string) {
    const its = { status: randomUUID(), type: randomUUID() };
    const owner = `'${ws.own}', '${project}', 'Eigene'`;
    const out = psqlSession(
      "postgres",
      `BEGIN;
INSERT INTO app.status_list (id, workspace_id, project_id, name) VALUES ('${its.status}', ${owner});
INSERT INTO app.type_list (id, workspace_id, project_id, name) VALUES ('${its.type}', ${owner});
INSERT INTO app.task_status (workspace_id, list_id, name, position, category, is_default_done) VALUES
  ('${ws.own}', '${its.status}', 'Idee', 1, 'open', false), ('${ws.own}', '${its.status}', 'In Arbeit', 2, 'open', false),
  ('${ws.own}', '${its.status}', 'Fertig', 3, 'done', true);
INSERT INTO app.task_type (workspace_id, list_id, name, position) VALUES
  ('${ws.own}', '${its.type}', 'Kampagne', 1), ('${ws.own}', '${its.type}', 'Fehler', 2);
UPDATE app.project SET status_list_id = '${its.status}', type_list_id = '${its.type}' WHERE id = '${project}';
COMMIT;`,
    );
    expect(out).not.toContain("ERROR");
  }
  function newProject() {
    const id = randomUUID();
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'Listen ${id}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${id}', '${ws.own}', 'project', '${ids.manager}', ${role("project_manager")}),
  ('${id}', '${ws.own}', 'project', '${ids.boss}', ${role("project_manager")});`,
    );
    expect(out).not.toContain("ERROR");
    return id;
  }
  /** A task of a project with own lists that is in a as well, so the rules of a act on it. */
  async function foreignTask() {
    const home = newProject();
    giveOwnLists(home);
    const task = await addTask("Fremde Liste", {}, home);
    await ok(
      await send("PUT", `/tasks/${task.id}/projects/${projects.a}`, "boss", {
        version: (await readTask(task.id)).version,
      }),
    );
    return { id: task.id, home };
  }
  const typeOf = (task: string) =>
    sql(
      `SELECT COALESCE(type_id::text, '') FROM app.task WHERE id = '${task}'`,
    );
  const onPriority = { type: "task.field_changed", field: "priority" };
  const setValue = (field: "status" | "type", value: string) => ({
    type: "set_field",
    field,
    value,
  });

  it("sets what stands for the value in the list of the task", async () => {
    const task = await foreignTask();
    const cases = [
      ["In Arbeit", "In Arbeit"],
      // No status of that name: the first of the category.
      ["In Prüfung", "Idee"],
    ] as const;
    for (const [index, [chosen, expected]] of cases.entries()) {
      const added = await addRule(
        onPriority,
        setValue("status", entry("status", chosen, projects.a)),
      );
      await changeTask(task.id, { priority: index === 0 ? "high" : "low" });
      const [log] = await finished(added);
      expect(log, chosen).toMatchObject({ status: "done" });
      expect((await readTask(task.id)).status).toBe(
        entry("status", expected, task.home),
      );
      sql(`DELETE FROM app.automation WHERE id = '${added.id}'`);
    }
  });

  it("sets a type of the same name alone", async () => {
    const task = await foreignTask();
    const named = await addRule(
      onPriority,
      setValue("type", entry("type", "Fehler", projects.a)),
    );
    await changeTask(task.id, { priority: "high" });
    expect((await finished(named))[0]).toMatchObject({ status: "done" });
    expect(typeOf(task.id)).toBe(entry("type", "Fehler", task.home));

    sql(`DELETE FROM app.automation WHERE id = '${named.id}'`);
    const unnamed = await addRule(
      onPriority,
      setValue("type", entry("type", "Aufgabe", projects.a)),
    );
    await changeTask(task.id, { priority: "low" });
    expect((await finished(unnamed))[0]).toMatchObject({
      status: "failed",
      reason: "value_unavailable",
    });
    expect(typeOf(task.id)).toBe(entry("type", "Fehler", task.home));
  });

  it("is set off by what stands for the value of the rule", async () => {
    const task = await foreignTask();
    const status = (name: string) => entry("status", name, task.home);
    const becomes = (name: string) =>
      addRule(
        {
          type: "task.status_changed",
          value: entry("status", name, projects.a),
        },
        HIGH,
      );
    // Idee has no namesake in the list of a, so it counts as the first open one there.
    const first = await becomes("Offen");
    const named = await becomes("In Arbeit");
    const typed = await addRule(
      {
        type: "task.field_changed",
        field: "type",
        value: entry("type", "Fehler", projects.a),
      },
      HIGH,
    );

    await changeTask(task.id, { status: status("In Arbeit") });
    await finished(named);
    expect(await runs(first)).toEqual([]);
    await changeTask(task.id, { status: status("Idee") });
    await finished(first);
    expect(await runs(named)).toHaveLength(1);

    await changeTask(task.id, { type: entry("type", "Kampagne", task.home) });
    expect(await runs(typed)).toEqual([]);
    await changeTask(task.id, { type: entry("type", "Fehler", task.home) });
    await finished(typed);
  });

  it("refuses a value of another list when a rule is saved", async () => {
    const other = newProject();
    giveOwnLists(other);
    const foreign = entry("status", "Idee", other);
    for (const [trigger, action, part] of [
      [{ type: "task.status_changed", value: foreign }, HIGH, "trigger"],
      [CREATED, setValue("status", foreign), "action"],
      [CREATED, setValue("type", entry("type", "Kampagne", other)), "action"],
    ] as const) {
      const error = await refusal(
        await send("POST", rules(), "manager", { trigger, action }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe(part);
    }
  });

  it("goes on with its ids when the project takes other lists", async () => {
    const project = newProject();
    const chosen = entry("status", "In Arbeit", project);
    const setting = await addRule(
      onPriority,
      setValue("status", chosen),
      project,
    );
    const waiting = await addRule(
      { type: "task.status_changed", value: chosen },
      NOTIFY,
      project,
    );
    giveOwnLists(project);
    const task = await addTask("Gewechselt", {}, project);

    await changeTask(task.id, { priority: "high" });
    expect((await finished(setting))[0]).toMatchObject({ status: "done" });
    expect((await readTask(task.id)).status).toBe(
      entry("status", "In Arbeit", project),
    );
    await changeTask(task.id, { status: entry("status", "Idee", project) });
    await changeTask(task.id, {
      status: entry("status", "In Arbeit", project),
    });
    await finished(waiting);
    expect((await readRule(setting)).action).toEqual(
      setValue("status", chosen),
    );
  });
});
