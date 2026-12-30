import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeChatChannel,
  changeChatMessage,
  createChatChannel,
  deleteChatChannel,
  deleteChatMessage,
  getChatChannel,
  getChatMessage,
  getChatThread,
  inviteToChatChannel,
  joinChatChannel,
  leaveChatChannel,
  listChatMessageChanges,
  listChatMessages,
  listChatNews,
  listChatReactions,
  listChatReplies,
  listChatReplyChanges,
  listChatThreads,
  listChatThreadsRead,
  listChatThreadStates,
  purgeChatChannels,
  readChatChannel,
  readChatThread,
  setChatReaction,
  writeChatMessage,
  writeChatReply,
  type ChatChannelKind,
  type ChatMessagePage,
} from "@/lib/chat";
import {
  CHAT_REACTION_PEOPLE_SHOWN,
  CHAT_REACTIONS_MAX,
  CHAT_THREAD_PEOPLE_SHOWN,
} from "@/lib/chat/rules";
import { createApiTokenValue } from "@/lib/tokens/token";
import { psql, psqlSession } from "./stack";

// Threads and reactions: the operations against the runtime role through psql-db.ts. Accounts and
// workspaces are created and removed with SQL. Every test makes its own channels.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "owner",
  "anna",
  "ben",
  "cara",
  "dora",
  "guest",
  "outsider", // owner of the other workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const token = { id: randomUUID(), ...createApiTokenValue() };

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const as = (n: Name): Actor => ({ accountId: ids[n] });
const agent: Actor = { accountId: ids.anna, tokenId: token.id };
const person = (n: Name) => ({ id: ids[n], name: n });

/** Statements of the runtime role for the actor, in one transaction. */
const acting = ({ accountId, tokenId = "" }: Actor, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${statements}
COMMIT;`,
  );

/** A channel with these people in it. */
async function filled(n: Name, kind: ChatChannelKind, others: Name[] = []) {
  const result = await createChatChannel(as(n), ws.own, {
    name: "Runde",
    kind,
  });
  if (result.status !== "created") throw new Error(result.status);
  for (const other of others) {
    await inviteToChatChannel(as(n), ws.own, result.channel.id, ids[other]);
  }
  return result.channel.id;
}
async function written(n: Name, channel: string, body = "Hallo") {
  const result = await writeChatMessage(as(n), ws.own, channel, {
    id: randomUUID(),
    body,
  });
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}
const reply = (
  who: Name | Actor,
  channel: string,
  thread: string,
  body = "Antwort",
  id: string = randomUUID(),
) =>
  writeChatReply(
    typeof who === "string" ? as(who) : who,
    ws.own,
    channel,
    thread,
    { id, body },
  );
async function replied(
  n: Name,
  channel: string,
  thread: string,
  body?: string,
) {
  const result = await reply(n, channel, thread, body);
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}
const remove = (n: Name, channel: string, message: string, version = 1) =>
  deleteChatMessage(as(n), ws.own, channel, message, version);
const react = (
  who: Name | Actor,
  channel: string,
  message: string,
  emoji = "👍",
  reacted = true,
) =>
  setChatReaction(
    typeof who === "string" ? as(who) : who,
    ws.own,
    channel,
    message,
    { emoji, reacted },
  );
const message = async (n: Name, channel: string, id: string) =>
  (await getChatMessage(as(n), ws.own, channel, id))!;
const read = (n: Name, channel: string, thread: string, position: number) =>
  readChatThread(as(n), ws.own, channel, thread, position);
/** How far the account has read in the thread, how long it is, and what is unread. */
async function state(n: Name, channel: string, thread: string) {
  const { readPosition, lastPosition, unread } = (await getChatThread(
    as(n),
    ws.own,
    channel,
    thread,
  ))!;
  return [readPosition, lastPosition, unread];
}
const threads = async (n: Name, limit = 100) =>
  (await listChatThreads(as(n), ws.own, { limit, after: null }))!;
const head = (channel: string) =>
  sql(
    `SELECT last_position, last_seq FROM app.chat_head WHERE channel_id = '${channel}'`,
  );
const PAGE = { limit: 100, before: null };

const NOT_FOUND = { status: "not_found" };
const NOT_JOINED = { status: "not_joined" };
const ARCHIVED = { status: "archived" };

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-threads-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Threads 1 ${run}'), ('${ws.other}', 'Threads 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    ...(["anna", "ben", "cara", "dora"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.own, "guest", "guest"),
    member(ws.other, "outsider", "owner"),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${token.id}', '${ids.anna}', 'threads ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() => {
  admin(`DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});`);
});

describe("a reply", () => {
  it("stands in the thread, not in the channel, and its message tells of it", async () => {
    const channel = await filled("anna", "open", ["ben", "cara"]);
    const first = await written("anna", channel, "Frage");
    await readChatChannel(as("ben"), ws.own, channel, 1);
    const answer = await replied("ben", channel, first.id, "Antwort");
    expect(answer).toMatchObject({
      threadId: first.id,
      position: 1,
      seq: 2,
      body: "Antwort",
      version: 1,
      revision: 1,
      thread: null,
      reactions: [],
    });
    await replied("cara", channel, first.id);
    const last = await replied("ben", channel, first.id);

    const page = await listChatMessages(as("ben"), ws.own, channel, PAGE);
    expect(page!.items).toEqual([
      {
        ...first,
        seq: 7,
        revision: 4,
        thread: {
          replies: 3,
          lastReplyAt: last.createdAt,
          people: [person("anna"), person("ben"), person("cara")],
        },
      },
    ]);
    expect(head(channel)).toBe("1|7");
    // Nobody has anything new in the channel.
    for (const n of ["anna", "ben"] as const) {
      expect(await getChatChannel(as(n), ws.own, channel)).toMatchObject({
        lastPosition: 1,
        unread: 0,
      });
    }
    // Whoever goes on in the channel gets the message once more, in the thread the replies.
    const since = { after: first.seq, limit: 10 };
    expect(
      await listChatMessageChanges(as("ben"), ws.own, channel, since),
    ).toMatchObject({ items: [{ id: first.id, revision: 4 }], seq: 7 });
    expect(
      await listChatReplyChanges(as("ben"), ws.own, channel, first.id, since),
    ).toMatchObject({
      items: [{ position: 1 }, { position: 2 }, { position: 3 }],
      seq: 7,
      hasMore: false,
    });
  });

  it("has no replies of its own, and an id means the same place", async () => {
    const channel = await filled("anna", "open", ["ben"]);
    const [first, other] = [
      await written("anna", channel),
      await written("anna", channel),
    ];
    const answer = await replied("anna", channel, first.id);
    expect(await reply("ben", channel, answer.id)).toEqual({
      status: "is_reply",
    });
    expect(
      acting(
        as("ben"),
        `SELECT app.write_chat_reply('${randomUUID()}', '${answer.id}', 'x');`,
      ),
    ).toContain("may not write");
    expect(
      await listChatReplies(as("anna"), ws.own, channel, answer.id, PAGE),
    ).toBeNull();
    expect(
      await getChatThread(as("anna"), ws.own, channel, answer.id),
    ).toBeNull();

    expect(await reply("anna", channel, first.id, "x", answer.id)).toEqual({
      status: "existing",
      message: answer,
    });
    const taken = { status: "id_taken" };
    expect(await reply("anna", channel, other.id, "x", answer.id)).toEqual(
      taken,
    );
    expect(await reply("anna", channel, first.id, "x", other.id)).toEqual(
      taken,
    );
    expect(
      await writeChatMessage(as("anna"), ws.own, channel, {
        id: answer.id,
        body: "x",
      }),
    ).toEqual(taken);
    expect((await message("anna", channel, other.id)).thread).toBeNull();
    expect(head(channel)).toBe("2|4");
  });

  it("is changed and deleted like a message, and then no longer counts", async () => {
    const channel = await filled("anna", "open", ["ben", "cara"]);
    const first = await written("anna", channel);
    const [one, two] = [
      await replied("ben", channel, first.id, "Eins"),
      await replied("ben", channel, first.id, "Zwei"),
    ];
    const change = (n: Name) =>
      changeChatMessage(as(n), ws.own, channel, two.id, {
        version: 1,
        body: "Drei",
      });
    expect(await change("anna")).toEqual({ status: "forbidden" });
    expect(await change("ben")).toMatchObject({
      message: { body: "Drei", version: 2, revision: 2, position: 2 },
    });
    expect(await remove("cara", channel, two.id, 2)).toEqual({
      status: "forbidden",
    });
    await react("cara", channel, two.id);
    expect(await remove("anna", channel, two.id, 2)).toMatchObject({
      status: "deleted",
      message: { body: null, reactions: [], position: 2, version: 3 },
    });
    expect((await message("cara", channel, first.id)).thread).toMatchObject({
      replies: 1,
      lastReplyAt: one.createdAt,
    });
    expect(await state("anna", channel, first.id)).toEqual([0, 2, 1]);
    await remove("ben", channel, one.id);
    expect((await message("cara", channel, first.id)).thread).toBeNull();
    // They stay in the thread as deleted, and it can go on.
    const page = () =>
      listChatReplies(as("cara"), ws.own, channel, first.id, PAGE);
    expect((await page())!.items.map(({ body }) => body)).toEqual([null, null]);
    expect((await threads("anna")).items.map(({ id }) => id)).not.toContain(
      first.id,
    );
    await replied("cara", channel, first.id, "Weiter");
    expect((await message("cara", channel, first.id)).thread?.replies).toBe(1);
    expect((await page())!.items[0]).toMatchObject({
      body: "Weiter",
      position: 3,
    });
    expect(
      sql(
        `SELECT count(*) FROM app.chat_message m WHERE m.channel_id = '${channel}' AND m::text ~ 'Eins|Zwei|Drei'`,
      ),
    ).toBe("0");
  });

  it("goes on after its message was deleted, which stays as deleted", async () => {
    const channel = await filled("anna", "open", ["ben"]);
    const first = await written("anna", channel, "Frage");
    await replied("ben", channel, first.id, "Bleibt");
    await react("ben", channel, first.id);
    await remove("anna", channel, first.id);
    await replied("anna", channel, first.id, "Weiter");
    const page = await listChatMessages(as("ben"), ws.own, channel, PAGE);
    expect(page!.items).toMatchObject([
      {
        id: first.id,
        body: null,
        deletedAt: expect.any(String),
        reactions: [],
        thread: { replies: 2, people: [person("anna"), person("ben")] },
      },
    ]);
    const replies = await listChatReplies(
      as("ben"),
      ws.own,
      channel,
      first.id,
      PAGE,
    );
    expect(replies!.items.map(({ body }) => body)).toEqual([
      "Weiter",
      "Bleibt",
    ]);
    expect((await threads("ben")).items[0]).toMatchObject({
      id: first.id,
      message: { body: null },
      unread: 1,
    });
  });

  it("takes being in the channel, and nobody replies in the archive", async () => {
    const channel = await filled("anna", "open", ["ben"]);
    const first = await written("anna", channel);
    const answer = await replied("ben", channel, first.id);
    // Whoever may read the channel reads its threads.
    expect(
      await listChatReplies(as("cara"), ws.own, channel, first.id, PAGE),
    ).toMatchObject({ items: [{ id: answer.id }] });
    expect(await reply("cara", channel, first.id)).toEqual(NOT_JOINED);
    expect(await react("cara", channel, answer.id)).toEqual(NOT_JOINED);
    expect(await read("cara", channel, first.id, 1)).toEqual(NOT_JOINED);
    await changeChatChannel(as("anna"), ws.own, channel, {
      version: 1,
      archived: true,
    });
    expect(await reply("ben", channel, first.id)).toEqual(ARCHIVED);
    expect(await react("ben", channel, first.id)).toEqual(ARCHIVED);
    expect(await remove("ben", channel, answer.id)).toEqual(ARCHIVED);
    // It can still be read, and leaves the sum alone.
    const { items, unread } = await threads("anna");
    expect(items[0]).toMatchObject({
      id: first.id,
      channel: { id: channel, archived: true },
      unread: 1,
    });
    await changeChatChannel(as("anna"), ws.own, channel, {
      version: 2,
      archived: false,
    });
    expect((await threads("anna")).unread).toBe(unread + 1);
    expect(await read("anna", channel, first.id, 1)).toMatchObject({
      status: "read",
    });
  });

  it("is there only for those who may read the channel", async () => {
    const channel = await filled("anna", "private", ["ben", "guest"]);
    const beside = await filled("anna", "open", ["ben"]);
    const first = await written("anna", channel, "Geheim");
    const answer = await replied("guest", channel, first.id, "Geheim");
    await react("guest", channel, first.id);
    await leaveChatChannel(as("guest"), ws.own, channel);
    for (const who of [as("owner"), as("guest"), as("outsider"), agent]) {
      for (const id of [first.id, answer.id]) {
        expect(await getChatMessage(who, ws.own, channel, id)).toBeNull();
        expect(await react(who, channel, id)).toEqual(NOT_FOUND);
        expect(
          await listChatReactions(who, ws.own, channel, id, {
            limit: 10,
            after: null,
          }),
        ).toBeNull();
      }
      expect(await reply(who, channel, first.id)).toEqual(NOT_FOUND);
      expect(
        await listChatReplies(who, ws.own, channel, first.id, PAGE),
      ).toBeNull();
      expect(
        await listChatReplyChanges(who, ws.own, channel, first.id, {
          after: 0,
          limit: 10,
        }),
      ).toEqual(NOT_FOUND);
      expect(await getChatThread(who, ws.own, channel, first.id)).toBeNull();
      expect(await readChatThread(who, ws.own, channel, first.id, 1)).toEqual(
        NOT_FOUND,
      );
      expect(await listChatThreadStates(who, ws.own, [first.id])).toEqual([]);
      // Nor when the database is asked directly.
      expect(
        acting(
          who,
          `SELECT (SELECT count(*) FROM app.chat_thread WHERE id = '${first.id}')
                + (SELECT count(*) FROM app.chat_thread_member WHERE thread_id = '${first.id}')
                + (SELECT count(*) FROM app.chat_reaction WHERE message_id = '${first.id}');`,
        ),
      ).toBe("0");
      expect(
        acting(
          who,
          `SELECT app.write_chat_reply('${randomUUID()}', '${first.id}', 'x');`,
        ),
      ).toContain("may not write");
      expect(
        acting(who, `SELECT app.set_chat_reaction('${first.id}', '👍', true);`),
      ).toContain("may not react");
    }
    expect((await threads("guest")).items).toEqual([]);
    expect(
      await listChatThreads(as("outsider"), ws.own, { limit: 10, after: null }),
    ).toBeNull();
    // Nor under the address of another channel or workspace.
    expect(await reply("anna", beside, first.id)).toEqual(NOT_FOUND);
    expect(await react("anna", beside, first.id)).toEqual(NOT_FOUND);
    expect(
      await listChatReplies(as("anna"), ws.own, beside, first.id, PAGE),
    ).toBeNull();
    expect(
      await getChatThread(as("anna"), ws.other, channel, first.id),
    ).toBeNull();
    // Nobody writes past the functions.
    for (const statement of [
      "UPDATE app.chat_thread SET replies = 9",
      "UPDATE app.chat_thread_member SET read_position = 0",
      "DELETE FROM app.chat_reaction",
      `SELECT app.renumber_chat_message('${first.id}')`,
    ]) {
      expect(acting(as("anna"), `${statement};`)).toContain(
        "permission denied",
      );
    }
  });
});

describe("what is unread in a thread", () => {
  it("counts the replies of others for those who take part, apart from the channel", async () => {
    const channel = await filled("anna", "open", ["ben", "cara"]);
    const first = await written("anna", channel);
    expect(await state("anna", channel, first.id)).toEqual([null, 0, null]);
    await replied("ben", channel, first.id);
    const second = await replied("ben", channel, first.id);
    await replied("anna", channel, first.id);
    expect(await state("anna", channel, first.id)).toEqual([0, 3, 2]);
    expect(await state("ben", channel, first.id)).toEqual([1, 3, 1]);
    // Cara takes no part, so nothing is kept for her.
    expect(await state("cara", channel, first.id)).toEqual([null, 3, null]);
    expect(await read("cara", channel, first.id, 3)).toMatchObject({
      status: "read",
      thread: { readPosition: null, unread: null },
    });

    // Reading the one does not read the other.
    await readChatChannel(as("ben"), ws.own, channel, 1);
    expect(await state("ben", channel, first.id)).toEqual([1, 3, 1]);
    await written("anna", channel);
    expect(await read("ben", channel, first.id, 1_000_000)).toMatchObject({
      status: "read",
      thread: { readPosition: 3, lastPosition: 3, unread: 0 },
    });
    expect(await getChatChannel(as("ben"), ws.own, channel)).toMatchObject({
      readPosition: 1,
      unread: 1,
    });
    // Never back.
    await read("ben", channel, first.id, 1);
    expect(await state("ben", channel, first.id)).toEqual([3, 3, 0]);
    await read("anna", channel, first.id, 1);
    expect(await state("anna", channel, first.id)).toEqual([1, 3, 1]);
    await remove("ben", channel, second.id);
    expect(await state("anna", channel, first.id)).toEqual([1, 3, 0]);

    // A reaction is nothing new.
    await react("ben", channel, first.id);
    expect(await state("anna", channel, first.id)).toEqual([1, 3, 0]);
    // Whoever begins to take part has read what is there.
    await replied("cara", channel, first.id);
    expect(await state("cara", channel, first.id)).toEqual([4, 4, 0]);
    expect(await state("ben", channel, first.id)).toEqual([3, 4, 1]);
    expect(
      await listChatThreadStates(as("ben"), ws.own, [first.id, randomUUID()]),
    ).toEqual([
      {
        channelId: channel,
        threadId: first.id,
        readPosition: 3,
        lastPosition: 4,
        unread: 1,
        counts: true,
      },
    ]);
    expect(await listChatThreadsRead(as("ben"), ws.own, 600)).toContainEqual({
      threadId: first.id,
      readPosition: 3,
    });
    expect(await listChatThreadsRead(as("cara"), ws.own, 600)).toEqual([]);
  });

  it("tells the database only who has read and where", async () => {
    const channel = await filled("anna", "private", ["ben"]);
    const first = await written("anna", channel, "Vertraulich");
    await replied("ben", channel, first.id, "Vertraulich");
    const mark = `SELECT set_config('buketz.acting_account', '${ids.anna}', false);
SELECT app.read_chat_thread('${first.id}', 1);`;
    const out = psqlSession(
      "postgres",
      `LISTEN buketz_chat_reads;\n${mark}\n${mark}\nSELECT 1;`,
    );
    expect(out.match(/Asynchronous notification/g)).toHaveLength(1);
    expect(out).toContain(
      `"buketz_chat_reads" with payload "${ids.anna} ${channel} ${first.id}"`,
    );
    expect(out).not.toContain("Vertraulich");
  });

  it("is there only while in the channel, and begins anew after coming back", async () => {
    const channel = await filled("anna", "open", ["dora"]);
    const first = await written("dora", channel);
    await replied("anna", channel, first.id);
    expect(await threads("dora")).toMatchObject({
      items: [{ id: first.id, unread: 1 }],
      unread: 1,
    });
    await leaveChatChannel(as("dora"), ws.own, channel);
    expect(await threads("dora")).toMatchObject({ items: [], unread: 0 });
    expect(await state("dora", channel, first.id)).toEqual([null, 1, null]);
    await replied("anna", channel, first.id);
    await joinChatChannel(as("dora"), ws.own, channel);
    expect(await state("dora", channel, first.id)).toEqual([2, 2, 0]);
    await replied("anna", channel, first.id);
    expect(await threads("dora")).toMatchObject({
      items: [{ id: first.id, unread: 1 }],
      unread: 1,
    });
  });
});

describe("the threads of an account", () => {
  it("are those it takes part in, the latest reply first, page by page", async () => {
    const channel = await filled("owner", "open", ["ben", "cara"]);
    const roots = [];
    for (const body of ["1", "2", "3"]) {
      roots.push((await written("owner", channel, body)).id);
    }
    const alone = await written("owner", channel, "ohne Antwort");
    const [one, two, three] = roots as [string, string, string];
    for (const root of [one, two, three, one]) {
      await replied("ben", channel, root);
    }
    // Cara only replied to one, and to somebody else.
    await replied("cara", channel, two);
    const page = (after: { key: string; id: string } | null) =>
      listChatThreads(as("owner"), ws.own, { limit: 2, after });
    const first = (await page(null))!;
    expect(first.unread).toBe(5);
    expect(first.items).toMatchObject([
      { id: two, unread: 2, message: { body: "2", thread: { replies: 2 } } },
      { id: one, unread: 2, channel: { id: channel, name: "Runde" } },
    ]);
    const second = (await page(first.next))!;
    expect(second).toMatchObject({
      items: [{ id: three, unread: 1, readPosition: 0, lastPosition: 1 }],
      next: null,
      unread: 5,
    });
    expect((await threads("cara")).items.map(({ id }) => id)).toContain(two);
    for (const n of ["ben", "cara"] as const) {
      const shown = (await threads(n)).items.map(({ id }) => id);
      expect(shown.includes(three)).toBe(n === "ben");
      expect(shown).not.toContain(alone.id);
    }
    await read("owner", channel, two, 2);
    expect((await threads("owner")).unread).toBe(3);
  });

  it("name only the first who took part", async () => {
    const channel = await filled("anna", "open", [
      "ben",
      "cara",
      "dora",
      "owner",
      "guest",
    ]);
    const first = await written("anna", channel);
    const order = ["guest", "dora", "cara", "ben", "owner"] as const;
    for (const n of order) await replied(n, channel, first.id);
    expect((await message("ben", channel, first.id)).thread!.people).toEqual(
      (["anna", ...order] as const)
        .slice(0, CHAT_THREAD_PEOPLE_SHOWN)
        .map(person),
    );
  });
});

describe("many at once", () => {
  it("reply and react without a gap, a loss or an error", async () => {
    const channel = await filled("anna", "open", ["ben", "cara", "dora"]);
    const first = await written("anna", channel);
    const before = sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    );
    const people = ["anna", "ben", "cara", "dora"] as const;
    const same = randomUUID();
    const results = await Promise.all([
      ...Array.from({ length: 8 }, (_, i) =>
        reply(people[i % 4]!, channel, first.id),
      ),
      ...Array.from({ length: 3 }, () =>
        reply("ben", channel, first.id, "Einmal", same),
      ),
      // Everybody with the same one, and each of them twice.
      ...[...people, ...people].map((n) => react(n, channel, first.id)),
      ...people.map((n, i) =>
        react(n, channel, first.id, ["🎉", "👀", "🚀", "❤️"][i]),
      ),
      ...Array.from({ length: 3 }, () => written("cara", channel)),
    ]);
    const told = results.map((it) => ("status" in it ? it.status : "written"));
    expect(told.sort()).toEqual(
      [
        ...Array.from({ length: 9 }, () => "created"),
        ...Array.from({ length: 2 }, () => "existing"),
        ...Array.from({ length: 12 }, () => "changed"),
        ...Array.from({ length: 3 }, () => "written"),
      ].sort(),
    );
    const now = await message("ben", channel, first.id);
    expect(now.thread!.replies).toBe(9);
    expect(
      now.reactions
        .map(({ emoji, count, reacted }) => `${emoji} ${count} ${reacted}`)
        .sort(),
    ).toEqual(
      [
        "👍 4 true",
        "🎉 1 false",
        "👀 1 true",
        "🚀 1 false",
        "❤️ 1 false",
      ].sort(),
    );
    // One number for the message itself, two for each reply, one for each reaction and message.
    expect(head(channel)).toBe(`4|${1 + 9 * 2 + 8 + 3}`);
    expect(now.revision).toBe(1 + 9 + 8);
    const page = await listChatReplies(
      as("ben"),
      ws.own,
      channel,
      first.id,
      PAGE,
    );
    expect(page!.items.map(({ position }) => position)).toEqual(
      Array.from({ length: 9 }, (_, i) => 9 - i),
    );
    // The changes of the workspace know nothing of all that.
    expect(
      sql(
        `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe(before);
  });

  it("pages and catches up in a thread of more than 200 replies", async () => {
    const channel = await filled("anna", "open", ["ben"]);
    const first = await written("anna", channel);
    await replied("ben", channel, first.id, "1");
    const COUNT = 230;
    admin(`INSERT INTO app.chat_message (id, channel_id, thread_id, thread_position, seq, created_by, body)
  SELECT gen_random_uuid(), '${channel}', '${first.id}', n, n + 2, '${ids.ben}', n::text FROM generate_series(2, ${COUNT}) n;
UPDATE app.chat_thread SET last_position = ${COUNT}, replies = ${COUNT} WHERE id = '${first.id}';
UPDATE app.chat_head SET last_seq = ${COUNT + 2} WHERE channel_id = '${channel}';`);
    await replied("ben", channel, first.id, String(COUNT + 1));

    const down: string[] = [];
    let start: number | null = null;
    let before: number | null = null;
    do {
      const page: ChatMessagePage = (await listChatReplies(
        as("anna"),
        ws.own,
        channel,
        first.id,
        { limit: 100, before },
      ))!;
      start ??= page.seq;
      down.push(...page.items.map(({ body }) => body!));
      before = page.next;
    } while (before !== null);
    const all = Array.from({ length: COUNT + 1 }, (_, i) => String(i + 1));
    expect(down).toEqual([...all].reverse());

    const since = async (from: number) => {
      const bodies: (string | null)[] = [];
      let hasMore = true;
      for (let after = from; hasMore;) {
        const result = await listChatReplyChanges(
          as("anna"),
          ws.own,
          channel,
          first.id,
          { after, limit: 100 },
        );
        if (result.status !== "ok") throw new Error(result.status);
        bodies.push(...result.items.map(({ body }) => body));
        ({ seq: after, hasMore } = result);
      }
      return bodies;
    };
    expect(await since(0)).toEqual(all);
    expect(await since(start!)).toEqual([]);
    await replied("anna", channel, first.id, "neu");
    expect(await since(start!)).toEqual(["neu"]);
    expect(
      await listChatReplyChanges(as("anna"), ws.own, channel, first.id, {
        after: 1_000_000,
        limit: 1,
      }),
    ).toEqual({ status: "expired" });
    expect(await state("anna", channel, first.id)).toEqual([
      0,
      COUNT + 2,
      COUNT + 1,
    ]);
    // The channel has one message and nothing else.
    expect(
      (await listChatMessages(as("anna"), ws.own, channel, PAGE))!.items,
    ).toHaveLength(1);
  });

  it("does not hide a reply to an old message from a stream that has just come in", async () => {
    const channel = await filled("anna", "open", ["ben"]);
    const first = await written("anna", channel);
    admin(`UPDATE app.chat_message SET created_at = now() - interval '1 hour', changed_at = now() - interval '1 hour' WHERE id = '${first.id}';
UPDATE app.chat_channel_member SET joined_at = now() - interval '2 hours' WHERE channel_id = '${channel}';`);
    const answer = await replied("anna", channel, first.id);
    const news = await listChatNews(
      as("ben"),
      ws.own,
      [{ channelId: channel, after: null }],
      10,
    );
    expect(news).toMatchObject([
      {
        after: 0,
        seq: 3,
        messages: [
          { id: answer.id, threadId: first.id },
          { id: first.id, thread: { replies: 1 } },
        ],
      },
    ]);
  });
});

describe("reactions", () => {
  it("are one for each person and emoji, set and taken back as often as one likes", async () => {
    const channel = await filled("anna", "open", ["ben"]);
    const first = await written("anna", channel);
    const shown = (n: number, reacted: boolean, people: Name[]) => ({
      status: "changed",
      message: {
        revision: n,
        version: 1,
        editedAt: null,
        reactions: people.length
          ? [
              {
                emoji: "👍",
                count: people.length,
                reacted,
                people: people.map(person),
              },
            ]
          : [],
      },
    });
    const set = (n: Name, reacted: boolean) =>
      react(n, channel, first.id, "👍", reacted);
    expect(await set("ben", false)).toMatchObject(shown(1, false, []));
    expect(await set("ben", true)).toMatchObject(shown(2, true, ["ben"]));
    expect(await set("ben", true)).toMatchObject(shown(2, true, ["ben"]));
    expect(await set("anna", true)).toMatchObject(
      shown(3, true, ["ben", "anna"]),
    );
    expect(await set("ben", false)).toMatchObject(shown(4, false, ["anna"]));
    expect(await set("ben", false)).toMatchObject(shown(4, false, ["anna"]));
    expect(head(channel)).toBe("1|4");
    // The version stays, so nobody who changes the text meanwhile is refused.
    expect(
      await changeChatMessage(as("anna"), ws.own, channel, first.id, {
        version: 1,
        body: "Anders",
      }),
    ).toMatchObject({
      status: "changed",
      message: { version: 2, revision: 5 },
    });
    expect(
      await listChatMessageChanges(as("ben"), ws.own, channel, {
        after: 4,
        limit: 10,
      }),
    ).toMatchObject({ items: [{ reactions: [{ emoji: "👍" }] }] });

    await remove("anna", channel, first.id, 2);
    expect((await message("ben", channel, first.id)).reactions).toEqual([]);
    expect(await set("ben", true)).toEqual({ status: "already_deleted" });
    expect(
      sql(
        `SELECT count(*) FROM app.chat_reaction WHERE message_id = '${first.id}'`,
      ),
    ).toBe("0");
  });

  it("have a limit of different ones, and a list with everybody", async () => {
    const people = ["anna", "ben", "cara", "dora", "owner", "guest"] as const;
    const channel = await filled("anna", "open", people.slice(1));
    const first = await written("anna", channel);
    for (const n of people) await react(n, channel, first.id, "👍");
    const now = await message("guest", channel, first.id);
    expect(now.reactions).toEqual([
      {
        emoji: "👍",
        count: 6,
        reacted: true,
        people: people.slice(0, CHAT_REACTION_PEOPLE_SHOWN).map(person),
      },
    ]);
    const flags = ["DE", "AT", "CH", "FR", "IT", "ES", "PT", "NL", "BE", "DK"];
    const more = ["SE", "NO", "FI", "PL", "CZ", "HU", "IE", "GB", "GR", "HR"];
    const emojis = [...flags, ...more].map((country) =>
      String.fromCodePoint(
        ...[...country].map((letter) => 0x1f1a5 + letter.charCodeAt(0)),
      ),
    );
    for (const emoji of emojis.slice(0, CHAT_REACTIONS_MAX - 1)) {
      expect(await react("ben", channel, first.id, emoji)).toMatchObject({
        status: "changed",
      });
    }
    const last = emojis[CHAT_REACTIONS_MAX - 1]!;
    expect(await react("ben", channel, first.id, last)).toEqual({
      status: "too_many_emojis",
    });
    // One that is there already is always possible.
    expect(await react("anna", channel, first.id, emojis[0])).toMatchObject({
      status: "changed",
    });

    const page = async (
      limit: number,
      emoji?: string,
      after: Parameters<typeof listChatReactions>[4]["after"] = null,
    ) =>
      (await listChatReactions(as("cara"), ws.own, channel, first.id, {
        limit,
        emoji,
        after,
      }))!;
    const one = await page(4, "👍");
    const two = await page(4, "👍", one.next);
    expect([...one.items, ...two.items]).toEqual(
      people.map((n) => ({ ...person(n), emoji: "👍" })),
    );
    expect(two.next).toBeNull();
    const everything = await page(100);
    expect(everything.items).toHaveLength(6 + CHAT_REACTIONS_MAX - 1 + 1);
    expect(everything.items.at(-1)).toEqual({
      ...person("anna"),
      emoji: emojis[0],
    });
  });
});

it("ends with the channel", async () => {
  const channel = await filled("anna", "open", ["ben"]);
  const first = await written("anna", channel);
  await replied("ben", channel, first.id);
  await react("ben", channel, first.id);
  await deleteChatChannel(as("anna"), ws.own, channel, 1);
  expect(await reply("ben", channel, first.id)).toEqual(NOT_FOUND);
  expect((await threads("ben")).items.map(({ id }) => id)).not.toContain(
    first.id,
  );
  // More than the worker deletes at once.
  admin(`INSERT INTO app.chat_message (id, channel_id, thread_id, thread_position, seq, body)
  SELECT gen_random_uuid(), '${channel}', '${first.id}', n, n + 10, 'x' FROM generate_series(2, 3000) n;
UPDATE app.chat_channel SET deleted_at = now() - interval '31 days' WHERE id = '${channel}';`);
  await purgeChatChannels(() => false);
  expect(
    sql(
      `SELECT (SELECT count(*) FROM app.chat_message WHERE channel_id = '${channel}')
            + (SELECT count(*) FROM app.chat_thread WHERE channel_id = '${channel}')
            + (SELECT count(*) FROM app.chat_thread_member WHERE channel_id = '${channel}')
            + (SELECT count(*) FROM app.chat_reaction WHERE channel_id = '${channel}')`,
    ),
  ).toBe("0");
});
