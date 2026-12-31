import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeChatChannel,
  changeChatManager,
  changeChatMessage,
  deleteChatChannel,
  deleteChatMessage,
  findChatChannelCandidates,
  getChatChannel,
  getChatMessage,
  getChatThread,
  hideChatChannel,
  inviteToChatChannel,
  joinChatChannel,
  leaveChatChannel,
  listChatBacklinks,
  listChatChannelMembers,
  listChatChannels,
  listChatConversations,
  listChatHeads,
  listChatMessageChanges,
  listChatMessages,
  listChatNews,
  listChatReactions,
  listChatReadStates,
  listChatReplies,
  listChatThreads,
  listRecentChatPeople,
  listTrashedChatChannels,
  openChatConversation,
  purgeChatChannels,
  readChatChannel,
  removeFromChatChannel,
  restoreChatChannel,
  setChatReaction,
  writeChatMessage,
  writeChatReply,
} from "@/lib/chat";
import { taskPath } from "@/lib/auth/routes";
import { withActingAccount } from "@/lib/db";
import { listChanges } from "@/lib/sync";
import { createTask } from "@/lib/tasks";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  databaseSession,
  isWaiting,
  psql,
  psqlSession,
} from "./stack";

// Direct conversations: who can open, read and write in one, and that nobody else learns of it.
// Operations run against the runtime role through psql-db.ts, accounts and places are made with SQL.
// Everybody a test needs in a state of its own is made there. The open stream is covered in
// chat-stream.test.ts, the API in chat-direct-api.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "owner",
  "admin",
  "instance", // instance admin without membership
  "outsider", // owner of the other workspace
  "anna",
  "ben",
  "cara",
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const token = { id: randomUUID(), ...createApiTokenValue() };
/** Accounts of a single test. */
const passing: string[] = [];

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
/** An account by its id. */
const by = (accountId: string): Actor => ({ accountId });
const as = (n: Name): Actor => by(ids[n]);
const agent: Actor = { accountId: ids.anna, tokenId: token.id };

/** Statements of the runtime role for the actor, in one transaction. */
const acting = (
  { accountId, tokenId = "" }: Actor,
  statements: string,
  end = "ROLLBACK",
) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${statements}
${end};`,
  );

const join = (account: string, key = "member") =>
  admin(
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${account}', ${role(key)});`,
  );
const leave = (account: string) =>
  admin(
    `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${account}';`,
  );
const become = (account: string, key: string) =>
  admin(
    `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${account}';`,
  );
/** Somebody new in the workspace. */
function someone(name = "Erika", key = "member"): string {
  const id = randomUUID();
  passing.push(id);
  admin(
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${id}', '${name}', '${id}@qatlas-one.test', true);`,
  );
  join(id, key);
  return id;
}
/** As the instance admin does it. */
const account = (action: string, id: string) =>
  acting(
    as("instance"),
    `SELECT app.${action}_account('${id}') ->> 'status';`,
    "COMMIT",
  );
/** A project with these people in it. */
function project(...members: string[]): string {
  const id = randomUUID();
  admin(
    `INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'Umzug');`,
  );
  for (const member of members) enter(id, member);
  return id;
}
const enter = (place: string, member: string) =>
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place}', '${ws.own}', 'project', '${member}', ${role("project_viewer")});`);

const open = (who: Actor, person: string) =>
  openChatConversation(who, ws.own, person);
async function opened(who: string, person: string) {
  const result = await open(by(who), person);
  if (result.status !== "opened") throw new Error(result.status);
  return result.conversation;
}
const write = (
  who: Actor,
  channel: string,
  body = "Hallo",
  id: string = randomUUID(),
) => writeChatMessage(who, ws.own, channel, { id, body });
async function written(who: string, channel: string, body?: string) {
  const result = await write(by(who), channel, body);
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}
/** A conversation in which the first one has written. */
async function begun(who: string, person: string) {
  const { id } = await opened(who, person);
  const message = await written(who, id);
  return { id, message: message.id };
}
const channelOf = (who: string, channel: string) =>
  getChatChannel(by(who), ws.own, channel);
async function texts(who: Actor, channel: string) {
  const page = await listChatMessages(who, ws.own, channel, {
    limit: 100,
    before: null,
  });
  return page && page.items.map(({ body }) => body);
}
async function listed(who: Actor, workspace = ws.own) {
  const page = await listChatConversations(who, workspace, {
    limit: 100,
    after: null,
  });
  return page && page.items.map(({ id }) => id);
}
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
/** Whom the account can write to and find for that. */
const reach = (who: Actor, among = "") =>
  acting(
    who,
    `SELECT string_agg(p.id::text, ' ' ORDER BY p.id) FROM app.direct_chat_people('${ws.own}'${among}) p (id);`,
  )
    .split(" ")
    .filter(Boolean);

const NOT_FOUND = { status: "not_found" };
const FORBIDDEN = { status: "forbidden" };
const READ_ONLY = { status: "read_only" };

beforeAll(() => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-chatdirect-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'ChatDirect 1 ${run}'), ('${ws.other}', 'ChatDirect 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    member(ws.own, "admin", "admin"),
    ...(["anna", "ben", "cara"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "owner"),
    member(ws.other, "anna", "member"),
    member(ws.other, "ben", "member"),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${token.id}', '${ids.anna}', 'chat ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() => {
  vi.unstubAllEnvs();
  admin(`DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list([...Object.values(ids), ...passing])});`);
});

describe("a direct conversation", () => {
  it("is one for each pair and workspace, however many open and write at once", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    const found = await Promise.all(
      [
        [erika, otto],
        [otto, erika],
        [erika, otto],
        [otto, erika],
      ].map(([who, person]) => opened(who!, person!)),
    );
    const { id } = found[0]!;
    expect(new Set(found.map((it) => it.id))).toEqual(new Set([id]));
    // Two first messages.
    await Promise.all([written(erika, id, "A"), written(otto, id, "B")]);
    expect((await texts(by(erika), id))!.sort()).toEqual(["A", "B"]);
    expect(await listed(by(erika))).toEqual([id]);
    expect(await listed(by(otto))).toEqual([id]);
    expect((await opened(otto, erika)).id).toBe(id);
    expect(
      sql(
        `SELECT count(DISTINCT channel_id), count(*) FROM app.chat_direct_member WHERE user_id IN ('${erika}', '${otto}')`,
      ),
    ).toBe("1|2");

    const here = await begun(ids.anna, ids.ben);
    const there = await openChatConversation(as("ben"), ws.other, ids.anna);
    expect(there).toMatchObject({ status: "opened" });
    expect(there).not.toMatchObject({ conversation: { id: here.id } });
    expect(await getChatChannel(as("anna"), ws.other, here.id)).toBeNull();
  });

  it("names the other person and belongs to nobody", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    expect(await opened(erika, otto)).toEqual({
      id: expect.any(String),
      workspaceId: ws.own,
      kind: "direct",
      general: false,
      name: "Otto",
      description: "",
      archived: false,
      place: null,
      person: { id: otto, name: "Otto", deleted: false },
      agent: null,
      guests: null,
      joined: true,
      canWrite: true,
      canManage: false,
      hidden: false,
      memberCount: null,
      lastPosition: 0,
      readPosition: 0,
      unread: 0,
      notify: "all",
      counts: true,
      version: 1,
      lastMessageAt: null,
    });
    const { id } = await begun(erika, otto);
    expect(await channelOf(otto, id)).toMatchObject({
      name: "Erika",
      person: { id: erika, name: "Erika", deleted: false },
      unread: 1,
    });
    expect((await opened(otto, erika)).lastMessageAt).toEqual(
      expect.any(String),
    );
  });

  it("does not show to the other one before the first message", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    const from = position();
    const { id } = await opened(erika, otto);
    expect(await channelOf(erika, id)).toMatchObject({ canWrite: true });
    expect(await heard(by(erika), from, id)).toEqual([
      "access_gained chat_channel",
    ]);
    // Nor is it in the list of whoever opened it.
    expect(await listed(by(erika))).toEqual([]);

    const nothing = async () => {
      expect(await channelOf(otto, id)).toBeNull();
      expect(await texts(by(otto), id)).toBeNull();
      expect(await write(by(otto), id)).toEqual(NOT_FOUND);
      expect(await hideChatChannel(by(otto), ws.own, id, true)).toEqual(
        NOT_FOUND,
      );
      expect(await listed(by(otto))).toEqual([]);
      expect(await heard(by(otto), from, id)).toEqual([]);
      expect(
        (await listChatHeads(by(otto), ws.own)).map((it) => it.channelId),
      ).not.toContain(id);
      expect(
        acting(
          by(otto),
          `SELECT (SELECT count(*) FROM app.chat_channel WHERE id = '${id}'), (SELECT count(*) FROM app.chat_direct_member);`,
        ),
      ).toBe("0|0");
    };
    await nothing();
    // Something that changes who can write there tells only who knows of it.
    leave(erika);
    await nothing();
    join(erika);
    await nothing();

    // Opening it answers like a new one, and does not tell the first.
    const before = position();
    const mine = await opened(otto, erika);
    expect(mine).toEqual({
      ...(await opened(otto, ids.anna)),
      id,
      name: "Erika",
      person: { id: erika, name: "Erika", deleted: false },
    });
    expect(await heard(by(erika), before, id)).toEqual([]);

    // With the first message everybody else learns of it.
    const third = someone("Dritte");
    const other = await opened(erika, third);
    const then = position();
    await written(erika, other.id);
    expect(await heard(by(third), then, other.id)).toEqual([
      "access_gained chat_channel",
    ]);
    expect(await heard(by(erika), then, other.id)).toEqual([]);
    expect(
      await listChatNews(
        by(third),
        ws.own,
        [{ channelId: other.id, after: null }],
        10,
      ),
    ).toMatchObject([{ messages: [{ body: "Hallo" }] }]);
    // Only the first one tells the workspace anything.
    const last = position();
    await written(third, other.id);
    expect(position()).toBe(last);
  });

  it("exists for nobody else, whatever they may do", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    const from = position();
    const { id, message } = await begun(erika, otto);
    const reply = randomUUID();
    await writeChatReply(by(otto), ws.own, id, message, {
      id: reply,
      body: "Geheim",
    });
    await setChatReaction(by(otto), ws.own, id, message, {
      emoji: "👍",
      reacted: true,
    });
    const { items: channels } = (await listChatChannels(as("cara"), ws.own, {
      limit: 1,
      after: null,
    }))!;
    const general = channels[0]!.id;
    const guest = someone("Gast", "guest");
    const ofErika: Actor = { accountId: erika, tokenId: token.id };
    const all = { limit: 100, after: null };
    for (const [n, who] of Object.entries({
      ...Object.fromEntries(
        (["owner", "admin", "instance", "outsider", "cara"] as const).map(
          (n) => [n, as(n)],
        ),
      ),
      guest: by(guest),
      agent,
      ofErika,
    })) {
      for (const answer of [
        getChatChannel(who, ws.own, id),
        listChatMessages(who, ws.own, id, { limit: 10, before: null }),
        getChatMessage(who, ws.own, id, message),
        listChatReplies(who, ws.own, id, message, { limit: 10, before: null }),
        getChatThread(who, ws.own, id, message),
        listChatReactions(who, ws.own, id, message, all),
        listChatChannelMembers(who, ws.own, id, all),
      ]) {
        expect(await answer, n).toBeNull();
      }
      const change = { version: 1, body: "x" };
      // Exactly as for one that does not exist.
      for (const at of [id, randomUUID()]) {
        for (const answer of [
          write(who, at),
          // Its own message under the id of a foreign one.
          write(who, at, "x", message),
          writeChatReply(who, ws.own, at, message, {
            id: randomUUID(),
            body: "x",
          }),
          changeChatMessage(who, ws.own, at, message, change),
          deleteChatMessage(who, ws.own, at, message, 1),
          setChatReaction(who, ws.own, at, message, {
            emoji: "👍",
            reacted: true,
          }),
          readChatChannel(who, ws.own, at, 1),
          hideChatChannel(who, ws.own, at, true),
          listChatMessageChanges(who, ws.own, at, all),
          changeChatChannel(who, ws.own, at, { version: 1, name: "x" }),
          deleteChatChannel(who, ws.own, at, 1),
          restoreChatChannel(who, ws.own, at, 1),
          joinChatChannel(who, ws.own, at),
          leaveChatChannel(who, ws.own, at),
          inviteToChatChannel(who, ws.own, at, ids.cara),
          removeFromChatChannel(who, ws.own, at, erika),
          changeChatManager(who, ws.own, at, erika, true),
          findChatChannelCandidates(who, ws.own, at, { search: "a", limit: 5 }),
        ]) {
          expect(await answer, n).toEqual(NOT_FOUND);
        }
      }
      expect((await listed(who)) ?? [], n).not.toContain(id);
      expect(
        (await listChatHeads(who, ws.own)).map((it) => it.channelId),
        n,
      ).not.toContain(id);
      expect(await listChatReadStates(who, ws.own, [id]), n).toEqual([]);
      expect(
        await listChatNews(who, ws.own, [{ channelId: id, after: 0 }], 10),
        n,
      ).toEqual([]);
      for (const page of [
        await listChatChannels(who, ws.own, all),
        await listChatChannels(who, ws.own, { ...all, hidden: true }),
        await listTrashedChatChannels(who, ws.own, all),
        await listChatThreads(who, ws.own, all),
      ]) {
        expect(JSON.stringify(page), n).not.toContain(id);
      }
      expect(await heard(who, from, id), n).toEqual([]);
      // Nor past the operations.
      expect(
        acting(
          who,
          `SELECT ${[
            `chat_channel WHERE id = '${id}'`,
            `chat_head WHERE channel_id = '${id}'`,
            `chat_message WHERE channel_id = '${id}'`,
            `chat_thread WHERE channel_id = '${id}'`,
            `chat_thread_member WHERE channel_id = '${id}'`,
            `chat_reaction WHERE channel_id = '${id}'`,
            `chat_search_entry WHERE channel_id = '${id}'`,
            `chat_direct_member WHERE channel_id = '${id}'`,
            `own_chat_channel WHERE channel_id = '${id}'`,
            `change WHERE object_id = '${id}'`,
          ]
            .map((from) => `(SELECT count(*) FROM app.${from})`)
            .join(
              ", ",
            )}, app.hold_chat_channel('${id}'), app.manages_chat_channel('${id}');`,
        ),
        n,
      ).toBe("0|0|0|0|0|0|0|0|0|0|not_found|f");
      for (const statement of [
        `SELECT app.write_chat_message(gen_random_uuid(), '${id}', 'x');`,
        `SELECT app.write_chat_reply(gen_random_uuid(), '${message}', 'x');`,
        `SELECT app.change_chat_message('${message}', NULL);`,
        `SELECT app.set_chat_reaction('${message}', '👍', true);`,
        `SELECT app.trash_chat_channel('${id}');`,
        `SELECT app.purge_chat_channel('${id}');`,
      ]) {
        expect(acting(who, statement), `${n}: ${statement}`).toContain("ERROR");
      }
    }

    // In a channel of their own a foreign message is unknown as well, and its id is as taken as any other.
    for (const at of [message, reply, randomUUID()]) {
      expect(await getChatMessage(as("cara"), ws.own, general, at)).toBeNull();
      expect(
        await writeChatReply(as("cara"), ws.own, general, at, {
          id: randomUUID(),
          body: "x",
        }),
      ).toEqual(NOT_FOUND);
      expect(
        await deleteChatMessage(as("owner"), ws.own, general, at, 1),
      ).toEqual(NOT_FOUND);
    }
    const own = await write(as("owner"), general);
    if (own.status !== "created") throw new Error(own.status);
    for (const taken of [message, own.message.id]) {
      expect(await write(as("cara"), general, "x", taken)).toEqual({
        status: "id_taken",
      });
    }

    // What the server keeps of everything else.
    expect(
      sql(`SELECT (SELECT count(*) FROM app.audit_item WHERE object_id IN ('${id}', '${message}')),
  (SELECT count(*) FROM app.audit_entry a WHERE a.workspace_id = '${ws.own}' AND to_jsonb(a)::text LIKE '%${id}%'),
  (SELECT count(*) FROM app.search_entry WHERE object_id IN ('${id}', '${message}')),
  (SELECT count(*) FROM app.notification n WHERE to_jsonb(n)::text LIKE '%${id}%' AND n.account_id NOT IN ('${erika}', '${otto}')),
  (SELECT count(*) FROM app.job j WHERE to_jsonb(j)::text LIKE '%${id}%')`),
    ).toBe("0|0|0|0|0");
  });

  it("cannot be opened with oneself, an agent or somebody who is not there", async () => {
    const locked = someone("Gesperrt");
    admin(`UPDATE app.auth_user SET locked_at = now() WHERE id = '${locked}';`);
    const deleted = someone("Gelöscht");
    expect(account("delete", deleted)).toBe("deleted");
    // An agent of the workspace, in a project with her.
    const virtual = randomUUID();
    passing.push(virtual);
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified, is_agent) VALUES ('${virtual}', 'Agent', 'agent:${virtual}', false, true);
INSERT INTO app.agent (user_id, workspace_id, name) VALUES ('${virtual}', '${ws.own}', 'Agent ${virtual}');`);
    join(virtual, "guest");
    project(ids.anna, virtual);
    for (const person of [
      ids.anna,
      locked,
      deleted,
      virtual,
      ids.outsider,
      ids.instance,
      randomUUID(),
      "nobody",
    ]) {
      expect(await open(as("anna"), person), person).toEqual(NOT_FOUND);
    }
    for (const who of [agent, as("instance"), as("outsider")]) {
      expect(await open(who, ids.ben)).toEqual(NOT_FOUND);
      expect(reach(who)).toEqual([]);
    }
    const known = reach(as("anna"));
    expect(known).toEqual(
      expect.arrayContaining([ids.ben, ids.cara, ids.owner]),
    );
    for (const id of [ids.anna, locked, deleted, virtual, ids.outsider]) {
      expect(known).not.toContain(id);
    }
    expect(
      reach(as("anna"), `, ARRAY['${ids.ben}', '${locked}']::uuid[]`),
    ).toEqual([ids.ben]);
    expect(
      sql(
        `SELECT count(*) FROM app.chat_direct_member WHERE user_id IN ('${locked}', '${deleted}', '${virtual}')`,
      ),
    ).toBe("0");
  });

  it("is never changed, joined, left or managed", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    const { id } = await begun(erika, otto);
    const who = by(erika);
    for (const attempt of [
      changeChatChannel(who, ws.own, id, { version: 1, name: "x" }),
      changeChatChannel(who, ws.own, id, { version: 1, description: "x" }),
      changeChatChannel(who, ws.own, id, { version: 1, archived: true }),
      deleteChatChannel(who, ws.own, id, 1),
      joinChatChannel(who, ws.own, id),
      leaveChatChannel(who, ws.own, id),
      inviteToChatChannel(who, ws.own, id, ids.cara),
      removeFromChatChannel(who, ws.own, id, otto),
      changeChatManager(who, ws.own, id, erika, true),
      findChatChannelCandidates(who, ws.own, id, { search: "a", limit: 5 }),
    ]) {
      expect(await attempt).toEqual({ status: "direct" });
    }
    expect(await restoreChatChannel(who, ws.own, id, 1)).toEqual(NOT_FOUND);
    expect(
      await listChatChannelMembers(who, ws.own, id, { limit: 10, after: null }),
    ).toEqual({ items: [], next: null });
    // Nor past the operations. What the policies hide changes nothing.
    for (const statement of [
      `INSERT INTO app.chat_channel (workspace_id, kind, created_by) VALUES ('${ws.own}', 'direct', '${erika}');`,
      `INSERT INTO app.chat_channel (workspace_id, kind, name, created_by) VALUES ('${ws.own}', 'direct', 'x', '${erika}');`,
      `INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES ('${id}', '${ws.own}', '${erika}', false);`,
      `INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES ('${id}', '${ws.own}', '${ids.cara}', true);`,
      `INSERT INTO app.chat_direct_member (channel_id, workspace_id, user_id, other_id) VALUES ('${id}', '${ws.own}', '${ids.cara}', '${erika}');`,
      `UPDATE app.chat_direct_member SET other_id = '${ids.cara}';`,
      `SELECT app.trash_chat_channel('${id}');`,
      `SELECT app.show_direct_chat('${id}', '${erika}');`,
    ]) {
      expect(acting(who, statement), statement).toContain("ERROR");
    }
    acting(
      who,
      `UPDATE app.chat_channel SET name = 'x', archived_at = now() WHERE id = '${id}';`,
      "COMMIT",
    );
    expect(await channelOf(otto, id)).toMatchObject({
      name: "Erika",
      archived: false,
      version: 1,
    });
    for (const change of ["archived_at = now()", "deleted_at = now()"]) {
      expect(
        psqlSession(
          "postgres",
          `UPDATE app.chat_channel SET ${change} WHERE id = '${id}';`,
        ),
      ).toContain("chat_channel_direct_check");
    }
  });

  it("has messages, threads, reactions and unread ones like every channel", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    const { id, message } = await begun(erika, otto);
    expect(await channelOf(otto, id)).toMatchObject({ unread: 1 });
    expect(await readChatChannel(by(otto), ws.own, id, 1)).toMatchObject({
      status: "read",
      channel: { readPosition: 1, unread: 0 },
    });
    // How far the other one has read, nobody can see.
    expect(
      acting(
        by(erika),
        `SELECT count(*), min(user_id::text) FROM app.chat_direct_member WHERE channel_id = '${id}';`,
      ),
    ).toBe(`1|${erika}`);

    const own = await written(otto, id, "Meins");
    expect(
      await changeChatMessage(by(otto), ws.own, id, own.id, {
        version: 1,
        body: "Anders",
      }),
    ).toMatchObject({ status: "changed" });
    // Nobody deletes what the other one wrote.
    expect(await deleteChatMessage(by(otto), ws.own, id, message, 1)).toEqual(
      FORBIDDEN,
    );
    expect(
      await changeChatMessage(by(erika), ws.own, id, own.id, {
        version: 2,
        body: "x",
      }),
    ).toEqual(FORBIDDEN);
    expect(
      await writeChatReply(by(otto), ws.own, id, message, {
        id: randomUUID(),
        body: "Antwort",
      }),
    ).toMatchObject({ status: "created" });
    expect(
      await listChatThreads(by(erika), ws.own, { limit: 10, after: null }),
    ).toMatchObject({
      unread: 1,
      items: [{ id: message, channel: { id, kind: "direct", name: "Otto" } }],
    });
    expect(
      await setChatReaction(by(otto), ws.own, id, message, {
        emoji: "👍",
        reacted: true,
      }),
    ).toMatchObject({ status: "changed" });
    expect(
      await deleteChatMessage(by(otto), ws.own, id, own.id, 2),
    ).toMatchObject({ status: "deleted" });
    expect(await texts(by(erika), id)).toEqual([null, "Hallo"]);
  });
});

describe("a task that is named in a direct conversation", () => {
  it("tells of it only to the two", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    const place = project(erika, otto, ids.cara);
    const { id } = await opened(erika, otto);
    const result = await createTask(as("owner"), place, { title: "Umzug" });
    if (result.status !== "created") throw new Error(result.status);
    const task = result.task.id;
    const { id: message } = await written(
      erika,
      id,
      `[Umzug](${taskPath(ws.own, place, task)})`,
    );
    const named = async (who: Actor) =>
      (await listChatBacklinks(who, "task", task, { limit: 10, after: null }))!
        .items;
    for (const [who, name] of [
      [erika, "Otto"],
      [otto, "Erika"],
    ] as const) {
      expect(await named(by(who))).toMatchObject([
        { id: message, channel: { id, kind: "direct", name } },
      ]);
    }
    for (const n of ["owner", "cara"] as const) {
      expect(await named(as(n)), n).toEqual([]);
    }
  });
});

describe("the list of conversations", () => {
  it("has those with messages, the latest first and page by page", async () => {
    const erika = someone();
    const [a, b, c, empty] = [
      someone("A"),
      someone("B"),
      someone("C"),
      someone("D"),
    ];
    const first = await begun(erika, a);
    const second = await begun(b, erika);
    const third = await begun(c, erika);
    await opened(erika, empty);
    await written(a, first.id);
    const all = [first.id, third.id, second.id];
    expect(await listed(by(erika))).toEqual(all);
    const paged: string[] = [];
    let after = null;
    do {
      const page: NonNullable<
        Awaited<ReturnType<typeof listChatConversations>>
      > = (await listChatConversations(by(erika), ws.own, {
        limit: 1,
        after,
      }))!;
      expect(page.unread).toBe(3);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]!.lastMessageAt).toEqual(expect.any(String));
      paged.push(page.items[0]!.id);
      after = page.next;
    } while (after);
    expect(paged).toEqual(all);
    expect(
      await listChatConversations(as("outsider"), ws.own, {
        limit: 1,
        after: null,
      }),
    ).toBeNull();
    // The channels keep to themselves.
    const channels = await listChatChannels(by(erika), ws.own, {
      limit: 100,
      after: null,
    });
    expect(channels!.items.filter(({ kind }) => kind === "direct")).toEqual([]);

    // Those chosen last, without whom it can no longer write to.
    const recent = async () =>
      (await listRecentChatPeople(by(erika), ws.own, 10)).map(({ id }) => id);
    expect(await recent()).toEqual([a, c, b]);
    await hideChatChannel(by(erika), ws.own, first.id, true);
    leave(c);
    expect(await recent()).toEqual([a, b]);
    expect(await listRecentChatPeople(by(erika), ws.own, 1)).toEqual([
      { id: a, name: "A" },
    ]);
  });

  it("leaves one out that is hidden, until the next message", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    const { id } = await begun(erika, otto);
    const hide = (hidden: boolean) =>
      hideChatChannel(by(otto), ws.own, id, hidden);
    expect(await hide(true)).toEqual({ status: "hidden" });
    expect(await listed(by(otto))).toEqual([]);
    expect(
      await listChatConversations(by(otto), ws.own, { limit: 1, after: null }),
    ).toMatchObject({ unread: 0 });
    expect(await channelOf(otto, id)).toMatchObject({ hidden: true });
    expect(await listed(by(erika))).toEqual([id]);
    expect(await channelOf(erika, id)).toMatchObject({ hidden: false });
    expect(await listChatReadStates(by(otto), ws.own, [id])).toMatchObject([
      { hidden: true },
    ]);
    await written(erika, id);
    expect(await listed(by(otto))).toEqual([id]);
    expect(await channelOf(otto, id)).toMatchObject({ hidden: false });
    await hide(true);
    expect(await hide(false)).toEqual({ status: "hidden" });
    expect(await listed(by(otto))).toEqual([id]);
    // Hidden by one that writes itself.
    await hide(true);
    await written(otto, id);
    expect(await listed(by(otto))).toEqual([id]);
  });
});

describe("a guest", () => {
  it("writes to those with whom it has a place in common, and only they to it", async () => {
    const guest = someone("Gast", "guest");
    const other = someone("Gast 2", "guest");
    const [colleague, stranger] = [someone("Kollege"), someone("Fremde")];
    const place = project(guest, colleague);
    // An owner sees every place of the team.
    expect(reach(by(guest)).sort()).toEqual([colleague, ids.owner].sort());
    expect(reach(by(stranger))).not.toContain(guest);
    expect(reach(by(colleague))).toContain(guest);
    expect(reach(as("admin"))).not.toContain(guest);
    expect(await open(by(guest), stranger)).toEqual(NOT_FOUND);
    expect(await open(by(stranger), guest)).toEqual(NOT_FOUND);
    expect(await open(by(guest), other)).toEqual(NOT_FOUND);
    const { id } = await begun(guest, colleague);
    expect(await channelOf(colleague, id)).toMatchObject({ canWrite: true });
    expect(
      acting(
        by(guest),
        `SELECT string_agg(p.id::text, ' ' ORDER BY p.id) FROM app.mentionable_in_chat('${id}') p (id);`,
      ).split(" "),
    ).toEqual([guest, colleague].sort());

    const from = position();
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${place}' AND user_id = '${colleague}';`,
    );
    for (const who of [guest, colleague]) {
      // Both still read it, and it is nothing that they have in common.
      expect(await texts(by(who), id)).toEqual(["Hallo"]);
      expect(await channelOf(who, id)).toMatchObject({ canWrite: false });
      expect(await write(by(who), id)).toEqual(READ_ONLY);
      expect(await listed(by(who))).toEqual([id]);
      expect(await heard(by(who), from, id)).toEqual([
        "upsert chat_channel_member",
      ]);
    }
    expect((await opened(colleague, guest)).id).toBe(id);
    expect(await listRecentChatPeople(by(guest), ws.own, 5)).toEqual([]);
    expect(reach(by(guest))).toEqual([ids.owner]);

    enter(place, colleague);
    expect((await write(by(colleague), id)).status).toBe("created");
    // Neither in the trash nor after becoming a member.
    admin(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${place}', '${ws.own}', 'project');`,
    );
    expect(await write(by(guest), id)).toEqual(READ_ONLY);
    const before = position();
    become(guest, "member");
    expect((await write(by(guest), id)).status).toBe("created");
    expect(await heard(by(colleague), before, id)).toEqual([
      "upsert chat_channel_member",
    ]);
    become(guest, "guest");
    expect(await write(by(colleague), id)).toEqual(READ_ONLY);
  });

  it("writes to those who are in a channel with it", async () => {
    const guest = someone("Gast", "guest");
    const [colleague, stranger] = [someone("Kollege"), someone("Fremde")];
    const channel = randomUUID();
    admin(`INSERT INTO app.chat_channel (id, workspace_id, kind, name) VALUES ('${channel}', '${ws.own}', 'open', 'Runde');
INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES
  ('${channel}', '${ws.own}', '${guest}', true), ('${channel}', '${ws.own}', '${colleague}', false);`);
    expect(reach(by(guest))).toEqual([colleague]);
    // Whoever could join has nothing in common with it yet.
    expect(await open(by(stranger), guest)).toEqual(NOT_FOUND);
    const { id } = await begun(colleague, guest);
    expect((await write(by(guest), id)).status).toBe("created");
    const from = position();
    admin(
      `DELETE FROM app.chat_channel_member WHERE channel_id = '${channel}' AND user_id = '${guest}';`,
    );
    expect(await write(by(guest), id)).toEqual(READ_ONLY);
    expect(await heard(by(colleague), from, id)).toEqual([
      "upsert chat_channel_member",
    ]);
  });
});

describe("whoever is gone", () => {
  it("leaves the other one reading, and finds everything after coming back", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    const { id, message } = await begun(erika, otto);
    await readChatChannel(by(otto), ws.own, id, 1);
    await written(erika, id, "Zwei");
    const from = position();
    leave(otto);
    expect(await channelOf(otto, id)).toBeNull();
    expect(await write(by(otto), id)).toEqual(NOT_FOUND);
    expect(await listed(by(otto))).toBeNull();
    expect(await channelOf(erika, id)).toMatchObject({
      canWrite: false,
      person: { id: otto, name: "Otto", deleted: false },
    });
    expect(await texts(by(erika), id)).toEqual(["Zwei", "Hallo"]);
    expect(await listed(by(erika))).toEqual([id]);
    expect(await heard(by(erika), from, id)).toEqual([
      "upsert chat_channel_member",
    ]);
    for (const attempt of [
      write(by(erika), id),
      writeChatReply(by(erika), ws.own, id, message, {
        id: randomUUID(),
        body: "x",
      }),
      changeChatMessage(by(erika), ws.own, id, message, {
        version: 1,
        body: "x",
      }),
      deleteChatMessage(by(erika), ws.own, id, message, 1),
      setChatReaction(by(erika), ws.own, id, message, {
        emoji: "👍",
        reacted: true,
      }),
    ]) {
      expect(await attempt).toEqual(READ_ONLY);
    }
    expect((await opened(erika, otto)).id).toBe(id);
    // Reading and hiding go on.
    expect(await hideChatChannel(by(erika), ws.own, id, true)).toEqual({
      status: "hidden",
    });

    join(otto);
    expect(await channelOf(otto, id)).toMatchObject({
      canWrite: true,
      readPosition: 1,
      unread: 1,
    });
    expect((await write(by(otto), id)).status).toBe("created");
    expect((await write(by(erika), id)).status).toBe("created");
    expect((await opened(otto, erika)).id).toBe(id);
  });

  it("cannot be written to while the account is locked, or once it is deleted", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    const { id } = await begun(otto, erika);
    let from = position();
    expect(account("lock", otto)).toBe("locked");
    expect(await write(by(erika), id)).toEqual(READ_ONLY);
    expect(await heard(by(erika), from, id)).toEqual([
      "upsert chat_channel_member",
    ]);
    from = position();
    expect(account("unlock", otto)).toBe("unlocked");
    expect((await write(by(erika), id)).status).toBe("created");
    expect(await heard(by(erika), from, id)).toEqual([
      "upsert chat_channel_member",
    ]);

    expect(account("delete", otto)).toBe("deleted");
    const gone = { id: otto, name: "Gelöschtes Konto" };
    expect(await channelOf(erika, id)).toMatchObject({
      name: gone.name,
      person: { ...gone, deleted: true },
      canWrite: false,
    });
    expect(
      await getChatMessage(
        by(erika),
        ws.own,
        id,
        sql(
          `SELECT id FROM app.chat_message WHERE channel_id = '${id}' AND position = 1`,
        ),
      ),
    ).toMatchObject({ body: "Hallo", author: { account: gone } });
    expect(await write(by(erika), id)).toEqual(READ_ONLY);
    const file = randomUUID();
    const key = randomBytes(16).toString("hex");
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, channel_id, name) VALUES ('${file}', '${ws.own}', '${id}', 'Foto.png');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, scanned_at)
  VALUES ('${file}', '${ws.own}', 1, 'Foto.png', 'image/png', 4, repeat('0', 64), '${key.slice(0, 2)}/${key.slice(2, 4)}/${key}', 'clean', now());
INSERT INTO app.chat_message_file (file_id, channel_id, message_id, place)
  SELECT '${file}', '${id}', m.id, 1 FROM app.chat_message m WHERE m.channel_id = '${id}' AND m.position = 1;
COMMIT;`);
    await purgeChatChannels(() => false);
    expect(await texts(by(erika), id)).toHaveLength(2);
    expect(sql(`SELECT count(*) FROM app.file WHERE id = '${file}'`)).toBe("1");

    // With the second account nobody is left who could ever read it.
    expect(account("delete", erika)).toBe("deleted");
    await purgeChatChannels(() => false);
    expect(
      sql(`SELECT (SELECT count(*) FROM app.chat_channel WHERE id = '${id}'), (SELECT count(*) FROM app.chat_message WHERE channel_id = '${id}'),
  (SELECT count(*) FROM app.chat_direct_member WHERE channel_id = '${id}'), (SELECT count(*) FROM app.chat_head WHERE channel_id = '${id}')`),
    ).toBe("0|0|0|0");
    expect(sql(`SELECT count(*) FROM app.file WHERE id = '${file}'`)).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM app.audit_entry a WHERE to_jsonb(a)::text LIKE '%${id}%'`,
      ),
    ).toBe("0");
  });

  it("waits for a message that is being written, and stops the one that waits", async () => {
    const [erika, otto] = [someone(), someone("Otto")];
    const { id } = await begun(erika, otto);
    let removed!: Promise<string>;
    const session = databaseSession();
    try {
      await withActingAccount(by(erika), async (client) => {
        await client.query("SELECT app.write_chat_message($1, $2, 'x')", [
          randomUUID(),
          id,
        ]);
        removed = session.run(
          `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${otto}';`,
        );
        expect(await isWaiting(otto)).toBe("1");
      });
      expect(await removed).not.toContain("ERROR");
      expect(await texts(by(erika), id)).toEqual(["x", "Hallo"]);

      join(otto);
      await session.run(
        `BEGIN; DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${otto}';`,
      );
      const late = write(by(erika), id);
      expect(await isWaiting(id)).toBe("1");
      await session.run("COMMIT;");
      expect(await late).toEqual(READ_ONLY);
    } finally {
      await session.end();
    }
  });
});
