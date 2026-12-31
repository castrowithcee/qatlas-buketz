import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { accountActor } from "@/lib/auth/actor";
import {
  changeChatMessage,
  createChatChannel,
  deleteChatMessage,
  hideChatChannel,
  inviteToChatChannel,
  joinChatChannel,
  leaveChatChannel,
  openChatConversation,
  readChatChannel,
  readChatThread,
  removeFromChatChannel,
  setChatReaction,
  switchPlaceChat,
  writeChatMessage,
  writeChatReply,
  type ChatChannelKind,
} from "@/lib/chat";
import { removePlaceMember } from "@/lib/places";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psqlSession, waitFor } from "./stack";

// Messages in the stream of the changes, over HTTP. What is written comes from the operations. Every
// test makes its own channels.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "owner",
  "admin",
  "anna",
  "ben",
  "cara",
  "guest",
  "outsider", // owner of the other workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const token = createApiTokenValue(); // of anna
const ws = { own: randomUUID(), other: randomUUID() };
let secret = "";

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const as = (n: Name) => accountActor(ids[n]);

type Message = { id: string; body: string | null; version: number };
type StreamEvent = {
  event: string;
  id?: string;
  data: {
    reason?: string;
    type?: string;
    kind?: string;
    id?: string;
    agentId?: string;
    channelId?: string;
    changesCursor?: string;
    message?: Message | null;
    readPosition?: number;
    threadId?: string;
    unread?: number;
    hidden?: boolean;
  };
};
type Stream = {
  events: StreamEvent[];
  closed: boolean;
  leave: () => void;
};
const streams: Stream[] = [];

async function until(done: () => boolean): Promise<void> {
  const met = await waitFor(async () => done(), Boolean, 30_000, 50);
  expect(met, "nothing happened within 30 seconds").toBe(true);
}

/** The cookie of a new session. */
function signIn(n: Name): string {
  const value = randomBytes(24).toString("hex");
  admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
VALUES ('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}');`);
  const signature = createHmac("sha256", secret).update(value).digest("base64");
  return `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
}

/** Opens a stream and returns once its first event is there, as a client has to wait for it. */
async function open(
  who: Name | Record<string, string>,
  workspace = ws.own,
): Promise<Stream> {
  const left = new AbortController();
  const response = await fetch(
    new URL(`/api/v1/workspaces/${workspace}/changes/stream`, baseUrl),
    {
      headers: typeof who === "string" ? { Cookie: cookies[who] } : who,
      signal: left.signal,
    },
  );
  if (response.status !== 200) throw new Error(await response.text());
  const stream: Stream = {
    events: [],
    closed: false,
    leave: () => left.abort(),
  };
  streams.push(stream);
  void (async () => {
    let text = "";
    for await (const chunk of response.body!.pipeThrough(
      new TextDecoderStream(),
    )) {
      const blocks = (text + chunk).split("\n\n");
      text = blocks.pop()!;
      for (const block of blocks) {
        const fields = Object.fromEntries(
          block.split("\n").map((line) => {
            const at = line.indexOf(": ");
            return [line.slice(0, at), line.slice(at + 2)];
          }),
        ) as { event: string; id?: string; data: string };
        stream.events.push({ ...fields, data: JSON.parse(fields.data) });
      }
    }
  })()
    .catch(() => {})
    .finally(() => (stream.closed = true));
  await until(() => stream.events.length > 0);
  return stream;
}

/** What the stream told of a channel: the texts, null for a deleted one, and hints. */
const told = ({ events }: Stream, channel: string) =>
  events
    .filter(({ event, data }) => event === "chat" && data.channelId === channel)
    .map(({ data }) => (data.message ? data.message.body : "a hint"));
const sees = (stream: Stream, channel: string, what: string | null) =>
  until(() => told(stream, channel).includes(what));

async function read(n: Name, path: string) {
  const response = await fetch(
    new URL(`/api/v1/workspaces/${ws.own}/chat-channels/${path}`, baseUrl),
    { headers: { Cookie: cookies[n] } },
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return JSON.parse(text);
}

async function invite(channel: string, n: Name) {
  expect(
    await inviteToChatChannel(as("anna"), ws.own, channel, ids[n]),
  ).toEqual({ status: "invited" });
}
/** A new channel of anna with these people in it. */
async function filled(kind: ChatChannelKind, ...others: Name[]) {
  const result = await createChatChannel(as("anna"), ws.own, {
    name: "Runde",
    kind,
  });
  if (result.status !== "created") throw new Error(result.status);
  for (const other of others) await invite(result.channel.id, other);
  return result.channel.id;
}
async function write(n: Name, channel: string, body: string) {
  const result = await writeChatMessage(as(n), ws.own, channel, {
    id: randomUUID(),
    body,
  });
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}

beforeAll(() => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-chatstream-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'ChatStream 1 ${run}'), ('${ws.other}', 'ChatStream 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    member(ws.own, "admin", "admin"),
    ...(["anna", "ben", "cara"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.own, "guest", "guest"),
    member(ws.other, "outsider", "owner"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix)
  VALUES ('${ids.anna}', 'chatstream ${run}', '${token.hash}', '${token.displayPrefix}');`);
  for (const n of names) cookies[n] = signIn(n);
});

afterEach(() => {
  for (const stream of streams.splice(0)) stream.leave();
});

afterAll(() => {
  vi.unstubAllEnvs();
  const accounts = list(Object.values(ids));
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("messages in the stream of the changes", () => {
  it("tells that an agent runs to those who see it in the chat, and to nobody else", async () => {
    const value = createApiTokenValue();
    const [agent, name] = [randomUUID(), `Bote ${run}`];
    admin(`INSERT INTO app.agent (id, user_id, name) VALUES ('${agent}', '${ids.anna}', '${name}');
INSERT INTO app.api_token (user_id, agent_id, name, token_hash, prefix, chat_level)
  VALUES ('${ids.anna}', '${agent}', '${name}', '${value.hash}', '${value.displayPrefix}', 'read');`);
    /** Its next call, as if the one before was long ago. */
    const callsAgain = async () => {
      admin(`UPDATE app.api_token SET last_used_at = now() - interval '5 minutes' WHERE agent_id = '${agent}';
UPDATE app.chat_agent_seen SET seen_at = now() - interval '5 minutes' WHERE agent_id = '${agent}';`);
      const response = await fetch(
        new URL(`/api/v1/workspaces/${ws.own}/chat-inbox`, baseUrl),
        { headers: { Authorization: `Bearer ${value.token}` } },
      );
      expect(response.status).toBe(200);
    };
    const running = ({ events }: Stream) =>
      events.filter(
        ({ event, data }) => event === "chat_agent" && data.agentId === agent,
      );
    const channel = await filled("private", "ben");
    const [anna, ben, cara] = [
      await open("anna"),
      await open("ben"),
      await open("cara"),
    ];
    await callsAgain();
    await until(() => running(anna).length > 0);
    expect(running(anna)).toEqual([
      {
        event: "chat_agent",
        data: { agentId: agent, runningUntil: expect.any(String) },
      },
    ]);
    // A call right after that is not told of. Ben has nothing to do with the agent yet.
    await fetch(new URL("/api/v1/me", baseUrl), {
      headers: { Authorization: `Bearer ${value.token}` },
    });
    await write("anna", channel, `[@${name}](qatlas-one:agent/${agent})`);
    await sees(ben, channel, `[@${name}](qatlas-one:agent/${agent})`);
    expect([running(anna), running(ben)].map((it) => it.length)).toEqual([
      1, 0,
    ]);
    await callsAgain();
    await until(() => running(ben).length > 0);
    // Cara cannot read the only channel where it is mentioned.
    await write("anna", channel, "Danke");
    await sees(ben, channel, "Danke");
    expect(running(cara)).toEqual([]);
  });

  it("shows two members what they write, change and delete without asking", async () => {
    const channel = await filled("open", "ben");
    await write("anna", channel, "vorher");
    const both = [await open("anna"), await open("ben")];
    const first = await write("anna", channel, "Hallo Ben");
    for (const stream of both) await sees(stream, channel, "Hallo Ben");
    await write("ben", channel, "Hallo Anna");
    for (const stream of both) await sees(stream, channel, "Hallo Anna");
    const { data: page } = await read("ben", `${channel}/messages`);
    for (const stream of both) {
      const chat = stream.events.filter(({ event }) => event === "chat");
      // In the form of the list, and without an id, which is the cursor of the changes.
      expect(chat.map(({ data }) => data.message)).toEqual(
        page.slice(0, 2).reverse(),
      );
      expect(chat.map(({ id }) => id)).toEqual([undefined, undefined]);
    }

    // The cursor of an event is one for the changes of the channel.
    const cursor = both[1]!.events.find(({ event }) => event === "chat")!.data
      .changesCursor!;
    const { data } = await read(
      "ben",
      `${channel}/messages/changes?after=${cursor}`,
    );
    expect(data.map(({ body }: Message) => body)).toEqual(["Hallo Anna"]);

    await changeChatMessage(as("anna"), ws.own, channel, first.id, {
      version: 1,
      body: "Hallo, Ben",
    });
    for (const stream of both) await sees(stream, channel, "Hallo, Ben");
    await deleteChatMessage(as("anna"), ws.own, channel, first.id, 2);
    for (const stream of both) {
      await sees(stream, channel, null);
      expect(stream.events.at(-1)!.data.message).toMatchObject({
        id: first.id,
        body: null,
        deletedAt: expect.any(String),
        version: 3,
      });
    }
  });

  it("gives only a hint in an open channel the account is not in", async () => {
    const channel = await filled("open", "ben");
    const cara = await open("cara");
    const guest = await open("guest");
    await write("anna", channel, "Nur für Beigetretene");
    await sees(cara, channel, "a hint");
    expect(JSON.stringify(cara.events)).not.toContain("Beigetretene");
    const hint = cara.events.find(({ event }) => event === "chat")!;
    expect(hint).toEqual({
      event: "chat",
      data: {
        channelId: channel,
        changesCursor: expect.any(String),
        message: null,
      },
    });
    // It exists for no guest that was not invited.
    const own = await filled("private", "guest");
    await write("anna", own, "für den Gast");
    await sees(guest, own, "für den Gast");
    expect(told(guest, channel)).toEqual([]);
  });

  it("hides a private channel from the owner, admins, tokens and other workspaces", async () => {
    const shared = await filled("open", "ben", "owner", "admin");
    const hidden = await filled("private", "ben");
    const others = [await open("owner"), await open("admin")];
    const never = [
      await open("outsider", ws.other),
      await open({ Authorization: `Bearer ${token.token}` }),
    ];
    const ben = await open("ben");
    const before = never.map(({ events }) => events.length);
    await write("anna", hidden, "Geheim");
    await write("anna", shared, "Sichtbar");
    await sees(ben, hidden, "Geheim");
    await sees(ben, shared, "Sichtbar");
    for (const stream of others) {
      await sees(stream, shared, "Sichtbar");
      expect(JSON.stringify(stream.events)).not.toContain(hidden);
      expect(
        stream.events.filter(({ event }) => event === "chat"),
      ).toHaveLength(1);
    }
    // Nor does anything else tell of it. Only a heartbeat may have come meanwhile.
    never.forEach(({ events }, i) =>
      expect(
        events.slice(before[i]).filter(({ event }) => event !== "cursor"),
      ).toEqual([]),
    );
  });

  it("tells of replies and reactions, and only those who take part of what is unread", async () => {
    const channel = await filled("open", "ben", "cara");
    const first = await write("anna", channel, "Frage");
    const inside = [await open("anna"), await open("ben"), await open("cara")];
    const [anna, ben, cara] = inside as [Stream, Stream, Stream];
    const outside = await open("owner");
    const of = ({ events }: Stream, type: string) =>
      events
        .filter(
          ({ event, data }) => event === type && data.channelId === channel,
        )
        .map(({ data }) => data);
    const result = await writeChatReply(as("ben"), ws.own, channel, first.id, {
      id: randomUUID(),
      body: "Antwort",
    });
    if (result.status !== "created") throw new Error(result.status);
    for (const stream of inside) {
      await until(() => of(stream, "chat").length === 1);
      await until(() => of(stream, "chat_reply").length === 1);
      expect(of(stream, "chat")[0]!.message).toMatchObject({
        id: first.id,
        version: 1,
        revision: 2,
        thread: { replies: 1 },
      });
    }
    const [told] = of(cara, "chat_reply");
    const { data: replies } = await read(
      "cara",
      `${channel}/messages/${first.id}/replies`,
    );
    expect(told).toEqual({
      channelId: channel,
      threadId: first.id,
      changesCursor: expect.any(String),
      message: replies[0],
    });
    await until(() => of(anna, "chat_thread").length === 1);
    expect(of(anna, "chat_thread")).toEqual([
      {
        channelId: channel,
        threadId: first.id,
        readPosition: 0,
        lastPosition: 1,
        unread: 1,
        counts: true,
      },
    ]);
    await until(() => of(ben, "chat_thread").length === 1);
    expect(of(ben, "chat_thread")[0]!.unread).toBe(0);

    // The cursor of the event is one for the changes of the thread.
    await setChatReaction(as("cara"), ws.own, channel, replies[0].id, {
      emoji: "👍",
      reacted: true,
    });
    for (const stream of inside) {
      await until(() => of(stream, "chat_reply").length === 2);
      expect(of(stream, "chat_reply")[1]!.message).toMatchObject({
        reactions: [{ emoji: "👍", count: 1, reacted: stream === cara }],
      });
    }
    const { data: since } = await read(
      "cara",
      `${channel}/messages/${first.id}/replies/changes?after=${told!.changesCursor}`,
    );
    expect(since).toMatchObject([{ id: replies[0].id, revision: 2 }]);

    // Read on one device, known on the other.
    const second = await open("anna");
    await readChatThread(as("anna"), ws.own, channel, first.id, 1);
    for (const stream of [anna, second]) {
      await until(() =>
        of(stream, "chat_thread").some(
          ({ readPosition, unread }) => readPosition === 1 && unread === 0,
        ),
      );
    }
    await setChatReaction(as("cara"), ws.own, channel, first.id, {
      emoji: "🎉",
      reacted: true,
    });
    for (const stream of inside) {
      await until(() => of(stream, "chat").length === 2);
    }
    await until(() => of(outside, "chat").length > 0);
    expect(of(outside, "chat").every(({ message }) => message === null)).toBe(
      true,
    );
    for (const stream of [cara, outside]) {
      expect(of(stream, "chat_thread")).toEqual([]);
    }
    expect(of(outside, "chat_reply")).toEqual([]);
    // Nothing of it is unread in the channel.
    for (const stream of inside) expect(of(stream, "chat_read")).toEqual([]);
  });

  it("tells the other streams of an account where it has read, and nobody else", async () => {
    const channel = await filled("private", "ben");
    const other = await filled("open", "ben");
    await write("anna", channel, "eins");
    const last = await write("anna", channel, "zwei");
    const own = [await open("ben"), await open("ben")];
    const others = [
      await open("anna"),
      await open("owner"),
      await open({ Authorization: `Bearer ${token.token}` }),
    ];
    const reads = ({ events }: Stream) =>
      events.filter(({ event }) => event === "chat_read");
    await readChatChannel(as("ben"), ws.own, channel, 1);
    for (const stream of own) await until(() => reads(stream).length === 1);
    // Reading less again is no news.
    await readChatChannel(as("ben"), ws.own, channel, 1);
    await readChatChannel(as("ben"), ws.own, channel, last.position);
    for (const stream of own) {
      await until(() => reads(stream).length === 2);
      expect(reads(stream)).toEqual(
        [
          [1, 1],
          [2, 0],
        ].map(([readPosition, unread]) => ({
          event: "chat_read",
          data: {
            channelId: channel,
            readPosition,
            lastPosition: 2,
            unread,
            hidden: false,
            notify: "mentions",
            counts: true,
          },
        })),
      );
    }
    // The token is one of anna, who reads as well.
    await readChatChannel(as("anna"), ws.own, channel, 2);
    await until(() => reads(others[0]!).length === 1);
    await write("ben", other, "danach");
    await sees(others[0]!, other, "danach");
    await sees(others[1]!, other, "a hint");
    expect(reads(others[0]!)[0]!.data.channelId).toBe(channel);
    for (const stream of others.slice(1)) expect(reads(stream)).toEqual([]);
    for (const stream of own) expect(reads(stream)).toHaveLength(2);
  });

  it("tells nothing of it after leaving, or in another workspace", async () => {
    const channel = await filled("open", "ben");
    const left = await filled("private", "ben");
    for (const at of [channel, left]) await write("anna", at, "eins");
    const ben = await open("ben");
    await leaveChatChannel(as("ben"), ws.own, left);
    // As if both had happened at once.
    admin(`NOTIFY buketz_chat_reads, '${ids.ben} ${left}';
NOTIFY buketz_chat_reads, '${ids.ben} ${randomUUID()}';`);
    await readChatChannel(as("ben"), ws.own, channel, 1);
    await until(() => ben.events.some(({ event }) => event === "chat_read"));
    expect(
      ben.events
        .filter(({ event }) => event === "chat_read")
        .map(({ data }) => data.channelId),
    ).toEqual([channel]);
  });

  it("ends with being in the channel, while the stream is open", async () => {
    const left = await filled("private", "ben");
    const removed = await filled("private", "ben");
    const still = await filled("open", "ben");
    const ben = await open("ben");
    for (const channel of [left, removed, still]) {
      await write("anna", channel, "vorher");
      await sees(ben, channel, "vorher");
    }
    await leaveChatChannel(as("ben"), ws.own, left);
    await write("anna", left, "danach");
    await removeFromChatChannel(as("anna"), ws.own, removed, ids.ben);
    await write("anna", removed, "danach");
    // An open one can still be read, so the hints go on.
    await leaveChatChannel(as("ben"), ws.own, still);
    await write("anna", still, "danach");
    await sees(ben, still, "a hint");
    for (const channel of [left, removed]) {
      expect(told(ben, channel)).toEqual(["vorher"]);
    }
    expect(told(ben, still)).toEqual(["vorher", "a hint"]);
    expect(ben.closed).toBe(false);
  });

  it("ends for whoever becomes a guest", async () => {
    const channel = await filled("open", "ben");
    const joined = await filled("open", "ben");
    await joinChatChannel(as("cara"), ws.own, joined);
    const cara = await open("cara");
    await write("anna", joined, "vorher");
    await sees(cara, joined, "vorher");
    const become = (key: string) =>
      admin(
        `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.cara}';`,
      );
    become("guest");
    try {
      await write("anna", joined, "danach");
      await write("anna", channel, "danach");
      const invited = await filled("private", "cara");
      await write("anna", invited, "für Gäste");
      await sees(cara, invited, "für Gäste");
      expect(told(cara, joined)).toEqual(["vorher"]);
      expect(told(cara, channel)).toEqual([]);
    } finally {
      become("member");
    }
  });

  it("follows channels that come while it is open, from then on", async () => {
    const joined = await filled("open");
    const invited = await filled("private");
    await write("anna", joined, "alt");
    await write("anna", invited, "alt");
    const ben = await open("ben");
    await joinChatChannel(as("ben"), ws.own, joined);
    await write("anna", joined, "neu");
    await sees(ben, joined, "neu");
    // At once, before the stream can have noticed the invitation.
    await invite(invited, "ben");
    await write("anna", invited, "neu");
    await sees(ben, invited, "neu");
    const created = await filled("open");
    await write("anna", created, "neu");
    await sees(ben, created, "a hint");

    expect(told(ben, joined)).toEqual(["neu"]);
    expect(told(ben, invited)).toEqual(["neu"]);
    expect(ben.events).toContainEqual(
      expect.objectContaining({
        event: "change",
        data: expect.objectContaining({
          type: "chat_channel",
          id: invited,
          kind: "access_gained",
        }),
      }),
    );
  });

  it("begins and ends with the access to the place of a channel", async () => {
    const place = { kind: "project" as const, id: randomUUID() };
    const enter = (n: Name, key: string) =>
      admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place.id}', '${ws.own}', 'project', '${ids[n]}', ${role(key)});`);
    admin(
      `INSERT INTO app.project (id, workspace_id, name) VALUES ('${place.id}', '${ws.own}', 'Umzug');`,
    );
    enter("anna", "project_manager");
    enter("ben", "project_viewer");
    const streams = {
      ben: await open("ben"),
      cara: await open("cara"),
      token: await open({ Authorization: `Bearer ${token.token}` }),
    };
    const turn = async (enabled: boolean) => {
      const result = await switchPlaceChat(as("anna"), place, enabled);
      if (result.status !== "switched") throw new Error(result.status);
      return result.chat.channel?.id ?? "";
    };
    const hears = ({ events }: Stream, kind: string) =>
      events.filter(
        ({ data }) =>
          data.type === "chat_channel" &&
          data.id === channel &&
          data.kind === kind,
      ).length;
    // Switched on while they are open.
    const channel = await turn(true);
    await write("anna", channel, "vorher");
    await sees(streams.ben, channel, "vorher");
    await hideChatChannel(as("ben"), ws.own, channel, true);
    await until(() =>
      streams.ben.events.some(
        ({ event, data }) =>
          event === "chat_read" && data.channelId === channel && data.hidden,
      ),
    );

    await removePlaceMember("project", as("anna"), place.id, ids.ben);
    await write("anna", channel, "geheim");
    await until(() => hears(streams.ben, "access_lost") === 1);
    expect(told(streams.cara, channel)).toEqual([]);
    enter("cara", "project_viewer");
    await write("anna", channel, "neu");
    await sees(streams.cara, channel, "neu");
    expect(hears(streams.cara, "access_gained")).toBe(1);
    expect(told(streams.ben, channel)).toEqual(["vorher"]);

    enter("ben", "project_viewer");
    await write("anna", channel, "wieder");
    await sees(streams.ben, channel, "wieder");
    expect(hears(streams.ben, "access_gained")).toBe(1);
    await turn(false);
    await until(() => hears(streams.ben, "access_lost") === 2);
    await until(() => hears(streams.cara, "access_lost") === 1);
    expect(streams.ben.closed).toBe(false);
    expect(JSON.stringify(streams.token.events)).not.toContain(channel);
  });

  it("tells the two of a direct conversation, from the first message on, and nobody else", async () => {
    const talk = async (n: Name, person: Name) => {
      const result = await openChatConversation(as(n), ws.own, ids[person]);
      if (result.status !== "opened") throw new Error(result.status);
      return result.conversation.id;
    };
    const anna = await open("anna");
    const ben = await open("ben");
    const others = [
      await open("owner"),
      await open("admin"),
      await open("cara"),
      await open("guest"),
      await open({ Authorization: `Bearer ${token.token}` }),
    ];
    const hears = ({ events }: Stream, type: string, kind: string) =>
      events.filter(
        ({ data }) =>
          data.type === type && data.id === channel && data.kind === kind,
      ).length;
    const channel = await talk("anna", "ben");
    await until(() => hears(anna, "chat_channel", "access_gained") === 1);
    // Something that ben hears of, after which he would have heard of the conversation.
    const shared = await filled("open", "ben", "owner", "admin", "cara");
    await write("anna", shared, "daneben");
    await sees(ben, shared, "daneben");
    expect(JSON.stringify(ben.events)).not.toContain(channel);

    const first = await write("anna", channel, "Vertraulich");
    for (const stream of [anna, ben]) {
      await sees(stream, channel, "Vertraulich");
    }
    expect(hears(ben, "chat_channel", "access_gained")).toBe(1);
    expect(hears(anna, "chat_channel", "access_gained")).toBe(1);
    await write("ben", channel, "Auch vertraulich");
    await sees(anna, channel, "Auch vertraulich");
    await writeChatReply(as("ben"), ws.own, channel, first.id, {
      id: randomUUID(),
      body: "Vertrauliche Antwort",
    });
    await until(() =>
      anna.events.some(
        ({ event, data }) =>
          event === "chat_reply" && data.channelId === channel,
      ),
    );
    await hideChatChannel(as("ben"), ws.own, channel, true);
    await until(() =>
      ben.events.some(
        ({ event, data }) =>
          event === "chat_read" && data.channelId === channel && data.hidden,
      ),
    );

    // The other one can no longer be written to, and is again.
    const lock = (at: string) =>
      admin(
        `UPDATE app.auth_user SET locked_at = ${at} WHERE id = '${ids.ben}';`,
      );
    lock("now()");
    await until(() => hears(anna, "chat_channel_member", "upsert") === 1);
    lock("NULL");
    await until(() => hears(anna, "chat_channel_member", "upsert") === 2);

    await write("anna", shared, "danach");
    for (const stream of others.slice(0, 3)) {
      await sees(stream, shared, "danach");
    }
    for (const { events } of others) {
      expect(JSON.stringify(events)).not.toContain(channel);
      expect(JSON.stringify(events)).not.toContain("ertraulich");
    }
  });

  it("ends without a message written after signing out", async () => {
    const channel = await filled("open", "ben");
    const cookie = signIn("ben");
    const ending = await open({ Cookie: cookie });
    const other = await open("ben");
    const response = await fetch(new URL("/api/auth/sign-out", baseUrl), {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: new URL(baseUrl).origin,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(response.status, await response.text()).toBe(200);
    await write("anna", channel, "danach");
    await sees(other, channel, "danach");
    await until(() => ending.closed);
    expect(ending.events.at(-1)).toEqual({
      event: "end",
      data: { reason: "unauthenticated" },
    });
    expect(told(ending, channel)).toEqual([]);
    expect(other.closed).toBe(false);
  });

  it("loses nothing over reconnects while others write", async () => {
    const channel = await filled("open", "ben", "cara");
    const start = await read("ben", `${channel}/messages`);
    const held = new Map<string, Message>();
    const keep = (message: Message) => {
      const before = held.get(message.id);
      if (!before || before.version < message.version) {
        held.set(message.id, message);
      }
    };
    let cursor: string = start.changesCursor;
    /** As the contract describes it: the stream first, then what was before, then its events. */
    async function connect() {
      const stream = await open("ben");
      for (let hasMore = true; hasMore;) {
        const page = await read(
          "ben",
          `${channel}/messages/changes?after=${cursor}`,
        );
        page.data.forEach(keep);
        cursor = page.nextCursor;
        hasMore = page.hasMore;
      }
      return () => {
        stream.leave();
        for (const { event, data } of stream.events.splice(0)) {
          if (event !== "chat" || data.channelId !== channel) continue;
          keep(data.message!);
          cursor = data.changesCursor!;
        }
      };
    }

    let writing = true;
    const writers = Promise.all(
      (["anna", "cara"] as const).map(async (n) => {
        for (let i = 0; i < 25; i++) {
          const { id } = await write(n, channel, `${n} ${i}`);
          if (i % 5 === 0) {
            await changeChatMessage(as(n), ws.own, channel, id, {
              version: 1,
              body: `${n} ${i} geändert`,
            });
          }
        }
      }),
    ).finally(() => (writing = false));
    let connections = 0;
    while (writing) {
      const leave = await connect();
      connections += 1;
      await new Promise((resolve) => setTimeout(resolve, 150));
      leave();
    }
    await writers;
    (await connect())();
    expect(connections).toBeGreaterThan(1);
    const { data } = await read("ben", `${channel}/messages?limit=100`);
    const byId = (a: Message, b: Message) => a.id.localeCompare(b.id);
    expect(data).toHaveLength(50);
    expect([...held.values()].sort(byId)).toEqual(data.sort(byId));
  });

  it("leaves a client alone that knows nothing of it", async () => {
    const channel = await filled("open", "ben");
    const ben = await open("ben");
    await write("anna", channel, "eins");
    await sees(ben, channel, "eins");
    ben.leave();
    // A browser keeps the last id it got, a message has none.
    const lastEventId = ben.events.findLast(({ id }) => id)!.id!;
    await write("anna", channel, "zwei");
    const later = await filled("open");
    const again = await open({
      Cookie: cookies.ben,
      "Last-Event-ID": lastEventId,
    });
    await until(() => again.events.some(({ data }) => data.id === later));
    // Everything it knows goes on from there, and has an id.
    const known = again.events.filter(({ event }) => event !== "chat");
    for (const { event, id } of known) {
      expect(["cursor", "change"]).toContain(event);
      expect(id).toEqual(expect.any(String));
    }
    const changes = known.filter(({ event }) => event === "change");
    expect(changes.every(({ data }) => data.id === later)).toBe(true);
    // What was written meanwhile is only in the changes of the channel.
    expect(told(again, channel)).toEqual([]);
  });

  // Last, because ben does not come back.
  it("ends with the membership in the workspace", async () => {
    const channel = await filled("open", "ben");
    const ben = await open("ben");
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.ben}';`,
    );
    await write("anna", channel, "danach");
    await until(() => ben.closed);
    expect(ben.events.at(-1)).toEqual({
      event: "end",
      data: { reason: "access_lost" },
    });
    expect(told(ben, channel)).toEqual([]);
  });
});
