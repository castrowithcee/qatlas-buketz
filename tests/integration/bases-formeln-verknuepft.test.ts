import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseEntry,
  changeBaseField,
  changeBaseFieldOption,
  checkBaseFormula,
  createBase,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  duplicateBaseTable,
  getBase,
  getBaseEntry,
  getBaseField,
  listBaseEntries,
  listBaseFieldOptions,
  listBaseFields,
  readBaseEntries,
  summarizeBaseEntries,
  writeBaseEntries,
  type BaseEntry,
  type BaseEntryCursor,
  type BaseField,
} from "@/lib/bases";
import { startReading } from "@/lib/bases/formula-live";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Formulas that read other entries or the time, calculated for whoever reads. The operations run against the
// runtime role through psql-db.ts, the worker is the one of the stack.
vi.mock("@/lib/db", async () => import("./psql-db"));

// What the formulas of one entry take on the clock of takingTime, whatever the machine needs.
const clock = vi.hoisted(() => ({ now: 0, perEntry: 0 }));
vi.mock("@/lib/bases/formula-values", async (original) => {
  const all = await original<typeof import("@/lib/bases/formula-values")>();
  const calculateEntry: typeof all.calculateEntry = (...input) => {
    clock.now += clock.perEntry;
    return all.calculateEntry(...input);
  };
  return { ...all, calculateEntry };
});
async function takingTime<T>(perEntry: number, act: () => Promise<T>) {
  clock.perEntry = perEntry;
  const now = vi.spyOn(performance, "now").mockImplementation(() => clock.now);
  try {
    return await act();
  } finally {
    now.mockRestore();
  }
}

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // of every base
  "editor", // of every base
  "half", // edits the orders, does not see the goods
  "plain", // member of the workspace without a role in the bases
  "stranger", // of no workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const token = createApiTokenValue();
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const [manager, half] = [actor("manager"), actor("half")];
const sql = (text: string) => psql("postgres", text);
const json = <T>(text: string) => JSON.parse(sql(text)) as T;
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const acting = (n: Name, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statement}
COMMIT;`,
  );

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-linked-${run}' || '@' || 'qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Linked 1 ${run}'), ('${ws.other}', 'Linked 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "editor", "half", "plain"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.manager}', 'linked ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() =>
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.instance_admin WHERE user_id = '${ids.outsider}';
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

type Place = { base: string; table: string };
const placeMember = (id: string, kind: "base" | "project", n: Name) =>
  `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${id}', '${ws.own}', '${kind}', '${ids[n]}', ${role("project_editor")});`;
async function newPlace(name: string, members: Name[]): Promise<Place> {
  const made = await createBase(manager, ws.own, { name });
  if (made.status !== "created") throw new Error(made.status);
  const base = made.base.id;
  for (const n of members) admin(placeMember(base, "base", n));
  const table = await createBaseTable(manager, base, { name: `T ${name}` });
  if (table.status !== "created") throw new Error(table.status);
  return { base, table: table.table.id };
}
async function add(
  { base, table }: Place,
  input: Parameters<typeof createBaseField>[3],
): Promise<string> {
  const result = await createBaseField(manager, base, table, input);
  if (result.status !== "created") throw new Error(JSON.stringify(result));
  return result.field.id;
}
const calculate = (
  place: Place,
  name: string,
  formula: string,
  format: BaseField["format"] = null,
) => add(place, { name, type: "formula", formula, format });
async function change(
  { base, table }: Place,
  field: string,
  rest: Omit<Parameters<typeof changeBaseField>[4], "version">,
) {
  const { version } = (await getBaseField(manager, base, table, field))!;
  return changeBaseField(manager, base, table, field, { version, ...rest });
}
type Values = Record<string, unknown>;
async function write({ base, table }: Place, all: Values[]): Promise<string[]> {
  const inputs = all.map((values) => ({ values }));
  const result = await writeBaseEntries(manager, base, table, inputs);
  if (result.status !== "written") throw new Error(result.status);
  return result.results.map((one) => {
    if (!("id" in one)) throw new Error(JSON.stringify(one));
    return one.id;
  });
}
const read = async ({ base, table }: Place, id: string, who = manager) =>
  (await getBaseEntry(who, base, table, id))!;
async function edit(place: Place, id: string, values: Values) {
  const { version } = await read(place, id);
  const { base, table } = place;
  const input = { version, values };
  const result = await changeBaseEntry(manager, base, table, id, input);
  if (!("entry" in result)) throw new Error(JSON.stringify(result));
  return result.entry;
}
const nameOf = async ({ base, table }: Place) =>
  (await listBaseFields(manager, base, table, { limit: 1, after: null }))!
    .items[0]!.id;

type Query = Partial<Parameters<typeof listBaseEntries>[3]>;
/** The places of the entries that a query finds in this list of them. */
const finder =
  ({ base, table }: Place, order: string[]) =>
  async (query: Query, who = manager) => {
    const found = await listBaseEntries(who, base, table, {
      limit: 50,
      after: null,
      ...query,
    });
    if (found.status !== "ok") throw new Error(JSON.stringify(found));
    return found.items.map(({ id }) => order.indexOf(id));
  };
type Comparison = "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "contains";
const when = (
  fieldId: string,
  comparison: Comparison,
  ...values: unknown[]
) => ({ fieldId, comparison, values });
/** Waits until the worker has calculated what is kept there, and does not touch it any more. */
async function idle({ table }: Place) {
  const left = await waitFor(
    async () =>
      sql(`SELECT count(*) FROM app.job WHERE type = 'bases.calculate' AND key = '${table}'
             AND status IN ('queued', 'running')`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(left, "jobs that are not done").toBe("0");
}

async function summarize(
  { base, table }: Place,
  query: Parameters<typeof summarizeBaseEntries>[3],
  who = manager,
) {
  const found = await summarizeBaseEntries(who, base, table, query);
  if (found.status !== "ok") throw new Error(JSON.stringify(found));
  return found;
}
/** A value or the state of a formula at an entry. */
const told = ({ values, formulas }: BaseEntry, field: string) =>
  formulas?.[field] ?? values[field] ?? null;
const UNAVAILABLE = { status: "unavailable" };
const plain = { kind: "plain" } as const;
const percent = { kind: "percent" } as const;

/** Goods, and orders that lead to several of them. */
async function setup() {
  const goods = await newPlace("Waren", ["editor"]);
  const orders = await newPlace("Bestellungen", ["editor", "half"]);
  const name = await nameOf(goods);
  const price = await add(goods, {
    name: "Preis",
    type: "number",
    format: plain,
  });
  const link = await add(orders, {
    name: "Ware",
    type: "link",
    link: {
      kind: "entry",
      tableId: goods.table,
      multiple: true,
      otherSide: { name: "Bestellt", multiple: true },
    },
  });
  const amount = await add(orders, {
    name: "Menge",
    type: "number",
    format: plain,
  });
  return { goods, orders, name, price, link, amount };
}
/** A, B and C for 1, 2 and 0. The orders lead to A and B, to B, to nothing and to C. */
async function filled() {
  const place = await setup();
  const { goods, orders, name, price, link, amount } = place;
  const wares = await write(goods, [
    { [name]: "A", [price]: 1 },
    { [name]: "B", [price]: 2 },
    { [name]: "C", [price]: 0 },
  ]);
  const [a, b, c] = wares;
  const bought = await write(orders, [
    { [link]: [a, b], [amount]: 3 },
    { [link]: [b], [amount]: 4 },
    { [amount]: 5 },
    { [link]: [c], [amount]: 6 },
  ]);
  return { ...place, wares, bought };
}

describe("a formula over a link", () => {
  it("has its value with every way to read an entry, and with the answer to writing it", async () => {
    const { goods, orders, link, amount, wares, bought } = await filled();
    const total = await calculate(orders, "Summe", "SUM({Ware.Preis}) * Menge");
    const next = await calculate(orders, "Mehr", "{Summe} + 1");
    const label = await calculate(orders, "Namen", '"" & {Ware}');
    const back = await calculate(goods, "Mengen", "SUM({Bestellt.Menge})");
    const inverse = await calculate(goods, "Kehrwert", "1 / Preis");
    const inverses = await calculate(
      orders,
      "Kehrwerte",
      "SUM({Ware.Kehrwert})",
    );
    const [first, second, third, last] = bought;
    expect((await read(orders, first!)).values).toMatchObject({
      [total]: 9,
      [next]: 10,
      [label]: "A, B",
      [inverses]: 1.5,
    });
    expect(told(await read(orders, third!), total)).toBe(0);
    expect(told(await read(orders, third!), label)).toBeNull();
    // An error stays with its entry.
    expect(told(await read(orders, last!), inverses)).toMatchObject({
      status: "error",
      code: "field_error",
    });
    expect(told(await read(goods, wares[1]!), back)).toBe(7);
    const listed = await readBaseEntries(manager, orders.base, orders.table, {
      offset: 0,
      limit: 10,
    });
    if (listed.status !== "ok") throw new Error(listed.status);
    expect(listed.items.map((entry) => told(entry, total))).toEqual([
      9, 8, 0, 0,
    ]);
    const written = await edit(orders, second!, {
      [link]: [wares[0], wares[1]],
      [amount]: 10,
    });
    expect(written.values).toMatchObject({ [total]: 30, [label]: "A, B" });
    // Nothing of it is kept.
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry WHERE table_id = '${orders.table}' AND doc ?| ARRAY['${total}', '${next}', '${label}']`,
      ),
    ).toBe("0");
    expect(inverse).not.toBe(inverses);
  });

  it("reads lookups with all of their values, and percentages as their share", async () => {
    const { goods, orders, link, wares, bought, price } = await filled();
    const share = await add(goods, {
      name: "Rabatt",
      type: "number",
      format: percent,
    });
    const kept = await calculate(goods, "Anteil", "Preis / 200", percent);
    await edit(goods, wares[0]!, { [share]: 5 });
    await edit(goods, wares[1]!, { [share]: 10 });
    for (const [name, aggregation, fieldId] of [
      ["LRabatt", "average", share],
      ["LAnteil", "sum", kept],
      ["LPreise", "list", price],
    ] as const) {
      const lookup = { linkFieldId: link, aggregation, fieldId };
      await add(orders, { name, type: "lookup", lookup });
    }
    await add(orders, {
      name: "LAnzahl",
      type: "lookup",
      lookup: { linkFieldId: link, aggregation: "count" },
    });
    const at = async (formula: string, format: BaseField["format"] = null) => {
      const field = await calculate(orders, `F ${formula}`, formula, format);
      return told(await read(orders, bought[0]!), field);
    };
    expect(await at("SUM({Ware.Rabatt})", plain)).toBe(0.15);
    expect(await at("SUM({Ware.Rabatt})", percent)).toBe(15);
    expect(await at("SUM({Ware.Anteil}) * 1000", plain)).toBe(15);
    expect(await at("{LRabatt} * 1000", plain)).toBe(75);
    expect(await at("{LAnteil} * 1000", plain)).toBe(15);
    expect(await at("{LAnzahl} * 100")).toBe(200);
    expect(await at("{LPreise}")).toEqual([1, 2]);

    // Beyond the first ones that a list shows.
    const many = await write(
      goods,
      Array.from({ length: 150 }, (_, n) => ({ [price]: n + 1 })),
    );
    await edit(orders, bought[0]!, { [link]: many });
    const sum = (150 * 151) / 2;
    expect(await at("SUM({Ware.Preis}) + 0")).toBe(sum);
    expect(await at("SUM({LPreise}) + 0")).toBe(sum);
    expect(await at("COUNTA({Ware})")).toBe(150);
  });

  it("is an error instead of a part of the sum when a list is too long", async () => {
    const { goods, orders, link, amount } = await setup();
    const field = (await listBaseFields(manager, goods.base, goods.table, {
      limit: 50,
      after: null,
    }))!.items.find(({ name }) => name === "Bestellt")!.id;
    await add(goods, {
      name: "Summe daraus",
      type: "lookup",
      lookup: { linkFieldId: field, aggregation: "sum", fieldId: amount },
    });
    const sum = await calculate(goods, "Mengen", "SUM({Bestellt.Menge})");
    const looked = await calculate(goods, "Mengen 2", "{Summe daraus} * 2");
    const [ware] = await write(goods, [{}]);
    admin(`WITH made AS (
  INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by)
  SELECT gen_random_uuid(), '${ws.own}', '${orders.base}', '${orders.table}', '{"${amount}": 1}', s, '${ids.manager}', '${ids.manager}'
    FROM generate_series(1, 10001) s RETURNING id, position)
INSERT INTO app.base_entry_link (field_id, base_id, entry_id, target_base_id, target_entry_id, position, target_position)
SELECT '${link}', '${orders.base}', m.id, '${goods.base}', '${ware}', 1, m.position FROM made m;`);
    const entry = await read(goods, ware!);
    expect(told(entry, sum)).toMatchObject({
      status: "error",
      code: "limit",
      message: expect.stringContaining("zu lange Liste"),
    });
    expect(told(entry, looked)).toBe(20_002);
  });

  it("reads a kept formula that waits as it will be, whatever is still in the document", async () => {
    const { goods, orders, price, link, wares, bought } = await filled();
    const twice = await calculate(goods, "Doppelt", "Preis * 2");
    await add(orders, {
      name: "Alle doppelt",
      type: "lookup",
      lookup: { linkFieldId: link, aggregation: "sum", fieldId: twice },
    });
    const sum = await calculate(orders, "Direkt", "SUM({Ware.Doppelt})");
    const looked = await calculate(orders, "Darüber", "{Alle doppelt} + 0");
    await idle(goods);
    admin(
      `UPDATE app.base_entry SET doc = doc || '{"${price}": 50}' WHERE id = '${wares[1]}';`,
    );
    const entry = await read(orders, bought[0]!);
    expect([told(entry, sum), told(entry, looked)]).toEqual([102, 102]);
    const find = finder(orders, bought);
    expect(await find({ filter: [when(sum, "gte", 100)] })).toEqual([0, 1]);
    expect(
      sql(
        `SELECT doc -> '${twice}' FROM app.base_entry WHERE id = '${wares[1]}'`,
      ),
    ).toBe("4");
  });

  it("goes over several links, with what is hidden at any of them", async () => {
    const { goods, orders, link, wares, bought } = await filled();
    const regions = await newPlace("Regionen", []);
    admin(placeMember(goods.base, "base", "half"));
    const region = await add(goods, {
      name: "Region",
      type: "link",
      link: { kind: "entry", tableId: regions.table, multiple: false },
    });
    const [north] = await write(regions, [{ [await nameOf(regions)]: "Nord" }]);
    await edit(goods, wares[0]!, { [region]: [north] });
    const label = await calculate(orders, "Regionen", '"" & {Ware.Region}');
    const deep = await calculate(orders, "Tief", '"" & {Ware.Region.Name}');
    const price = await calculate(orders, "Preise", "SUM({Ware.Preis})");
    const first = await read(orders, bought[0]!);
    expect([label, deep, price].map((one) => told(first, one))).toEqual([
      "Nord",
      "Nord",
      3,
    ]);
    const seen = await read(orders, bought[0]!, half);
    expect([label, deep, price].map((one) => told(seen, one))).toEqual([
      UNAVAILABLE,
      UNAVAILABLE,
      3,
    ]);
    expect(JSON.stringify(seen)).not.toContain("Nord");
    expect(link).toBeTruthy();
  });
});

describe("filters, orders, groups and summaries", () => {
  it("take the results by their type, together with other conditions", async () => {
    const { orders, amount, bought } = await filled();
    const sum = await calculate(orders, "Summe", "SUM({Ware.Preis})");
    const label = await calculate(orders, "Namen", '"" & {Ware}');
    const isBig = await calculate(orders, "Groß", "{Summe} > 1");
    const list = await calculate(orders, "Liste", "{Ware.Preis}");
    const day = await calculate(orders, "Tag", "DATE(2026, 1, 30) + {Summe}");
    const bad = await calculate(orders, "Bruch", "6 / {Summe}");
    const find = finder(orders, bought);
    for (const [expected, ...conditions] of [
      [[0], when(sum, "eq", 3)],
      [[1, 2, 3], when(sum, "ne", 3)],
      [[0, 1], when(sum, "gt", 0)],
      [[0, 1], when(label, "contains", "b")],
      [[1], when(label, "eq", "B")],
      [[2], when(label, "eq", null)],
      [[2, 3], when(isBig, "eq", false)],
      [[0], when(list, "eq", 1)],
      [[1, 2, 3], when(list, "ne", 1)],
      [[2], when(list, "eq", null)],
      [[1], when(day, "eq", "2026-02-01")],
      [[0], when(day, "gt", "2026-02-01")],
      [[2, 3], when(bad, "eq", null)],
      [[1], when(sum, "gt", 0), when(amount, "gt", 3)],
      [[], when(sum, "gt", 0), when(sum, "lt", 0)],
    ] as [number[], ...ReturnType<typeof when>[]][]) {
      const found = await find({ filter: conditions });
      expect(found, JSON.stringify(conditions)).toEqual(expected);
    }
    expect(
      await find({
        filter: {
          match: "any",
          conditions: [when(sum, "eq", 3), when(amount, "eq", 5)],
        },
      }),
    ).toEqual([0, 2]);
    expect(
      await find({
        filter: {
          match: "all",
          conditions: [
            when(amount, "gt", 3),
            {
              match: "any",
              conditions: [when(sum, "eq", 2), when(label, "eq", "C")],
            },
          ],
        },
      }),
    ).toEqual([1, 3]);

    const sorted = (fieldId: string, descending: boolean) =>
      find({ sort: [{ fieldId, descending }] });
    expect(await sorted(sum, false)).toEqual([2, 3, 1, 0]);
    expect(await sorted(sum, true)).toEqual([0, 1, 2, 3]);
    expect(await sorted(label, true)).toEqual([3, 1, 0, 2]);
    expect(await sorted(bad, false)).toEqual([0, 1, 2, 3]);

    const found = await summarize(orders, {
      groupBy: { fieldId: isBig },
      fieldIds: [sum, label, bad],
    });
    expect(found).toMatchObject({
      count: 4,
      hidden: 0,
      summary: {
        [sum]: { filled: 4, sum: 5, average: 1.25, min: 0, max: 3, hidden: 0 },
        [label]: { filled: 3 },
        [bad]: { filled: 2, sum: 5 },
      },
      groups: [
        { value: false, count: 2, summary: { [sum]: { sum: 0 } } },
        { value: true, count: 2, summary: { [sum]: { sum: 5 } } },
      ],
    });
    const window = await readBaseEntries(manager, orders.base, orders.table, {
      offset: 0,
      limit: 5,
      group: { fieldId: isBig, value: true },
    });
    expect(window).toMatchObject({
      items: [{ id: bought[0] }, { id: bought[1] }],
    });
    const months = await summarize(orders, {
      groupBy: { fieldId: day, interval: "month" },
    });
    expect(months.groups.map(({ value, count }) => [value, count])).toEqual([
      ["2026-01", 2],
      ["2026-02", 2],
    ]);
    // The database takes no such formula for one that is empty everywhere.
    expect(
      acting(
        "manager",
        `SELECT count(*) FROM app.base_entry_page('${orders.table}',
           '{"filter": [{"field": "${sum}", "op": "eq", "values": [null]}], "limit": 5}');`,
      ),
    ).toContain("are missing");
  });

  it("keep to one time on all pages", async () => {
    const { orders, amount, bought } = await filled();
    const now = await calculate(orders, "Jetzt", "NOW()");
    const today = await calculate(orders, "Heute", "TODAY()");
    const late = await calculate(
      orders,
      "Bald",
      'DATEADD(NOW(), 0 - Menge, "days")',
    );
    const { base, table } = orders;
    const found: BaseEntry[] = [];
    const times = new Set<string | undefined>();
    let after: BaseEntryCursor | null = null;
    do {
      const page = await listBaseEntries(manager, base, table, {
        limit: 1,
        after,
        sort: [
          { fieldId: now, descending: false },
          { fieldId: late, descending: false },
        ],
      });
      if (page.status !== "ok") throw new Error(JSON.stringify(page));
      found.push(...page.items);
      after = page.next;
      if (after) times.add(after.now);
    } while (after);
    expect(found.map(({ id }) => bought.indexOf(id))).toEqual([3, 2, 1, 0]);
    expect(times.size).toBe(1);
    expect(new Set(found.map(({ values }) => values[now]))).toEqual(times);
    const find = finder(orders, bought);
    expect(await find({ filter: [when(today, "eq", null)] })).toEqual([]);
    expect(await find({ filter: [when(now, "lt", "2026-01-01")] })).toEqual([]);
    expect(amount).toBeTruthy();
    // The queries of one request share it as well.
    const reading = startReading([now], new Date("2026-05-05T10:00:00Z"));
    const entry = await getBaseEntry(manager, base, table, bought[0]!, reading);
    expect(entry!.values).toMatchObject({
      [now]: "2026-05-05T10:00:00.000Z",
      [today]: "2026-05-05",
    });
    const shared = await summarize(orders, { fieldIds: [now], reading });
    expect(shared.summary[now]).toMatchObject({
      min: "2026-05-05T10:00:00.000Z",
      max: "2026-05-05T10:00:00.000Z",
    });
  });

  it("are refused when they take too long, and never answered in part", async () => {
    const { orders, amount } = await setup();
    const slow = await calculate(orders, "Langsam", "Menge + COUNTA({Ware})");
    await write(
      orders,
      Array.from({ length: 1000 }, (_, n) => ({ [amount]: n })),
    );
    const { base, table } = orders;
    const sort = [{ fieldId: slow, descending: true }];
    const list = (query: Query) =>
      takingTime(100, () =>
        listBaseEntries(manager, base, table, {
          limit: 5,
          after: null,
          ...query,
        }),
      );
    expect(await list({ sort })).toEqual({ status: "too_slow" });
    // The other conditions make it less.
    expect(await list({ sort, filter: [when(amount, "lt", 2)] })).toMatchObject(
      { status: "ok", items: [{}, {}] },
    );
    // Not in the order in which the database has them.
    for (const descending of [true, false]) {
      const window = await takingTime(100, () =>
        readBaseEntries(manager, base, table, {
          offset: 0,
          limit: 200,
          fieldIds: [slow],
          sort: [{ fieldId: amount, descending }],
        }),
      );
      if (window.status !== "ok") throw new Error(window.status);
      expect(window.items).toHaveLength(200);
      // One second is enough for ten of them, the first that somebody sees.
      window.items.forEach((entry, at) => {
        if (at < 10) {
          expect(told(entry, slow), `${at}`).toBe(descending ? 999 - at : at);
        } else {
          expect(told(entry, slow), `${at}`).toMatchObject({
            status: "error",
            code: "limit",
            message: expect.stringContaining("dauert zu lange"),
          });
        }
      });
    }
  }, 120_000);
});

describe("what somebody may not see", () => {
  it("makes a result unavailable, and nothing gives it away", async () => {
    const { orders, link, amount, bought } = await filled();
    const sum = await calculate(orders, "Summe", "SUM({Ware.Preis})");
    const isBig = await calculate(orders, "Groß", "{Summe} > 1");
    // It names nothing but a field of its own table, so its text is no secret.
    const count = await calculate(orders, "Anzahl", "COUNTA({Ware})");
    const own = await calculate(orders, "Eigen", "Menge + 1");
    for (const id of bought) {
      const { formulas, values } = await read(orders, id, half);
      expect(formulas).toEqual({
        [sum]: UNAVAILABLE,
        [isBig]: UNAVAILABLE,
        [count]: UNAVAILABLE,
      });
      expect(Object.keys(values).sort()).toEqual([own, amount].sort());
    }
    expect(told(await read(orders, bought[0]!, actor("editor")), sum)).toBe(3);
    expect(link).toBeTruthy();

    // Every condition finds the same as if there were no value at any entry.
    const find = finder(orders, bought);
    for (const field of [sum, isBig, count]) {
      const isYes = field === isBig;
      for (const [comparison, value, expected] of [
        ["eq", isYes ? true : 3, []],
        ["eq", isYes ? false : 0, []],
        ["ne", isYes ? true : 3, [0, 1, 2, 3]],
        ["eq", null, [0, 1, 2, 3]],
        ["ne", null, []],
      ] as const) {
        const filter = [when(field, comparison, value)];
        const label = `${comparison} ${value}`;
        expect(await find({ filter }, half), label).toEqual(expected);
      }
      expect(
        await find({ sort: [{ fieldId: field, descending: true }] }, half),
      ).toEqual([0, 1, 2, 3]);
      const { groups, hidden, summary } = await summarize(
        orders,
        { groupBy: { fieldId: field }, fieldIds: [field] },
        half,
      );
      expect(groups).toMatchObject([{ value: null, count: 4 }]);
      expect(groups).toHaveLength(1);
      expect(hidden).toBe(4);
      expect(summary[field]).toMatchObject({ filled: 0, hidden: 4 });
      expect(summary[field]!.sum ?? null).toBeNull();
      expect(summary[field]!.max ?? null).toBeNull();
    }
    const { base, table } = orders;
    expect((await getBaseField(half, base, table, sum))!.formula).toEqual({
      text: null,
      stored: null,
      result: null,
      kept: false,
    });
  });

  it("counts for each target on its own where it is no entry", async () => {
    const { orders, bought } = await filled();
    const [open, closed] = [randomUUID(), randomUUID()];
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${open}', '${ws.own}', 'Offen'), ('${closed}', '${ws.own}', 'Verborgen');
${placeMember(open, "project", "manager")}
${placeMember(closed, "project", "manager")}
${placeMember(open, "project", "half")}`);
    const link = await add(orders, {
      name: "Projekte",
      type: "link",
      link: { kind: "project", multiple: true },
    });
    const count = await calculate(orders, "Anzahl", "COUNTA({Projekte})");
    const label = await calculate(orders, "Namen", '"" & {Projekte}');
    await edit(orders, bought[0]!, { [link]: [closed, open] });
    await edit(orders, bought[1]!, { [link]: [open] });
    const all = async (field: string, who: Actor) =>
      Promise.all(
        bought.map(async (id) => told(await read(orders, id, who), field)),
      );
    expect(await all(label, manager)).toEqual([
      "Verborgen, Offen",
      "Offen",
      null,
      null,
    ]);
    expect(await all(label, half)).toEqual([UNAVAILABLE, "Offen", null, null]);
    expect(await all(count, half)).toEqual([UNAVAILABLE, 1, 0, 0]);
    const query = { groupBy: { fieldId: count }, fieldIds: [count] };
    expect(await summarize(orders, query)).toMatchObject({
      hidden: 0,
      summary: { [count]: { sum: 3, hidden: 0 } },
      groups: [
        { value: 0, count: 2 },
        { value: 1, count: 1 },
        { value: 2, count: 1 },
      ],
    });
    // Neither the sum nor the groups tell how much there is.
    const seen = await summarize(orders, query, half);
    expect(seen).toMatchObject({
      hidden: 1,
      summary: { [count]: { filled: 3, sum: 1, max: 1, hidden: 1 } },
      groups: [
        { value: 0, count: 2 },
        { value: 1, count: 1 },
        { value: null, count: 1 },
      ],
    });
    const find = finder(orders, bought);
    expect(await find({ filter: [when(count, "gte", 0)] }, half)).toEqual([
      1, 2, 3,
    ]);
    expect(
      await find({ filter: [when(label, "contains", "verborgen")] }, half),
    ).toEqual([]);
  });

  it("is refused to accounts without the base, and by the database as well", async () => {
    const { goods, orders, price, link, bought } = await filled();
    const sum = await calculate(orders, "Summe", "SUM({Ware.Preis})");
    const values = `SELECT count(*) FROM app.base_formula_values('${goods.table}', ARRAY['${price}']::uuid[], NULL, '{}', 1000000);`;
    const links = `SELECT count(*) FROM app.base_formula_links('${orders.table}', '${link}', NULL);`;
    expect(acting("manager", values + links)).toMatch(/^3\n3$/);
    const { base, table } = orders;
    for (const n of ["plain", "stranger", "outsider"] as const) {
      const who = actor(n);
      expect(acting(n, values + links), n).toMatch(/^0\n0$/);
      expect(await getBaseEntry(who, base, table, bought[0]!), n).toBeNull();
      const none = { status: "not_found" };
      const sort = [{ fieldId: sum, descending: true }];
      expect(
        await listBaseEntries(who, base, table, {
          limit: 5,
          after: null,
          sort,
        }),
        n,
      ).toEqual(none);
      expect(
        await summarizeBaseEntries(who, base, table, { fieldIds: [sum] }),
        n,
      ).toEqual(none);
      expect(
        await checkBaseFormula(who, base, table, {
          formula: "SUM({Ware.Preis})",
          entryId: bought[0],
        }),
        n,
      ).toEqual(none);
    }
    // Who sees the orders alone learns what they lead to neither here.
    expect(acting("half", values)).toBe("0");
    expect(
      acting(
        "half",
        `SELECT targets, hidden > 0 FROM app.base_formula_links('${orders.table}', '${link}', ARRAY['${bought[0]}']::uuid[]);`,
      ),
    ).toBe("[]|t");
  });

  it("is what a deleted base is, before and after it is gone for good", async () => {
    const { goods, orders, price, link, amount, bought } = await filled();
    const sum = await calculate(orders, "Summe", "SUM({Ware.Preis})");
    const count = await calculate(orders, "Anzahl", "COUNTA({Ware})");
    const mixed = await calculate(
      orders,
      "Gemischt",
      "SUM({Ware.Preis}) * Menge",
      percent,
    );
    const own = await calculate(orders, "Eigen", "Menge * 2");
    const { base, table } = orders;
    expect(told(await read(orders, bought[0]!), mixed)).toBe(900);
    const stillWorks = async (label: string) => {
      const entry = await read(orders, bought[0]!);
      expect(
        [sum, count, mixed].map((one) => told(entry, one)),
        label,
      ).toEqual([UNAVAILABLE, UNAVAILABLE, UNAVAILABLE]);
      expect(told(entry, own), label).toBe(6);
      const find = finder(orders, bought);
      const query = {
        filter: [when(sum, "eq", null)],
        sort: [{ fieldId: count, descending: true }],
      };
      expect(await find(query), label).toEqual([0, 1, 2, 3]);
      // The sum of what is kept can be behind until then.
      await idle(orders);
      expect(
        await summarize(orders, {
          groupBy: { fieldId: sum },
          fieldIds: [mixed, own],
        }),
        label,
      ).toMatchObject({
        count: 4,
        hidden: 4,
        summary: { [mixed]: { hidden: 4 }, [own]: { sum: 36 } },
      });
      // Fields that these formulas read change like all others.
      for (const format of [percent, plain]) {
        expect(await change(orders, amount, { format }), label).toMatchObject({
          status: "changed",
        });
      }
      expect(
        await change(orders, own, { formula: "Menge * 2" }),
        label,
      ).toMatchObject({ status: "changed" });
      const made = await calculate(orders, `Neu ${label}`, "{Summe} + 1");
      expect(told(await read(orders, bought[0]!), made)).toEqual(UNAVAILABLE);
      expect(
        await checkBaseFormula(manager, base, table, {
          formula: "COUNTA({Ware})",
          entryId: bought[0],
        }),
        label,
      ).toMatchObject({ errors: [], preview: UNAVAILABLE });
      expect(
        await duplicateBaseTable(manager, base, table, { name: label }),
        label,
      ).toMatchObject({ status: "created" });
      await edit(orders, bought[0]!, { [amount]: 3 });
    };
    admin(`INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by)
  VALUES ('${goods.base}', '${ws.own}', 'base', '${ids.manager}');`);
    await stillWorks("im Papierkorb");
    admin(`DELETE FROM app.trashed_place WHERE place_id = '${goods.base}';`);
    expect(told(await read(orders, bought[0]!), sum)).toBe(3);
    admin(`DELETE FROM app.base WHERE id = '${goods.base}';`);
    await stillWorks("gelöscht");
    expect([price, link]).toHaveLength(2);
  });
});

it("is tried at an entry before it is saved, like a field with it", async () => {
  const { orders, goods, amount, wares, bought } = await filled();
  const sum = await calculate(orders, "Summe", "SUM({Ware.Preis})");
  const { base, table } = orders;
  const attempt = async (
    formula: string,
    rest: Partial<Parameters<typeof checkBaseFormula>[3]> = {},
    who = manager,
  ) =>
    checkBaseFormula(who, base, table, {
      formula,
      entryId: bought[0],
      ...rest,
    });
  for (const [formula, preview, rest] of [
    ["SUM({Ware.Preis}) * Menge", { status: "value", value: 9 }],
    ["{Summe} + 1", { status: "value", value: 4 }],
    ["Menge / 6", { status: "value", value: 50 }, { format: percent }],
    ["{Ware.Preis}", { status: "value", value: [1, 2] }],
    ['IF(Menge > 100, "viel", "")', { status: "empty" }],
    ["COUNTA({Ware}) * 2", { status: "value", value: 4 }, { fieldId: sum }],
    [
      "Menge / 0",
      {
        status: "error",
        code: "division_by_zero",
        message: "Durch 0 lässt sich nicht teilen",
      },
    ],
    ["Menge", null, { entryId: null }],
  ] as const) {
    expect(await attempt(formula, rest), formula).toMatchObject({
      errors: [],
      preview,
    });
  }
  expect(await attempt("Menge (")).toMatchObject({
    errors: [{}],
    preview: null,
  });
  // Neither an entry of another table nor one that does not exist.
  for (const entryId of [wares[0]!, randomUUID(), "x"]) {
    expect(await attempt("1", { entryId })).toEqual({ status: "no_entry" });
  }
  expect(await attempt("1", {}, half)).toEqual({ status: "forbidden" });
  expect((await getBaseField(manager, base, table, sum))!.formula!.text).toBe(
    "SUM({Ware.Preis})",
  );

  // Somebody who manages the orders without seeing the goods.
  admin(`UPDATE app.place_member SET role_id = ${role("project_manager")}
  WHERE place_id = '${base}' AND user_id = '${ids.half}';`);
  expect(await attempt("COUNTA({Ware})", {}, half)).toMatchObject({
    errors: [],
    preview: UNAVAILABLE,
  });
  const count = await calculate(orders, "Anzahl", "COUNTA({Ware})");
  expect(told(await read(orders, bought[0]!, half), count)).toEqual(
    UNAVAILABLE,
  );
  expect([goods.table, amount]).toHaveLength(2);
});

it("tells the same everywhere, whatever happens in whatever order", async () => {
  const { goods, orders, price, link, amount, name } = await setup();
  const kind = await add(goods, { name: "Art", type: "single_select" });
  const person = await add(goods, { name: "Wer", type: "person" });
  const options: string[] = [];
  for (const option of ["Rot", "Blau"]) {
    const { base, table } = goods;
    const input = { name: option, color: "red" } as const;
    const made = await createBaseFieldOption(manager, base, table, kind, input);
    if (made.status !== "created") throw new Error(made.status);
    options.push(made.option.id);
  }
  const label = await calculate(goods, "Etikett", 'Art & "|" & Wer');
  const twice = await calculate(goods, "Doppelt", "Preis * 2");
  const fixed = await calculate(orders, "Fest", "Menge * 3");
  await calculate(goods, "Ändert", 'DATETIME_FORMAT(NOW(), "HH:mm") & Art');
  const live = {
    sum: await calculate(orders, "Summe", "SUM({Ware.Preis})"),
    kept: await calculate(orders, "Aus Fertigem", "SUM({Ware.Doppelt}) + Fest"),
    label: await calculate(orders, "Etiketten", '"" & {Ware.Etikett}'),
    time: await calculate(orders, "Stunde", "HOUR(NOW()) + {Summe}"),
    error: await calculate(orders, "Bruch", "6 / {Summe}"),
  };
  // The same steps in every run.
  let seed = 2441;
  const random = (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * below);
  };
  const pick = <T>(list: readonly T[]) => list[random(list.length)]!;
  const values = () => ({
    [name]: `W${random(100)}`,
    [price]: pick([null, 0, 1, 2.5, 7]),
    [kind]: pick([null, ...options]),
    [person]: pick([null, ids.manager, ids.editor]),
  });
  const wares = await write(goods, Array.from({ length: 12 }, values));
  const linked = () => [...new Set([pick(wares), pick(wares), pick(wares)])];
  const bought = await write(
    orders,
    Array.from({ length: 8 }, (_, n) => ({
      [link]: n === 0 ? [] : linked(),
      [amount]: random(5),
    })),
  );
  const rename = (n: Name, to: string) =>
    expect(
      psqlSession(
        "buketz_app",
        `UPDATE app.auth_user SET name = '${to}' WHERE id = '${ids[n]}';`,
      ),
    ).not.toContain("ERROR");
  const changed = async (...given: Parameters<typeof change>) =>
    expect(await change(...given)).toMatchObject({ status: "changed" });
  const steps = [
    async () => void (await edit(goods, pick(wares), values())),
    async () => void (await edit(orders, pick(bought), { [link]: linked() })),
    async () =>
      void (await edit(orders, pick(bought), { [amount]: random(5) })),
    () =>
      changed(goods, twice, {
        formula: pick(["Preis * 2", "Preis + 1", "ROUND(Preis / 3, 2)"]),
      }),
    () => changed(goods, price, { format: pick([plain, percent]) }),
    () => changed(goods, twice, { format: pick([null, percent]) }),
    () =>
      changed(orders, live.sum, {
        formula: pick(["SUM({Ware.Preis})", "MAX({Ware.Preis})"]),
      }),
    async () => {
      const { base, table } = goods;
      const id = pick(options);
      const page = await listBaseFieldOptions(manager, base, table, kind, {
        limit: 10,
        after: null,
      });
      const { version } = page!.items.find((one) => one.id === id)!;
      await changeBaseFieldOption(manager, base, table, kind, id, {
        version,
        name: `Option ${random(1000)}`,
      });
    },
    async () => rename(pick(["manager", "editor"]), `Name ${random(1000)}`),
    async () => {
      const place = pick([goods, orders]);
      const { version } = (await getBase(manager, place.base))!;
      const timeZone = pick(["Europe/Berlin", "Asia/Tokyo", "UTC"]);
      await changeBase(manager, place.base, { version, timeZone });
    },
  ];
  const listAll = async ({ base, table }: Place, now: Date) => {
    const found = await readBaseEntries(manager, base, table, {
      offset: 0,
      limit: 200,
      // As a single entry has it.
      descriptions: true,
      reading: startReading([], now),
    });
    if (found.status !== "ok") throw new Error(found.status);
    return found.items;
  };
  const now = new Date("2026-06-15T21:30:00Z");
  for (let round = 0; round < 4; round++) {
    for (let step = 0; step < 10; step++) await pick(steps)();
    const all = await listAll(orders, now);
    const find = finder(orders, bought);
    const at = (list: BaseEntry[]) =>
      list.map(({ id }) => bought.indexOf(id)).sort();
    for (const entry of all) {
      const { base, table } = orders;
      const reading = startReading([], now);
      expect(
        await getBaseEntry(manager, base, table, entry.id, reading),
      ).toEqual(entry);
    }
    for (const field of Object.values(live)) {
      const valueOf = (entry: BaseEntry) => entry.values[field] ?? null;
      for (const value of new Set(all.map(valueOf))) {
        const found = await find({
          filter: [when(field, "eq", value)],
          reading: startReading([], now),
        });
        expect(found.sort(), `${field} ${JSON.stringify(value)}`).toEqual(
          at(all.filter((entry) => valueOf(entry) === value)),
        );
      }
    }
    // What is read does not depend on whether the worker is done, and what it keeps is the same.
    const before = await listAll(goods, now);
    for (const place of [goods, orders]) {
      const left = await waitFor(
        async () =>
          Number(
            sql(`SELECT count(*) FROM app.base_entry e JOIN app.base_table t ON t.id = e.table_id
                  WHERE t.id = '${place.table}' AND e.formula_revision < t.formula_revision`),
          ),
        (count) => count === 0,
        60_000,
        200,
      );
      expect(left, "entries that nobody calculated").toBe(0);
    }
    const kept = json<Record<string, Values>>(
      `SELECT json_object_agg(id, doc) FROM app.base_entry WHERE table_id IN ('${goods.table}', '${orders.table}')`,
    );
    for (const [entries, fields] of [
      [before, [label, twice]],
      [all, [fixed]],
    ] as const) {
      for (const entry of entries) {
        for (const field of fields) {
          expect(kept[entry.id]![field] ?? null).toEqual(
            entry.values[field] ?? null,
          );
        }
      }
    }
    expect(await listAll(orders, now)).toEqual(all);
  }
  rename("manager", "manager");
  rename("editor", "editor");
}, 300_000);

it("is part of what the API tells", async () => {
  const { orders, bought } = await filled();
  const sum = await calculate(orders, "Summe", "SUM({Ware.Preis})");
  const now = await calculate(orders, "Jetzt", "NOW()");
  const call = async (path: string, body?: object) => {
    const response = await fetch(
      new URL(
        `/api/v1/bases/${orders.base}/tables/${orders.table}${path}`,
        baseUrl,
      ),
      {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${token.token}`,
          ...(body && { "Content-Type": "application/json" }),
        },
        body: body && JSON.stringify(body),
      },
    );
    return { status: response.status, body: await response.json() };
  };
  const filter = encodeURIComponent(JSON.stringify({ [sum]: { gt: 0 } }));
  const query = `?filter=${filter}&sort=values.${now},values.${sum}&limit=1&fields=values.${sum},values.${now}`;
  const first = await call(`/entries${query}`);
  expect(first).toMatchObject({
    status: 200,
    body: { data: [{ values: { [sum]: 2 }, formulas: {} }] },
  });
  const { data, nextCursor } = first.body;
  const second = await call(`/entries${query}&cursor=${nextCursor}`);
  expect(second).toMatchObject({
    status: 200,
    body: { data: [{ values: { [sum]: 3 } }], nextCursor: null },
  });
  expect(second.body.data[0].values[now]).toBe(data[0].values[now]);
  expect(
    await call(
      `/entries/summary?groupBy=values.${sum}&summarize=values.${sum}`,
    ),
  ).toMatchObject({
    status: 200,
    body: {
      hidden: 0,
      summary: { [sum]: { sum: 5, hidden: 0 } },
      groups: [{ value: 0 }, { value: 2 }, { value: 3 }],
    },
  });
  expect(await call(`/fields/${sum}`)).toMatchObject({
    body: { formula: { kept: false, result: { kind: "number" } } },
  });
  const formula = "SUM({Ware.Preis}) * 2";
  expect(
    await call("/formula-check", { formula, entryId: bought[0] }),
  ).toMatchObject({
    status: 200,
    body: { valid: true, preview: { status: "value", value: 6 } },
  });
  expect(await call("/formula-check", { formula })).toMatchObject({
    body: { preview: null },
  });
  expect(
    await call("/formula-check", { formula, entryId: randomUUID() }),
  ).toMatchObject({ status: 400, body: { error: { field: "entryId" } } });
});
