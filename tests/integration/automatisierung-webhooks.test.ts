import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import type { Webhook, WebhookDelivery, WebhookMessage } from "@/lib/webhooks";
import { WEBHOOK_PAYLOAD_VERSION } from "@/lib/webhooks/rules";
import { missingFields } from "../compat/shape";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Webhooks from the change of a task to the receiver of compose.ci.yaml, through the API and the
// worker. Everything is created and removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the project
  "boss", // owner of the workspace, also reaches the hidden project
  "reader", // reads the project
  "outsider", // in no workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const token = { id: randomUUID(), ...createApiTokenValue() }; // of the owner
const managerToken = { id: randomUUID(), ...createApiTokenValue() };
const cookies = {} as Record<Name, string>;
const workspace = randomUUID();
const project = randomUUID();
const hiddenProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const NETWORKS = "key = 'webhooks.allowed_networks'";
/** The setting of the stack before this file, empty without a row. */
let networksBefore = "";

const RECEIVER = `http://127.0.0.1:${process.env.CI_WEBHOOK_PORT ?? "8090"}`;
/** The address of the receiver as the worker sees it. The query must not appear in any log. */
const QUERY = `geheim-${run}`;
const target = (kind: string, key: string) =>
  `http://webhook-receiver:8080/${kind}/${key}-${run}?k=${QUERY}`;

type Who = Name | "agent" | "managerToken";
const send = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  who: Who,
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(path, baseUrl), {
    method,
    headers: {
      ...(who === "agent" || who === "managerToken"
        ? {
            Authorization: `Bearer ${(who === "agent" ? token : managerToken).token}`,
          }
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
}

const WEBHOOKS = `/api/v1/projects/${project}/webhooks`;
type Created = Webhook & { secret: string | null };
const create = async (url: string, events: string[], who: Who = "manager") =>
  ok<Created>(await send("POST", WEBHOOKS, who, { url, events }), 201);
const change = (hook: Webhook, body: object, who: Who = "manager") =>
  send("PATCH", `${WEBHOOKS}/${hook.id}`, who, {
    version: hook.version,
    ...body,
  });
const read = async (hook: Webhook) =>
  (
    await ok<{ data: Webhook[] }>(
      await send(
        "GET",
        `${WEBHOOKS}?fields=id,active,pauseReason,version,account`,
        "manager",
      ),
    )
  ).data.find(({ id }) => id === hook.id)!;
const log = async (hook: Webhook) =>
  (
    await ok<{ data: WebhookDelivery[] }>(
      await send("GET", `${WEBHOOKS}/${hook.id}/deliveries`, "manager"),
    )
  ).data;
/** The log once its last entry is as expected. */
const logUntil = (hook: Webhook, done: (last: WebhookDelivery) => boolean) =>
  waitFor(
    () => log(hook),
    ([last]) => last !== undefined && done(last),
    20_000,
    300,
  );

type Received = { headers: Record<string, string>; body: string };
const receivedBy = async (key: string): Promise<Received[]> =>
  (await fetch(`${RECEIVER}/received/${key}-${run}`)).json();
const arrived = (key: string, count = 1) =>
  waitFor(
    () => receivedBy(key),
    (all) => all.length >= count,
    20_000,
    300,
  );
const message = ({ body }: Received) => JSON.parse(body) as WebhookMessage;

/** What the published sample of this type holds and the message lacks. */
const lacking = (type: string, received: Received) => {
  const samples = JSON.parse(
    readFileSync(
      new URL(
        `../compat/webhooks/v${WEBHOOK_PAYLOAD_VERSION}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  ) as WebhookMessage[];
  const sample = samples.find((entry) => entry.type === type);
  return missingFields(sample, message(received));
};

type Task = { id: string; version: number };
const createTask = async (title: string, place = project) =>
  ok<Task>(
    await send("POST", `/api/v1/projects/${place}/tasks`, "agent", { title }),
    201,
  );
/** Lets every wait of the webhook be over, as if the time had passed. */
const skipWait = (hook: Webhook, failures?: number) =>
  sql(`UPDATE app.webhook SET retry_at = now()${failures === undefined ? "" : `, failures = ${failures}`} WHERE id = '${hook.id}';
UPDATE app.webhook_delivery SET next_attempt_at = now() WHERE webhook_id = '${hook.id}' AND status = 'pending';
UPDATE app.job SET run_at = now() WHERE type = 'webhooks.deliver' AND status = 'queued' AND payload ->> 'webhookId' = '${hook.id}'`);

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
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-webhooks-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Webhooks ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${workspace}', '${ids.manager}', ${role("member")}), ('${workspace}', '${ids.reader}', ${role("member")}),
  ('${workspace}', '${ids.boss}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${workspace}', 'Sichtbar'), ('${hiddenProject}', '${workspace}', 'Verborgen ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${workspace}', '${ids.manager}', ${role("project_manager")}),
  ('${project}', '${workspace}', '${ids.boss}', ${role("project_manager")}),
  ('${project}', '${workspace}', '${ids.reader}', ${role("project_viewer")}),
  ('${hiddenProject}', '${workspace}', '${ids.boss}', ${role("project_manager")});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${token.id}', '${ids.boss}', 'Agent ${run}', '${token.hash}', '${token.displayPrefix}'),
  ('${managerToken.id}', '${ids.manager}', 'Verwalter ${run}', '${managerToken.hash}', '${managerToken.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");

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
     INSERT INTO app.instance_setting (key, value) VALUES ('webhooks.allowed_networks', '["${receiver}/32"]')
     ON CONFLICT (key) DO UPDATE SET value = excluded.value
     RETURNING (SELECT value FROM before)`,
  );
});

afterAll(() => {
  const restore = networksBefore
    ? `UPDATE app.instance_setting SET value = '${networksBefore}' WHERE ${NETWORKS};`
    : `DELETE FROM app.instance_setting WHERE ${NETWORKS};`;
  const out = psqlSession(
    "postgres",
    `${restore}
DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (${userList}, '${token.id}', '${managerToken.id}');
DELETE FROM app.job WHERE type = 'webhooks.deliver'
   AND payload ->> 'webhookId' IN (SELECT id::text FROM app.webhook WHERE workspace_id = '${workspace}');
DELETE FROM app.workspace WHERE id = '${workspace}';
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("managing", () => {
  it("is for managers, not for a token without the right, and the secret is shown once", async () => {
    const body = { url: target("ok", "secret"), events: ["task.deleted"] };
    await refusal(
      await send("POST", WEBHOOKS, "reader", body),
      403,
      "forbidden",
    );
    await refusal(
      await send("POST", WEBHOOKS, "outsider", body),
      404,
      "not_found",
    );
    for (const method of ["GET", "POST"] as const) {
      await refusal(
        await send(
          method,
          WEBHOOKS,
          "managerToken",
          method === "POST" ? body : undefined,
        ),
        403,
        "token_right_missing",
      );
    }

    const key = { "Idempotency-Key": randomUUID() };
    const first = await ok<Created>(
      await send("POST", WEBHOOKS, "manager", body, key),
      201,
    );
    expect(first).toMatchObject({ active: true, account: { id: ids.manager } });
    expect(first.secret).toMatch(/^whsec_/);
    const again = await send("POST", WEBHOOKS, "manager", body, key);
    expect(await ok<Created>(again, 201)).toEqual({ ...first, secret: null });
    const secret = first.secret!.slice(6);
    expect(
      sql(`SELECT (SELECT count(*) FROM app.idempotency_key WHERE response_body LIKE '%${secret}%'),
                  (SELECT count(*) FROM app.webhook WHERE secret LIKE '%${secret}%')`),
    ).toBe("0|0");

    // The database keeps a token without the right out as well.
    const visible = (acting: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT set_config('buketz.acting_account', '${ids.manager}', true), set_config('buketz.acting_token', '${acting}', true) \\g /dev/null
SELECT count(*) FROM app.webhook; COMMIT;`,
      );
    expect(visible("")).toBe("1");
    expect(visible(managerToken.id)).toBe("0");

    await refusal(
      await change({ ...first, version: 9 }, { active: false }),
      409,
      "version_conflict",
    );
    const removed = await send(
      "DELETE",
      `${WEBHOOKS}/${first.id}`,
      "manager",
      undefined,
      { "If-Match": `"${first.version}"` },
    );
    expect(removed.status).toBe(204);
  });

  it("refuses private addresses, which the instance has not allowed", async () => {
    for (const url of [
      "http://127.0.0.1:3000/",
      "http://localhost/",
      "http://10.0.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::ffff:127.0.0.1]/",
      "https://user:pass@example.com/",
    ]) {
      await refusal(
        await send("POST", WEBHOOKS, "manager", {
          url,
          events: ["task.created"],
        }),
        400,
        "invalid_request",
      );
    }
  });
});

describe("delivering", () => {
  it("sends a change of the status once and signed, and nothing about hidden projects", async () => {
    const hook = await create(target("ok", "status"), [
      "task.status_changed",
      "task.updated",
      "comment.created",
    ]);
    const task = await createTask(`Titel ${run}`);
    const hidden = await createTask(`Verborgen ${run}`, hiddenProject);
    const done = sql(
      `SELECT id FROM app.task_status WHERE workspace_id = '${workspace}' AND category = 'done' LIMIT 1`,
    );
    await ok(
      await send(
        "PUT",
        `/api/v1/tasks/${task.id}/blocked-by/${hidden.id}`,
        "agent",
      ),
    );
    await ok(
      await send("PATCH", `/api/v1/tasks/${task.id}`, "agent", {
        version: task.version,
        status: done,
      }),
    );
    await ok(
      await send("POST", `/api/v1/tasks/${task.id}/comments`, "boss", {
        body: "Fertig",
      }),
      201,
    );

    const [first, second, ...more] = await arrived("status", 2);
    expect(more).toEqual([]);
    const { headers, body } = first!;
    const key = Buffer.from(hook.secret!.slice(6), "base64");
    expect(headers["webhook-signature"]).toBe(
      `v1,${createHmac("sha256", key)
        .update(
          `${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`,
        )
        .digest("base64")}`,
    );
    expect(
      Math.abs(Date.now() / 1000 - Number(headers["webhook-timestamp"])),
    ).toBeLessThan(60);
    expect(message(first!)).toMatchObject({
      version: 1,
      id: headers["webhook-id"],
      type: "task.status_changed",
      data: {
        project: { id: project, name: "Sichtbar" },
        task: { id: task.id, status: { id: done, category: "done" } },
        actor: { type: "agent", tokenName: `Agent ${run}` },
        changes: [{ field: "status", newValue: done }],
      },
    });
    expect(message(second!)).toMatchObject({
      type: "comment.created",
      data: {
        actor: { type: "account", tokenName: null },
        comment: { body: "Fertig" },
      },
    });
    expect(lacking("task.status_changed", first!)).toEqual([]);
    expect(lacking("comment.created", second!)).toEqual([]);
    expect(first!.body + second!.body).not.toContain(hidden.id);
    const entries = await logUntil(hook, (last) => last.status !== "pending");
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        status: "delivered",
        attempts: 1,
        responseStatus: 200,
      });
    }
  });

  it("raises nothing for a change that is rolled back, or inside an import", async () => {
    const hook = await create(target("ok", "rollback"), ["task.created"]);
    const path = `/api/v1/projects/${project}/tasks`;
    await ok(
      await send("POST", "/api/v1/batch", "agent", {
        operations: [
          {
            atomic: true,
            operations: [
              { method: "POST", path, body: { title: "Nie" } },
              { method: "POST", path, body: { title: "" } },
            ],
          },
        ],
      }),
    );
    const task = await createTask("Doch");
    const out = psqlSession(
      "buketz_app",
      `BEGIN; SELECT set_config('buketz.acting_account', '${ids.boss}', true), set_config('buketz.webhooks', 'off', true) \\g /dev/null
INSERT INTO app.task_history (task_id, workspace_id, field) VALUES ('${task.id}', '${workspace}', 'created'); COMMIT;`,
    );
    expect(out).toBe("");
    const [only] = await arrived("rollback");
    expect(message(only!)).toMatchObject({ data: { task: { id: task.id } } });
    expect(lacking("task.created", only!)).toEqual([]);
    expect(await log(hook)).toHaveLength(1);
  });

  it("tries again after an error and pauses when nothing gets through", async () => {
    const hook = await create(target("fail", "error"), ["task.created"]);
    await createTask(`Fehler ${run}`);
    const [failed] = await logUntil(hook, ({ attempts }) => attempts === 1);
    expect(failed).toMatchObject({
      status: "pending",
      responseStatus: 500,
      error: "status",
    });
    skipWait(hook, 9);
    const paused = await waitFor(
      () => read(hook),
      ({ active }) => !active,
      20_000,
      300,
    );
    expect(paused.pauseReason).toBe("failing");
    const [first, second, ...more] = await receivedBy("error");
    expect(more).toEqual([]);
    expect(second!.headers["webhook-id"]).toBe(first!.headers["webhook-id"]);
    expect(second!.body).toBe(first!.body);
    expect(
      sql(
        `SELECT count(payload) FROM app.webhook_delivery WHERE webhook_id = '${hook.id}'`,
      ),
    ).toBe("0");

    // A test also goes out while it is paused.
    const resumed = await ok<Webhook>(
      await change(paused, { url: target("ok", "error") }),
    );
    expect(resumed.active).toBe(false);
    await ok(
      await send("POST", `${WEBHOOKS}/${hook.id}/test`, "manager", {}),
      201,
    );
    const all = await arrived("error", 3);
    expect(message(all[2]!).type).toBe("webhook.test");
    expect(lacking("webhook.test", all[2]!)).toEqual([]);
  });

  it("reaches no private address through a name and follows no redirect", async () => {
    const blocked = await create("http://blocked.test:8080/ok/x", [
      "task.created",
    ]);
    const redirected = await create(target("redirect", "redirect"), [
      "task.created",
    ]);
    await createTask("Umweg");
    const attempted = ({ attempts }: WebhookDelivery) => attempts > 0;
    const [refused] = await logUntil(blocked, attempted);
    expect(refused).toMatchObject({ responseStatus: null, error: "address" });
    const [moved] = await logUntil(redirected, attempted);
    expect(moved).toMatchObject({ responseStatus: 302, error: "redirect" });
    expect(await receivedBy("redirect")).toHaveLength(1);
  });

  it("pauses when the account may not manage the project any more, until another one takes over", async () => {
    const hook = await create(target("ok", "access"), ["task.created"]);
    const member = `WHERE place_id = '${project}' AND user_id = '${ids.manager}'`;
    const setRole = (key: string) =>
      sql(
        `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}') ${member}`,
      );
    setRole("project_editor");
    try {
      await createTask("Ohne Recht");
      const state = () =>
        sql(
          `SELECT pause_reason, version FROM app.webhook WHERE id = '${hook.id}'`,
        );
      const paused = await waitFor(
        async () => state(),
        (value) => value.startsWith("access_lost"),
        20_000,
        300,
      );
      expect(paused).toBe("access_lost|2");
      const taken = await ok<Webhook>(
        await change({ ...hook, version: 2 }, { active: true }, "boss"),
      );
      expect(taken).toMatchObject({ active: true, account: { id: ids.boss } });
    } finally {
      setRole("project_manager");
    }
    const task = await createTask("Mit Recht");
    const [only, ...more] = await arrived("access");
    expect(more).toEqual([]);
    expect(message(only!)).toMatchObject({ data: { task: { id: task.id } } });
  });

  it("writes neither secrets nor content nor addresses to the logs", () => {
    const logs = compose([
      "logs",
      "--no-color",
      "--tail",
      "2000",
      "app",
      "worker",
    ]);
    for (const text of [QUERY, "whsec_", `Titel ${run}`, `answer of`]) {
      expect(logs).not.toContain(text);
    }
  });
});
