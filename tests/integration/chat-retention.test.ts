import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeChatRetention,
  createChatChannel,
  createTaskFromChatMessage,
  deleteChatMessage,
  getChatChannel,
  getChatMessage,
  getChatRetention,
  getChatThread,
  inviteToChatChannel,
  listChatConversations,
  listChatMessageChanges,
  listChatMessages,
  listChatNews,
  openChatConversation,
  purgeExpiredChatMessages,
  readChatChannel,
  setChatReaction,
  writeChatMessage,
  writeChatReply,
  type ChatChannelKind,
} from "@/lib/chat";
import { listChanges } from "@/lib/sync";
import { createApiTokenValue } from "@/lib/tokens/token";
import { isStored } from "./nothing-left";
import { changedBy } from "./protokoll-einstellungen-daten";
import {
  baseUrl,
  compose,
  databaseSession,
  filesScanned,
  isWaiting,
  psql,
  psqlSession,
  waitFor,
} from "./stack";

// How long the messages of a workspace stay: who chooses it, from when on it counts, what the worker deletes and what
// everybody else learns of it. The operations run against the runtime role through psql-db.ts, files over HTTP. Every
// test has a workspace of its own, as the time counts for all of it. All messages are made up here.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = ["owner", "admin", "anna", "ben", "guest", "outsider"] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const token = { id: randomUUID(), ...createApiTokenValue() };
const workspaces: string[] = [];

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toMatch(/ERROR|FATAL/);
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const as = (n: Name): Actor => ({ accountId: ids[n] });
const agent: Actor = { accountId: ids.owner, tokenId: token.id };
/** Statements of the runtime role, without an actor as the worker. */
const acting = (actor: Actor | null, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${actor?.accountId ?? ""}', true), set_config('buketz.acting_token', '${actor?.tokenId ?? ""}', true) \\g /dev/null
${statements}
COMMIT;`,
  );

function workspace(): string {
  const id = randomUUID();
  workspaces.push(id);
  admin(`INSERT INTO app.workspace (id, name) VALUES ('${id}', 'Retention ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .filter((n) => n !== "outsider")
    .map(
      (n) =>
        `('${id}', '${ids[n]}', ${role(n === "anna" || n === "ben" ? "member" : n)})`,
    )
    .join(",")};`);
  return id;
}
/** A channel of anna with ben in it. */
async function channelIn(ws: string, kind: ChatChannelKind = "open") {
  const made = await createChatChannel(as("anna"), ws, { name: "Runde", kind });
  if (made.status !== "created") throw new Error(made.status);
  await inviteToChatChannel(as("anna"), ws, made.channel.id, ids.ben);
  return made.channel.id;
}
/** Messages of anna in this order, each so many days old. */
async function written(ws: string, channel: string, ...ages: number[]) {
  const made: string[] = [];
  for (const age of ages) {
    const id = randomUUID();
    const result = await writeChatMessage(as("anna"), ws, channel, {
      id,
      body: `Text ${run} ${made.length + 1}`,
    });
    expect(result).toMatchObject({ status: "created" });
    admin(
      `UPDATE app.chat_message SET created_at = now() - interval '${age} days' WHERE id = '${id}';`,
    );
    made.push(id);
  }
  return made;
}
async function replied(
  ws: string,
  channel: string,
  thread: string,
  age: number,
) {
  const id = randomUUID();
  expect(
    await writeChatReply(as("ben"), ws, channel, thread, {
      id,
      body: `Antwort ${run}`,
    }),
  ).toMatchObject({ status: "created" });
  admin(`UPDATE app.chat_message SET created_at = now() - interval '${age} days' WHERE id = '${id}';
UPDATE app.chat_thread SET last_reply_at = now() - interval '${age} days' WHERE id = '${thread}';`);
  return id;
}
const versionOf = async (ws: string) =>
  (await getChatRetention(as("owner"), ws))!.version;
const choose = async (
  ws: string,
  days: number | null,
  confirmed: number | null = null,
) =>
  changeChatRetention(as("owner"), ws, {
    ...{ days, version: await versionOf(ws), confirmed },
  });
/** As an owner does it who confirms what is asked. */
async function shorten(ws: string, days: number) {
  const asked = await choose(ws, days);
  if (asked.status !== "confirmation_required") throw new Error(asked.status);
  const result = await choose(ws, days, asked.messages);
  if (result.status !== "changed") throw new Error(result.status);
  return { messages: asked.messages, retention: result.retention };
}
/** The time counts already, as after seven days. */
const keep = (ws: string, days: number) =>
  admin(
    `UPDATE app.workspace_setting SET chat_days = ${days}, chat_next_days = NULL, chat_next_from = NULL WHERE workspace_id = '${ws}';`,
  );
const passBy = (ws: string, time: string) =>
  admin(
    `UPDATE app.workspace_setting SET chat_next_from = chat_next_from - interval '${time}' WHERE workspace_id = '${ws}';`,
  );
const expire = () => purgeExpiredChatMessages(() => false);
const step = (channel: string, most: number) =>
  acting(null, `SELECT app.purge_expired_chat('${channel}', ${most});`);
const left = (...messages: string[]) =>
  messages.filter(
    (id) =>
      sql(`SELECT count(*) FROM app.chat_message WHERE id = '${id}'`) === "1",
  );
const daysUntil = (at: string) => (Date.parse(at) - Date.now()) / 86_400_000;

beforeAll(() => {
  // A task that is made from a message has its links read.
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  const secret = compose([
    ...["exec", "-T", "app", "printenv", "BETTER_AUTH_SECRET"],
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-retention-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${token.id}', '${ids.owner}', 'retention ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() => {
  const accounts = list(Object.values(ids));
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.workspace WHERE id IN (${list(workspaces)});
DELETE FROM app.account_event WHERE target_id IN (${accounts}) OR actor_id IN (${accounts});
DELETE FROM app.auth_user WHERE id IN (${accounts});
DELETE FROM app.file_finding WHERE workspace_id IN (${list(workspaces)});
INSERT INTO app.job (type) VALUES ('files.cleanup');`);
});

describe("without a choice of an owner", () => {
  it("every message stays, whoever asks for the deletion", async () => {
    const ws = workspace();
    const channel = await channelIn(ws);
    const messages = await written(ws, channel, 9000, 5000, 1);
    expect(await getChatRetention(as("owner"), ws)).toEqual({
      ...{ days: null, next: null, version: expect.any(Number) },
    });
    await expire();
    expect(step(channel, 100)).toBe("f");
    // Also when the settings of the workspace are not there at all.
    admin(`DELETE FROM app.workspace_setting WHERE workspace_id = '${ws}';`);
    await expire();
    expect(step(channel, 100)).toBe("f");
    expect(left(...messages)).toEqual(messages);
  });

  it("the runtime role can neither delete a message nor set a time by itself", async () => {
    const ws = workspace();
    const channel = await channelIn(ws);
    const [message] = await written(ws, channel, 9000);
    for (const statement of [
      `DELETE FROM app.chat_message WHERE id = '${message}';`,
      `UPDATE app.workspace_setting SET chat_days = 30 WHERE workspace_id = '${ws}';`,
      `UPDATE app.chat_head SET expired_through = 1 WHERE channel_id = '${channel}';`,
    ]) {
      for (const actor of [null, as("owner")]) {
        expect(acting(actor, statement)).toContain("permission denied");
      }
    }
    for (const call of [
      `app.purge_expired_chat('${channel}', 100)`,
      "app.expired_chats()",
      "app.begin_chat_days()",
    ]) {
      expect(acting(as("owner"), `SELECT ${call};`)).toContain(
        "only the worker",
      );
    }
    // Nor does the database keep a time that is too short, whoever writes it.
    for (const values of [
      "chat_days = 29",
      "chat_days = 3654",
      "chat_next_days = 30",
      "chat_next_from = now()",
      "chat_days = 30, chat_next_days = 30, chat_next_from = now()",
    ]) {
      expect(
        psqlSession(
          "postgres",
          `UPDATE app.workspace_setting SET ${values} WHERE workspace_id = '${ws}';`,
        ),
      ).toContain("violates check constraint");
    }
    expect(left(message!)).toEqual([message]);
  });
});

describe("the choice", () => {
  it("is that of an owner in person, and everybody in the workspace sees it", async () => {
    const ws = workspace();
    const version = await versionOf(ws);
    const input = { days: 30, version, confirmed: 0 };
    const change = (actor: Actor) => changeChatRetention(actor, ws, input);
    for (const n of ["admin", "anna", "guest"] as const) {
      expect(await change(as(n))).toEqual({ status: "forbidden" });
      expect(await getChatRetention(as(n), ws)).toEqual({
        ...{ days: null, next: null, version },
      });
    }
    expect(await change(as("outsider"))).toEqual({ status: "not_found" });
    expect(await getChatRetention(as("outsider"), ws)).toBeNull();
    // Not even with a token of an owner.
    expect((await change(agent)).status).not.toBe("changed");
    expect(await getChatRetention(agent, ws)).toBeNull();
    const direct = `SELECT app.change_chat_days('${ws}', 30, ${version}, 0);`;
    for (const actor of [agent, as("admin"), as("anna")]) {
      expect(acting(actor, direct)).toContain("only an owner");
    }
    admin(
      `UPDATE app.auth_two_factor SET verified = false WHERE user_id = '${ids.owner}';`,
    );
    try {
      expect(await change(as("owner"))).toEqual({ status: "totp_required" });
      expect(acting(as("owner"), direct)).toContain("only an owner");
    } finally {
      admin(
        `UPDATE app.auth_two_factor SET verified = true WHERE user_id = '${ids.owner}';`,
      );
    }
    for (const days of [29, 3654, 45.5, "30", undefined]) {
      expect(
        await changeChatRetention(as("owner"), ws, { ...input, days }),
      ).toEqual({ status: "invalid" });
    }
    expect(
      await changeChatRetention(as("owner"), ws, {
        ...input,
        version: version + 1,
      }),
    ).toEqual({ status: "version_conflict", currentVersion: version });
    expect(await getChatRetention(as("owner"), ws)).toEqual({
      ...{ days: null, next: null, version },
    });
  });

  it("of a shorter time tells how much is lost and counts after seven days", async () => {
    const ws = workspace();
    const open = await channelIn(ws);
    const hidden = await channelIn(ws, "private");
    // Those of 25 days are over in a week, deleted ones do not count, and a thread goes with all of its replies.
    const old = await written(ws, open, 60, 50, 25, 20);
    await deleteChatMessage(as("anna"), ws, open, old[1]!, 1);
    await replied(ws, open, old[0]!, 40);
    await replied(ws, open, old[2]!, 1);
    const secret = await written(ws, hidden, 40);

    expect(await choose(ws, 30)).toEqual({
      ...{ status: "confirmation_required", messages: 3 },
    });
    expect(await choose(ws, 30, 2)).toMatchObject({ messages: 3 });
    expect((await getChatRetention(as("owner"), ws))!.next).toBeNull();
    const { retention } = await shorten(ws, 30);
    expect(retention).toMatchObject({ days: null, next: { days: 30 } });
    expect(daysUntil(retention.next!.from)).toBeCloseTo(7, 1);
    // Whoever reads the chat is told of it, also a guest.
    expect(await getChatRetention(as("guest"), ws)).toEqual(retention);
    const news = await listChanges(as("anna"), ws, { after: 0, limit: 100 });
    expect(JSON.stringify(news)).toContain('"chat_retention"');

    await expire();
    expect(left(...old, ...secret)).toHaveLength(5);
    passBy(ws, "7 days");
    await expire();
    expect(await getChatRetention(as("anna"), ws)).toMatchObject({
      ...{ days: 30, next: null },
    });
    expect(left(...old, ...secret)).toEqual([old[2], old[3]]);
  });

  it("can be taken back until then, and never counts earlier through another one", async () => {
    const ws = workspace();
    const channel = await channelIn(ws);
    const messages = await written(ws, channel, 400, 100, 60);
    expect((await shorten(ws, 365)).messages).toBe(1);
    // The next one begins anew, whether it is shorter or longer than the one that waits.
    for (const [days, lost] of [
      [90, 2],
      [180, 1],
      [30, 3],
    ] as const) {
      passBy(ws, "6 days");
      const { messages: told, retention } = await shorten(ws, days);
      expect(told).toBe(lost);
      expect(retention).toMatchObject({ days: null, next: { days } });
      expect(daysUntil(retention.next!.from)).toBeCloseTo(7, 1);
    }
    // The same once more changes nothing.
    passBy(ws, "6 days");
    const version = await versionOf(ws);
    const same = await choose(ws, 30);
    expect(same).toMatchObject({ status: "changed", retention: { version } });
    if (same.status !== "changed") throw new Error();
    expect(daysUntil(same.retention.next!.from)).toBeCloseTo(1, 1);

    expect(await choose(ws, null)).toMatchObject({
      ...{ status: "changed", retention: { days: null, next: null } },
    });
    await expire();
    expect(left(...messages)).toEqual(messages);
  });

  it("goes on with the former time until a shorter one counts, and lengthens at once", async () => {
    const ws = workspace();
    const channel = await channelIn(ws);
    const messages = await written(ws, channel, 400, 100, 1);
    keep(ws, 365);
    // What goes anyway is not lost by the change.
    expect((await shorten(ws, 90)).messages).toBe(1);
    await expire();
    expect(left(...messages)).toEqual(messages.slice(1));
    expect(await choose(ws, 730)).toMatchObject({
      retention: { days: 730, next: null },
    });
    await expire();
    expect(left(...messages)).toEqual(messages.slice(1));
  });

  it("begins the seven days again when it comes to life long after them, as from a backup", async () => {
    const ws = workspace();
    const [message] = await written(ws, await channelIn(ws), 100);
    await shorten(ws, 30);
    passBy(ws, "20 days");
    await expire();
    const now = (await getChatRetention(as("owner"), ws))!;
    expect(now).toMatchObject({ days: null, next: { days: 30 } });
    expect(daysUntil(now.next!.from)).toBeCloseTo(7, 1);
    expect(left(message!)).toEqual([message]);
  });

  it("is in the audit log, without how much was lost", async () => {
    const ws = workspace();
    await written(ws, await channelIn(ws), 100);
    const line = { action: "settings", kind: "workspace", id: ws };
    const chosen = { chatDays: 30, chatDaysFrom: expect.any(String) };
    const [first, ...none] = await changedBy(() => shorten(ws, 30), ws);
    expect(none).toEqual([]);
    expect(first).toMatchObject({ ...line, account: ids.owner });
    expect(first!.before).toEqual({ chatDays: null });
    expect(first!.after).toEqual(chosen);
    const [back] = await changedBy(() => choose(ws, null), ws);
    expect(back).toMatchObject({ ...line, before: chosen });
    expect(back!.after).toEqual({ chatDays: null });
    // Neither a refusal nor the worker is a change of anybody.
    expect(await changedBy(() => choose(ws, 30), ws)).toEqual([]);
    await shorten(ws, 30);
    passBy(ws, "7 days");
    expect(await changedBy(expire, ws)).toEqual([]);
    expect((await getChatRetention(as("owner"), ws))!.days).toBe(30);
  });
});

describe("the deletion", () => {
  it("takes a message with all that hangs on it, and leaves its task and other workspaces", async () => {
    const ws = workspace();
    const other = workspace();
    const channel = await channelIn(ws);
    const project = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Umzug');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${project}', '${ws}', 'project', '${ids.anna}', ${role("project_editor")});`);
    const untouched = await written(other, await channelIn(other), 900);
    const secret = `Geheimnis-${randomUUID()}`;
    const [old, young] = await written(ws, channel, 100, 1);
    const reply = await replied(ws, channel, old!, 90);
    admin(
      `UPDATE app.chat_message SET body = '${secret}' WHERE id IN ('${old}', '${reply}');`,
    );
    await setChatReaction(as("ben"), ws, channel, old!, {
      ...{ emoji: "👍", reacted: true },
    });
    const made = await createTaskFromChatMessage(
      as("anna"),
      ws,
      channel,
      old!,
      project,
    );
    if (made.status !== "created") throw new Error(made.status);
    const inTask = sql(
      `SELECT count(*) FROM app.task t WHERE t::text LIKE '%${secret}%'`,
    );
    const found = () =>
      sql(
        `SELECT count(*) FROM app.chat_search_entry WHERE message_id IN ('${old}', '${reply}')`,
      );
    expect(found()).toBe("2");
    keep(ws, 30);
    await expire();
    expect(found()).toBe("0");
    expect(left(old!, reply, young!, ...untouched)).toEqual([
      young,
      ...untouched,
    ]);
    // Nowhere is the text left but in the task that somebody made from it.
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.chat_message m WHERE m::text LIKE '%${secret}%')
              + (SELECT count(*) FROM app.idempotency_key k WHERE k::text LIKE '%${secret}%')
              + (SELECT count(*) FROM app.job j WHERE j::text LIKE '%${secret}%')`,
      ),
    ).toBe("0");
    expect(
      sql(`SELECT count(*) FROM app.task t WHERE t::text LIKE '%${secret}%'`),
    ).toBe(inTask);
    for (const table of [
      "chat_thread WHERE id",
      "chat_thread_member WHERE thread_id",
      "chat_reaction WHERE message_id",
      "chat_message_link WHERE message_id",
    ]) {
      expect(sql(`SELECT count(*) FROM app.${table} = '${old}'`), table).toBe(
        "0",
      );
    }
    expect(await getChatMessage(as("ben"), ws, channel, old!)).toBeNull();
    expect(await getChatThread(as("ben"), ws, channel, old!)).toBeNull();
  });

  it("keeps a thread as a whole until its last reply is over", async () => {
    const ws = workspace();
    const channel = await channelIn(ws);
    const [old, between, emptied] = await written(ws, channel, 300, 200, 100);
    const reply = await replied(ws, channel, old!, 290);
    const last = await replied(ws, channel, old!, 2);
    const only = await replied(ws, channel, emptied!, 1);
    keep(ws, 30);
    await expire();
    expect(left(old!, between!, emptied!, reply, last, only)).toEqual([
      ...[old, emptied, reply, last, only],
    ]);
    expect(await getChatThread(as("anna"), ws, channel, old!)).toMatchObject({
      lastPosition: 2,
    });
    // Without its only reply nothing holds the message any more.
    await deleteChatMessage(as("ben"), ws, channel, only, 1);
    admin(
      `UPDATE app.chat_thread SET last_reply_at = now() - interval '40 days' WHERE id = '${old}';`,
    );
    await expire();
    expect(left(old!, emptied!, reply, last, only)).toEqual([]);
  });

  it("reaches private channels and direct conversations, which leave the list once they are empty", async () => {
    const ws = workspace();
    const hidden = await channelIn(ws, "private");
    const opened = await openChatConversation(as("anna"), ws, ids.ben);
    if (opened.status !== "opened") throw new Error(opened.status);
    const direct = opened.conversation.id;
    const messages = [
      ...(await written(ws, hidden, 100, 1)),
      ...(await written(ws, direct, 100, 1)),
    ];
    const listed = async () =>
      (await listChatConversations(as("ben"), ws, { limit: 10, after: null }))!
        .items;
    keep(ws, 30);
    await expire();
    expect(left(...messages)).toEqual([messages[1], messages[3]]);
    expect(await listed()).toMatchObject([{ id: direct, unread: 1 }]);
    admin(
      `UPDATE app.chat_message SET created_at = now() - interval '40 days' WHERE channel_id = '${direct}';`,
    );
    await expire();
    expect(await listed()).toEqual([]);
    await written(ws, direct, 0);
    expect(await listed()).toMatchObject([{ id: direct, unread: 1 }]);
  });

  it("goes on after it was stopped, and each step is complete by itself", async () => {
    const ws = workspace();
    const channel = await channelIn(ws);
    const COUNT = 450;
    const count = () =>
      Number(
        sql(
          `SELECT count(*) FROM app.chat_message WHERE channel_id = '${channel}'`,
        ),
      );
    admin(`INSERT INTO app.chat_message (id, channel_id, position, seq, body, created_at)
  SELECT gen_random_uuid(), '${channel}', n, n, 'x', now() - interval '100 days' + n * interval '1 minute' FROM generate_series(1, ${COUNT}) n;
UPDATE app.chat_head SET last_position = ${COUNT}, last_seq = ${COUNT} WHERE channel_id = '${channel}';`);
    keep(ws, 30);
    let asked = 0;
    // Once for the times that begin, once for each step.
    await purgeExpiredChatMessages(() => ++asked > 2);
    expect(count()).toBe(COUNT - 200);
    const state = await listChatMessageChanges(as("ben"), ws, channel, {
      ...{ after: COUNT, limit: 10 },
    });
    if (state.status !== "ok") throw new Error(state.status);
    expect(state).toMatchObject({ items: [], seq: COUNT + 1, hasMore: false });
    // What it tells is exactly what is gone.
    expect(
      sql(
        `SELECT count(*) FILTER (WHERE created_at < '${state.expiredBefore}') FROM app.chat_message WHERE channel_id = '${channel}'`,
      ),
    ).toBe("0");
    expect((await getChatChannel(as("ben"), ws, channel))!.unread).toBe(
      COUNT - 200,
    );
    await expire();
    expect(count()).toBe(0);
    // And nothing is left to do.
    expect(acting(null, "SELECT app.expired_chats();")).not.toContain(channel);
  });

  it("waits for whoever is replying, and whoever comes too late finds no thread", async () => {
    const ws = workspace();
    const channel = await channelIn(ws);
    const [first, second] = await written(ws, channel, 100, 90);
    keep(ws, 30);
    const session = databaseSession();
    try {
      await session.run(`BEGIN; SELECT set_config('buketz.acting_account', '${ids.ben}', true);
SELECT app.write_chat_reply('${randomUUID()}', '${first}', 'Gerade noch');`);
      const deleting = expire();
      expect(await isWaiting(`purge_expired_chat(''${channel}`)).toBe("1");
      await session.run("COMMIT;");
      await deleting;
      expect(left(first!, second!)).toEqual([first]);

      admin(
        `UPDATE app.chat_thread SET last_reply_at = now() - interval '40 days' WHERE id = '${first}';`,
      );
      await session.run(
        `BEGIN; SELECT app.purge_expired_chat('${channel}', 100);`,
      );
      const late = writeChatReply(as("ben"), ws, channel, first!, {
        ...{ id: randomUUID(), body: "Zu spät" },
      });
      expect(await isWaiting(channel)).toBe("1");
      await session.run("COMMIT;");
      expect(await late).toEqual({ status: "not_found" });
    } finally {
      await session.end();
    }
  });
});

describe("whoever reads", () => {
  it("has the right number of unread messages at once", async () => {
    const ws = workspace();
    const channel = await channelIn(ws);
    const messages = await written(ws, channel, 100, 90, 80, 2, 1);
    await replied(ws, channel, messages[1]!, 1);
    await deleteChatMessage(as("anna"), ws, channel, messages[3]!, 1);
    const unread = async (n: Name) =>
      (await getChatChannel(as(n), ws, channel))!.unread;
    expect(await unread("ben")).toBe(4);
    keep(ws, 30);
    await expire();
    // The second one is still there for its thread, and the last one.
    expect(await unread("ben")).toBe(2);
    expect(await unread("anna")).toBe(0);
    await readChatChannel(as("ben"), ws, channel, 2);
    expect(await unread("ben")).toBe(1);
    await readChatChannel(as("ben"), ws, channel, 5);
    expect(await unread("ben")).toBe(0);
    await written(ws, channel, 0);
    expect(await unread("ben")).toBe(1);
    // Also when nothing is left that was there before.
    admin(
      `UPDATE app.chat_message SET created_at = now() - interval '40 days' WHERE channel_id = '${channel}';
UPDATE app.chat_thread SET last_reply_at = now() - interval '40 days' WHERE channel_id = '${channel}';`,
    );
    await expire();
    expect(await unread("ben")).toBe(0);
  });

  it("learns of it when reading on, and pages over the gap", async () => {
    const ws = workspace();
    const channel = await channelIn(ws);
    const messages = await written(ws, channel, 100, 90, 80, 70, 1, 1);
    await replied(ws, channel, messages[1]!, 1);
    const page = (part: { before: number | null } | { after: number }) =>
      listChatMessages(as("ben"), ws, channel, { limit: 2, ...part });
    const { seq } = (await page({ before: null }))!;
    keep(ws, 30);
    await expire();
    const changes = await listChatMessageChanges(as("ben"), ws, channel, {
      ...{ after: seq, limit: 10 },
    });
    if (changes.status !== "ok") throw new Error(changes.status);
    expect(changes).toMatchObject({ items: [], hasMore: false });
    expect(changes.seq).toBeGreaterThan(seq);
    expect(daysUntil(changes.expiredBefore!)).toBeLessThan(-30);
    expect(daysUntil(changes.expiredBefore!)).toBeGreaterThan(-31.1);
    // An open stream is woken and says so, once.
    const news = async (after: number) =>
      listChatNews(as("ben"), ws, [{ channelId: channel, after }], 10);
    expect(await news(seq)).toMatchObject([{ messages: [], hasExpired: true }]);
    expect(await news(changes.seq)).toMatchObject([{ hasExpired: false }]);

    const at = async (part: Parameters<typeof page>[0]) => {
      const found = (await page(part))!;
      return {
        ...{ next: found.next, hasNewer: found.hasNewer },
        positions: found.items.map(({ position }) => position),
      };
    };
    expect(await at({ before: null })).toEqual({
      ...{ positions: [6, 5], next: 5, hasNewer: false },
    });
    expect(await at({ before: 5 })).toEqual({
      ...{ positions: [2], next: null, hasNewer: true },
    });
    expect(await at({ before: 2 })).toEqual({
      ...{ positions: [], next: null, hasNewer: true },
    });
    expect(await at({ after: 0 })).toEqual({
      ...{ positions: [5, 2], next: null, hasNewer: true },
    });
    expect(await at({ after: 2 })).toEqual({
      ...{ positions: [6, 5], next: 5, hasNewer: false },
    });
  });
});

describe("over HTTP", () => {
  const send = (
    method: string,
    path: string,
    who: Name | null,
    body?: object | string,
  ) =>
    fetch(new URL(`/api/v1${path}`, baseUrl), {
      method,
      headers: {
        ...(who
          ? { Cookie: cookies[who], Origin: new URL(baseUrl).origin }
          : { Authorization: `Bearer ${token.token}` }),
        ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
        ...(typeof body === "object" && { "Content-Type": "application/json" }),
      },
      body: typeof body === "object" ? JSON.stringify(body) : body,
    });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function ok<T = any>(answer: Promise<Response>, status = 200) {
    const response = await answer;
    const text = await response.text();
    expect(response.status, text).toBe(status);
    return JSON.parse(text) as T;
  }

  it("an owner changes the time, others read it, and a token does neither", async () => {
    const ws = workspace();
    await written(ws, await channelIn(ws, "private"), 100);
    const path = `/workspaces/${ws}/chat-retention`;
    const start = await ok(send("GET", path, "guest"));
    expect(start).toEqual({
      ...{ days: null, next: null, version: expect.any(Number) },
    });
    const change = (who: Name | null, input: object, status: number) =>
      ok(
        send("PATCH", path, who, {
          days: 30,
          version: start.version,
          ...input,
        }),
        status,
      );
    expect((await change("owner", {}, 409)).error).toMatchObject({
      ...{ code: "confirmation_required", field: "confirmed", messages: 1 },
    });
    for (const days of [29, 3654, "30"]) {
      await change("owner", { days }, 400);
    }
    await change("admin", { confirmed: 1 }, 403);
    await change("outsider", { confirmed: 1 }, 404);
    await change(null, { confirmed: 1 }, 403);
    await ok(send("GET", path, null), 403);
    await ok(send("GET", path, "outsider"), 404);
    const now = await change("owner", { confirmed: 1 }, 200);
    expect(now).toEqual({
      ...{ days: null, version: expect.any(Number) },
      next: { days: 30, from: expect.stringMatching(/^\d{4}-.*Z$/) },
    });
    expect((await change("owner", { confirmed: 1 }, 409)).error).toMatchObject({
      ...{ code: "version_conflict", currentVersion: now.version },
    });
    expect(await ok(send("GET", path, "ben"))).toEqual(now);
  });

  it("the files of the chat go with their messages and count no longer, those of a place stay", async () => {
    const ws = workspace();
    const channel = await channelIn(ws);
    const upload = async (at: string) => {
      const { id } = await ok<{ id: string }>(
        send(
          "POST",
          `${at}/files?name=Datei.txt`,
          "anna",
          `Inhalt ${randomUUID()}`,
        ),
        201,
      );
      return id;
    };
    const channels = `/workspaces/${ws}/chat-channels`;
    const files = [
      await upload(`${channels}/${channel}`),
      await upload(`${channels}/${channel}`),
      await upload(`${channels}/${channel}`),
    ];
    await filesScanned(ws);
    const project = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Projekt');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${project}', '${ws}', 'project', '${ids.anna}', ${role("project_editor")});`);
    const write = async (file: string, thread = "") => {
      const id = randomUUID();
      await ok(
        send("POST", `${channels}/${channel}/messages${thread}`, "anna", {
          ...{ id, body: "", files: [file] },
        }),
        201,
      );
      return id;
    };
    const old = await write(files[0]!);
    await write(files[1]!, `/${old}/replies`);
    const young = await write(files[2]!);
    const copy = await ok<{ id: string }>(
      send("POST", `${channels}/${channel}/files/${files[0]}/copy`, "anna", {
        projectId: project,
      }),
      201,
    );
    const kept = (which: string[]) =>
      sql(
        `SELECT string_agg(id::text, ' ' ORDER BY id) FROM app.file WHERE id IN (${list(which)})`,
      );
    const sum = (table: string) =>
      sql(`SELECT ${table} WHERE workspace_id = '${ws}'`);
    const keys = sql(
      `SELECT storage_key FROM app.file_version WHERE file_id IN (${list(files.slice(0, 2))})`,
    ).split("\n");
    expect(keys.map(isStored)).toEqual([true, true]);
    admin(`UPDATE app.chat_message SET created_at = now() - interval '100 days' WHERE id = '${old}';
UPDATE app.chat_thread SET last_reply_at = now() - interval '100 days' WHERE id = '${old}';`);
    keep(ws, 30);
    await expire();
    expect(left(old, young)).toEqual([young]);
    expect(kept([...files, copy.id])).toBe(
      [files[2]!, copy.id].toSorted().join(" "),
    );
    // What the limit of the workspace goes by.
    expect(sum("sum(bytes) FROM app.workspace_storage_change")).toBe(
      sum("sum(size) FROM app.file_version"),
    );
    sql("INSERT INTO app.job (type) VALUES ('files.cleanup')");
    expect(
      await waitFor(
        async () => keys.some(isStored),
        (some) => !some,
        60_000,
        200,
      ),
    ).toBe(false);
  });
});
