import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  createChatChannel,
  deleteChatMessage,
  getChatChannel,
  getChatThread,
  inviteToChatChannel,
  leaveChatChannel,
  listChatConversations,
  listChatThreads,
  openAgentConversation,
  openChatConversation,
  readChatChannel,
  readChatThread,
  removeFromChatChannel,
  setChatNotify,
  writeChatMessage,
  writeChatReply,
  type ChatChannelKind,
} from "@/lib/chat";
import type { ChatNotifyLevel } from "@/lib/chat/rules";
import {
  countUnreadNotifications,
  listNotifications,
  restoreNotification,
} from "@/lib/notifications";
import { countBadge } from "@/lib/notifications/badge";
import { pushBrowser } from "@/lib/notifications/push/test-browser";
import {
  quietUntil,
  type QuietHours,
} from "@/lib/notifications/quiet-hours-rules";
import { toLocalTime } from "@/lib/tasks/local-time";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// What the chat tells, from the message to the phone. People write through the operations, which run against the
// runtime role through psql-db.ts, the worker of the stack tells, and the receiver of compose.ci.yaml stands in for the
// push service. Settings of the events and devices in general are covered in hinweise-handy.test.ts, the times of the
// quiet hours in quiet-hours-rules.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "anna",
  "ben", // has a phone
  "cara",
  "guest",
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = randomUUID();
const token = { id: randomUUID(), ...createApiTokenValue() };
/** An agent of ben, and one of the workspace, each with a token that writes in the chat. */
const courier = { id: randomUUID(), token: randomUUID(), name: `Bote ${run}` };
const helper = { id: randomUUID(), token: randomUUID() };
/** The account of the one of the workspace. */
const virtual = randomUUID();
/** Only members of a channel. */
const crowd = Array.from({ length: 200 }, () => randomUUID());

const list = (values: readonly string[]) =>
  values.map((v) => `'${v}'`).join(",");
const accounts = list([...Object.values(ids), virtual, ...crowd]);
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const as = (n: Name): Actor => ({ accountId: ids[n] });
const by = (who: Name | Actor) => (typeof who === "string" ? as(who) : who);
const ownAgent: Actor = {
  ...{ accountId: ids.ben, tokenId: courier.token, writesChat: true },
};
const workspaceAgent: Actor = {
  ...{ accountId: virtual, tokenId: helper.token, writesChat: true },
};
const mention = (n: Name) => `[@${n}](qatlas-one:account/${ids[n]})`;
/** Statements of the runtime role for the account, in one transaction. */
const acting = (accountId: string, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true) \\g /dev/null
${statements}
COMMIT;`,
  );

const RECEIVER = `http://127.0.0.1:${process.env.CI_WEBHOOK_PORT ?? "8090"}`;
const NETWORKS = "key = 'push.allowed_networks'";
let networksBefore = "";
let cookie = "";
let publicKey = "";
const call = (method: string, path: string, body?: object, headers = {}) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      Cookie: cookie,
      Origin: new URL(baseUrl).origin,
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
const choose = (event: string, change: object) =>
  ok(call("PATCH", `/notifications/settings/${event}`, change));

type Message = { id: string; title: string; body: string; url: string };
/** A new phone of ben. */
async function phoneOfBen() {
  const browser = pushBrowser();
  const key = randomUUID();
  await ok(
    call("POST", "/notifications/devices", {
      endpoint: `https://webhook-receiver:8443/ok/${key}`,
      ...{ keys: browser.keys, publicKey },
    }),
    201,
  );
  return async () => {
    const received: { base64: string }[] = await (
      await fetch(`${RECEIVER}/received/${key}`)
    ).json();
    return received.map(
      ({ base64 }) =>
        browser.read(Buffer.from(base64, "base64")) as Message & {
          badge: number;
        },
    );
  };
}

async function filled(kind: ChatChannelKind, others: Name[], name = "Runde") {
  const result = await createChatChannel(as("anna"), ws, { name, kind });
  if (result.status !== "created") throw new Error(result.status);
  for (const other of others) {
    await inviteToChatChannel(as("anna"), ws, result.channel.id, ids[other]);
  }
  return result.channel.id;
}
async function conversation(n: Name, person: Name) {
  const result = await openChatConversation(as(n), ws, ids[person]);
  if (result.status !== "opened") throw new Error(result.status);
  return result.conversation.id;
}
async function withAgent(who: Name | Actor, agent: string) {
  const result = await openAgentConversation(by(who), ws, agent);
  if (result.status !== "opened") throw new Error(result.status);
  return result.conversation.id;
}
async function written(
  who: Name | Actor,
  channel: string,
  body = "Streng geheim",
) {
  const id = randomUUID();
  const result = await writeChatMessage(by(who), ws, channel, { id, body });
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}
async function replied(
  who: Name | Actor,
  channel: string,
  thread: string,
  body = "Streng geheim",
) {
  const id = randomUUID();
  const result = await writeChatReply(by(who), ws, channel, thread, {
    id,
    body,
  });
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}
const level = (n: Name, channel: string, to: ChatNotifyLevel) =>
  setChatNotify(as(n), ws, channel, to);

const ofChat = `type = 'notifications.chat' AND payload ->> 'workspaceId' = '${ws}'`;
const ofPhones = `type = 'notifications.push' AND payload ->> 'workspaceId' = '${ws}'`;
/**
 * Waits until the worker has told of every message, as if their time had come, and sent what is due. What waits for the
 * end of the quiet hours still does.
 */
async function settle() {
  const left = await waitFor(
    async () =>
      sql(
        `UPDATE app.job SET run_at = now() WHERE ${ofChat} AND status = 'queued' AND run_at > now();
         SELECT count(*) FROM app.job WHERE (${ofChat} AND status IN ('queued', 'running'))
            OR (${ofPhones} AND (status = 'running' OR (status = 'queued' AND run_at <= now())))`,
      ),
    (count) => count === "0",
    60_000,
    100,
  );
  expect(left).toBe("0");
  expect(
    sql(
      `SELECT count(*) FROM app.job WHERE (${ofChat} OR ${ofPhones}) AND status = 'failed'`,
    ),
  ).toBe("0");
}
/** What the account is told and has not read: the events with their numbers. */
const told = (n: Name) =>
  sql(
    `SELECT string_agg(event || ' ' || count, ', ' ORDER BY event, created_at) FROM app.notification
      WHERE account_id = '${ids[n]}' AND read_at IS NULL`,
  );
/** What the list in the app shows. */
async function listed(actor: Actor) {
  const { items } = await listNotifications(actor, { limit: 100, after: null });
  return items.map(({ event, count }) => `${event} ${count}`);
}
/** As if everything had been sent so long ago. */
const later = (minutes: number) =>
  admin(
    `UPDATE app.notification SET pushed_at = pushed_at - interval '${minutes} minutes' WHERE account_id = '${ids.ben}';`,
  );

const clean = `DELETE FROM app.job WHERE (${ofChat}) OR (${ofPhones});
DELETE FROM app.notification WHERE account_id IN (${accounts});
DELETE FROM app.notification_setting WHERE account_id IN (${accounts});
DELETE FROM app.notification_quiet_hours WHERE account_id IN (${accounts});
DELETE FROM app.account_time_zone WHERE account_id IN (${accounts});
DELETE FROM app.push_device WHERE account_id IN (${accounts});
DELETE FROM app.chat_channel WHERE workspace_id = '${ws}' AND NOT is_general;`;

beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  const people = [...names.map((n) => [ids[n], n]), ...crowd.map((id) => [id])];
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${people.map(([id, name = "Jemand"]) => `('${id}', '${name}', '${id}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_user (id, name, email, email_verified, is_agent) VALUES ('${virtual}', 'Agent', 'agent:${virtual}', false, true);
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'ChatNotifications ${run}');
INSERT INTO app.agent (id, user_id, workspace_id, name) VALUES ('${helper.id}', '${virtual}', '${ws}', 'Agent ${run}'),
  ('${courier.id}', '${ids.ben}', NULL, '${courier.name}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...people.map(
      ([id, n]) =>
        `('${ws}', '${id}', ${role(n === "anna" ? "owner" : n === "guest" ? "guest" : "member")})`,
    ),
    `('${ws}', '${virtual}', ${role("guest")})`,
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${token.id}', '${ids.ben}', 'chat ${run}', '${token.hash}', '${token.displayPrefix}');
INSERT INTO app.api_token (id, user_id, agent_id, name, token_hash, prefix, chat_level)
  VALUES ('${courier.token}', '${ids.ben}', '${courier.id}', '${courier.name}', '${createApiTokenValue().hash}', 'x', 'write');
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.anna}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.anna}', true);
BEGIN;
SELECT set_config('buketz.acting_account', '${ids.anna}', true);
INSERT INTO app.api_token (id, user_id, agent_id, name, token_hash, prefix, chat_level, projects_level, knowledge_level,
                           bases_level, read_only, workspace_ids, project_ids, follows_agent, excludes_personal, issued_by)
  VALUES ('${helper.token}', '${virtual}', '${helper.id}', 'Agent ${run}', '${createApiTokenValue().hash}', 'x', 'write',
          'none', 'none', 'none', true, '{}', '{}', true, true, '${ids.anna}');
COMMIT;`);
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const session = randomBytes(24).toString("hex");
  sql(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
     VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.ben}')`,
  );
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  cookie = `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;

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
  const settings = await ok<{ pushPublicKey: string }>(
    call("GET", "/notifications/settings"),
  );
  publicKey = settings.pushPublicKey;
});

// Every test starts without channels, notifications, settings and devices.
beforeEach(() => admin(clean));

afterAll(() => {
  vi.unstubAllEnvs();
  admin(`${
    networksBefore
      ? `UPDATE app.instance_setting SET value = '${networksBefore}' WHERE ${NETWORKS};`
      : `DELETE FROM app.instance_setting WHERE ${NETWORKS};`
  }
${clean}
DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("a direct message", () => {
  it("is told after fifteen seconds, and not when it was read by then", async () => {
    const messages = await phoneOfBen();
    const id = await conversation("anna", "ben");
    await written("anna", id);
    const wait = Number(
      sql(
        `SELECT extract(epoch FROM j.run_at - m.created_at) FROM app.job j
           JOIN app.chat_message m ON m.id::text = j.key WHERE j.${ofChat}`,
      ),
    );
    expect(wait).toBeGreaterThan(14);
    expect(wait).toBeLessThan(17);
    expect(told("ben")).toBe("");
    await readChatChannel(as("ben"), ws, id, 1);
    await settle();
    expect(told("ben")).toBe("");
    expect(await messages()).toEqual([]);
  });

  it("goes to the phone without its text, not into the list, and is read with the conversation", async () => {
    const messages = await phoneOfBen();
    const id = await conversation("anna", "ben");
    await written("anna", id);
    await settle();
    const note = sql(
      `SELECT id FROM app.notification WHERE account_id = '${ids.ben}'`,
    );
    expect(await messages()).toEqual([
      {
        id,
        title: "anna",
        body: "hat dir geschrieben",
        url: `/hinweise/${note}`,
        badge: 1,
      },
    ]);
    expect(await listed(as("ben"))).toEqual([]);
    expect(await countUnreadNotifications(as("ben"))).toBe(0);
    // Nor when somebody tries to put it there.
    expect(await restoreNotification(as("ben"), note, true)).toBe(true);
    expect(await listed(as("ben"))).toEqual([]);

    // Another one shortly after only counts. One after five minutes takes the place of the first on the phone.
    await written("anna", id);
    await settle();
    expect(told("ben")).toBe("chat_direct 2");
    expect(await messages()).toHaveLength(1);
    later(6);
    await written("anna", id);
    await settle();
    expect((await messages()).slice(1)).toEqual([
      expect.objectContaining({
        id,
        body: "hat dir geschrieben (3 Nachrichten)",
        badge: 3,
      }),
    ]);
    // A part of it is not all of it.
    await readChatChannel(as("ben"), ws, id, 2);
    expect(told("ben")).toBe("chat_direct 3");
    await readChatChannel(as("ben"), ws, id, 3);
    expect(told("ben")).toBe("");
    // The one who wrote hears nothing.
    expect(told("anna")).toBe("");

    // The next one begins anew, and in a thread as well, also in one at an own message.
    const own = await written("ben", id);
    await replied("ben", id, own.id);
    const again = await written("anna", id);
    await replied("anna", id, again.id);
    await settle();
    expect(told("ben")).toBe("chat_direct 1, chat_direct 1");
    expect(told("anna")).toBe("chat_direct 1, chat_direct 1");
    await readChatThread(as("ben"), ws, id, again.id, 1);
    expect(told("ben")).toBe("chat_direct 1");
  });

  it("neither counts nor stays once it is deleted", async () => {
    await phoneOfBen();
    const id = await conversation("anna", "ben");
    const first = await written("anna", id);
    const second = await written("anna", id);
    await settle();
    expect(told("ben")).toBe("chat_direct 2");
    await deleteChatMessage(as("anna"), ws, id, second.id, 1);
    await settle();
    expect(told("ben")).toBe("chat_direct 1");
    await deleteChatMessage(as("anna"), ws, id, first.id, 1);
    await settle();
    expect(told("ben")).toBe("");
  });

  it("that mentions somebody is a mention only", async () => {
    const messages = await phoneOfBen();
    const id = await conversation("anna", "ben");
    await written("anna", id, `Streng geheim ${mention("ben")}`);
    await settle();
    expect(told("ben")).toBe("chat_mention 1");
    expect(await messages()).toMatchObject([
      // It is unread in the list and in the chat, but only one thing.
      { id, body: "hat dich in einer Direktnachricht erwähnt", badge: 1 },
    ]);
    await written("anna", id);
    await settle();
    expect(told("ben")).toBe("chat_direct 1, chat_mention 1");
    expect(await messages()).toHaveLength(1);
    expect(await countBadge(as("ben"))).toBe(2);
    expect(await ok(call("GET", "/notifications/badge"))).toEqual({ count: 2 });
  });

  it("does not count for whoever wants to see none, but still goes to the phone", async () => {
    const messages = await phoneOfBen();
    await choose("chat_direct", { inApp: false });
    const id = await conversation("anna", "ben");
    await written("anna", id);
    await settle();
    expect(await messages()).toMatchObject([{ id, badge: 0 }]);
    expect(await getChatChannel(as("ben"), ws, id)).toMatchObject({
      ...{ unread: 1, notify: "all", counts: false },
    });
    expect(
      await listChatConversations(as("ben"), ws, { limit: 10, after: null }),
    ).toMatchObject({ unread: 0, items: [{ unread: 1 }] });
    await choose("chat_direct", { inApp: true, onPhone: false });
    later(6);
    await written("anna", id);
    await settle();
    expect(await messages()).toHaveLength(1);
    expect(await getChatChannel(as("ben"), ws, id)).toMatchObject({
      ...{ unread: 2, counts: true },
    });
  });
});

describe("a mention", () => {
  it("is in the list, once for each channel, and never for a token", async () => {
    const messages = await phoneOfBen();
    const id = await filled("private", ["ben"], "Technik");
    await written("anna", id, mention("ben"));
    const last = await written("anna", id, `Streng geheim ${mention("ben")}`);
    // This one concerns nobody.
    await written("anna", id);
    await settle();
    const { items } = await listNotifications(as("ben"), {
      limit: 10,
      after: null,
    });
    expect(items).toMatchObject([
      {
        event: "chat_mention",
        count: 2,
        actor: { account: { name: "anna" } },
        workspaceId: ws,
        chat: {
          ...{ channelId: id, kind: "private", channelName: "Technik" },
          ...{ threadId: null, messageId: last.id },
        },
      },
    ]);
    expect(await messages()).toHaveLength(1);
    expect((await messages())[0]!.body).toMatch(
      /^hat dich in „Technik“ erwähnt/,
    );
    expect(JSON.stringify(await messages())).not.toContain("geheim");
    expect(await listed({ accountId: ids.ben, tokenId: token.id })).toEqual([]);
    await readChatChannel(as("ben"), ws, id, 2);
    expect(await countUnreadNotifications(as("ben"))).toBe(0);
  });

  it("shows in the app while no phone can be told, unless the account wants none at all", async () => {
    const id = await filled("open", ["ben"]);
    await choose("chat_mention", { inApp: false });
    await written("anna", id, mention("ben"));
    await settle();
    expect(await listed(as("ben"))).toEqual(["chat_mention 1"]);
    await readChatChannel(as("ben"), ws, id, 1);
    await choose("chat_mention", { inApp: false, onPhone: false });
    await written("anna", id, mention("ben"));
    await settle();
    expect(told("ben")).toBe("");
  });

  it("is not told from a muted channel, nor is anything else", async () => {
    const messages = await phoneOfBen();
    const id = await filled("open", ["ben", "cara"]);
    expect(await level("ben", id, "muted")).toEqual({ status: "set" });
    const own = await written("ben", id);
    await written("anna", id, mention("ben"));
    await replied("cara", id, own.id, mention("ben"));
    await settle();
    expect(told("ben")).toBe("");
    expect(await messages()).toEqual([]);
    expect(await getChatChannel(as("ben"), ws, id)).toMatchObject({
      ...{ unread: 1, notify: "muted", counts: false },
    });
    expect(await getChatThread(as("ben"), ws, id, own.id)).toMatchObject({
      ...{ unread: 1, counts: false },
    });
    expect(
      (await listChatThreads(as("ben"), ws, { limit: 10, after: null }))!
        .unread,
    ).toBe(0);
    expect(await countBadge(as("ben"))).toBe(0);
  });

  it("is told to nobody who left or was removed before", async () => {
    const messages = await phoneOfBen();
    const id = await filled("private", ["ben", "cara"]);
    await written("anna", id, `${mention("ben")} ${mention("cara")}`);
    await removeFromChatChannel(as("anna"), ws, id, ids.ben);
    await leaveChatChannel(as("cara"), ws, id);
    await settle();
    expect(told("ben")).toBe("");
    expect(told("cara")).toBe("");
    expect(await messages()).toEqual([]);

    // Nor does anything stay of what was told before.
    await inviteToChatChannel(as("anna"), ws, id, ids.ben);
    await written("anna", id, mention("ben"));
    await settle();
    expect(await listed(as("ben"))).toEqual(["chat_mention 1"]);
    await removeFromChatChannel(as("anna"), ws, id, ids.ben);
    expect(told("ben")).toBe("");
    expect(await listed(as("ben"))).toEqual([]);
  });

  it("is told of an open channel that somebody is not in, but never to an agent", async () => {
    const id = await filled("open", []);
    await written(
      "anna",
      id,
      `${mention("ben")} [@Agent](qatlas-one:account/${virtual})`,
    );
    await settle();
    expect(await listed(as("ben"))).toEqual(["chat_mention 1"]);
    expect(await countBadge(as("ben"))).toBe(1);
    expect(
      sql(
        `SELECT count(*) FROM app.notification WHERE account_id = '${virtual}'`,
      ),
    ).toBe("0");
    expect(await level("ben", id, "all")).toEqual({ status: "not_joined" });
  });
});

describe("a reply", () => {
  it("is told to everybody who takes part, but not to its author and not for the channel", async () => {
    const messages = await phoneOfBen();
    const id = await filled("open", ["ben", "cara"]);
    const first = await written("anna", id);
    await replied("ben", id, first.id);
    await replied("cara", id, first.id);
    const last = await replied("cara", id, first.id);
    await settle();
    expect(told("ben")).toBe("chat_reply 2");
    expect(told("anna")).toBe("chat_reply 3");
    expect(told("cara")).toBe("");
    expect(await listed(as("anna"))).toEqual([]);
    expect(await messages()).toHaveLength(1);
    expect(await messages()).toMatchObject([
      { id: first.id, title: "cara", badge: expect.any(Number) },
    ]);
    // The channel itself is another conversation.
    await readChatChannel(as("ben"), ws, id, 1);
    expect(told("ben")).toBe("chat_reply 2");
    await readChatThread(as("ben"), ws, id, first.id, last.position);
    expect(told("ben")).toBe("");
  });
});

describe("a channel of which somebody wants to hear everything", () => {
  it("tells of fifty messages within a minute once, and only this account", async () => {
    const messages = await phoneOfBen();
    const id = await filled("open", ["ben", "cara"], "Technik");
    await level("ben", id, "all");
    const out = acting(
      ids.anna,
      Array.from(
        { length: 50 },
        () =>
          `SELECT app.write_chat_message(gen_random_uuid(), '${id}', 'Streng geheim');`,
      ).join("\n"),
    );
    expect(out).not.toContain("ERROR");
    await settle();
    expect(told("ben")).toBe("chat_message 50");
    expect(told("cara")).toBe("");
    const [message, ...more] = await messages();
    expect(more).toEqual([]);
    expect(message).toMatchObject({
      ...{ id, title: "anna", badge: 50 },
      body: "hat in „Technik“ geschrieben (50 Nachrichten)",
    });
    expect(await listed(as("ben"))).toEqual([]);
    await level("ben", id, "mentions");
    later(6);
    await written("anna", id);
    await settle();
    expect(await messages()).toHaveLength(1);
  });

  it("can be a channel of a place, and begins anew with the access to it", async () => {
    const place = randomUUID();
    const id = randomUUID();
    const enter = `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${place}', '${ws}', 'project', '${ids.ben}', ${role("project_viewer")});`;
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${ws}', 'Umzug');
${enter}
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${place}', '${ws}', 'project', '${ids.anna}', ${role("project_manager")});
INSERT INTO app.chat_channel (id, workspace_id, kind, place_id, name) VALUES ('${id}', '${ws}', 'place', '${place}', 'Umzug');`);
    const chosen = async () =>
      (await getChatChannel(as("ben"), ws, id))?.notify;
    expect(await chosen()).toBe("mentions");
    await level("ben", id, "all");
    expect(await chosen()).toBe("all");
    const messages = await phoneOfBen();
    await written("anna", id);
    await settle();
    expect(told("ben")).toBe("chat_message 1");
    expect(await messages()).toMatchObject([
      { id, body: "hat in „Umzug“ geschrieben" },
    ]);
    await readChatChannel(as("ben"), ws, id, 1);
    expect(told("ben")).toBe("");

    await written("anna", id, mention("ben"));
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${place}' AND user_id = '${ids.ben}';`,
    );
    await settle();
    expect(told("ben")).toBe("");
    admin(enter);
    expect(await chosen()).toBe("mentions");
  });

  it("is chosen by everybody for themselves, and a conversation has no mentions only", async () => {
    const id = await filled("private", ["ben"]);
    const direct = await conversation("anna", "ben");
    // Only then does the other one know of it.
    await written("anna", direct);
    expect(await level("ben", id, "all")).toEqual({ status: "set" });
    expect(await getChatChannel(as("anna"), ws, id)).toMatchObject({
      notify: "mentions",
    });
    expect(await level("ben", direct, "mentions")).toEqual({
      status: "no_mentions_only",
    });
    expect(await level("ben", direct, "muted")).toEqual({ status: "set" });
    expect(await level("cara", id, "muted")).toEqual({ status: "not_found" });
    expect(await level("cara", direct, "muted")).toEqual({
      status: "not_found",
    });
    expect(
      acting(
        ids.ben,
        `UPDATE app.chat_channel_member SET notify_level = 'muted' WHERE channel_id = '${id}';`,
      ),
    ).toContain("permission denied");

    // Over the API as well.
    const at = `/workspaces/${ws}/chat-channels`;
    const put = (channel: string, notify: string) =>
      call("PUT", `${at}/${channel}/notifications`, { notify });
    await ok(put(id, "mentions"), 204);
    expect(await ok(call("GET", `${at}/${id}`))).toMatchObject({
      ...{ notify: "mentions", counts: true },
    });
    await ok(put(direct, "mentions"), 400);
    await ok(put(id, "some"), 400);
    await ok(put(randomUUID(), "all"), 404);
  });
});

describe("what an agent writes", () => {
  it("in its conversation is a direct message for its person, under its own name", async () => {
    const messages = await phoneOfBen();
    const id = await withAgent("ben", courier.id);
    const asked = await written("ben", id);
    // What the person writes concerns nobody who could be told.
    expect(sql(`SELECT count(*) FROM app.job WHERE ${ofChat}`)).toBe("0");
    const answer = await written(ownAgent, id);
    await settle();
    expect(told("ben")).toBe("chat_direct 1");
    expect(await messages()).toMatchObject([
      {
        ...{ id, title: `Agent ‚${courier.name}‘ für ben`, badge: 1 },
        body: "hat dir geschrieben",
      },
    ]);
    expect(await listed(as("ben"))).toEqual([]);
    expect(await getChatChannel(as("ben"), ws, id)).toMatchObject({
      ...{ unread: 1, notify: "all", counts: true },
    });
    expect(
      await listChatConversations(as("ben"), ws, { limit: 10, after: null }),
    ).toMatchObject({ unread: 1 });
    // Nothing of that is told to the agent.
    expect(await listed(ownAgent)).toEqual([]);
    expect(await getChatChannel(ownAgent, ws, id)).toMatchObject({
      ...{ unread: null, notify: null, counts: false },
    });
    expect(await setChatNotify(ownAgent, ws, id, "muted")).toEqual({
      status: "not_found",
    });
    await readChatChannel(as("ben"), ws, id, answer.position);
    expect(told("ben")).toBe("");

    // Both take part in every thread, whoever begins it.
    await replied("ben", id, asked.id);
    await replied(ownAgent, id, asked.id);
    await replied(ownAgent, id, answer.id);
    await settle();
    expect(told("ben")).toBe("chat_direct 1, chat_direct 1");
    expect(await getChatThread(as("ben"), ws, id, answer.id)).toMatchObject({
      ...{ readPosition: 0, unread: 1, counts: true },
    });
    expect(
      sql(
        `SELECT count(*) FROM app.chat_thread_agent WHERE agent_id = '${courier.id}'`,
      ),
    ).toBe("2");
    await readChatThread(as("ben"), ws, id, asked.id, 2);
    await readChatThread(as("ben"), ws, id, answer.id, 1);
    expect(told("ben")).toBe("");
    expect(await countBadge(as("ben"))).toBe(0);

    await written(ownAgent, id, mention("ben"));
    await settle();
    expect(await listed(as("ben"))).toEqual(["chat_mention 1"]);
    await readChatChannel(as("ben"), ws, id, 3);
    expect(told("ben")).toBe("");

    // Everything or nothing, as with a person.
    expect(await level("ben", id, "mentions")).toEqual({
      status: "no_mentions_only",
    });
    expect(await level("ben", id, "muted")).toEqual({ status: "set" });
    await written(ownAgent, id, mention("ben"));
    await replied(ownAgent, id, answer.id);
    await settle();
    expect(told("ben")).toBe("");
    expect(await getChatChannel(as("ben"), ws, id)).toMatchObject({
      ...{ unread: 1, notify: "muted", counts: false },
    });
    expect(await countBadge(as("ben"))).toBe(0);
  });

  it("in a channel is told to its person like what others write", async () => {
    const id = await filled("open", ["ben"], "Technik");
    await level("ben", id, "all");
    const mine = await written("ben", id);
    await written(ownAgent, id, mention("ben"));
    await written(ownAgent, id);
    await replied(ownAgent, id, mine.id);
    await settle();
    expect(told("ben")).toBe("chat_mention 1, chat_message 1, chat_reply 1");
    expect(told("anna")).toBe("");
    const { items } = await listNotifications(as("ben"), {
      limit: 10,
      after: null,
    });
    expect(items).toMatchObject([
      {
        event: "chat_mention",
        actor: {
          ...{ type: "agent", tokenName: courier.name },
          account: { id: ids.ben, name: "ben" },
        },
        chat: { channelId: id, channelName: "Technik" },
      },
    ]);
  });

  it("is told by one of the workspace as well, which hears nothing itself", async () => {
    const messages = await phoneOfBen();
    const id = await withAgent("ben", helper.id);
    await written("ben", id, `[@Agent](qatlas-one:agent/${helper.id})`);
    await written(workspaceAgent, id, mention("ben"));
    await settle();
    expect(told("ben")).toBe("chat_mention 1");
    expect(await messages()).toMatchObject([
      {
        ...{ id, title: expect.stringMatching(/^Agent ‚.*‘ des Workspace$/) },
        body: "hat dich in einer Direktnachricht erwähnt",
      },
    ]);
    expect(
      sql(
        `SELECT count(*) FROM app.notification WHERE account_id = '${virtual}'`,
      ),
    ).toBe("0");
  });
});

it("a message that concerns nobody leaves nothing, however many are in the channel", async () => {
  const id = await filled("open", ["ben"]);
  admin(
    `INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id) SELECT '${id}', '${ws}', id FROM unnest(ARRAY[${list(crowd)}]::uuid[]) id;`,
  );
  const jobs = () => sql(`SELECT count(*) FROM app.job WHERE ${ofChat}`);
  await written("anna", id);
  expect(jobs()).toBe("0");
  // One for the message, not one for each of those it concerns.
  await written("anna", id, `${mention("ben")} ${mention("cara")}`);
  expect(jobs()).toBe("1");
  expect(sql(`SELECT payload::text FROM app.job WHERE ${ofChat}`)).not.toMatch(
    /qatlas-one:account/,
  );
  await settle();
  expect(
    sql(
      `SELECT count(*) FROM app.notification WHERE account_id IN (${accounts})`,
    ),
  ).toBe("2");
});

describe("quiet hours", () => {
  // Fourteen hours ahead, so that a mix-up with UTC would show.
  const timeZone = "Pacific/Kiritimati";
  const HOUR = 3_600_000;
  const clock = (offset: number) =>
    toLocalTime(new Date(Date.now() + offset).toISOString(), timeZone).time;
  /** They began an hour ago and last until the next day, over midnight or longer. */
  const around = (): QuietHours => ({
    enabled: true,
    days: [1, 2, 3, 4, 5, 6, 7],
    from: clock(-HOUR),
    until: clock(-2 * HOUR),
  });
  const PATH = "/notifications/quiet-hours";
  const waiting = () =>
    sql(
      `SELECT string_agg(extract(epoch FROM run_at)::bigint::text, ',') FROM app.job WHERE ${ofPhones} AND status = 'queued'`,
    );
  /** As if they were over: they end, and what waits is due. */
  async function end() {
    await ok(call("PUT", PATH, { ...around(), enabled: false }));
    admin(
      `UPDATE app.job SET run_at = now() WHERE ${ofPhones} AND status = 'queued';`,
    );
    await settle();
  }

  it("are off at first, belong to the account and follow its time zone", async () => {
    expect(await ok(call("GET", PATH))).toEqual({
      ...{ enabled: false, days: [1, 2, 3, 4, 5, 6, 7] },
      ...{ from: "22:00", until: "07:00", timeZone: "Europe/Berlin" },
    });
    sql(
      `INSERT INTO app.account_time_zone (account_id, time_zone, chosen) VALUES ('${ids.ben}', '${timeZone}', true)`,
    );
    const chosen = {
      ...{ enabled: true, days: [5, 1, 5] },
      ...{ from: "21:30", until: "06:15" },
    };
    const stored = { ...chosen, days: [1, 5], timeZone };
    expect(await ok(call("PUT", PATH, chosen))).toEqual(stored);
    expect(await ok(call("GET", PATH))).toEqual(stored);
    for (const wrong of [
      { days: [] },
      { days: [0] },
      { from: "24:00" },
      { until: "7:00" },
    ]) {
      await ok(call("PUT", PATH, { ...chosen, ...wrong }), 400);
    }
    const out = acting(
      ids.anna,
      `SELECT 'sees ' || count(*) FROM app.notification_quiet_hours;
INSERT INTO app.notification_quiet_hours VALUES ('${ids.cara}', true, '{1}', '10:00', '11:00');`,
    );
    expect(out).toContain("sees 0");
    expect(out).toContain("row-level security");
  });

  it("hold back what goes to the phone, and it comes once when they are over", async () => {
    sql(
      `INSERT INTO app.account_time_zone (account_id, time_zone, chosen) VALUES ('${ids.ben}', '${timeZone}', true)`,
    );
    const messages = await phoneOfBen();
    const quiet = around();
    await ok(call("PUT", PATH, quiet));
    const id = await filled("open", ["ben"], "Technik");
    const direct = await conversation("anna", "ben");
    await written("anna", id, mention("ben"));
    await written("anna", direct);
    await settle();
    expect(await messages()).toEqual([]);
    // The app shows it at once.
    expect(await listed(as("ben"))).toEqual(["chat_mention 1"]);
    const over = quietUntil(quiet, timeZone, new Date())!.getTime() / 1000;
    const times = waiting().split(",").map(Number);
    expect(times).toHaveLength(2);
    for (const time of times) expect(Math.abs(time - over)).toBeLessThan(5);

    // More in the same conversation, also after five minutes, and one that is read meanwhile.
    later(6);
    await written("anna", id, mention("ben"));
    await settle();
    expect(waiting().split(",")).toHaveLength(2);
    await readChatChannel(as("ben"), ws, direct, 1);
    expect(await messages()).toEqual([]);
    await end();
    expect(await messages()).toMatchObject([
      { id, body: "hat dich in „Technik“ erwähnt (2 Erwähnungen)" },
    ]);
    // From now on it is five minutes again.
    await written("anna", id, mention("ben"));
    await settle();
    expect(await messages()).toHaveLength(1);
  });

  it("hold back everything else as well", async () => {
    sql(
      `INSERT INTO app.account_time_zone (account_id, time_zone, chosen) VALUES ('${ids.ben}', '${timeZone}', true)`,
    );
    const messages = await phoneOfBen();
    await ok(call("PUT", PATH, around()));
    const [place, note] = [randomUUID(), randomUUID()];
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${ws}', 'Haus');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${place}', '${ws}', 'project', '${ids.ben}', ${role("project_viewer")});
INSERT INTO app.notification (id, account_id, event, events, project_id, actor_id) VALUES ('${note}', '${ids.ben}', 'automation', '{automation}', '${place}', '${ids.anna}');`);
    const job = `type = 'notifications.push' AND payload ->> 'notificationId' = '${note}'`;
    const postponed = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.job WHERE ${job} AND status = 'queued' AND run_at > now() + interval '1 hour'`,
        ),
      (count) => count === "1",
      60_000,
      100,
    );
    expect(postponed).toBe("1");
    expect(await messages()).toEqual([]);
    await ok(call("PUT", PATH, { ...around(), enabled: false }));
    sql(`UPDATE app.job SET run_at = now() WHERE ${job} AND status = 'queued'`);
    const got = await waitFor(messages, (all) => all.length > 0, 60_000, 200);
    expect(got).toMatchObject([{ id: note, badge: 1 }]);
  });
});
