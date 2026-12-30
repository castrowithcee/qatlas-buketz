import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeChatChannel,
  changeChatManager,
  changeChatMessage,
  createChatChannel,
  deleteChatChannel,
  deleteChatMessage,
  getChatChannel,
  getChatMessage,
  inviteToChatChannel,
  joinChatChannel,
  leaveChatChannel,
  listChatChannels,
  listChatHeads,
  listChatMessageChanges,
  listChatMessages,
  listChatReadStates,
  purgeChatChannels,
  readChatChannel,
  restoreChatChannel,
  writeChatMessage,
  type ChatChannelKind,
} from "@/lib/chat";
import { withActingAccount } from "@/lib/db";
import { createApiTokenValue } from "@/lib/tokens/token";
import { databaseSession, isWaiting, psql, psqlSession } from "./stack";

// Messages, their sequence and what is unread: the operations against the runtime role through
// psql-db.ts. Accounts and workspaces are created and removed with SQL. Every test makes its own
// channels.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "owner",
  "anna",
  "ben",
  "cara",
  "guest",
  "outsider", // owner of the other workspace
  "instance", // instance admin without membership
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
const as = (n: Name): Actor => ({ accountId: ids[n] });
const agent: Actor = { accountId: ids.anna, tokenId: token.id };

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
  return result.channel;
}
const write = (
  who: Name | Actor,
  channel: string,
  body = "Hallo",
  id: string = randomUUID(),
) =>
  writeChatMessage(typeof who === "string" ? as(who) : who, ws.own, channel, {
    id,
    body,
  });
async function written(n: Name, channel: string, body?: string) {
  const result = await write(n, channel, body);
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}
async function texts(who: Actor, channel: string) {
  const page = await listChatMessages(who, ws.own, channel, {
    limit: 100,
    before: null,
  });
  return page && page.items.map(({ body }) => body);
}
const unread = async (n: Name, channel: string) =>
  (await getChatChannel(as(n), ws.own, channel))!.unread;
/** The sequence of the channel as the messages have it. */
const numbers = (channel: string) =>
  sql(
    `SELECT string_agg(seq::text, ' ' ORDER BY seq) FROM app.chat_message WHERE channel_id = '${channel}'`,
  );
/** All that the workspace records for its members. */
const recorded = () =>
  sql(
    `SELECT h.last_seq, (SELECT count(*) FROM app.change c WHERE c.workspace_id = h.workspace_id),
            (SELECT count(*) FROM app.audit_item i WHERE i.workspace_id = h.workspace_id)
       FROM app.change_head h WHERE h.workspace_id = '${ws.own}'`,
  );
const upTo = (n: number) =>
  Array.from({ length: n }, (_, i) => i + 1).join(" ");

const NOT_FOUND = { status: "not_found" };
const NOT_JOINED = { status: "not_joined" };
const FORBIDDEN = { status: "forbidden" };
const ARCHIVED = { status: "archived" };

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-messages-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Messages 1 ${run}'), ('${ws.other}', 'Messages 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    ...(["anna", "ben", "cara"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.own, "guest", "guest"),
    member(ws.other, "outsider", "owner"),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${token.id}', '${ids.anna}', 'messages ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() => {
  const accounts = list([...Object.values(ids), ...passing]);
  admin(`DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.account_event WHERE target_id IN (${accounts}) OR actor_id IN (${accounts});
DELETE FROM app.instance_admin WHERE user_id = '${ids.instance}';
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

/** What nobody may who does not see the channel, each answered as if there were none. */
async function expectNothing(who: Actor, channel: string, message: string) {
  const page = { limit: 10, before: null };
  expect(await listChatMessages(who, ws.own, channel, page)).toBeNull();
  expect(await getChatMessage(who, ws.own, channel, message)).toBeNull();
  const changes = { limit: 10, after: null };
  for (const answer of [
    listChatMessageChanges(who, ws.own, channel, changes),
    write(who, channel),
    changeChatMessage(who, ws.own, channel, message, { version: 1, body: "x" }),
    deleteChatMessage(who, ws.own, channel, message, 1),
    readChatChannel(who, ws.own, channel, 1),
  ]) {
    expect(await answer).toEqual(NOT_FOUND);
  }
  expect(
    (await listChatHeads(who, ws.own)).map(({ channelId }) => channelId),
  ).not.toContain(channel);
  // Nor when the database is asked directly.
  expect(
    acting(
      who,
      `SELECT (SELECT count(*) FROM app.chat_message WHERE channel_id = '${channel}') +
              (SELECT count(*) FROM app.chat_head WHERE channel_id = '${channel}');`,
    ),
  ).toBe("0");
  expect(
    acting(
      who,
      `SELECT app.write_chat_message('${randomUUID()}', '${channel}', 'x');`,
    ),
  ).toContain("may not write");
  expect(
    acting(who, `SELECT app.change_chat_message('${message}', NULL);`),
  ).toContain("may not change");
}

describe("the messages of an open channel", () => {
  it("are read by everybody but guests, and written after joining", async () => {
    const { id } = await filled("anna", "open");
    const message = await written("anna", id, "**Hallo**");
    expect(message).toMatchObject({
      position: 1,
      seq: 1,
      author: {
        type: "account",
        tokenName: null,
        account: { id: ids.anna, name: "anna" },
      },
      body: "**Hallo**",
      editedAt: null,
      deletedAt: null,
      version: 1,
    });
    for (const n of ["ben", "owner"] as const) {
      expect(await texts(as(n), id), n).toEqual(["**Hallo**"]);
      expect(await getChatMessage(as(n), ws.own, id, message.id)).toEqual(
        message,
      );
      expect(await write(n, id)).toEqual(NOT_JOINED);
      expect(await deleteChatMessage(as(n), ws.own, id, message.id, 1)).toEqual(
        NOT_JOINED,
      );
      expect(await readChatChannel(as(n), ws.own, id, 1)).toEqual(NOT_JOINED);
      expect(await unread(n, id)).toBeNull();
    }
    for (const who of [as("guest"), as("outsider"), as("instance"), agent]) {
      await expectNothing(who, id, message.id);
    }
    // Nor under the address of another workspace or channel.
    const { id: beside } = await filled("anna", "open");
    expect(
      await listChatMessages(as("anna"), ws.other, id, {
        limit: 10,
        before: null,
      }),
    ).toBeNull();
    expect(
      await getChatMessage(as("anna"), ws.own, beside, message.id),
    ).toBeNull();
    expect(
      await deleteChatMessage(as("anna"), ws.own, beside, message.id, 1),
    ).toEqual(NOT_FOUND);

    await joinChatChannel(as("ben"), ws.own, id);
    expect(await write("ben", id)).toMatchObject({ status: "created" });
    await leaveChatChannel(as("ben"), ws.own, id);
    expect(await write("ben", id)).toEqual(NOT_JOINED);
    await inviteToChatChannel(as("anna"), ws.own, id, ids.guest);
    expect(await write("guest", id)).toMatchObject({ status: "created" });
  });

  it("are changed by who wrote them, and deleted also by who manages the channel", async () => {
    const { id } = await filled("anna", "open", ["ben", "cara"]);
    const { id: message } = await written("ben", id, "Eins");
    const change = (n: Name, version: number, body = "Zwei") =>
      changeChatMessage(as(n), ws.own, id, message, { version, body });
    const remove = (n: Name, version: number) =>
      deleteChatMessage(as(n), ws.own, id, message, version);
    for (const n of ["anna", "cara"] as const) {
      expect(await change(n, 1), n).toEqual(FORBIDDEN);
    }
    expect(await remove("cara", 1)).toEqual(FORBIDDEN);
    // The database refuses the same.
    expect(
      acting(
        as("anna"),
        `SELECT app.change_chat_message('${message}', 'fremd');`,
      ),
    ).toContain("may not change");
    expect(
      acting(as("cara"), `SELECT app.change_chat_message('${message}', NULL);`),
    ).toContain("may not change");
    expect(
      acting(
        as("ben"),
        `UPDATE app.chat_message SET body = 'x' WHERE id = '${message}';`,
      ),
    ).toContain("permission denied");

    expect(await change("ben", 1)).toMatchObject({
      status: "changed",
      message: {
        body: "Zwei",
        position: 1,
        seq: 2,
        version: 2,
        editedAt: expect.any(String),
      },
    });
    // The same text again is no change.
    expect(await change("ben", 2)).toMatchObject({
      status: "changed",
      message: { seq: 2, version: 2 },
    });
    expect(await change("ben", 1, "Drei")).toEqual({
      status: "version_conflict",
      currentVersion: 2,
    });
    expect(await remove("anna", 1)).toEqual({
      status: "version_conflict",
      currentVersion: 2,
    });
    expect(await remove("anna", 2)).toMatchObject({
      status: "deleted",
      message: {
        body: null,
        position: 1,
        seq: 3,
        version: 3,
        deletedAt: expect.any(String),
      },
    });
    expect(await change("ben", 3)).toEqual({ status: "already_deleted" });
    expect(await remove("ben", 3)).toEqual({ status: "already_deleted" });
    // Neither the text nor the one before is anywhere.
    expect(
      sql(
        `SELECT count(*) FROM app.chat_message m WHERE m.channel_id = '${id}' AND m::text ~ 'Eins|Zwei'`,
      ),
    ).toBe("0");
    // Whoever is a manager no longer deletes only its own.
    const { id: next } = await written("ben", id);
    await changeChatManager(as("anna"), ws.own, id, ids.cara, true);
    await changeChatManager(as("anna"), ws.own, id, ids.anna, false);
    expect(await deleteChatMessage(as("anna"), ws.own, id, next, 1)).toEqual(
      FORBIDDEN,
    );
  });

  it("stay readable in the archive, where nobody writes", async () => {
    const { id } = await filled("anna", "open", ["ben"]);
    const message = await written("anna", id, "Alt");
    await changeChatChannel(as("anna"), ws.own, id, {
      version: 1,
      archived: true,
    });
    expect(await write("anna", id)).toEqual(ARCHIVED);
    expect(
      await changeChatMessage(as("anna"), ws.own, id, message.id, {
        version: 1,
        body: "x",
      }),
    ).toEqual(ARCHIVED);
    expect(
      await deleteChatMessage(as("anna"), ws.own, id, message.id, 1),
    ).toEqual(ARCHIVED);
    // What was written before is there all the same.
    expect(await write("anna", id, "Alt", message.id)).toEqual({
      status: "existing",
      message,
    });
    expect(await texts(as("cara"), id)).toEqual(["Alt"]);
    expect(await readChatChannel(as("ben"), ws.own, id, 1)).toMatchObject({
      status: "read",
      channel: { unread: 0 },
    });
    await changeChatChannel(as("anna"), ws.own, id, {
      version: 2,
      archived: false,
    });
    expect(await write("ben", id)).toMatchObject({ status: "created" });
  });

  it("go into the trash with it, come back and end with its time", async () => {
    const { id } = await filled("anna", "open", ["ben"]);
    const message = await written("anna", id, "Alt");
    await deleteChatChannel(as("anna"), ws.own, id, 1);
    await expectNothing(as("anna"), id, message.id);
    await restoreChatChannel(as("anna"), ws.own, id, 2);
    expect(await texts(as("anna"), id)).toEqual(["Alt"]);
    expect(await unread("ben", id)).toBe(1);

    await deleteChatChannel(as("anna"), ws.own, id, 3);
    // More than the worker deletes at once.
    admin(`UPDATE app.chat_channel SET deleted_at = now() - interval '31 days' WHERE id = '${id}';
INSERT INTO app.chat_message (id, channel_id, position, seq, body) SELECT gen_random_uuid(), '${id}', n, n, 'x' FROM generate_series(2, 5000) n;`);
    let steps = 0;
    await purgeChatChannels(() => ++steps > 2);
    expect(
      Number(
        sql(`SELECT count(*) FROM app.chat_message WHERE channel_id = '${id}'`),
      ),
    ).toBeGreaterThan(0);
    await purgeChatChannels(() => false);
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.chat_channel WHERE id = '${id}') + (SELECT count(*) FROM app.chat_message WHERE channel_id = '${id}')
              + (SELECT count(*) FROM app.chat_head WHERE channel_id = '${id}')`,
      ),
    ).toBe("0");
  });
});

describe("the messages of a private channel", () => {
  it("are there only for those who were invited", async () => {
    const { id } = await filled("anna", "private", ["guest"]);
    const message = await written("anna", id, "Geheim");
    expect(await texts(as("guest"), id)).toEqual(["Geheim"]);
    expect(await write("guest", id)).toMatchObject({ status: "created" });
    for (const who of [
      as("owner"),
      as("ben"),
      as("outsider"),
      as("instance"),
      agent,
    ]) {
      await expectNothing(who, id, message.id);
    }
    await leaveChatChannel(as("guest"), ws.own, id);
    await expectNothing(as("guest"), id, message.id);
  });

  it("do not show in what a taken id is answered", async () => {
    const { id: secret } = await filled("anna", "private");
    const { id: open } = await filled("anna", "open", ["ben"]);
    const hidden = await written("anna", secret, "Geheim");
    const visible = await written("anna", open);
    const taken = { status: "id_taken" };
    expect(await write("ben", open, "x", hidden.id)).toEqual(taken);
    expect(await write("ben", open, "x", visible.id)).toEqual(taken);
    // Also for who wrote it, but elsewhere.
    expect(await write("anna", open, "x", hidden.id)).toEqual(taken);
    expect(await write("ben", secret, "x", hidden.id)).toEqual(NOT_FOUND);
    // It left no gap.
    await written("ben", open);
    expect(numbers(open)).toBe("1 2");
  });
});

describe("writing", () => {
  it("does nothing the second time, whatever has happened to the message", async () => {
    const { id } = await filled("anna", "open", ["ben"]);
    const message = randomUUID();
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => write("anna", id, "Einmal", message)),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([
      "created",
      ...Array.from({ length: 5 }, () => "existing"),
    ]);
    expect(numbers(id)).toBe("1");
    await changeChatMessage(as("anna"), ws.own, id, message, {
      version: 1,
      body: "Anders",
    });
    expect(await write("anna", id, "Einmal", message)).toMatchObject({
      status: "existing",
      message: { body: "Anders", version: 2 },
    });
    await deleteChatMessage(as("anna"), ws.own, id, message, 2);
    expect(await write("anna", id, "Einmal", message)).toMatchObject({
      status: "existing",
      message: { body: null, version: 3 },
    });
    expect(numbers(id)).toBe("3");
    // Also after leaving, as long as the channel can be read.
    await leaveChatChannel(as("anna"), ws.own, id);
    expect(await write("anna", id, "Einmal", message)).toMatchObject({
      status: "existing",
    });
  });

  it("numbers without a gap, and a reader that goes on by its cursor misses nothing", async () => {
    const { id } = await filled("anna", "open", ["ben", "cara"]);
    const first = await written("anna", id);
    let after = 0;
    let isOver = false;
    const read = new Map<string, string | null>();
    const reading = (async () => {
      for (;;) {
        const isLast = isOver;
        const result = await listChatMessageChanges(as("owner"), ws.own, id, {
          after,
          limit: 3,
        });
        if (result.status !== "ok") throw new Error(result.status);
        for (const { id: message, seq, body } of result.items) {
          expect(seq).toBeGreaterThan(after);
          read.set(message, body);
        }
        after = result.seq;
        if (isLast && !result.hasMore) return;
      }
    })();
    const writers = ["anna", "ben", "cara"] as const;
    await Promise.all([
      ...Array.from({ length: 18 }, (_, i) => written(writers[i % 3]!, id)),
      changeChatMessage(as("anna"), ws.own, id, first.id, {
        version: 1,
        body: "Anders",
      }),
    ]);
    const last = await written("ben", id);
    await deleteChatMessage(as("ben"), ws.own, id, last.id, 1);
    isOver = true;
    await reading;

    expect(after).toBe(22);
    expect(read.size).toBe(20);
    expect(read.get(first.id)).toBe("Anders");
    expect(read.get(last.id)).toBeNull();
    const all = await listChatMessages(as("owner"), ws.own, id, {
      limit: 100,
      before: null,
    });
    expect(all!.seq).toBe(22);
    expect(
      all!.items
        .map(({ position }) => position)
        .reverse()
        .join(" "),
    ).toBe(upTo(20));
    // The times are in the order of the places.
    const times = all!.items.map(({ createdAt }) => createdAt);
    expect(times).toEqual([...times].sort().reverse());
    expect(
      sql(
        `SELECT last_position, last_seq FROM app.chat_head WHERE channel_id = '${id}'`,
      ),
    ).toBe("20|22");
  });

  it("waits for nobody who changes something else in the workspace, and records nothing there", async () => {
    const { id } = await filled("anna", "open", ["ben"]);
    const before = recorded();
    const session = databaseSession();
    try {
      await session.run(
        `BEGIN; SELECT 1 FROM app.change_head WHERE workspace_id = '${ws.own}' FOR UPDATE; SELECT 1 FROM app.chat_channel WHERE id = '${id}' FOR NO KEY UPDATE;`,
      );
      const message = await written("ben", id);
      await changeChatMessage(as("ben"), ws.own, id, message.id, {
        version: 1,
        body: "Anders",
      });
      await readChatChannel(as("anna"), ws.own, id, 1);
      await deleteChatMessage(as("anna"), ws.own, id, message.id, 2);
    } finally {
      await session.end();
    }
    expect(recorded()).toBe(before);
  });

  it("costs the same with two members and with two hundred", async () => {
    const crowd = Array.from({ length: 200 }, () => randomUUID());
    passing.push(...crowd);
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified) SELECT id, 'x', id || '@qatlas-one.test', true FROM unnest(ARRAY[${list(crowd)}]::uuid[]) id;
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) SELECT '${ws.own}', id, ${role("member")} FROM unnest(ARRAY[${list(crowd)}]::uuid[]) id;`);
    const small = await filled("anna", "open", ["ben"]);
    const large = await filled("anna", "open", ["ben"]);
    admin(
      `INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id) SELECT '${large.id}', '${ws.own}', id FROM unnest(ARRAY[${list(crowd)}]::uuid[]) id;`,
    );
    for (const { id } of [small, large]) {
      const changed = await withActingAccount(as("anna"), async (client) => {
        await client.query("SELECT app.write_chat_message($1, $2, 'x')", [
          randomUUID(),
          id,
        ]);
        const { rows } = await client.query<{ tables: string }>(
          `SELECT string_agg(relname || ' ' || n_tup_ins || ' ' || n_tup_upd, ', ' ORDER BY relname) AS tables
             FROM pg_stat_xact_user_tables WHERE n_tup_ins + n_tup_upd + n_tup_del > 0`,
        );
        return rows[0]!.tables;
      });
      expect(changed).toBe(
        "chat_head 0 1, chat_message 1 0, chat_search_entry 1 0",
      );
    }
  });
});

describe("closing a channel while somebody writes", () => {
  /** Runs act while anna has written but not committed, and waits until it waits for that. */
  async function duringWriting<T>(channel: string, act: () => Promise<T>) {
    let acted!: Promise<T>;
    await withActingAccount(as("anna"), async (client) => {
      await client.query("SELECT app.write_chat_message($1, $2, 'x')", [
        randomUUID(),
        channel,
      ]);
      acted = act();
      expect(await isWaiting(channel)).toBe("1");
    });
    return acted;
  }

  it("waits for the message and lets no later one through", async () => {
    const archived = await filled("anna", "open", ["ben"]);
    expect(
      await duringWriting(archived.id, () =>
        changeChatChannel(as("owner"), ws.own, archived.id, {
          version: 1,
          archived: true,
        }),
      ),
    ).toMatchObject({ status: "changed" });
    expect(await write("anna", archived.id)).toEqual(ARCHIVED);

    const deleted = await filled("anna", "open", ["ben"]);
    expect(
      await duringWriting(deleted.id, () =>
        deleteChatChannel(as("owner"), ws.own, deleted.id, 1),
      ),
    ).toEqual({ status: "deleted" });
    expect(await write("anna", deleted.id)).toEqual(NOT_FOUND);

    // The last one leaves, and the channel goes into the trash.
    const left = await filled("anna", "private");
    expect(
      await duringWriting(left.id, () =>
        leaveChatChannel(as("anna"), ws.own, left.id),
      ),
    ).toEqual({ status: "ended" });
    expect(await write("anna", left.id)).toEqual(NOT_FOUND);
    for (const { id } of [archived, deleted, left]) {
      expect(numbers(id)).toBe("1");
    }
  });

  it("refuses the message that waited for it", async () => {
    const { id } = await filled("anna", "open", ["ben", "cara"]);
    const session = databaseSession();
    const during = async (statement: string, n: Name) => {
      await session.run(`BEGIN; ${statement}`);
      const writing = write(n, id);
      expect(await isWaiting(id)).toBe("1");
      await session.run("COMMIT;");
      return writing;
    };
    try {
      expect(
        await during(
          `DELETE FROM app.chat_channel_member WHERE channel_id = '${id}' AND user_id = '${ids.ben}';`,
          "ben",
        ),
      ).toEqual(NOT_JOINED);
      expect(
        await during(
          `UPDATE app.chat_channel SET archived_at = now() WHERE id = '${id}';`,
          "cara",
        ),
      ).toEqual(ARCHIVED);
    } finally {
      await session.end();
    }
    expect(numbers(id)).toBe("");
  });
});

describe("reading on", () => {
  it("pages backwards while others write", async () => {
    const { id } = await filled("anna", "open");
    for (const body of ["1", "2", "3", "4", "5"])
      await written("anna", id, body);
    const page = (before: number | null) =>
      listChatMessages(as("ben"), ws.own, id, { limit: 2, before });
    const first = (await page(null))!;
    await written("anna", id, "6");
    const second = (await page(first.next))!;
    const third = (await page(second.next))!;
    expect(
      [first, second, third].map(({ items }) => items.map(({ body }) => body)),
    ).toEqual([["5", "4"], ["3", "2"], ["1"]]);
    expect(third.next).toBeNull();

    // From the first page on nothing is missed.
    const changes = await listChatMessageChanges(as("ben"), ws.own, id, {
      after: first.seq,
      limit: 10,
    });
    expect(changes).toMatchObject({
      status: "ok",
      items: [{ body: "6" }],
      seq: 6,
      hasMore: false,
    });
    expect(
      await listChatMessageChanges(as("ben"), ws.own, id, {
        after: null,
        limit: 10,
      }),
    ).toEqual({
      status: "ok",
      items: [],
      seq: 6,
      hasMore: false,
      expiredBefore: null,
    });
    // Ahead of the sequence, as after a backup was restored.
    expect(
      await listChatMessageChanges(as("ben"), ws.own, id, {
        after: 7,
        limit: 10,
      }),
    ).toEqual({ status: "expired" });
    expect(await listChatHeads(as("ben"), ws.own)).toContainEqual({
      channelId: id,
      seq: 6,
      // Not in it.
      readPosition: null,
    });
  });

  it("names a deleted account no longer", async () => {
    const account = randomUUID();
    passing.push(account);
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${account}', 'Erika', '${account}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${account}', ${role("member")});`);
    const { id } = await filled("anna", "open", ["ben"]);
    await joinChatChannel({ accountId: account }, ws.own, id);
    await write({ accountId: account }, id, "Bleibt");
    expect(
      acting(
        as("instance"),
        `SELECT app.delete_account('${account}') ->> 'status';`,
      ),
    ).toBe("deleted");
    const { items } = (await listChatMessages(as("ben"), ws.own, id, {
      limit: 10,
      before: null,
    }))!;
    expect(items).toEqual([
      expect.objectContaining({
        body: "Bleibt",
        author: expect.objectContaining({
          account: { id: account, name: "Gelöschtes Konto" },
        }),
      }),
    ]);
    expect(await unread("ben", id)).toBe(1);
    expect(await write({ accountId: account }, id)).toEqual(NOT_FOUND);
  });
});

describe("what is unread", () => {
  it("counts the messages of others since the last one that was read", async () => {
    const { id } = await filled("anna", "open", ["ben"]);
    const [one, two] = [await written("anna", id), await written("anna", id)];
    await written("ben", id);
    await written("anna", id);
    expect(await unread("ben", id)).toBe(3);
    expect(await unread("anna", id)).toBe(1);
    const read = async (n: Name, position: number) => {
      const result = await readChatChannel(as(n), ws.own, id, position);
      if (result.status !== "read") throw new Error(result.status);
      return [result.channel.readPosition, result.channel.unread];
    };
    expect(await read("ben", 1)).toEqual([1, 2]);
    // A change does not make it unread again, and what is deleted does not count.
    await changeChatMessage(as("anna"), ws.own, id, one.id, {
      version: 1,
      body: "Anders",
    });
    expect(await unread("ben", id)).toBe(2);
    await deleteChatMessage(as("anna"), ws.own, id, two.id, 1);
    expect(await unread("ben", id)).toBe(1);
    // Neither back nor beyond the end.
    expect(await read("ben", 0)).toEqual([1, 1]);
    expect(await read("ben", 1_000_000)).toEqual([4, 0]);
    expect(await read("ben", 2)).toEqual([4, 0]);
    await written("anna", id);
    const channels = await listChatChannels(as("ben"), ws.own, {
      limit: 1000,
      after: null,
    });
    expect(channels!.items.find((it) => it.id === id)).toMatchObject({
      readPosition: 4,
      unread: 1,
    });
    expect(
      await listChatReadStates(as("ben"), ws.own, [id, randomUUID()]),
    ).toEqual([
      {
        channelId: id,
        readPosition: 4,
        lastPosition: 5,
        unread: 1,
        hidden: false,
        notify: "mentions",
        counts: true,
      },
    ]);
    // Nobody else learns of it, and nobody sets it for somebody else.
    expect(
      acting(
        as("ben"),
        `UPDATE app.chat_channel_member SET read_position = 0 WHERE channel_id = '${id}';`,
      ),
    ).toContain("permission denied");
  });

  it("tells the database only who has read and where, and only when that is news", async () => {
    const { id } = await filled("anna", "private", ["ben"]);
    const { body } = await written("anna", id, "Vertraulich");
    const read = (position: number) =>
      `UPDATE app.chat_channel_member SET read_position = ${position} WHERE channel_id = '${id}' AND user_id = '${ids.ben}';`;
    const out = psqlSession(
      "postgres",
      `LISTEN buketz_chat_reads;\n${read(1)}\n${read(1)}\nSELECT 1;`,
    );
    expect(out.match(/Asynchronous notification/g)).toHaveLength(1);
    expect(out).toContain(
      `"buketz_chat_reads" with payload "${ids.ben} ${id}"`,
    );
    expect(out).not.toContain(body);
    // Whoever is not in it learns nothing about it, nor does a token.
    for (const who of [as("owner"), agent]) {
      expect(await listChatReadStates(who, ws.own, [id])).toEqual([]);
    }
  });

  it("begins with what comes after joining, inviting or coming back", async () => {
    const { id } = await filled("anna", "open");
    await written("anna", id);
    await joinChatChannel(as("ben"), ws.own, id);
    await inviteToChatChannel(as("anna"), ws.own, id, ids.guest);
    for (const n of ["ben", "guest"] as const) {
      expect(await unread(n, id), n).toBe(0);
    }
    await written("anna", id);
    expect(await unread("ben", id)).toBe(1);
    await leaveChatChannel(as("ben"), ws.own, id);
    expect(await unread("ben", id)).toBeNull();
    await joinChatChannel(as("ben"), ws.own, id);
    expect(await unread("ben", id)).toBe(0);

    const { id: alone } = await filled("anna", "private", ["ben"]);
    await written("ben", alone);
    await leaveChatChannel(as("ben"), ws.own, alone);
    await leaveChatChannel(as("anna"), ws.own, alone);
    expect(
      await restoreChatChannel(as("anna"), ws.own, alone, 2),
    ).toMatchObject({ status: "restored", channel: { unread: 0 } });
  });
});
