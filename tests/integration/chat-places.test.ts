import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeChatChannel,
  changeChatManager,
  deleteChatChannel,
  deleteChatMessage,
  findChatChannelCandidates,
  getChatChannel,
  getChatThread,
  getPlaceChat,
  hideChatChannel,
  inviteToChatChannel,
  joinChatChannel,
  leaveChatChannel,
  listChatChannelMembers,
  listChatChannels,
  listChatHeads,
  listChatMessages,
  listChatReadStates,
  listChatThreads,
  readChatChannel,
  readChatThread,
  removeFromChatChannel,
  restoreChatChannel,
  setChatReaction,
  switchPlaceChat,
  writeChatMessage,
  writeChatReply,
  type ChatPlace,
} from "@/lib/chat";
import {
  changePlaceMemberRole,
  deletePlace,
  removePlaceMember,
  restorePlace,
} from "@/lib/places";
import { purgePlaces } from "@/lib/places/purge";
import { changeProject, createOwnProject } from "@/lib/projects";
import { listChanges } from "@/lib/sync";
import { changeTeamspace } from "@/lib/teamspaces";
import { createApiTokenValue } from "@/lib/tokens/token";
import { psql, psqlSession } from "./stack";

// The channels of projects and teamspaces: who reads, writes and manages them follows from the place
// alone. Operations run against the runtime role through psql-db.ts, accounts and places are made with
// SQL. Every test makes its own places. The open stream is covered in chat-stream.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, in no place
  "admin", // of the workspace, in no place
  "manager",
  "editor",
  "commenter",
  "viewer",
  "guest", // of the workspace, may comment in the places
  "grouped", // in no place itself
  "stranger", // member of the workspace, in no place
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = randomUUID();
const token = { id: randomUUID(), ...createApiTokenValue() };
const agent: Actor = { accountId: ids.manager, tokenId: token.id };

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const as = (n: Name): Actor => ({ accountId: ids[n] });

/** Statements of the runtime role for the actor, in one transaction. */
const acting = (
  { accountId, tokenId = "" }: Actor,
  statements: string,
): string =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${statements}
ROLLBACK;`,
  );

const ROLES = {
  manager: "project_manager",
  editor: "project_editor",
  commenter: "project_commenter",
  viewer: "project_viewer",
  guest: "project_commenter",
} as const;
type Member = keyof typeof ROLES;

/** A place of the team with these people in it. */
function newPlace(
  kind: ChatPlace["kind"],
  members: Member[] = ["manager", "editor", "commenter", "viewer", "guest"],
): ChatPlace {
  const id = randomUUID();
  admin(`INSERT INTO app.${kind} (id, workspace_id, name) VALUES ('${id}', '${ws}', 'Umzug ${id}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${members.map((n) => `('${id}', '${ws}', '${kind}', '${ids[n]}', ${role(ROLES[n])})`).join(",")};`);
  return { kind, id };
}
async function turn(place: ChatPlace, enabled: boolean, n: Name = "manager") {
  const result = await switchPlaceChat(as(n), place, enabled);
  if (result.status !== "switched") throw new Error(result.status);
  return result.chat;
}
/** A place with its channel. */
async function withChat(kind: ChatPlace["kind"], members?: Member[]) {
  const place = newPlace(kind, members);
  const { channel } = await turn(place, true);
  return { place, id: channel!.id };
}
const write = (who: Actor, channel: string, body = "Hallo") =>
  writeChatMessage(who, ws, channel, { id: randomUUID(), body });
async function written(n: Name, channel: string) {
  const result = await write(as(n), channel);
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}
const channelOf = (n: Name, channel: string) =>
  getChatChannel(as(n), ws, channel);
async function isListed(n: Name, channel: string, more: object = {}) {
  const page = await listChatChannels(as(n), ws, {
    limit: 1000,
    after: null,
    ...more,
  });
  return page!.items.some(({ id }) => id === channel);
}
const position = () =>
  Number(
    sql(`SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws}'`),
  );
/** What the actor hears of the channel after a position. */
async function heard(n: Name, after: number, channel: string) {
  const result = await listChanges(as(n), ws, { after, limit: 1000 });
  if (result.status !== "ok") throw new Error(result.status);
  return result.items
    .filter(({ id }) => id === channel)
    .map(({ type, kind }) => `${kind} ${type}`);
}
const versionOf = ({ kind, id }: ChatPlace) =>
  Number(sql(`SELECT version FROM app.${kind} WHERE id = '${id}'`));

const NOT_FOUND = { status: "not_found" };
const FORBIDDEN = { status: "forbidden" };
const OF_PLACE = { status: "of_place" };

beforeAll(() => {
  const member = (n: Name, key: string) =>
    `('${ws}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-chatplace-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'ChatPlaces ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .map((n) =>
      member(n, ["owner", "admin", "guest"].includes(n) ? n : "member"),
    )
    .join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${token.id}', '${ids.manager}', 'chat ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() => {
  admin(`DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});`);
});

describe.each(["project", "teamspace"] as const)(
  "the channel of a %s",
  (kind) => {
    it("is read, written in and managed as the place allows", async () => {
      const { place, id } = await withChat(kind);
      const name = `Umzug ${place.id}`;
      const { id: message } = await written("manager", id);
      for (const [n, canWrite, canManage] of [
        ["owner", true, true],
        ["manager", true, true],
        ["editor", true, false],
        ["commenter", true, false],
        ["guest", true, false],
        ["viewer", false, false],
      ] as const) {
        const channel = await channelOf(n, id);
        expect(channel, n).toMatchObject({
          name,
          kind: "place",
          place: { id: place.id, kind, name },
          guests: true,
          joined: true,
          canWrite,
          canManage,
          memberCount: null,
          archived: false,
          hidden: false,
        });
        expect(await getPlaceChat(as(n), place), n).toEqual({
          channel,
          switchedOff: null,
          canSwitch: canManage,
        });
        expect(await isListed(n, id), n).toBe(true);
        expect(
          (await listChatMessages(as(n), ws, id, { limit: 10, before: null }))!
            .items,
          n,
        ).not.toEqual([]);
        expect((await write(as(n), id)).status, n).toBe(
          canWrite ? "created" : "read_only",
        );
        expect(
          (await deleteChatMessage(as(n), ws, id, message, 9)).status,
        ).toBe(
          canManage ? "version_conflict" : canWrite ? "forbidden" : "read_only",
        );
        if (!canManage) {
          expect(await switchPlaceChat(as(n), place, false)).toEqual(FORBIDDEN);
          expect(
            await changeChatChannel(as(n), ws, id, { version: 1, name: "x" }),
          ).toEqual(FORBIDDEN);
        }
      }
      expect(
        await changeChatChannel(as("owner"), ws, id, {
          version: 1,
          name: "Neu",
        }),
      ).toMatchObject({ status: "changed", channel: { name: "Neu" } });

      // An admin manages the open channels of the workspace, but sees no place.
      for (const n of ["admin", "stranger", "grouped"] as const) {
        expect(await channelOf(n, id), n).toBeNull();
        expect(await getPlaceChat(as(n), place), n).toBeNull();
        expect(await switchPlaceChat(as(n), place, true), n).toEqual(NOT_FOUND);
        expect(await write(as(n), id), n).toEqual(NOT_FOUND);
        expect(await readChatChannel(as(n), ws, id, 1), n).toEqual(NOT_FOUND);
        expect(await hideChatChannel(as(n), ws, id, true), n).toEqual(
          NOT_FOUND,
        );
        expect(
          await listChatMessages(as(n), ws, id, { limit: 10, before: null }),
          n,
        ).toBeNull();
        expect(await isListed(n, id), n).toBe(false);
        expect(await heard(n, 0, id), n).toEqual([]);
      }
    });

    it("begins and ends with a role through a group", async () => {
      const { place, id } = await withChat(kind, ["manager"]);
      await written("manager", id);
      const group = randomUUID();
      const from = position();
      admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws}', '${group}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws}', '${ids.grouped}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id) VALUES ('${place.id}', '${ws}', '${kind}', '${group}', ${role("project_commenter")});`);
      expect(await channelOf("grouped", id)).toMatchObject({
        canWrite: true,
        canManage: false,
        guests: false,
        // Was there before.
        unread: 0,
      });
      expect(await heard("grouped", from, id)).toContain(
        "access_gained chat_channel",
      );
      expect((await write(as("grouped"), id)).status).toBe("created");

      // The role of the group counts at once, and so does leaving the group.
      const level = (key: string) =>
        admin(
          `UPDATE app.place_group SET role_id = ${role(key)} WHERE group_id = '${group}';`,
        );
      level("project_viewer");
      expect(await write(as("grouped"), id)).toEqual({ status: "read_only" });
      level("project_manager");
      expect(await channelOf("grouped", id)).toMatchObject({ canManage: true });
      const before = position();
      admin(
        `DELETE FROM app.account_group_member WHERE group_id = '${group}' AND user_id = '${ids.grouped}';`,
      );
      expect(await channelOf("grouped", id)).toBeNull();
      expect(await write(as("grouped"), id)).toEqual(NOT_FOUND);
      expect(await heard("grouped", before, id)).toEqual([
        "access_lost chat_channel",
      ]);
      // A second way holds it, own or through a group.
      admin(`INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws}', '${ids.grouped}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${place.id}', '${ws}', '${kind}', '${ids.grouped}', ${role("project_viewer")});
DELETE FROM app.account_group WHERE id = '${group}';`);
      expect(await channelOf("grouped", id)).toMatchObject({ canWrite: false });
    });

    it("only stays readable while the place is archived", async () => {
      const { place, id } = await withChat(kind);
      await written("editor", id);
      const from = position();
      const archive = (archived: boolean) =>
        kind === "teamspace"
          ? changeTeamspace(as("manager"), place.id, {
              version: versionOf(place),
              archived,
            })
          : changeProject(as("manager"), place.id, {
              version: versionOf(place),
              archived: true,
            });
      expect(await archive(true)).toMatchObject({ status: "changed" });
      expect(await heard("viewer", from, id)).toEqual(["upsert chat_channel"]);
      expect(await channelOf("manager", id)).toMatchObject({
        archived: true,
        canWrite: false,
        canManage: true,
      });
      for (const n of ["manager", "commenter", "viewer"] as const) {
        expect(await write(as(n), id), n).toEqual({ status: "archived" });
      }
      expect(await isListed("viewer", id, { archive: "active" })).toBe(false);
      expect(await isListed("viewer", id, { archive: "archived" })).toBe(true);
      const other = newPlace(kind);
      admin(
        `UPDATE app.${kind} SET archived_at = now() WHERE id = '${other.id}';`,
      );
      expect(await switchPlaceChat(as("manager"), other, true)).toEqual({
        status: "archived_place",
      });
      if (kind === "teamspace") {
        expect(await archive(false)).toMatchObject({ status: "changed" });
        expect((await write(as("commenter"), id)).status).toBe("created");
      }
    });

    it("goes into the trash with the place, comes back with it and ends with it", async () => {
      const { place, id } = await withChat(kind);
      await written("manager", id);
      await written("manager", id);
      await readChatChannel(as("viewer"), ws, id, 1);
      await hideChatChannel(as("viewer"), ws, id, true);
      const from = position();
      const remove = () =>
        deletePlace(kind, as("manager"), place.id, versionOf(place));
      expect((await remove()).status).toBe("deleted");
      for (const n of ["owner", "manager", "viewer", "guest"] as const) {
        expect(await channelOf(n, id), n).toBeNull();
        expect(await write(as(n), id), n).toEqual(NOT_FOUND);
        expect(await getPlaceChat(as(n), place), n).toBeNull();
        expect(await heard(n, from, id), n).toEqual([
          "access_lost chat_channel",
        ]);
      }
      // Only the place brings it back.
      expect(await restoreChatChannel(as("manager"), ws, id, 1)).toEqual(
        NOT_FOUND,
      );
      const back = position();
      expect(
        (await restorePlace(kind, as("manager"), place.id, versionOf(place)))
          .status,
      ).toBe("restored");
      expect(await heard("guest", back, id)).toEqual([
        "access_gained chat_channel",
      ]);
      // As it was for each of them.
      expect(await channelOf("viewer", id)).toMatchObject({
        readPosition: 1,
        unread: 1,
        hidden: true,
      });
      expect(await channelOf("guest", id)).toMatchObject({
        readPosition: 0,
        unread: 2,
        hidden: false,
      });

      expect((await remove()).status).toBe("deleted");
      admin(
        `UPDATE app.trashed_place SET deleted_at = now() - interval '900 days' WHERE place_id = '${place.id}';`,
      );
      await purgePlaces(() => false);
      expect(
        sql(`SELECT (SELECT count(*) FROM app.place WHERE id = '${place.id}'), (SELECT count(*) FROM app.chat_channel WHERE id = '${id}'),
  (SELECT count(*) FROM app.chat_message WHERE channel_id = '${id}'), (SELECT count(*) FROM app.chat_place_state WHERE channel_id = '${id}')`),
      ).toBe("0|0|0|0");
    });
  },
);

describe("the channel of a place", () => {
  it("is off at first, and off again for nobody, until it comes back as it was", async () => {
    const place = newPlace("project");
    const none = { channel: null, switchedOff: null };
    expect(await getPlaceChat(as("manager"), place)).toEqual({
      ...none,
      canSwitch: true,
    });
    // Nothing to switch off.
    expect(await turn(place, false)).toEqual({ ...none, canSwitch: true });
    const { channel } = await turn(place, true);
    const { id, name } = channel!;
    await written("commenter", id);
    await readChatChannel(as("viewer"), ws, id, 1);
    expect((await turn(place, true, "owner")).channel!.id).toBe(id);

    const from = position();
    expect(await turn(place, false)).toEqual({
      channel: null,
      switchedOff: { id, name },
      canSwitch: true,
    });
    expect(await getPlaceChat(as("viewer"), place)).toEqual({
      ...none,
      canSwitch: false,
    });
    for (const n of ["owner", "manager", "commenter", "viewer"] as const) {
      expect(await channelOf(n, id), n).toBeNull();
      expect(await isListed(n, id), n).toBe(false);
      expect(await write(as(n), id), n).toEqual(NOT_FOUND);
      expect(await heard(n, from, id), n).toEqual(["access_lost chat_channel"]);
    }
    expect(await heard("stranger", 0, id)).toEqual([]);

    const back = position();
    expect((await turn(place, true)).channel).toMatchObject({ id, name });
    expect(await heard("viewer", back, id)).toEqual(["upsert chat_channel"]);
    expect(await channelOf("viewer", id)).toMatchObject({
      lastPosition: 1,
      readPosition: 1,
    });
    // The audit log tells of the place alone.
    expect(
      sql(`SELECT count(*) FROM app.audit_item WHERE object_id = '${id}'`),
    ).toBe("0");
  });

  it("is only one, however many switch it on at once", async () => {
    const place = newPlace("teamspace");
    const chats = await Promise.all(
      (["manager", "owner", "manager", "owner"] as const).map((n) =>
        turn(place, true, n),
      ),
    );
    expect(new Set(chats.map(({ channel }) => channel!.id)).size).toBe(1);
    expect(
      sql(
        `SELECT count(*) FROM app.chat_channel WHERE place_id = '${place.id}'`,
      ),
    ).toBe("1");
  });

  it("is not there for what lies in a personal area", async () => {
    const own = await createOwnProject(as("manager"), ws, "Eigenes");
    if (own.status !== "created") throw new Error(own.status);
    const place: ChatPlace = { kind: "project", id: own.project.id };
    expect(await switchPlaceChat(as("manager"), place, true)).toEqual({
      status: "personal_place",
    });
    expect(await getPlaceChat(as("manager"), place)).toEqual({
      channel: null,
      switchedOff: null,
      canSwitch: false,
    });
    expect(await getPlaceChat(as("owner"), place)).toBeNull();
    expect(
      acting(
        as("manager"),
        `SELECT app.switch_place_chat('${place.id}', true);`,
      ),
    ).toContain("ERROR");
  });

  it("comes into the list with the first message, unless it is hidden", async () => {
    const { id } = await withChat("project");
    expect(await isListed("viewer", id)).toBe(false);
    // It is there all the same, for the place and for a stream.
    expect(await channelOf("viewer", id)).toMatchObject({ unread: 0 });
    expect(
      (await listChatHeads(as("viewer"), ws)).find((it) => it.channelId === id),
    ).toEqual({ channelId: id, seq: 0, readPosition: 0 });
    await written("editor", id);
    expect(await isListed("viewer", id)).toBe(true);
    expect(await isListed("viewer", id, { joined: true })).toBe(true);
    expect(await isListed("viewer", id, { joined: false })).toBe(false);
    expect(await channelOf("viewer", id)).toMatchObject({ unread: 1 });
    expect(await channelOf("editor", id)).toMatchObject({ unread: 0 });

    const hide = (hidden: boolean) =>
      hideChatChannel(as("viewer"), ws, id, hidden);
    expect(await hide(true)).toEqual({ status: "hidden" });
    await written("editor", id);
    expect(await isListed("viewer", id)).toBe(false);
    expect(await isListed("viewer", id, { hidden: true })).toBe(true);
    expect(await isListed("editor", id)).toBe(true);
    expect(await isListed("editor", id, { hidden: true })).toBe(false);
    expect(await readChatChannel(as("viewer"), ws, id, 1)).toMatchObject({
      status: "read",
      channel: { hidden: true, readPosition: 1, unread: 1 },
    });
    expect(await listChatReadStates(as("viewer"), ws, [id])).toEqual([
      {
        channelId: id,
        readPosition: 1,
        lastPosition: 2,
        unread: 1,
        hidden: true,
        notify: "mentions",
        counts: true,
      },
    ]);
    expect(await hide(false)).toEqual({ status: "hidden" });
    expect(await isListed("viewer", id)).toBe(true);
    // Never back.
    expect(await readChatChannel(as("viewer"), ws, id, 0)).toMatchObject({
      channel: { readPosition: 1 },
    });
  });

  it("is gone with the access to the place, and nothing is left when that comes back", async () => {
    const { place, id } = await withChat("project");
    await written("manager", id);
    await readChatChannel(as("viewer"), ws, id, 1);
    await hideChatChannel(as("viewer"), ws, id, true);
    const from = position();
    expect(
      await removePlaceMember("project", as("manager"), place.id, ids.viewer),
    ).toEqual({ status: "removed" });
    expect(await channelOf("viewer", id)).toBeNull();
    expect(await listChatReadStates(as("viewer"), ws, [id])).toEqual([]);
    expect(await readChatChannel(as("viewer"), ws, id, 1)).toEqual(NOT_FOUND);
    expect(await heard("viewer", from, id)).toEqual([
      "access_lost chat_channel",
    ]);
    expect(
      acting(
        as("viewer"),
        `SELECT app.hide_place_chat('${id}', true), app.read_chat_channel('${id}', 1) \\g /dev/null
SELECT (SELECT count(*) FROM app.chat_channel WHERE id = '${id}'), (SELECT count(*) FROM app.chat_message WHERE channel_id = '${id}'),
  (SELECT count(*) FROM app.chat_place_state WHERE channel_id = '${id}'), (SELECT count(*) FROM app.change WHERE object_id = '${id}' AND kind <> 'access_lost');`,
      ),
    ).toBe("0|0|0|0");
    expect(
      sql(
        `SELECT count(*) FROM app.chat_place_state WHERE channel_id = '${id}' AND user_id = '${ids.viewer}'`,
      ),
    ).toBe("0");
    await written("manager", id);
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place.id}', '${ws}', 'project', '${ids.viewer}', ${role("project_viewer")});`);
    expect(await channelOf("viewer", id)).toMatchObject({
      hidden: false,
      readPosition: 2,
      unread: 0,
    });

    // Another role changes what they may do, and everybody can hear of it.
    const before = position();
    await changePlaceMemberRole(
      "project",
      as("manager"),
      place.id,
      ids.viewer,
      sql(`SELECT ${role("project_commenter")}`),
    );
    expect(await channelOf("viewer", id)).toMatchObject({ canWrite: true });
    expect(await heard("viewer", before, id)).toEqual([
      "upsert chat_channel_member",
    ]);
  });

  it("has threads for whoever comments in the place, until the access ends", async () => {
    const { place, id } = await withChat("project");
    const { id: first } = await written("commenter", id);
    const reply = async (n: Name) =>
      (
        await writeChatReply(as(n), ws, id, first, {
          id: randomUUID(),
          body: "Antwort",
        })
      ).status;
    const threadsOf = async (n: Name) => {
      const page = (await listChatThreads(as(n), ws, {
        limit: 100,
        after: null,
      }))!;
      return {
        unread: page.unread,
        own: page.items.filter((it) => it.id === first),
      };
    };
    expect(await reply("editor")).toBe("created");
    expect(await reply("viewer")).toBe("read_only");
    const react = (n: Name) =>
      setChatReaction(as(n), ws, id, first, { emoji: "👍", reacted: true });
    expect((await react("viewer")).status).toBe("read_only");
    expect((await react("guest")).status).not.toBe("read_only");
    expect(await threadsOf("commenter")).toMatchObject({
      unread: 1,
      own: [{ unread: 1, channel: { id, kind: "place", archived: false } }],
    });
    expect(
      await readChatThread(as("commenter"), ws, id, first, 1),
    ).toMatchObject({ status: "read", thread: { unread: 0 } });
    expect(await threadsOf("viewer")).toEqual({ unread: 0, own: [] });

    await removePlaceMember("project", as("manager"), place.id, ids.commenter);
    expect(await threadsOf("commenter")).toEqual({ unread: 0, own: [] });
    expect(await getChatThread(as("commenter"), ws, id, first)).toBeNull();
    expect(await reply("commenter")).toBe("not_found");
    expect(await reply("editor")).toBe("created");
    // Back again, what was said meanwhile counts as read.
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place.id}', '${ws}', 'project', '${ids.commenter}', ${role("project_commenter")});`);
    expect(await threadsOf("commenter")).toMatchObject({
      unread: 0,
      own: [{ readPosition: 2, lastPosition: 2, unread: 0 }],
    });
    expect(await reply("editor")).toBe("created");
    admin(
      `UPDATE app.project SET archived_at = now() WHERE id = '${place.id}';`,
    );
    expect(await threadsOf("commenter")).toMatchObject({
      unread: 0,
      own: [{ unread: 1, channel: { archived: true } }],
    });
  });

  it("follows the rights in the workspace, and tells when guests read along", async () => {
    const { id } = await withChat("teamspace", ["manager", "editor"]);
    await written("manager", id);
    const become = (n: Name, key: string) =>
      admin(
        `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws}' AND user_id = '${ids[n]}';`,
      );
    try {
      become("stranger", "owner");
      expect(await channelOf("stranger", id)).toMatchObject({
        canManage: true,
        unread: 0,
      });
      expect(await heard("stranger", 0, id)).toContain(
        "access_gained chat_channel",
      );
      expect(await channelOf("manager", id)).toMatchObject({ guests: false });
      const from = position();
      become("editor", "guest");
      expect(await channelOf("manager", id)).toMatchObject({ guests: true });
      expect(await heard("manager", from, id)).toEqual([
        "upsert chat_channel_member",
      ]);
      // The place still counts.
      expect((await write(as("editor"), id)).status).toBe("created");
    } finally {
      become("stranger", "member");
      become("editor", "member");
    }
    expect(await channelOf("stranger", id)).toBeNull();
  });

  it("has no members and is neither archived nor deleted by itself", async () => {
    const { id } = await withChat("project");
    const manager = as("manager");
    expect(
      await listChatChannelMembers(manager, ws, id, { limit: 10, after: null }),
    ).toEqual({ items: [], next: null });
    for (const attempt of [
      joinChatChannel(manager, ws, id),
      leaveChatChannel(manager, ws, id),
      inviteToChatChannel(manager, ws, id, ids.stranger),
      removeFromChatChannel(manager, ws, id, ids.viewer),
      changeChatManager(manager, ws, id, ids.viewer, true),
      findChatChannelCandidates(manager, ws, id, { search: "a", limit: 5 }),
      changeChatChannel(manager, ws, id, { version: 1, archived: true }),
      changeChatChannel(manager, ws, id, { version: 1, archived: false }),
      deleteChatChannel(manager, ws, id, 1),
    ]) {
      expect(await attempt).toEqual(OF_PLACE);
    }
    // Nor past the operations.
    for (const statement of [
      `INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES ('${id}', '${ws}', '${ids.manager}', false);`,
      `INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES ('${id}', '${ws}', '${ids.stranger}', true);`,
      `UPDATE app.chat_channel SET archived_at = now() WHERE id = '${id}';`,
      `SELECT app.trash_chat_channel('${id}');`,
      `INSERT INTO app.chat_channel (workspace_id, kind, name, created_by) VALUES ('${ws}', 'place', 'x', '${ids.manager}');`,
      `INSERT INTO app.chat_place_state (channel_id, workspace_id, user_id) VALUES ('${id}', '${ws}', '${ids.manager}');`,
    ]) {
      expect(acting(manager, statement), statement).toContain("ERROR");
    }
    const { items } = (await listChatChannels(manager, ws, {
      limit: 1,
      after: null,
    }))!;
    expect(await hideChatChannel(manager, ws, items[0]!.id, true)).toEqual({
      status: "not_of_place",
    });
  });

  it("does not exist for a token", async () => {
    const { place, id } = await withChat("project");
    await written("manager", id);
    expect(await getPlaceChat(agent, place)).toBeNull();
    expect(await getChatChannel(agent, ws, id)).toBeNull();
    expect(await switchPlaceChat(agent, place, false)).toEqual(NOT_FOUND);
    expect(await hideChatChannel(agent, ws, id, true)).toEqual(NOT_FOUND);
    expect(await write(agent, id)).toEqual(NOT_FOUND);
    expect(
      acting(
        agent,
        `SELECT (SELECT count(*) FROM app.chat_channel), (SELECT count(*) FROM app.chat_message), (SELECT count(*) FROM app.own_chat_channel),
  (SELECT count(*) FROM app.change WHERE object_type LIKE 'chat%'), (SELECT count(*) FROM app.writable_chat_channels()),
  app.hold_chat_channel('${id}'), app.manages_chat_channel('${id}');`,
      ),
    ).toBe("0|0|0|0|0|not_found|f");
    expect(
      acting(agent, `SELECT app.switch_place_chat('${place.id}', false);`),
    ).toContain("ERROR");
  });
});
