import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  deleteBaseField,
  getBase,
  getBaseField,
  listBaseEntries,
  listBaseTrash,
  restoreBaseEntry,
  restoreBaseField,
  restoreBaseTable,
  summarizeBaseEntries,
} from "@/lib/bases";
import { deletePlace, restorePlace } from "@/lib/places";
import { search } from "@/lib/search";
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
  isStored,
  manager,
  newBase,
  newTable,
  purge,
  readEntry,
  remove,
  restore,
  setUp,
  shop,
  sql,
  stateOf,
  tearDown,
  trashOf,
  ws,
  type Name,
} from "./bases-papierkorb-daten";
import { psql, waitFor } from "./stack";

// Tables, fields and entries in the trash when their time is over, when their whole base is deleted or
// when an account is, and in the search of the trash.
vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(setUp);
afterAll(tearDown);

const all = { limit: 100, after: null };

const removeBase = async (id: string) =>
  got(
    await deletePlace(
      "base",
      manager,
      id,
      (await getBase(manager, id))!.version,
    ),
    "deleted",
  ).place;
/** Lets the worker delete these bases for good. */
async function purgeBases(...bases: string[]) {
  const list = bases.map((id) => `'${id}'`).join(",");
  sql(
    `UPDATE app.trashed_place SET deleted_at = now() - interval '9999 days' WHERE place_id IN (${list})`,
  );
  psql("buketz_app", "INSERT INTO job (type) VALUES ('places.purge')");
  const left = await waitFor(
    async () => sql(`SELECT count(*) FROM app.base WHERE id IN (${list})`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(left).toBe("0");
}

describe("when the time is over", () => {
  it("a field and an entry are gone for good, with every trace of them", async () => {
    const { orders, goods, amount, b, first } = await shop();
    const field = await remove.field(orders, amount);
    const target = await remove.entry(goods, b);
    const entry = await remove.entry(orders, first);
    expire("field", amount);
    expire("entry", b);
    // Nobody brings it back any more, whether the worker has been there or not.
    got(
      await restoreBaseField(
        manager,
        orders.base,
        orders.id,
        amount,
        field.version,
      ),
      "not_found",
    );
    got(
      await restoreBaseEntry(manager, goods.base, goods.id, b, target.version),
      "no_entry",
    );
    expect(await trashOf(goods.base)).toEqual([]);
    await purge(["field", amount], ["entry", b]);
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry_with_trash WHERE doc ? '${amount}'`,
      ),
    ).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry_link_with_trash WHERE target_entry_id = '${b}'`,
      ),
    ).toBe("0");
    // What is still in the trash tells what it lost meanwhile.
    expect(await restore.entry(orders, entry)).toMatchObject({
      takenLinks: [],
      waitingLinks: 0,
      lostLinks: 1,
    });
  });

  it("a table goes with all that is in it, and what read it stays to be mended", async () => {
    const { orders, goods, back, a, first } = await shop();
    const { version } = await remove.table(orders);
    expire("table", orders.id);
    got(
      await restoreBaseTable(manager, orders.base, orders.id, version),
      "not_found",
    );
    await purge(["table", orders.id]);
    expect(isStored("entry", first)).toBe(false);
    const field = (await getBaseField(manager, goods.base, goods.id, back))!;
    expect(field.link!.target).toBeNull();
    expect((await readEntry(goods, a)).values).not.toHaveProperty(back);
    got(
      await deleteBaseField(manager, goods.base, goods.id, back, field.version),
      "deleted",
    );
  });

  it("what is not over stays", async () => {
    const { orders, first, second } = await shop();
    const entry = await remove.entry(orders, first);
    await remove.entry(orders, second);
    expire("entry", second);
    await purge(["entry", second]);
    await restore.entry(orders, entry);
  });
});

describe("a deleted base", () => {
  it("shows nothing of its trash, and has it again when it is back", async () => {
    const { orders, goods, a } = await shop();
    const before = await stateOf(goods);
    const table = await remove.table(orders);
    const entry = await remove.entry(goods, a);
    const [one, two] = [
      await removeBase(orders.base),
      await removeBase(goods.base),
    ];
    got(await listBaseTrash(manager, orders.base, all), "not_found");
    got(
      await restoreBaseTable(manager, orders.base, orders.id, table.version),
      "not_found",
    );
    got(
      await restoreBaseEntry(manager, goods.base, null, a, entry.version),
      "not_found",
    );
    got(
      await restorePlace("base", manager, orders.base, one.version),
      "restored",
    );
    got(
      await restorePlace("base", manager, goods.base, two.version),
      "restored",
    );
    expect(await trashOf(orders.base)).toEqual([`table ${orders.id}`]);
    await restore.table(orders, table);
    await restore.entry(goods, entry);
    expect(await stateOf(goods)).toEqual(before);
  });

  it("ends with all of its trash, also after a table of it ended", async () => {
    const { orders, goods, price, a, b } = await shop();
    // A table of a third base that goes on without the goods.
    const kept = await newTable(await newBase("Bleibt"), "Bleibt");
    const link = await addField(kept, {
      name: "Ware",
      type: "link",
      link: { kind: "entry", tableId: goods.id, multiple: true },
    });
    const count = await addField(kept, {
      name: "Zahl",
      type: "lookup",
      lookup: { linkFieldId: link.id, aggregation: "count" },
    });
    const sum = await addField(kept, {
      name: "Preise",
      type: "formula",
      formula: "SUM({Ware.Preis})",
    });
    const entry = await addEntry(kept, {
      [kept.name]: "x",
      [link.id]: [a],
    });
    await remove.field(goods, price);
    await remove.entry(goods, b);
    await remove.table(orders);
    expire("table", orders.id);
    await removeBase(orders.base);
    await removeBase(goods.base);
    await purge(["table", orders.id]);
    await purgeBases(orders.base, goods.base);
    for (const table of [
      "base_table_with_trash",
      "base_field_with_trash",
      "base_entry_with_trash",
      "base_link_with_trash",
      "base_lookup_with_trash",
      "base_formula_with_trash",
    ]) {
      expect(
        sql(
          `SELECT count(*) FROM app.${table} WHERE base_id IN ('${orders.base}', '${goods.base}')`,
        ),
        table,
      ).toBe("0");
    }
    const { values, formulas } = await readEntry(kept, entry);
    expect(values).toEqual({ [kept.name]: "x" });
    expect(formulas).toEqual({ [sum.id]: { status: "unavailable" } });
    for (const { id } of [link, count, sum]) {
      const sorted = got(
        await listBaseEntries(manager, kept.base, kept.id, {
          ...all,
          sort: [{ fieldId: id, descending: false }],
        }),
        "ok",
      );
      expect(sorted.items, id).toHaveLength(1);
    }
  });
});

describe("a deleted account", () => {
  it("is in no value and no default in the trash", async () => {
    const { orders, first, second } = await shop();
    const person = await addField(orders, {
      name: "Wer",
      type: "person",
      defaultValue: ids.gone,
    });
    for (const id of [first, second]) {
      got(await change(orders, id, { [person.id]: ids.gone }), "changed");
    }
    const entry = await remove.entry(orders, first);
    await remove.field(orders, person.id);
    // Deleting an account is for an instance admin with a second factor.
    admin(`INSERT INTO app.instance_admin (user_id) VALUES ('${ids.outsider}');
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.outsider}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.outsider}';`);
    expect(
      acting(
        "outsider",
        `SELECT app.delete_account('${ids.gone}') ->> 'status';`,
      ),
    ).toMatch(/^deleted$/m);
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry_with_trash WHERE doc::text LIKE '%${ids.gone}%'`,
      ),
    ).toBe("0");
    // What it was based on has changed with that.
    expect(
      await restoreBaseEntry(
        manager,
        orders.base,
        orders.id,
        first,
        entry.version,
      ),
    ).toMatchObject({ status: "version_conflict" });
    const { items } = got(await listBaseTrash(manager, orders.base, all), "ok");
    await restore.field(
      orders,
      items.find(({ kind }) => kind === "field")!,
    );
    await restore.entry(
      orders,
      items.find(({ kind }) => kind === "entry")!,
    );
    const field = await getBaseField(
      manager,
      orders.base,
      orders.id,
      person.id,
    );
    expect(field!.defaultValue).toBeNull();
    expect((await readEntry(orders, first)).values).not.toHaveProperty(
      person.id,
    );
  });
});

describe("the search", () => {
  const look = async (deleted: boolean, who: Name, text = "") =>
    (
      await search(actor(who), {
        text,
        filter: { deleted, workspace: [ws.own] },
        limit: 100,
        after: null,
        counts: true,
      })
    ).items;

  it("finds in the trash what may be restored, and nothing of it elsewhere", async () => {
    const { orders, first, amount } = await shop();
    const here = async (who: Name, text?: string) =>
      (await look(true, who, text))
        .filter(({ place }) => place?.id === orders.base)
        .map(({ kind, id }) => `${kind} ${id}`)
        .sort();
    await remove.entry(orders, first);
    const field = await remove.field(orders, amount);
    const both = [`base_entry ${first}`, `base_field ${amount}`].sort();
    for (const who of ["manager", "editor"] as const) {
      expect(await here(who), who).toEqual(both);
    }
    for (const who of ["reader", "plain", "stranger", "outsider"] as const) {
      expect(await here(who), who).toEqual([]);
    }
    expect(await here("manager", "erster")).toEqual([`base_entry ${first}`]);
    // With the table only that is to be found, and how many entries would go with it.
    const table = await remove.table(orders);
    const [found] = (await look(true, "manager", "Aufträge")).filter(
      ({ id }) => id === orders.id,
    );
    expect(found).toMatchObject({
      kind: "base_table",
      deletion: { below: 1 },
    });
    expect(await here("manager")).toEqual([`base_table ${orders.id}`]);
    expect(
      (await look(false, "manager", "Aufträge")).map(({ id }) => id),
    ).not.toContain(orders.id);
    await restore.table(orders, table);
    expect(await here("manager")).toEqual(both);
    await restore.field(orders, field);
    expire("entry", first);
    await purge(["entry", first]);
    expect(await here("manager")).toEqual([]);
  });

  it("counts nothing of the trash in a summary", async () => {
    const { orders, first, amount } = await shop();
    const summarize = async () =>
      got(
        await summarizeBaseEntries(manager, orders.base, orders.id, {
          fieldIds: [amount],
        }),
        "ok",
      );
    expect(await summarize()).toMatchObject({
      count: 2,
      summary: { [amount]: { sum: 5 } },
    });
    const entry = await remove.entry(orders, first);
    expect(await summarize()).toMatchObject({
      count: 1,
      summary: { [amount]: { sum: 3 } },
    });
    await restore.entry(orders, entry);
    expect(await summarize()).toMatchObject({ count: 2 });
  });
});
