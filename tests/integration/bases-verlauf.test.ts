import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  attachEntryFile,
  changeBaseEntry,
  convertBaseField,
  createBaseEntry,
  createBaseFieldOption,
  detachEntryFile,
  getBaseHistoryChange,
  listBaseEntryHistory,
  listBaseHistory,
  listBaseHistoryChanges,
  previewBaseConversion,
  withOperationKey,
  writeBaseEntries,
  type BaseEntryHistoryChange,
  type BaseHistoryChange,
  type BaseHistoryFilter,
  type BaseHistoryLine,
} from "@/lib/bases";
import type { BaseFieldType } from "@/lib/fields/value";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  changeWorkspaceHistory,
  getWorkspaceHistory,
} from "@/lib/workspaces/history-days";
import {
  acting,
  actor,
  addEntry,
  addField,
  admin,
  change,
  expire,
  got,
  ids,
  json,
  manager,
  newBase,
  newTable,
  purge,
  readEntry,
  remove,
  restore,
  send,
  setUp,
  sql,
  tearDown,
  ws,
  type Table,
} from "./bases-papierkorb-daten";
import { psql, waitFor } from "./stack";

// The history of the entries of a base. The operations run against the runtime role through psql-db.ts, the worker is the
// one of the stack.
vi.mock("@/lib/db", async () => import("./psql-db"));

const editor = actor("editor");
/** Two tokens of the editor, and one of the later admin. */
const tokens = {
  stock: randomUUID(),
  prices: randomUUID(),
  boss: randomUUID(),
};
const agent = (name: "stock" | "prices"): Actor => ({
  ...editor,
  tokenId: tokens[name],
});
const PAGE = { limit: 100, after: null };

beforeAll(() => {
  setUp();
  const rows = Object.entries(tokens).map(([name, id]) => {
    const { hash, displayPrefix } = createApiTokenValue();
    return `('${id}', '${name === "boss" ? ids.half : ids.editor}', 'Agent ${name}', '${hash}', '${displayPrefix}')`;
  });
  admin(
    `INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES ${rows.join(",")};`,
  );
});
afterAll(tearDown);

const place = async (name: string) =>
  newTable(
    await newBase(name, { editor: "editor", reader: "viewer" }),
    "Waren",
  );
const lines = async (
  base: string,
  filter: BaseHistoryFilter = {},
  who = editor,
) => got(await listBaseHistory(who, base, { ...filter, ...PAGE }), "ok").items;
const changesOn = async (
  base: string,
  line: Pick<BaseHistoryLine, "id">,
  who = editor,
) => got(await listBaseHistoryChanges(who, base, line.id, PAGE), "ok").items;
const historyOf = async ({ base, id }: Table, entryId: string, who = editor) =>
  got(
    await listBaseEntryHistory(
      who,
      { baseId: base, tableId: id, entryId },
      PAGE,
    ),
    "ok",
  ).items;
/** Changes values as they are now. */
async function set(
  who: Actor,
  table: Table,
  entry: string,
  values: Record<string, unknown>,
) {
  const { version } = await readEntry(table, entry);
  return got(
    await changeBaseEntry(who, table.base, table.id, entry, {
      version,
      values,
    }),
    "changed",
  ).entry;
}
/** By field [before, after], for lists the ids that went and those that came with how many are not told. */
const valuesOf = ({ changes }: BaseHistoryChange) =>
  Object.fromEntries(
    changes.map((one) => [
      one.field.id,
      "added" in one
        ? [one.removed, one.added].map(({ items, hidden, unavailable }) => [
            ...items.map(({ id }) => id),
            ...Array<string>(hidden).fill("hidden"),
            ...Array<string>(unavailable).fill("unavailable"),
          ])
        : [one.before?.value ?? null, one.after?.value ?? null],
    ]),
  );
/** Everything that one page after the other has. */
async function allOf<T>(
  read: (after: string | null) => Promise<{ items: T[]; next: string | null }>,
): Promise<T[]> {
  const all: T[] = [];
  let after: string | null = null;
  do {
    const page: { items: T[]; next: string | null } = await read(after);
    all.push(...page.items);
    after = page.next;
  } while (after !== null);
  return all;
}
const kinds = (changes: BaseHistoryChange[]) => changes.map(({ kind }) => kind);
const numbers = ({
  created,
  changed,
  deleted,
  restored,
  operations,
}: BaseHistoryLine) => ({ created, changed, deleted, restored, operations });

describe("the lines", () => {
  it("join 5,000 entries that a token changes in 50 calls, and every value is found", async () => {
    const table = await place("Viele");
    const { base, id, name } = table;
    const { id: stock } = await addField(table, {
      name: "Bestand",
      type: "number",
    });
    const entries: string[] = [];
    for (let part = 0; part < 5; part++) {
      const { results } = got(
        await writeBaseEntries(
          manager,
          base,
          id,
          Array.from({ length: 1000 }, (_, n) => ({
            values: { [name]: `W${part * 1000 + n}`, [stock]: 1 },
          })),
        ),
        "written",
      );
      entries.push(...results.map((one) => got(one, "created").id));
    }
    const call = async (part: number) =>
      got(
        await writeBaseEntries(
          agent("stock"),
          base,
          id,
          entries.slice(part * 100, part * 100 + 100).map((entry, n) => ({
            id: entry,
            version: 1,
            values: { [stock]: part * 100 + n + 2 },
          })),
        ),
        "written",
      );
    // The first ones at once, when there is no line yet.
    await Promise.all([0, 1, 2, 3, 4].map(call));
    for (let part = 5; part < 50; part += 5) {
      await Promise.all([0, 1, 2, 3, 4].map((n) => call(part + n)));
    }

    const [line, made, ...others] = await lines(base);
    expect(others).toEqual([]);
    expect(line).toMatchObject({
      kind: "edit",
      actor: {
        type: "agent",
        tokenId: tokens.stock,
        tokenName: "Agent stock",
        account: { id: ids.editor },
        automation: null,
      },
      tables: [{ id, name: "Waren" }],
      fields: [{ id: stock, name: "Bestand", type: "number", deleted: false }],
      undoneBy: [],
    });
    const none = { created: 0, changed: 0, deleted: 0, restored: 0 };
    expect(numbers(line!)).toEqual({ ...none, changed: 5000, operations: 50 });
    expect(numbers(made!)).toEqual({ ...none, created: 5000, operations: 5 });
    expect(made!.actor).toMatchObject({ type: "account", tokenId: null });

    const all = await allOf(async (after) =>
      got(
        await listBaseHistoryChanges(editor, base, line!.id, {
          limit: 1000,
          after,
        }),
        "ok",
      ),
    );
    expect(all).toHaveLength(5000);
    const found = new Map(
      all.map((one) => [one.entry.id, valuesOf(one)[stock]]),
    );
    expect(found).toEqual(
      new Map(entries.map((entry, n) => [entry, [1, n + 2]])),
    );
  });

  it("are apart for two tokens of an account and for the account itself, also at the same time", async () => {
    const table = await place("Zugleich");
    const { base, name } = table;
    const all = await Promise.all(
      [..."abcdef"].map((value) => addEntry(table, { [name]: value })),
    );
    await Promise.all([
      set(agent("stock"), table, all[0]!, { [name]: "1" }),
      set(agent("prices"), table, all[1]!, { [name]: "2" }),
      set(agent("stock"), table, all[2]!, { [name]: "3" }),
      set(agent("prices"), table, all[3]!, { [name]: "4" }),
      set(editor, table, all[4]!, { [name]: "5" }),
      set(editor, table, all[5]!, { [name]: "6" }),
    ]);
    const mine = (await lines(base)).filter(
      ({ actor: who }) => who.account?.id === ids.editor,
    );
    expect(
      mine.map(({ actor: who, changed }) => [who.tokenName, changed]).sort(),
    ).toEqual([
      ["Agent prices", 2],
      ["Agent stock", 2],
      [null, 2],
    ]);

    // Each filter alone. A person is only what somebody did in person.
    const count = async (filter: BaseHistoryFilter) =>
      (await lines(base, filter)).length;
    expect(await count({ tokenId: tokens.stock })).toBe(1);
    expect(await count({ accountId: ids.editor })).toBe(1);
    expect(await count({ accountId: ids.manager })).toBe(1);
    expect(await count({ tableId: table.id })).toBe(4);
    expect(await count({ tableId: randomUUID() })).toBe(0);
    const hour = 3_600_000;
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    expect(await count({ from: at(-hour) })).toBe(4);
    expect(await count({ from: at(-hour), to: at(hour) })).toBe(4);
    expect(await count({ from: at(hour) })).toBe(0);
    expect(await count({ to: at(-hour) })).toBe(0);

    // In pages of one.
    const seen = await allOf(async (after) =>
      got(await listBaseHistory(editor, base, { limit: 1, after }), "ok"),
    );
    expect(seen).toEqual(await lines(base));
    for (const after of ["x", "999999999999"]) {
      expect(await listBaseHistory(editor, base, { limit: 1, after })).toEqual({
        status: "invalid_cursor",
      });
    }
  });

  it("end after ten minutes, and count an entry once", async () => {
    const table = await place("Pause");
    const { base, name } = table;
    const entry = await addEntry(table, { [name]: "a" });
    await set(editor, table, entry, { [name]: "b" });
    await set(editor, table, entry, { [name]: "c" });
    const [first] = await lines(base);
    expect(first).toMatchObject({ changed: 1, operations: 2 });
    const age = (minutes: number) =>
      admin(
        `UPDATE app.base_history_part SET ended_at = now() - interval '${minutes} minutes' WHERE line_id = '${first!.id}';`,
      );
    age(9);
    await set(editor, table, entry, { [name]: "d" });
    expect((await lines(base))[0]).toMatchObject({
      id: first!.id,
      operations: 3,
    });
    age(11);
    await set(editor, table, entry, { [name]: "e" });
    // What the manager created comes in between.
    expect((await lines(base)).map(({ operations }) => operations)).toEqual([
      1, 1, 3,
    ]);
  });

  it("have the requests of a client under its key as one operation", async () => {
    const table = await place("Kennung");
    const second = await newTable(table.base, "Orte");
    const { base, id, name } = table;
    const entry = await addEntry(table, { [name]: "a" });
    const there = await addEntry(table, { [name]: "hin" });
    const keyed = withOperationKey(agent("stock"), "lauf 7");
    expect(keyed).toEqual(withOperationKey(agent("stock"), "lauf 7"));
    expect(keyed.operationId).not.toBe(
      withOperationKey(agent("prices"), "lauf 7").operationId,
    );
    // At the same time in two tables, where each would have a line of its own.
    const [made] = await Promise.all([
      createBaseEntry(keyed, base, id, { values: { [name]: "neu" } }),
      createBaseEntry(keyed, base, second.id, {
        values: { [second.name]: "Ort" },
      }),
      set(keyed, table, entry, { [name]: "b" }),
      set(keyed, table, there, { [name]: "zurück" }),
    ]);
    const created = got(made, "created").entry.id;
    await set(keyed, table, created, { [name]: "neuer" });
    await set(keyed, table, entry, { [name]: "c" });
    // As it was: nothing of it is left.
    await set(keyed, table, there, { [name]: "hin" });
    const [line] = await lines(base);
    expect(line).toMatchObject({ created: 2, changed: 1, operations: 1 });
    expect(line!.tables.map((one) => one.id)).toEqual([id, second.id]);
    const found = await changesOn(base, line!);
    expect(
      found.map((one) => [one.entry.id, one.kind, valuesOf(one)[name]]),
    ).toContainEqual([entry, "changed", ["a", "c"]]);
    expect(found).toHaveLength(3);
    expect(valuesOf(found.find((one) => one.entry.id === created)!)).toEqual({
      [name]: [null, "neuer"],
    });
    expect(new Set(found.map((one) => one.operationId))).toEqual(
      new Set([keyed.operationId]),
    );
  });
});

describe("what happens to an entry", () => {
  it("is there with every value, from its creation on", async () => {
    const table = await place("Werte");
    const { base, id, name } = table;
    const field = async (type: BaseFieldType) =>
      (await addField(table, { name: type, type })).id;
    const [price, day, note, who, kind] = [
      await field("number"),
      await field("date"),
      await field("text"),
      await field("person"),
      await field("single_select"),
    ];
    const option = async (title: string) =>
      got(
        await createBaseFieldOption(manager, base, id, kind, {
          name: title,
          color: "red",
        }),
        "created",
      ).option.id;
    const [red, blue] = [await option("Rot"), await option("Blau")];
    const { id: twice } = await addField(table, {
      name: "Doppelt",
      type: "formula",
      formula: "number * 2",
    });
    const entry = await addEntry(table, {
      [name]: "a",
      [price]: 1,
      [note]: "bleibt",
      [kind]: red,
    });
    await set(agent("stock"), table, entry, { [price]: 2, [kind]: blue });
    await set(editor, table, entry, {
      [price]: null,
      [day]: "2026-05-01",
      [who]: ids.reader,
    });
    await set(editor, table, entry, { [name]: "b" });
    const all = await historyOf(table, entry);
    expect(all.map(valuesOf)).toEqual([
      { [name]: ["a", "b"] },
      {
        [price]: [2, null],
        [day]: [null, "2026-05-01"],
        [who]: [null, ids.reader],
      },
      { [price]: [1, 2], [kind]: [red, blue] },
      // Not kept there, it follows from the others.
      {
        [name]: [null, "a"],
        [price]: [null, 1],
        [note]: [null, "bleibt"],
        [kind]: [null, red],
      },
    ]);
    expect(kinds(all)).toEqual(["changed", "changed", "changed", "created"]);
    expect(all.map(({ line }) => line.actor.tokenName)).toEqual([
      null,
      null,
      "Agent stock",
      null,
    ]);
    // Readable without another question.
    const of = (n: number, key: string) =>
      all[n]!.changes.find(({ field: { id: at } }) => at === key);
    expect(of(2, kind)).toMatchObject({
      before: { type: "single_select", names: ["Rot"] },
      after: { names: ["Blau"], cutFrom: null },
    });
    expect(of(1, who)).toMatchObject({
      after: { type: "person", names: ["Konto reader"] },
    });

    // Results of formulas are no changes, and neither do they make a line.
    await waitFor(
      async () => (await readEntry(table, entry)).formulas?.[twice],
      (error) => error === undefined,
      60_000,
      200,
    );
    expect(
      sql(
        `SELECT count(*) FROM app.base_history_change WHERE before ? '${twice}' OR after ? '${twice}'`,
      ),
    ).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM app.base_history_part WHERE base_id = '${base}' AND '${twice}' = ANY (fields)`,
      ),
    ).toBe("0");
  });

  it("is told of links to somebody who does not see them only as a number", async () => {
    const orders = await place("Aufträge");
    const goods = await place("Lager");
    const secret = await newTable(await newBase("Geheim"), "Akten");
    const link = async (name: string, to: Table, otherSide: boolean) =>
      (
        await addField(orders, {
          name,
          type: "link",
          link: {
            kind: "entry",
            tableId: to.id,
            multiple: true,
            ...(otherSide && { otherSide: { name: "Zurück", multiple: true } }),
          },
        })
      ).link!.target!.fieldId;
    const back = (await link("Waren", goods, true))!;
    await link("Akten", secret, false);
    const [toGoods, toSecret] = json<[string, string]>(
      `SELECT json_agg(id ORDER BY position) FROM app.base_field WHERE table_id = '${orders.id}' AND type = 'link'`,
    );
    const [a, b] = [
      await addEntry(goods, { [goods.name]: "a" }),
      await addEntry(goods, { [goods.name]: "b" }),
    ];
    const file = await addEntry(secret, { [secret.name]: "Streng geheim" });
    const order = await addEntry(orders, {
      [orders.name]: "eins",
      [toGoods]: [a],
    });
    got(
      await change(orders, order, { [toGoods]: [b], [toSecret]: [file] }),
      "changed",
    );

    const asManager = (await historyOf(orders, order, manager)).map(valuesOf);
    expect(asManager).toEqual([
      { [toGoods]: [[a], [b]], [toSecret]: [[], [file]] },
      { [orders.name]: [null, "eins"], [toGoods]: [[], [a]] },
    ]);
    const asEditor = await historyOf(orders, order);
    expect(valuesOf(asEditor[0]!)).toEqual({
      [toGoods]: [[a], [b]],
      [toSecret]: [[], ["hidden"]],
    });
    const [line] = await lines(orders.base);
    const everything = JSON.stringify([
      asEditor,
      line,
      await changesOn(orders.base, line!),
      await getBaseHistoryChange(
        editor,
        orders.base,
        asEditor[0]!.operationId,
        order,
      ),
    ]);
    expect(everything).not.toContain(file);
    expect(everything).not.toContain("geheim");

    // At the other end as well, and in the history of its base.
    expect((await historyOf(goods, b)).map(valuesOf)).toEqual([
      { [back]: [[], [order]] },
      { [goods.name]: [null, "b"] },
    ]);
    expect(await lines(goods.base)).toHaveLength(1);
    // Deleted for good: no link to it any more, and nothing left to name.
    await remove.entry(goods, a);
    expire("entry", a);
    await purge(["entry", a]);
    expect(valuesOf((await historyOf(orders, order))[0]!)).toMatchObject({
      [toGoods]: [["unavailable"], [b]],
    });
  });

  it("includes its text and files, which set off nothing else", async () => {
    const table = await place("Text");
    const { base, id, name } = table;
    const entry = await addEntry(table, { [name]: "a" });
    let revision = 0;
    const write = async (who: Actor, text: string) =>
      got(
        await changeBaseEntry(who, base, id, entry, {
          description: { text, revision: revision++ },
        }),
        "changed",
      );
    // As the page saves it while somebody writes.
    for (const text of ["D", "Das", "Das ist"]) await write(editor, text);
    const long = `Das ist lang${"!".repeat(2000)}`;
    await write(agent("stock"), long);
    await write(editor, "Kurz");
    const texts = (await historyOf(table, entry)).slice(0, -1);
    expect(texts.map((one) => valuesOf(one).description)).toEqual([
      [long.slice(0, 1000), "Kurz"],
      ["Das ist", long.slice(0, 1000)],
      [null, "Das ist"],
    ]);
    expect(texts[1]!.changes).toMatchObject([
      {
        field: { id: "description", name: null, type: null },
        before: { cutFrom: null },
        after: { cutFrom: long.length },
      },
    ]);
    const whole = await getBaseHistoryChange(
      editor,
      base,
      texts[1]!.operationId,
      entry,
    );
    expect(valuesOf(got(whole, "ok").change!)).toEqual({
      description: ["Das ist", long],
    });

    const file = randomUUID();
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, base_id, name) VALUES ('${file}', '${ws.own}', '${base}', 'plan.txt');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state)
  VALUES ('${file}', '${ws.own}', 1, 'plan.txt', 'text/plain', 0, repeat('0', 64),
          'aa/bb/aabb${file.replaceAll("-", "").slice(4)}', 'unscanned');
COMMIT;`);
    const at = { baseId: base, tableId: id, entryId: entry };
    got(await attachEntryFile(editor, at, file), "attached");
    got(await detachEntryFile(manager, at, file), "detached");
    const [off, on] = await historyOf(table, entry);
    expect([off, on].map((one) => valuesOf(one!))).toEqual([
      { files: [[file], []] },
      { files: [[], [file]] },
    ]);
    expect(JSON.stringify(on)).toContain("plan.txt");
    expect((await lines(base))[0]!.fields).toContainEqual({
      id: "files",
      name: null,
      type: null,
      deleted: false,
    });
  });

  it("includes the trash, and goes with the entry, the field and the table", async () => {
    const table = await place("Papierkorb");
    const { base, name } = table;
    const { id: extra } = await addField(table, {
      name: "Weg",
      type: "text",
    });
    const [a, b] = [
      await addEntry(table, { [name]: "a", [extra]: "x" }),
      await addEntry(table, { [name]: "b" }),
    ];
    await set(editor, table, a, { [extra]: "y" });
    await set(editor, table, a, { [extra]: "z", [name]: "a2" });
    await restore.entry(table, await remove.entry(table, a));
    expect(kinds(await historyOf(table, a))).toEqual([
      "restored",
      "deleted",
      "changed",
      "changed",
      "created",
    ]);
    const before = (await lines(base)).find(({ created }) => created > 0)!;
    expect(numbers(before)).toMatchObject({
      created: 2,
      deleted: 1,
      restored: 1,
    });

    // In the trash it still has its name.
    await remove.entry(table, b);
    expect((await changesOn(base, before))[0]).toMatchObject({
      entry: { id: b, name: "b", deleted: true },
      kind: "deleted",
    });
    expire("entry", b);
    await purge(["entry", b]);
    const after = (await lines(base)).find(({ id }) => id === before.id)!;
    expect(after).toMatchObject({ created: 1, deleted: 1 });
    expect(
      (await changesOn(base, before)).filter(({ entry }) => entry.id === b),
    ).toEqual([]);

    await remove.field(table, extra);
    const [line] = await lines(base, { accountId: ids.editor });
    expect(line!.fields).toContainEqual({
      id: extra,
      name: "Weg",
      type: "text",
      deleted: true,
    });
    expire("field", extra);
    await purge(["field", extra]);
    // One change was only about it. The entry still counts once.
    expect(
      (await historyOf(table, a))
        .filter(({ kind }) => kind === "changed")
        .map(valuesOf),
    ).toEqual([{ [name]: ["a", "a2"] }]);
    expect((await lines(base, { accountId: ids.editor }))[0]).toMatchObject({
      changed: 1,
      operations: 1,
      fields: [{ id: name }],
    });

    const other = await newTable(base, "Bleibt");
    await addEntry(other, { [other.name]: "c" });
    const shownIn = async () =>
      new Set(
        (await lines(base)).flatMap(({ tables }) => tables.map(({ id }) => id)),
      );
    expect(await shownIn()).toEqual(new Set([table.id, other.id]));
    const deleted = await remove.table(table);
    expect(await shownIn()).toEqual(new Set([other.id]));
    expect(await changesOn(base, before)).toEqual([]);
    await restore.table(table, deleted);
    expect(await shownIn()).toEqual(new Set([table.id, other.id]));
    await remove.table(table);
    expire("table", table.id);
    await purge(["table", table.id]);
    expect(
      sql(
        `SELECT count(*) FROM app.base_history_change WHERE table_id = '${table.id}'`,
      ),
    ).toBe("0");
    expect(await shownIn()).toEqual(new Set([other.id]));
  });

  it("names an account that is deleted no more, not as a value either", async () => {
    const table = await place("Konto");
    const { base, name } = table;
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${base}', '${ws.own}', 'base', '${ids.gone}', id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor';`);
    const { id: who } = await addField(table, { name: "Wer", type: "person" });
    const entry = await addEntry(table, { [name]: "a", [who]: ids.gone });
    const token = `${randomUUID()}`;
    const { hash, displayPrefix } = createApiTokenValue();
    admin(
      `INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES ('${token}', '${ids.gone}', 'Privat', '${hash}', '${displayPrefix}');`,
    );
    await set({ ...actor("gone"), tokenId: token }, table, entry, {
      [name]: "b",
    });
    admin(`INSERT INTO app.instance_admin (user_id) VALUES ('${ids.outsider}');
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.outsider}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.outsider}';`);
    expect(
      acting(
        "outsider",
        `SELECT app.delete_account('${ids.gone}') ->> 'status';`,
      ),
    ).toMatch(/^deleted$/m);
    const all = await historyOf(table, entry);
    expect(all.map(valuesOf)).toEqual([
      { [who]: [ids.gone, null] },
      { [name]: ["a", "b"] },
      { [name]: [null, "a"], [who]: [null, ids.gone] },
    ]);
    expect(all[1]!.line.actor).toMatchObject({
      tokenName: "Gelöschtes Token",
      account: { name: "Gelöschtes Konto" },
    });
    expect(all[0]!.changes[0]).toMatchObject({
      before: { names: ["Gelöschtes Konto"] },
    });
    expect(JSON.stringify(all)).not.toMatch(/Konto gone|Privat/);
  });
});

describe("other operations", () => {
  it("an import is one line, whatever parts it has, with its links in it", async () => {
    const base = await newBase("Import", { editor: "editor" });
    const count = 1200;
    const table = (id: string, other: string) => ({
      id,
      name: `Tabelle ${id}`,
      fields: [
        { id: "n", name: "Name", type: "text" },
        {
          id: "l",
          name: "Verknüpft",
          type: "link",
          link: { kind: "entry", multiple: true, table: other, otherSide: "l" },
        },
      ],
      entries: Array.from({ length: id === "a" ? count : 1 }, (_, n) => ({
        id: `${id}${n}`,
        values: { n: `${id}${n}`, ...(id === "a" && { l: ["b0"] }) },
        description: n === 0 ? "Mit Text" : undefined,
      })),
    });
    type Import = { id: string; status: string; version: number };
    const settle = async (response: Response) => {
      expect(response.ok, await response.clone().text()).toBe(true);
      const { id } = (await response.json()) as Import;
      return waitFor(
        async () =>
          (await (await send("GET", `/base-imports/${id}`)).json()) as Import,
        ({ status }) =>
          !["reading", "previewing", "executing"].includes(status),
        100_000,
        500,
      );
    };
    let own = (await (
      await send("POST", `/bases/${base}/imports`, "manager", {
        format: "buketz-base",
      })
    ).json()) as Import;
    await send("POST", `/base-imports/${own.id}/content`, "manager", {
      format: "buketz-base",
      formatVersion: 1,
      source: "verlauf",
      base: { name: "Import" },
      tables: [table("a", "b"), table("b", "a")],
    });
    for (const step of ["reading", "preview", "execution"]) {
      const at = `/base-imports/${own.id}/${step}`;
      own = await settle(
        await send("POST", at, "manager", undefined, own.version),
      );
    }
    expect(own.status).toBe("executed");
    const [line, ...others] = await lines(base);
    expect(others).toEqual([]);
    expect(line).toMatchObject({
      kind: "import",
      actor: { type: "agent", tokenName: "Agent manager" },
      created: count + 1,
      changed: 0,
      operations: 1,
      fields: [],
    });
    expect(line!.tables).toHaveLength(2);
    const [last] = got(
      await listBaseHistoryChanges(editor, base, line!.id, PAGE),
      "ok",
    ).items;
    expect(last).toMatchObject({ kind: "created", operationId: own.id });

    // What somebody does right after it is on another one.
    const entry = last!.entry;
    const field = last!.changes.find(({ field: { name } }) => name === "Name")!;
    await set(
      manager,
      { base, id: entry.tableId, name: field.field.id },
      entry.id,
      { [field.field.id]: "anders" },
    );
    expect((await lines(base)).map(({ kind }) => kind)).toEqual([
      "edit",
      "import",
    ]);
    expect(
      sql(
        `SELECT sum(changes) FROM app.base_history_part WHERE line_id = '${line!.id}'`,
      ),
    ).toBe(String(count + 1));
  });

  it("a conversion is one line of whoever began it, and older values stay readable", async () => {
    const table = await place("Umwandlung");
    const { base, id, name } = table;
    const { id: kind } = await addField(table, {
      name: "Art",
      type: "single_select",
    });
    const { option } = got(
      await createBaseFieldOption(manager, base, id, kind, {
        name: "Rot",
        color: "red",
      }),
      "created",
    );
    const entries = [];
    for (const value of ["a", "b"]) {
      entries.push(await addEntry(table, { [name]: value, [kind]: option.id }));
    }
    await set(editor, table, entries[0]!, { [kind]: null });
    await set(editor, table, entries[0]!, { [kind]: option.id });
    const convert = async (to: BaseFieldType) => {
      const { state } = got(
        await previewBaseConversion(manager, base, id, kind, to),
        "ok",
      ).preview;
      got(
        await convertBaseField(manager, base, id, kind, { type: to, state }),
        "started",
      );
      expect(
        await waitFor(
          async () =>
            sql(
              `SELECT count(*) FROM app.base_conversion WHERE field_id = '${kind}'`,
            ),
          (left) => left === "0",
          60_000,
          200,
        ),
      ).toBe("0");
    };
    await convert("text");
    // The name that it had then counts.
    admin(
      `UPDATE app.base_field_option SET name = 'Anders' WHERE id = '${option.id}';`,
    );
    await set(editor, table, entries[0]!, { [kind]: "Grün" });
    const [, line] = await lines(base);
    expect(line).toMatchObject({
      kind: "conversion",
      actor: { type: "account", account: { id: ids.manager } },
      changed: 2,
      operations: 1,
      conversion: { fieldId: kind, from: "single_select", to: "text" },
    });
    const told = (await historyOf(table, entries[0]!)).map(
      ({ changes }: BaseEntryHistoryChange) => {
        const one = changes.find(({ field }) => field.id === kind)!;
        if (!("before" in one)) throw new Error("a list");
        return [one.before, one.after].map(
          (value) => value && [value.type, value.names?.[0] ?? value.value],
        );
      },
    );
    const red = ["single_select", "Rot"];
    expect(told).toEqual([
      [
        ["text", "Rot"],
        ["text", "Grün"],
      ],
      [red, ["text", "Rot"]],
      [null, red],
      [red, null],
      [null, red],
    ]);
  });

  it("a rule is an actor of its own, named to who manages the base", async () => {
    const table = await place("Regel");
    const { base, id, name } = table;
    const { id: state } = await addField(table, {
      name: "Stand",
      type: "text",
    });
    const rule = randomUUID();
    admin(`INSERT INTO app.automation (id, workspace_id, place_id, account_id, table_id, trigger_type, action)
  VALUES ('${rule}', '${ws.own}', '${base}', '${ids.manager}', '${id}', 'entry.created',
          '{"type": "set_field", "fieldId": "${state}", "value": "neu"}');`);
    const entry = await addEntry(table, { [name]: "a" });
    const shown = async (who: Actor) =>
      (await historyOf(table, entry, who)).map(({ line }) => [
        line.actor.account?.id,
        line.actor.automation,
      ]);
    await waitFor(
      () => shown(manager),
      (all) => all.length === 2,
      60_000,
      200,
    );
    expect(await shown(manager)).toEqual([
      [ids.manager, { id: rule }],
      [ids.manager, null],
    ]);
    expect(await shown(editor)).toEqual([
      [ids.manager, { id: null }],
      [ids.manager, null],
    ]);
    expect(await lines(base, { accountId: ids.manager })).toHaveLength(1);
  });
});

describe("the rights", () => {
  it("only who may see the history reads it, in every way", async () => {
    const table = await place("Rechte");
    const { base, id, name } = table;
    const entry = await addEntry(table, { [name]: "geheim" });
    const [line] = await lines(base, {}, manager);
    const [{ operationId }] = (await changesOn(base, line!, manager)) as [
      BaseHistoryChange,
    ];
    const elsewhere = await place("Andere");
    const ways: ((who: Actor, at?: string) => Promise<{ status: string }>)[] = [
      (who, at = base) => listBaseHistory(who, at, PAGE),
      (who, at = base) => listBaseHistoryChanges(who, at, line!.id, PAGE),
      (who, at = base) =>
        listBaseEntryHistory(
          who,
          { baseId: at, tableId: id, entryId: entry },
          PAGE,
        ),
      (who, at = base) => getBaseHistoryChange(who, at, operationId, entry),
    ];
    for (const [n, way] of ways.entries()) {
      expect((await way(editor)).status, `${n}`).toBe("ok");
      expect(await way(actor("reader")), `${n}`).toEqual({
        status: "forbidden",
      });
      for (const who of ["plain", "stranger", "outsider"] as const) {
        expect(await way(actor(who)), `${n} ${who}`).toEqual({
          status: "not_found",
        });
      }
    }
    // The ids of one base open nothing in another.
    const answers = [];
    for (const way of ways.slice(1)) {
      answers.push(await way(editor, elsewhere.base));
    }
    expect(answers).toEqual([
      { status: "no_line" },
      { status: "not_found" },
      { status: "ok", change: null },
    ]);

    // The tables themselves show no more, and nobody writes them.
    const counted = (who: Parameters<typeof acting>[0]) =>
      acting(
        who,
        `SELECT (SELECT count(*) FROM app.base_history_line WHERE base_id = '${base}') || '|' ||
        (SELECT count(*) FROM app.base_history_part WHERE base_id = '${base}') || '|' ||
        (SELECT count(*) FROM app.base_history_changes('${base}', '${line!.id}', NULL, NULL, NULL, 10, NULL, 10));`,
      );
    expect(counted("editor")).toContain("1|1|1");
    for (const who of ["reader", "plain", "stranger", "outsider"] as const) {
      expect(counted(who), who).toContain("0|0|0");
    }
    for (const statement of [
      "SELECT count(*) FROM app.base_history_change;",
      "DELETE FROM app.base_history_line;",
      "UPDATE app.base_history_part SET changes = 0;",
      "INSERT INTO app.base_history_line (workspace_id, base_id, kind, actor) SELECT workspace_id, id, 'edit', '' FROM app.base;",
    ]) {
      expect(acting("manager", statement), statement).toContain(
        "permission denied",
      );
    }
    // Only the worker takes something away.
    expect(acting("manager", "SELECT app.purge_base_history(10);")).toContain(
      "only the worker",
    );
  });
});

describe("how long a workspace keeps it", () => {
  const days = (who: Actor, value: unknown, confirmed: number | null = null) =>
    changeWorkspaceHistory(who, ws.own, {
      days: value,
      version: Number(
        sql(
          `SELECT version FROM app.workspace_setting WHERE workspace_id = '${ws.own}'`,
        ),
      ),
      confirmed,
    });

  it("is up to its admins, who agree to what a shorter time deletes", async () => {
    admin(`UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'admin')
  WHERE workspace_id = '${ws.own}' AND user_id = '${ids.half}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.half}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.half}';`);
    const boss = actor("half");
    expect(await getWorkspaceHistory(boss, ws.own)).toMatchObject({
      status: "ok",
      days: 365,
    });
    for (const [who, status] of [
      [manager, "forbidden"],
      [{ ...boss, tokenId: tokens.boss }, "forbidden"],
      [actor("stranger"), "not_found"],
      [actor("outsider"), "not_found"],
    ] as const) {
      expect((await getWorkspaceHistory(who, ws.own)).status).toBe(status);
      expect((await days(who, 30)).status).toBe(status);
    }
    for (const wrong of [0, 1.5, "ewig", 36_501]) {
      expect(await days(boss, wrong)).toEqual({ status: "invalid" });
    }

    const table = await place("Frist");
    const { base, name } = table;
    const entry = await addEntry(table, { [name]: "a" });
    await set(editor, table, entry, { [name]: "b" });
    await set(editor, table, entry, { [name]: "c" });
    const [changed, made] = await lines(base);
    const age = (line: BaseHistoryLine, by: number) =>
      admin(`UPDATE app.base_history_line SET created_at = now() - interval '${by} days' WHERE id = '${line.id}';
UPDATE app.base_history_part SET started_at = now() - interval '${by} days', ended_at = now() - interval '${by} days' WHERE line_id = '${line.id}';`);
    age(changed!, 40);
    age(made!, 400);
    // The one that is over already is no loss of this change.
    expect(await days(boss, 30)).toEqual({
      status: "confirmation_required",
      entries: 2,
    });
    expect(await days(boss, 30, 1)).toMatchObject({ entries: 2 });
    expect(await lines(base)).toHaveLength(2);
    expect(await days(boss, 30, 2)).toEqual({ status: "changed" });
    expect(
      await changeWorkspaceHistory(boss, ws.own, {
        days: 20,
        version: 1,
        confirmed: null,
      }),
    ).toMatchObject({ status: "version_conflict" });
    // Longer needs no confirmation.
    expect(await days(boss, "unlimited")).toEqual({ status: "changed" });
    const clean = async (done: (left: BaseHistoryLine[]) => boolean) => {
      psql(
        "buketz_app",
        "INSERT INTO job (type) VALUES ('base_history.cleanup')",
      );
      return waitFor(() => lines(base), done, 60_000, 200);
    };
    const waiting = () =>
      sql(
        "SELECT count(*) FROM app.job WHERE type = 'base_history.cleanup' AND status IN ('queued', 'running')",
      );
    await clean(() => waiting() === "0");
    expect(await lines(base)).toHaveLength(2);
    expect(await days(boss, 365)).toMatchObject({ entries: 1 });
    expect(await days(boss, 365, 1)).toEqual({ status: "changed" });
    const left = await clean((all) => all.length === 1);
    expect(left.map((line) => line.id)).toEqual([changed!.id]);
    expect(kinds(await historyOf(table, entry))).toEqual([
      "changed",
      "changed",
    ]);
  });
});
