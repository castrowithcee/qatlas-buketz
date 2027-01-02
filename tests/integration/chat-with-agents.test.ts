import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeAgent, deleteAgent } from "@/lib/agents";
import {
  createWorkspaceAgent,
  deleteWorkspaceAgent,
} from "@/lib/agents/workspace";
import { createAgentToken } from "@/lib/agents/workspace-tokens";
import type { Actor } from "@/lib/auth/actor";
import {
  changeChatChannel,
  changeChatMessage,
  createChatChannel,
  deleteChatChannel,
  deleteChatMessage,
  findMentionableChatAgents,
  findWritableChatAgents,
  getChatChannel,
  getChatMessage,
  getChatThread,
  hideChatChannel,
  inviteToChatChannel,
  joinChatChannel,
  leaveChatChannel,
  listChatBacklinks,
  listChatChannels,
  listChatConversations,
  listChatHeads,
  listChatMessages,
  listChatMessagesForExport,
  listChatNews,
  listChatReadStates,
  listChatsForExport,
  listChatThreads,
  openAgentConversation,
  openChatConversation,
  purgeChatChannels,
  readChatChannel,
  removeFromChatChannel,
  setChatReaction,
  switchPlaceChat,
  writeChatMessage,
  writeChatReply,
  type ChatChannelKind,
  type ChatMessage,
} from "@/lib/chat";
import { search } from "@/lib/search";
import { listChanges } from "@/lib/sync";
import type { ChatLevel } from "@/lib/tokens/levels";
import { createApiTokenValue } from "@/lib/tokens/token";
import { mcpClient } from "./mcp-client";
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
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, psqlSession } from "./stack";

// Conversations between a person and an agent, and agents that are mentioned: for the two alone, and nothing tells of the
// agents of others. The operations run against the runtime role through psql-db.ts. What a token reads and writes in
// channels is covered in chat-agents.test.ts, the API for a session in chat-direct-api.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", async () => {
  const { hasWorkspacePermission } = await import("@/lib/permissions");
  const sessionOf = (headers: Headers) => ({
    user: { id: headers.get("x-account")! },
    session: { id: headers.get("x-account")! },
  });
  return {
    getSessionFor: sessionOf,
    checkWorkspacePermission: async (
      headers: Headers,
      workspaceId: string,
      permission: "members.manage",
    ) =>
      (await hasWorkspacePermission(
        { accountId: headers.get("x-account")! },
        workspaceId,
        permission,
      ))
        ? { ok: true, session: sessionOf(headers) }
        : { ok: false, reason: "forbidden" },
  };
});

const PAGE = { limit: 100, before: null };
const LIST = { limit: 100, after: null };
const NOT_FOUND = { status: "not_found" };
const READ_ONLY = { status: "read_only" };
const LINK = `/workspaces/${ws.own}/projekte/${team.project}/aufgaben/${team.task}`;

/** Accounts that a test makes for itself. */
const passing: string[] = [];

type Agent = { id: string; name: string; token: string; actor: Actor };
/** One of a person with a token, written as the database takes it. */
function agentOf(
  who: Name,
  chat: ChatLevel = "write",
  { workspaces = [ws.own], places = [] as string[] } = {},
): Agent {
  const value = createApiTokenValue();
  const [id, tokenId] = [randomUUID(), randomUUID()];
  const name = `Bote ${id.slice(0, 8)}`;
  admin(`INSERT INTO app.agent (id, user_id, name) VALUES ('${id}', '${ids[who]}', '${name}');
INSERT INTO app.api_token (id, user_id, agent_id, name, token_hash, prefix, workspace_ids, project_ids, chat_level)
  VALUES ('${tokenId}', '${ids[who]}', '${id}', '${name}', '${value.hash}', '${value.displayPrefix}',
          '{${workspaces.join(",")}}', '{${places.join(",")}}', '${chat}');`);
  return {
    ...{ id, name, token: value.token },
    // As the routes of the chat do for a write.
    actor: { accountId: ids[who], tokenId, writesChat: true },
  };
}
/** One of the workspace, that the colleague looks after. */
async function workspaceAgent(): Promise<Agent & { account: string }> {
  const name = `Martina ${randomUUID().slice(0, 8)}`;
  const made = await createWorkspaceAgent(as("owner"), ws.own, {
    ...{ name, responsibleId: ids.colleague },
  });
  if (made.status !== "created") throw new Error(made.status);
  const token = await createAgentToken(as("owner"), ws.own, made.id, {
    ...{ name: "Server", placeIds: null, chat: "write" },
    levels: { projects: "none", knowledge: "none", bases: "none" },
  });
  if (token.status !== "created") throw new Error(token.status);
  const account = sql(`SELECT user_id FROM app.agent WHERE id = '${made.id}'`);
  return {
    ...{ id: made.id, name, account, token: token.token },
    actor: {
      ...{ accountId: account, tokenId: token.summary.id },
      writesChat: true,
    },
  };
}
/** As the person does it whose token it is. */
const change = ({ actor: { accountId, tokenId } }: Agent, set: string) =>
  admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true);
UPDATE app.api_token SET ${set} WHERE id = '${tokenId}';
COMMIT;`);

async function opened(who: Actor, agent: string): Promise<string> {
  const result = await openAgentConversation(who, ws.own, agent);
  if (result.status !== "opened") throw new Error(result.status);
  return result.conversation.id;
}
const write = (who: Actor, channel: string, body = "Hallo") =>
  writeChatMessage(who, ws.own, channel, { id: randomUUID(), body });
async function written(
  who: Actor,
  channel: string,
  body?: string,
): Promise<ChatMessage> {
  const result = await write(who, channel, body);
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}
async function channelOf(
  n: Name,
  kind: ChatChannelKind,
  ...others: string[]
): Promise<string> {
  const made = await createChatChannel(actor(n), ws.own, {
    ...{ name: `Runde ${randomUUID().slice(0, 8)}`, kind },
  });
  if (made.status !== "created") throw new Error(made.status);
  for (const other of others) {
    expect(
      await inviteToChatChannel(actor(n), ws.own, made.channel.id, other),
    ).toEqual({ status: "invited" });
  }
  return made.channel.id;
}
const channelFor = (who: Actor, channel: string) =>
  getChatChannel(who, ws.own, channel);
const listed = async (n: Name) =>
  (await listChatConversations(actor(n), ws.own, LIST))!.items.map(
    ({ id }) => id,
  );
const writable = async (n: Name) =>
  (await findWritableChatAgents(actor(n), ws.own, { limit: 100 }))!.map(
    ({ id }) => id,
  );
const mentionable = async (who: Actor, channel: string) =>
  (await findMentionableChatAgents(who, channel, { limit: 100 })).map(
    ({ id }) => id,
  );
const mention = ({ id, name }: Agent) => `[@${name}](qatlas-one:agent/${id})`;
const position = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
/** What the actor hears of the channel after a position, each once. */
async function heard(who: Actor, after: number, channel: string) {
  const result = await listChanges(who, ws.own, { after, limit: 1000 });
  if (result.status !== "ok") return [];
  const entries = result.items
    .filter(({ id }) => id === channel)
    .map(({ type, kind }) => `${kind} ${type}`);
  return [...new Set(entries)];
}
/** One transaction of the runtime role, rolled back at the end. */
const acting = ({ accountId, tokenId = "" }: Actor, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${statements}
ROLLBACK;`,
  );

beforeAll(() => {
  // Links in a text are read against it.
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  admin(`UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);`);
  // Afterwards, because the second factor ends those before.
  openSessions();
  setRole("member", "project_manager", team.project);
});
afterAll(() => {
  tearDown();
  for (const id of passing) {
    admin(`DELETE FROM app.auth_user WHERE id = '${id}';`);
  }
});

describe("a person and its own agent", () => {
  it("have one conversation, however many open it at once", async () => {
    const agent = agentOf("member");
    const found = await Promise.all(
      [actor("member"), agent.actor, actor("member"), agent.actor].map((who) =>
        opened(who, agent.id),
      ),
    );
    expect(new Set(found).size).toBe(1);
    expect(
      sql(
        `SELECT count(*) FROM app.chat_with_agent WHERE agent_id = '${agent.id}'`,
      ),
    ).toBe("1");
  });

  it("write to each other, and each sees the other one", async () => {
    const agent = agentOf("member");
    const me = actor("member");
    const id = await opened(me, agent.id);
    expect(await channelFor(me, id)).toEqual({
      ...{ id, workspaceId: ws.own, kind: "agent", general: false },
      ...{ name: agent.name, description: "", archived: false, place: null },
      person: null,
      agent: {
        ...{ id: agent.id, name: agent.name, deleted: false },
        ...{ workspaceAgent: false, reachable: true, runningUntil: null },
      },
      ...{ guests: null, joined: true, canWrite: true, canManage: false },
      ...{ hidden: false, memberCount: null, lastPosition: 0 },
      ...{ readPosition: 0, unread: 0, version: 1 },
      ...{ notify: "all", counts: true },
    });
    // The other one learns of it with the first message.
    expect(await channelFor(agent.actor, id)).toBeNull();
    expect(await write(agent.actor, id)).toEqual(NOT_FOUND);
    expect(await listed("member")).not.toContain(id);

    const asked = await written(me, id, `Schau [hier](${LINK})`);
    expect(await channelFor(agent.actor, id)).toMatchObject({
      ...{ name: "Konto member", agent: null, canWrite: true, joined: true },
      person: { id: ids.member, name: "Konto member", deleted: false },
      // How far its person has read is not told.
      ...{ readPosition: null, unread: null, hidden: false },
      ...{ notify: null, counts: false },
    });
    const answer = await written(agent.actor, id, "Mache ich");
    expect(answer.author).toMatchObject({
      ...{ type: "agent", tokenName: agent.name },
      agent: { id: agent.id },
    });
    expect(await listed("member")).toContain(id);
    expect(
      (await listChatMessages(agent.actor, ws.own, id, PAGE))!.items.map(
        ({ body }) => body,
      ),
    ).toEqual(["Mache ich", `Schau [hier](${LINK})`]);
    expect(
      (await listChatBacklinks(me, "task", team.task, LIST))!.items,
    ).toContainEqual(
      expect.objectContaining({
        id: asked.id,
        channel: { id, name: agent.name, kind: "agent", archived: false },
      }),
    );

    // Threads, reactions and mentions as everywhere.
    const reply = { id: randomUUID(), body: "Danke" };
    expect(
      await writeChatReply(agent.actor, ws.own, id, asked.id, reply),
    ).toMatchObject({ status: "created" });
    expect(await getChatThread(me, ws.own, id, asked.id)).toMatchObject({
      unread: 1,
    });
    expect(
      (await listChatThreads(me, ws.own, LIST))!.items.map((it) => it.id),
    ).toContain(asked.id);
    expect(
      await setChatReaction(agent.actor, ws.own, id, asked.id, {
        ...{ emoji: "👍", reacted: true },
      }),
    ).toMatchObject({ status: "changed" });
    expect(
      (
        await written(
          agent.actor,
          id,
          `[@Du](qatlas-one:account/${ids.member}) und [@Sie](qatlas-one:account/${ids.colleague})`,
        )
      ).mentions,
    ).toEqual([{ id: ids.member, name: "Konto member" }]);
  });

  it("begin with a message of the agent as well, which counts as unread", async () => {
    const agent = agentOf("member");
    const me = actor("member");
    const from = position();
    const id = await opened(agent.actor, agent.id);
    expect(await channelFor(me, id)).toBeNull();
    expect(await heard(me, from, id)).toEqual([]);
    const total = async () =>
      (await listChatConversations(me, ws.own, LIST))!.unread;
    const before = await total();
    await written(agent.actor, id, "Guten Morgen");
    expect(await heard(me, from, id)).toEqual(["access_gained chat_channel"]);
    expect(await channelFor(me, id)).toMatchObject({ unread: 1 });
    expect(await total()).toBe(before + 1);
    expect(
      await listChatNews(me, ws.own, [{ channelId: id, after: 0 }], 10),
    ).toMatchObject([{ messages: [{ body: "Guten Morgen" }] }]);
    expect(
      (await listChatHeads(me, ws.own)).map((it) => it.channelId),
    ).toContain(id);
    // What the person writes itself is none.
    await written(me, id);
    expect(await channelFor(me, id)).toMatchObject({ unread: 1 });

    expect(await readChatChannel(me, ws.own, id, 2)).toMatchObject({
      ...{ status: "read", channel: { readPosition: 2, unread: 0 } },
    });
    expect(await hideChatChannel(me, ws.own, id, true)).toEqual({
      status: "hidden",
    });
    expect(await listed("member")).not.toContain(id);
    expect(await listChatReadStates(me, ws.own, [id])).toMatchObject([
      { hidden: true },
    ]);
    // The agent marks and hides nothing, also when the database is asked directly.
    acting(
      agent.actor,
      `SELECT app.read_chat_channel('${id}', 1), app.hide_direct_chat('${id}', false); COMMIT;`,
    );
    expect(await channelFor(me, id)).toMatchObject({ hidden: true });
    await written(agent.actor, id);
    expect(await listed("member")).toContain(id);
    expect(await total()).toBe(before + 1);
  });

  it("change nothing about it, and each only what it wrote", async () => {
    const agent = agentOf("member");
    const me = actor("member");
    const id = await opened(me, agent.id);
    const mine = await written(me, id);
    const its = await written(agent.actor, id);
    for (const attempt of [
      changeChatChannel(me, ws.own, id, { version: 1, name: "x" }),
      deleteChatChannel(me, ws.own, id, 1),
      joinChatChannel(me, ws.own, id),
      leaveChatChannel(me, ws.own, id),
      inviteToChatChannel(me, ws.own, id, ids.colleague),
      removeFromChatChannel(me, ws.own, id, ids.member),
    ]) {
      expect(await attempt).toEqual({ status: "direct" });
    }
    const forbidden = { status: "forbidden" };
    const edit = { version: 1, body: "x" };
    expect(await changeChatMessage(me, ws.own, id, its.id, edit)).toEqual(
      forbidden,
    );
    expect(
      await deleteChatMessage(agent.actor, ws.own, id, mine.id, 1),
    ).toEqual(forbidden);
    const channels = await listChatChannels(me, ws.own, LIST);
    expect(channels!.items.map((it) => it.id)).not.toContain(id);
    expect(
      acting(
        me,
        `INSERT INTO app.chat_with_agent (channel_id, workspace_id, user_id, agent_id) VALUES (gen_random_uuid(), '${ws.own}', '${ids.member}', '${agent.id}');`,
      ),
    ).toContain("permission denied");
  });
});

describe("a conversation with an agent", () => {
  it("exists for nobody else, not even for another agent of the person", async () => {
    const agent = agentOf("member");
    const from = position();
    const id = await opened(actor("member"), agent.id);
    const { id: message } = await written(
      actor("member"),
      id,
      `Geheim [x](${LINK})`,
    );
    const sibling = agentOf("member");
    const outside = await workspaceAgent();
    for (const [n, who] of Object.entries({
      sibling: sibling.actor,
      outside: outside.actor,
      foreign: agentOf("colleague").actor,
      silent: agentOf("member", "none").actor,
      ...Object.fromEntries(
        (["owner", "admin", "instance", "colleague", "guest"] as const).map(
          (name) => [name, actor(name)],
        ),
      ),
    })) {
      expect(await channelFor(who, id), n).toBeNull();
      expect(await listChatMessages(who, ws.own, id, PAGE), n).toBeNull();
      expect(await getChatMessage(who, ws.own, id, message), n).toBeNull();
      expect(await write(who, id), n).toEqual(NOT_FOUND);
      expect(await deleteChatMessage(who, ws.own, id, message, 1), n).toEqual(
        NOT_FOUND,
      );
      const named = await listChatBacklinks(who, "task", team.task, LIST);
      expect(JSON.stringify(named), n).not.toContain(message);
      expect(await heard(who, from, id), n).toEqual([]);
      const of = `WHERE channel_id = '${id}'`;
      expect(
        acting(
          who,
          `SELECT (SELECT count(*) FROM app.chat_channel WHERE id = '${id}'), (SELECT count(*) FROM app.chat_message ${of}),
  (SELECT count(*) FROM app.chat_with_agent ${of}), (SELECT count(*) FROM app.own_chat_channel ${of}),
  (SELECT count(*) FROM app.chat_message_link ${of}), app.hold_chat_channel('${id}'), app.agent_of_chat('${id}') IS NULL,
  app.agent_chat_name('${id}') IS NULL;`,
        ),
        n,
      ).toBe("0|0|0|0|0|not_found|t|t");
    }
    // What the server keeps of everything else.
    expect(
      sql(`SELECT (SELECT count(*) FROM app.audit_entry a WHERE to_jsonb(a)::text LIKE '%${id}%'),
  (SELECT count(*) FROM app.search_entry WHERE object_id IN ('${id}', '${message}')),
  (SELECT count(*) FROM app.notification n WHERE to_jsonb(n)::text LIKE '%${id}%')`),
    ).toBe("0|0|0");
  });

  it("neither opens the direct ones of its person nor those of others to an agent", async () => {
    const agent = agentOf("member");
    const direct = await openChatConversation(
      actor("member"),
      ws.own,
      ids.friend,
    );
    if (direct.status !== "opened") throw new Error(direct.status);
    await written(actor("member"), direct.conversation.id, "Unter uns");
    expect(await channelFor(agent.actor, direct.conversation.id)).toBeNull();
    expect(await write(agent.actor, direct.conversation.id)).toEqual(NOT_FOUND);
    expect(await mentionable(actor("member"), direct.conversation.id)).toEqual(
      [],
    );
    // Its own one with the person is no way to that of a sibling.
    const sibling = agentOf("member");
    expect(
      await openAgentConversation(agent.actor, ws.own, sibling.id),
    ).toEqual(NOT_FOUND);
  });

  it("is there for a token that covers the workspace, as long as it is valid", async () => {
    const agent = agentOf("member");
    const me = actor("member");
    const id = await opened(me, agent.id);
    await written(me, id);
    const reachable = async () => (await channelFor(me, id))!.agent!.reachable;
    for (const [set, back] of [
      ["chat_level = 'none'", "chat_level = 'read'"],
      [
        `workspace_ids = '{}', project_ids = '{${team.project}}'`,
        `workspace_ids = '{${ws.own}}', project_ids = '{}'`,
      ],
      ["expires_at = now()", "expires_at = NULL"],
    ] as const) {
      const from = position();
      change(agent, set);
      expect(await channelFor(agent.actor, id), set).toBeNull();
      expect(await reachable(), set).toBe(false);
      expect(await heard(me, from, id), set).toEqual([
        "upsert chat_channel_member",
      ]);
      // It is written to all the same, and finds that later.
      expect(await write(me, id)).toMatchObject({ status: "created" });
      change(agent, back);
      expect(await channelFor(agent.actor, id), back).not.toBeNull();
      expect(await reachable(), back).toBe(true);
    }
    // By now it only reads.
    expect(await write(agent.actor, id)).toEqual(READ_ONLY);
    expect(await openAgentConversation(agent.actor, ws.own, agent.id)).toEqual(
      NOT_FOUND,
    );
    const from = position();
    change(agent, "revoked_at = now()");
    expect(await channelFor(agent.actor, id)).toBeNull();
    expect(await reachable()).toBe(false);
    expect(await heard(me, from, id)).toEqual(["upsert chat_channel_member"]);
    expect(await write(me, id)).toMatchObject({ status: "created" });
  });

  it("stays to read once the agent is deleted", async () => {
    const agent = agentOf("member");
    const me = actor("member");
    const id = await opened(me, agent.id);
    await written(me, id, "Frage");
    await written(agent.actor, id, "Antwort");
    const name = `Neu ${agent.id.slice(0, 8)}`;
    expect(await changeAgent(as("member"), agent.id, { name })).toMatchObject({
      status: "changed",
    });
    expect(await channelFor(me, id)).toMatchObject({ name });
    const from = position();
    expect(await deleteAgent(as("member"), agent.id)).toEqual({
      status: "deleted",
    });
    expect(await heard(me, from, id)).toEqual(["upsert chat_channel_member"]);
    expect(await channelFor(me, id)).toMatchObject({
      ...{ name, canWrite: false, unread: 1 },
      agent: { id: agent.id, deleted: true, reachable: false },
    });
    expect(
      (await listChatMessages(me, ws.own, id, PAGE))!.items.map(
        ({ body }) => body,
      ),
    ).toEqual(["Antwort", "Frage"]);
    expect(await write(me, id)).toEqual(READ_ONLY);
    expect(await opened(me, agent.id)).toBe(id);
    expect(await writable("member")).not.toContain(agent.id);
    expect(await write(agent.actor, id)).toEqual(NOT_FOUND);
  });
});

describe("an agent of somebody else", () => {
  it("is found, opened and mentioned by nobody, like one that is not there", async () => {
    const agent = agentOf("colleague");
    const channel = await channelOf("member", "open", ids.colleague);
    // It reads there, which its own person sees.
    expect(await mentionable(actor("colleague"), channel)).toContain(agent.id);
    for (const n of ["member", "owner", "guest"] as const) {
      for (const id of [agent.id, randomUUID(), "x"]) {
        expect(await openAgentConversation(actor(n), ws.own, id), n).toEqual(
          NOT_FOUND,
        );
      }
      expect(await writable(n), n).not.toContain(agent.id);
    }
    expect(await mentionable(actor("member"), channel)).not.toContain(agent.id);
    const message = await written(
      actor("member"),
      channel,
      `${mention(agent)} [@Nichts](qatlas-one:agent/${randomUUID()})`,
    );
    expect(message).toMatchObject({ mentionedAgents: [], thread: null });
    expect(
      sql(
        `SELECT count(*) FROM app.chat_thread_agent WHERE agent_id = '${agent.id}'`,
      ),
    ).toBe("0");

    const paths = [agent.id, randomUUID()].map((id) =>
      call(
        agentOf("member"),
        "PUT",
        `/workspaces/${ws.own}/chat-agents/${id}/conversation`,
      ),
    );
    const [known, none] = await Promise.all(
      paths.map(async (answer) => {
        const response = await answer;
        return [response.status, await response.text()];
      }),
    );
    expect(known).toEqual(none);
    expect(known![0]).toBe(404);
  });
});

describe("an agent of the workspace", () => {
  it("writes to whoever looks after it over MCP, without naming a channel", async () => {
    const agent = await workspaceAgent();
    const { good } = mcpClient({ own: agent });
    await good("own", "write_chat_message", {
      ...{ workspace: ws.own, text: "Guten Morgen" },
      idempotencyKey: randomUUID(),
    });
    const channel = sql(
      `SELECT channel_id FROM app.chat_with_agent WHERE agent_id = '${agent.id}'`,
    );
    const read = await listChatMessages(
      actor("colleague"),
      ws.own,
      channel,
      PAGE,
    );
    expect(read!.items).toMatchObject([{ body: "Guten Morgen" }]);
  });

  it("is written to by every member, and begins only with whoever looks after it", async () => {
    const agent = await workspaceAgent();
    expect(
      await findWritableChatAgents(actor("member"), ws.own, {
        ...{ text: agent.name, limit: 5 },
      }),
    ).toEqual([
      {
        ...{ id: agent.id, name: agent.name },
        ...{ workspaceAgent: true, reachable: true, runningUntil: null },
      },
    ]);
    const mine = await opened(actor("member"), agent.id);
    const other = await opened(actor("admin"), agent.id);
    expect(other).not.toBe(mine);
    await written(actor("member"), mine);
    expect(await channelFor(actor("admin"), mine)).toBeNull();
    // The one who created its token does not read in person either.
    expect(await channelFor(actor("owner"), mine)).toBeNull();
    // One that nobody has written in yet, it does not know.
    expect(await write(agent.actor, other)).toEqual(NOT_FOUND);
    expect(await written(agent.actor, mine)).toMatchObject({
      author: { account: { id: agent.account, workspaceAgent: true } },
    });

    const own = await opened(agent.actor, agent.id);
    await written(agent.actor, own, "Guten Tag");
    expect(await channelFor(actor("colleague"), own)).toMatchObject({
      ...{ name: agent.name, unread: 1 },
      agent: { id: agent.id, workspaceAgent: true, reachable: true },
    });
    admin(
      `UPDATE app.agent SET responsible_id = NULL WHERE id = '${agent.id}';`,
    );
    expect(await openAgentConversation(agent.actor, ws.own, agent.id)).toEqual(
      NOT_FOUND,
    );
    expect(await write(agent.actor, own)).toMatchObject({ status: "created" });
  });

  it("is there for a guest only with a place or a channel in common", async () => {
    const agent = await workspaceAgent();
    const guest = actor("guest");
    // Its own one it always reaches.
    const own = sql(
      `SELECT id FROM app.agent WHERE user_id = '${ids.guest}' AND deleted_at IS NULL`,
    );
    expect(await writable("guest")).toEqual([own]);
    expect(await openAgentConversation(guest, ws.own, agent.id)).toEqual(
      NOT_FOUND,
    );
    const enter = (account: string) =>
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${team.project}', '${ws.own}', 'project', '${account}', ${role("project_viewer")});`;
    const leave = (account: string) =>
      `DELETE FROM app.place_member WHERE place_id = '${team.project}' AND user_id = '${account}';`;
    admin(enter(ids.guest));
    expect(await writable("guest")).toEqual([own]);
    admin(enter(agent.account));
    expect((await writable("guest")).sort()).toEqual([agent.id, own].sort());
    const id = await opened(guest, agent.id);
    await written(guest, id);
    expect(await write(agent.actor, id)).toMatchObject({ status: "created" });
    const from = position();
    admin(leave(agent.account));
    expect(await heard(guest, from, id)).toEqual([
      "upsert chat_channel_member",
    ]);
    // Both go on reading.
    for (const who of [guest, agent.actor]) {
      expect(await channelFor(who, id)).toMatchObject({ canWrite: false });
      expect(await write(who, id)).toEqual(READ_ONLY);
    }
    expect(await opened(guest, agent.id)).toBe(id);
    admin(leave(ids.guest));

    await channelOf("member", "private", ids.guest, agent.account);
    expect(await write(guest, id)).toMatchObject({ status: "created" });
    await written(guest, await opened(guest, own));
  });

  it("leaves the conversation to read when it is deleted, and the person when it leaves", async () => {
    const agent = await workspaceAgent();
    const friend = actor("friend");
    const id = await opened(friend, agent.id);
    await written(friend, id);
    const from = position();
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`,
    );
    expect(await channelFor(friend, id)).toBeNull();
    expect(await channelFor(agent.actor, id)).toMatchObject({
      ...{ canWrite: false, person: { id: ids.friend } },
    });
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids.friend}', ${role("member")});`,
    );
    expect(await heard(friend, from, id)).toContain(
      "upsert chat_channel_member",
    );
    expect(await write(friend, id)).toMatchObject({ status: "created" });

    expect(await deleteWorkspaceAgent(as("owner"), ws.own, agent.id)).toEqual({
      status: "deleted",
    });
    expect(await channelFor(friend, id)).toMatchObject({
      ...{ name: agent.name, canWrite: false },
      agent: { deleted: true, reachable: false },
    });
    expect(await write(friend, id)).toEqual(READ_ONLY);
    await purgeChatChannels(() => false);
    expect(await channelFor(friend, id)).not.toBeNull();
  });
});

describe("a deleted account", () => {
  it("takes the conversations along that no agent reads any more", async () => {
    const id = randomUUID();
    const agent = randomUUID();
    passing.push(id);
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${id}', 'Erika', '${id}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${id}', ${role("member")});
INSERT INTO app.agent (id, user_id, name) VALUES ('${agent}', '${id}', 'Bote');`);
    const her: Actor = { accountId: id };
    const mine = await opened(her, agent);
    await written(her, mine);
    const helper = await workspaceAgent();
    const shared = await opened(her, helper.id);
    await written(her, shared);
    expect(
      acting(
        actor("instance"),
        `SELECT app.delete_account('${id}') ->> 'status'; COMMIT;`,
      ),
    ).toContain("deleted");
    const left = () =>
      sql(
        `SELECT count(*) FROM app.chat_channel WHERE id IN ('${mine}', '${shared}')`,
      );
    await purgeChatChannels(() => false);
    expect(left()).toBe("1");
    expect(await channelFor(helper.actor, shared)).toMatchObject({
      ...{
        canWrite: false,
        person: { name: "Gelöschtes Konto", deleted: true },
      },
    });
    await deleteWorkspaceAgent(as("owner"), ws.own, helper.id);
    await purgeChatChannels(() => false);
    expect(left()).toBe("0");
  });
});

describe("an agent that is mentioned", () => {
  it("is one that reads the channel at that moment, by the same rule", async () => {
    const me = actor("member");
    const channels = {
      open: await channelOf("member", "open"),
      closed: await channelOf("member", "private"),
      hidden: await channelOf("colleague", "private"),
      place: "",
    };
    const place = { kind: "project", id: team.project } as const;
    const switched = await switchPlaceChat(me, place, true);
    if (switched.status !== "switched") throw new Error(switched.status);
    channels.place = switched.chat.channel!.id;
    const helper = await workspaceAgent();
    await inviteToChatChannel(me, ws.own, channels.open, helper.account);
    await inviteToChatChannel(me, ws.own, channels.closed, helper.account);
    const ended = agentOf("member");
    change(ended, "revoked_at = now()");
    const agents = [
      agentOf("member"),
      agentOf("member", "read"),
      agentOf("member", "none"),
      agentOf("member", "write", { workspaces: [], places: [team.project] }),
      agentOf("member", "write", { workspaces: [ws.other] }),
      ended,
      helper,
    ];
    const seen: string[] = [];
    for (const [name, channel] of Object.entries(channels)) {
      const offered = await mentionable(me, channel);
      const readsIt = (await channelFor(me, channel)) !== null;
      for (const [n, agent] of agents.entries()) {
        const reads = (await channelFor(agent.actor, channel)) !== null;
        expect(offered.includes(agent.id), `${n} ${name}`).toBe(
          reads && readsIt,
        );
        if (reads) seen.push(`${n} ${name}`);
      }
    }
    // The one of the workspace not in the private one, where whoever created its token is not.
    expect(seen).toEqual([
      ...["0 open", "1 open", "6 open", "0 closed", "1 closed"],
      ...["0 place", "1 place", "3 place"],
    ]);
  });

  it("is told to every reader by its present name, and takes part in the thread", async () => {
    const agent = agentOf("member");
    const [me, colleague] = [actor("member"), actor("colleague")];
    const channel = await channelOf("member", "open", ids.colleague);
    const { id, mentionedAgents } = await written(
      me,
      channel,
      `${mention(agent)} schau \`${mention(agentOf("member"))}\``,
    );
    expect(mentionedAgents).toEqual([
      { id: agent.id, tokenName: agent.name, runningUntil: null },
    ]);
    const name = `Neu ${agent.id.slice(0, 8)}`;
    await changeAgent(as("member"), agent.id, { name });
    const message = () => getChatMessage(colleague, ws.own, channel, id);
    expect(await message()).toMatchObject({
      mentionedAgents: [{ id: agent.id, tokenName: name }],
    });
    const taking = () =>
      sql(
        `SELECT count(*) FROM app.chat_thread_agent WHERE thread_id = '${id}' AND agent_id = '${agent.id}'`,
      );
    expect(taking()).toBe("1");
    // Among those shown there once it has written.
    await writeChatReply(colleague, ws.own, channel, id, {
      ...{ id: randomUUID(), body: "Ich auch" },
    });
    const people = async () =>
      (await message())!.thread!.people.map((it) => it.agent?.id ?? it.id);
    expect(await people()).toEqual([ids.member, ids.colleague]);
    await writeChatReply(agent.actor, ws.own, channel, id, {
      ...{ id: randomUUID(), body: "Da" },
    });
    expect(await people()).toHaveLength(3);
    expect(await people()).toContain(agent.id);

    // Edited away, and gone with the text.
    const edit = (version: number, body: string) =>
      changeChatMessage(me, ws.own, channel, id, { version, body });
    expect(await edit(1, "Nichts")).toMatchObject({
      message: { mentionedAgents: [] },
    });
    expect(await edit(2, mention(agent))).toMatchObject({
      message: { mentionedAgents: [{ id: agent.id }] },
    });
    await deleteAgent(as("member"), agent.id);
    expect(await message()).toMatchObject({
      mentionedAgents: [{ id: agent.id, tokenName: name }],
    });
    await deleteChatMessage(me, ws.own, channel, id, 3);
    expect(await message()).toMatchObject({ mentionedAgents: [] });
    expect(
      sql(
        `SELECT count(*) FROM app.chat_mentioned_agent WHERE message_id = '${id}'`,
      ),
    ).toBe("0");
  });

  it("can be so by another agent of its person or by one of the workspace", async () => {
    const [one, two] = [agentOf("member"), agentOf("member")];
    const helper = await workspaceAgent();
    const channel = await channelOf("member", "open", helper.account);
    const all = `${mention(one)} ${mention(two)} ${mention(helper)} [@Du](qatlas-one:account/${ids.member})`;
    const by = async (who: Actor) => {
      const { mentionedAgents, mentions } = await written(who, channel, all);
      return [
        mentionedAgents.map(({ id }) => id).sort(),
        mentions.map(({ id }) => id),
      ];
    };
    // Never itself.
    expect(await by(one.actor)).toEqual([
      [two.id, helper.id].sort(),
      [ids.member],
    ]);
    expect(await by(helper.actor)).toEqual([[], [ids.member]]);
    // The database asks as each agent, and is itself again afterwards.
    expect(
      acting(
        one.actor,
        `SELECT count(*) FROM app.mentionable_agents_in_chat('${channel}', '{${one.id},${two.id},${helper.id}}');
SELECT app.acting_account() = '${one.actor.accountId}', app.acting_token() = '${one.actor.tokenId}';`,
      ),
    ).toBe("2\nt|t");
    for (const internal of [
      `app.agent_reads_chat('${helper.id}', '${ws.own}')`,
      `app.agent_chat_pairs('${ws.own}', NULL, NULL)`,
      `app.agent_runs_until('${helper.id}', '${ws.own}')`,
      `app.put_in_chat_inbox('${randomUUID()}', '{}')`,
      `app.only_agents_lately('${channel}', NULL, NULL)`,
    ]) {
      expect(acting(one.actor, `SELECT ${internal};`)).toContain(
        "permission denied",
      );
    }
  });
});

describe("the search and the export", () => {
  const find = async (who: Actor, word: string) =>
    (
      await search(who, {
        ...{ text: word, limit: 20, after: null, counts: false },
        filter: { kind: ["message"] },
      })
    ).items.filter((item) => item.kind === "message");

  it("find what an agent wrote under its own name, and for a token what it reads itself", async () => {
    const agent = agentOf("member");
    const [me, colleague] = [actor("member"), actor("colleague")];
    const word = `fund${randomUUID().slice(0, 8)}`;
    const own = await opened(me, agent.id);
    const channel = await channelOf("member", "private");
    const direct = await openChatConversation(me, ws.own, ids.colleague);
    if (direct.status !== "opened") throw new Error(direct.status);
    const asked = await written(me, own, `${mention(agent)} ${word}`);
    const answered = await written(agent.actor, own, `Ja, ${word}`);
    const inChannel = await written(me, channel, word);
    const secret = await written(me, direct.conversation.id, word);

    const mine = await find(me, word);
    expect(mine.map(({ id }) => id)).toEqual(
      [asked, answered, inChannel, secret].map(({ id }) => id).reverse(),
    );
    expect(mine.find(({ id }) => id === answered.id)).toMatchObject({
      person: {
        ...{ type: "agent", tokenName: agent.name },
        account: { id: ids.member },
      },
    });
    // The name alone, not where the mention leads.
    expect(JSON.stringify(mine)).not.toContain("qatlas-one:agent");
    expect((await find(agent.actor, word)).map(({ id }) => id)).toEqual(
      [asked, answered, inChannel].map(({ id }) => id).reverse(),
    );
    expect((await find(colleague, word)).map(({ id }) => id)).toEqual([
      secret.id,
    ]);
    expect(await find(agentOf("member", "none").actor, word)).toEqual([]);

    const exported = await listChatsForExport(me, ws.own, "own");
    expect(exported.find(({ id }) => id === own)).toMatchObject({
      ...{ kind: "agent", name: agent.name, person: null },
      agent: { id: agent.id, name: agent.name },
    });
    const { items } = await listChatMessagesForExport(
      me,
      own,
      { limit: 10, after: null },
      "own",
    );
    expect(items.map(({ message }) => message.author)).toMatchObject([
      { id: ids.member },
      { id: ids.member, agent: { id: agent.id, tokenName: agent.name } },
    ]);
    expect(items[0]!.message.author).not.toHaveProperty("agent");
    expect(await listChatsForExport(agent.actor, ws.own, "own")).toEqual([]);
    expect(await listChatsForExport(agent.actor, ws.own)).toEqual([]);
  });
});

describe("over the API with a token", () => {
  it("an agent opens the conversation with its person and writes there", async () => {
    const agent = agentOf("member");
    const at = `/workspaces/${ws.own}`;
    const path = `${at}/chat-agents/${agent.id}/conversation`;
    const { agent: self } = await ok<{ agent: { id: string } }>(
      call(agent, "GET", "/me"),
    );
    expect(self.id).toBe(agent.id);
    const conversation = await ok(call(agent, "PUT", path));
    expect(conversation).toMatchObject({
      ...{ kind: "agent", name: "Konto member", agent: null },
      person: { id: ids.member },
      ...{ canWrite: true, readPosition: null, unread: null },
    });
    await ok(
      call(agent, "POST", `${at}/chat-channels/${conversation.id}/messages`, {
        ...{ id: randomUUID(), body: "Hallo" },
      }),
      201,
    );
    expect(await channelFor(actor("member"), conversation.id)).toMatchObject({
      unread: 1,
    });
    const reading = agentOf("member", "read");
    expect(
      await status(
        call(reading, "PUT", `${at}/chat-agents/${reading.id}/conversation`),
      ),
    ).toBe(403);
    // What only a person asks.
    for (const list of [
      `${at}/chat-agents`,
      `${at}/chat-channels/${conversation.id}/mentionable-agents`,
    ]) {
      expect(await status(call(agent, "GET", list)), list).toBe(403);
    }
  });
});
