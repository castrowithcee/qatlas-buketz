import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeAgent, deleteAgent } from "@/lib/agents";
import { createWorkspaceAgent } from "@/lib/agents/workspace";
import {
  changeAgentToken,
  createAgentToken,
} from "@/lib/agents/workspace-tokens";
import type { Actor } from "@/lib/auth/actor";
import {
  changeChatManager,
  changeChatMessage,
  createChatChannel,
  deleteChatMessage,
  findChatChannelCandidates,
  getChatChannel,
  getChatMessage,
  getChatThread,
  getPlaceChat,
  hideChatChannel,
  inviteToChatChannel,
  leaveChatChannel,
  listChatBacklinks,
  listChatChannelMembers,
  listChatChannels,
  listChatHeads,
  listChatMessageChanges,
  listChatMessages,
  listChatReactions,
  listChatReplies,
  listChatReplyChanges,
  openChatConversation,
  readChatChannel,
  readChatLinkTargets,
  removeFromChatChannel,
  setChatNotify,
  setChatReaction,
  switchPlaceChat,
  writeChatMessage,
  writeChatReply,
  type ChatChannelKind,
  type ChatMessage,
  type ChatReactionCursor,
} from "@/lib/chat";
import { changeApiToken, createApiToken } from "@/lib/tokens";
import type { ChatLevel, TokenLevel } from "@/lib/tokens/levels";
import { createApiTokenValue } from "@/lib/tokens/token";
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
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, psqlSession } from "./stack";

// What an agent reads and writes in the chat: by the level of its token alone, under its own name, never in what is
// between two people, and without a trace in what its person keeps for itself. The operations run against the runtime
// role through psql-db.ts, a token over the API as well.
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
/** That of the task of the team. */
const LINK = `/workspaces/${ws.own}/projekte/${team.project}/aufgaben/${team.task}`;
const project = { kind: "project", id: team.project } as const;
const teamspace = { kind: "teamspace", id: team.teamspace } as const;

type Token = { id: string; token: string; agent: string; actor: Actor };
/** Of a person, written as the database takes it. Its agent is called like it. */
function tokenOf(
  who: Name,
  chat: ChatLevel | null,
  {
    level = "manage",
    workspaces = [ws.own],
    places = [],
  }: { level?: TokenLevel; workspaces?: string[]; places?: string[] } = {},
): Token {
  const value = createApiTokenValue();
  const id = randomUUID();
  const isReading = level === "none" || level === "read";
  admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, projects_level, knowledge_level,
    bases_level, workspace_ids, project_ids${chat ? ", chat_level" : ""})
  VALUES ('${id}', '${ids[who]}', 'Bote ${id.slice(0, 8)}', '${value.hash}', '${value.displayPrefix}', ${isReading},
    '${level}', '${level}', '${level}', '{${workspaces.join(",")}}', '{${places.join(",")}}'${chat ? `, '${chat}'` : ""});`);
  return {
    ...{ id, token: value.token },
    agent: sql(`SELECT agent_id FROM app.api_token WHERE id = '${id}'`),
    // As the routes of the chat do for a write.
    actor: { accountId: ids[who], tokenId: id, writesChat: true },
  };
}

/** As its person does it. */
const change = ({ id, actor: { accountId } }: Token, set: string) =>
  admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true);
UPDATE app.api_token SET ${set} WHERE id = '${id}';
COMMIT;`);

async function channelOf(
  n: Name,
  kind: ChatChannelKind,
  ...others: Name[]
): Promise<string> {
  const made = await createChatChannel(actor(n), ws.own, {
    name: `Runde ${randomUUID().slice(0, 8)}`,
    kind,
  });
  if (made.status !== "created") throw new Error(made.status);
  for (const other of others) {
    expect(
      await inviteToChatChannel(actor(n), ws.own, made.channel.id, ids[other]),
    ).toEqual({ status: "invited" });
  }
  return made.channel.id;
}
const write = (
  who: Actor,
  channel: string,
  body = "Hallo",
  id: string = randomUUID(),
) => writeChatMessage(who, ws.own, channel, { id, body });
async function written(
  who: Actor,
  channel: string,
  body?: string,
): Promise<ChatMessage> {
  const result = await write(who, channel, body);
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}
const unread = async (n: Name, channel: string) =>
  (await getChatChannel(actor(n), ws.own, channel))!.unread;
const listed = async (who: Actor, workspace = ws.own) =>
  (await listChatChannels(who, workspace, LIST))?.items.map(({ id }) => id);

/** One transaction of the runtime role, rolled back at the end. */
const acting = ({ accountId, tokenId = "" }: Actor, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${statements}
ROLLBACK;`,
  );

/** That to the actor the channel, with this message in it, is as good as none, whichever way it asks. */
async function expectNothing(who: Actor, channel: string, message: string) {
  for (const at of [channel, randomUUID()]) {
    for (const answer of [
      getChatChannel(who, ws.own, at),
      listChatChannelMembers(who, ws.own, at, LIST),
      listChatMessages(who, ws.own, at, PAGE),
      getChatMessage(who, ws.own, at, message),
      listChatReplies(who, ws.own, at, message, PAGE),
      getChatThread(who, ws.own, at, message),
      listChatReactions(who, ws.own, at, message, LIST),
    ]) {
      expect(await answer).toBeNull();
    }
    const change = { version: 1, body: "x" };
    for (const answer of [
      listChatMessageChanges(who, ws.own, at, LIST),
      listChatReplyChanges(who, ws.own, at, message, LIST),
      write(who, at),
      // Its own message under the id of one it must not know.
      write(who, at, "x", message),
      writeChatReply(who, ws.own, at, message, { id: randomUUID(), body: "x" }),
      changeChatMessage(who, ws.own, at, message, change),
      deleteChatMessage(who, ws.own, at, message, 1),
      setChatReaction(who, ws.own, at, message, { emoji: "👍", reacted: true }),
    ]) {
      expect(await answer).toEqual(NOT_FOUND);
    }
  }
  expect((await listed(who)) ?? []).not.toContain(channel);
  // Nor when the database is asked directly.
  const of = `WHERE channel_id = '${channel}'`;
  expect(
    acting(
      who,
      `SELECT (SELECT count(*) FROM app.chat_channel WHERE id = '${channel}'), (SELECT count(*) FROM app.chat_message ${of}),
  (SELECT count(*) FROM app.chat_head ${of}), (SELECT count(*) FROM app.chat_thread ${of}),
  (SELECT count(*) FROM app.chat_thread_member ${of}), (SELECT count(*) FROM app.chat_thread_agent ${of}),
  (SELECT count(*) FROM app.chat_reaction ${of}), (SELECT count(*) FROM app.chat_message_link ${of}),
  (SELECT count(*) FROM app.chat_message_mention ${of}), (SELECT count(*) FROM app.chat_channel_member ${of}),
  (SELECT count(*) FROM app.chat_direct_member ${of}), (SELECT count(*) FROM app.own_chat_channel ${of}),
  app.hold_chat_channel('${channel}');`,
    ),
  ).toBe("0|0|0|0|0|0|0|0|0|0|0|0|not_found");
  for (const statement of [
    `app.write_chat_message('${randomUUID()}', '${channel}', 'x')`,
    `app.write_chat_reply('${randomUUID()}', '${message}', 'x')`,
    `app.change_chat_message('${message}', NULL)`,
    `app.set_chat_reaction('${message}', '👍', true)`,
    `app.set_chat_links('${message}', '{}', '{}', '{}', '{}')`,
  ]) {
    expect(acting(who, `SELECT ${statement};`), statement).toContain("may not");
  }
}

beforeAll(() => {
  // Links in a text are read against it.
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  const people = `('${ids.owner}', '${ids.admin}')`;
  admin(`UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN ${people};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN ${people};`);
  // Afterwards, because the second factor ends those before.
  openSessions();
  for (const place of [team.project, team.teamspace]) {
    setRole("member", "project_manager", place);
  }
});
afterAll(tearDown);

describe("a token without a level for the chat", () => {
  it("is every one that nobody gave a level, whatever else it may do", async () => {
    const input = {
      ...{ name: "Laptop", allWorkspaces: true },
      ...{ workspaceIds: [], projectIds: [], teamspaceIds: [], baseIds: [] },
    };
    const manage = {
      projects: "manage",
      knowledge: "manage",
      bases: "manage",
    } as const;
    for (const access of [
      { readOnly: false },
      { readOnly: true },
      { levels: manage },
    ]) {
      const made = await createApiToken(as("member"), { ...input, ...access });
      if (made.status !== "created") throw new Error(made.status);
      expect(made.summary.chat).toBe("none");
    }
    // Those from before, too.
    expect(
      sql(
        `SELECT DISTINCT chat_level FROM app.api_token WHERE user_id IN ('${ids.member}', '${ids.owner}')`,
      ),
    ).toBe("none");
  });

  it("finds nothing there", async () => {
    const channel = await channelOf("member", "open");
    const message = await written(
      actor("member"),
      channel,
      `Siehe [x](${LINK})`,
    );
    await switchPlaceChat(actor("member"), project, true);
    const old: Actor = {
      accountId: ids.member,
      tokenId: sql(
        `SELECT id FROM app.api_token WHERE token_hash = '${tokens.member.hash}'`,
      ),
    };
    for (const who of [old, tokenOf("member", null).actor]) {
      await expectNothing(who, channel, message.id);
      expect(await listChatChannels(who, ws.own, LIST)).toBeNull();
      expect(await getPlaceChat(who, project)).toBeNull();
      expect(await listChatBacklinks(who, "task", team.task, LIST)).toBeNull();
      expect(await readChatLinkTargets(who, ws.own, [])).toBeNull();
    }
    const at = `/workspaces/${ws.own}/chat-channels`;
    for (const [method, path, body] of [
      ["GET", at],
      ["GET", `${at}/${channel}/messages`],
      ["POST", `${at}/${channel}/messages`, { id: randomUUID(), body: "x" }],
      ["GET", `/projects/${team.project}/chat-channel`],
      ["GET", `/tasks/${team.task}/chat-messages`],
    ] as [string, string, object?][]) {
      const { error } = await ok<{ error: { code: string } }>(
        call("member", method, path, body),
        403,
      );
      expect(error.code).toBe("token_not_allowed");
    }
  });
});

describe("a token with the level read", () => {
  it("reads what its account does, and writes nothing", async () => {
    const it = tokenOf("member", "read");
    const open = await channelOf("colleague", "open");
    const secret = await channelOf("colleague", "private", "member");
    const hidden = await channelOf("colleague", "private");
    const first = await written(actor("colleague"), secret, "Vertraulich");
    const other = await written(actor("colleague"), hidden, "Geheim");

    const found = await listed(it.actor);
    expect(found).toEqual(expect.arrayContaining([open, secret]));
    await expectNothing(it.actor, hidden, other.id);
    const page = await listChatMessages(it.actor, ws.own, secret, PAGE);
    expect(page!.items).toEqual([first]);

    // What its person keeps for itself is not told.
    expect(await getChatChannel(it.actor, ws.own, secret)).toMatchObject({
      ...{ joined: true, canWrite: false, canManage: false, hidden: false },
      ...{ readPosition: null, unread: null, lastPosition: 1 },
      ...{ notify: null, counts: false },
    });
    expect(await unread("member", secret)).toBe(1);

    const refused = { status: "read_only" };
    expect(await write(it.actor, secret)).toEqual(refused);
    const reaction = { emoji: "👍", reacted: true };
    expect(
      await setChatReaction(it.actor, ws.own, secret, first.id, reaction),
    ).toEqual(refused);
    const at = `/workspaces/${ws.own}/chat-channels/${secret}`;
    for (const [method, path, body] of [
      ["POST", "/messages", { id: randomUUID(), body: "x" }],
      ["PUT", `/messages/${first.id}/reactions`, reaction],
      ["PATCH", `/messages/${first.id}`, { version: 1, body: "x" }],
    ] as const) {
      const { error } = await ok<{ error: { code: string } }>(
        call(it, method, `${at}${path}`, body),
        403,
      );
      expect(error.code).toBe("token_read_only");
    }
    expect(await ok(call(it, "GET", `${at}/messages`))).toMatchObject({
      data: [{ id: first.id, body: "Vertraulich" }],
    });
  });

  it("changes nothing of a channel and nothing of its person", async () => {
    const it = tokenOf("member", "write");
    const channel = await channelOf("member", "open", "colleague");
    await written(actor("colleague"), channel);
    expect(await readChatChannel(it.actor, ws.own, channel, 1)).toEqual(
      NOT_FOUND,
    );
    expect(await hideChatChannel(it.actor, ws.own, channel, true)).toEqual(
      NOT_FOUND,
    );
    expect(await setChatNotify(it.actor, ws.own, channel, "muted")).toEqual(
      NOT_FOUND,
    );
    acting(
      it.actor,
      `SELECT app.read_chat_channel('${channel}', 1), app.set_chat_notify_level('${channel}', 'muted'); COMMIT;`,
    );
    expect(await unread("member", channel)).toBe(1);
    expect(
      await getChatChannel(actor("member"), ws.own, channel),
    ).toMatchObject({ notify: "mentions", counts: true });
    // Nor when the database is asked directly.
    expect(
      acting(
        it.actor,
        `SELECT app.manages_chat_channel('${channel}'), app.may_add_chat_member('${channel}', '${ids.friend}', true),
  (SELECT count(*) FROM app.invitable_chat_agents('${channel}'));
DELETE FROM app.chat_channel_member WHERE channel_id = '${channel}' RETURNING 'gone';
UPDATE app.chat_channel SET name = 'x' WHERE id = '${channel}' RETURNING 'changed';`,
      ),
    ).toBe("f|f|0");
    const at = `/workspaces/${ws.own}/chat-channels`;
    for (const [method, path, body] of [
      ["POST", at, { name: "x", kind: "open" }],
      ["PATCH", `${at}/${channel}`, { version: 1, name: "x" }],
      ["DELETE", `${at}/${channel}`],
      ["POST", `${at}/${channel}/leave`],
      ["POST", `${at}/${channel}/members`, { accountId: ids.friend }],
      ["GET", `${at}/${channel}/candidates?search=Konto`],
      ["GET", `${at}/${channel}/mentionable`],
      ["PUT", `${at}/${channel}/read`, { position: 1 }],
      ["PUT", `${at}/${channel}/hidden`, { hidden: true }],
      ["GET", `/workspaces/${ws.own}/chat-conversations`],
      ["GET", `/workspaces/${ws.own}/chat-threads`],
      ["PUT", `/projects/${team.project}/chat-channel`, { enabled: false }],
    ] as [string, string, object?][]) {
      const { error } = await ok<{ error: { code: string } }>(
        call(it, method, path, body),
        403,
      );
      expect(error.code, `${method} ${path}`).toBe("token_not_allowed");
    }
  });
});

describe("a token with the level write", () => {
  it("writes in the chat although it changes nothing else, and leaves no text elsewhere", async () => {
    const it = tokenOf("member", "write", { level: "none" });
    const channel = await channelOf("member", "open");
    const at = `/workspaces/${ws.own}/chat-channels/${channel}/messages`;
    const text = `Vom Agent ${randomUUID()}`;
    const id = randomUUID();
    const made = await ok(call(it, "POST", at, { id, body: text }), 201);
    expect(made.author).toEqual({
      type: "agent",
      tokenName: `Bote ${it.id.slice(0, 8)}`,
      account: { id: ids.member, name: "Konto member" },
      agent: {
        ...{ id: it.agent, deleted: false },
        // This call was one of its own.
        runningUntil: expect.any(String),
        responsible: { id: ids.member, name: "Konto member" },
      },
    });
    await ok(call(it, "POST", at, { id, body: text }));
    await ok(
      call(it, "PUT", `${at}/${id}/reactions`, { emoji: "👍", reacted: true }),
    );
    await ok(
      call(it, "POST", `${at}/${id}/replies`, { id: randomUUID(), body: text }),
      201,
    );
    await ok(
      call(it, "PATCH", `${at}/${id}`, { version: 1, body: `${text} neu` }),
    );
    expect(
      sql(
        `SELECT count(*) FROM app.idempotency_key WHERE token_id = '${it.id}' AND response_body LIKE '%${text}%'`,
      ),
    ).toBe("0");
    await ok(call(it, "DELETE", `${at}/${id}`, undefined, { "If-Match": "2" }));
    expect(
      await getChatMessage(actor("member"), ws.own, channel, id),
    ).toMatchObject({ body: null });

    for (const [method, path, body] of [
      ["POST", `/projects/${team.project}/tasks`, { title: "x" }],
      ["POST", `/workspaces/${ws.own}/chat-channels/${channel}/leave`],
    ] as [string, string, object?][]) {
      const { error } = await ok<{ error: { code: string } }>(
        call(it, method, path, body),
        403,
      );
      expect(error.code).toBe("token_read_only");
    }
    expect(await status(call(it, "GET", `/tasks/${team.task}`))).toBe(404);
  });

  it("needs to be in the channel like everybody else", async () => {
    const it = tokenOf("member", "write");
    const channel = await channelOf("colleague", "open");
    expect(await write(it.actor, channel)).toEqual({ status: "not_joined" });
  });

  it("lacks the right to delete with the switch off", async () => {
    const it = tokenOf("member", "write");
    change(it, "can_delete = false");
    const channel = await channelOf("member", "open");
    const { id } = await written(it.actor, channel);
    const path = `/workspaces/${ws.own}/chat-channels/${channel}/messages/${id}`;
    const { error } = await ok<{ error: { code: string } }>(
      call(it, "DELETE", path, undefined, { "If-Match": "1" }),
      403,
    );
    expect(error.code).toBe("token_right_missing");
    expect(
      acting(it.actor, `SELECT app.change_chat_message('${id}', NULL);`),
    ).toContain("ERROR");
  });
});

describe("a person and its agent", () => {
  it("are two authors, and what the agent wrote is news to the person", async () => {
    const it = tokenOf("member", "write");
    // Not one that the member manages.
    const channel = await channelOf("colleague", "open", "member");
    const own = await written(actor("member"), channel, "Von mir");
    const agents = await written(it.actor, channel, "Vom Agent");
    expect(own.author).toEqual({
      ...{ type: "account", tokenName: null },
      account: { id: ids.member, name: "Konto member" },
    });
    expect(await unread("member", channel)).toBe(1);
    expect(await unread("colleague", channel)).toBe(2);

    const edit = (who: Actor, { id }: ChatMessage) =>
      changeChatMessage(who, ws.own, channel, id, { version: 1, body: "x" });
    const forbidden = { status: "forbidden" };
    expect(await edit(actor("member"), agents)).toEqual(forbidden);
    expect(await edit(it.actor, own)).toEqual(forbidden);
    expect(
      await deleteChatMessage(it.actor, ws.own, channel, own.id, 1),
    ).toEqual(forbidden);
    // Another agent of the same person neither.
    const second = tokenOf("member", "write");
    expect(await edit(second.actor, agents)).toEqual(forbidden);
    expect(
      await deleteChatMessage(second.actor, ws.own, channel, agents.id, 1),
    ).toEqual(forbidden);
    // Nor when the database is asked directly.
    for (const [who, { id }, body] of [
      [actor("member"), agents, "'x'"],
      [it.actor, own, "'x'"],
      [it.actor, own, "NULL"],
      [second.actor, agents, "NULL"],
    ] as const) {
      expect(
        acting(who, `SELECT app.change_chat_message('${id}', ${body});`),
      ).toContain("may not change");
    }

    // An id is of the one who wrote under it.
    const taken = { status: "id_taken" };
    expect(await write(it.actor, channel, "x", own.id)).toEqual(taken);
    expect(await write(actor("member"), channel, "x", agents.id)).toEqual(
      taken,
    );
    expect(await write(it.actor, channel, "x", agents.id)).toMatchObject({
      status: "existing",
    });

    expect(
      await deleteChatMessage(actor("member"), ws.own, channel, agents.id, 1),
    ).toMatchObject({ status: "deleted", message: { body: null } });
  });

  it("react apart from each other, and each takes back its own", async () => {
    const it = tokenOf("member", "write");
    const channel = await channelOf("member", "open");
    const { id } = await written(actor("member"), channel);
    const react = (who: Actor, reacted: boolean) =>
      setChatReaction(who, ws.own, channel, id, { emoji: "👍", reacted });
    await react(actor("member"), true);
    await react(it.actor, true);
    const person = { id: ids.member, name: "Konto member" };
    const agent = {
      ...person,
      agent: { id: it.agent, tokenName: `Bote ${it.id.slice(0, 8)}` },
    };
    expect(await react(it.actor, true)).toMatchObject({
      message: {
        reactions: [{ count: 2, reacted: true, people: [person, agent] }],
      },
    });
    const page = (after: ChatReactionCursor | null) =>
      listChatReactions(actor("member"), ws.own, channel, id, {
        ...{ limit: 1, after },
      });
    const first = await page(null);
    expect(first!.items).toEqual([{ ...person, emoji: "👍" }]);
    const second = await page(first!.next);
    expect(second).toEqual({ items: [{ ...agent, emoji: "👍" }], next: null });

    expect(await react(actor("member"), false)).toMatchObject({
      message: { reactions: [{ count: 1, reacted: false, people: [agent] }] },
    });
    expect(await react(it.actor, false)).toMatchObject({
      message: { reactions: [] },
    });
  });

  it("take part in threads apart from each other", async () => {
    const it = tokenOf("member", "write");
    const channel = await channelOf("member", "open", "colleague");
    const { id } = await written(actor("colleague"), channel, "Frage");
    const reply = { id: randomUUID(), body: "Antwort" };
    expect(
      await writeChatReply(it.actor, ws.own, channel, id, reply),
    ).toMatchObject({ status: "created" });
    const thread = (who: Actor) => getChatThread(who, ws.own, channel, id);
    // The person has neither read it nor begun to take part.
    expect(await thread(actor("member"))).toMatchObject({
      ...{ readPosition: null, unread: null, counts: false },
      message: {
        thread: {
          replies: 1,
          people: [
            { id: ids.colleague },
            { id: ids.member, agent: { id: it.agent } },
          ],
        },
      },
    });
    expect(await thread(actor("colleague"))).toMatchObject({ unread: 1 });
    expect(await thread(it.actor)).toMatchObject({ readPosition: null });

    // Whom the agent mentions does, also its own person.
    const asked = await written(
      it.actor,
      channel,
      `[@Du](qatlas-one:account/${ids.member}) bitte`,
    );
    expect(asked.mentions).toEqual([{ id: ids.member, name: "Konto member" }]);
    expect(
      await getChatThread(actor("member"), ws.own, channel, asked.id),
    ).toMatchObject({ readPosition: 0 });
  });

  it("are told apart by the present name of the agent, also once it is deleted", async () => {
    const it = tokenOf("member", "write");
    const channel = await channelOf("member", "open");
    const { id } = await written(it.actor, channel);
    const author = async () =>
      (await getChatMessage(actor("member"), ws.own, channel, id))!.author;
    const name = `Neu ${it.id.slice(0, 8)}`;
    expect(await changeAgent(as("member"), it.agent, { name })).toMatchObject({
      status: "changed",
    });
    expect(await author()).toMatchObject({ type: "agent", tokenName: name });
    expect(await deleteAgent(as("member"), it.agent)).toEqual({
      status: "deleted",
    });
    expect(await author()).toMatchObject({
      ...{ type: "agent", tokenName: name },
      agent: { id: it.agent, deleted: true },
    });
    expect(await write(it.actor, channel)).toEqual(NOT_FOUND);
  });
});

describe("a direct conversation of the person", () => {
  it("does not exist for its agent, whichever way it asks", async () => {
    const it = tokenOf("member", "write");
    const opened = await openChatConversation(
      actor("member"),
      ws.own,
      ids.colleague,
    );
    if (opened.status !== "opened") throw new Error(opened.status);
    const { id } = opened.conversation;
    const secret = `Unter uns ${randomUUID()}`;
    const first = await written(actor("member"), id, `${secret} [x](${LINK})`);
    await written(actor("colleague"), id, secret);
    await expectNothing(it.actor, id, first.id);
    expect(await openChatConversation(it.actor, ws.own, ids.colleague)).toEqual(
      NOT_FOUND,
    );
    expect(await listChatHeads(it.actor, ws.own)).toEqual([]);
    const named = await listChatBacklinks(it.actor, "task", team.task, LIST);
    expect(named!.items.map((item) => item.id)).not.toContain(first.id);
    expect(
      (await listChatBacklinks(actor("member"), "task", team.task, LIST))!
        .items,
    ).toContainEqual(expect.objectContaining({ id: first.id }));

    const own = `/workspaces/${ws.own}`;
    const known = `${own}/chat-channels/${id}`;
    const none = `${own}/chat-channels/${randomUUID()}`;
    for (const path of ["", "/messages", "/messages/changes", "/members"]) {
      const [real, made] = await Promise.all(
        [known, none].map(async (at) => {
          const answer = await call(it, "GET", `${at}${path}`);
          return [answer.status, await answer.text()];
        }),
      );
      expect(real).toEqual(made);
      expect(real![0]).toBe(404);
    }
    for (const path of [
      `${own}/chat-channels?limit=100`,
      `${own}/changes?limit=100`,
      `/tasks/${team.task}/chat-messages`,
      `/search?q=${encodeURIComponent(secret)}`,
    ]) {
      const text = await (await call(it, "GET", path)).text();
      expect(text.replaceAll(secret, ""), path).not.toContain(id);
      expect(text, path).not.toContain(first.id);
    }
  });
});

describe("the restriction of a token", () => {
  it("leaves the channel of a place out that it does not reach or whose area is closed to it", async () => {
    for (const place of [project, teamspace]) {
      await switchPlaceChat(actor("member"), place, true);
    }
    const chat = async (
      who: Actor,
      place = project as typeof project | typeof teamspace,
    ) => (await getPlaceChat(who, place))?.channel?.id;
    const id = (await chat(actor("member")))!;
    const beside = (await chat(actor("member"), teamspace))!;
    const message = await written(actor("member"), id, "Im Projekt");
    const wiki = await written(actor("member"), beside, "Im Handbuch");

    const single = { workspaces: [], places: [team.project] };
    const its = tokenOf("member", "write", { ...single, level: "read" });
    expect(await chat(its.actor)).toBe(id);
    expect(await listed(its.actor)).toEqual([id]);
    await expectNothing(its.actor, beside, wiki.id);
    // Nor any other channel of the workspace.
    const open = await channelOf("member", "open");
    await expectNothing(
      its.actor,
      open,
      (await written(actor("member"), open)).id,
    );
    expect(await write(its.actor, id)).toMatchObject({ status: "created" });

    const elsewhere = { workspaces: [], places: [team.teamspace] };
    await expectNothing(
      tokenOf("member", "write", elsewhere).actor,
      id,
      message.id,
    );
    const closed = tokenOf("member", "write", { level: "none" });
    await expectNothing(closed.actor, id, message.id);
    expect(await chat(closed.actor)).toBeUndefined();
    // Whoever may not comment in the place writes no more with a token.
    const viewer = tokenOf("admin", "write");
    expect(await write(viewer.actor, id)).toEqual({ status: "read_only" });
  });

  it("leaves out every other workspace of its account", async () => {
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.friend}', ${role("member")});`,
    );
    const channel = await channelOf("friend", "open");
    const { id } = await written(actor("friend"), channel);
    const it = tokenOf("friend", "write", { workspaces: [ws.other] });
    expect(await listed(it.actor, ws.other)).toHaveLength(1);
    expect(await listChatChannels(it.actor, ws.own, LIST)).toBeNull();
    await expectNothing(it.actor, channel, id);
  });

  it("ends with the token, and with the level", async () => {
    const channel = await channelOf("member", "open");
    const { id } = await written(actor("member"), channel);
    for (const end of [
      "revoked_at = now()",
      "expires_at = now()",
      "chat_level = 'none'",
    ]) {
      const it = tokenOf("member", "write");
      expect(await write(it.actor, channel)).toMatchObject({
        status: "created",
      });
      change(it, end);
      await expectNothing(it.actor, channel, id);
      expect(
        await status(
          call(it, "GET", `/workspaces/${ws.own}/chat-channels/${channel}`),
        ),
      ).toBe(end.startsWith("chat") ? 403 : 401);
    }
  });
});

describe("the level of a token", () => {
  it("is raised only when the person confirms it, and told in the audit log", async () => {
    const input = {
      ...{ name: "Laptop", allWorkspaces: false, workspaceIds: [ws.own] },
      ...{ projectIds: [], teamspaceIds: [], baseIds: [] },
      levels: { projects: "read", knowledge: "none", bases: "none" } as const,
    };
    const made = await createApiToken(as("member"), input);
    if (made.status !== "created") throw new Error(made.status);
    const { id, version } = made.summary;
    const raise = (confirmed: string[]) =>
      changeApiToken(as("member"), id, {
        ...{ ...input, version, confirmed },
        chat: "write",
      });
    expect(await raise([])).toEqual({
      status: "needs_confirmation",
      gains: [{ kind: "chat", from: "none", to: "write" }],
    });
    expect(await raise(["chat:write"])).toMatchObject({
      status: "changed",
      summary: { chat: "write", readOnly: true, version: version + 1 },
    });
    expect(
      sql(`SELECT string_agg(COALESCE(i.before->>'chat', '-') || ' ' || COALESCE(i.after->>'chat', '-'), ',' ORDER BY e.id)
             FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
            WHERE e.workspace_id = '${ws.own}' AND e.action = 'tokens' AND i.object_id = '${id}'`),
    ).toBe("- -,- write");
    // A token changes none, not even its own.
    expect(
      acting(
        { accountId: ids.member, tokenId: id },
        `UPDATE app.api_token SET chat_level = 'read' WHERE id = '${id}' RETURNING 'lowered';`,
      ),
    ).not.toContain("lowered");
  });
});

describe("an agent of the workspace", () => {
  async function agentOf(creator: Name, chat: ChatLevel = "write") {
    const made = await createWorkspaceAgent(as("owner"), ws.own, {
      name: `Martina ${randomUUID().slice(0, 8)}`,
      responsibleId: ids.colleague,
    });
    if (made.status !== "created") throw new Error(made.status);
    const token = await createAgentToken(as(creator), ws.own, made.id, {
      ...{ name: "Server", placeIds: null, chat },
      levels: { projects: "none", knowledge: "none", bases: "none" },
    });
    if (token.status !== "created") throw new Error(token.status);
    const [account, name] = sql(
      `SELECT user_id, name FROM app.agent WHERE id = '${made.id}'`,
    ).split("|") as [string, string];
    return {
      ...{ id: made.id, account, name, token: token.token },
      ...{ tokenId: token.summary.id, version: token.summary.version },
      actor: {
        ...{ accountId: account, tokenId: token.summary.id },
        writesChat: true,
      } as Actor,
    };
  }
  const invite = (n: Name, channel: string, account: string) =>
    inviteToChatChannel(actor(n), ws.own, channel, account);

  it("is invited like a person, writes as itself and manages nothing", async () => {
    const it = await agentOf("owner");
    const channel = await channelOf("member", "open");
    const before = await written(actor("member"), channel);
    // It is in no channel by itself, and reads none that it is not in.
    expect(await listed(it.actor)).toEqual([]);
    await expectNothing(it.actor, channel, before.id);

    const candidates = await findChatChannelCandidates(
      actor("member"),
      ws.own,
      channel,
      { search: it.name, limit: 5 },
    );
    expect(candidates).toEqual({
      status: "ok",
      candidates: [
        { id: it.account, name: it.name, external: false, agent: true },
      ],
    });
    expect(await invite("member", channel, it.account)).toEqual({
      status: "invited",
    });
    expect(await invite("member", channel, it.account)).toEqual({
      status: "already_member",
    });
    const responsible = { id: ids.colleague, name: "Konto colleague" };
    const members = await listChatChannelMembers(
      actor("member"),
      ws.own,
      channel,
      LIST,
    );
    expect(members!.items).toContainEqual({
      ...{ userId: it.account, name: it.name, external: false, manages: false },
      agent: { id: it.id, deleted: false, runningUntil: null, responsible },
    });

    const message = await written(it.actor, channel, "Guten Morgen");
    expect(message.author).toEqual({
      ...{ type: "agent", tokenName: it.name },
      account: { id: it.account, name: it.name, workspaceAgent: true },
      agent: { id: it.id, deleted: false, runningUntil: null, responsible },
    });
    expect(await unread("member", channel)).toBe(1);
    expect(
      await changeChatManager(
        actor("member"),
        ws.own,
        channel,
        it.account,
        true,
      ),
    ).toEqual({ status: "agent" });
    expect(
      psqlSession(
        "postgres",
        `UPDATE app.chat_channel_member SET manages = true WHERE user_id = '${it.account}';`,
      ),
    ).toContain("an agent is no person");
    expect(
      await removeFromChatChannel(actor("member"), ws.own, channel, it.account),
    ).toEqual({ status: "ended" });
    await expectNothing(it.actor, channel, message.id);
  });

  it("reads a private channel only while whoever created its token is in it", async () => {
    const it = await agentOf("owner");
    const channel = await channelOf("member", "private");
    const { id } = await written(actor("member"), channel, "Vertraulich");
    await invite("member", channel, it.account);
    await expectNothing(it.actor, channel, id);
    await invite("member", channel, ids.owner);
    expect(await write(it.actor, channel)).toMatchObject({ status: "created" });
    await leaveChatChannel(actor("owner"), ws.own, channel);
    await expectNothing(it.actor, channel, id);
  });

  it("neither inherits a private channel nor keeps it going", async () => {
    const it = await agentOf("owner");
    const channel = await channelOf("member", "private", "colleague");
    await invite("member", channel, it.account);
    await leaveChatChannel(actor("member"), ws.own, channel);
    expect(
      sql(
        `SELECT user_id FROM app.chat_channel_member WHERE channel_id = '${channel}' AND manages`,
      ),
    ).toBe(ids.colleague);
    await leaveChatChannel(actor("colleague"), ws.own, channel);
    expect(
      sql(
        `SELECT deleted_at IS NOT NULL, last_member_id FROM app.chat_channel WHERE id = '${channel}'`,
      ),
    ).toBe(`t|${ids.colleague}`);
  });

  it("is in the general channel only when invited, and leaves it again", async () => {
    const it = await agentOf("owner");
    const general = sql(
      `SELECT id FROM app.chat_channel WHERE workspace_id = '${ws.own}' AND is_general`,
    );
    const isIn = () =>
      sql(
        `SELECT count(*) FROM app.chat_channel_member WHERE channel_id = '${general}' AND user_id = '${it.account}'`,
      );
    expect(isIn()).toBe("0");
    const staying = { status: "general" };
    expect(await invite("member", general, ids.guest)).toEqual(staying);
    expect(await invite("member", general, it.account)).toEqual({
      status: "invited",
    });
    expect(await write(it.actor, general)).toMatchObject({ status: "created" });
    const remove = (account: string) =>
      removeFromChatChannel(actor("owner"), ws.own, general, account);
    expect(await remove(ids.member)).toEqual(staying);
    expect(await remove(it.account)).toEqual({ status: "ended" });
    expect(isIn()).toBe("0");
  });

  it("gets more of the chat only as long as whoever created its token is in the workspace", async () => {
    const it = await agentOf("admin", "read");
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.admin}';`,
    );
    const change = (chat: ChatLevel, confirmed: string[] = []) =>
      changeAgentToken(as("owner"), ws.own, it.id, it.tokenId, {
        ...{ name: "Server", placeIds: null, chat, confirmed },
        levels: { projects: "none", knowledge: "none", bases: "none" },
        version: Number(
          sql(`SELECT version FROM app.api_token WHERE id = '${it.tokenId}'`),
        ),
      });
    expect(await change("write", ["chat:write"])).toEqual({
      status: "beyond_rights",
    });
    expect(await change("read")).toMatchObject({ status: "changed" });
  });
});
