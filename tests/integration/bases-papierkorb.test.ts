import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeBaseField,
  createBaseEntry,
  createBaseFieldOption,
  deleteBaseEntries,
  deleteBaseEntry,
  deleteBaseField,
  deleteBaseTable,
  duplicateBaseTable,
  getBase,
  getBaseField,
  getBaseTable,
  getBaseView,
  listBaseEntries,
  listBaseFields,
  listBaseTrash,
  previewBaseEntriesDeletion,
  previewBaseFieldDeletion,
  previewBaseTableDeletion,
  resolveBaseOptions,
  restoreBaseEntries,
  restoreBaseEntry,
  restoreBaseField,
  restoreBaseTable,
  writeBaseEntries,
  type ListBaseTrashResult,
} from "@/lib/bases";
import {
  actor,
  addEntry,
  addField,
  change,
  got,
  manager,
  newTable,
  readEntry,
  remove,
  restore,
  setUp,
  shop,
  stateOf,
  tearDown,
  trashOf,
} from "./bases-papierkorb-daten";

// Deleting tables, fields and entries of bases and restoring them, without the end of their time, for
// that see bases-papierkorb-frist.test.ts, and without rights, for those see bases-papierkorb-rechte.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(setUp);
afterAll(tearDown);

const all = { limit: 100, after: null };

describe("everything is as before", () => {
  it.each([
    ["in the order of the deletions", [0, 1]],
    ["the other way round", [1, 0]],
  ])("after two linked tables came back %s", async (_, order) => {
    const { orders, goods, back } = await shop();
    const before = await stateOf(orders, goods);
    const gone = [
      await remove.table(orders),
      // Its link leads nowhere by now.
      await getBaseField(manager, goods.base, goods.id, back).then((field) => {
        expect(field!.link!.target).toBeNull();
        return remove.table(goods);
      }),
    ];
    for (const at of order) {
      const last = await restore.table([orders, goods][at]!, gone[at]!);
      expect(last.lostLinks).toBe(0);
      if (at === order[1]) expect(last.unavailable).toEqual([]);
    }
    expect(await stateOf(orders, goods)).toEqual(before);
  });

  it("after a link field came back with its other side, beside a new one with its name", async () => {
    const { orders, goods, link, back, total, most, first } = await shop();
    const before = await stateOf(orders, goods);
    const gone = await remove.field(orders, link);
    expect(await trashOf(orders.base)).toEqual([`field ${link}`]);
    // Its other side is no deletion of its own.
    expect(await trashOf(goods.base)).toEqual([]);
    expect(await getBaseField(manager, goods.base, goods.id, back)).toBeNull();
    const without = await readEntry(orders, first);
    expect(without.values).not.toHaveProperty(link);
    expect(without.values).not.toHaveProperty(most);
    expect(without.formulas).toMatchObject({
      [total]: { status: "unavailable" },
    });
    const same = await addField(orders, { name: "Waren", type: "text" });
    expect(await restore.field(orders, gone)).toMatchObject({
      unavailable: [],
      hiddenUnavailable: 0,
      lostLinks: 0,
    });
    await remove.field(orders, same.id);
    expect(await stateOf(orders, goods)).toEqual(before);
  });

  it("after fields came back that formulas, lookups and views read", async () => {
    const { orders, goods, price, amount, view, ...rest } = await shop();
    const { twice, fourfold, total, most, first } = rest;
    const before = await stateOf(orders, goods);
    const goneAmount = await remove.field(orders, amount);
    // Nothing that was calculated before stays as if it were right.
    const formula = async (id: string) =>
      (await getBaseField(manager, orders.base, orders.id, id))!.formula!;
    for (const id of [twice, fourfold, total]) {
      expect((await formula(id)).result, id).toBeNull();
    }
    const without = await readEntry(orders, first);
    for (const id of [twice, fourfold, total]) {
      expect(without.values, id).not.toHaveProperty(id);
      expect(without.formulas).toMatchObject({
        [id]: { status: "unavailable" },
      });
    }
    expect(without.values[most]).toBe(6);
    const resolved = await resolveBaseOptions(
      manager,
      orders.base,
      orders.id,
      view.options,
    );
    expect(resolved!.ignored).toEqual(
      expect.arrayContaining([{ key: "fields", fieldId: amount }]),
    );
    const gonePrice = await remove.field(goods, price);
    expect((await readEntry(orders, first)).values).not.toHaveProperty(most);

    await restore.field(orders, goneAmount);
    // The sum still lacks the price.
    const half = await readEntry(orders, first);
    expect(half.formulas).toEqual({ [total]: { status: "unavailable" } });
    expect(half.values).toMatchObject({
      [amount]: 2,
      [twice]: 4,
      [fourfold]: 8,
    });
    await restore.field(goods, gonePrice);
    expect(await stateOf(orders, goods)).toEqual(before);
    const sorted = got(
      await listBaseEntries(manager, orders.base, orders.id, {
        ...all,
        sort: [{ fieldId: fourfold, descending: true }],
      }),
      "ok",
    );
    expect(sorted.items.map(({ values }) => values[fourfold])).toEqual([12, 8]);
  });

  it.each([
    ["the last first", [2, 1, 0]],
    ["the first first", [0, 1, 2]],
    ["one end between two of the other", [1, 0, 2]],
  ])("after entries of both ends came back, %s", async (_, order) => {
    const { orders, goods, first, second, b, c, link } = await shop();
    const before = await stateOf(orders, goods);
    const from = [orders, goods, goods];
    const gone = [];
    for (const [at, id] of [first, b, c].entries()) {
      gone.push(await remove.entry(from[at]!, id));
    }
    expect((await readEntry(orders, second)).values).not.toHaveProperty(link);
    const waiting = [];
    for (const at of order) {
      const result = await restore.entry(from[at]!, gone[at]!);
      expect(result).toMatchObject({ takenLinks: [], lostLinks: 0 });
      waiting.push(result.waitingLinks);
    }
    expect(waiting.at(-1)).toBe(0);
    expect(await stateOf(orders, goods)).toEqual(before);
  });

  it("after an entry, then a field and then their table were deleted", async () => {
    const { orders, goods, first, link } = await shop();
    const before = await stateOf(orders, goods);
    const entry = await remove.entry(orders, first);
    const field = await remove.field(orders, link);
    const table = await remove.table(orders);
    // What is in the table is only found with it.
    expect(await trashOf(orders.base)).toEqual([`table ${orders.id}`]);
    got(
      await restoreBaseEntry(manager, orders.base, null, first, entry.version),
      "no_entry",
    );
    got(
      await restoreBaseField(manager, orders.base, null, link, field.version),
      "not_found",
    );
    await restore.table(orders, table);
    // What had been deleted alone stays so.
    expect(await trashOf(orders.base)).toEqual([
      `field ${link}`,
      `entry ${first}`,
    ]);
    const listed = got(
      await listBaseEntries(manager, orders.base, orders.id, all),
      "ok",
    );
    expect(listed.items).toHaveLength(1);
    await restore.entry(orders, entry);
    await restore.field(orders, field);
    expect(await stateOf(orders, goods)).toEqual(before);
  });

  it("after a thousand entries came back at once", async () => {
    const { orders, goods, link, a, b, c } = await shop();
    const written = got(
      await writeBaseEntries(
        manager,
        orders.base,
        orders.id,
        Array.from({ length: 1000 }, (_, n) => ({
          values: { [orders.name]: `n${n}`, [link]: [[a, b, c][n % 3]!] },
        })),
      ),
      "written",
    );
    const entries = written.results.map((one) => {
      if (!("id" in one)) throw new Error(JSON.stringify(one));
      return { id: one.id, version: one.version };
    });
    const before = await stateOf(goods);
    // Each has its own answer, whatever becomes of the others.
    const [kept, ...rest] = entries;
    const removed = got(
      await deleteBaseEntries(manager, orders.base, orders.id, [
        ...rest.slice(1),
        { ...kept!, version: 9 },
        { id: a, version: 1 },
      ]),
      "written",
    ).results;
    expect(removed.slice(-2)).toEqual([
      { status: "version_conflict", currentVersion: kept!.version },
      { status: "no_entry" },
    ]);
    const gone = removed.slice(0, -2).map((one) => {
      if (one.status !== "deleted") throw new Error(JSON.stringify(one));
      return { id: one.id, version: one.version };
    });
    expect(gone).toHaveLength(998);
    const results = got(
      await restoreBaseEntries(manager, orders.base, orders.id, gone),
      "written",
    ).results;
    expect(new Set(results.map(({ status }) => status))).toEqual(
      new Set(["restored"]),
    );
    expect(await stateOf(goods)).toEqual(before);
  });
});

describe("what does not fit any more", () => {
  it("is told of a place that somebody else has, and nothing is taken from them", async () => {
    const { orders, goods, first, a, b } = await shop();
    const place = await addField(goods, {
      name: "Platz",
      type: "link",
      link: {
        kind: "entry",
        tableId: orders.id,
        multiple: false,
        otherSide: { name: "Ware am Platz", multiple: false },
      },
    });
    const side = place.link!.target!.fieldId!;
    got(await change(goods, a, { [place.id]: [first] }), "changed");
    const gone = await remove.entry(goods, a);
    got(await change(goods, b, { [place.id]: [first] }), "changed");
    expect(await restore.entry(goods, gone)).toMatchObject({
      takenLinks: [
        {
          field: { id: place.id, name: "Platz" },
          kind: "entry",
          id: first,
          name: "erster",
        },
      ],
      hiddenTakenLinks: 0,
    });
    expect((await readEntry(orders, first)).values[side]).toEqual([b]);
    expect((await readEntry(goods, a)).values).not.toHaveProperty(place.id);
    // It is over with that: free again, the place stays free.
    got(await change(goods, b, { [place.id]: [] }), "changed");
    const again = await remove.entry(goods, a);
    expect((await restore.entry(goods, again)).takenLinks).toEqual([]);
    expect((await readEntry(orders, first)).values).not.toHaveProperty(side);
  });

  it("is told of links beyond the only one that a field has room for by now", async () => {
    const { orders, goods, first, a, b } = await shop();
    const many = await addField(orders, {
      name: "Ersatz",
      type: "link",
      link: { kind: "entry", tableId: goods.id, multiple: true },
    });
    got(await change(orders, first, { [many.id]: [b, a] }), "changed");
    const gone = await remove.entry(orders, first);
    got(
      await changeBaseField(manager, orders.base, orders.id, many.id, {
        version: many.version,
        link: { multiple: false },
      }),
      "changed",
    );
    expect((await restore.entry(orders, gone)).takenLinks).toMatchObject([
      { field: { id: many.id }, id: a, name: "a" },
    ]);
    expect((await readEntry(orders, first)).values[many.id]).toEqual([b]);
  });

  it("is told of formulas that read something else by now", async () => {
    const { orders, amount, twice, fourfold } = await shop();
    const plus = await addField(orders, {
      name: "Plus",
      type: "formula",
      formula: "Menge + Doppelt",
    });
    const gone = await remove.field(orders, amount);
    const lacking = (await getBaseField(
      manager,
      orders.base,
      orders.id,
      twice,
    ))!;
    got(
      await changeBaseField(manager, orders.base, orders.id, twice, {
        version: lacking.version,
        formula: '"x"',
      }),
      "changed",
    );
    const { unavailable } = await restore.field(orders, gone);
    expect(unavailable).toMatchObject([{ id: plus.id, reason: "unfit" }]);
    // Another formula helps.
    const { version } = (await getBaseField(
      manager,
      orders.base,
      orders.id,
      plus.id,
    ))!;
    got(
      await changeBaseField(manager, orders.base, orders.id, plus.id, {
        version,
        formula: "Menge + 1",
      }),
      "changed",
    );
    const { formula } = (await getBaseField(
      manager,
      orders.base,
      orders.id,
      fourfold,
    ))!;
    expect(formula).not.toBeNull();
  });

  it("refuses the field that names the entries", async () => {
    const { orders } = await shop();
    const named = (await getBaseField(
      manager,
      orders.base,
      orders.id,
      orders.name,
    ))!;
    expect(
      await deleteBaseField(
        manager,
        orders.base,
        orders.id,
        orders.name,
        named.version,
      ),
    ).toEqual({ status: "name_field" });
  });
});

describe("the preview", () => {
  it("counts and names what a table, a field or an entry takes along", async () => {
    const { orders, goods, link, back, amount, view, ...rest } = await shop();
    const { total, twice, fourfold, most, taxed, first } = rest;
    const idsOf = (some: { id: string }[]) => some.map(({ id }) => id).sort();
    const table = got(
      await previewBaseTableDeletion(manager, goods.base, goods.id),
      "ok",
    );
    expect(table).toMatchObject({
      entryCount: 3,
      linkCount: 5,
      linkFields: [{ id: link, tableId: orders.id, baseName: "Verkauf" }],
      hiddenLinkFields: 0,
    });
    expect(idsOf(table.dependents)).toEqual([total, most].sort());

    const both = got(
      await previewBaseFieldDeletion(manager, orders.base, orders.id, link),
      "ok",
    );
    expect(both).toMatchObject({
      otherSide: { id: back, tableName: "Waren" },
      linkCount: 5,
      views: [{ id: view.id, name: "Große" }],
      hiddenViews: 0,
    });
    expect(idsOf(both.dependents)).toEqual([total, most].sort());

    const read = got(
      await previewBaseFieldDeletion(manager, orders.base, orders.id, amount),
      "ok",
    );
    expect(idsOf(read.dependents)).toEqual([total, twice, fourfold].sort());
    // The view that somebody keeps for themselves is not named.
    expect(read).toMatchObject({ entryCount: 2, hiddenViews: 1 });
    expect(JSON.stringify(read)).not.toContain("Nur meine");
    const other = got(
      await previewBaseFieldDeletion(manager, goods.base, goods.id, taxed),
      "ok",
    );
    expect(idsOf(other.dependents)).toEqual([total, most].sort());

    expect(
      got(
        await previewBaseEntriesDeletion(manager, orders.base, orders.id, [
          first,
        ]),
        "ok",
      ),
    ).toMatchObject({ entryCount: 1, linkCount: 3 });
    // Nothing of it was done.
    expect(await trashOf(orders.base)).toEqual([]);
  });
});

describe("meanwhile", () => {
  it("nothing reads or writes a deleted table, also not through others", async () => {
    const { orders, goods, back, price, a, first, view } = await shop();
    const gone = await remove.table(orders);
    const at = [manager, orders.base, orders.id] as const;
    expect(await getBaseTable(...at)).toBeNull();
    expect(await listBaseFields(...at, all)).toBeNull();
    expect(await getBaseView(...at, view.id)).toBeNull();
    // It was the last one of its base.
    expect((await getBase(manager, orders.base))!.tables).toEqual([]);
    for (const { status } of [
      await listBaseEntries(...at, all),
      await createBaseEntry(...at, { values: {} }),
      await deleteBaseEntry(...at, first, 1),
      await deleteBaseTable(...at, gone.version),
      await duplicateBaseTable(...at, { name: "Kopie" }),
      await previewBaseTableDeletion(...at),
    ]) {
      expect(status).toBe("not_found");
    }
    got(await change(goods, a, { [back]: [first] }), "invalid_value");
    got(await change(goods, a, { [price]: 7 }), "changed");
  });

  it("a copy of a table is one without what is deleted", async () => {
    const { orders, first, amount, twice } = await shop();
    await remove.entry(orders, first);
    const select = await addField(orders, {
      name: "Art",
      type: "multi_select",
    });
    got(
      await createBaseFieldOption(manager, orders.base, orders.id, select.id, {
        name: "Holz",
        color: "green",
      }),
      "created",
    );
    await remove.field(orders, select.id);
    const { table } = got(
      await duplicateBaseTable(manager, orders.base, orders.id, {
        name: "Kopie",
      }),
      "created",
    );
    const { items } = (await listBaseFields(
      manager,
      orders.base,
      table.id,
      all,
    ))!;
    const names = items.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(["Menge", "Doppelt"]));
    expect(names).not.toContain("Art");
    expect([amount, twice]).toHaveLength(2);
  });

  it("writing into a table that is just being deleted ends cleanly", async () => {
    const { orders, goods, back, amount, a, b, first, second } = await shop();
    const editor = actor("editor");
    for (let round = 0; round < 6; round++) {
      const { version } = (await getBaseTable(
        manager,
        orders.base,
        orders.id,
      ))!;
      const answers = await Promise.all([
        deleteBaseTable(manager, orders.base, orders.id, version),
        createBaseEntry(editor, orders.base, orders.id, {
          values: { [orders.name]: `Runde ${round}` },
        }),
        change(goods, a, { [back]: round % 2 ? [first, second] : [second] }),
        deleteBaseEntry(manager, goods.base, goods.id, b, 1),
        getBaseTable(manager, orders.base, orders.id),
        listBaseEntries(manager, orders.base, orders.id, all),
        restoreBaseField(manager, orders.base, orders.id, amount, 1),
      ]);
      const { table } = got(answers[0], "deleted");
      expect(["created", "not_found"]).toContain(answers[1].status);
      expect(["changed", "invalid_value", "version_conflict"]).toContain(
        answers[2].status,
      );
      expect(["ok", "not_found"]).toContain(answers[5].status);
      await restore.table(orders, table);
    }
  });

  it("two entries that come back for one place do not both get it", async () => {
    const { orders, goods, first, a, b } = await shop();
    const place = await addField(goods, {
      name: "Platz",
      type: "link",
      link: {
        kind: "entry",
        tableId: orders.id,
        multiple: false,
        otherSide: { name: "Am Platz", multiple: false },
      },
    });
    const gone = [];
    for (const id of [a, b]) {
      got(await change(goods, id, { [place.id]: [first] }), "changed");
      gone.push(await remove.entry(goods, id));
    }
    const results = await Promise.all(
      gone.map((entry) => restore.entry(goods, entry)),
    );
    expect(results.flatMap(({ takenLinks }) => takenLinks)).toHaveLength(1);
  });

  it("only the last version is restored, and only once", async () => {
    const { orders, first } = await shop();
    const gone = await remove.entry(orders, first);
    const again = (version: number) =>
      restoreBaseEntry(manager, orders.base, orders.id, first, version);
    expect(await again(gone.version - 1)).toEqual({
      status: "version_conflict",
      currentVersion: gone.version,
    });
    got(await again(gone.version), "restored");
    expect(await again(gone.version)).toEqual({ status: "no_entry" });
    const other = await newTable(orders.base, "Andere");
    const entry = await remove.entry(orders, first);
    for (const [table, id] of [
      [other.id, first],
      [orders.id, randomUUID()],
      [orders.id, "x"],
    ] as const) {
      expect(
        await restoreBaseEntry(manager, orders.base, table, id, entry.version),
      ).toEqual({ status: "no_entry" });
    }
    const table = await remove.table(other);
    got(
      await restoreBaseTable(manager, orders.base, other.id, table.version - 1),
      "version_conflict",
    );
  });

  it("the trash is listed in parts, the last deleted first", async () => {
    const { orders, first, second, amount } = await shop();
    const extra = await addEntry(orders, { [orders.name]: "dritter" });
    await remove.entry(orders, first);
    await remove.field(orders, amount);
    await remove.entry(orders, extra);
    await remove.entry(orders, second);
    const seen: string[] = [];
    let after: Parameters<typeof listBaseTrash>[2]["after"] = null;
    do {
      const page: Extract<ListBaseTrashResult, { status: "ok" }> = got(
        await listBaseTrash(manager, orders.base, { limit: 3, after }),
        "ok",
      );
      seen.push(...page.items.map(({ name }) => name));
      after = page.next;
    } while (after);
    expect(seen).toEqual(["zweiter", "dritter", "Menge", "erster"]);
    const fields = got(
      await listBaseTrash(manager, orders.base, { ...all, kinds: ["field"] }),
      "ok",
    );
    expect(fields.items).toMatchObject([
      { id: amount, table: { id: orders.id, name: "Aufträge" } },
    ]);
  });
});
