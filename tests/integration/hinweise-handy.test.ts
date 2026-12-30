import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NOTIFICATION_EVENTS } from "@/lib/notifications/rules";
import { createApiTokenValue } from "@/lib/tokens/token";
import { pushBrowser } from "@/lib/notifications/push/test-browser";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// What an account is told on its phone, from the event to the push service. The receiver of
// compose.ci.yaml stands in for that, over https. Accounts, sessions and places are created and removed
// with SQL. Most notifications are as well: triggers on their table decide where they go.
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // manages the project
  "ben", // edits the project
  "rita", // reads the project, without the history
  "leaver", // reads the project, until the account is deleted
  "outsider", // manages the project of another workspace
  "stranger", // without any workspace
] as const;
type Name = (typeof names)[number];
/** An account with its lasting session, or any cookie or token. */
type Who = Name | { cookie: string } | { token: string };
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const cookies = {} as Record<Name, string>;
const bot = createApiTokenValue(); // of ben
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const foreign = randomUUID();
let statuses: string[];
const list = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(",");
const accounts = list(Object.values(ids));
const others = ["anna", "outsider", "stranger"] as const;
const sql = (text: string) => psql("postgres", text);
/** Several statements in one transaction. */
function together(...statements: string[]) {
  const out = psqlSession(
    "postgres",
    `BEGIN;\n${statements.join(";\n")};\nCOMMIT;`,
  );
  expect(out).not.toContain("ERROR");
  return out;
}

const RECEIVER = `http://127.0.0.1:${process.env.CI_WEBHOOK_PORT ?? "8090"}`;
const NETWORKS = "key = 'push.allowed_networks'";
/** The setting of the stack before this file, empty without a row. */
let networksBefore = "";
let secret = "";
/** The key the stack was started with. */
let publicKey = "";

const NOTIFICATIONS = "/notifications";
const SETTINGS = `${NOTIFICATIONS}/settings`;
const DEVICES = `${NOTIFICATIONS}/devices`;
const PHONE =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
const headersOf = (who: Who): Record<string, string> =>
  typeof who === "object" && "token" in who
    ? { Authorization: `Bearer ${who.token}` }
    : {
        Cookie: typeof who === "string" ? cookies[who] : who.cookie,
        Origin: origin,
      };
const send = (method: string, path: string, who: Who, body?: object) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...headersOf(who),
      "User-Agent": PHONE,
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
async function refused(
  answer: Promise<Response>,
  status: number,
  code: string,
) {
  const { error } = await ok<{ error: { code: string } }>(answer, status);
  expect(error.code).toBe(code);
}

type Setting = { event: string; inApp: boolean; onPhone: boolean };
type Settings = { events: Setting[]; pushPublicKey: string | null };
type Device = { id: string; name: string; createdAt: string };
const settings = (who: Who) => ok<Settings>(send("GET", SETTINGS, who));
const choose = (who: Who, event: string, change: object) =>
  ok<Setting>(send("PATCH", `${SETTINGS}/${event}`, who, change));
const devices = async (who: Who) =>
  (await ok<{ data: Device[] }>(send("GET", DEVICES, who))).data;

/** A new session of the account. */
function addSession(n: Name) {
  const id = randomUUID();
  const token = randomBytes(24).toString("hex");
  sql(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
     VALUES ('${id}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`,
  );
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return {
    id,
    cookie: `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`,
  };
}

/** A browser with a subscription at the push service of the tests, which answers as kind says. */
function newPhone(kind = "ok") {
  const browser = pushBrowser();
  const key = randomUUID();
  const endpoint = `https://webhook-receiver:8443/${kind}/${key}`;
  type Received = { headers: Record<string, string>; base64: string };
  const received = async (): Promise<Received[]> =>
    (await fetch(`${RECEIVER}/received/${key}`)).json();
  return {
    endpoint,
    subscription: { endpoint, keys: browser.keys, publicKey },
    received,
    messages: async () =>
      (await received()).map(({ base64 }) =>
        browser.read(Buffer.from(base64, "base64")),
      ),
  };
}
type Phone = ReturnType<typeof newPhone>;
const signUp = (who: Who, phone: Phone) =>
  ok<Device>(send("POST", DEVICES, who, phone.subscription), 201);
async function phoneOf(who: Who, kind?: string) {
  const phone = newPhone(kind);
  return { ...phone, device: await signUp(who, phone) };
}

function addTask(assignee: Name | null = "ben", title = "Dach") {
  const id = randomUUID();
  together(
    `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${project}', '${ws.own}')`,
    `INSERT INTO app.task (id, workspace_id, title, status_id, assignee_id)
     VALUES ('${id}', '${ws.own}', '${title}', '${statuses[0]}', ${assignee ? `'${ids[assignee]}'` : "NULL"})`,
  );
  return id;
}
/** As the worker writes it when anna did something to the task. */
const happened = (id: string, n: Name, event: string, task: string) =>
  `INSERT INTO app.notification (id, account_id, event, events, task_id, actor_id)
   VALUES ('${id}', '${ids[n]}', '${event}', '{${event}}', '${task}', '${ids.anna}')`;
function tell(n: Name, event: string, task: string, ...alongside: string[]) {
  const id = randomUUID();
  together(happened(id, n, event, task), ...alongside);
  return id;
}
const inApp = (id: string) =>
  sql(`SELECT in_app FROM app.notification WHERE id = '${id}'`);
const isUnread = (id: string) =>
  sql(`SELECT read_at IS NULL FROM app.notification WHERE id = '${id}'`);

type Listed = { id: string; events: string[]; count: number };
const listed = (who: Who) =>
  ok<{ data: Listed[]; unread: number }>(
    send("GET", `${NOTIFICATIONS}?fields=id,events,count&limit=100`, who),
  );
const listedIds = async (who: Who) =>
  (await listed(who)).data.map(({ id }) => id);

const ownJobs = `(type = 'notifications.deliver' AND payload ->> 'accountId' IN (${accounts}))
   OR (type = 'notifications.push' AND payload ->> 'notificationId' IN
        (SELECT id::text FROM app.notification WHERE account_id IN (${accounts})))`;
/**
 * Waits until the worker has told of everything. A single attempt may fail for reasons of its own, and
 * the next one comes at least ten seconds later, so it is brought forward. "due" leaves it waiting.
 */
async function settle(what: "all" | "due" = "all") {
  const left = await waitFor(
    async () =>
      what === "all"
        ? sql(
            `UPDATE app.job SET run_at = now() WHERE (${ownJobs}) AND status = 'queued' AND run_at > now();
             SELECT count(*) FROM app.job WHERE (${ownJobs}) AND status IN ('running', 'queued')`,
          )
        : sql(
            `SELECT count(*) FROM app.job WHERE (${ownJobs})
                AND (status = 'running' OR (status = 'queued' AND run_at <= now()))`,
          ),
    (count) => count === "0",
    60_000,
    100,
  );
  expect(left).toBe("0");
  expect(
    sql(
      `SELECT count(*) FROM app.job WHERE (${ownJobs}) AND status = 'failed'`,
    ),
  ).toBe("0");
}
/** The job that waits for another attempt: how many there were. */
const waiting = (id: string) =>
  sql(
    `SELECT payload ->> 'tries' FROM app.job WHERE type = 'notifications.push' AND status = 'queued'
        AND payload ->> 'notificationId' = '${id}'`,
  );
/** Makes the waiting attempt due, as if so many had failed before. */
const hurry = (id: string, tries: number) =>
  sql(
    `UPDATE app.job SET run_at = now(), payload = jsonb_set(payload, '{tries}', '${tries}')
      WHERE type = 'notifications.push' AND status = 'queued' AND payload ->> 'notificationId' = '${id}'`,
  );

/** Statements of the runtime role, for an account in person or with a token, or for nobody. */
const asRole = (statements: string, account = "", token = "") =>
  psqlSession(
    "buketz_app",
    `BEGIN; SELECT set_config('buketz.acting_account', '${account}', true), set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${statements}
COMMIT;`,
  );

/** Opens an address of the app like a browser and returns where it leads. */
async function open(path: string, who: Who, headers = {}) {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { ...headersOf(who), ...headers },
    redirect: "manual",
  });
  const location = response.headers.get("location");
  const to = location && new URL(location, baseUrl);
  return { status: response.status, to: to && to.pathname + to.search };
}

const clean = `DELETE FROM app.job WHERE ${ownJobs};
DELETE FROM app.notification WHERE account_id IN (${accounts});
DELETE FROM app.notification_setting WHERE account_id IN (${accounts});
DELETE FROM app.push_device WHERE account_id IN (${accounts});
DELETE FROM app.task WHERE workspace_id = '${ws.own}';`;

beforeAll(async () => {
  secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (place: string, n: Name, key: string) =>
    `('${place}', '${n === "outsider" ? ws.other : ws.own}', 'project', '${ids[n]}', ${role(`project_${key}`)})`;
  const inside = ["anna", "ben", "rita", "leaver"] as const;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-handy-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Handy 1 ${run}'), ('${ws.other}', 'Handy 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inside.map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'Haus'), ('${foreign}', '${ws.other}', 'Fremd');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    member(project, "anna", "manager"),
    member(project, "ben", "editor"),
    member(project, "rita", "viewer"),
    member(project, "leaver", "viewer"),
    member(foreign, "outsider", "manager"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.ben}', 'Bot', '${bot.hash}', '${bot.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
  for (const n of names) cookies[n] = addSession(n).cookie;
  statuses = sql(
    `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 2`,
  ).split("\n");

  // The receiver alone, as the worker reaches it.
  const receiver = compose([
    "exec",
    "-T",
    "worker",
    "node",
    "-e",
    "require('node:dns').lookup('webhook-receiver', 4, (e, a) => console.log(a))",
  ]).trim();
  networksBefore = sql(
    `WITH before AS (SELECT value FROM app.instance_setting WHERE ${NETWORKS})
     INSERT INTO app.instance_setting (key, value) VALUES ('push.allowed_networks', '["${receiver}/32"]')
     ON CONFLICT (key) DO UPDATE SET value = excluded.value
     RETURNING (SELECT value FROM before)`,
  );
  const { pushPublicKey } = await settings("ben");
  expect(pushPublicKey).toMatch(/^[\w-]{87}$/);
  publicKey = pushPublicKey!;
});

// Every test starts without notifications, settings and devices.
beforeEach(() => {
  expect(psqlSession("postgres", clean)).not.toContain("ERROR");
});

afterAll(() => {
  const restore = networksBefore
    ? `UPDATE app.instance_setting SET value = '${networksBefore}' WHERE ${NETWORKS};`
    : `DELETE FROM app.instance_setting WHERE ${NETWORKS};`;
  const out = psqlSession(
    "postgres",
    `${restore}
${clean}
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${accounts});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("the settings", () => {
  const BOTH = [
    ...["mention", "assignment", "deadline_near", "automation"],
    ...["token_expiry", "page_review"],
    ...["chat_direct", "chat_mention", "chat_reply"],
  ];
  const defaults = NOTIFICATION_EVENTS.map((event) => ({
    event,
    inApp: true,
    onPhone: BOTH.includes(event),
  }));
  const stored = (n: Name) =>
    sql(
      `SELECT count(*) FROM app.notification_setting WHERE account_id = '${ids[n]}'`,
    );

  it("have a default for every event and store only what differs", async () => {
    expect((await settings("ben")).events).toEqual(defaults);
    expect(await choose("ben", "status", { onPhone: true })).toEqual({
      event: "status",
      inApp: true,
      onPhone: true,
    });
    // Also for an agent of the account. The other switch stays.
    expect(
      await choose({ token: bot.token }, "status", { inApp: false }),
    ).toEqual({ event: "status", inApp: false, onPhone: true });
    await choose("ben", "mention", { inApp: true, onPhone: true });
    expect(stored("ben")).toBe("1");
    expect((await settings({ token: bot.token })).events).toEqual(
      defaults.map((entry) =>
        entry.event === "status"
          ? { event: "status", inApp: false, onPhone: true }
          : entry,
      ),
    );
    await choose("ben", "status", { inApp: true, onPhone: false });
    expect(stored("ben")).toBe("0");
    expect((await settings("ben")).events).toEqual(defaults);

    await refused(
      send("PATCH", `${SETTINGS}/none`, "ben", { inApp: true }),
      400,
      "invalid_request",
    );
    await refused(
      send("PATCH", `${SETTINGS}/status`, "ben", {}),
      400,
      "invalid_request",
    );
  });

  it("belong to the account alone", async () => {
    await choose("ben", "status", { onPhone: true });
    for (const n of others) {
      expect((await settings(n)).events, n).toEqual(defaults);
      const out = asRole(
        `SELECT 'sees ' || count(*) FROM app.notification_setting;
SELECT 'learns ' || on_phone FROM app.notification_channels('${ids.ben}', 'status');
WITH d AS (DELETE FROM app.notification_setting RETURNING 1) SELECT 'deletes ' || count(*) FROM d;
INSERT INTO app.notification_setting (account_id, event, in_app) VALUES ('${ids.ben}', 'comment', false);`,
        ids[n],
      );
      expect(out).toContain("sees 0");
      expect(out).toContain("learns false");
      expect(out).toContain("deletes 0");
      expect(out).toContain("row-level security");
    }
    expect(stored("ben")).toBe("1");
  });
});

describe("the devices of an account", () => {
  it("are signed up, listed and removed in person only", async () => {
    const phone = await phoneOf("ben");
    expect(phone.device).toEqual({
      id: expect.any(String),
      name: "Chrome auf Android",
      createdAt: expect.stringMatching(/Z$/),
    });
    const named = await ok<Device>(
      send("POST", DEVICES, "ben", {
        ...newPhone().subscription,
        name: "Diensthandy",
      }),
      201,
    );
    expect(await devices("ben")).toEqual([phone.device, named]);

    const token = { token: bot.token };
    const path = `${DEVICES}/${phone.device.id}`;
    for (const call of [
      send("GET", DEVICES, token),
      send("POST", DEVICES, token, newPhone().subscription),
      send("DELETE", path, token),
    ])
      await refused(call, 403, "token_not_allowed");
    for (const n of others) {
      expect(await devices(n), n).toEqual([]);
      await refused(send("DELETE", path, n), 404, "not_found");
    }
    expect(await devices("ben")).toHaveLength(2);
    await ok(send("DELETE", path, "ben"), 204);
    expect(await devices("ben")).toEqual([named]);
  });

  it("are refused with an address or keys that nobody may use", async () => {
    const { subscription } = newPhone();
    for (const endpoint of [
      "http://webhook-receiver:8080/ok/x",
      "https://127.0.0.1/x",
      "https://localhost/x",
      "https://10.0.0.1/x",
      "https://169.254.169.254/x",
      `https://${["user:pass", "push.example"].join("@")}/x`,
    ])
      await refused(
        send("POST", DEVICES, "ben", { ...subscription, endpoint }),
        400,
        "invalid_request",
      );
    await refused(
      send("POST", DEVICES, "ben", {
        ...subscription,
        keys: { ...subscription.keys, p256dh: "A".repeat(87) },
      }),
      400,
      "invalid_request",
    );
    await refused(
      send("POST", DEVICES, "ben", { ...subscription, publicKey: "x" }),
      409,
      "conflict",
    );
    expect(await devices("ben")).toEqual([]);
  });

  it("are ten at most", async () => {
    const session = addSession("ben");
    sql(
      `INSERT INTO app.push_device (account_id, session_id, public_key, endpoint, p256dh, auth, name)
       SELECT '${ids.ben}', '${session.id}', '${publicKey}', 'https://push.example/${run}/' || i, 'x', 'x', 'x'
         FROM generate_series(1, 10) i`,
    );
    const phone = newPhone();
    await refused(
      send("POST", DEVICES, "ben", phone.subscription),
      409,
      "conflict",
    );
    // Those of a session that is over do not count.
    sql(
      `UPDATE app.auth_session SET expires_at = now() - interval '1 second' WHERE id = '${session.id}'`,
    );
    await signUp("ben", phone);
    expect(await devices("ben")).toHaveLength(1);
  });

  it("keep their address and keys from everybody but the worker", async () => {
    const { device, endpoint } = await phoneOf("ben");
    const id = tell("ben", "assignment", addTask());
    await settle();
    for (const account of [ids.ben, ...others.map((n) => ids[n])]) {
      const out = asRole(
        `SELECT 'endpoint ' || endpoint FROM app.push_device;
ROLLBACK; BEGIN; SELECT set_config('buketz.acting_account', '${account}', true) \\g /dev/null
SELECT 'target ' || endpoint FROM app.push_target('${id}', '${device.id}');
ROLLBACK; BEGIN; SELECT set_config('buketz.acting_account', '${account}', true) \\g /dev/null
SELECT 'live ' || endpoint FROM app.live_push_devices('${ids.ben}');
ROLLBACK; BEGIN; SELECT set_config('buketz.acting_account', '${account}', true) \\g /dev/null
SELECT 'gave up' FROM app.give_up_push('${id}', '${device.id}', true);
ROLLBACK; BEGIN; SELECT set_config('buketz.acting_account', '${account}', true) \\g /dev/null
SELECT 'took key' FROM app.use_push_key('x');`,
        account,
      );
      expect(out).not.toMatch(/endpoint http|target http|live http|gave|took/);
      expect(out.match(/permission denied/g)).toHaveLength(2);
      expect(out.match(/only the worker/g)).toHaveLength(3);
      expect(out).not.toContain(endpoint);
    }
    expect(await devices("ben")).toEqual([device]);
    const logs = compose([
      "logs",
      "--no-color",
      "--tail",
      "2000",
      "app",
      "worker",
    ]);
    expect(logs).not.toContain(endpoint);
  });

  it("end with their session, by signing out, by time and with the account", async () => {
    const session = addSession("ben");
    await phoneOf(session);
    expect(await devices("ben")).toHaveLength(1);
    const signOut = await fetch(new URL("/api/auth/sign-out", baseUrl), {
      method: "POST",
      headers: { ...headersOf(session), "Content-Type": "application/json" },
      body: "{}",
    });
    expect(signOut.status).toBe(200);
    expect(
      sql(
        `SELECT count(*) FROM app.push_device WHERE account_id = '${ids.ben}'`,
      ),
    ).toBe("0");

    const old = addSession("ben");
    const phone = await phoneOf(old);
    sql(
      `UPDATE app.auth_session SET expires_at = now() - interval '1 second' WHERE id = '${old.id}'`,
    );
    expect(await devices("ben")).toEqual([]);
    tell("ben", "assignment", addTask());
    await settle();
    expect(await phone.received()).toEqual([]);

    await phoneOf("leaver");
    await choose("leaver", "status", { onPhone: true });
    sql(
      `UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id = '${ids.leaver}'`,
    );
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.push_device WHERE account_id = '${ids.leaver}')
              + (SELECT count(*) FROM app.notification_setting WHERE account_id = '${ids.leaver}')`,
      ),
    ).toBe("0");
  });

  it("pass to the account that signs up last, and tell the others nothing", async () => {
    const phone = await phoneOf("ben");
    /** Whether the browser is signed up for the account, for each name. */
    const owners = () =>
      names.filter(
        (n) =>
          asRole(
            `SELECT app.own_push_device('${phone.endpoint}') IS NOT NULL;`,
            ids[n],
          ) === "t",
      );
    expect(owners()).toEqual(["ben"]);
    const taken = await signUp("anna", phone);
    expect(taken.id).not.toBe(phone.device.id);
    expect(owners()).toEqual(["anna"]);
    expect(await devices("ben")).toEqual([]);

    const task = addTask();
    tell("ben", "assignment", task);
    tell("anna", "assignment", task);
    await settle();
    // Encrypted again for the same browser, once.
    const messages = await phone.messages();
    expect(messages).toHaveLength(1);
    expect(sql(`SELECT count(*) FROM app.job WHERE ${ownJobs}`)).toBe("1");
  });
});

describe("a notification", () => {
  it("goes to the phone and to the app, and is read once it is opened", async () => {
    const phone = await phoneOf("ben");
    const other = await phoneOf("anna");
    const { version, id: task } = await ok<{ id: string; version: number }>(
      send("POST", `/projects/${project}/tasks`, "anna", {
        title: "Dach decken",
        status: statuses[0],
      }),
      201,
    );
    await ok(
      send("PATCH", `/tasks/${task}`, "anna", { version, assignee: ids.ben }),
    );
    await settle();
    const [{ id }] = (await listed("ben")).data as [Listed];
    expect(await phone.messages()).toEqual([
      {
        id,
        title: "Konto anna",
        body: "Dir zugewiesen: „Dach decken“",
        url: `/hinweise/${id}`,
        badge: 1,
      },
    ]);
    const { headers } = (await phone.received())[0]!;
    expect(headers.topic).toBe(id.replaceAll("-", ""));
    expect(Number(headers.ttl)).toBeGreaterThan(80_000);
    expect(headers.authorization).toContain(`k=${publicKey}`);
    expect(await other.received()).toEqual([]);

    const path = `/hinweise/${id}`;
    for (const n of others) {
      expect(await open(path, n), n).toEqual({ status: 303, to: "/hinweise" });
    }
    expect((await open(path, "ben", { Purpose: "prefetch" })).status).toBe(503);
    expect(isUnread(id)).toBe("t");
    expect(await open(path, "ben")).toEqual({
      status: 303,
      to: `/workspaces/${ws.own}/projekte/${project}/aufgaben/${task}`,
    });
    expect(isUnread(id)).toBe("f");
  });

  it("follows the settings of its own event", async () => {
    const phone = await phoneOf("ben");
    await choose("ben", "comment", { inApp: false, onPhone: true });
    await choose("ben", "new_task", { inApp: false });
    const task = addTask();
    const statusOnly = tell("ben", "status", task);
    const phoneOnly = tell("ben", "comment", addTask());
    const nowhere = tell("ben", "new_task", addTask());
    await settle();
    expect(await phone.messages()).toMatchObject([
      { id: phoneOnly, body: "Neuer Kommentar: „Dach“" },
    ]);
    const { data, unread } = await listed("ben");
    expect(data.map(({ id }) => id)).toEqual([statusOnly]);
    expect(unread).toBe(1);
    expect(await ok(send("POST", `${NOTIFICATIONS}/read`, "ben", {}))).toEqual({
      marked: 1,
    });
    expect([phoneOnly, nowhere].map(isUnread)).toEqual(["t", "t"]);
    // From the phone it can still be opened.
    expect((await open(`/hinweise/${phoneOnly}`, "ben")).to).toContain(
      "/aufgaben/",
    );
    expect(isUnread(phoneOnly)).toBe("f");
  });

  it("that grows goes where its newest event goes", async () => {
    const phone = await phoneOf("ben");
    await choose("ben", "comment", { inApp: false, onPhone: true });
    const task = addTask();
    /** As the worker does, with its own function. */
    const add = async (event: string) => {
      sql(
        `SELECT app.add_notification('${ids.ben}', '${event}', '${task}', NULL, NULL, '${ids.anna}', NULL, clock_timestamp())`,
      );
      await settle();
    };
    await add("comment");
    await add("comment");
    expect(await listedIds("ben")).toEqual([]);
    expect(await phone.messages()).toMatchObject([
      { body: "Neuer Kommentar: „Dach“" },
      { body: "Neuer Kommentar (2 Ereignisse): „Dach“" },
    ]);
    const [first, second] = (await phone.messages()) as { id: string }[];
    expect(second!.id).toBe(first!.id);

    // Only for the app: it shows from now on, and the phone hears nothing.
    await add("status");
    expect((await listed("ben")).data).toMatchObject([
      { id: first!.id, count: 3, events: ["comment", "status"] },
    ]);
    // For the phone again: it does not disappear.
    await add("comment");
    expect(await listedIds("ben")).toEqual([first!.id]);
    expect(await phone.received()).toHaveLength(3);

    // Reading tells nothing.
    await ok(send("POST", `${NOTIFICATIONS}/read`, "ben", {}));
    await settle();
    expect(await phone.received()).toHaveLength(3);
  });

  it("is sent once for events that come together", async () => {
    const phone = await phoneOf("ben");
    const task = addTask();
    const add = `SELECT app.add_notification('${ids.ben}', 'assignment', '${task}', NULL, NULL, '${ids.anna}', NULL, clock_timestamp())`;
    together(add, add, add);
    await settle();
    expect(await phone.messages()).toMatchObject([
      { body: "Dir zugewiesen (3 Ereignisse): „Dach“" },
    ]);
  });

  it("only for the phone shows in the app while there is no device", async () => {
    await choose("ben", "assignment", { inApp: false });
    const without = tell("ben", "assignment", addTask());
    expect(await listedIds("ben")).toEqual([without]);

    const phone = await phoneOf("ben");
    const sent = tell("ben", "assignment", addTask());
    await settle();
    expect(await listedIds("ben")).toEqual([without]);
    expect(await phone.messages()).toMatchObject([{ id: sent }]);

    await ok(send("DELETE", `${DEVICES}/${phone.device.id}`, "ben"), 204);
    const after = tell("ben", "assignment", addTask());
    await settle();
    expect(await phone.received()).toHaveLength(1);
    expect(await listedIds("ben")).toEqual([after, without]);
  });

  it("names nobody without the right to see the history, and never what was written", async () => {
    const phone = await phoneOf("rita");
    await choose("rita", "status", { onPhone: true });
    await choose("rita", "comment", { onPhone: true });
    tell("rita", "status", addTask(null));
    await settle();
    // Who only reads cannot be responsible, but watch.
    const task = addTask(null, "Keller");
    await ok(
      send("PUT", `/tasks/${task}/watch`, "rita", { state: "watching" }),
    );
    await ok(
      send("POST", `/tasks/${task}/comments`, "anna", {
        body: `geheim-${run}`,
      }),
      201,
    );
    await settle();
    const messages = await phone.messages();
    expect(messages).toMatchObject([
      { title: "Qatlas One", body: "Status geändert: „Dach“" },
      { title: "Konto anna", body: "Neuer Kommentar: „Keller“" },
    ]);
    expect(JSON.stringify(messages)).not.toContain("geheim");
  });

  it("about much that was deleted goes to an owner without a title of it", async () => {
    const phone = await phoneOf("ben");
    const role = (key: string, ...who: Name[]) =>
      `UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')
        WHERE workspace_id = '${ws.own}' AND user_id IN (${who.map((n) => `'${ids[n]}'`).join(",")})`;
    const discard = (minutes: number, objects: number) =>
      together(`WITH entry AS (
  INSERT INTO app.audit_entry (line_id, line_key, starts_line, workspace_id, action, place_id, actor, account_id, channel,
                               object_kind, is_final, objects, at)
  VALUES (gen_random_uuid(), gen_random_uuid(), true, '${ws.own}', 'deleted', '${project}', 'person', '${ids.anna}', 'app',
          'task', false, ${objects}, now() - interval '${minutes} minutes') RETURNING id, workspace_id, place_id)
INSERT INTO app.audit_item (entry_id, workspace_id, place_id, object_id, title, title_id)
  SELECT e.id, e.workspace_id, e.place_id, o.id, 'geheim', o.id
    FROM entry e, (SELECT gen_random_uuid() AS id FROM generate_series(1, ${objects})) o`);
    const count = async (messages: number) => {
      const got = await waitFor(
        phone.messages,
        (all) => all.length >= messages,
        60_000,
        200,
      );
      expect(got).toHaveLength(messages);
      return got;
    };
    // With a second one, because the last owner stays.
    sql(role("owner", "anna", "ben"));
    try {
      discard(6, 50);
      discard(3, 62);
      const [message] = await count(1);
      expect(message).toEqual({
        id: expect.any(String),
        title: "Konto anna",
        body: expect.stringMatching(
          /^hat innerhalb von \d Minuten 112 Inhalte im Projekt „Haus“ gelöscht\. Ab wann Qatlas One das meldet, .*„Protokoll einstellen“ ein$/,
        ),
        url: expect.stringMatching(/^\/hinweise\//),
        badge: 1,
      });
      const { url, id } = message as { url: string; id: string };
      const line = sql(
        `SELECT line_id FROM app.audit_alert_line l JOIN app.audit_alert a ON a.id = l.alert_id
          WHERE a.workspace_id = '${ws.own}' ORDER BY l.contents DESC LIMIT 1`,
      );
      expect(await open(url, "ben")).toEqual({
        status: 303,
        to: `/workspaces/${ws.own}/protokoll?vorgang=${line}`,
      });
      expect(isUnread(id)).toBe("f");

      // Without the right by then it stays here.
      together(
        role("member", "ben"),
        `UPDATE app.notification SET read_at = NULL, count = count + 1 WHERE id = '${id}'`,
      );
      await settle();
      await count(1);
      expect(await listedIds("ben")).toEqual([]);
    } finally {
      // The other tests know no owner.
      together(
        "SET LOCAL session_replication_role = replica",
        role("member", "anna", "ben"),
      );
    }
  });

  it("stays here when it is read, unwanted, out of sight or without its device by then", async () => {
    const session = addSession("ben");
    const phone = await phoneOf(session);
    await choose("ben", "assignment", { inApp: false });
    const membership = `FROM app.place_member WHERE place_id = '${project}' AND user_id = '${ids.ben}'`;
    const role = sql(`SELECT role_id ${membership}`);

    // Each in the transaction of the event, so before the worker hears of it.
    const task = addTask();
    const read = randomUUID();
    together(
      happened(read, "ben", "assignment", task),
      `UPDATE app.notification SET read_at = now() WHERE id = '${read}'`,
    );
    const trashed = addTask();
    tell(
      "ben",
      "assignment",
      trashed,
      `UPDATE app.task SET deleted_at = now() WHERE id = '${trashed}'`,
    );
    const unwanted = tell(
      "ben",
      "assignment",
      addTask(),
      `UPDATE app.notification_setting SET on_phone = false WHERE account_id = '${ids.ben}'`,
    );
    await settle();
    expect(inApp(unwanted)).toBe("f");
    await choose("ben", "assignment", { inApp: false, onPhone: true });

    const hidden = tell("ben", "assignment", addTask(), `DELETE ${membership}`);
    await settle();
    expect(await listed("ben")).toMatchObject({ data: [], unread: 0 });
    sql(
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
       VALUES ('${project}', '${ws.own}', 'project', '${ids.ben}', '${role}')`,
    );
    // It was told nowhere, so it shows once access returns.
    expect(await listedIds("ben")).toEqual([hidden]);

    const signedOut = tell(
      "ben",
      "assignment",
      addTask(),
      `DELETE FROM app.auth_session WHERE id = '${session.id}'`,
    );
    await settle();
    expect(await listedIds("ben")).toEqual([signedOut, hidden]);
    expect(await phone.received()).toEqual([]);
  });
});

describe("a push service", () => {
  it("that does not know the device any more ends it", async () => {
    const phone = await phoneOf("ben", "gone");
    await choose("ben", "assignment", { inApp: false });
    const id = tell("ben", "assignment", addTask());
    await settle();
    expect(await phone.received()).toHaveLength(1);
    expect(await devices("ben")).toEqual([]);
    expect(await listedIds("ben")).toEqual([id]);
  });

  it("that fails once gets the message with the next attempt", async () => {
    const phone = await phoneOf("ben", "later");
    await choose("ben", "assignment", { inApp: false });
    const id = tell("ben", "assignment", addTask());
    await settle("due");
    expect(waiting(id)).toBe("1");
    expect(await phone.received()).toEqual([]);

    await settle();
    expect(await phone.messages()).toMatchObject([{ id }]);
    expect(await listedIds("ben")).toEqual([]);
  });

  it("with a fault is asked again, and in the end the app shows it", async () => {
    const phone = await phoneOf("ben", "fail");
    await choose("ben", "assignment", { inApp: false });
    const id = tell("ben", "assignment", addTask());
    await settle("due");
    expect(waiting(id)).toBe("1");
    expect(await listedIds("ben")).toEqual([]);

    hurry(id, 4);
    await settle();
    expect(await phone.received()).toHaveLength(2);
    expect(waiting(id)).toBe("");
    expect(await listedIds("ben")).toEqual([id]);
    expect(await devices("ben")).toHaveLength(1);
  });

  it("is not reached at a private address behind a name or a redirect", async () => {
    const blocked = {
      ...newPhone().subscription,
      endpoint: `https://blocked.test:8443/ok/${randomUUID()}`,
    };
    await ok(send("POST", DEVICES, "ben", blocked), 201);
    const moved = await phoneOf("rita", "redirect");
    const id = tell("ben", "assignment", addTask());
    tell("rita", "assignment", addTask());
    await settle("due");
    expect(waiting(id)).toBe("1");
    // Once at the first address, and not where it leads.
    expect(await moved.received()).toHaveLength(1);
  });
});

describe("the key of the instance", () => {
  const useKey = (key: string) =>
    expect(asRole(`SELECT app.use_push_key(${key});`)).toBe("");

  it("ends the devices of another one when it changes", async () => {
    const phone = await phoneOf("ben");
    try {
      useKey("'anderer'");
      expect(await devices("ben")).toEqual([]);
      // The app has another one than the worker, so nobody can sign up.
      expect((await settings("ben")).pushPublicKey).toBeNull();
      await refused(
        send("POST", DEVICES, "ben", phone.subscription),
        409,
        "conflict",
      );
    } finally {
      useKey(`'${publicKey}'`);
    }
    await signUp("ben", phone);
  });

  it("may be missing: the worker starts and everything shows in the app", async () => {
    const phone = await phoneOf("ben");
    await choose("ben", "assignment", { inApp: false });
    // The shell wins over secrets.env.
    const restart = () =>
      compose(["up", "-d", "--no-deps", "--wait", "worker"]);
    const before = process.env.VAPID_PRIVATE_KEY;
    process.env.VAPID_PRIVATE_KEY = "";
    try {
      restart();
      expect((await settings("ben")).pushPublicKey).toBeNull();
      const id = tell("ben", "assignment", addTask());
      expect(await listedIds("ben")).toEqual([id]);
      await settle();
    } finally {
      if (before === undefined) delete process.env.VAPID_PRIVATE_KEY;
      else process.env.VAPID_PRIVATE_KEY = before;
      restart();
    }
    // The same key as before, so the device still counts.
    expect((await settings("ben")).pushPublicKey).toBe(publicKey);
    expect(await phone.received()).toEqual([]);
    const id = tell("ben", "assignment", addTask());
    await settle();
    expect(await phone.messages()).toMatchObject([{ id }]);
  });
});
