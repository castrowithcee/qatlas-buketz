import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeChatChannel,
  changeChatManager,
  createChatChannel,
  deleteChatChannel,
  getChatChannel,
  findChatChannelCandidates,
  inviteToChatChannel,
  joinChatChannel,
  leaveChatChannel,
  listChatChannelMembers,
  listChatChannels,
  listTrashedChatChannels,
  purgeChatChannels,
  removeFromChatChannel,
  restoreChatChannel,
  type ChatChannelKind,
} from "@/lib/chat";
import { findPeople } from "@/lib/people";
import { listChanges } from "@/lib/sync";
import { createApiTokenValue } from "@/lib/tokens/token";
import { changeMemberRole, removeMember } from "@/lib/workspaces/members";
import { databaseSession, psql, psqlSession, waitFor } from "./stack";

// Channels and who is in them: the operations against the runtime role through psql-db.ts, what the
// database does by itself with SQL. Accounts and workspaces are created and removed with SQL. Every
// test makes its own channels.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  checkWorkspacePermission: (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  }),
}));

const run = randomBytes(4).toString("hex");
const names = [
  "owner",
  "admin", // may manage the settings, so open channels as well
  "anna",
  "ben",
  "cara",
  "guest",
  "client", // another guest
  "outsider", // owner of the other workspace
  "instance", // instance admin without membership
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const ws = { own: randomUUID(), other: randomUUID() };
const tokens = {
  anna: { id: randomUUID(), ...createApiTokenValue() },
  owner: { id: randomUUID(), ...createApiTokenValue() },
};
/** Accounts of a single test. */
const passing: string[] = [];

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const as = (n: Name): Actor => ({ accountId: ids[n] });
const agent = (n: keyof typeof tokens): Actor => ({
  accountId: ids[n],
  tokenId: tokens[n].id,
});
const headers = (n: Name) => new Headers({ "x-account": ids[n] });

/** Statements of the runtime role for the actor, in one transaction. */
const acting = (
  { accountId, tokenId = "" }: Actor,
  statements: string,
  end = "COMMIT",
) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${statements}
${end};`,
  );

async function create(n: Name, kind: ChatChannelKind, name = "Runde") {
  const result = await createChatChannel(as(n), ws.own, { name, kind });
  if (result.status !== "created") throw new Error(result.status);
  return result.channel;
}
/** A channel with these people in it, who came one after the other. */
async function filled(n: Name, kind: ChatChannelKind, others: Name[]) {
  const channel = await create(n, kind);
  for (const other of others) {
    expect(
      await inviteToChatChannel(as(n), ws.own, channel.id, ids[other]),
    ).toEqual({ status: "invited" });
  }
  return channel;
}
const seen = async (who: Actor) =>
  (await listChatChannels(who, ws.own, {
    limit: 1000,
    after: null,
  }))!.items.map(({ id }) => id);
const trash = async (who: Actor) =>
  (await listTrashedChatChannels(who, ws.own, { limit: 1000, after: null }))!
    .items;
const versionOf = (channel: string) =>
  Number(sql(`SELECT version FROM app.chat_channel WHERE id = '${channel}'`));
/** Everybody in the channel by name, managers with a star. */
const people = (channel: string) =>
  sql(`SELECT string_agg(u.name || CASE WHEN m.manages THEN '*' ELSE '' END, ' ' ORDER BY u.name)
         FROM app.chat_channel_member m JOIN app.auth_user u ON u.id = m.user_id WHERE m.channel_id = '${channel}'`);
const general = () =>
  sql(
    `SELECT id FROM app.chat_channel WHERE workspace_id = '${ws.own}' AND is_general`,
  );
const position = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
/** What the actor hears of channels after a position. */
async function heard(who: Actor, after: number): Promise<string[]> {
  const result = await listChanges(who, ws.own, { after, limit: 1000 });
  if (result.status !== "ok") throw new Error(result.status);
  return result.items
    .filter(({ type }) => type.startsWith("chat_"))
    .map(({ type, id, kind }) => `${kind} ${type.slice(5)} ${id}`);
}
/** A new member of the workspace with an account of its own. */
function newcomer(key: string): string {
  const id = randomUUID();
  passing.push(id);
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${id}', 'x', '${id}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${id}', ${role(key)});`);
  return id;
}

const NOT_FOUND = { status: "not_found" };
const FORBIDDEN = { status: "forbidden" };

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-chat-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Chat 1 ${run}'), ('${ws.other}', 'Chat 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    member(ws.own, "admin", "admin"),
    ...(["anna", "ben", "cara"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.own, "guest", "guest"),
    member(ws.own, "client", "guest"),
    member(ws.other, "outsider", "owner"),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${(["anna", "owner"] as const)
    .map(
      (n) =>
        `('${tokens[n].id}', '${ids[n]}', 'chat ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`,
    )
    .join(",")};`);
});

afterAll(() => {
  const accounts = list([...Object.values(ids), ...passing]);
  admin(`DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.account_event WHERE target_id IN (${accounts}) OR actor_id IN (${accounts});
DELETE FROM app.instance_admin WHERE user_id = '${ids.instance}';
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("an open channel", () => {
  it("is there for everybody in the workspace but its guests", async () => {
    const { id } = await create("anna", "open");
    for (const n of ["owner", "admin", "anna", "ben"] as const) {
      expect(await seen(as(n)), n).toContain(id);
      const channel = await getChatChannel(as(n), ws.own, id);
      expect(channel, n).toMatchObject({
        joined: n === "anna",
        canManage: n !== "ben",
        memberCount: 1,
      });
      expect(
        await listChatChannelMembers(as(n), ws.own, id, {
          limit: 10,
          after: null,
        }),
        n,
      ).toEqual({
        items: [
          { userId: ids.anna, name: "anna", external: false, manages: true },
        ],
        next: null,
      });
    }
    expect(await seen(as("guest"))).toEqual([]);
    for (const who of [
      as("guest"),
      as("outsider"),
      as("instance"),
      agent("anna"),
      agent("owner"),
    ]) {
      expect(await getChatChannel(who, ws.own, id)).toBeNull();
      expect(
        await listChatChannelMembers(who, ws.own, id, {
          limit: 10,
          after: null,
        }),
      ).toBeNull();
      expect(await joinChatChannel(who, ws.own, id)).toEqual(NOT_FOUND);
    }
    // Nor under the address of another workspace.
    expect(await getChatChannel(as("anna"), ws.other, id)).toBeNull();
    for (const who of [as("outsider"), as("instance"), agent("anna")]) {
      expect(
        await listChatChannels(who, ws.own, { limit: 10, after: null }),
      ).toBeNull();
      expect(
        await listTrashedChatChannels(who, ws.own, { limit: 10, after: null }),
      ).toBeNull();
    }
  });

  it("is joined, left and joined again, and everybody in it but guests invites", async () => {
    const { id } = await create("anna", "open");
    const invite = (n: Name, whom: Name) =>
      inviteToChatChannel(as(n), ws.own, id, ids[whom]);
    // Reading alone is not enough, nor managing the settings.
    expect(await invite("ben", "cara")).toEqual(FORBIDDEN);
    expect(await invite("admin", "cara")).toEqual(FORBIDDEN);
    expect(await joinChatChannel(as("ben"), ws.own, id)).toEqual({
      status: "joined",
    });
    expect(await joinChatChannel(as("ben"), ws.own, id)).toEqual({
      status: "already_member",
    });
    expect(await invite("ben", "guest")).toEqual({ status: "invited" });
    expect(await invite("ben", "guest")).toEqual({ status: "already_member" });
    expect(await invite("ben", "outsider")).toEqual({
      status: "not_workspace_member",
    });
    expect(await seen(as("guest"))).toEqual([id]);
    expect(await invite("guest", "client")).toEqual(FORBIDDEN);
    expect(people(id)).toBe("anna* ben guest");

    // Only a manager removes somebody else.
    const remove = (n: Name, whom: Name) =>
      removeFromChatChannel(as(n), ws.own, id, ids[whom]);
    expect(await remove("ben", "anna")).toEqual(FORBIDDEN);
    expect(await remove("anna", "cara")).toEqual({ status: "unknown_member" });
    expect(await remove("admin", "ben")).toEqual({ status: "ended" });
    expect(await joinChatChannel(as("ben"), ws.own, id)).toEqual({
      status: "joined",
    });
    for (const n of ["ben", "guest", "anna"] as const) {
      expect(await leaveChatChannel(as(n), ws.own, id), n).toEqual({
        status: "ended",
      });
    }
    // Without anybody in it, it is there all the same.
    expect(people(id)).toBe("");
    expect(await getChatChannel(as("ben"), ws.own, id)).toMatchObject({
      memberCount: 0,
    });
    expect(await getChatChannel(as("guest"), ws.own, id)).toBeNull();
    expect(await leaveChatChannel(as("anna"), ws.own, id)).toEqual({
      status: "unknown_member",
    });
  });

  it("is managed by its creator, whoever is made a manager and whoever manages the settings", async () => {
    const { id, version } = await filled("anna", "open", ["ben"]);
    const rename = (n: Name, by: number) =>
      changeChatChannel(as(n), ws.own, id, { version: by, name: `Von ${n}` });
    expect(await rename("ben", version)).toEqual(FORBIDDEN);
    expect(await rename("anna", version)).toMatchObject({
      status: "changed",
      channel: { name: "Von anna", version: version + 1 },
    });
    expect(await rename("admin", version)).toEqual({
      status: "version_conflict",
      currentVersion: version + 1,
    });
    expect(await rename("owner", version + 1)).toMatchObject({
      status: "changed",
    });
    const give = (n: Name, whom: Name, manages: boolean) =>
      changeChatManager(as(n), ws.own, id, ids[whom], manages);
    expect(await give("ben", "ben", true)).toEqual(FORBIDDEN);
    expect(await give("anna", "cara", true)).toEqual({
      status: "unknown_member",
    });
    expect(await give("anna", "ben", true)).toEqual({ status: "changed" });
    expect(await rename("ben", version + 2)).toMatchObject({
      status: "changed",
    });
    // Nobody has to be a manager by name here.
    expect(await give("ben", "anna", false)).toEqual({ status: "changed" });
    expect(await give("ben", "ben", false)).toEqual({ status: "changed" });
    expect(await rename("anna", version + 3)).toEqual(FORBIDDEN);
    expect(people(id)).toBe("anna ben");
  });

  it("only stays readable once it is archived", async () => {
    const { id, version } = await filled("anna", "open", ["ben", "guest"]);
    const archive = (n: Name, by: number, archived: boolean) =>
      changeChatChannel(as(n), ws.own, id, { version: by, archived });
    expect(await archive("ben", version, true)).toEqual(FORBIDDEN);
    expect(await archive("anna", version, true)).toMatchObject({
      status: "changed",
      channel: { archived: true },
    });
    expect(await seen(as("cara"))).toContain(id);
    expect(await seen(as("guest"))).toEqual([id]);
    expect(await joinChatChannel(as("cara"), ws.own, id)).toEqual({
      status: "archived",
    });
    expect(await inviteToChatChannel(as("anna"), ws.own, id, ids.cara)).toEqual(
      { status: "archived" },
    );
    const filter = async (archived: "active" | "archived") =>
      (await listChatChannels(as("cara"), ws.own, {
        limit: 1000,
        after: null,
        archive: archived,
      }))!.items.some((it) => it.id === id);
    expect([await filter("active"), await filter("archived")]).toEqual([
      false,
      true,
    ]);
    expect(await leaveChatChannel(as("ben"), ws.own, id)).toEqual({
      status: "ended",
    });
    expect(await archive("admin", version + 1, false)).toMatchObject({
      status: "changed",
      channel: { archived: false },
    });
    expect(await joinChatChannel(as("cara"), ws.own, id)).toEqual({
      status: "joined",
    });
  });
});

describe("a private channel", () => {
  it("does not exist for anybody who is not in it, not for an owner either", async () => {
    const from = position();
    const secret = `Geheim ${randomUUID()}`;
    const { id, version } = await create("anna", "private", secret);
    await inviteToChatChannel(as("anna"), ws.own, id, ids.guest);
    await changeChatChannel(as("anna"), ws.own, id, {
      version,
      description: "Vertraulich",
    });
    expect(await seen(as("anna"))).toContain(id);
    expect(await seen(as("guest"))).toContain(id);
    const strangers = [
      as("owner"),
      as("admin"),
      as("ben"),
      as("client"),
      as("outsider"),
      as("instance"),
      agent("anna"),
      agent("owner"),
    ];
    for (const who of strangers) {
      expect(await getChatChannel(who, ws.own, id)).toBeNull();
      for (const attempt of [
        joinChatChannel(who, ws.own, id),
        leaveChatChannel(who, ws.own, id),
        inviteToChatChannel(who, ws.own, id, ids.cara),
        inviteToChatChannel(who, ws.own, id, who.accountId),
        removeFromChatChannel(who, ws.own, id, ids.guest),
        changeChatManager(who, ws.own, id, ids.anna, false),
        changeChatChannel(who, ws.own, id, { version: 1, name: "x" }),
        deleteChatChannel(who, ws.own, id, 1),
        restoreChatChannel(who, ws.own, id, 1),
      ]) {
        expect(await attempt).toEqual(NOT_FOUND);
      }
      // Nor for the runtime role that acts for them, with the trash open or not.
      expect(
        acting(
          who,
          `SELECT set_config('buketz.chat_trash', 'on', true) \\g /dev/null
SELECT (SELECT count(*) FROM app.chat_channel WHERE id = '${id}'), (SELECT count(*) FROM app.chat_channel_member WHERE channel_id = '${id}'),
       (SELECT count(*) FROM app.change WHERE object_id = '${id}'), app.manages_chat_channel('${id}');
UPDATE app.chat_channel SET name = 'x' WHERE id = '${id}';
UPDATE app.chat_channel_member SET manages = true WHERE channel_id = '${id}';
DELETE FROM app.chat_channel_member WHERE channel_id = '${id}';`,
        ),
      ).toBe("0|0|0|f");
      for (const write of [
        `INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES ('${id}', '${ws.own}', '${who.accountId}', false);`,
        `INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES ('${id}', '${ws.own}', '${who.accountId}', true);`,
        `SELECT app.trash_chat_channel('${id}');`,
        `SELECT app.restore_chat_channel('${id}');`,
      ]) {
        expect(acting(who, write), write).toContain("ERROR");
      }
    }
    for (const n of ["owner", "admin", "ben", "client"] as const) {
      expect(await seen(as(n)), n).not.toContain(id);
      expect(await heard(as(n), from), n).toEqual([]);
    }
    for (const n of ["anna", "owner"] as const) {
      expect(await heard(agent(n), from), n).toEqual([]);
    }
    expect(people(id)).toBe("anna* guest");

    // Another may have the same name: a refusal would tell.
    expect(
      await createChatChannel(as("ben"), ws.own, {
        name: secret,
        kind: "private",
      }),
    ).toMatchObject({ status: "created" });

    expect(
      await deleteChatChannel(as("anna"), ws.own, id, versionOf(id)),
    ).toEqual({ status: "deleted" });
    for (const n of ["owner", "admin", "ben", "guest"] as const) {
      expect((await trash(as(n))).map((it) => it.id)).not.toContain(id);
      expect(
        await restoreChatChannel(as(n), ws.own, id, versionOf(id)),
      ).toEqual(NOT_FOUND);
    }
    expect(
      sql(
        `SELECT count(*) FROM app.audit_item WHERE object_id = '${id}' OR title = '${secret}'`,
      ),
    ).toBe("0");
  });

  it("is only opened by its managers", async () => {
    const { id } = await filled("anna", "private", ["ben"]);
    const invite = (n: Name, whom: Name) =>
      inviteToChatChannel(as(n), ws.own, id, ids[whom]);
    expect(await invite("ben", "cara")).toEqual(FORBIDDEN);
    expect(
      await removeFromChatChannel(as("ben"), ws.own, id, ids.anna),
    ).toEqual(FORBIDDEN);
    expect(
      await changeChatManager(as("anna"), ws.own, id, ids.ben, true),
    ).toEqual({ status: "changed" });
    expect(await invite("ben", "owner")).toEqual({ status: "invited" });
    // Being in it, an owner is like anybody else.
    expect(await getChatChannel(as("owner"), ws.own, id)).toMatchObject({
      joined: true,
      canManage: false,
    });
    expect(await invite("owner", "cara")).toEqual(FORBIDDEN);
    expect(
      await removeFromChatChannel(as("ben"), ws.own, id, ids.owner),
    ).toEqual({ status: "ended" });
    expect(await getChatChannel(as("owner"), ws.own, id)).toBeNull();
  });

  it("does not offer a locked account to invite", async () => {
    const { id } = await create("anna", "private");
    const found = async () => {
      const result = await findChatChannelCandidates(as("anna"), ws.own, id, {
        search: "cara",
        limit: 10,
      });
      if (result.status !== "ok") throw new Error(result.status);
      return result.candidates.map(({ name }) => name);
    };
    const lock = (at: string) =>
      admin(
        `UPDATE app.auth_user SET locked_at = ${at} WHERE id = '${ids.cara}';`,
      );
    expect(await found()).toEqual(["cara"]);
    lock("now()");
    try {
      expect(await found()).toEqual([]);
    } finally {
      lock("NULL");
    }
  });

  it("keeps a manager who can sign in", async () => {
    const { id } = await filled("anna", "private", ["ben"]);
    const give = (n: Name, whom: Name, manages: boolean) =>
      changeChatManager(as(n), ws.own, id, ids[whom], manages);
    expect(await give("anna", "anna", false)).toEqual({
      status: "last_manager",
    });
    expect(await give("anna", "ben", true)).toEqual({ status: "changed" });
    const lock = (n: Name, at: string) =>
      admin(
        `UPDATE app.auth_user SET locked_at = ${at} WHERE id = '${ids[n]}';`,
      );
    lock("ben", "now()");
    try {
      expect(await give("anna", "anna", false)).toEqual({
        status: "last_manager",
      });
    } finally {
      lock("ben", "NULL");
    }
    expect(await give("anna", "anna", false)).toEqual({ status: "changed" });
    expect(people(id)).toBe("anna ben*");
  });

  it("gets the one who has been in it longest as its next manager, a guest last", async () => {
    const { id } = await filled("anna", "private", ["guest", "cara", "ben"]);
    expect(await leaveChatChannel(as("anna"), ws.own, id)).toEqual({
      status: "ended",
    });
    expect(people(id)).toBe("ben cara* guest");
    // Another manager is enough.
    await changeChatManager(as("cara"), ws.own, id, ids.ben, true);
    await leaveChatChannel(as("ben"), ws.own, id);
    expect(people(id)).toBe("cara* guest");
    await leaveChatChannel(as("cara"), ws.own, id);
    expect(people(id)).toBe("guest*");
    // The guest is the last one now, and it was invited.
    await leaveChatChannel(as("guest"), ws.own, id);
    const [mine] = await trash(as("guest"));
    expect(mine).toMatchObject({ id, kind: "private" });
    expect(
      await restoreChatChannel(as("guest"), ws.own, id, mine!.version),
    ).toMatchObject({ status: "restored", channel: { canManage: true } });
    expect(people(id)).toBe("guest*");
  });

  it("goes into the trash with the last one, who alone finds it there", async () => {
    const { id } = await filled("anna", "private", ["ben"]);
    await leaveChatChannel(as("anna"), ws.own, id);
    const from = position();
    await leaveChatChannel(as("ben"), ws.own, id);
    expect(await getChatChannel(as("ben"), ws.own, id)).toBeNull();
    for (const n of ["owner", "admin", "anna", "guest"] as const) {
      expect(
        (await trash(as(n))).map((it) => it.id),
        n,
      ).not.toContain(id);
      expect(await heard(as(n), from), n).toEqual([]);
    }
    expect(await heard(as("ben"), from)).toEqual([`access_lost channel ${id}`]);
    const found = (await trash(as("ben"))).find((it) => it.id === id)!;
    expect(found).toMatchObject({
      name: "Runde",
      deletedBy: { type: "account", account: { id: ids.ben } },
      version: versionOf(id),
    });
    expect(found.restorableUntil).not.toBeNull();
    const back = position();
    expect(
      await restoreChatChannel(as("ben"), ws.own, id, found.version - 1),
    ).toEqual({ status: "version_conflict", currentVersion: found.version });
    expect(
      await restoreChatChannel(as("ben"), ws.own, id, found.version),
    ).toMatchObject({
      status: "restored",
      channel: { id, joined: true, canManage: true, memberCount: 1 },
    });
    expect(await heard(as("ben"), back)).toEqual([
      `access_gained channel ${id}`,
      `upsert channel_member ${id}`,
      `upsert channel ${id}`,
    ]);
    expect(await heard(as("anna"), back)).toEqual([]);
    expect(await trash(as("ben"))).not.toContainEqual(
      expect.objectContaining({ id }),
    );
  });

  it("does not outlive two who leave at the same moment", async () => {
    for (let round = 0; round < 5; round++) {
      const { id } = await filled("anna", "private", ["ben"]);
      expect(
        await Promise.all([
          leaveChatChannel(as("anna"), ws.own, id),
          leaveChatChannel(as("ben"), ws.own, id),
        ]),
      ).toEqual([{ status: "ended" }, { status: "ended" }]);
      expect(
        sql(
          `SELECT deleted_at IS NOT NULL AND last_member_id IN ('${ids.anna}', '${ids.ben}') FROM app.chat_channel WHERE id = '${id}'`,
        ),
      ).toBe("t");
      const finders = await Promise.all(
        (["anna", "ben"] as const).map(async (n) =>
          (await trash(as(n))).some((it) => it.id === id),
        ),
      );
      expect(finders.filter(Boolean)).toHaveLength(1);
    }
  });
});

describe("the general channel", () => {
  it("has everybody in it but the guests, also who comes later", async () => {
    const id = general();
    expect(people(id)).toBe("admin anna ben cara owner");
    expect(await getChatChannel(as("ben"), ws.own, id)).toMatchObject({
      name: "allgemein",
      kind: "open",
      general: true,
      joined: true,
      canManage: false,
    });
    expect(await seen(as("guest"))).not.toContain(id);
    const isIn = (account: string) =>
      sql(
        `SELECT count(*) FROM app.chat_channel_member WHERE channel_id = '${id}' AND user_id = '${account}'`,
      ) === "1";
    expect(isIn(newcomer("member"))).toBe(true);
    expect(isIn(newcomer("guest"))).toBe(false);
  });

  it("is renamed and described, but neither left, archived, deleted nor opened to guests", async () => {
    const id = general();
    const { version } = (await getChatChannel(as("admin"), ws.own, id))!;
    expect(
      await changeChatChannel(as("ben"), ws.own, id, { version, name: "x" }),
    ).toEqual(FORBIDDEN);
    expect(
      await changeChatChannel(as("admin"), ws.own, id, {
        version,
        name: "Alle",
        description: "Für alle",
      }),
    ).toMatchObject({ status: "changed", channel: { name: "Alle" } });
    const refused = { status: "general" };
    expect(
      await changeChatChannel(as("admin"), ws.own, id, {
        version: version + 1,
        archived: true,
      }),
    ).toEqual(refused);
    expect(
      await deleteChatChannel(as("owner"), ws.own, id, version + 1),
    ).toEqual(refused);
    expect(await leaveChatChannel(as("ben"), ws.own, id)).toEqual(refused);
    expect(
      await removeFromChatChannel(as("admin"), ws.own, id, ids.ben),
    ).toEqual(refused);
    expect(await inviteToChatChannel(as("ben"), ws.own, id, ids.guest)).toEqual(
      refused,
    );
    // The database refuses it as well.
    for (const write of [
      `UPDATE app.chat_channel SET archived_at = now() WHERE id = '${id}';`,
      `SELECT app.trash_chat_channel('${id}');`,
      `INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES ('${id}', '${ws.own}', '${ids.guest}', true);`,
      `UPDATE app.chat_channel SET kind = 'private' WHERE id = '${id}';`,
      `DELETE FROM app.chat_channel WHERE id = '${id}';`,
      `INSERT INTO app.chat_channel (workspace_id, kind, name, is_general) VALUES ('${ws.own}', 'open', 'x', true);`,
    ]) {
      expect(acting(as("owner"), write), write).toContain("ERROR");
    }
    acting(
      as("ben"),
      `DELETE FROM app.chat_channel_member WHERE channel_id = '${id}';`,
    );
    expect(people(id)).toContain("ben");
  });
});

describe("who becomes a guest", () => {
  const change = async (account: string, key: string) =>
    expect(
      await changeMemberRole(
        headers("owner"),
        ws.own,
        account,
        sql(`SELECT ${role(key)}`),
      ),
    ).toEqual({ status: "changed" });

  it("keeps the channels it was invited to and loses the others, and gets the open ones as a member again", async () => {
    const account = newcomer("member");
    const who = { accountId: account };
    const [joined, invited, other, secret] = [
      await create("anna", "open"),
      await create("anna", "open"),
      await create("anna", "open"),
      await create("anna", "private"),
    ];
    const own = await createChatChannel(who, ws.own, {
      name: "Eigener",
      kind: "private",
    });
    if (own.status !== "created") throw new Error(own.status);
    await inviteToChatChannel(who, ws.own, own.channel.id, ids.cara);
    const alone = await createChatChannel(who, ws.own, {
      name: "Allein",
      kind: "private",
    });
    if (alone.status !== "created") throw new Error(alone.status);
    await joinChatChannel(who, ws.own, joined.id);
    for (const { id } of [invited, secret])
      await inviteToChatChannel(as("anna"), ws.own, id, account);

    const from = position();
    await change(account, "guest");
    expect((await seen(who)).toSorted()).toEqual(
      [invited.id, secret.id].toSorted(),
    );
    const lost = await heard(who, from);
    for (const id of [
      general(),
      joined.id,
      other.id,
      own.channel.id,
      alone.channel.id,
    ]) {
      expect(lost.filter((it) => it.endsWith(id))).toEqual([
        `access_lost channel ${id}`,
      ]);
    }
    expect(lost.some((it) => it.endsWith(secret.id))).toBe(false);
    // Its own private channel has a manager all the same, and one that it was alone in waits for the member it was.
    expect(people(own.channel.id)).toBe("cara*");
    expect(await trash(who)).toEqual([]);
    expect(
      await createChatChannel(who, ws.own, { name: "x", kind: "open" }),
    ).toEqual(FORBIDDEN);

    const back = position();
    await change(account, "member");
    const visible = await seen(who);
    expect(visible).toEqual(
      expect.arrayContaining([
        general(),
        joined.id,
        other.id,
        invited.id,
        secret.id,
      ]),
    );
    expect(visible).not.toContain(own.channel.id);
    expect(await getChatChannel(who, ws.own, joined.id)).toMatchObject({
      joined: false,
    });
    const gained = await heard(who, back);
    expect(gained).toEqual(
      expect.arrayContaining(
        [general(), joined.id, other.id].map(
          (id) => `access_gained channel ${id}`,
        ),
      ),
    );
    expect(gained.some((it) => it.endsWith(invited.id))).toBe(false);
    expect((await trash(who)).map(({ id }) => id)).toEqual([alone.channel.id]);
  });

  it("is so with an own role that loses its last permission", async () => {
    const account = newcomer("member");
    const id = randomUUID();
    admin(`INSERT INTO app.role (id, workspace_id, key, name, level) VALUES ('${id}', '${ws.own}', 'custom_${id.slice(0, 8)}', 'Rolle ${id}', 'workspace');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${id}', 'personal.use');
UPDATE app.workspace_member SET role_id = '${id}' WHERE workspace_id = '${ws.own}' AND user_id = '${account}';`);
    const { id: open } = await create("anna", "open");
    await joinChatChannel({ accountId: account }, ws.own, open);
    const set = (version: number, permissions: string) =>
      expect(
        acting(
          as("owner"),
          `SELECT app.change_role('${ws.own}', '${id}', ${version}, 'Rolle ${id}', '{${permissions}}');`,
        ),
      ).toBe("changed");
    // Another permission instead of it changes nothing.
    set(1, "bases.create");
    expect(people(open)).toBe("anna* x");
    set(2, "");
    expect(await seen({ accountId: account })).toEqual([]);
    expect(people(open)).toBe("anna*");
    set(3, "bases.create");
    expect(await seen({ accountId: account })).toContain(general());
  });

  /** What run answers when the account loses its access after its rights were read, before the change of them ends. */
  async function meanwhile(change: string, run: () => Promise<unknown>) {
    const session = databaseSession();
    try {
      await session.run(`BEGIN; ${change}`);
      const answer = run().catch((error: Error) => error.message);
      const waiting = await waitFor(
        async () =>
          sql(
            "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ~ 'chat_channel'",
          ),
        (count) => count !== "0",
        10_000,
        50,
      );
      expect(waiting).not.toBe("0");
      await session.run("COMMIT;");
      return await answer;
    } finally {
      await session.end();
    }
  }
  const toGuest = (account: string) =>
    `UPDATE app.workspace_member SET role_id = ${role("guest")} WHERE workspace_id = '${ws.own}' AND user_id = '${account}';`;
  const removal = (account: string) =>
    `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${account}';`;

  it.each([
    ["becomes a guest", toGuest],
    ["leaves the workspace", removal],
  ])(
    "gets the same answer from a channel that it joins at the moment it %s as after it",
    async (_, change) => {
      const account = newcomer("member");
      const { id } = await create("anna", "open");
      const join = () => joinChatChannel({ accountId: account }, ws.own, id);
      expect(await meanwhile(change(account), join)).toEqual(NOT_FOUND);
      expect(await join()).toEqual(NOT_FOUND);
      expect(people(id)).toBe("anna*");
    },
  );

  it("creates no channel at that moment", async () => {
    const account = newcomer("member");
    const add = () =>
      createChatChannel({ accountId: account }, ws.own, {
        name: "Zu spät",
        kind: "open",
      });
    expect(await meanwhile(toGuest(account), add)).toEqual(FORBIDDEN);
    expect(await add()).toEqual(FORBIDDEN);
    expect(
      sql(
        `SELECT count(*) FROM app.chat_channel WHERE created_by = '${account}'`,
      ),
    ).toBe("0");
  });

  it("gets no channel back from the trash at that moment", async () => {
    const account = newcomer("member");
    const who = { accountId: account };
    const alone = await createChatChannel(who, ws.own, {
      name: "Allein",
      kind: "private",
    });
    if (alone.status !== "created") throw new Error(alone.status);
    await leaveChatChannel(who, ws.own, alone.channel.id);
    const [found] = await trash(who);
    const restore = () =>
      restoreChatChannel(who, ws.own, found!.id, found!.version);
    expect(await meanwhile(toGuest(account), restore)).toEqual(NOT_FOUND);
    expect(await restore()).toEqual(NOT_FOUND);
    expect(people(alone.channel.id)).toBe("");
  });

  it("is not invited at the moment it leaves the workspace", async () => {
    const account = newcomer("member");
    const { id } = await create("anna", "private");
    const invite = () => inviteToChatChannel(as("anna"), ws.own, id, account);
    const refusal = { status: "not_workspace_member" };
    expect(await meanwhile(removal(account), invite)).toEqual(refusal);
    expect(await invite()).toEqual(refusal);
    expect(people(id)).toBe("anna*");
  });
});

describe("who leaves the workspace", () => {
  it("leaves its private channels to the others, and one it was alone in to nobody", async () => {
    const account = newcomer("member");
    const who = { accountId: account };
    const make = async (name: string) => {
      const result = await createChatChannel(who, ws.own, {
        name,
        kind: "private",
      });
      if (result.status !== "created") throw new Error(result.status);
      return result.channel.id;
    };
    const [shared, alone] = [await make("Zu zweit"), await make("Allein")];
    await inviteToChatChannel(who, ws.own, shared, ids.ben);
    const from = position();
    expect(await removeMember(headers("admin"), ws.own, account)).toEqual({
      status: "removed",
    });
    expect(people(shared)).toBe("ben*");
    expect(await heard(as("ben"), from)).toContain(
      `upsert channel_member ${shared}`,
    );
    for (const n of ["owner", "admin", "ben"] as const) {
      expect(
        (await trash(as(n))).map(({ id }) => id),
        n,
      ).not.toContain(alone);
    }
    // What it hears is the end of the workspace.
    expect(await heard(who, from)).toEqual([]);
    // Back in the workspace it finds the one that waits for it, and no more.
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${account}', ${role("member")});`,
    );
    expect(await getChatChannel(who, ws.own, shared)).toBeNull();
    const [found] = await trash(who);
    expect(found).toMatchObject({ id: alone, name: "Allein" });
    expect(
      await restoreChatChannel(who, ws.own, alone, found!.version),
    ).toMatchObject({ status: "restored", channel: { canManage: true } });
  });

  it("does the same with a deleted account, which leaves no trace of itself", async () => {
    const account = newcomer("member");
    const who = { accountId: account };
    const make = async () => {
      const result = await createChatChannel(who, ws.own, {
        name: "Konto",
        kind: "private",
      });
      if (result.status !== "created") throw new Error(result.status);
      return result.channel.id;
    };
    const [shared, alone] = [await make(), await make()];
    await inviteToChatChannel(who, ws.own, shared, ids.guest);
    await inviteToChatChannel(who, ws.own, shared, ids.cara);
    const { id: open } = await create("anna", "open");
    await joinChatChannel(who, ws.own, open);
    expect(
      acting(
        as("instance"),
        `SELECT app.delete_account('${account}') ->> 'status';`,
      ),
    ).toBe("deleted");
    expect(people(shared)).toBe("cara* guest");
    expect(people(open)).toBe("anna*");
    expect(
      sql(
        `SELECT deleted_at IS NOT NULL, last_member_id IS NULL FROM app.chat_channel WHERE id = '${alone}'`,
      ),
    ).toBe("t|t");
    expect(
      sql(
        `SELECT count(*) FROM app.chat_channel_member WHERE user_id = '${account}'`,
      ),
    ).toBe("0");
  });
});

describe("the trash", () => {
  it("brings an open channel back as it was, for its managers and whoever manages the settings", async () => {
    const { id, version } = await filled("anna", "open", ["ben", "guest"]);
    const from = position();
    expect(await deleteChatChannel(as("ben"), ws.own, id, version)).toEqual(
      FORBIDDEN,
    );
    expect(
      await deleteChatChannel(as("anna"), ws.own, id, version + 1),
    ).toEqual({ status: "version_conflict", currentVersion: version });
    expect(await deleteChatChannel(as("anna"), ws.own, id, version)).toEqual({
      status: "deleted",
    });
    for (const n of ["owner", "anna", "ben", "guest"] as const) {
      expect(await getChatChannel(as(n), ws.own, id), n).toBeNull();
      expect(await heard(as(n), from), n).toEqual([
        `access_lost channel ${id}`,
      ]);
    }
    expect(await heard(as("client"), from)).toEqual([]);
    expect(await heard(agent("anna"), from)).toEqual([]);
    const finders = async () => {
      const found: Name[] = [];
      for (const n of names.slice(0, 7)) {
        if ((await trash(as(n))).some((it) => it.id === id)) found.push(n);
      }
      return found;
    };
    expect(await finders()).toEqual(["owner", "admin", "anna"]);
    // What finds nothing without the trash being opened does not find it either.
    expect(
      acting(
        as("anna"),
        `SELECT count(*) FROM app.chat_channel WHERE id = '${id}';`,
      ),
    ).toBe("0");
    expect(
      await restoreChatChannel(as("ben"), ws.own, id, version + 1),
    ).toEqual(NOT_FOUND);
    const back = position();
    expect(
      await restoreChatChannel(as("admin"), ws.own, id, version + 1),
    ).toMatchObject({ status: "restored", channel: { memberCount: 3 } });
    expect(people(id)).toBe("anna* ben guest");
    for (const n of ["cara", "guest"] as const) {
      expect(await heard(as(n), back), n).toEqual([
        `access_gained channel ${id}`,
        `upsert channel ${id}`,
      ]);
    }
  });

  it("is paged, the last deleted one first", async () => {
    const made: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { id, version } = await create("cara", "private");
      await deleteChatChannel(as("cara"), ws.own, id, version);
      made.unshift(id);
    }
    const page = (after: { key: string; id: string } | null) =>
      listTrashedChatChannels(as("cara"), ws.own, { limit: 2, after });
    const first = (await page(null))!;
    expect(first.items.map(({ id }) => id)).toEqual(made.slice(0, 2));
    const second = (await page(first.next))!;
    expect(second.items[0]!.id).toBe(made[2]);
  });

  it("ends with its time, for good and only by the worker", async () => {
    const open = await create("anna", "open", "Vorbei");
    const secret = await create("anna", "private", "Auch vorbei");
    const waiting = await create("anna", "private");
    for (const { id, version } of [open, secret, waiting])
      await deleteChatChannel(as("anna"), ws.own, id, version);
    admin(
      `UPDATE app.chat_channel SET deleted_at = now() - interval '31 days' WHERE id IN ('${open.id}', '${secret.id}');`,
    );
    // Over is over, also before the worker comes.
    expect((await trash(as("anna"))).map(({ id }) => id)).not.toContain(
      open.id,
    );
    expect(
      await restoreChatChannel(as("anna"), ws.own, open.id, versionOf(open.id)),
    ).toEqual(NOT_FOUND);
    for (const call of [
      "SELECT app.expired_chat_channels();",
      `SELECT app.purge_chat_channel('${open.id}');`,
    ]) {
      expect(acting(as("owner"), call)).toContain("only the worker");
    }
    await purgeChatChannels(() => false);
    expect(
      sql(
        `SELECT string_agg(id::text, ',') FROM app.chat_channel WHERE id IN (${list([open.id, secret.id, waiting.id])})`,
      ),
    ).toBe(waiting.id);
    expect(
      sql(
        `SELECT string_agg(e.action || ' ' || e.is_final || ' ' || i.title || ' ' || i.is_gone, ',' ORDER BY e.id)
           FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id WHERE i.object_id = '${open.id}'`,
      ),
    ).toBe("deleted false Vorbei true,deleted true Vorbei true");
    expect(
      sql(
        `SELECT count(*) FROM app.audit_item WHERE object_id IN ('${secret.id}', '${waiting.id}')`,
      ),
    ).toBe("0");
  });
});

describe("the audit log", () => {
  it("tells of open channels, but not to a token", async () => {
    const { id, version } = await create("ben", "open", `Protokoll ${run}`);
    await deleteChatChannel(as("ben"), ws.own, id, version);
    await restoreChatChannel(as("ben"), ws.own, id, version + 1);
    const lines = (who: Actor, search: string) =>
      acting(
        who,
        `SELECT string_agg(l -> 'item' ->> 'action' || ' ' || (l -> 'item' -> 'kinds' -> 0 ->> 'kind'), ',' ORDER BY l -> 'item' ->> 'action')
           FROM jsonb_array_elements(app.read_audit_lines('${ws.own}', NULL, NULL, NULL, NULL, NULL, NULL, NULL, ${search}, NULL, NULL, 100)) l
          WHERE l::text ~ 'chat_channel';`,
      );
    const search = `'protokoll ${run}'`;
    for (const n of ["owner", "admin"] as const) {
      expect(lines(as(n), search), n).toBe(
        "deleted chat_channel,restored chat_channel",
      );
    }
    expect(lines(agent("owner"), search)).toBe("");
    expect(lines(agent("owner"), "NULL")).toBe("");
    const line = sql(
      `SELECT e.line_id FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id WHERE i.object_id = '${id}' LIMIT 1`,
    );
    const contents = (who: Actor) =>
      acting(
        who,
        `SELECT app.read_audit_contents('${ws.own}', '${line}', NULL, NULL, NULL, 100) IS NULL;`,
      );
    expect(contents(as("owner"))).toBe("f");
    expect(contents(agent("owner"))).toBe("t");
  });
});

describe("the list", () => {
  it("pages through a thousand channels by name and filters those the actor is in", async () => {
    const account = newcomer("member");
    const who = { accountId: account };
    admin(`INSERT INTO app.chat_channel (workspace_id, kind, name)
  SELECT '${ws.own}', CASE WHEN n % 2 = 0 THEN 'open' ELSE 'private' END, 'Liste ' || n FROM generate_series(1, 1000) n;`);
    try {
      const found: string[] = [];
      const ids: string[] = [];
      let after: { name: string; id: string } | null = null;
      do {
        const page: NonNullable<Awaited<ReturnType<typeof listChatChannels>>> =
          (await listChatChannels(who, ws.own, { limit: 100, after }))!;
        found.push(...page.items.map(({ name }) => name));
        ids.push(...page.items.map(({ id }) => id));
        after = page.next;
      } while (after);
      // None of the private ones shows, not even as a gap in a page.
      expect(found.filter((name) => name.startsWith("Liste"))).toHaveLength(
        500,
      );
      expect(new Set(ids).size).toBe(ids.length);
      const joined = async (value: boolean) =>
        (await listChatChannels(who, ws.own, {
          limit: 1000,
          after: null,
          joined: value,
        }))!.items;
      expect((await joined(true)).map(({ id }) => id)).toEqual([general()]);
      expect((await joined(false)).some((it) => it.joined)).toBe(false);
    } finally {
      admin(
        `DELETE FROM app.chat_channel WHERE workspace_id = '${ws.own}' AND name LIKE 'Liste %';`,
      );
    }
  });
});

describe("a deleted workspace", () => {
  it("takes its channels along and brings them back", async () => {
    const id = general();
    admin(
      `INSERT INTO app.deleted_workspace (workspace_id) VALUES ('${ws.own}');`,
    );
    try {
      for (const n of ["owner", "anna"] as const) {
        expect(await getChatChannel(as(n), ws.own, id)).toBeNull();
        expect(
          await listChatChannels(as(n), ws.own, { limit: 10, after: null }),
        ).toBeNull();
      }
    } finally {
      admin(
        `DELETE FROM app.deleted_workspace WHERE workspace_id = '${ws.own}';`,
      );
    }
    expect(await getChatChannel(as("anna"), ws.own, id)).not.toBeNull();
  });
});

describe("the members of a channel", () => {
  it("are searched by name and group", async () => {
    const { id } = await filled("admin", "private", ["anna", "ben", "guest"]);
    const group = randomUUID();
    admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Einkauf');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES
  ('${group}', '${ws.own}', '${ids.ben}', false), ('${group}', '${ws.own}', '${ids.cara}', false);`);
    const read = async (who: Actor, input: { text?: string }) =>
      (
        await listChatChannelMembers(who, ws.own, id, {
          ...input,
          limit: 10,
          after: null,
        })
      )?.items.map(({ name }) => name);
    try {
      for (const n of ["anna", "guest"] as const) {
        expect(await read(as(n), {}), n).toEqual([
          "admin",
          "anna",
          "ben",
          "guest",
        ]);
        expect(await read(as(n), { text: "AN" }), n).toEqual(["anna"]);
        expect(await read(as(n), { text: "cara" }), n).toEqual([]);
      }
      expect(await read(as("admin"), { text: "einkauf" })).toEqual(["ben"]);
      // Does not see the group.
      expect(await read(as("anna"), { text: "einkauf" })).toEqual([]);
      expect(await read(as("anna"), { text: `${run}@qatlas-one` })).toEqual([]);
      expect(await read(as("cara"), { text: "ben" })).toBeUndefined();
    } finally {
      admin(`DELETE FROM app.account_group WHERE id = '${group}';`);
    }
  });

  it("are offered to mention to whoever reads the channel, and nobody else", async () => {
    const { id } = await filled("anna", "private", ["ben", "guest"]);
    const mention = async (who: Actor, text = "") =>
      (
        await findPeople(
          who,
          { kind: "mentionable", at: { kind: "chat_channel", id } },
          { text, limit: 10 },
        )
      )?.items.map(({ name, email }) => [name, email]);
    expect(await mention(as("anna"))).toEqual([
      ["anna", null],
      ["ben", null],
      ["guest", null],
    ]);
    // The own account first.
    expect((await mention(as("guest")))!.map(([name]) => name)).toEqual([
      "guest",
      "anna",
      "ben",
    ]);
    expect(await mention(as("guest"), "be")).toEqual([["ben", null]]);
    expect(await mention(as("guest"), "cara")).toEqual([]);
    for (const who of [
      ...(["owner", "cara", "client", "outsider", "instance"] as const).map(as),
      agent("anna"),
    ]) {
      expect(await mention(who)).toBeUndefined();
    }
  });
});
