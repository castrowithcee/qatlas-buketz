import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  attachEntryFile,
  changeBaseEntry,
  changeBaseFieldOption,
  convertBaseField,
  createBaseEntry,
  createBaseFieldOption,
  deleteBaseEntries,
  detachEntryFile,
  getBaseUndo,
  listBaseHistoryChanges,
  listEntryFiles,
  previewBaseConversion,
  previewBaseUndo,
  undoBaseHistory,
  withOperationKey,
  writeBaseEntries,
  type BaseEntryChange,
  type BaseEntryCreation,
  type BaseUndo,
  type BaseUndoKept,
  type BaseUndoTarget,
} from "@/lib/bases";
import { undoInParts } from "@/lib/bases/history-undo-job";
import { nameOperation } from "@/lib/bases/operation";
import { withSharedTransaction } from "@/lib/db";
import type { BaseFieldType } from "@/lib/fields/value";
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
  sql,
  tearDown,
  trashOf,
  ws,
  type Table,
} from "./bases-papierkorb-daten";
import {
  agent,
  editor,
  historyOf,
  lines,
  place,
  set,
  setUpHistory,
} from "./bases-verlauf-daten";
import { waitFor } from "./stack";

// Taking back what the history of a base has. The operations run against the runtime role through psql-db.ts, the worker
// is the one of the stack.
vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(setUpHistory);
afterAll(tearDown);

const previewOf = async (base: string, target: BaseUndoTarget, who = editor) =>
  got(await previewBaseUndo(who, base, target), "ok").preview;
/** Takes it back as it is now, and waits for the worker if need be. */
async function undo(
  base: string,
  target: BaseUndoTarget,
  who = editor,
  { state } = { state: "" },
): Promise<BaseUndo> {
  const seen = state || (await previewOf(base, target, who)).state;
  const begun = got(
    await undoBaseHistory(who, base, { ...target, state: seen }),
    "ok",
  ).undo;
  return ended(base, begun.id);
}
const ended = (base: string, id: string) =>
  waitFor(
    async () => got(await getBaseUndo(manager, base, id), "ok").undo!,
    ({ status }) => status !== "running",
    120_000,
    200,
  );
const numbers = ({
  total,
  changed,
  trashed,
  restored,
  kept,
}: Pick<BaseUndo, "total" | "changed" | "trashed" | "restored" | "kept">) => ({
  total,
  changed,
  trashed,
  restored,
  kept,
});
const NONE = { changed: 0, trashed: 0, restored: 0, kept: 0 };
const told = (reasons: BaseUndoKept[]) =>
  reasons.map(({ entry, field, reason }) => [
    entry?.name ?? null,
    field?.name ?? field?.id ?? null,
    reason,
  ]);
const lineOf = async (base: string, who: Actor = editor) =>
  (await lines(base, { accountId: who.accountId }))[0]!;
const write = async (
  who: Actor,
  { base, id }: Table,
  inputs: (BaseEntryCreation | BaseEntryChange)[],
) => got(await writeBaseEntries(who, base, id, inputs), "written").results;
const valuesOf = async (table: Table, entry: string) =>
  (await readEntry(table, entry)).values;
/** By entry the value of a field, also in the trash. */
const allOf = (table: Table, field: string) =>
  json<Record<string, unknown>>(
    `SELECT json_object_agg(id, doc -> '${field}') FROM app.base_entry_with_trash WHERE table_id = '${table.id}'`,
  );

describe("5,000 entries that a token changed in 50 calls", () => {
  it("come back by the worker, but for what others change meanwhile, and once more by the undo of that", async () => {
    const table = await place("Viele");
    const { base, name } = table;
    const { id: stock } = await addField(table, {
      name: "Bestand",
      type: "number",
    });
    const entries: string[] = [];
    for (let part = 0; part < 5; part++) {
      const made = await write(
        manager,
        table,
        Array.from({ length: 1000 }, (_, n) => ({
          values: { [name]: `W${part * 1000 + n}`, [stock]: 1 },
        })),
      );
      entries.push(...made.map((one) => got(one, "created").id));
    }
    for (let part = 0; part < 50; part += 5) {
      await Promise.all(
        [0, 1, 2, 3, 4].map((n) =>
          write(
            agent("stock"),
            table,
            entries.slice((part + n) * 100, (part + n + 1) * 100).map((id) => ({
              id,
              version: 1,
              values: { [stock]: 2 },
            })),
          ),
        ),
      );
    }
    const [line] = await lines(base);
    expect(line).toMatchObject({ changed: 5000, operations: 50 });
    // Before the preview.
    await set(editor, table, entries[0]!, { [stock]: 100 });
    const preview = await previewOf(base, { lineId: line!.id });
    expect(numbers(preview)).toEqual({
      ...NONE,
      total: 5000,
      changed: 4999,
      kept: 1,
    });
    expect(told(preview.reasons)).toEqual([["W0", "Bestand", "changed"]]);

    // Between the preview and the undo, and while that runs.
    await set(editor, table, entries[1]!, { [stock]: 101 });
    const begun = got(
      await undoBaseHistory(editor, base, {
        lineId: line!.id,
        state: preview.state,
      }),
      "ok",
    ).undo;
    expect(begun).toMatchObject({ status: "running", total: 5000 });
    // Asked for again it is the same one.
    const again = await undoBaseHistory(editor, base, {
      lineId: line!.id,
      state: preview.state,
    });
    expect(got(again, "ok").undo.id).toBe(begun.id);
    const meanwhile = entries.filter((_, n) => n > 1 && n % 500 === 2);
    for (const [n, entry] of meanwhile.entries()) {
      const mine = async () =>
        changeBaseEntry(editor, base, table.id, entry, {
          version: (await readEntry(table, entry)).version,
          values: { [stock]: 200 + n },
        });
      let written = await mine();
      // The undo came first.
      while (written.status === "version_conflict") written = await mine();
      got(written, "changed");
    }
    const done = await ended(base, begun.id);
    expect(done).toMatchObject({ status: "done", total: 5000, done: 5000 });
    const now = allOf(table, stock);
    const mine = new Map([
      [entries[0]!, 100],
      [entries[1]!, 101],
      ...meanwhile.map((entry, n) => [entry, 200 + n] as const),
    ]);
    expect(
      entries.filter((entry) => now[entry] !== (mine.get(entry) ?? 1)),
    ).toEqual([]);
    expect(done.changed + done.kept).toBe(5000);
    expect(done.kept).toBeGreaterThanOrEqual(2);

    const [last] = await lines(base, { tableId: table.id });
    const undone = (await lines(base)).find(
      ({ id }) => id === done.historyLineId,
    )!;
    expect(last).toBeDefined();
    expect(undone).toMatchObject({
      kind: "undo",
      changed: done.changed,
      operations: 1,
      actor: { type: "account", account: { id: ids.editor } },
    });
    expect(
      (await lines(base)).find(({ id }) => id === line!.id)!.undoneBy,
    ).toMatchObject([
      {
        lineId: undone.id,
        operationId: null,
        actor: { account: { id: ids.editor } },
      },
    ]);

    // The undo is an operation like any other.
    const back = await undo(base, { lineId: undone.id }, manager);
    expect(back.status).toBe("done");
    const then = allOf(table, stock);
    expect(
      entries.filter((entry) => then[entry] !== (mine.get(entry) ?? 2)),
    ).toEqual([]);
  }, 300_000);
});

describe("a line with all kinds of changes", () => {
  it("is taken back as a whole or by operation, and what others changed stays", async () => {
    const table = await place("Alles");
    const { base, id, name } = table;
    const { id: count } = await addField(table, {
      name: "Menge",
      type: "number",
    });
    const add = (title: string) =>
      addEntry(table, { [name]: title, [count]: 1 });
    const [a, b, gone, kept] = [
      await add("a"),
      await add("b"),
      await add("weg"),
      await add("bleibt weg"),
    ];
    await set(editor, table, a, { [count]: 2 });
    await set(editor, table, b, { [count]: 2, [name]: "b2" });
    await set(editor, table, a, { [count]: 3 });
    const [fresh, taken] = (
      await write(editor, table, [
        { values: { [name]: "neu" } },
        { values: { [name]: "neu und geändert" } },
      ])
    ).map((one) => got(one, "created").id) as [string, string];
    await set(editor, table, fresh, { [count]: 9 });
    const versions = await Promise.all(
      [gone, kept].map(async (entry) => ({
        id: entry,
        version: (await readEntry(table, entry)).version,
      })),
    );
    got(await deleteBaseEntries(editor, base, id, versions), "written");
    // Others.
    await change(table, b, { [name]: "vom Leiter" });
    await change(table, taken, { [name]: "übernommen" });

    const line = await lineOf(base);
    expect(line).toMatchObject({ created: 2, changed: 3, deleted: 2 });

    // Only the last of the two changes of a.
    const last = (await historyOf(table, a))[0]!;
    const one = await previewOf(base, {
      lineId: line.id,
      operationId: last.operationId,
    });
    expect(numbers(one)).toEqual({ ...NONE, total: 1, changed: 1 });
    const first = (await historyOf(table, a))[1]!;
    const covered = await previewOf(base, {
      lineId: line.id,
      operationId: first.operationId,
    });
    expect(told(covered.reasons)).toEqual([["a", "Menge", "changed"]]);
    await undo(base, { lineId: line.id, operationId: last.operationId });
    expect(await valuesOf(table, a)).toEqual({ [name]: "a", [count]: 2 });
    expect(
      (await lines(base)).find(({ id: at }) => at === line.id)!.undoneBy,
    ).toMatchObject([{ operationId: last.operationId }]);

    const preview = await previewOf(base, { lineId: line.id });
    // a has a later change, that of the undo.
    expect(numbers(preview)).toEqual({
      total: 6,
      changed: 1,
      trashed: 1,
      restored: 2,
      kept: 3,
    });
    expect(told(preview.reasons).sort()).toEqual([
      ["a", "Menge", "changed"],
      ["vom Leiter", "Name", "changed"],
      ["übernommen", null, "changed"],
    ]);
    // Reading alone has done nothing.
    expect(await valuesOf(table, b)).toMatchObject({ [count]: 2 });

    const done = await undo(base, { lineId: line.id });
    expect(numbers(done)).toEqual(numbers(preview));
    expect(told(done.reasons).sort()).toEqual(told(preview.reasons).sort());
    expect(await valuesOf(table, b)).toEqual({
      [name]: "vom Leiter",
      [count]: 1,
    });
    expect(await valuesOf(table, gone)).toEqual({ [name]: "weg", [count]: 1 });
    expect(await trashOf(base)).toEqual([`entry ${fresh}`]);

    // Once more: nothing is left to do, and nothing happens.
    const before = await lines(base);
    const again = await undo(base, { lineId: line.id });
    expect(numbers(again)).toEqual({ ...NONE, total: 6, kept: 3 });
    expect(again.historyLineId).toBeNull();
    expect((await lines(base)).length).toBe(before.length);

    // The undo of the undo.
    const back = await undo(base, { lineId: done.historyLineId! });
    expect(numbers(back)).toEqual({
      total: 4,
      changed: 1,
      trashed: 2,
      restored: 1,
      kept: 0,
    });
    expect(await valuesOf(table, fresh)).toEqual({ [name]: "neu", [count]: 9 });
    expect(await valuesOf(table, b)).toMatchObject({ [count]: 2 });
    expect((await trashOf(base)).sort()).toEqual(
      [`entry ${gone}`, `entry ${kept}`].sort(),
    );
  });

  it("goes back only to where the preview has seen it", async () => {
    const table = await place("Später");
    const { base, name } = table;
    const [a, b, c] = [
      await addEntry(table, { [name]: "a" }),
      await addEntry(table, { [name]: "b" }),
      await addEntry(table, { [name]: "c" }),
    ];
    const keyed = withOperationKey(editor, "lauf");
    await set(keyed, table, a, { [name]: "a1" });
    await set(keyed, table, b, { [name]: "b1" });
    const line = await lineOf(base);
    const { state } = await previewOf(base, { lineId: line.id });
    // By the same operation, on the same line.
    await set(keyed, table, b, { [name]: "b2" });
    await set(keyed, table, c, { [name]: "c1" });
    const other = await addEntry(table, { [name]: "d" });
    expect((await lineOf(base)).id).toBe(line.id);
    const done = await undo(base, { lineId: line.id }, editor, { state });
    expect(numbers(done)).toEqual({ ...NONE, total: 2, changed: 1, kept: 1 });
    expect(told(done.reasons)).toEqual([["b2", null, "changed"]]);
    const names = await Promise.all(
      [a, b, c, other].map(
        async (entry) => (await readEntry(table, entry)).name,
      ),
    );
    expect(names).toEqual(["a", "b2", "c1", "d"]);
    // With another preview, the rest.
    await undo(base, { lineId: line.id });
    expect((await readEntry(table, b)).name).toBe("b");
    expect((await readEntry(table, c)).name).toBe("c");
    // What comes now is not on a line that was taken back.
    await set(editor, table, a, { [name]: "a3" });
    const [next] = await lines(base);
    expect(next).toMatchObject({ kind: "edit", undoneBy: [], operations: 1 });
    expect(next!.id).not.toBe(line.id);
    for (const wrong of ["", "x", state.slice(3)]) {
      expect(
        await undoBaseHistory(editor, base, { lineId: line.id, state: wrong }),
      ).toEqual({ status: "invalid_state" });
    }
  });

  it("names what was deleted for good since the preview, and what is over the time of the trash", async () => {
    const table = await place("Endgültig");
    const { base, name } = table;
    const [a, b, c] = [
      await addEntry(table, { [name]: "a" }),
      await addEntry(table, { [name]: "b" }),
      await addEntry(table, { [name]: "c" }),
    ];
    const keyed = withOperationKey(manager, "löschen");
    for (const entry of [a, b]) {
      const { version } = await readEntry(table, entry);
      got(
        await deleteBaseEntries(keyed, base, table.id, [
          { id: entry, version },
        ]),
        "written",
      );
    }
    await set(keyed, table, c, { [name]: "c1" });
    const line = await lineOf(base, manager);
    const operationId = (await historyOf(table, c))[0]!.operationId;
    const target = { lineId: line.id, operationId };
    const { state, ...seen } = await previewOf(base, target);
    expect(numbers(seen)).toEqual({
      ...NONE,
      total: 3,
      restored: 2,
      changed: 1,
    });
    expire("entry", a);
    const over = await previewOf(base, target);
    expect(told(over.reasons)).toEqual([["a", null, "gone"]]);
    await purge(["entry", a]);
    const done = await undo(base, target, editor, { state });
    expect(numbers(done)).toEqual({
      total: 3,
      trashed: 0,
      restored: 1,
      changed: 1,
      kept: 1,
    });
    expect(done.reasons).toEqual([
      { entry: null, field: null, reason: "gone" },
    ]);
  });
});

describe("the parts of an entry", () => {
  it("come back unless the field is deleted, converted or takes the value no more", async () => {
    const table = await place("Felder");
    const { base, id, name } = table;
    const field = async (title: string, type: BaseFieldType) =>
      (await addField(table, { name: title, type })).id;
    const [text, turned, extra, kind, who] = [
      await field("Notiz", "long_text"),
      await field("Umgewandelt", "text"),
      await field("Gelöscht", "number"),
      await field("Art", "single_select"),
      await field("Wer", "person"),
    ];
    const option = async (title: string) =>
      got(
        await createBaseFieldOption(manager, base, id, kind, {
          name: title,
          color: "red",
        }),
        "created",
      ).option;
    const [red, blue] = [await option("Rot"), await option("Blau")];
    const entry = await addEntry(table, {
      [name]: "a",
      [text]: "Alt",
      [turned]: "12",
      [extra]: 1,
      [kind]: red.id,
      [who]: ids.half,
    });
    const other = await addEntry(table, { [name]: "b", [who]: ids.half });
    await set(editor, table, entry, {
      [text]: "Neu",
      [turned]: "13",
      [extra]: 2,
      [kind]: blue.id,
      [who]: null,
    });
    await set(editor, table, other, { [who]: ids.reader });
    const line = await lineOf(base);
    // Nobody can choose it any more, but it was there.
    got(
      await changeBaseFieldOption(manager, base, id, kind, red.id, {
        version: red.version,
        active: false,
      }),
      "changed",
    );
    await remove.field(table, extra);
    const { state } = got(
      await previewBaseConversion(manager, base, id, turned, "number"),
      "ok",
    ).preview;
    got(
      await convertBaseField(manager, base, id, turned, {
        type: "number",
        state,
      }),
      "started",
    );
    await waitFor(
      async () => (await valuesOf(table, entry))[turned],
      (value) => value === 13,
      60_000,
      200,
    );
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.half}';`,
    );
    try {
      const preview = await previewOf(base, { lineId: line.id });
      const reasons = [
        ["a", "Gelöscht", "field_deleted"],
        ["a", "Umgewandelt", "converted"],
        ["a", "Wer", "invalid"],
        ["b", "Wer", "invalid"],
      ];
      expect(told(preview.reasons).sort()).toEqual(reasons);
      expect(numbers(preview)).toEqual({
        ...NONE,
        total: 2,
        changed: 1,
        kept: 2,
      });
      const done = await undo(base, { lineId: line.id });
      expect(numbers(done)).toEqual(numbers(preview));
      expect(told(done.reasons).sort()).toEqual(reasons);
      expect(await valuesOf(table, entry)).toEqual({
        [name]: "a",
        [text]: "Alt",
        [turned]: 13,
        [kind]: red.id,
      });
    } finally {
      admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${ws.own}', '${ids.half}', id FROM app.role WHERE workspace_id IS NULL AND key = 'member';`);
    }
    // The conversion itself stays.
    const [conversion] = (await lines(base)).filter(
      ({ kind: of }) => of === "conversion",
    );
    expect(
      await previewBaseUndo(editor, base, { lineId: conversion!.id }),
    ).toEqual({ status: "conversion" });
    expect(
      await undoBaseHistory(manager, base, {
        lineId: conversion!.id,
        state: "x",
      }),
    ).toEqual({ status: "conversion" });
  });

  it("include its text and the files attached to it", async () => {
    const table = await place("Text und Dateien");
    const { base, id, name } = table;
    const { id: plans } = await addField(table, {
      name: "Pläne",
      type: "file",
    });
    const file = (title: string) => {
      const at = randomUUID();
      admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, base_id, name) VALUES ('${at}', '${ws.own}', '${base}', '${title}');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state)
  VALUES ('${at}', '${ws.own}', 1, '${title}', 'text/plain', 0, repeat('0', 64),
          'aa/bb/aabb${at.replaceAll("-", "").slice(4)}', 'unscanned');
COMMIT;`);
      return at;
    };
    const [one, two, three, late] = [
      file("1.txt"),
      file("2.txt"),
      file("3.txt"),
      file("4.txt"),
    ];
    const { entry } = got(
      await createBaseEntry(manager, base, id, {
        values: { [name]: "a", [plans]: [one, two] },
        description: "Vorher",
      }),
      "created",
    );
    const ref = { baseId: base, tableId: id, entryId: entry.id };
    got(await attachEntryFile(manager, ref, one), "attached");
    const keyed = withOperationKey(editor, "eins");
    got(
      await changeBaseEntry(keyed, base, id, entry.id, {
        version: 1,
        values: { [plans]: [two, three] },
        description: { text: "Nachher", revision: 1 },
      }),
      "changed",
    );
    got(await detachEntryFile(keyed, ref, one), "detached");
    got(await attachEntryFile(keyed, ref, two), "attached");
    // Somebody else adds one, which is not of the operation.
    await change(table, entry.id, { [plans]: [two, three, late] });
    const line = await lineOf(base);
    const done = await undo(base, { lineId: line.id });
    expect(numbers(done)).toEqual({ ...NONE, total: 1, changed: 1 });
    const now = await readEntry(table, entry.id);
    expect(now.description).toBe("Vorher");
    expect(now.values[plans]).toEqual([two, late, one]);
    const attached = await listEntryFiles(manager, ref, {
      limit: 10,
      after: null,
    });
    expect(attached!.items.map((it) => it.id)).toEqual([one]);

    // Somebody writes on, and that stays.
    got(
      await changeBaseEntry(manager, base, id, entry.id, {
        description: {
          text: "Vorher und mehr",
          revision: now.descriptionRevision!,
        },
      }),
      "changed",
    );
    const back = await previewOf(base, { lineId: done.historyLineId! });
    expect(told(back.reasons)).toEqual([["a", "description", "changed"]]);
  });

  it("include links, at both ends and as far as there is room", async () => {
    const orders = await place("Aufträge");
    const goods = await newTable(orders.base, "Lager");
    const { base } = orders;
    const link = async (
      from: Table,
      title: string,
      to: Table,
      multiple: boolean,
      other?: boolean,
    ) => {
      const made = await addField(from, {
        name: title,
        type: "link",
        link: {
          kind: "entry",
          tableId: to.id,
          multiple,
          ...(other !== undefined && {
            otherSide: { name: `${title} zurück`, multiple: other },
          }),
        },
      });
      return [made.id, made.link!.target!.fieldId!] as const;
    };
    // One order has one place, and a place one order.
    const [at, back] = await link(orders, "Platz", goods, false, false);
    const [many] = await link(orders, "Waren", goods, true, true);
    const [p, q, r] = [
      await addEntry(goods, { [goods.name]: "p" }),
      await addEntry(goods, { [goods.name]: "q" }),
      await addEntry(goods, { [goods.name]: "r" }),
    ];
    const [a, b] = [
      await addEntry(orders, { [orders.name]: "a", [at]: [p], [many]: [p, q] }),
      await addEntry(orders, { [orders.name]: "b", [at]: [q] }),
    ];
    // They swap, which goes only in steps.
    const keyed = withOperationKey(editor, "tausch");
    await set(keyed, orders, a, { [at]: [] });
    await set(keyed, orders, b, { [at]: [p] });
    await set(keyed, orders, a, { [at]: [q], [many]: [q, r] });
    const swap = await lineOf(base);
    const preview = await previewOf(base, { lineId: swap.id });
    // The places change as well, but for q in Waren.
    expect(numbers(preview)).toEqual({ ...NONE, total: 5, changed: 5 });
    const done = await undo(base, { lineId: swap.id });
    expect(numbers(done)).toEqual(numbers(preview));
    expect(await valuesOf(orders, a)).toMatchObject({
      [at]: [p],
      [many]: [q, p],
    });
    expect(await valuesOf(orders, b)).toMatchObject({ [at]: [q] });
    expect(await valuesOf(goods, r)).toEqual({ [goods.name]: "r" });

    // Meanwhile somebody else has the place, or there is another one.
    const again = withOperationKey(editor, "frei");
    await set(again, orders, a, { [at]: [] });
    await set(again, orders, b, { [at]: [] });
    const free = await lineOf(base);
    const c = await addEntry(orders, { [orders.name]: "c" });
    await change(orders, c, { [at]: [p] });
    await change(orders, b, { [at]: [r] });
    const operationId = (await historyOf(orders, a))[0]!.operationId;
    const full = await undo(base, { lineId: free.id, operationId });
    expect(full).toMatchObject({ changed: 0, kept: 4 });
    expect(told(full.reasons).sort()).toEqual([
      ["a", "Platz", "taken"],
      ["b", "Platz", "taken"],
      ["p", "Platz zurück", "taken"],
      ["q", "Platz zurück", "taken"],
    ]);
    expect(await valuesOf(goods, p)).toMatchObject({ [back]: [c] });

    // A new entry with links, and one that is deleted with them: both ends are whole again.
    const more = withOperationKey(editor, "mehr");
    const made = got(
      await createBaseEntry(more, base, orders.id, {
        values: { [orders.name]: "d", [many]: [r] },
      }),
      "created",
    ).entry.id;
    const { version } = await readEntry(goods, q);
    got(
      await deleteBaseEntries(more, base, goods.id, [{ id: q, version }]),
      "written",
    );
    expect(await valuesOf(orders, a)).toMatchObject({ [many]: [p] });
    const mixed = await undo(base, {
      lineId: (await lineOf(base)).id,
      operationId: more.operationId!,
    });
    expect(numbers(mixed)).toMatchObject({ trashed: 1, restored: 1, kept: 0 });
    expect((await valuesOf(orders, a))[many]).toEqual(
      expect.arrayContaining([p, q]),
    );
    expect(await valuesOf(goods, r)).not.toHaveProperty(many);
    expect(await trashOf(base)).toEqual([`entry ${made}`]);
    // And the other way around, the link of the new one is there again.
    await undo(base, { lineId: mixed.historyLineId! });
    expect(await valuesOf(orders, made)).toMatchObject({ [many]: [r] });

    // What was linked is in the trash.
    await set(withOperationKey(editor, "lösen"), orders, made, { [many]: [] });
    const loose = await lineOf(base);
    const looseOperation = (await historyOf(orders, made))[0]!.operationId;
    await remove.entry(goods, r);
    const missing = await previewOf(base, {
      lineId: loose.id,
      operationId: looseOperation,
    });
    expect(told(missing.reasons)).toContainEqual([
      "d",
      "Waren",
      "target_missing",
    ]);
  });

  it("tell nothing about what the account may not see", async () => {
    const orders = await place("Offen");
    const secret = await newTable(await newBase("Geheim"), "Akten");
    const { base } = orders;
    const { id: files } = await addField(orders, {
      name: "Akten",
      type: "link",
      link: { kind: "entry", tableId: secret.id, multiple: true },
    });
    const { id: count } = await addField(orders, {
      name: "Menge",
      type: "number",
    });
    const hidden = await addEntry(secret, { [secret.name]: "Streng geheim" });
    const entry = await addEntry(orders, {
      [orders.name]: "a",
      [files]: [hidden],
      [count]: 1,
    });
    await change(orders, entry, { [files]: [], [count]: 2 });
    const line = await lineOf(base, manager);
    const operationId = (await historyOf(orders, entry))[0]!.operationId;
    const target = { lineId: line.id, operationId };
    const preview = await previewOf(base, target);
    expect(told(preview.reasons)).toEqual([["a", "Akten", "no_permission"]]);
    const done = await undo(base, target);
    expect(told(done.reasons)).toEqual([["a", "Akten", "no_permission"]]);
    expect(JSON.stringify([preview, done])).not.toMatch(
      new RegExp(`${hidden}|geheim`, "i"),
    );
    // The rest of the entry came back.
    expect(await valuesOf(orders, entry)).toEqual({
      [orders.name]: "a",
      [count]: 1,
    });
    // Who sees both can bring the link back.
    await undo(base, target, manager);
    expect((await valuesOf(orders, entry))[files]).toEqual([hidden]);
  });
});

describe("at the same time", () => {
  it("waits for a change that somebody has begun, and leaves it", async () => {
    const table = await place("Gleichzeitig");
    const { base, id, name } = table;
    const [a, b] = [
      await addEntry(table, { [name]: "a" }),
      await addEntry(table, { [name]: "b" }),
    ];
    await write(editor, table, [
      { id: a, version: 1, values: { [name]: "a1" } },
      { id: b, version: 1, values: { [name]: "b1" } },
    ]);
    const line = await lineOf(base);
    const { state } = await previewOf(base, { lineId: line.id });
    const { promise: begun, resolve: begin } = Promise.withResolvers<void>();
    const { promise: over, resolve: finish } = Promise.withResolvers<void>();
    const theirs = withSharedTransaction(manager, async () => {
      got(
        await changeBaseEntry(manager, base, id, a, {
          version: 2,
          values: { [name]: "vom Leiter" },
        }),
        "changed",
      );
      begin();
      await over;
    });
    await begun;
    const ours = undo(base, { lineId: line.id }, editor, { state });
    const waiting = await waitFor(
      async () =>
        sql(
          "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%app.hold_base_undo%'",
        ),
      (count) => count === "1",
      20_000,
      100,
    );
    finish();
    await theirs;
    expect(waiting).toBe("1");
    const done = await ours;
    expect(numbers(done)).toEqual({ ...NONE, total: 2, changed: 1, kept: 1 });
    expect((await readEntry(table, a)).name).toBe("vom Leiter");
    expect((await readEntry(table, b)).name).toBe("b");
  });
});

describe("an operation of several transactions", () => {
  it("is taken back as one, like an import, also when two workers are at it and one ends", async () => {
    const table = await place("Import");
    const { base, id, name } = table;
    const run = randomUUID();
    for (const part of [0, 1]) {
      await withSharedTransaction(manager, async (client) => {
        await nameOperation(client, "import", run);
        await write(
          manager,
          table,
          Array.from({ length: 700 }, (_, n) => ({
            values: { [name]: `${part} ${n}` },
          })),
        );
      });
    }
    const [line] = await lines(base);
    expect(line).toMatchObject({ kind: "import", created: 1400 });
    const { items } = got(
      await listBaseHistoryChanges(manager, base, line!.id, {
        limit: 1,
        after: null,
      }),
      "ok",
    );
    await set(manager, table, items[0]!.entry.id, { [name]: "geändert" });
    const { state } = await previewOf(base, { lineId: line!.id });
    const { undo: begun } = got(
      await undoBaseHistory(editor, base, { lineId: line!.id, state }),
      "ok",
    );
    // Next to the worker, and it stops after one part.
    let parts = 0;
    await undoInParts(
      { actor: editor, undoId: begun.id },
      false,
      () => parts++ > 0,
    );
    const done = await ended(base, begun.id);
    expect(done).toMatchObject({
      status: "done",
      total: 1400,
      trashed: 1399,
      changed: 0,
      kept: 1,
    });
    expect(
      sql(`SELECT count(*) FROM app.base_entry WHERE table_id = '${id}'`),
    ).toBe("1");
    // More than one page has.
    expect((await trashOf(base)).length).toBe(100);
  });
});

describe("the rights", () => {
  const roleOf = (base: string, who: keyof typeof ids, key: string) =>
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${base}', '${ws.own}', 'base', '${ids[who]}', id FROM app.role WHERE workspace_id IS NULL AND key = '${key}';`);

  it("take what editing and seeing the history take, in every way", async () => {
    const table = await place("Rechte");
    const { base, name } = table;
    roleOf(base, "gone", "project_commenter");
    const entry = await addEntry(table, { [name]: "geheim" });
    await change(table, entry, { [name]: "neu" });
    const [line] = await lines(base, {}, manager);
    const { state } = await previewOf(base, { lineId: line!.id }, manager);
    const elsewhere = await place("Andere");
    const ways = [
      (who: Actor, at = base) => previewBaseUndo(who, at, { lineId: line!.id }),
      (who: Actor, at = base) =>
        undoBaseHistory(who, at, { lineId: line!.id, state }),
    ];
    const readOnly = randomUUID();
    admin(
      `INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only) VALUES ('${readOnly}', '${ids.editor}', 'Nur lesen', '${readOnly}', 'x', true);`,
    );
    const denied: [Actor, string][] = [
      [actor("reader"), "forbidden"],
      [actor("gone"), "forbidden"],
      [actor("plain"), "not_found"],
      [actor("stranger"), "not_found"],
      [actor("outsider"), "not_found"],
    ];
    for (const way of ways) {
      for (const [who, status] of [
        ...denied,
        [{ ...editor, tokenId: readOnly }, "forbidden"],
      ] as const) {
        expect(await way(who), JSON.stringify(who)).toEqual({ status });
      }
      // The line of one base is none of another.
      expect(await way(editor, elsewhere.base)).toEqual({ status: "no_line" });
    }
    admin(`UPDATE app.base SET archived_at = now() WHERE id = '${base}';`);
    for (const way of ways) {
      expect(await way(editor)).toEqual({ status: "archived" });
    }
    admin(`UPDATE app.base SET archived_at = NULL WHERE id = '${base}';`);
    expect((await readEntry(table, entry)).name).toBe("neu");

    // How it went is for everybody who sees the history.
    const { id } = await undo(base, { lineId: line!.id });
    for (const [who, status] of denied) {
      expect(await getBaseUndo(who, base, id)).toEqual({ status });
    }
    for (const at of [elsewhere.base, base]) {
      expect(await getBaseUndo(editor, at, randomUUID())).toEqual({
        status: "ok",
        undo: null,
      });
    }
    expect(await getBaseUndo(editor, elsewhere.base, id)).toEqual({
      status: "ok",
      undo: null,
    });

    // The functions behind it refuse as well.
    const target = `'${line!.id}', NULL, 9223372036854775807`;
    for (const who of ["reader", "stranger", "outsider"] as const) {
      expect(
        acting(
          who,
          `SELECT count(*) || ' seen' FROM app.base_undo_targets(${target});`,
        ),
      ).toContain("0 seen");
      for (const call of [
        `SELECT app.begin_base_undo(${target}, '{}', 1);`,
        `SELECT count(*) FROM app.base_undo_plan(${target}, '{}', NULL, ARRAY['${entry}']::uuid[], false, false);`,
        `SELECT * FROM app.hold_base_undo('${id}', NULL);`,
        `SELECT app.keep_base_undo_part('${id}', 1, '[]');`,
      ]) {
        expect(acting(who, call), `${who}: ${call}`).toContain(
          "the account may",
        );
      }
      expect(
        acting(who, `SELECT count(*) || ' seen' FROM app.base_undo;`),
      ).toContain("0 seen");
    }
    for (const statement of [
      "SELECT count(*) FROM app.base_undo_entry;",
      "UPDATE app.base_undo SET status = 'done';",
    ]) {
      expect(acting("manager", statement)).toContain("permission denied");
    }
    expect(
      acting("manager", `SELECT app.end_base_undo('${id}', 'failed', NULL);`),
    ).toContain("only the worker");
  });

  it("are checked again with every part of a large one", async () => {
    const table = await place("Entzogen");
    const { base, id, name } = table;
    const token = randomUUID();
    admin(
      `INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES ('${token}', '${ids.editor}', 'Kurz', '${token}', 'x');`,
    );
    const made: string[] = [];
    for (let part = 0; part < 3; part++) {
      const results = await write(
        manager,
        table,
        Array.from({ length: 1000 }, (_, n) => ({
          values: { [name]: `${part} ${n}` },
        })),
      );
      made.push(...results.map((one) => got(one, "created").id));
    }
    const [line] = await lines(base);
    const who = { ...editor, tokenId: token };
    const { state } = await previewOf(base, { lineId: line!.id }, who);
    const { undo: begun } = got(
      await undoBaseHistory(who, base, { lineId: line!.id, state }),
      "ok",
    );
    admin(`UPDATE app.api_token SET revoked_at = now() WHERE id = '${token}';`);
    const over = await ended(base, begun.id);
    expect(over).toMatchObject({ status: "stopped", reason: "forbidden" });
    expect(over.done).toBeLessThan(3000);
    // What was done stays done, and somebody else goes on with it.
    const left = Number(
      sql(`SELECT count(*) FROM app.base_entry WHERE table_id = '${id}'`),
    );
    expect(left).toBe(3000 - over.trashed);
    const rest = await undo(base, { lineId: line!.id });
    expect(rest).toMatchObject({ status: "done", trashed: left, kept: 0 });
    expect(
      sql(`SELECT count(*) FROM app.base_entry WHERE table_id = '${id}'`),
    ).toBe("0");
    expect(made).toHaveLength(3000);
  }, 180_000);
});
