import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { BaseAutomation, BaseAutomationRun } from "@/lib/automations";
import { createApiTokenValue } from "@/lib/tokens/token";
import type {
  BaseWebhook,
  BaseWebhookEvent,
  BaseWebhookMessage,
  WebhookDelivery,
} from "@/lib/webhooks";
import { WEBHOOK_PAYLOAD_VERSION } from "@/lib/webhooks/rules";
import { missingFields } from "../compat/shape";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Webhooks of a base, from the change of an entry to the receiver of compose.ci.yaml, through the API and the
// worker. What webhooks of projects have in common with them is in automatisierung-webhooks.test.ts.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the first base alone
  "editor", // edits there: a member without project.manage
  "reader", // only sees the first base
  "boss", // owner of the workspace, manages both bases
  "foreign", // in no workspace
  "elsewhere", // manages a base of another workspace
] as const;
type Name = (typeof names)[number];
type Who = Name | "managerToken";
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const token = { id: randomUUID(), ...createApiTokenValue() }; // of the manager
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const bases = { a: randomUUID(), hidden: randomUUID(), foreign: randomUUID() };
const newTable = (base: string, name: string) => ({
  base,
  title: name,
  id: randomUUID(),
  name: randomUUID(),
  stock: randomUUID(),
});
type Table = ReturnType<typeof newTable>;
const wines = newTable(bases.a, "Weine");
const places = newTable(bases.a, "Orte");
const secrets = newTable(bases.hidden, "Geheim");
const list = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(",");
const accounts = list(Object.values(ids));
const workspaces = list(Object.values(ws));
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const NETWORKS = "key = 'webhooks.allowed_networks'";
let networksBefore = "";

const RECEIVER = `http://127.0.0.1:${process.env.CI_WEBHOOK_PORT ?? "8090"}`;
const target = (key: string) =>
  `http://webhook-receiver:8080/ok/${key}-base-${run}`;

const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  who: Who,
  body?: object,
  version?: number,
) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...(who === "managerToken"
        ? { Authorization: `Bearer ${token.token}` }
        : { Cookie: cookies[who], Origin: new URL(baseUrl).origin }),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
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

const webhooks = (base: string = bases.a) => `/bases/${base}/webhooks`;
const at = (hook: BaseWebhook) => `${webhooks(hook.baseId)}/${hook.id}`;
type Created = BaseWebhook & { secret: string | null };
const create = async (
  key: string,
  events: BaseWebhookEvent[],
  tableIds?: string[] | null,
  who: Who = "manager",
) =>
  ok<Created>(
    await send("POST", webhooks(), who, { url: target(key), events, tableIds }),
    201,
  );
const read = async (hook: BaseWebhook, who: Who = "boss") =>
  (
    await ok<{ data: BaseWebhook[] }>(
      await send(
        "GET",
        `${webhooks(hook.baseId)}?fields=id,active,pauseReason,version,account,tableIds`,
        who,
      ),
    )
  ).data.find(({ id }) => id === hook.id)!;
/** How many messages of the webhook there are in this state. */
const deliveries = (hook: BaseWebhook, state = "status = status") =>
  sql(
    `SELECT count(*) FROM app.webhook_delivery WHERE webhook_id = '${hook.id}' AND ${state}`,
  );

type Received = { headers: Record<string, string>; body: string };
const receivedBy = async (key: string): Promise<Received[]> =>
  (await fetch(`${RECEIVER}/received/${key}-base-${run}`)).json();
const arrived = (key: string, count = 1, timeout = 30_000) =>
  waitFor(
    () => receivedBy(key),
    (all) => all.length >= count,
    timeout,
    300,
  );
const message = ({ body }: Received) => JSON.parse(body) as BaseWebhookMessage;
type Changes = Extract<BaseWebhookMessage["data"], { changes: unknown }>;
const changesOf = (received: Received) => message(received).data as Changes;

const samples = JSON.parse(
  readFileSync(
    new URL(
      `../compat/webhooks/bases-v${WEBHOOK_PAYLOAD_VERSION}.json`,
      import.meta.url,
    ),
    "utf8",
  ),
) as BaseWebhookMessage[];
const isList = ({ data }: BaseWebhookMessage) =>
  "changes" in data && "added" in (data.changes[0] ?? {});
const isByRule = ({ type, data }: BaseWebhookMessage) =>
  type === "entry.changed" && "automation" in data && data.automation !== null;
/** What the published sample of this type holds and the message lacks. */
const lacking = (
  received: Received,
  like: (sample: BaseWebhookMessage) => boolean = () => true,
) => {
  const live = message(received);
  const sample = samples.find(
    (entry) => entry.type === live.type && like(entry),
  );
  expect(sample, live.type).toBeDefined();
  return missingFields(sample, live);
};

type Entry = { id: string; version: number; values: Record<string, unknown> };
const entries = ({ base, id }: Table) => `/bases/${base}/tables/${id}/entries`;
const addEntry = async (values: object, table = wines, who: Who = "boss") =>
  ok<Entry>(await send("POST", entries(table), who, { values }), 201);
const readEntry = async (id: string, table = wines) =>
  ok<Entry>(await send("GET", `${entries(table)}/${id}`, "boss"));
const changeEntry = async (
  id: string,
  values: object,
  table = wines,
  who: Who = "boss",
) =>
  ok<Entry>(
    await send("PATCH", `${entries(table)}/${id}`, who, {
      version: (await readEntry(id, table)).version,
      values,
    }),
  );
const many = async (list: object[], who: Who = "editor") =>
  (
    await ok<{ results: { status: number; id: string; version: number }[] }>(
      await send("POST", `${entries(wines)}/batch`, who, { entries: list }),
    )
  ).results;

const insertTable = (t: Table) => `
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${t.id}', '${ws.own}', '${t.base}', '${t.title}', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, number_format, position) VALUES
  ('${t.name}', '${ws.own}', '${t.base}', '${t.id}', 'Name', 'text', NULL, 1),
  ('${t.stock}', '${ws.own}', '${t.base}', '${t.id}', 'Bestand', 'number', 'plain', 2);`;
let doubled = "";
/** A link of wines to the hidden base. */
let hiddenLink = "";
const forgetRequests = () =>
  sql(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (${accounts}, '${token.id}')`);

beforeAll(async () => {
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
  const member = (base: string, n: Name, key: string, inWs = ws.own) =>
    `('${base}', '${inWs}', 'base', '${ids[n]}', ${role(`project_${key}`)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-base-webhooks-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Webhooks ${run}'), ('${ws.other}', 'Webhooks fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.manager}', ${role("member")}), ('${ws.own}', '${ids.editor}', ${role("member")}),
  ('${ws.own}', '${ids.reader}', ${role("member")}), ('${ws.own}', '${ids.boss}', ${role("owner")}),
  ('${ws.other}', '${ids.elsewhere}', ${role("member")});
INSERT INTO app.base (id, workspace_id, name) VALUES
  ('${bases.a}', '${ws.own}', 'Keller'), ('${bases.hidden}', '${ws.own}', 'Verborgen'), ('${bases.foreign}', '${ws.other}', 'Fremd');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    member(bases.a, "manager", "manager"),
    member(bases.a, "boss", "manager"),
    member(bases.a, "editor", "editor"),
    member(bases.a, "reader", "viewer"),
    member(bases.hidden, "boss", "manager"),
    member(bases.foreign, "elsewhere", "manager", ws.other),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${token.id}', '${ids.manager}', 'Verwalter ${run}', '${token.hash}', '${token.displayPrefix}');
${insertTable(wines)}${insertTable(places)}${insertTable(secrets)}`);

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

  const field = async (body: object) =>
    (
      await ok<{ id: string }>(
        await send(
          "POST",
          `/bases/${bases.a}/tables/${wines.id}/fields`,
          "boss",
          body,
        ),
        201,
      )
    ).id;
  doubled = await field({
    name: "Doppelt",
    type: "formula",
    formula: `{#${wines.stock}} * 2`,
  });
  hiddenLink = await field({
    name: "Geheimes",
    type: "link",
    link: {
      kind: "entry",
      tableId: secrets.id,
      multiple: true,
      otherSide: { name: "Weine", multiple: true },
    },
  });
});

// Every test starts without webhooks and rules.
afterEach(() => {
  sql(`DELETE FROM app.automation WHERE workspace_id IN (${workspaces});
DELETE FROM app.webhook WHERE workspace_id IN (${workspaces})`);
  forgetRequests();
});

afterAll(() => {
  forgetRequests();
  admin(`${
    networksBefore
      ? `UPDATE app.instance_setting SET value = '${networksBefore}' WHERE ${NETWORKS};`
      : `DELETE FROM app.instance_setting WHERE ${NETWORKS};`
  }
DELETE FROM app.workspace WHERE id IN (${workspaces});
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("managing", () => {
  it("is for managers of the base, not for a token without the right", async () => {
    const body = { url: target("rights"), events: ["entry.created"] };
    const own = await create("rights", ["entry.created"], [wines.id]);
    expect(own).toMatchObject({
      baseId: bases.a,
      tableIds: [wines.id],
      active: true,
      account: { id: ids.manager },
    });
    expect(own.secret).toMatch(/^whsec_/);
    const calls = [
      ["GET", webhooks(), undefined],
      ["GET", `${at(own)}/deliveries`, undefined],
      ["POST", webhooks(), body],
      ["PATCH", at(own), { version: own.version, active: false }],
      ["POST", `${at(own)}/test`, {}],
      ["DELETE", at(own), undefined],
    ] as const;
    for (const [who, status, code] of [
      ["editor", 403, "forbidden"],
      ["reader", 403, "forbidden"],
      ["foreign", 404, "not_found"],
      ["elsewhere", 404, "not_found"],
      ["managerToken", 403, "token_right_missing"],
    ] as const) {
      for (const [method, path, sent] of calls) {
        await refusal(
          await send(method, path, who, sent, own.version),
          status,
          code,
        );
      }
    }
    // Only found in its own base, and a base is no project.
    for (const path of [
      `${webhooks(bases.hidden)}/${own.id}/deliveries`,
      `/projects/${bases.a}/webhooks`,
    ]) {
      await refusal(await send("GET", path, "boss"), 404, "not_found");
    }
    // The policies hold the same without the operations.
    const visible = (n: Name, acting = "") =>
      psqlSession(
        "buketz_app",
        `SELECT set_config('buketz.acting_account', '${ids[n]}', false), set_config('buketz.acting_token', '${acting}', false) \\g /dev/null
SELECT count(*) FROM app.webhook WHERE id = '${own.id}';`,
      );
    expect(names.map((n) => visible(n))).toEqual([
      "1",
      "0",
      "0",
      "1",
      "0",
      "0",
    ]);
    expect(visible("manager", token.id)).toBe("0");

    const all = await ok<BaseWebhook>(
      await send("PATCH", at(own), "manager", {
        version: own.version,
        tableIds: null,
      }),
    );
    expect(all).toMatchObject({ tableIds: null, version: own.version + 1 });
    const removed = await send(
      "DELETE",
      at(own),
      "manager",
      undefined,
      all.version,
    );
    expect(removed.status).toBe(204);
  });

  it("tells which part cannot be used", async () => {
    const good = { url: target("never"), events: ["entry.created"] };
    for (const [body, field] of [
      [{ ...good, url: "http://127.0.0.1/" }, "url"],
      [{ ...good, tableIds: [secrets.id] }, "tableIds"],
      [{ ...good, tableIds: [] }, "tableIds"],
      [{ ...good, events: ["task.created"] }, "events.0"],
    ] as const) {
      const error = await refusal(
        await send("POST", webhooks(), "manager", body),
        400,
        "invalid_request",
      );
      expect(error.field, JSON.stringify(body)).toBe(field);
    }
  });
});

describe("the messages", () => {
  it("tell of a change once, with all of its fields, and count what is hidden", async () => {
    const hook = await create("change", ["entry.created", "entry.changed"]);
    await create("change-boss", ["entry.changed"], null, "boss");
    const secret = await addEntry(
      { [secrets.name]: `STRENG ${run}` },
      secrets,
      "boss",
    );
    const { id } = await addEntry({
      [wines.name]: "Riesling",
      [wines.stock]: 13,
      [hiddenLink]: [secret.id],
    });
    await changeEntry(id, {
      [wines.name]: "Silvaner",
      [wines.stock]: 11,
      [hiddenLink]: [],
    });
    // From the other end, which the manager does not see.
    const other = sql(
      `SELECT target_field_id FROM app.base_link WHERE field_id = '${hiddenLink}'`,
    );
    await changeEntry(secret.id, { [other]: [id] }, secrets);

    const [created, changed, linked, ...more] = await arrived("change", 3);
    expect(more).toEqual([]);
    expect(changed!.headers["webhook-signature"]).toBe(
      `v1,${createHmac("sha256", Buffer.from(hook.secret!.slice(6), "base64"))
        .update(
          `${changed!.headers["webhook-id"]}.${changed!.headers["webhook-timestamp"]}.${changed!.body}`,
        )
        .digest("base64")}`,
    );
    const about = {
      base: { id: bases.a, name: "Keller" },
      table: { id: wines.id, name: "Weine" },
      actor: {
        type: "account",
        tokenName: null,
        account: { id: ids.boss, name: "boss" },
      },
      automation: null,
    };
    expect(message(created!)).toMatchObject({
      version: 1,
      type: "entry.created",
      data: { ...about, entry: { id, name: "Riesling" }, changes: [] },
    });
    const gone = {
      field: { id: hiddenLink, name: "Geheimes" },
      added: [],
      removed: [],
      hidden: { added: 0, removed: 1 },
    };
    expect(message(changed!)).toMatchObject({
      type: "entry.changed",
      data: { ...about, entry: { id, name: "Silvaner" } },
    });
    expect(changesOf(changed!).changes).toEqual([
      {
        field: { id: wines.name, name: "Name" },
        oldValue: "Riesling",
        newValue: "Silvaner",
      },
      {
        field: { id: wines.stock, name: "Bestand" },
        oldValue: 13,
        newValue: 11,
      },
      { field: { id: doubled, name: "Doppelt" }, oldValue: 26, newValue: 22 },
      gone,
    ]);
    expect(changesOf(linked!).changes).toEqual([
      { ...gone, hidden: { added: 1, removed: 0 } },
    ]);
    for (const { body } of [created!, changed!, linked!]) {
      expect(body).not.toContain(secret.id);
      expect(body).not.toContain("STRENG");
    }
    expect(lacking(created!)).toEqual([]);
    expect(lacking(linked!, isList)).toEqual([]);

    // Whoever sees the other base is told which one.
    const [seen] = await arrived("change-boss", 2);
    expect(changesOf(seen!).changes.at(-1)).toEqual({
      ...gone,
      removed: [secret.id],
      hidden: { added: 0, removed: 0 },
    });
  });

  it("tell of the trash and of comments, and nothing of what is taken back", async () => {
    const hook = await create("trash", [
      "entry.changed",
      "entry.deleted",
      "entry.restored",
      "entry.commented",
    ]);
    const { id } = await addEntry({
      [wines.name]: "Dornfelder",
      [wines.stock]: 1,
    });
    const path = `${entries(wines)}/${id}`;
    // Refused as a whole.
    await ok(
      await send("POST", "/batch", "editor", {
        operations: [
          {
            atomic: true,
            operations: [
              {
                method: "PATCH",
                path: `/api/v1${path}`,
                body: { version: 1, values: { [wines.stock]: 2 } },
              },
              {
                method: "PATCH",
                path: `/api/v1${path}`,
                body: { version: 1, values: { [wines.stock]: "x" } },
              },
            ],
          },
        ],
      }),
    );
    // There and back again within one transaction.
    await ok(
      await send("POST", "/batch", "editor", {
        operations: [
          {
            atomic: true,
            operations: [5, 1].map((stock, n) => ({
              method: "PATCH",
              path: `/api/v1${path}`,
              body: { version: n + 1, values: { [wines.stock]: stock } },
            })),
          },
        ],
      }),
    );
    await ok(
      await send("POST", `${path}/comments`, "managerToken", {
        body: "Fertig",
      }),
      201,
    );
    const { version } = await readEntry(id);
    const deleted = await ok<{ version: number }>(
      await send("DELETE", path, "editor", undefined, version),
    );
    await ok(
      await send("POST", `${path}/restore`, "editor", {
        version: deleted.version,
      }),
    );
    const all = await arrived("trash", 3);
    expect(all.map((one) => message(one).type).sort()).toEqual([
      "entry.commented",
      "entry.deleted",
      "entry.restored",
    ]);
    for (const one of all) expect(lacking(one)).toEqual([]);
    const comment = all.find((one) => message(one).type === "entry.commented")!;
    expect(message(comment).data).toMatchObject({
      entry: { id, name: "Dornfelder" },
      actor: {
        type: "agent",
        tokenName: `Verwalter ${run}`,
        account: { id: ids.manager },
      },
      comment: { body: "Fertig" },
    });
    expect(deliveries(hook)).toBe("3");

    await ok(await send("POST", `${at(hook)}/test`, "manager", {}), 201);
    const test = (await arrived("trash", 4)).at(-1)!;
    expect(message(test)).toMatchObject({
      type: "webhook.test",
      data: { base: { id: bases.a, name: "Keller" } },
    });
    expect(lacking(test)).toEqual([]);
    const { data } = await ok<{ data: WebhookDelivery<BaseWebhookEvent>[] }>(
      await send("GET", `${at(hook)}/deliveries`, "manager"),
    );
    expect(data).toHaveLength(4);
  });

  it("are only about the chosen tables, also once one of them is gone", async () => {
    const extra = newTable(bases.a, "Vorübergehend");
    admin(insertTable(extra));
    const hook = await create("tables", ["entry.created"], [extra.id]);
    await addEntry({}, wines);
    const { id } = await addEntry({}, extra);
    expect(message((await arrived("tables"))[0]!).data).toMatchObject({
      table: { id: extra.id },
      entry: { id },
    });

    const path = `/bases/${bases.a}/tables/${extra.id}`;
    const { version } = await ok<{ version: number }>(
      await send("GET", path, "manager"),
    );
    // The entries go with the table, without a message for each.
    const all = await create("tables-all", ["entry.deleted", "entry.restored"]);
    const gone = await ok<{ version: number }>(
      await send("DELETE", path, "manager", undefined, version),
    );
    expect((await read(hook)).tableIds).toEqual([extra.id]);
    await ok(
      await send("POST", `${path}/restore`, "manager", {
        version: gone.version,
      }),
    );
    await addEntry({}, extra);
    await arrived("tables", 2);
    expect(deliveries(all)).toBe("0");

    // For good: from then on it tells of nothing instead of everything.
    admin(`DELETE FROM app.base_table_with_trash WHERE id = '${extra.id}';`);
    expect(await read(hook)).toMatchObject({ active: true, tableIds: [] });
    await addEntry({}, wines);
    expect(deliveries(hook)).toBe("2");
  });

  it("name every one of 1,000 entries once and hold up nobody else", async () => {
    const created = await many(
      Array.from({ length: 1000 }, (_, n) => ({
        values: { [wines.name]: `W ${n}`, [wines.stock]: n },
      })),
    );
    forgetRequests();
    const hook = await create("many", ["entry.created", "entry.changed"]);
    const one = await create("one", ["entry.changed"], [places.id]);
    const place = await addEntry({}, places);
    const changed = await many(
      created.map(({ id, version }) => ({
        id,
        version,
        values: { [wines.stock]: 5000 },
      })),
    );
    expect(changed.every(({ status }) => status === 200)).toBe(true);
    expect(deliveries(hook, "event = 'entry.changed'")).toBe("1000");
    await changeEntry(place.id, { [places.name]: "Rheingau" }, places);
    await arrived("one");
    // The 1,000 are still on their way.
    expect(Number(deliveries(hook, "status = 'pending'"))).toBeGreaterThan(0);
    expect(deliveries(one)).toBe("1");

    const about = (await arrived("many", 1002, 180_000)).filter(
      (received) => changesOf(received).table.id === wines.id,
    );
    expect(about).toHaveLength(1000);
    expect(
      new Set(about.map((received) => changesOf(received).entry.id)),
    ).toEqual(new Set(created.map(({ id }) => id)));
    expect(lacking(about[0]!)).toEqual([]);
  }, 300_000);
});

describe("a rule", () => {
  it("calls a webhook of its base, and what it changes is told with its name", async () => {
    const called = await create("called", ["entry.deleted"], [places.id]);
    await create("told", ["entry.changed"]);
    const rule = async (trigger: object, action: object) =>
      ok<BaseAutomation>(
        await send("POST", `/bases/${bases.a}/automations`, "manager", {
          trigger,
          action,
        }),
        201,
      );
    const created = { type: "entry.created", tableId: wines.id };
    const calls = await rule(created, {
      type: "call_webhook",
      webhookId: called.id,
    });
    const sets = await rule(created, {
      type: "set_field",
      fieldId: wines.name,
      value: "Geprüft",
    });
    const { id } = await addEntry({ [wines.name]: "Neu" });

    const [triggered] = await arrived("called");
    expect(message(triggered!)).toMatchObject({
      type: "automation.triggered",
      data: {
        base: { id: bases.a },
        table: { id: wines.id },
        entry: { id },
        actor: { account: { id: ids.manager } },
        automation: { id: calls.id },
      },
    });
    expect(lacking(triggered!)).toEqual([]);
    const [told] = await arrived("told");
    expect(changesOf(told!)).toMatchObject({
      actor: { account: { id: ids.manager } },
      automation: { id: sets.id },
      changes: [{ oldValue: "Neu", newValue: "Geprüft" }],
    });
    expect(lacking(told!, isByRule)).toEqual([]);

    // One of another base is none that the rule can name.
    const foreign = await ok<Created>(
      await send("POST", webhooks(bases.hidden), "boss", {
        url: target("never"),
        events: ["entry.created"],
      }),
      201,
    );
    const error = await refusal(
      await send("POST", `/bases/${bases.a}/automations`, "boss", {
        trigger: created,
        action: { type: "call_webhook", webhookId: foreign.id },
      }),
      400,
      "invalid_request",
    );
    expect(error.field).toBe("action");

    // Without its webhook the rule is halted.
    const { version } = await read(called);
    await send("DELETE", at(called), "manager", undefined, version);
    sql("SELECT app.tend_automations()");
    const path = `/bases/${bases.a}/automations/${calls.id}`;
    expect(
      await ok<BaseAutomation>(await send("GET", path, "manager")),
    ).toMatchObject({ active: false, pauseReason: "webhook_unavailable" });
    const { data } = await ok<{ data: BaseAutomationRun[] }>(
      await send("GET", `${path}/runs`, "manager"),
    );
    expect(data).toMatchObject([{ status: "done", reason: null }]);
  });
});

describe("what tells nothing", () => {
  it("is an import, and what the worker calculates anew", async () => {
    const hook = await create("silent", ["entry.created", "entry.changed"]);
    const { id } = await addEntry({ [wines.stock]: 3 });
    await arrived("silent");
    const inTransaction = (settings: string, statement: string) =>
      expect(
        psqlSession(
          "buketz_app",
          `BEGIN; SELECT ${settings} \\g /dev/null
${statement} \\g /dev/null
COMMIT;`,
        ),
      ).toBe("");
    // As muteWebhooks of an import does it.
    inTransaction(
      `set_config('buketz.acting_account', '${ids.boss}', true), set_config('buketz.webhooks', 'off', true)`,
      `SELECT * FROM app.create_base_entries('${wines.id}', '[{"id": "${randomUUID()}", "values": {}}]')`,
    );
    sql(
      `UPDATE app.base_entry_with_trash SET formula_revision = 0 WHERE id = '${id}'`,
    );
    inTransaction(
      "set_config('buketz.acting_account', '', true)",
      `SELECT app.keep_base_results('${wines.id}', (SELECT t.formula_revision FROM app.base_table_with_trash t WHERE t.id = '${wines.id}'),
  '[{"id": "${id}", "values": {"${doubled}": 99}, "errors": null}]')`,
    );
    expect(deliveries(hook)).toBe("1");
    expect(sql("SELECT count(*) FROM app.base_webhook_change")).toBe("0");
  });
});

describe("the rights of the account", () => {
  it("pause the webhook once they are gone, and rest with the base", async () => {
    const hook = await create("access", ["entry.created"]);
    const setRole = (key: string) =>
      sql(
        `UPDATE app.place_member SET role_id = ${role(key)} WHERE place_id = '${bases.a}' AND user_id = '${ids.manager}'`,
      );
    setRole("project_editor");
    try {
      await addEntry({});
      const paused = await waitFor(
        () => read(hook),
        ({ active }) => !active,
        20_000,
        300,
      );
      expect(paused.pauseReason).toBe("access_lost");
      expect(deliveries(hook, "status <> 'canceled'")).toBe("0");
      const taken = await ok<BaseWebhook>(
        await send("PATCH", at(hook), "boss", {
          version: paused.version,
          active: true,
        }),
      );
      expect(taken).toMatchObject({ active: true, account: { id: ids.boss } });
    } finally {
      setRole("project_manager");
    }
    const { id } = await addEntry({});
    const [only] = await arrived("access");
    expect(message(only!).data).toMatchObject({ entry: { id } });

    const trash = `('${bases.a}', '${ws.own}', 'base')`;
    sql(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ${trash}`,
    );
    try {
      sql("SELECT app.tend_webhooks()");
      expect(
        sql(
          `SELECT paused_at IS NULL FROM app.webhook WHERE id = '${hook.id}'`,
        ),
      ).toBe("t");
    } finally {
      sql(`DELETE FROM app.trashed_place WHERE place_id = '${bases.a}'`);
    }
  });
});
