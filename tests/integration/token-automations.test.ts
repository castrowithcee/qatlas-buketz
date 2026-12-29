import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { deleteAgent } from "@/lib/agents";
import {
  changeAutomation,
  createAutomation,
  listAutomations,
  type Automation,
  type AutomationAction,
} from "@/lib/automations";
import {
  createApiToken,
  revokeApiToken,
  type CreateApiTokenInput,
} from "@/lib/tokens";
import type { TokenLevel, TokenLevels } from "@/lib/tokens/levels";
import { listSetUpByToken } from "@/lib/tokens/set-up";
import { changeWebhook, listWebhooks, type Webhook } from "@/lib/webhooks";
import {
  actor,
  admin,
  as,
  call,
  ids,
  ok,
  openSessions,
  role,
  setRole,
  setUp,
  sql,
  status,
  team,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";
import { loggedBy } from "./protokoll-daten";
import { compose, psqlSession, waitFor } from "./stack";

// Webhooks and rules through a token: what it needs for them, that neither does more than the token could, and that
// both go on without it. The member manages every place here.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: (headers: Headers) => ({
    user: { id: headers.get("x-account") },
    session: { id: headers.get("x-account") },
  }),
}));

const NETWORKS = "key = 'webhooks.allowed_networks'";
let networksBefore = "";
const RECEIVER = `http://127.0.0.1:${process.env.CI_WEBHOOK_PORT ?? "8090"}`;
/** Nothing is ever received there, so what is to be sent stays in the table. */
const NOWHERE = "https://webhook.invalid/";

const other = randomUUID();
let own = "";
const places = [`/projects/${team.project}`, `/bases/${team.base}`] as const;
const rules = (project: string = team.project) =>
  `/projects/${project}/automations`;
const webhooks = (project: string = team.project) =>
  `/projects/${project}/webhooks`;

type Token = { id: string; token: string; agent: { id: string; name: string } };
const all = (level: TokenLevel): TokenLevels => ({
  projects: level,
  knowledge: level,
  bases: level,
});
async function create(
  choice: Partial<CreateApiTokenInput> = {},
  automate = true,
): Promise<Token> {
  const made = await createApiToken(as("member"), {
    ...{ name: "Automat", expiry: "never", levels: all("manage") },
    rights: { delete: false, export: false, import: false, automate },
    ...{ workspaceIds: [], projectIds: [], teamspaceIds: [], baseIds: [] },
    allWorkspaces: !choice.projectIds && !choice.baseIds,
    ...choice,
  });
  if (made.status !== "created") throw new Error(made.status);
  const { id, agent } = made.summary;
  return { id, agent, token: made.token };
}
const revoke = async ({ id }: Token) =>
  expect(await revokeApiToken(as("member"), id)).toEqual({ status: "revoked" });

async function refusal(response: Promise<Response>) {
  const answer = await response;
  const { error } = await answer.json();
  return { code: `${answer.status} ${error?.code}`, error };
}
const code = async (response: Promise<Response>) =>
  (await refusal(response)).code;

const CREATED = { type: "task.created" } as const;
const HIGH = { type: "set_field", field: "priority", value: "high" } as const;
const order = (projectId: string, title = "Folge") =>
  ({ type: "create_task", projectId, title }) as const;
const events = (place: string) =>
  place.startsWith("/bases/") ? ["entry.changed"] : ["task.updated"];

const addWebhook = (token: Token, place: string, url = NOWHERE) =>
  ok<Webhook & { secret: string | null }>(
    call(token, "POST", `${place}/webhooks`, { url, events: events(place) }),
    201,
  );
const addRule = (
  token: Token,
  action: object,
  trigger: object = CREATED,
  project?: string,
) =>
  ok<Automation>(call(token, "POST", rules(project), { trigger, action }), 201);
const changeRule = (token: Token, { id, version }: Automation, body: object) =>
  call(token, "PATCH", `${rules()}/${id}`, { version, ...body });
/** A rule of the person itself. */
async function ruleInPerson(
  action: AutomationAction,
  project: string = team.project,
  trigger: Parameters<typeof createAutomation>[2]["trigger"] = CREATED,
): Promise<Automation> {
  const made = await createAutomation(actor("member"), project, {
    trigger,
    action,
  });
  if (made.status !== "created") throw new Error(JSON.stringify(made));
  return made.automation;
}
/** One of the person itself. Its secret is none that could sign, as it reaches nobody. */
function webhookInPerson(place: string): string {
  const id = randomUUID();
  const [, kind, placeId] = place.split("/");
  admin(`INSERT INTO app.webhook (id, workspace_id, ${kind === "bases" ? "base_id" : "project_id"}, account_id, url, events, secret)
  VALUES ('${id}', '${ws.own}', '${placeId}', '${ids.member}', '${NOWHERE}', '{${events(place).join(",")}}', 'x');`);
  return id;
}
/** All that a webhook still has to send, as text. */
const waiting = (id: string) =>
  sql(
    `SELECT COALESCE(string_agg(payload::text, ' '), '') FROM app.webhook_delivery WHERE webhook_id = '${id}'`,
  );

const task = (title: string, project: string = team.project) =>
  ok(call("member", "POST", `/projects/${project}/tasks`, { title }), 201);
const version = (id: string) =>
  Number(sql(`SELECT version FROM app.task WHERE id = '${id}'`));
const blockedBy = async (id: string, blocker: string) =>
  ok(call("member", "PUT", `/tasks/${id}/blocked-by/${blocker}`));
const prioritize = (id: string) =>
  ok(
    call("member", "PATCH", `/tasks/${id}`, {
      ...{ version: version(id), priority: "high" },
    }),
  );

const clear = () =>
  admin(`DELETE FROM app.automation WHERE workspace_id = '${ws.own}';
DELETE FROM app.job WHERE type = 'webhooks.deliver'
   AND payload ->> 'webhookId' IN (SELECT id::text FROM app.webhook WHERE workspace_id = '${ws.own}');
DELETE FROM app.webhook WHERE workspace_id = '${ws.own}';
DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id = '${ids.member}' UNION SELECT '${ids.member}');`);

beforeAll(async () => {
  setUp();
  openSessions();
  setRole("member", "project_manager", team.project);
  setRole("member", "project_manager", team.base);
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${other}', '${ws.own}', 'Nebenan');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${other}', '${ws.own}', 'project', '${ids.member}', ${role("project_manager")});`);
  own = (
    await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        ...{ name: "Eigenes", personal: true },
      }),
      201,
    )
  ).id;
  // The receiver alone, as the worker reaches it.
  const receiver = compose([
    ...["exec", "-T", "worker", "node", "-e"],
    "require('node:dns').lookup('webhook-receiver', 4, (e, a) => console.log(a))",
  ]).trim();
  networksBefore = sql(
    `WITH before AS (SELECT value FROM app.instance_setting WHERE ${NETWORKS})
     INSERT INTO app.instance_setting (key, value) VALUES ('webhooks.allowed_networks', '["${receiver}/32"]')
     ON CONFLICT (key) DO UPDATE SET value = excluded.value
     RETURNING (SELECT value FROM before)`,
  );
});
beforeEach(clear);
afterAll(() => {
  admin(
    networksBefore
      ? `UPDATE app.instance_setting SET value = '${networksBefore}' WHERE ${NETWORKS};`
      : `DELETE FROM app.instance_setting WHERE ${NETWORKS};`,
  );
  clear();
  tearDown();
});

describe("a token needs", () => {
  it("the right for everything about webhooks and every change of a rule, and reads rules without", async () => {
    const lacking = await create({}, false);
    for (const place of places) {
      const hook = `${place}/webhooks/${randomUUID()}`;
      const rule = `${place}/automations/${randomUUID()}`;
      for (const [method, path] of [
        ["GET", `${place}/webhooks`],
        ["POST", `${place}/webhooks`],
        ["PATCH", hook],
        ["DELETE", hook],
        ["POST", `${hook}/test`],
        ["GET", `${hook}/deliveries`],
        ["POST", `${place}/automations`],
        ["PATCH", rule],
        ["DELETE", rule],
      ] as const) {
        const body = method === "POST" || method === "PATCH" ? {} : undefined;
        expect(
          await code(call(lacking, method, path, body)),
          `${method} ${path}`,
        ).toBe("403 token_right_missing");
      }
      expect(await status(call(lacking, "GET", `${place}/automations`))).toBe(
        200,
      );
    }
    const rule = await ruleInPerson(HIGH);
    expect(await status(call(lacking, "GET", `${rules()}/${rule.id}`))).toBe(
      200,
    );
  });

  it("the right in the database as well, and has none once it is over", async () => {
    webhookInPerson(places[0]);
    await ruleInPerson(HIGH);
    /** Which it sees of the webhooks, and which it could delete and switch off of both. */
    const reached = ({ id }: Token) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.member}', true), set_config('buketz.acting_token', '${id}', true) \\g /dev/null
WITH paused AS (UPDATE app.automation SET paused_at = now(), pause_reason = 'manual'
                 WHERE workspace_id = '${ws.own}' RETURNING 1),
     gone AS (DELETE FROM app.webhook WHERE workspace_id = '${ws.own}' RETURNING 1)
SELECT concat_ws(' ', (SELECT count(*) FROM app.webhook WHERE workspace_id = '${ws.own}'),
                 (SELECT count(*) FROM gone), (SELECT count(*) FROM paused));
ROLLBACK;`,
      );
    expect(reached(await create({}, false))).toBe("0 0 0");
    expect(reached(await create({ projectIds: [other] }))).toBe("0 0 0");
    expect(reached(await create({ levels: all("edit") }))).toBe("0 0 0");
    const holding = await create();
    expect(reached(holding)).toBe("1 1 1");
    sql(
      `UPDATE app.api_token SET expires_at = now() WHERE id = '${holding.id}'`,
    );
    expect(reached(holding)).toBe("0 0 0");
  });

  it.each([
    ["none", "404 not_found", "403 token_read_only"],
    ["read", "403 forbidden", "403 token_read_only"],
    ["comment", "403 forbidden", "403 forbidden"],
    ["edit", "403 forbidden", "403 forbidden"],
    ["manage", null, null],
  ] as const)("the level manage, with %s", async (level, reading, writing) => {
    const token = await create({
      levels: { projects: level, knowledge: "read", bases: level },
    });
    for (const place of places) {
      const list = call(token, "GET", `${place}/webhooks`);
      if (reading) expect(await code(list)).toBe(reading);
      else await ok(list);
      const add = call(token, "POST", `${place}/webhooks`, {
        ...{ url: NOWHERE, events: events(place) },
      });
      if (writing) expect(await code(add)).toBe(writing);
      else await ok(add, 201);
    }
    const rule = { trigger: CREATED, action: HIGH };
    const add = call(token, "POST", rules(), rule);
    if (writing) expect(await code(add)).toBe(writing);
    else await ok(add, 201);
  });

  it("to reach the place", async () => {
    const elsewhere = await create({ projectIds: [other] });
    const rule = { trigger: CREATED, action: HIGH };
    for (const [method, path, body] of [
      ["GET", webhooks(), undefined],
      ["POST", webhooks(), { url: NOWHERE, events: ["task.created"] }],
      ["POST", rules(), rule],
      ["GET", rules(), undefined],
    ] as const) {
      expect(
        await code(call(elsewhere, method, path, body)),
        `${method} ${path}`,
      ).toBe("404 not_found");
    }
    await addWebhook(elsewhere, `/projects/${other}`);
    await addRule(elsewhere, HIGH, CREATED, other);
  });
});

describe("a webhook of a token", () => {
  it("receives what happens, also once the token is revoked, and is told as its own", async () => {
    const token = await create();
    const key = `token-${token.id}`;
    const body = {
      url: `http://webhook-receiver:8080/ok/${key}`,
      events: ["task.created"],
    };
    const again = { "Idempotency-Key": randomUUID() };
    const add = () =>
      ok<Webhook & { secret: string | null }>(
        call(token, "POST", webhooks(), body, again),
        201,
      );
    let hook = {} as Awaited<ReturnType<typeof add>>;
    const told = await loggedBy(ws.own, async () => {
      hook = await add();
    });
    expect(told).toMatchObject([
      {
        ...{ action: "settings", kind: "webhook", id: hook.id },
        ...{ actor: "token", channel: "api", account: ids.member },
      },
    ]);
    expect(hook).toMatchObject({
      active: true,
      account: { id: ids.member },
      tokenName: token.agent.name,
    });
    expect(hook.secret).toMatch(/^whsec_/);
    expect(await add()).toEqual({ ...hook, secret: null });
    expect(
      sql(
        `SELECT count(*) FROM app.idempotency_key WHERE response_body LIKE '%${hook.secret!.slice(6)}%'`,
      ),
    ).toBe("0");

    type Received = { body: string };
    const arrived = (count: number) =>
      waitFor(
        async (): Promise<Received[]> =>
          (await fetch(`${RECEIVER}/received/${key}`)).json(),
        (received) => received.length >= count,
        30_000,
        300,
      );
    await ok(call(token, "POST", `${webhooks()}/${hook.id}/test`, {}), 201);
    const [test] = await arrived(1);
    expect(JSON.parse(test!.body)).toMatchObject({
      type: "webhook.test",
      data: { actor: { type: "agent", tokenName: token.agent.name } },
    });

    await revoke(token);
    sql("SELECT app.tend_webhooks()");
    const { id } = await task("Nach dem Widerruf");
    const [, message] = await arrived(2);
    expect(JSON.parse(message!.body)).toMatchObject({
      type: "task.created",
      data: { task: { id } },
    });
    expect(await listWebhooks(actor("member"), team.project)).toMatchObject({
      items: [{ id: hook.id, active: true, tokenName: token.agent.name }],
    });
  });

  it("reaches no private address", async () => {
    const token = await create();
    for (const place of places) {
      for (const url of [
        "http://127.0.0.1:3000/",
        "http://10.0.0.1/",
        "http://169.254.169.254/latest/meta-data/",
      ]) {
        const { code, error } = await refusal(
          call(token, "POST", `${place}/webhooks`, {
            ...{ url, events: events(place) },
          }),
        );
        expect([code, error.field]).toEqual(["400 invalid_request", "url"]);
      }
    }
  });

  it("tells nothing of a task that only the account reaches", async () => {
    const token = await create({ projectIds: [team.project] });
    const narrow = await addWebhook(token, places[0]);
    const whole = webhookInPerson(places[0]);
    const [blocked, near, far] = [
      await task("Wartet"),
      await task("Hier"),
      await task("Drüben", other),
    ];
    await blockedBy(blocked.id, near.id);
    await blockedBy(blocked.id, far.id);
    expect(waiting(whole)).toContain(far.id);
    expect(waiting(narrow.id)).toContain(near.id);
    expect(waiting(narrow.id)).not.toContain(far.id);
  });

  it("tells nothing of a task of the team in a personal project, which the token does not see there", async () => {
    const token = await create({ projectIds: [own] });
    const narrow = await addWebhook(token, `/projects/${own}`);
    const whole = webhookInPerson(`/projects/${own}`);
    const shared = await task("Vom Team");
    const mine = await task("Nur hier", own);
    await ok(
      call("member", "PUT", `/tasks/${shared.id}/projects/${own}`, {
        version: version(shared.id),
      }),
    );
    expect(await status(call(token, "GET", `/tasks/${shared.id}`))).toBe(404);
    await prioritize(shared.id);
    await prioritize(mine.id);
    expect(waiting(whole)).toContain(shared.id);
    expect(waiting(narrow.id)).toContain(mine.id);
    expect(waiting(narrow.id)).not.toContain(shared.id);
  });

  it("tells of links in a base only what the token sees, and no number of what does not exist for it", async () => {
    const tables = `${places[1]}/tables`;
    const table = (await ok(call("member", "POST", tables, { name: "A" }), 201))
      .id;
    const link = (
      await ok(
        call("member", "POST", `${tables}/${table}/fields`, {
          ...{ name: "Aufgaben", type: "link" },
          link: { kind: "task", multiple: true },
        }),
        201,
      )
    ).id;
    const entries = `${tables}/${table}/entries`;
    const entry = await ok(
      call("member", "POST", entries, { values: {} }),
      201,
    );
    const baseIds = [team.base];
    const levels = { ...all("manage"), projects: "none" as const };
    const hooks = [
      webhookInPerson(places[1]),
      (await addWebhook(await create({ baseIds }), places[1])).id,
      (await addWebhook(await create({ baseIds, levels }), places[1])).id,
    ];
    const { id } = await task("Verknüpft");
    await ok(
      call("member", "PATCH", `${entries}/${entry.id}`, {
        version: entry.version,
        values: { [link]: [id] },
      }),
    );
    expect(
      hooks.map((hook) => {
        const [change] = JSON.parse(waiting(hook)).data.changes;
        return [change.added, change.hidden.added];
      }),
    ).toEqual([
      [[id], 0],
      [[], 1],
      [[], 0],
    ]);
  });

  it("does not take over what waits for the address of somebody who may read more", async () => {
    const id = webhookInPerson(places[0]);
    const [blocked, far] = [await task("Wartet"), await task("Weit", other)];
    await blockedBy(blocked.id, far.id);
    expect(waiting(id)).toContain(far.id);
    const token = await create({ projectIds: [team.project] });
    const changed = await ok<Webhook>(
      call(token, "PATCH", `${webhooks()}/${id}`, {
        ...{ version: 1, url: "https://elsewhere.invalid/" },
      }),
    );
    expect(changed).toMatchObject({ tokenName: token.agent.name, version: 2 });
    expect(waiting(id)).toBe("");
  });
});

describe("a rule of a token", () => {
  it("creates tasks and calls webhooks only where the token could itself", async () => {
    const here = webhookInPerson(places[0]);
    const there = webhookInPerson(`/projects/${other}`);
    const token = await create({ projectIds: [team.project] });
    for (const action of [
      order(other),
      order(own),
      { type: "call_webhook", webhookId: there },
    ]) {
      const { code, error } = await refusal(
        call(token, "POST", rules(), { trigger: CREATED, action }),
      );
      expect([code, error.field]).toEqual(["400 invalid_request", "action"]);
      expect(error.message).not.toContain("Nebenan");
    }
    for (const action of [
      order(team.project),
      { type: "call_webhook", webhookId: here },
      { type: "notify", accountId: ids.colleague },
    ]) {
      const rule = await addRule(token, action);
      expect(rule).toMatchObject({ action, tokenName: token.agent.name });
      expect(
        await status(
          call(token, "DELETE", `${rules()}/${rule.id}`, undefined, {
            "If-Match": String(rule.version),
          }),
        ),
      ).toBe(204);
    }
  });

  it("creates tasks from a base only with the level for projects", async () => {
    const tables = `${places[1]}/tables`;
    const tableId = (
      await ok(call("member", "POST", tables, { name: "B" }), 201)
    ).id;
    const add = async (projects: TokenLevel) =>
      status(
        call(
          await create({ levels: { ...all("manage"), projects } }),
          "POST",
          `${places[1]}/automations`,
          {
            trigger: { type: "entry.created", tableId },
            action: order(team.project),
          },
        ),
      );
    expect([await add("none"), await add("read"), await add("edit")]).toEqual([
      400, 400, 201,
    ]);
  });

  it("does not come from one of a person that could do more", async () => {
    const token = await create({ projectIds: [team.project] });
    const rule = await ruleInPerson(order(other));
    expect(await ok(call(token, "GET", `${rules()}/${rule.id}`))).toMatchObject(
      { action: { projectId: null }, tokenName: null },
    );
    for (const body of [
      { active: true },
      { trigger: { type: "task.status_changed" } },
      { active: false, trigger: { type: "task.status_changed" } },
    ]) {
      const { code, error } = await refusal(changeRule(token, rule, body));
      expect([code, error.field], JSON.stringify(body)).toEqual([
        ...["400 invalid_request", "action"],
      ]);
    }
    const off = await ok<Automation>(
      changeRule(token, rule, { active: false }),
    );
    expect(off).toMatchObject({ active: false, tokenName: token.agent.name });
    expect(await code(changeRule(token, off, { active: true }))).toBe(
      "400 invalid_request",
    );
    await ok(changeRule(token, off, { active: true, action: HIGH }));
  });

  it("leaves a task alone that the token does not see, unlike that of a person", async () => {
    const token = await create({ projectIds: [own] });
    const shared = await task("Vom Team");
    await ok(
      call("member", "PUT", `/tasks/${shared.id}/projects/${own}`, {
        version: version(shared.id),
      }),
    );
    const trigger = { type: "task.field_changed", field: "priority" } as const;
    const action = { type: "set_field", field: "milestone", value: true };
    const narrow = await addRule(token, action, trigger, own);
    const whole = await ruleInPerson(action as AutomationAction, own, trigger);
    await prioritize(shared.id);
    const outcomes = ({ id }: Automation) =>
      sql(
        `SELECT concat_ws(' ', status, reason) FROM app.automation_run WHERE automation_id = '${id}'`,
      );
    const outcome = (rule: Automation) =>
      waitFor(
        async () => outcomes(rule),
        (text) => text !== "" && !text.startsWith("waiting"),
        60_000,
        300,
      );
    expect(await outcome(whole)).toBe("done");
    // Not even an occasion for it.
    expect(outcomes(narrow)).toBe("");
  });

  it("goes on once the token is revoked", async () => {
    const token = await create({ projectIds: [team.project] });
    const title = `Folge ${randomUUID()}`;
    const rule = await addRule(token, order(team.project, title));
    await revoke(token);
    sql("SELECT app.tend_automations()");
    await task("Anlass");
    expect(
      await waitFor(
        async () =>
          sql(`SELECT count(*) FROM app.task WHERE title = '${title}'`),
        (count) => count !== "0",
        60_000,
        300,
      ),
    ).toBe("1");
    expect(await listAutomations(actor("member"), team.project)).toMatchObject({
      items: [{ id: rule.id, active: true, tokenName: token.agent.name }],
    });
  });
});

describe("what a token has set up", () => {
  it("names it until a person takes it over, and is listed for its account", async () => {
    const token = await create();
    const [first, second] = [
      await addWebhook(token, places[0]),
      await addWebhook(token, places[1]),
    ];
    const rule = await addRule(token, HIGH);
    const listed = async () => {
      const found = await listSetUpByToken(as("member"), token.id);
      return found.status === "ok" ? found.items : found.status;
    };
    const place = { id: team.project, kind: "project", name: "Projekt" };
    expect(await listed()).toMatchObject([
      { kind: "webhook", id: second.id, place: { id: team.base } },
      { kind: "webhook", id: first.id, place, url: NOWHERE, active: true },
      {
        ...{ kind: "automation", id: rule.id, place, url: null },
        ...{ trigger: "task.created", action: "set_field" },
      },
    ]);
    expect(await listSetUpByToken(as("colleague"), token.id)).toEqual({
      status: "not_found",
    });

    // Pausing and resuming is no change of what it does.
    const person = actor("member");
    const edit = (version: number, more: object) =>
      changeWebhook(person, team.project, first.id, { version, ...more });
    expect(await edit(1, { active: false })).toMatchObject({
      webhook: { active: false, tokenName: token.agent.name },
    });
    expect(await edit(2, { active: true })).toMatchObject({
      webhook: { active: true, tokenName: token.agent.name },
    });
    expect(await edit(3, { events: ["task.deleted"] })).toMatchObject({
      webhook: { tokenName: null },
    });
    expect(
      await changeAutomation(person, team.project, rule.id, {
        ...{ version: rule.version, trigger: { type: "task.status_changed" } },
      }),
    ).toMatchObject({ automation: { tokenName: null } });
    expect(await listed()).toMatchObject([{ id: second.id }]);

    // The account no longer manages the place, which needs another manager then.
    setRole("colleague", "project_manager", team.base);
    setRole("member", "project_editor", team.base);
    expect(await listed()).toEqual([]);
    setRole("member", "project_manager", team.base);
    setRole("colleague", "project_editor", team.base);
  });

  it("goes on naming a deleted agent", async () => {
    const token = await create();
    await addRule(token, HIGH);
    expect(await deleteAgent(as("member"), token.agent.id)).toEqual({
      status: "deleted",
    });
    expect(await listAutomations(actor("member"), team.project)).toMatchObject({
      items: [{ active: true, tokenName: token.agent.name }],
    });
    expect(await listSetUpByToken(as("member"), token.id)).toMatchObject({
      items: [{ kind: "automation" }],
    });
  });
});
