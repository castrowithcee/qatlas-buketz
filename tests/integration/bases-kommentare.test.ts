import { randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  addBaseComment,
  changeBaseComment,
  changeBaseEntry,
  createBaseField,
  deleteBaseComment,
  deleteBaseEntry,
  deleteBaseField,
  deleteBaseTable,
  getBaseComment,
  getBaseTable,
  listBaseComments,
  previewBaseEntriesDeletion,
  previewBaseFieldDeletion,
  previewBaseTableDeletion,
  restoreBaseEntry,
  restoreBaseTable,
  seesBaseEntry,
  type BaseComment,
  type BaseEntryRef,
} from "@/lib/bases";
import {
  countUnreadNotifications,
  getNotification,
  getWatchState,
  listMentionable,
  listNotifications,
  markNotificationRead,
  removeNotification,
  setWatchState,
} from "@/lib/notifications";
import { mentionMarkdown } from "@/lib/notifications/rules";
import { createApiTokenValue } from "@/lib/tokens/token";
import { got } from "./bases-papierkorb-daten";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Comments on the entries of a base with mentions, watching and notifications. The operations run against
// the runtime role through psql-db.ts, what the database refuses by itself with SQL, the contract over
// HTTP. The notifications of comments come from the worker of the stack.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "editor",
  "commenter",
  "reader",
  "plain", // member of the workspace without a role in the base
  "outsider", // manages the base of another workspace
  "stranger", // of no workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
type Place = { workspace: string; base: string; table: string; field: string };
const newPlace = (workspace: string): Place => ({
  workspace,
  base: randomUUID(),
  table: randomUUID(),
  field: randomUUID(),
});
const main = newPlace(ws.own);
const second = newPlace(ws.own); // archived and deleted in a test, managed by the manager alone
const foreign = newPlace(ws.other);
const tokens = {
  commenter: { id: randomUUID(), ...createApiTokenValue() },
  editor: { id: randomUUID(), ...createApiTokenValue() },
  // Of the editor, for the second base only.
  narrow: { id: randomUUID(), ...createApiTokenValue() },
};
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const bot: Actor = {
  accountId: ids.commenter,
  tokenId: tokens.commenter.id,
};
const narrow: Actor = { accountId: ids.editor, tokenId: tokens.narrow.id };
const [manager, editor, commenter, reader] = [
  actor("manager"),
  actor("editor"),
  actor("commenter"),
  actor("reader"),
];
/** Everybody for whom nothing of the main base exists. */
const nobody = [actor("plain"), actor("outsider"), actor("stranger"), narrow];
const accounts = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
/** Statements of the runtime role for an actor, that stay when they succeed. */
const acting = ({ accountId, tokenId = "" }: Actor, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${statement}
COMMIT;`,
  );
const join = (n: Name, key: string, place = main) =>
  `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place.base}', '${place.workspace}', 'base', '${ids[n]}', ${role(key)});`;
const leave = (n: Name) =>
  `DELETE FROM app.place_member WHERE place_id = '${main.base}' AND user_id = '${ids[n]}';`;

function newEntry(place = main, name = "Barolo"): BaseEntryRef {
  const entryId = randomUUID();
  admin(`INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  VALUES ('${entryId}', '${place.workspace}', '${place.base}', '${place.table}', jsonb_build_object('${place.field}', '${name}'), 1);`);
  return { baseId: place.base, tableId: place.table, entryId };
}
const entryState = ({ entryId }: BaseEntryRef) =>
  sql(`SELECT e::text FROM app.base_entry e WHERE id = '${entryId}'`);

async function comment(
  who: Actor,
  ref: BaseEntryRef,
  body = "Text",
): Promise<BaseComment> {
  const result = await addBaseComment(who, ref, body);
  if (result.status !== "created") throw new Error(JSON.stringify(result));
  return result.comment;
}
const mention = (n: Name) => mentionMarkdown({ id: ids[n], name: n });
const page = { descending: false, limit: 50, after: null };

/** Waits until the worker has told of everything that the accounts of this file did. */
async function settle() {
  const count = (status: string) =>
    sql(`SELECT count(*) FROM app.job WHERE type = 'notifications.deliver' AND status IN (${status})
  AND payload ->> 'accountId' IN (${accounts})`);
  const left = await waitFor(
    async () => count("'queued', 'running'"),
    (value) => value === "0",
    60_000,
    100,
  );
  expect(left).toBe("0");
  expect(count("'failed'")).toBe("0");
}
/** What an account is told about the entry, the newest first. */
const told = async (who: Actor, { entryId }: BaseEntryRef) =>
  (await listNotifications(who, { limit: 100, after: null })).items.filter(
    ({ baseEntryId }) => baseEntryId === entryId,
  );
/** Who has notifications about the entry, as name:event:count. */
const audience = ({ entryId }: BaseEntryRef) =>
  sql(
    `SELECT account_id || ':' || event || ':' || count FROM app.notification WHERE base_entry_id = '${entryId}'`,
  )
    .split("\n")
    .filter(Boolean)
    .map((line) =>
      line.replace(
        /^[^:]+/,
        (id) => names.find((n) => ids[n] === id) ?? "unknown",
      ),
    )
    .sort();

beforeAll(() => {
  const create = ({ workspace, base, table, field }: Place, name: string) =>
    `INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace}', '${name}');
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${workspace}', '${base}', 'T', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES ('${field}', '${workspace}', '${base}', '${table}', 'Name', 'text', 1);`;
  const inside = names.filter((n) => n !== "outsider" && n !== "stranger");
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-kommentare-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Kommentare 1 ${run}'), ('${ws.other}', 'Kommentare 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inside.map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
${create(main, "Keller")}
${create(second, "Zweite")}
${create(foreign, "Fremd")}
${join("manager", "project_manager")}
${join("editor", "project_editor")}
${join("commenter", "project_commenter")}
${join("reader", "project_viewer")}
${join("manager", "project_manager", second)}
${join("editor", "project_editor", second)}
${join("outsider", "project_manager", foreign)}
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${tokens.commenter.id}', '${ids.commenter}', 'Bot ${run}', '${tokens.commenter.hash}', '${tokens.commenter.displayPrefix}', NULL, NULL),
  ('${tokens.editor.id}', '${ids.editor}', 'Weit ${run}', '${tokens.editor.hash}', '${tokens.editor.displayPrefix}', NULL, NULL),
  ('${tokens.narrow.id}', '${ids.editor}', 'Eng ${run}', '${tokens.narrow.hash}', '${tokens.narrow.displayPrefix}', '{}', ARRAY['${second.base}']::uuid[]);`);
});

// Every test starts without notifications and with nothing watched.
beforeEach(async () => {
  await settle();
  admin(`DELETE FROM app.notification WHERE account_id IN (${accounts});
DELETE FROM app.watch WHERE account_id IN (${accounts});`);
});

afterAll(async () => {
  await settle();
  admin(`DELETE FROM app.job WHERE type = 'notifications.deliver' AND payload ->> 'accountId' IN (${accounts});
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("comments on an entry", () => {
  it("are written with the right to comment, which changes no value", async () => {
    const ref = newEntry();
    const before = entryState(ref);
    const written = await comment(commenter, ref, "Wo steht er?");
    expect(written).toEqual({
      id: written.id,
      entry: ref.entryId,
      author: {
        type: "account",
        tokenName: null,
        account: { id: ids.commenter, name: "commenter" },
      },
      body: "Wo steht er?",
      createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
      editedAt: null,
      deletedAt: null,
      version: 1,
    });
    expect(await addBaseComment(reader, ref, "x")).toEqual({
      status: "forbidden",
    });
    for (const body of ["", " \n", "a\0b", "x".repeat(50_001)]) {
      expect(await addBaseComment(commenter, ref, body)).toMatchObject({
        status: "invalid",
        field: "body",
      });
    }
    expect(
      await changeBaseEntry(commenter, ref.baseId, ref.tableId, ref.entryId, {
        version: 1,
        values: { [main.field]: "Barbera" },
      }),
    ).toEqual({ status: "forbidden" });
    await comment(manager, ref);
    // Neither the version nor who changed the entry when.
    expect(entryState(ref)).toBe(before);
    for (const who of [reader, commenter, editor]) {
      expect(await getBaseComment(who, ref, written.id)).toEqual(written);
      expect(await listBaseComments(who, ref, page)).toMatchObject({
        status: "ok",
        items: [{ id: written.id }, { body: "Text" }],
        next: null,
      });
    }
    // Others hear of it at the place of the base.
    expect(
      sql(`SELECT object_type || ' ' || kind || ' ' || version FROM app.change
        WHERE object_id = '${written.id}' AND project_id = '${main.base}'`),
    ).toBe("base_comment upsert 1");
  });

  it("are listed in pages, both ways", async () => {
    const ref = newEntry();
    const written: string[] = [];
    for (const body of ["a", "b", "c"]) {
      written.push((await comment(commenter, ref, body)).id);
    }
    for (const descending of [false, true]) {
      const order = descending ? written.toReversed() : written;
      expect(
        await listBaseComments(reader, ref, {
          descending,
          limit: 2,
          after: null,
        }),
      ).toMatchObject({
        items: order.slice(0, 2).map((id) => ({ id })),
        next: order[1],
      });
      expect(
        await listBaseComments(reader, ref, {
          descending,
          limit: 2,
          after: order[1]!,
        }),
      ).toMatchObject({ items: [{ id: order[2] }], next: null });
    }
    const elsewhere = await comment(commenter, newEntry());
    expect(
      await listBaseComments(reader, ref, { ...page, after: elsewhere.id }),
    ).toEqual({ status: "invalid_cursor" });
  });

  it("are changed only by whoever wrote them, person or agent", async () => {
    const ref = newEntry();
    const byPerson = await comment(commenter, ref, "von mir");
    const byAgent = await comment(bot, ref, "vom Agenten");
    expect(byAgent.author).toEqual({
      type: "agent",
      tokenName: `Bot ${run}`,
      account: { id: ids.commenter, name: "commenter" },
    });
    const change = (who: Actor, id: string, body: string, version = 1) =>
      changeBaseComment(who, ref, id, { body, version });
    for (const [who, id] of [
      [bot, byPerson.id],
      [commenter, byAgent.id],
      [editor, byPerson.id],
      [manager, byPerson.id],
      [reader, byPerson.id],
    ] as const) {
      expect(await change(who, id, "anders")).toEqual({ status: "forbidden" });
    }
    expect(await change(bot, byAgent.id, "neu")).toMatchObject({
      status: "changed",
      comment: { body: "neu", version: 2, editedAt: expect.any(String) },
    });
    expect(await change(commenter, byPerson.id, "neu", 2)).toEqual({
      status: "version_conflict",
      currentVersion: 1,
    });
    // The same text is no change.
    expect(await change(commenter, byPerson.id, "von mir")).toMatchObject({
      status: "changed",
      comment: { version: 1, editedAt: null },
    });
    // What the database holds by itself.
    expect(
      acting(
        manager,
        `UPDATE base_comment SET body = 'x' WHERE id = '${byPerson.id}';`,
      ),
    ).toContain("row-level security");
    for (const statement of [
      `UPDATE base_comment SET entry_id = '${newEntry().entryId}' WHERE id = '${byPerson.id}';`,
      `DELETE FROM base_comment WHERE id = '${byPerson.id}';`,
    ]) {
      expect(acting(commenter, statement)).toContain("permission denied");
    }
  });

  it("are deleted by their account or who manages the base, and stay without a text", async () => {
    const ref = newEntry();
    const byAgent = await comment(bot, ref);
    const byPerson = await comment(commenter, ref);
    const remove = (who: Actor, id: string, version = 1) =>
      deleteBaseComment(who, ref, id, version);
    for (const who of [reader, editor]) {
      expect(await remove(who, byPerson.id)).toEqual({ status: "forbidden" });
    }
    expect(await remove(commenter, byAgent.id, 7)).toEqual({
      status: "version_conflict",
      currentVersion: 1,
    });
    const gone = {
      status: "deleted",
      comment: { body: null, version: 2, deletedAt: expect.any(String) },
    };
    expect(await remove(commenter, byAgent.id)).toMatchObject(gone);
    expect(await remove(manager, byPerson.id)).toMatchObject(gone);
    expect(await remove(manager, byPerson.id, 2)).toEqual({
      status: "already_deleted",
    });
    expect(
      await changeBaseComment(commenter, ref, byPerson.id, {
        body: "x",
        version: 2,
      }),
    ).toEqual({ status: "already_deleted" });
    expect(await listBaseComments(reader, ref, page)).toMatchObject({
      items: [{ body: null }, { body: null }],
    });
    expect(
      sql(
        `SELECT count(*) FROM app.base_comment WHERE entry_id = '${ref.entryId}' AND body <> ''`,
      ),
    ).toBe("0");
  });

  it("keep the name of a token that is renamed, without a new version", async () => {
    const ref = newEntry();
    const written = await comment(bot, ref);
    const rename = (name: string) =>
      admin(
        `UPDATE app.agent SET name = '${name}' WHERE id = (SELECT agent_id FROM app.api_token WHERE id = '${tokens.commenter.id}');`,
      );
    rename("Gelöschtes Token");
    try {
      expect(await getBaseComment(reader, ref, written.id)).toEqual({
        ...written,
        author: { ...written.author, tokenName: "Gelöschtes Token" },
      });
    } finally {
      rename(`Bot ${run}`);
    }
  });
});

describe("whoever does not see the base", () => {
  it("finds neither entry nor comment, like what does not exist", async () => {
    const ref = newEntry();
    const written = await comment(commenter, ref, "geheim");
    const part = { limit: 10, after: null };
    const entry = { kind: "base_entry", id: ref.entryId } as const;
    for (const who of nobody) {
      expect(await seesBaseEntry(who, ref)).toBe(false);
      expect(await listBaseComments(who, ref, page)).toEqual({
        status: "not_found",
      });
      expect(await getBaseComment(who, ref, written.id)).toBeNull();
      expect(await addBaseComment(who, ref, "x")).toEqual({
        status: "not_found",
      });
      expect(
        await changeBaseComment(who, ref, written.id, {
          body: "x",
          version: 1,
        }),
      ).toEqual({ status: "not_found" });
      expect(await deleteBaseComment(who, ref, written.id, 1)).toEqual({
        status: "not_found",
      });
      expect(await getWatchState(who, "base_entry", ref.entryId)).toBeNull();
      expect(
        await setWatchState(who, "base_entry", ref.entryId, "watching"),
      ).toBeNull();
      expect(await listMentionable(who, entry, part)).toBeNull();
    }
    // Both members of the base do.
    for (const who of [reader, commenter]) {
      expect(await seesBaseEntry(who, ref)).toBe(true);
      expect(await getBaseComment(who, ref, written.id)).toEqual(written);
    }
  });

  it("learns nothing from the functions of the database either", async () => {
    const ref = newEntry();
    const { id } = await comment(commenter, ref, "geheim");
    const ask = (who: Actor, entry = ref.entryId) =>
      acting(
        who,
        `SELECT app.sees_base_entry('${entry}'), app.hold_commented_entry('${entry}') IS NULL,
  (SELECT count(*) FROM app.mentionable_at_base_entry('${entry}')),
  (SELECT count(*) FROM base_comment WHERE entry_id = '${entry}');`,
      );
    for (const who of nobody) {
      expect(ask(who)).toBe("f|t|0|0");
      expect(ask(who, randomUUID())).toBe("f|t|0|0");
      for (const entry of [ref.entryId, randomUUID()]) {
        expect(
          acting(
            who,
            `INSERT INTO base_comment (entry_id, body) VALUES ('${entry}', 'x');`,
          ),
        ).toMatch(/ERROR: .*row-level security/);
        expect(
          acting(
            who,
            `INSERT INTO watch (account_id, base_entry_id, state) VALUES ('${who.accountId}', '${entry}', 'muted');`,
          ),
        ).toMatch(/ERROR: .*row-level security/);
      }
    }
    expect(ask(reader)).toBe("t|t|4|1");
    expect(ask(commenter)).toBe("t|f|4|1");
    // Only whoever wrote the comment mentions in it, and only the worker tells of it.
    for (const who of [...nobody, reader, manager, bot]) {
      acting(
        who,
        `SELECT app.notify_entry_mentions('${id}', ARRAY['${ids.editor}']::uuid[]);`,
      );
    }
    expect(audience(ref)).toEqual([]);
    expect(
      acting(manager, "SELECT app.deliver_entry_comment('{}');"),
    ).toContain("only the worker");
    expect(
      acting(
        manager,
        "SELECT app.entry_comment_audience(c) FROM base_comment c;",
      ),
    ).toContain("permission denied");
  });

  it("is told nothing under another address of what it sees", async () => {
    const ref = newEntry();
    const other = newEntry(second);
    const written = await comment(manager, ref);
    for (const wrong of [
      { ...ref, baseId: second.base },
      { ...ref, tableId: second.table },
      { ...ref, entryId: other.entryId },
      { ...ref, entryId: "x" },
    ]) {
      expect(await listBaseComments(manager, wrong, page)).toEqual({
        status: "not_found",
      });
      expect(await addBaseComment(manager, wrong, "x")).toEqual({
        status: "not_found",
      });
    }
    for (const wrong of [other, newEntry()]) {
      expect(await getBaseComment(manager, wrong, written.id)).toBeNull();
      expect(await deleteBaseComment(manager, wrong, written.id, 1)).toEqual({
        status: "not_found",
      });
    }
  });
});

describe("a base that is", () => {
  const ref = () => newEntry(second);
  const set = (column: string) =>
    admin(`UPDATE app.base SET ${column} WHERE id = '${second.base}';`);

  it("archived keeps its comments as they are", async () => {
    const entry = ref();
    const written = await comment(manager, entry);
    set("archived_at = now()");
    try {
      expect(await listBaseComments(manager, entry, page)).toMatchObject({
        items: [written],
      });
      const refused = { status: "archived" };
      expect(await addBaseComment(manager, entry, "x")).toEqual(refused);
      expect(
        await changeBaseComment(manager, entry, written.id, {
          body: "x",
          version: 1,
        }),
      ).toEqual(refused);
      expect(await deleteBaseComment(manager, entry, written.id, 1)).toEqual(
        refused,
      );
    } finally {
      set("archived_at = NULL");
    }
    expect(await addBaseComment(manager, entry, "x")).toMatchObject({
      status: "created",
    });
  });

  it("deleted takes them and their notifications along until it is back", async () => {
    const entry = ref();
    const written = await comment(manager, entry, mention("editor"));
    expect(await told(editor, entry)).toHaveLength(1);
    admin(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${second.base}', '${ws.own}', 'base');`,
    );
    try {
      expect(await getBaseComment(manager, entry, written.id)).toBeNull();
      expect(await addBaseComment(manager, entry, "x")).toEqual({
        status: "not_found",
      });
      expect(await told(editor, entry)).toEqual([]);
      expect(await countUnreadNotifications(editor)).toBe(0);
    } finally {
      admin(`DELETE FROM app.trashed_place WHERE place_id = '${second.base}';`);
    }
    expect(await getBaseComment(manager, entry, written.id)).toEqual(written);
    expect(await told(editor, entry)).toHaveLength(1);
    // With the entry they are gone for good.
    admin(`DELETE FROM app.base_entry WHERE id = '${entry.entryId}';`);
    expect(
      sql(`SELECT (SELECT count(*) FROM app.base_comment WHERE id = '${written.id}')
        + (SELECT count(*) FROM app.notification WHERE base_entry_id = '${entry.entryId}')`),
    ).toBe("0");
  });
});

describe("in the trash", () => {
  /** A table of its own in the second base, so that no case finds what another one left. */
  function ownTable(): Place {
    const place = { ...newPlace(second.workspace), base: second.base };
    admin(`INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${place.table}', '${place.workspace}', '${place.base}', 'Eigene', 2);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES ('${place.field}', '${place.workspace}', '${place.base}', '${place.table}', 'Name', 'text', 1);`);
    return place;
  }
  /** Deletes the entry or its table and returns what brings it back. */
  const remove = {
    async entry({ baseId, tableId, entryId }: BaseEntryRef) {
      const { version } = got(
        await deleteBaseEntry(manager, baseId, tableId, entryId, 1),
        "deleted",
      ).entry;
      return () => restoreBaseEntry(manager, baseId, tableId, entryId, version);
    },
    async table({ baseId, tableId }: BaseEntryRef) {
      const before = (await getBaseTable(manager, baseId, tableId))!;
      const { version } = got(
        await deleteBaseTable(manager, baseId, tableId, before.version),
        "deleted",
      ).table;
      return () => restoreBaseTable(manager, baseId, tableId, version);
    },
  };

  it.each(["entry", "table"] as const)(
    "with its %s nobody finds or writes a comment, and all is as before once it is back",
    async (kind) => {
      const ref = newEntry(ownTable());
      const written = await comment(manager, ref, mention("editor"));
      await setWatchState(editor, "base_entry", ref.entryId, "watching");
      const late = await comment(manager, ref, "spät");
      await settle();
      const notes = await told(editor, ref);
      expect(notes).toHaveLength(2);
      const before = await listBaseComments(editor, ref, page);
      const stored = () =>
        sql(`SELECT (SELECT string_agg(c::text, ';' ORDER BY c.id) FROM app.base_comment c WHERE c.entry_id = '${ref.entryId}'),
          (SELECT string_agg(n::text, ';' ORDER BY n.id) FROM app.notification n WHERE n.base_entry_id = '${ref.entryId}'),
          (SELECT string_agg(w::text, ';') FROM app.watch w WHERE w.base_entry_id = '${ref.entryId}')`);
      const kept = stored();
      const bringBack = await remove[kind](ref);

      const none = { status: "not_found" };
      for (const who of [manager, editor]) {
        expect(await seesBaseEntry(who, ref)).toBe(false);
        expect(await listBaseComments(who, ref, page)).toEqual(none);
        expect(await getBaseComment(who, ref, written.id)).toBeNull();
        expect(await addBaseComment(who, ref, "x")).toEqual(none);
        expect(
          await changeBaseComment(who, ref, written.id, {
            body: "x",
            version: 1,
          }),
        ).toEqual(none);
        expect(await deleteBaseComment(who, ref, written.id, 1)).toEqual(none);
        expect(await getWatchState(who, "base_entry", ref.entryId)).toBeNull();
        expect(
          acting(
            who,
            `SELECT app.sees_base_entry('${ref.entryId}'), app.hold_commented_entry('${ref.entryId}') IS NULL,
  (SELECT count(*) FROM app.mentionable_at_base_entry('${ref.entryId}')),
  (SELECT count(*) FROM base_comment WHERE entry_id = '${ref.entryId}'),
  (SELECT count(*) FROM watch WHERE base_entry_id = '${ref.entryId}');`,
          ),
        ).toBe("f|t|0|0|0");
        expect(
          acting(
            who,
            `INSERT INTO base_comment (entry_id, body) VALUES ('${ref.entryId}', 'x');`,
          ),
        ).toMatch(/ERROR: .*row-level security/);
      }
      expect(await told(editor, ref)).toEqual([]);
      expect(await countUnreadNotifications(editor)).toBe(0);
      expect(await getNotification(editor, notes[0]!.id)).toBeNull();
      expect(await markNotificationRead(editor, notes[0]!.id)).toBe(false);
      // Neither does the worker tell of a comment that was written right before.
      const happened = JSON.stringify({
        baseEntryId: ref.entryId,
        commentId: late.id,
        accountId: ids.manager,
        at: new Date(Date.now() + 1000).toISOString(),
      });
      admin(`SELECT app.deliver_entry_comment('${happened}');`);
      expect(stored()).toBe(kept);

      expect(await bringBack()).toMatchObject({ status: "restored" });
      expect(stored()).toBe(kept);
      expect(await listBaseComments(editor, ref, page)).toEqual(before);
      expect(await told(editor, ref)).toEqual(notes);
      expect(await getWatchState(editor, "base_entry", ref.entryId)).toBe(
        "watching",
      );
      await comment(manager, ref, "wieder da");
      await settle();
      expect(audience(ref)).toEqual(["editor:comment:2", "editor:mention:1"]);
    },
  );

  it("with a field alone they stay", async () => {
    const place = ownTable();
    const { base, table } = place;
    const ref = newEntry(place);
    const written = await comment(manager, ref);
    const { field } = got(
      await createBaseField(manager, base, table, {
        name: "Jahrgang",
        type: "number",
      }),
      "created",
    );
    expect(
      await previewBaseFieldDeletion(manager, base, table, field.id),
    ).toMatchObject({ status: "ok", commentCount: 0 });
    got(
      await deleteBaseField(manager, base, table, field.id, field.version),
      "deleted",
    );
    expect(await getBaseComment(editor, ref, written.id)).toEqual(written);
  });

  it("how many go along is told before, without the deleted ones", async () => {
    const place = ownTable();
    const { base, table } = place;
    const preview = async () =>
      got(await previewBaseTableDeletion(manager, base, table), "ok")
        .commentCount;
    const [one, other] = [newEntry(place), newEntry(place)];
    await comment(manager, one);
    await comment(editor, one);
    await comment(manager, other);
    const { id } = await comment(manager, one);
    await deleteBaseComment(manager, one, id, 1);
    expect(await preview()).toBe(3);
    expect(
      await previewBaseEntriesDeletion(manager, base, table, [one.entryId]),
    ).toMatchObject({ status: "ok", entryCount: 1, commentCount: 2 });
    await remove.entry(one);
    expect(await preview()).toBe(1);
  });
});

describe("a mention", () => {
  it("tells whoever sees the base, until the access is lost", async () => {
    const ref = newEntry();
    const written = await comment(
      commenter,
      ref,
      `Schau mal, ${mention("reader")} ${mention("reader")} ${mention("plain")} ${mention("outsider")} ${mention("commenter")}`,
    );
    expect(audience(ref)).toEqual(["reader:mention:1"]);
    const [note] = await told(reader, ref);
    expect(note).toMatchObject({
      event: "mention",
      actor: { type: "account", account: { id: ids.commenter } },
      workspaceId: ws.own,
      projectId: null,
      taskId: null,
      baseEntryId: ref.entryId,
      baseEntryName: "Barolo",
      baseTableId: main.table,
      baseId: main.base,
      baseName: "Keller",
      commentId: written.id,
      createdAt: expect.any(String),
      readAt: null,
    });
    expect(await countUnreadNotifications(reader)).toBe(1);
    admin(leave("reader"));
    try {
      expect(await told(reader, ref)).toEqual([]);
      expect(await countUnreadNotifications(reader)).toBe(0);
      // This is also what is read right before something goes to a phone.
      expect(await getNotification(reader, note!.id)).toBeNull();
      expect(await markNotificationRead(reader, note!.id)).toBe(false);
      expect(await removeNotification(reader, note!.id)).toBe(false);
    } finally {
      admin(join("reader", "project_viewer"));
    }
    expect(await told(reader, ref)).toEqual([note]);
    expect(await markNotificationRead(reader, note!.id)).toBe(true);
    expect(await countUnreadNotifications(reader)).toBe(0);
    // Nobody else reads it.
    expect(await getNotification(manager, note!.id)).toBeNull();
  });

  it("counts once, and goes with its comment", async () => {
    const ref = newEntry();
    const written = await comment(bot, ref, mention("commenter"));
    // The own agent may mention its account.
    expect(audience(ref)).toEqual(["commenter:mention:1"]);
    const changed = await changeBaseComment(bot, ref, written.id, {
      body: `${mention("commenter")} und ${mention("editor")}`,
      version: 1,
    });
    expect(changed).toMatchObject({ status: "changed" });
    expect(audience(ref)).toEqual(["commenter:mention:1", "editor:mention:1"]);
    expect(await told(narrow, ref)).toEqual([]);
    expect(await deleteBaseComment(bot, ref, written.id, 2)).toMatchObject({
      status: "deleted",
    });
    expect(audience(ref)).toEqual([]);
  });

  it("can name everybody with access to the base", async () => {
    const { entryId } = newEntry();
    const place = { kind: "base_entry", id: entryId } as const;
    const all = { limit: 10, after: null };
    expect(await listMentionable(reader, place, all)).toEqual({
      items: (["commenter", "editor", "manager", "reader"] as const).map(
        (name) => ({ id: ids[name], name }),
      ),
      next: null,
    });
    expect(
      await listMentionable(reader, place, { ...all, name: "COMM" }),
    ).toMatchObject({ items: [{ name: "commenter" }] });
  });
});

describe("a comment", () => {
  const watch = (
    who: Actor,
    { entryId }: BaseEntryRef,
    state: "muted" | "watching",
  ) => setWatchState(who, "base_entry", entryId, state);

  it("tells whoever watches or commented before, unless muted, but not its author", async () => {
    const ref = newEntry();
    expect(await getWatchState(reader, "base_entry", ref.entryId)).toBe("none");
    expect(await watch(reader, ref, "watching")).toBe("watching");
    expect(await getWatchState(reader, "base_entry", ref.entryId)).toBe(
      "watching",
    );
    await comment(editor, ref, "eins");
    await settle();
    expect(audience(ref)).toEqual(["reader:comment:1"]);
    await comment(commenter, ref, "zwei");
    await settle();
    // The editor commented before. What happens to one entry goes into one notification.
    expect(audience(ref)).toEqual(["editor:comment:1", "reader:comment:2"]);
    expect(await told(reader, ref)).toMatchObject([
      {
        event: "comment",
        events: ["comment"],
        count: 2,
        actor: { account: { id: ids.commenter } },
        baseEntryName: "Barolo",
        commentId: null,
        createdAt: expect.any(String),
      },
    ]);
    expect(await watch(reader, ref, "muted")).toBe("muted");
    expect(await watch(editor, ref, "muted")).toBe("muted");
    await comment(manager, ref, `drei ${mention("editor")}`);
    await settle();
    // A mention reaches also whoever muted the entry.
    expect(audience(ref)).toEqual([
      "commenter:comment:1",
      "editor:comment:1",
      "editor:mention:1",
      "reader:comment:2",
    ]);
  });

  it("starts a new notification once the former one is read", async () => {
    const ref = newEntry();
    await watch(reader, ref, "watching");
    await comment(commenter, ref);
    await settle();
    const [first] = await told(reader, ref);
    expect(await markNotificationRead(reader, first!.id)).toBe(true);
    await comment(commenter, ref);
    await settle();
    expect(await told(reader, ref)).toMatchObject([
      { count: 1, readAt: null },
      { id: first!.id, readAt: expect.any(String) },
    ]);
  });

  it("of an agent tells its account, whose agents' comments ask for none", async () => {
    const ref = newEntry();
    await comment(bot, ref, "vom Agenten");
    await comment(manager, ref, "Antwort");
    await settle();
    expect(audience(ref)).toEqual([]);
    await watch(commenter, ref, "watching");
    await comment(commenter, ref, "selbst");
    await comment(bot, ref, "wieder der Agent");
    await settle();
    expect(audience(ref)).toEqual(["commenter:comment:1", "manager:comment:2"]);
    expect(await told(commenter, ref)).toMatchObject([
      { actor: { type: "agent", tokenName: `Bot ${run}` } },
    ]);
  });

  it("tells a mentioned account once, and nobody without access", async () => {
    const ref = newEntry();
    await watch(reader, ref, "watching");
    await watch(editor, ref, "watching");
    admin(leave("editor"));
    try {
      await comment(commenter, ref, mention("reader"));
      await settle();
      expect(audience(ref)).toEqual(["reader:mention:1"]);
    } finally {
      admin(join("editor", "project_editor"));
    }
  });
});

describe("the API", () => {
  const send = (
    method: string,
    path: string,
    token: string,
    { body, ...headers }: Record<string, unknown> = {},
  ) =>
    fetch(new URL(`/api/v1${path}`, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
        ...(headers as Record<string, string>),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  async function ok(answer: Promise<Response>, status = 200) {
    const response = await answer;
    const text = await response.text();
    expect(response.status, text).toBe(status);
    return text ? JSON.parse(text) : null;
  }
  const pathOf = ({ baseId, tableId, entryId }: BaseEntryRef) =>
    `/bases/${baseId}/tables/${tableId}/entries/${entryId}`;
  const own = tokens.commenter.token;

  it("writes once, changes with the version and pages through the list", async () => {
    const ref = newEntry();
    const path = `${pathOf(ref)}/comments`;
    const once = { body: { body: "eins" }, "Idempotency-Key": randomUUID() };
    const written = await ok(send("POST", path, own, once), 201);
    expect(written).toMatchObject({
      entry: ref.entryId,
      author: { type: "agent", tokenName: `Bot ${run}` },
      body: "eins",
      version: 1,
    });
    expect(await ok(send("POST", path, own, once), 201)).toEqual(written);
    const at = `${path}/${written.id}`;
    expect(await ok(send("GET", at, tokens.editor.token))).toEqual(written);
    const second = await ok(
      send("POST", path, tokens.editor.token, { body: { body: "zwei" } }),
      201,
    );
    const first = await ok(send("GET", `${path}?limit=1`, own));
    expect(first).toEqual({
      data: [
        {
          id: written.id,
          author: written.author,
          body: "eins",
          createdAt: written.createdAt,
          version: 1,
        },
      ],
      nextCursor: expect.any(String),
    });
    expect(
      await ok(
        send(
          "GET",
          `${path}?limit=1&fields=id,entry&cursor=${encodeURIComponent(first.nextCursor)}`,
          own,
        ),
      ),
    ).toEqual({
      data: [{ id: second.id, entry: ref.entryId }],
      nextCursor: null,
    });

    const change = { body: { version: 1, body: "neu" } };
    await ok(send("PATCH", at, tokens.editor.token, change), 403);
    expect(await ok(send("PATCH", at, own, change))).toMatchObject({
      body: "neu",
      version: 2,
    });
    expect((await ok(send("PATCH", at, own, change), 409)).error).toMatchObject(
      { code: "version_conflict" },
    );
    expect(
      await ok(send("DELETE", at, own, { "If-Match": '"2"' })),
    ).toMatchObject({ body: null, version: 3 });
    await ok(send("DELETE", at, own, { "If-Match": '"3"' }), 409);
    await ok(send("POST", path, own, { body: { body: " " } }), 400);
  });

  it("answers 404 for an entry the token does not reach, and 409 for an archived base", async () => {
    const ref = newEntry();
    const { id } = await comment(commenter, ref);
    const path = pathOf(ref);
    const { token } = tokens.narrow;
    for (const [method, address, body] of [
      ["GET", `${path}/comments`],
      ["POST", `${path}/comments`, { body: "x" }],
      ["GET", `${path}/comments/${id}`],
      ["PATCH", `${path}/comments/${id}`, { version: 1, body: "x" }],
      ["GET", `${path}/watch`],
      ["PUT", `${path}/watch`, { state: "muted" }],
      ["GET", `${path}/mentionable`],
    ] as const) {
      const ask = (at: string) =>
        ok(send(method, at, token, body && { body }), 404);
      expect(await ask(address)).toEqual(
        await ask(address.replace(ref.entryId, randomUUID())),
      );
    }
    const archived = pathOf(newEntry(second));
    admin(
      `UPDATE app.base SET archived_at = now() WHERE id = '${second.base}';`,
    );
    try {
      const refused = await ok(
        send("POST", `${archived}/comments`, token, { body: { body: "x" } }),
        409,
      );
      expect(refused.error.code).toBe("base_archived");
    } finally {
      admin(
        `UPDATE app.base SET archived_at = NULL WHERE id = '${second.base}';`,
      );
    }
  });

  it("watches an entry, names people and tells of its comments", async () => {
    const ref = newEntry();
    const path = pathOf(ref);
    const { token } = tokens.editor;
    expect(await ok(send("GET", `${path}/watch`, token))).toEqual({
      state: "none",
    });
    const watching = { state: "watching" };
    expect(
      await ok(send("PUT", `${path}/watch`, token, { body: watching })),
    ).toEqual(watching);
    expect(await ok(send("GET", `${path}/watch`, token))).toEqual(watching);
    expect(
      await ok(send("GET", `${path}/mentionable?name=read`, token)),
    ).toEqual({ data: [{ id: ids.reader, name: "reader" }], nextCursor: null });
    await comment(commenter, ref);
    await settle();
    const { data } = await ok(send("GET", "/notifications?limit=100", token));
    expect(
      data.filter(
        ({ baseEntryId }: { baseEntryId: string }) =>
          baseEntryId === ref.entryId,
      ),
    ).toMatchObject([
      {
        event: "comment",
        count: 1,
        baseEntryName: "Barolo",
        baseTableId: main.table,
        baseId: main.base,
        baseName: "Keller",
        commentId: null,
        taskId: null,
      },
    ]);
  });
});
