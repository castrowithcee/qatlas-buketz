import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeChatChannel,
  changeChatMessage,
  createChatChannel,
  deleteChatChannel,
  deleteChatMessage,
  inviteToChatChannel,
  leaveChatChannel,
  openChatConversation,
  restoreChatChannel,
  setChatReaction,
  switchPlaceChat,
  writeChatMessage,
  writeChatReply,
  type ChatChannelKind,
} from "@/lib/chat";
import {
  getChannelChoices,
  search,
  SEARCH_MAX_COUNT,
  type SearchCursor,
  type SearchFilter,
  type SearchHit,
  type SearchPage,
} from "@/lib/search";
import { createTask } from "@/lib/tasks";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlConnection, psqlSession, waitFor } from "./stack";

// Messages as hits of the search: who finds what, and that nothing tells of what somebody may not read. The operations
// run against the runtime role through psql-db.ts, accounts and places are made with SQL. The same over HTTP is in
// chat-messages-api.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, in no private channel
  "anna",
  "ben",
  "cara",
  "leaver",
  "guest",
  "outsider", // owner of the other workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const token = { id: randomUUID(), ...createApiTokenValue() };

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
ROLLBACK;`,
  );
const join = (n: Name, key = "member") =>
  admin(
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids[n]}', ${role(key)});`,
  );
const leave = (n: Name) =>
  admin(
    `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
  );

async function filled(n: Name, kind: ChatChannelKind, others: Name[] = []) {
  const result = await createChatChannel(as(n), ws.own, {
    name: `Kelter ${kind}`,
    kind,
  });
  if (result.status !== "created") throw new Error(result.status);
  for (const other of others) {
    const invited = await inviteToChatChannel(
      as(n),
      ws.own,
      result.channel.id,
      ids[other],
    );
    expect(invited).toEqual({ status: "invited" });
  }
  return result.channel.id;
}
async function conversation(n: Name, other: Name) {
  const result = await openChatConversation(as(n), ws.own, ids[other]);
  if (result.status !== "opened") throw new Error(result.status);
  return result.conversation.id;
}
async function written(
  n: Name,
  channel: string,
  body: string,
  thread?: string,
): Promise<string> {
  const message = { id: randomUUID(), body };
  const result = thread
    ? await writeChatReply(as(n), ws.own, channel, thread, message)
    : await writeChatMessage(as(n), ws.own, channel, message);
  if (result.status !== "created") throw new Error(result.status);
  return message.id;
}
/** As if it had been written then. */
const dated = (id: string, at: string) =>
  admin(`UPDATE app.chat_message SET created_at = '${at}' WHERE id = '${id}';
UPDATE app.chat_search_entry SET created_at = '${at}' WHERE message_id = '${id}';`);
const versionOf = (channel: string) =>
  Number(sql(`SELECT version FROM app.chat_channel WHERE id = '${channel}'`));

const find = (
  who: Name | Actor,
  text: string,
  filter: SearchFilter = {},
  after: SearchCursor | null = null,
  limit = 50,
) =>
  search(typeof who === "string" ? as(who) : who, {
    text,
    filter,
    limit,
    after,
    counts: after === null,
  });
/** The ids of the messages, the last one first. */
const messages = async (
  who: Name | Actor,
  text: string,
  filter?: SearchFilter,
) =>
  (await find(who, text, filter)).items
    .filter(({ kind }) => kind === "message")
    .map(({ id }) => id);
/** A word that is nowhere else, nor like another one: the search corrects words of other things. */
const newWord = () =>
  `wort${randomBytes(6)
    .toString("hex")
    .replace(/\d/g, (digit) => "ghijklmnop"[Number(digit)]!)}`;
const NONE = { count: 0, more: false };

beforeAll(() => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const inside = (n: Name, key: string) =>
    `('${project}', '${ws.own}', 'project', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-chatsearch-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'ChatSearch 1 ${run}'), ('${ws.other}', 'ChatSearch 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    ...(["anna", "ben", "cara", "leaver"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.own, "guest", "guest"),
    member(ws.other, "outsider", "owner"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'Weinlese');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[inside("anna", "project_manager"), inside("ben", "project_viewer"), inside("guest", "project_viewer")].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${token.id}', '${ids.anna}', 'chatsearch ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() => {
  vi.unstubAllEnvs();
  admin(`DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});`);
});

describe("a message", () => {
  it("of a year ago is found by two words and the person, and says where it stands", async () => {
    const [one, two] = [newWord(), newWord()];
    const channel = await filled("anna", "private", ["ben"]);
    const old = await written(
      "ben",
      channel,
      `Wir nehmen den ${one} von der Kellerei, der ${two} bleibt.`,
    );
    dated(old, "2025-12-28T23:30:00Z");
    await written("anna", channel, `${one} und ${two}`);
    await written("ben", channel, `nur ${one}`);

    const filter = { person: [ids.ben] };
    const page = await find("anna", `${one} ${two}`, filter);
    expect(page.counts!.message).toEqual({ count: 1, more: false });
    expect(page.next).toBeNull();
    expect(page.items).toHaveLength(1);
    const [hit] = page.items as [SearchHit];
    expect(hit).toMatchObject({
      kind: "message",
      id: old,
      title: "Kelter private",
      titleMatches: [],
      workspace: { id: ws.own },
      place: null,
      updatedOn: "2025-12-28",
      updatedAt: "2025-12-28T23:30:00.000Z",
      person: { type: "account", account: { id: ids.ben, name: "ben" } },
      deletion: null,
      message: {
        channel: {
          id: channel,
          name: "Kelter private",
          kind: "private",
          archived: false,
        },
        threadId: null,
        sentAt: "2025-12-28T23:30:00.000Z",
      },
    });
    const { text, matches } = hit.excerpt!;
    expect(matches.map(([from, to]) => text.slice(from, to))).toEqual([
      one,
      two,
    ]);
    // The day is that of UTC, as everywhere in the search.
    const within = (from?: string, until?: string) =>
      messages("anna", `${one} ${two}`, { ...filter, from, until });
    expect(await within("2025-12-28", "2025-12-28")).toEqual([old]);
    expect(await within("2025-12-29")).toEqual([]);
    expect(await within(undefined, "2025-12-27")).toEqual([]);
    // Without a text as well.
    expect(
      await messages("anna", "", { ...filter, until: "2025-12-31" }),
    ).toEqual([old]);
    expect(
      await messages("anna", "", { channel: [channel], until: "2025-12-31" }),
    ).toEqual([old]);
  });

  it("is found anew as soon as it is changed and no longer once it is deleted", async () => {
    const [before, now] = [newWord(), newWord()];
    const channel = await filled("anna", "open", ["ben"]);
    const id = await written("anna", channel, before);
    await setChatReaction(as("ben"), ws.own, channel, id, {
      emoji: "👍",
      reacted: true,
    });
    expect(await messages("cara", before)).toEqual([id]);
    const changed = await changeChatMessage(as("anna"), ws.own, channel, id, {
      version: 1,
      body: now,
    });
    expect(changed.status).toBe("changed");
    expect(await messages("cara", before)).toEqual([]);
    expect(await messages("cara", now)).toEqual([id]);

    const deleted = await deleteChatMessage(as("anna"), ws.own, channel, id, 2);
    expect(deleted.status).toBe("deleted");
    const { items, counts } = await find("anna", now);
    expect(items).toEqual([]);
    expect(counts!.message).toEqual(NONE);
    expect(await messages("anna", "", { channel: [channel] })).toEqual([]);
    expect(
      sql(
        `SELECT count(*) FROM app.chat_search_entry WHERE message_id = '${id}'`,
      ),
    ).toBe("0");
  });

  it("is found with its thread, also from the search in its channel", async () => {
    const word = newWord();
    const channel = await filled("anna", "open", ["ben"]);
    const root = await written("anna", channel, "Worum es geht");
    const reply = await written("ben", channel, `Dazu ${word}`, root);
    const page = await find("anna", word, { channel: [channel] });
    expect(page.items).toMatchObject([
      { id: reply, message: { threadId: root, channel: { id: channel } } },
    ]);
    // Nothing else is asked for then.
    expect(
      Object.entries(page.counts!).filter(([, { count }]) => count > 0),
    ).toEqual([["message", { count: 1, more: false }]]);
    const other = await filled("anna", "open");
    expect(await messages("anna", word, { channel: [other] })).toEqual([]);
    expect(await messages("anna", word, { channel: [] })).toEqual([]);
  });

  it("is found by the name of whom it mentions, and never by where a link leads", async () => {
    const word = newWord();
    const channel = await filled("anna", "open", ["ben"]);
    const target = randomUUID();
    const body = `[@ben](qatlas-one:account/${ids.ben}) sieh https://qatlas-one.test/workspaces/${ws.own}/projekte/${project}/aufgaben/${target}, [${word}](/workspaces/${ws.own}/wissen/${target}) :ref[]{task="${target}"}`;
    const id = await written("anna", channel, body);
    const inside = { channel: [channel] };
    for (const text of ["ben", "@ben sieh", word]) {
      expect(await messages("cara", text, inside), text).toEqual([id]);
    }
    for (const text of [target, target.slice(0, 8), "wissen", "aufgaben"]) {
      expect(await messages("cara", `"${text}"`, inside), text).toEqual([]);
    }
    const [hit] = (await find("cara", word, inside)).items;
    expect(hit!.excerpt!.text).toBe(`@ben sieh […] [${word}]([…]) […]`);
  });

  it("takes the whole search language, but corrects no word", async () => {
    const channel = await filled("anna", "open");
    const own = newWord();
    const one = await written(
      "anna",
      channel,
      `${own} Die Rechnungen der Kellerei sind da`,
    );
    const two = await written(
      "anna",
      channel,
      `${own} Kellerei der Rechnung wegen angerufen`,
    );
    admin(
      `INSERT INTO app.search_synonym (workspace_id, terms, keys) VALUES ('${ws.own}', ARRAY['Rechnung', 'Faktura${own}'], '{}');`,
    );
    for (const [text, expected] of [
      ["Rechnung", [two, one]],
      ["=Rechnung", [two]],
      ['"Rechnungen der Kellerei"', [one]],
      ['"der Rechnung"', [two]],
      ['!"der Rechnung"', [one]],
      ["contains:echnunge", [one]],
      ["!contains:echnunge", [two]],
      ["Kellerei !angerufen", [one]],
      ["!angerufen", [one]],
      ["angerufen | =Rechnungen", [two, one]],
      ["fehlt | !angerufen", [one]],
      ["fehlt | contains:ngeruf", [two]],
      [`Faktura${own}`, [two, one]],
      ["die Kellerei", [two, one]],
      ["Kellerie", []],
      ["fehlt", []],
      ["!", []],
    ] as const) {
      expect(
        await messages("anna", `${text === "!" ? "" : `${own} `}${text}`, {
          channel: [channel],
        }),
        text,
      ).toEqual(expected);
    }
    const [hit] = (
      await find("anna", `Faktura${own} ${own}`, { channel: [channel] })
    ).items;
    const { text, matches } = hit!.excerpt!;
    expect(matches.map(([from, to]) => text.slice(from, to))).toEqual([
      own,
      "Rechnung",
    ]);
    // What a message does not have, and what this one is not.
    for (const filter of [
      { titleOnly: true },
      { deleted: true },
      { shared: true },
      { status: [randomUUID()] },
      { label: [randomUUID()] },
      { agent: ["me"] },
      { page: [randomUUID()] },
      { workspace: [ws.other] },
      { place: [project] },
      { person: [ids.ben] },
      { archived: true },
    ] satisfies SearchFilter[]) {
      const { items, counts } = await find("anna", own, filter);
      expect(items, JSON.stringify(filter)).toEqual([]);
      expect(counts!.message, JSON.stringify(filter)).toEqual(NONE);
    }
  });

  it("comes behind everything else, page by page, and is counted up to a limit", async () => {
    const word = newWord();
    const channel = await filled("anna", "private");
    const sent: string[] = [];
    for (let i = 0; i < 5; i++) {
      sent.unshift(await written("anna", channel, `${word} ${i}`));
    }
    const tasks: string[] = [];
    for (let i = 0; i < 2; i++) {
      const made = await createTask(as("anna"), project, {
        title: `${word} ${i}`,
      });
      if (made.status !== "created") throw new Error(made.status);
      tasks.unshift(made.task.id);
    }
    // One of the pages ends right between the two.
    for (const limit of [1, 2, 3, 50]) {
      const found: string[] = [];
      let after: SearchCursor | null = null;
      do {
        const page: SearchPage = await find("anna", word, {}, after, limit);
        expect(page.items.length).toBeLessThanOrEqual(limit);
        if (!after) {
          expect(page.counts).toMatchObject({
            task: { count: 2, more: false },
            message: { count: 5, more: false },
          });
        }
        found.push(...page.items.map(({ id }) => id));
        after = page.next;
      } while (after);
      expect(found, String(limit)).toEqual([...tasks, ...sent]);
    }
    const only = await find("anna", word, { kind: ["message"] }, null, 2);
    expect(only.items.map(({ id }) => id)).toEqual(sent.slice(0, 2));
    expect(only.counts!.task.count).toBe(2);
    const without = await find("anna", word, { kind: ["task"] }, null, 2);
    expect(without.items.map(({ id }) => id)).toEqual(tasks);
    expect(without.next).toBeNull();
    expect(without.counts!.message.count).toBe(5);

    admin(`INSERT INTO app.chat_message (id, channel_id, position, seq, created_by, body)
  SELECT gen_random_uuid(), '${channel}', n, n, '${ids.anna}', '${word}' FROM generate_series(1000, ${1000 + SEARCH_MAX_COUNT}) n;`);
    for (const text of [word, "", "!fehlt"]) {
      const { counts } = await find("anna", text, { channel: [channel] });
      expect(counts!.message).toEqual({ count: SEARCH_MAX_COUNT, more: true });
    }
    // Then beside the tasks they are only counted, and the last ones come once there is room for them.
    const other = await written("anna", channel, "ganz anders");
    const last = await written("anna", channel, `${word} zuletzt`);
    const found: string[] = [];
    let after: SearchCursor | null = null;
    for (const limit of [1, 3, 2]) {
      const page: SearchPage = await find("anna", word, {}, after, limit);
      expect(page.items).toHaveLength(limit);
      if (!after) {
        expect(page.counts).toMatchObject({
          task: { count: 2, more: false },
          message: { count: SEARCH_MAX_COUNT, more: true },
        });
      }
      found.push(...page.items.map(({ id }) => id));
      after = page.next;
    }
    const all = sql(
      `SELECT string_agg(id::text, ' ' ORDER BY created_at DESC, id DESC) FROM app.chat_message WHERE channel_id = '${channel}'`,
    ).split(" ");
    expect(all.slice(0, 2)).toEqual([last, other]);
    const hits = all.filter((id) => id !== other);
    expect(found).toEqual([...tasks, ...hits.slice(0, 4)]);
    const first = await find("anna", word, {}, null, 3);
    expect(first.items.map(({ id }) => id)).toEqual([...tasks, last]);
    const inside = { channel: [channel] };
    expect(await messages("anna", word, inside)).toEqual(hits.slice(0, 50));
    expect(await messages("anna", "!fehlt", inside)).toEqual(all.slice(0, 50));
    expect(await messages("anna", `${word} !zuletzt`, inside)).toEqual(
      hits.slice(1, 51),
    );
    // Only few are left, however many rows there are.
    const left = await find("anna", `!${word}`, inside);
    expect(left.items.map(({ id }) => id)).toEqual([other]);
    expect(left.counts!.message).toEqual({ count: 1, more: false });

    // None of the ways to so many hits leaves the channels that somebody reads.
    const open = await filled("anna", "open");
    const shown = await written("anna", open, `${word} offen`);
    for (const text of [word, `${word} !zuletzt`, `!anders ${word}`]) {
      for (const filter of [{}, { kind: ["message" as const] }]) {
        const { items, counts } = await find("owner", text, filter);
        const own = items.filter(({ kind }) => kind === "message");
        expect(
          own.map(({ id }) => id),
          text,
        ).toEqual([shown]);
        expect(counts!.message, text).toEqual({ count: 1, more: false });
      }
    }
    const rest = await find("owner", "!fehlt", { kind: ["message"] });
    for (const { message } of rest.items) {
      expect(message!.channel.id).not.toBe(channel);
    }
  });
});

describe("what somebody may not read", () => {
  /** What the search and its filters say, whatever was asked. */
  const everything = async (
    who: Name | Actor,
    text: string,
    channel: string,
  ) => {
    const typo = text.slice(0, -2) + text.at(-1) + text.at(-2);
    return {
      all: await find(who, text),
      part: await find(who, `contains:${text.slice(2, -2)}`),
      typo: await find(who, typo),
      person: await find(who, text, { person: [ids.anna] }),
      channel: await find(who, text, { channel: [channel] }),
      any: await find(who, "", { channel: [channel] }),
      choices: await getChannelChoices(
        typeof who === "string" ? as(who) : who,
        [channel],
      ),
    };
  };

  it.each<[string, () => Promise<string>, (Name | "agent")[]]>([
    [
      "a private channel",
      () => filled("anna", "private", ["ben"]),
      ["owner", "cara", "guest", "outsider", "agent"],
    ],
    [
      "a direct conversation",
      () => conversation("anna", "ben"),
      ["owner", "cara", "guest", "outsider", "agent"],
    ],
    [
      "an open channel",
      () => filled("anna", "open", ["ben"]),
      ["guest", "outsider", "agent"],
    ],
    [
      "the channel of a project",
      async () => {
        const place = { kind: "project" as const, id: project };
        const result = await switchPlaceChat(as("anna"), place, true);
        if (result.status !== "switched") throw new Error(result.status);
        return result.chat.channel!.id;
      },
      ["cara", "outsider", "agent"],
    ],
  ])(
    "in %s is told by no hit, number, filter or word",
    async (_, make, others) => {
      const channel = await make();
      const word = newWord();
      const id = await written("anna", channel, `Geheim: ${word}`);
      expect(await messages("ben", word)).toEqual([id]);
      expect(await messages("ben", word, { channel: [channel] })).toEqual([id]);
      for (const n of others) {
        const who = n === "agent" ? agent : as(n);
        const told = await everything(who, word, channel);
        const { choices, ...pages } = told;
        for (const [asked, page] of Object.entries(pages)) {
          expect(page.items, `${n} ${asked}`).toEqual([]);
          expect(page.next, `${n} ${asked}`).toBeNull();
          expect(
            Object.values(page.counts!).every(
              ({ count, more }) => count === 0 && !more,
            ),
            `${n} ${asked}`,
          ).toBe(true);
        }
        expect(
          choices.map(({ id }) => id),
          n,
        ).not.toContain(channel);
        // Exactly as for one that does not exist, and for a word that nobody wrote.
        expect(await everything(who, word, randomUUID()), n).toEqual(told);
        expect(await everything(who, newWord(), channel), n).toEqual(told);
        // Nor past the operations.
        expect(
          acting(
            who,
            `SELECT count(*) FROM app.chat_search_entry WHERE channel_id = '${channel}';
SELECT app.search_messages('{"limit": 10, "counts": true, "channels": ["${channel}"]}');`,
          ),
          n,
        ).toBe('0\n{"hits": [], "count": 0, "marks": []}');
      }
      // Where the search for everything else looks for similar words.
      expect(
        sql(`SELECT count(*) FROM app.search_word WHERE word = '${word}'`),
      ).toBe("0");
    },
  );

  it("is not counted beside what one finds", async () => {
    const word = newWord();
    const open = await filled("anna", "open");
    const closed = await filled("anna", "private");
    const shown = await written("anna", open, word);
    for (let i = 0; i < 3; i++) await written("anna", closed, word);
    const { items, counts } = await find("owner", word);
    expect(items.map(({ id }) => id)).toEqual([shown]);
    expect(counts!.message).toEqual({ count: 1, more: false });
    expect((await find("anna", word)).counts!.message.count).toBe(4);
    expect(await messages("owner", word, { channel: [open, closed] })).toEqual([
      shown,
    ]);
  });

  it("begins and ends with being in the channel and in the workspace", async () => {
    const word = newWord();
    const closed = await filled("anna", "private", ["leaver", "guest"]);
    const open = await filled("anna", "open", ["leaver"]);
    const direct = await conversation("anna", "leaver");
    const ofClosed = await written("anna", closed, word);
    const ofOpen = await written("anna", open, word);
    const ofDirect = await written("anna", direct, word);
    expect(await messages("guest", word)).toEqual([ofClosed]);
    expect(await messages("leaver", word)).toEqual([
      ofDirect,
      ofOpen,
      ofClosed,
    ]);
    await leaveChatChannel(as("leaver"), ws.own, closed);
    expect(await messages("leaver", word)).toEqual([ofDirect, ofOpen]);
    leave("leaver");
    const { items, counts } = await find("leaver", word);
    expect(items).toEqual([]);
    expect(counts!.message).toEqual(NONE);
    join("leaver");
    expect(await messages("leaver", word)).toEqual([ofDirect, ofOpen]);
  });

  it("follows the archive, the trash and the end of a channel", async () => {
    const word = newWord();
    const channel = await filled("anna", "open");
    const id = await written("anna", channel, word);
    await changeChatChannel(as("anna"), ws.own, channel, {
      version: versionOf(channel),
      archived: true,
    });
    expect(await messages("cara", word)).toEqual([id]);
    expect(await messages("cara", word, { archived: true })).toEqual([id]);
    expect(await messages("cara", word, { archived: false })).toEqual([]);

    await deleteChatChannel(as("anna"), ws.own, channel, versionOf(channel));
    for (const n of ["anna", "cara"] as const) {
      expect((await find(n, word)).counts!.message, n).toEqual(NONE);
      expect(await messages(n, word, { channel: [channel] }), n).toEqual([]);
    }
    await restoreChatChannel(as("anna"), ws.own, channel, versionOf(channel));
    expect(await messages("cara", word)).toEqual([id]);

    admin(`DELETE FROM app.chat_channel WHERE id = '${channel}';`);
    expect(
      sql(
        `SELECT count(*) FROM app.chat_search_entry WHERE channel_id = '${channel}'`,
      ),
    ).toBe("0");
  });

  it("follows the place of its channel", async () => {
    const word = newWord();
    const place = { kind: "project" as const, id: project };
    const turn = async (enabled: boolean) => {
      const result = await switchPlaceChat(as("anna"), place, enabled);
      if (result.status !== "switched") throw new Error(result.status);
      return result.chat.channel!;
    };
    const { id: channel } = await turn(true);
    const id = await written("anna", channel, word);
    const page = await find("guest", word, { place: [project] });
    expect(page.items).toMatchObject([
      {
        id,
        place: {
          id: project,
          kind: "project",
          name: "Weinlese",
          archived: false,
        },
        message: { channel: { kind: "place" } },
      },
    ]);
    expect(await messages("ben", word, { place: [randomUUID()] })).toEqual([]);
    const archive = (to: string) =>
      admin(
        `UPDATE app.project SET archived_at = ${to} WHERE id = '${project}';`,
      );
    archive("now()");
    expect(await messages("ben", word, { archived: false })).toEqual([]);
    expect(await messages("ben", word, { archived: true })).toEqual([id]);
    archive("NULL");
    const entry = `WHERE place_id = '${project}' AND user_id = '${ids.ben}'`;
    admin(`DELETE FROM app.place_member ${entry};`);
    expect((await find("ben", word)).counts!.message).toEqual(NONE);
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${project}', '${ws.own}', 'project', '${ids.ben}', ${role("project_viewer")});`);
    expect(await messages("ben", word)).toEqual([id]);
    await turn(false);
    for (const n of ["anna", "ben"] as const) {
      expect((await find(n, word)).counts!.message, n).toEqual(NONE);
      expect(await messages(n, word, { channel: [channel] }), n).toEqual([]);
    }
  });
});

describe("the channels to choose from", () => {
  it("are the own ones and those asked for that the account may read", async () => {
    const own = await filled("cara", "private");
    const open = await filled("anna", "open");
    const closed = await filled("anna", "private");
    const direct = await conversation("cara", "ben");
    const offered = async (...asked: string[]) =>
      new Map(
        (await getChannelChoices(as("cara"), asked)).map((it) => [it.id, it]),
      );
    const before = await offered();
    expect(before.get(own)).toEqual({
      id: own,
      name: "Kelter private",
      isDirect: false,
      workspaceId: ws.own,
      archived: false,
    });
    expect(before.get(direct)).toMatchObject({ name: "ben", isDirect: true });
    expect(before.has(open)).toBe(false);
    const after = await offered(open, closed, randomUUID(), "unsinn");
    expect(after.has(open)).toBe(true);
    expect(after.size).toBe(before.size + 1);
  });
});

describe("the index", () => {
  const entry = (id: string) =>
    sql(
      `SELECT e::text FROM app.chat_search_entry e WHERE message_id = '${id}'`,
    );

  it("is filled by the worker for messages that are there already", async () => {
    const word = newWord();
    const channel = await filled("anna", "open", ["ben"]);
    const root = await written("anna", channel, `${word} oben`);
    const reply = await written("ben", channel, `${word} unten`, root);
    const deleted = await written("anna", channel, `${word} weg`);
    await deleteChatMessage(as("anna"), ws.own, channel, deleted, 1);
    const before = [entry(root), entry(reply)];
    admin(`DELETE FROM app.chat_search_entry WHERE channel_id = '${channel}';`);
    expect(await messages("ben", word)).toEqual([]);
    admin("SELECT app.request_chat_search_rebuild();");
    const left = await waitFor(
      async () => sql("SELECT count(*) FROM app.chat_search_rebuild"),
      (count) => count === "0",
      60_000,
      200,
    );
    expect(left).toBe("0");
    expect(await messages("ben", word)).toEqual([reply, root]);
    expect([entry(root), entry(reply)]).toEqual(before);
    expect(entry(deleted)).toBe("");
  });

  it("is what the restoration makes of the messages", async () => {
    const channel = await filled("anna", "open");
    const id = await written("anna", channel, newWord());
    const before = entry(id);
    admin(`UPDATE app.chat_search_entry SET plain = ' x ' WHERE message_id = '${id}';
BEGIN; SELECT app.rebuild_search_index(); COMMIT;`);
    expect(entry(id)).toBe(before);
    expect(sql("SELECT count(*) FROM app.chat_search_rebuild")).toBe("0");
  });

  it("brings no text back that is deleted meanwhile, and holds up no new message", async () => {
    const channel = await filled("anna", "open");
    const id = await written("anna", channel, newWord());
    const step = psqlConnection("postgres");
    let said = "";
    step.stdout!.on("data", (chunk: Buffer) => (said += chunk.toString()));
    // Only for this transaction, so that the worker does not take part.
    step.stdin!.write(`BEGIN;
INSERT INTO app.chat_search_rebuild (last_id)
  SELECT COALESCE((SELECT id FROM app.chat_message WHERE id < '${id}' ORDER BY id DESC LIMIT 1), '00000000-0000-0000-0000-000000000000');
SELECT 'more ' || app.rebuild_chat_search_step();\n`);
    await waitFor(
      async () => said,
      (text) => text.includes("more true"),
      10_000,
      50,
    );
    expect(said).toContain("more true");
    let isDeleted = false;
    const deletion = deleteChatMessage(as("anna"), ws.own, channel, id, 1).then(
      ({ status }) => {
        isDeleted = true;
        return status;
      },
    );
    const other = await filled("ben", "open");
    await written("ben", other, "wartet nicht");
    await sleep(500);
    expect(isDeleted).toBe(false);
    step.stdin!.write("DELETE FROM app.chat_search_rebuild; COMMIT;\n");
    expect(await deletion).toBe("deleted");
    step.stdin!.end();
    expect(entry(id)).toBe("");
  });

  it("is written by nobody else", () => {
    for (const statement of [
      "INSERT INTO app.chat_search_entry (message_id) VALUES (gen_random_uuid());",
      "UPDATE app.chat_search_entry SET plain = 'x';",
      "DELETE FROM app.chat_search_entry;",
      "SELECT * FROM app.chat_search_rebuild;",
      "SELECT app.request_chat_search_rebuild();",
    ]) {
      expect(acting(as("owner"), statement), statement).toContain(
        "permission denied",
      );
    }
    expect(
      acting(as("owner"), "SELECT app.rebuild_chat_search_step();"),
    ).toContain("only the worker does this");
  });
});
