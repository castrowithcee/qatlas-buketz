import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { decode } from "@toon-format/toon";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeChatMessage,
  createChatChannel,
  deleteChatMessage,
  findMentionableChatAgents,
  findWritableChatAgents,
  getChatChannel,
  getChatMessage,
  inviteToChatChannel,
  openAgentConversation,
  openChatConversation,
  readChatInbox,
  removeFromChatChannel,
  setChatReaction,
  writeChatMessage,
  writeChatReply,
  type ChatChannelKind,
  type ChatInboxItem,
  type ChatInboxPosition,
} from "@/lib/chat";
import { DEFAULT_LIMIT_VALUES } from "@/lib/rate-limit/values";
import type { ChatLevel } from "@/lib/tokens/levels";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  actor,
  admin,
  call,
  ids,
  ok,
  setUp,
  sql,
  status,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, psqlSession, waitFor } from "./stack";

// What an agent finds in its inbox and how it waits for that, over the API. What it answers to is written by the
// operations, which run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const INBOX = `/workspaces/${ws.own}/chat-inbox`;

type Agent = { id: string; name: string; token: string; actor: Actor };
function tokenFor(
  who: Name,
  { id, name }: Pick<Agent, "id" | "name">,
  chat: ChatLevel,
): Agent {
  const value = createApiTokenValue();
  const tokenId = randomUUID();
  admin(`INSERT INTO app.api_token (id, user_id, agent_id, name, token_hash, prefix, workspace_ids, project_ids, chat_level)
  VALUES ('${tokenId}', '${ids[who]}', '${id}', '${name}', '${value.hash}', '${value.displayPrefix}',
          '{${ws.own}}', '{}', '${chat}');`);
  return {
    ...{ id, name, token: value.token },
    actor: { accountId: ids[who], tokenId, writesChat: true },
  };
}
/** One of a person, by default of the member. */
function agentOf(who: Name = "member", chat: ChatLevel = "write"): Agent {
  const id = randomUUID();
  const name = `Bote ${id.slice(0, 8)}`;
  admin(
    `INSERT INTO app.agent (id, user_id, name) VALUES ('${id}', '${ids[who]}', '${name}');`,
  );
  return tokenFor(who, { id, name }, chat);
}
/** As the person does it whose token it is. */
const change = ({ actor: { accountId, tokenId } }: Agent, set: string) =>
  admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true);
UPDATE app.api_token SET ${set} WHERE id = '${tokenId}';
COMMIT;`);

async function channelOf(
  n: Name,
  kind: ChatChannelKind,
  ...others: Name[]
): Promise<string> {
  const made = await createChatChannel(actor(n), ws.own, {
    ...{ name: `Runde ${randomUUID().slice(0, 8)}`, kind },
  });
  if (made.status !== "created") throw new Error(made.status);
  for (const other of others) {
    expect(
      await inviteToChatChannel(actor(n), ws.own, made.channel.id, ids[other]),
    ).toEqual({ status: "invited" });
  }
  return made.channel.id;
}
async function written(who: Actor, channel: string, body: string) {
  const result = await writeChatMessage(who, ws.own, channel, {
    ...{ id: randomUUID(), body },
  });
  if (result.status !== "created") throw new Error(result.status);
  return result.message.id;
}
const reply = async (
  who: Actor,
  channel: string,
  thread: string,
  body: string,
) =>
  writeChatReply(who, ws.own, channel, thread, {
    ...{ id: randomUUID(), body },
  });
async function replied(...of: Parameters<typeof reply>) {
  const result = await reply(...of);
  if (result.status !== "created") throw new Error(result.status);
  return result.message.id;
}
async function conversation(agent: Agent) {
  const result = await openAgentConversation(actor("member"), ws.own, agent.id);
  if (result.status !== "opened") throw new Error(result.status);
  return result.conversation.id;
}
const mention = ({ id, name }: Agent) => `[@${name}](qatlas-one:agent/${id})`;

type Entry = Partial<Omit<ChatInboxItem, "message">> & {
  id: string;
  files?: string[];
};
type Inbox = { data: Entry[]; nextCursor: string; hasMore: boolean };
const ask = (agent: { token: string }, query: Record<string, string> = {}) =>
  call(agent, "GET", `${INBOX}?${new URLSearchParams(query)}`);
const inbox = (agent: { token: string }, query?: Record<string, string>) =>
  ok<Inbox>(ask(agent, query));
const idsOf = ({ data }: Inbox) => data.map(({ id }) => id);

/** With the cookie of a new session. */
async function askInPerson(n: Name) {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const value = randomBytes(24).toString("hex");
  admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
VALUES ('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}');`);
  const signature = createHmac("sha256", secret).update(value).digest("base64");
  return fetch(new URL(`/api/v1${INBOX}`, baseUrl), {
    headers: {
      Cookie: `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`,
    },
  });
}
/** A call that has begun to wait, and when it is over. */
async function waits(agent: { token: string }, seconds = 30) {
  const gone = new AbortController();
  const began = performance.now();
  const answer = fetch(new URL(`/api/v1${INBOX}?wait=${seconds}`, baseUrl), {
    headers: { Authorization: `Bearer ${agent.token}` },
    signal: gone.signal,
  }).then(async (response) => ({
    status: response.status,
    body: await response.json(),
    ms: performance.now() - began,
  }));
  // Until somebody asks for it.
  answer.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 700));
  return { answer, leave: () => gone.abort() };
}

beforeAll(() => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
});
afterAll(tearDown);

describe("the inbox of an agent", () => {
  it("tells what happened since the last start, and only what concerns the agent", async () => {
    const [agent, other] = [agentOf(), agentOf()];
    const [me, colleague] = [actor("member"), actor("colleague")];
    const talk = await conversation(agent);
    const channel = await channelOf("member", "open", "colleague");
    expect(await inbox(agent)).toMatchObject({ data: [], hasMore: false });

    const order = await written(me, talk, "Prüf bitte die Texte");
    await written(me, channel, "Geht nur Menschen an");
    const long = `${mention(agent)} ${"ä, ".repeat(666)}Ende`;
    const asked = await written(me, channel, long);
    // Neither what it wrote itself, nor what another agent did without a mention, nor a reaction.
    await replied(agent.actor, channel, asked, "Ja?");
    await replied(other.actor, channel, asked, "Ich nicht");
    await setChatReaction(colleague, ws.own, channel, asked, {
      ...{ emoji: "👍", reacted: true },
    });
    const more = await replied(colleague, channel, asked, "Und die Bilder");
    const called = await replied(other.actor, channel, asked, mention(agent));
    const again = await replied(me, channel, asked, mention(agent));

    const first = await inbox(agent);
    expect(idsOf(first)).toEqual([order, asked, more, called, again]);
    expect(first.hasMore).toBe(false);
    expect(first.data[0]).toEqual({
      ...{ id: order, reason: "conversation", threadId: null },
      channel: { id: talk, name: "Konto member", kind: "agent" },
      ...{ createdAt: expect.any(String), files: [] },
      author: {
        ...{ type: "account", tokenName: null },
        account: { id: ids.member, name: "Konto member" },
      },
      ...{ fromResponsible: true, text: "Prüf bitte die Texte", cutOff: false },
    });
    expect(first.data[1]).toMatchObject({
      ...{ reason: "mention", fromResponsible: true, cutOff: true },
      ...{ text: long.slice(0, 1000), channel: { id: channel, kind: "open" } },
    });
    expect(first.data[2]).toMatchObject({
      ...{ reason: "reply", threadId: asked, fromResponsible: false },
    });
    // The other agent of the same person is not that person.
    expect(first.data[3]).toMatchObject({
      ...{ reason: "mention", fromResponsible: false },
      author: { type: "agent", agent: { id: other.id } },
    });
    expect(first.data[4]).toMatchObject({
      ...{ reason: "mention", fromResponsible: true },
    });

    // The same as TOON, and only what was asked for.
    const text = await (
      await ask(agent, { format: "toon", fields: "id,reason" })
    ).text();
    expect(decode(text)).toMatchObject({
      data: first.data.map(({ id, reason }) => ({ id, reason })),
    });

    // Nothing is confirmed yet, so it comes again after a crash.
    const two = await inbox(agent, { limit: "2" });
    expect([idsOf(two), two.hasMore]).toEqual([[order, asked], true]);
    const rest = await inbox(agent, { after: two.nextCursor });
    expect(idsOf(rest)).toEqual([more, called, again]);
    // Now up to there, and an older cursor still works, without going back.
    expect(idsOf(await inbox(agent, { after: two.nextCursor }))).toHaveLength(
      3,
    );
    expect(idsOf(await inbox(agent))).toEqual([more, called, again]);
    const end = await inbox(agent, { after: rest.nextCursor });
    expect(end).toMatchObject({ data: [], hasMore: false });
    expect(idsOf(await inbox(agent))).toEqual([]);

    // The cursor belongs to the agent.
    const refused = await ask(other, { after: rest.nextCursor });
    expect(refused.status).toBe(410);
    expect((await refused.json()).error.code).toBe("cursor_expired");
  });

  it("tells of a message as it is now, and of a mention that is added later from then on", async () => {
    const agent = agentOf();
    const me = actor("member");
    const channel = await channelOf("member", "open");
    const [kept, gone, late] = [
      await written(me, channel, `${mention(agent)} alt`),
      await written(me, channel, mention(agent)),
      await written(me, channel, "Noch nichts"),
    ];
    const edit = (id: string, version: number, body: string) =>
      changeChatMessage(me, ws.own, channel, id, { version, body });
    await edit(kept, 1, `${mention(agent)} neu`);
    await deleteChatMessage(me, ws.own, channel, gone, 1);
    const before = await inbox(agent);
    expect(before.data).toMatchObject([
      { id: kept, text: `${mention(agent)} neu` },
    ]);
    await edit(late, 1, mention(agent));
    const after = await inbox(agent, { after: before.nextCursor });
    expect(idsOf(after)).toEqual([late]);
    // Taken back, and once more after that.
    await edit(late, 2, "Doch nichts");
    expect(idsOf(await inbox(agent))).toEqual([]);
    const { nextCursor } = await inbox(agent, { after: after.nextCursor });
    await edit(late, 3, mention(agent));
    expect(idsOf(await inbox(agent, { after: nextCursor }))).toEqual([late]);
  });

  it("goes by the rights of the moment, and past what the token may not read", async () => {
    const agent = agentOf();
    const [me, colleague] = [actor("member"), actor("colleague")];
    const secret = await channelOf("colleague", "private", "member");
    const open = await channelOf("member", "open", "colleague");
    await written(me, secret, `${mention(agent)} geheim`);
    const seen = await written(me, open, mention(agent));
    expect((await inbox(agent)).data).toHaveLength(2);
    await removeFromChatChannel(colleague, ws.own, secret, ids.member);
    const page = await inbox(agent, { limit: "1" });
    expect([idsOf(page), page.hasMore]).toEqual([[seen], false]);
    // What it is not told of is behind it all the same.
    await inbox(agent, { after: page.nextCursor });
    await inviteToChatChannel(colleague, ws.own, secret, ids.member);
    expect(idsOf(await inbox(agent))).toEqual([]);

    // Direct conversations of its person never, not even with its name in them.
    const direct = await openChatConversation(me, ws.own, ids.colleague);
    if (direct.status !== "opened") throw new Error(direct.status);
    const { id } = direct.conversation;
    await written(me, id, mention(agent));
    await written(colleague, id, `${mention(agent)} hallo`);
    expect(idsOf(await inbox(agent))).toEqual([]);
    expect(
      sql(
        `SELECT count(*) FROM app.chat_inbox_entry WHERE channel_id = '${id}'`,
      ),
    ).toBe("0");
    // The database tells nobody else of an inbox.
    for (const who of [me, agentOf().actor]) {
      expect(
        psqlSession(
          "buketz_app",
          `BEGIN;
SELECT set_config('buketz.acting_account', '${who.accountId}', true), set_config('buketz.acting_token', '${who.tokenId ?? ""}', true) \\g /dev/null
SELECT (SELECT count(*) FROM app.chat_inbox), (SELECT count(*) FROM app.chat_inbox_entry), (SELECT count(*) FROM app.chat_agent_seen);
ROLLBACK;`,
        ),
      ).toBe("0|0|0");
    }
  });

  it("is for tokens with the level alone", async () => {
    const reading = agentOf("member", "read");
    expect(await status(ask(reading))).toBe(200);
    const none = agentOf("member", "none");
    for (const query of [{}, { wait: "5" }] as Record<string, string>[]) {
      const refused = await ask(none, query);
      expect(refused.status).toBe(403);
      expect((await refused.json()).error.code).toBe("token_not_allowed");
    }
    expect((await askInPerson("member")).status).toBe(403);
    expect(
      await status(call(reading, "GET", `/workspaces/${ws.other}/chat-inbox`)),
    ).toBe(404);
    expect(await status(ask(reading, { wait: "61" }))).toBe(400);
    expect(await status(ask(reading, { after: "x" }))).toBe(410);
    // Confirming is no write of the token.
    const me = actor("member");
    await written(me, await conversation(reading), "Lies");
    const { nextCursor, data } = await inbox(reading);
    expect(data).toHaveLength(1);
    await inbox(reading, { after: nextCursor });
    expect(idsOf(await inbox(reading))).toEqual([]);
  });

  it("misses nothing while many write in several channels at once", async () => {
    const [one, two] = [agentOf(), agentOf()];
    const people = [actor("member"), actor("colleague"), actor("friend")];
    const channels = await Promise.all(
      [1, 2, 3, 4].map(() =>
        channelOf("member", "open", "colleague", "friend"),
      ),
    );
    // Of a person only its own agents can be mentioned, so the others reach them by replying in their threads.
    const threads = await Promise.all(
      channels.map((channel) =>
        written(actor("member"), channel, `${mention(two)} ${mention(one)}`),
      ),
    );
    const got = new Map<Agent, string[]>([
      [one, []],
      [two, []],
    ]);
    let writing = true;
    const follow = async (agent: Agent) => {
      let after: ChatInboxPosition | null = null;
      for (;;) {
        const last = !writing;
        const read = await readChatInbox(agent.actor, ws.own, {
          ...{ after, limit: 3 },
        });
        if (read.status !== "ok") throw new Error(read.status);
        got.get(agent)!.push(...read.items.map(({ id }) => id));
        after = read;
        if (last && !read.hasMore) return;
      }
    };
    const following = [one, two].map(follow);
    const sent = await Promise.all(
      people.map(async (who, n) => {
        const mine: string[] = [];
        for (let i = 0; i < 8; i++) {
          const at = (n + i) % channels.length;
          mine.push(
            await replied(who, channels[at]!, threads[at]!, `Nachricht ${i}`),
          );
        }
        return mine;
      }),
    );
    writing = false;
    await Promise.all(following);
    const all = [...threads, ...sent.flat()].sort();
    for (const agent of [one, two]) {
      expect(got.get(agent)!.toSorted()).toEqual(all);
    }
  });

  it("forgets what is older than 30 days, and says so to an older cursor", async () => {
    const agent = agentOf();
    const talk = await conversation(agent);
    await written(actor("member"), talk, "Alt");
    const { nextCursor } = await inbox(agent);
    await written(actor("member"), talk, "Auch alt");
    const newest = await written(actor("member"), talk, "Neu");
    admin(`UPDATE app.chat_inbox_entry SET told_at = now() - interval '31 days'
 WHERE agent_id = '${agent.id}' AND message_id <> '${newest}';
SELECT app.delete_old_chat_inbox_entries();`);
    expect(await status(ask(agent, { after: nextCursor }))).toBe(410);
    expect(idsOf(await inbox(agent))).toEqual([newest]);
  });
});

describe("agents among themselves", () => {
  it("come to an end when they mention each other in a thread, until a person writes there", async () => {
    const [one, two] = [agentOf(), agentOf()];
    const me = actor("member");
    const channel = await channelOf("member", "open");
    const thread = await written(me, channel, `${mention(one)} frag Zwei`);
    const position = new Map<Agent, ChatInboxPosition | null>();
    /** Answers everything new with a mention of the other one. */
    const answer = async (agent: Agent, other: Agent) => {
      const read = await readChatInbox(agent.actor, ws.own, {
        ...{ after: position.get(agent) ?? null, limit: 100 },
      });
      if (read.status !== "ok") throw new Error(read.status);
      position.set(agent, read);
      const results = [];
      for (const { id, message, channel: at } of read.items) {
        const to = message.threadId ?? id;
        const result = await reply(agent.actor, at.id, to, mention(other));
        results.push(result.status);
      }
      return results;
    };
    const talk = async () => {
      const results: string[] = [];
      for (let quiet = 0; quiet < 2;) {
        const turn = [...(await answer(one, two)), ...(await answer(two, one))];
        results.push(...turn);
        quiet = turn.length === 0 ? quiet + 1 : 0;
      }
      return results;
    };
    const ten = Array(10).fill("created");
    expect(await talk()).toEqual([...ten, "needs_person"]);
    const at = `/workspaces/${ws.own}/chat-channels/${channel}/messages`;
    const refused = await call(one, "POST", `${at}/${thread}/replies`, {
      ...{ id: randomUUID(), body: "Noch etwas" },
    });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe("thread_needs_person");
    // A person goes on, which wakes both.
    const go = await replied(me, channel, thread, "Weiter");
    expect((await reply(one.actor, channel, thread, "Gut")).status).toBe(
      "created",
    );
    // Taken back it was never there.
    await deleteChatMessage(me, ws.own, channel, go, 1);
    expect((await reply(two.actor, channel, thread, "Gut")).status).toBe(
      "needs_person",
    );
    // Not in the conversation with its person.
    const alone = await conversation(one);
    const start = await written(me, alone, "Zähl");
    for (let i = 0; i < 11; i++) {
      await replied(one.actor, alone, start, String(i));
    }
  });

  it("go on writing in a channel, but wake nobody there any more", async () => {
    const [one, two] = [agentOf(), agentOf()];
    const channel = await channelOf("member", "open");
    const unread = async () => (await inbox(two)).data.length;
    let version = 0;
    const last = await written(one.actor, channel, mention(two));
    // However often an agent takes a mention back and adds it again, it wakes once.
    const { nextCursor } = await inbox(two);
    await inbox(two, { after: nextCursor });
    for (const body of ["nichts", mention(two)]) {
      version += 1;
      const input = { version, body };
      await changeChatMessage(one.actor, ws.own, channel, last, input);
    }
    expect(await unread()).toBe(0);
    for (let i = 0; i < 9; i++) await written(one.actor, channel, "Bericht");
    const silent = await written(one.actor, channel, mention(two));
    // Nor in a new thread that an agent begins there.
    await replied(one.actor, channel, silent, mention(two));
    expect(await unread()).toBe(0);
    await written(actor("member"), channel, "Danke");
    await written(one.actor, channel, mention(two));
    expect(await unread()).toBe(1);
  });
});

describe("a call that waits", () => {
  it("is answered as soon as something concerns the agent, and not before", async () => {
    const [agent, other] = [agentOf(), agentOf()];
    const me = actor("member");
    const channel = await channelOf("member", "open");
    const { answer } = await waits(agent);
    await written(me, channel, mention(other));
    const id = await written(me, channel, mention(agent));
    const at = Date.now();
    const { status, body } = await answer;
    expect([status, idsOf(body)]).toEqual([200, [id]]);
    expect(Date.now() - at).toBeLessThan(2000);

    await inbox(agent, { after: body.nextCursor });
    const empty = await (await waits(agent, 2)).answer;
    expect(empty).toMatchObject({ status: 200, body: { data: [] } });
    expect(empty.ms).toBeGreaterThan(1900);
    expect(empty.ms).toBeLessThan(5000);
  });

  it("ends like a new call when the token is revoked, expires or loses the chat, with nothing after that", async () => {
    for (const [set, code] of [
      ["revoked_at = now()", "unauthenticated"],
      ["chat_level = 'none'", "token_not_allowed"],
    ]) {
      const agent = agentOf();
      const { answer } = await waits(agent);
      const at = Date.now();
      change(agent, set!);
      const { body } = await answer;
      expect(body.error.code, set).toBe(code);
      expect(Date.now() - at).toBeLessThan(5000);
    }
    // Nothing tells of the end of its time, so the call notices with the next message.
    const agent = agentOf();
    const { answer } = await waits(agent);
    admin(
      `UPDATE app.api_token SET expires_at = now() WHERE id = '${agent.actor.tokenId}';`,
    );
    const talk = await conversation(agent);
    await written(actor("member"), talk, "Zu spät");
    expect((await answer).body.error.code).toBe("token_expired");
  });

  it("holds neither a connection to the database nor a place among the calls at the same time", async () => {
    const agents = Array.from({ length: 12 }, () => agentOf());
    // A value of the instance that fewer waiting calls than those below would use up.
    const setting = "api.limits";
    const before = sql(
      `SELECT value FROM app.instance_setting WHERE key = '${setting}'`,
    );
    const value = JSON.stringify({ ...DEFAULT_LIMIT_VALUES, concurrent: 10 });
    admin(`INSERT INTO app.instance_setting (key, value) VALUES ('${setting}', '${value}')
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = clock_timestamp();`);
    onTestFinished(async () => {
      admin(
        before
          ? `UPDATE app.instance_setting SET value = '${before}', updated_at = clock_timestamp() WHERE key = '${setting}';`
          : `DELETE FROM app.instance_setting WHERE key = '${setting}';`,
      );
      // Every process keeps them for a few seconds, and the tests after this one expect the usual ones.
      await new Promise((resolve) => setTimeout(resolve, 6_000));
    });
    const known = await waitFor(
      async () => {
        const response = await fetch(new URL(`/api/v1${INBOX}`, baseUrl), {
          headers: { Authorization: `Bearer ${agents[0]!.token}` },
        });
        await response.arrayBuffer();
        return response.headers.get("ratelimit-policy") ?? "";
      },
      (policy) => policy.includes('"concurrent";q=10;'),
      30_000,
      1_000,
    );
    expect(known).toContain('"concurrent";q=10;');
    const started = sql("SELECT clock_timestamp()");
    // Together more of one account than could run at the same time. Token by token, as what waits already does not count.
    const waiting: Awaited<ReturnType<typeof waits>>[] = [];
    for (const agent of agents) {
      const calls = await Promise.all([1, 2, 3, 4].map(() => waits(agent, 55)));
      // The fourth to arrive is refused, so the others wait by then, however long that took.
      const refused = await Promise.race(
        calls.map(async (call) => ({ call, ...(await call.answer) })),
      );
      expect(refused.status).toBe(429);
      expect(refused.body.error.limit).toMatchObject({
        ...{ name: "concurrent_waits", value: 3 },
      });
      waiting.push(...calls.filter((call) => call !== refused.call));
    }
    // A call that holds one while it waits stays in this state, others only pass through it.
    const held = await waitFor(
      async () =>
        sql(
          "SELECT count(*) FROM pg_stat_activity WHERE usename = 'buketz_app' AND state LIKE 'idle in transaction%'",
        ),
      (count) => count === "0",
      10_000,
      100,
    );
    expect(held).toBe("0");
    // The pools of all services open new ones as well, but not one for each call.
    expect(
      Number(
        sql(
          `SELECT count(*) FROM pg_stat_activity WHERE usename = 'buketz_app' AND backend_start > '${started}'`,
        ),
      ),
    ).toBeLessThan(waiting.length);
    // Everything else of the token goes on.
    expect(await status(ask(agents[0]!))).toBe(200);

    const talk = await conversation(agents[0]!);
    const id = await written(actor("member"), talk, "Hallo");
    for (const { answer } of waiting.slice(0, 3)) {
      expect(idsOf((await answer).body)).toEqual([id]);
    }
    for (const { leave } of waiting) leave();
    // Whoever hangs up gives its place back.
    const [again] = await waitFor(
      async () => {
        const { answer } = await waits(agents[1]!, 1);
        return [(await answer).status];
      },
      ([status]) => status === 200,
      20_000,
      500,
    );
    expect(again).toBe(200);
  });
});

describe("an agent that runs", () => {
  it("answers within two seconds when it is mentioned", async () => {
    const agent = agentOf();
    const channel = await channelOf("member", "open");
    const script = spawn(
      process.execPath,
      [fileURLToPath(new URL("../../scripts/chat-agent.mjs", import.meta.url))],
      {
        env: {
          ...process.env,
          ...{ QONE_URL: baseUrl, QONE_TOKEN: agent.token },
          QONE_WORKSPACE: ws.own,
        },
        stdio: "inherit",
      },
    );
    try {
      const running = await waitFor(
        async () => (await agentAs("member", agent))?.runningUntil,
        Boolean,
        20_000,
        200,
      );
      expect(running).toEqual(expect.any(String));
      for (const text of ["bist du da?", "und jetzt?"]) {
        const id = await written(
          actor("member"),
          channel,
          `${mention(agent)} ${text}`,
        );
        const took = await waitFor(
          async () =>
            sql(`SELECT extract(epoch FROM r.created_at - m.created_at) FROM app.chat_message m
  JOIN app.chat_message r ON r.thread_id = m.id AND r.agent_id = '${agent.id}' WHERE m.id = '${id}'`),
          Boolean,
          20_000,
          200,
        );
        expect(Number(took || Infinity)).toBeLessThan(2);
      }
    } finally {
      script.kill();
    }
  });

  it("is shown as such to those who see it in the chat, for two minutes after its last call", async () => {
    const agent = agentOf();
    const second = tokenFor("member", agent, "none");
    const me = actor("member");
    const channel = await channelOf("member", "open", "colleague");
    const talk = await conversation(agent);
    const message = await written(me, channel, mention(agent));
    /** As its person sees it in the places that name it, and as a colleague does at the mention. */
    const shown = async () =>
      Promise.all([
        agentAs("member", agent).then((it) => it!.runningUntil),
        getChatChannel(me, ws.own, talk).then((it) => it!.agent!.runningUntil),
        findMentionableChatAgents(me, channel, {
          ...{ text: agent.name, limit: 1 },
        }).then(([it]) => it!.runningUntil),
        getChatMessage(actor("colleague"), ws.own, channel, message).then(
          (it) => it!.mentionedAgents[0]!.runningUntil,
        ),
      ]);
    expect(await shown()).toEqual([null, null, null, null]);

    // Whatever it calls, with any of its tokens.
    await ok(call(second, "GET", "/me"));
    const [until, ...same] = await shown();
    expect(same).toEqual([until, until, until]);
    const left = Date.parse(until!) - Date.now();
    expect(left).toBeGreaterThan(60_000);
    expect(left).toBeLessThanOrEqual(121_000);
    expect(await agentAs("colleague", agent)).toBeUndefined();

    // Noted at most once a minute, however many of its tokens call.
    await inbox(agent);
    expect(await shown()).toEqual([until, until, until, until]);
    const age = (seconds: number) =>
      admin(`UPDATE app.chat_agent_seen SET seen_at = now() - interval '${seconds} seconds' WHERE agent_id = '${agent.id}';
UPDATE app.api_token SET last_used_at = now() - interval '${seconds} seconds' WHERE agent_id = '${agent.id}';`);
    age(61);
    expect((await shown())[0]).not.toBeNull();
    await inbox(agent);
    expect(Date.parse((await shown())[0]!)).toBeGreaterThan(
      Date.now() + 100_000,
    );
    // Off by itself, and at once without a token for the chat.
    admin(
      `UPDATE app.chat_agent_seen SET seen_at = now() - interval '121 seconds' WHERE agent_id = '${agent.id}';`,
    );
    expect(await shown()).toEqual([null, null, null, null]);
    admin(
      `UPDATE app.chat_agent_seen SET seen_at = now() WHERE agent_id = '${agent.id}';`,
    );
    change(agent, "revoked_at = now()");
    expect((await agentAs("member", agent))!.runningUntil).toBeNull();
    // Nothing is noted for one that has nothing to do with the chat.
    const none = agentOf("member", "none");
    await ok(call(none, "GET", "/me"));
    expect(
      sql(
        `SELECT count(*) FROM app.chat_agent_seen WHERE agent_id = '${none.id}'`,
      ),
    ).toBe("0");
  });
});

/** As the person finds it to write to, undefined when it does not. */
const agentAs = async (n: Name, { name }: Agent) =>
  (await findWritableChatAgents(actor(n), ws.own, {
    text: name,
    limit: 1,
  }))![0];
