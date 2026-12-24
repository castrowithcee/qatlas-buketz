import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseEntry,
  changeBaseField,
  changeBaseFieldOption,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  duplicateBaseTable,
  getBase,
  getBaseEntry,
  getBaseField,
  getBaseTable,
  listBaseEntries,
  listBaseFieldOptions,
  readBaseEntries,
  summarizeBaseEntries,
  writeBaseEntries,
  type BaseEntry,
  type BaseField,
} from "@/lib/bases";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  killWorker,
  psql,
  psqlConnection,
  psqlSession,
  startWorker,
  waitFor,
} from "./stack";

// Results of formulas: what the entries keep after writing and what the worker makes of whole tables.
// The operations run against the runtime role through psql-db.ts, the worker is the one of the stack.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // of every base
  "editor", // of every base
  "half", // edits the orders, does not see the goods
  "leaver", // until its account is deleted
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
const [manager, editor] = [actor("manager"), actor("editor")];
const sql = (text: string) => psql("postgres", text);
const json = <T>(text: string) => JSON.parse(sql(text)) as T;
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const quoted = (value: unknown) =>
  `'${JSON.stringify(value).replace(/'/g, "''")}'`;
const acting = (n: Name, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statement}
COMMIT;`,
  );
const rename = (n: Name, name: string) =>
  // As the person itself does it, without any right in a base.
  expect(
    psqlSession(
      "buketz_app",
      `UPDATE app.auth_user SET name = '${name}' WHERE id = '${ids[n]}';`,
    ),
  ).not.toContain("ERROR");

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-results-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Results 1 ${run}'), ('${ws.other}', 'Results 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "editor", "half", "leaver", "plain"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.manager}', 'results ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() =>
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.instance_admin WHERE user_id = '${ids.outsider}';
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

type Place = { base: string; table: string };
async function newPlace(name: string, members: Name[]): Promise<Place> {
  const made = await createBase(manager, ws.own, { name });
  if (made.status !== "created") throw new Error(made.status);
  const base = made.base.id;
  for (const n of members) {
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids[n]}', ${role("project_editor")});`);
  }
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
  const input = { version, ...rest };
  expect(
    await changeBaseField(manager, base, table, field, input),
  ).toMatchObject({ status: "changed" });
}
type Values = Record<string, unknown>;
async function write(
  { base, table }: Place,
  all: Values[],
  who = manager,
): Promise<string[]> {
  const inputs = all.map((values) => ({ values }));
  const result = await writeBaseEntries(who, base, table, inputs);
  if (result.status !== "written") throw new Error(result.status);
  return result.results.map((one) => {
    if (!("id" in one)) throw new Error(JSON.stringify(one));
    return one.id;
  });
}
const read = async ({ base, table }: Place, id: string, who = manager) =>
  (await getBaseEntry(who, base, table, id))!;
async function edit(place: Place, id: string, values: Values, who = manager) {
  const { version } = await read(place, id);
  const { base, table } = place;
  const input = { version, values };
  const result = await changeBaseEntry(who, base, table, id, input);
  if (!("entry" in result)) throw new Error(JSON.stringify(result));
  return result.entry;
}

type Kept = {
  id: string;
  values: Record<string, unknown>;
  errors: Record<string, { code: string; message: string }>;
};
/** What the documents hold of formulas, kept or not. */
const kept = ({ table }: Place) =>
  json<Kept[]>(
    `SELECT COALESCE(json_agg(json_build_object('id', e.id, 'errors', COALESCE(e.formula_errors, '{}'), 'values', (
              SELECT COALESCE(json_object_agg(f.id, e.doc -> f.id::text), '{}') FROM app.base_field f
               WHERE f.table_id = e.table_id AND f.type = 'formula' AND e.doc ? f.id::text)) ORDER BY e.id), '[]')
       FROM app.base_entry e WHERE e.table_id = '${table}'`,
  );
const pending = ({ table }: Place) =>
  Number(
    sql(`SELECT count(*) FROM app.base_entry e JOIN app.base_table t ON t.id = e.table_id
          WHERE t.id = '${table}' AND e.formula_revision < t.formula_revision`),
  );
/** Waits for the worker. */
async function settled(...places: Place[]) {
  for (const place of places) {
    const left = await waitFor(
      async () => pending(place),
      (count) => count === 0,
      60_000,
      200,
    );
    expect(left, "entries that nobody calculated").toBe(0);
  }
}
/** Waits until the worker has nothing left to do there, so that it does not calculate what follows. */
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
async function readAll({ base, table }: Place): Promise<BaseEntry[]> {
  const found = await readBaseEntries(manager, base, table, {
    offset: 0,
    limit: 200,
  });
  if (found.status !== "ok") throw new Error(found.status);
  return found.items;
}
/** The kept results are those that anybody gets who has the entries calculated anew. */
async function expectFresh(...places: Place[]) {
  await settled(...places);
  for (const place of places) {
    const formulas = json<string[]>(
      `SELECT COALESCE(json_agg(field_id), '[]') FROM app.base_formula WHERE table_id = '${place.table}' AND stored`,
    );
    const before = kept(place);
    admin(
      `UPDATE app.base_entry SET formula_revision = 0 WHERE table_id = '${place.table}';`,
    );
    const fresh = (await readAll(place)).map(
      ({ id, values, formulas: told }) => ({
        id,
        values: Object.fromEntries(
          formulas.flatMap((field) =>
            field in values ? [[field, values[field]]] : [],
          ),
        ),
        errors: Object.fromEntries(
          Object.entries(told!).flatMap(([field, one]) =>
            one.status === "error"
              ? [[field, { code: one.code, message: one.message }]]
              : [],
          ),
        ),
      }),
    );
    expect(fresh.sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual(before);
    admin(`SELECT app.queue_base_formulas(ARRAY['${place.table}']::uuid[]);`);
  }
  await settled(...places);
}

/** Goods with a number, a day, an option and a person, and orders that lead to them. */
async function setup(others: Name[] = []) {
  const goods = await newPlace("Waren", ["editor", ...others]);
  const orders = await newPlace("Bestellungen", ["editor", "half", ...others]);
  const number = await add(goods, { name: "Zahl", type: "number" });
  const day = await add(goods, { name: "Tag", type: "date" });
  const kind = await add(goods, { name: "Art", type: "single_select" });
  const person = await add(goods, { name: "Wer", type: "person" });
  await add(goods, { name: "Geändert", type: "updated_at" });
  await add(goods, { name: "Von", type: "updated_by" });
  const options: string[] = [];
  for (const name of ["Rot", "Blau"]) {
    const made = await createBaseFieldOption(
      manager,
      goods.base,
      goods.table,
      kind,
      { name, color: "red" },
    );
    if (made.status !== "created") throw new Error(made.status);
    options.push(made.option.id);
  }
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
  return { goods, orders, number, day, kind, person, options, link };
}

describe("an entry", () => {
  it("has its results with the answer to writing it, which are no change of their own", async () => {
    const { goods, number, day, kind, person, options } = await setup();
    const half = await calculate(goods, "Kehrwert", "1 / Zahl");
    const twice = await calculate(goods, "Doppelt", "{Kehrwert} * 2");
    const label = await calculate(goods, "Etikett", 'Art & "/" & Wer');
    const next = await calculate(goods, "Morgen", "Tag + 1");
    const at = await calculate(goods, "Um", "{Geändert}");
    const list = await calculate(goods, "Liste", "LIST(Zahl, 1)");
    const share = await calculate(goods, "Anteil", "Zahl / 200", {
      kind: "percent",
    });
    const [id] = await write(goods, [
      {
        [number]: 4,
        [day]: "2026-12-31",
        [kind]: options[0],
        [person]: ids.editor,
      },
    ]);
    const one = await read(goods, id!);
    expect(one).toMatchObject({
      version: 1,
      formulas: {},
      values: {
        [half]: 0.25,
        [twice]: 0.5,
        [label]: "Rot/editor",
        [next]: "2027-01-01",
        [list]: [4, 1],
        [share]: 2,
      },
    });
    const times = json<{ updated: string }>(
      `SELECT json_build_object('updated', updated_at) FROM app.base_entry WHERE id = '${id}'`,
    );
    expect(one.values[at]).toBe(new Date(times.updated).toISOString());
    expect(kept(goods)[0]!.values[at]).toBe(one.values[at]);

    // The error of one formula stays with it and with what reads it.
    const zero = await edit(goods, id!, { [number]: 0, [day]: null }, editor);
    expect(zero.version).toBe(2);
    expect(zero.values).toMatchObject({
      [label]: "Rot/editor",
      [list]: [0, 1],
      [share]: 0,
    });
    for (const gone of [half, twice, next]) {
      expect(zero.values).not.toHaveProperty(gone);
    }
    expect(zero.formulas).toEqual({
      [half]: {
        status: "error",
        code: "division_by_zero",
        message: "Durch 0 lässt sich nicht teilen",
      },
      [twice]: {
        status: "error",
        code: "field_error",
        message: "Durch 0 lässt sich nicht teilen",
      },
    });
    // Neither its version nor what others may still change tells of the results.
    expect(
      json<object>(
        `SELECT json_build_object('changed', changed, 'by', updated_by) FROM app.base_entry WHERE id = '${id}'`,
      ),
    ).toEqual({ changed: { [number]: 2, [day]: 2 }, by: ids.editor });
    await expectFresh(goods);
  });

  it("follows a change that comes from the other end of a link", async () => {
    const { goods, orders, link } = await setup();
    const at = await calculate(goods, "Um", "{Geändert}");
    const by = await calculate(goods, "Durch", "{Von}");
    const [ware] = await write(goods, [{}]);
    const before = await read(goods, ware!);
    expect(before.values[by]).toBe("manager");
    await write(orders, [{ [link]: [ware] }], editor);
    const after = await read(goods, ware!);
    expect(after).toMatchObject({ version: 2, values: { [by]: "editor" } });
    expect(after.values[at]).not.toBe(before.values[at]);
    expect(pending(goods)).toBe(0);
    await expectFresh(goods);
  });

  it("is calculated in a copy of the table from its first one on", async () => {
    const { goods } = await setup();
    await calculate(goods, "Doppelt", "Zahl * 2");
    const copy = await duplicateBaseTable(manager, goods.base, goods.table, {
      name: "Kopie",
    });
    if (copy.status !== "created") throw new Error(copy.status);
    const place = { base: goods.base, table: copy.table.id };
    const fields = json<Record<string, string>>(
      `SELECT json_object_agg(name, id) FROM app.base_field WHERE table_id = '${place.table}'`,
    );
    const [id] = await write(place, [{ [fields.Zahl!]: 21 }]);
    expect((await read(place, id!)).values[fields.Doppelt!]).toBe(42);
    expect(pending(place)).toBe(0);
  });

  it("counts as not calculated whoever changes it without saying so", async () => {
    const { goods, number } = await setup();
    const twice = await calculate(goods, "Doppelt", "Zahl * 2");
    const [id] = await write(goods, [{ [number]: 1 }]);
    await idle(goods);
    admin(
      `UPDATE app.base_entry SET doc = doc || ${quoted({ [number]: 5 })} WHERE id = '${id}';`,
    );
    expect(pending(goods)).toBe(1);
    // Who reads it gets the right value all the same, and keeps nothing.
    expect((await read(goods, id!)).values[twice]).toBe(10);
    expect(kept(goods)[0]!.values[twice]).toBe(2);
    expect(await getBaseTable(manager, goods.base, goods.table)).toMatchObject({
      entryCount: 1,
      pendingEntries: 1,
    });
    // The next one who writes it does.
    await edit(goods, id!, { [number]: 6 });
    expect(kept(goods)[0]!.values[twice]).toBe(12);
    expect(pending(goods)).toBe(0);
  });
});

describe("a formula of each type", () => {
  /** Three entries: 1, 2 and without a number. */
  async function filled() {
    const place = await setup();
    const { goods, orders, number, day, link } = place;
    const formulas = {
      text: await calculate(goods, "FText", '"Nr. " & Zahl'),
      number: await calculate(goods, "FZahl", "6 / Zahl"),
      day: await calculate(goods, "FTag", "Tag + 1"),
      moment: await calculate(goods, "FZeit", "Geändert"),
      yes: await calculate(goods, "FJa", "Zahl > 1"),
      list: await calculate(goods, "FListe", "LIST(Zahl, Zahl + 1)"),
      moments: await calculate(goods, "FZeiten", "LIST(Geändert)"),
    };
    const wares = await write(goods, [
      { [number]: 1, [day]: "2026-01-31" },
      { [number]: 2, [day]: "2026-12-31" },
      {},
    ]);
    const lookup = (
      name: string,
      aggregation: "sum" | "max" | "min" | "list",
      fieldId: string,
    ) =>
      add(orders, {
        name,
        type: "lookup",
        lookup: { linkFieldId: link, aggregation, fieldId },
      });
    const lookups = {
      text: await lookup("LText", "list", formulas.text),
      sum: await lookup("LSumme", "sum", formulas.number),
      list: await lookup("LListe", "list", formulas.list),
      latest: await lookup("LZeit", "max", formulas.moment),
      moments: await lookup("LZeiten", "list", formulas.moments),
      first: await lookup("LTag", "min", formulas.day),
    };
    // The first leads to 1 and 2, the second to 2, the third to nothing.
    const bought = await write(orders, [
      { [link]: [wares[0], wares[1]] },
      { [link]: [wares[1]] },
      {},
    ]);
    // Linking them has changed the wares, so the times are those from now on.
    const time = String((await read(goods, wares[1]!)).values[formulas.moment]);
    return { ...place, formulas, lookups, wares, bought, time };
  }
  type Comparison = "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "contains";
  const finder =
    ({ base, table }: Place, order: string[], who = manager) =>
    async (fieldId: string, comparison: Comparison, ...values: unknown[]) => {
      const found = await listBaseEntries(who, base, table, {
        limit: 50,
        after: null,
        filter: [{ fieldId, comparison, values }],
      });
      if (found.status !== "ok") throw new Error(JSON.stringify(found));
      return found.items.map(({ id }) => order.indexOf(id)).sort();
    };

  it("is found by its values, and one with an error or without a value as empty", async () => {
    const { goods, formulas, wares, time } = await filled();
    const find = finder(goods, wares);
    const today = time.slice(0, 10);
    const { text, number, day, moment, yes, list, moments } = formulas;
    for (const [expected, ...condition] of [
      [[1], text, "eq", "Nr. 2"],
      [[0, 1, 2], text, "contains", "nr."],
      [[0, 2], text, "ne", "Nr. 2"],
      [[0], number, "eq", 6],
      [[1], number, "lt", 6],
      [[2], number, "eq", null],
      [[0], day, "lte", "2026-02-01"],
      [[1], day, "eq", "2027-01-01"],
      [[2], day, "eq", null],
      [[0, 1, 2], moment, "eq", today],
      [[1], moment, "eq", time],
      [[], moment, "gt", time],
      [[1], yes, "eq", true],
      [[0, 2], yes, "eq", false],
      [[0, 1], list, "eq", 2],
      [[2], list, "ne", 2],
      [[0, 2], list, "eq", 1],
      [[0, 1, 2], list, "eq", 1, 3],
      [[], list, "eq", null],
      [[0, 1, 2], moments, "eq", today],
      [[1], moments, "eq", time],
      [[0, 1, 2], moments, "ne", null],
    ] as [number[], string, Comparison, ...unknown[]][]) {
      // Two entries that were written together have the same time.
      const found = await find(...condition);
      if (condition.includes(time)) {
        expect(found, condition.join()).toEqual(
          condition[1] === "gt" ? [] : expect.arrayContaining(expected),
        );
      } else expect(found, condition.join()).toEqual(expected);
    }
    const { base, table } = goods;
    const refused = async (fieldId: string, comparison: Comparison) =>
      listBaseEntries(manager, base, table, {
        limit: 5,
        after: null,
        filter: [{ fieldId, comparison, values: [1] }],
      });
    expect(await refused(list, "gt")).toMatchObject({ status: "invalid" });
    expect(await refused(text, "gt")).toMatchObject({ status: "invalid" });
    expect(await refused(yes, "eq")).toMatchObject({ status: "invalid" });
    expect(
      await listBaseEntries(manager, base, table, {
        limit: 5,
        after: null,
        filter: {
          match: "any",
          conditions: [
            { fieldId: number, comparison: "eq", values: [6] },
            { fieldId: list, comparison: "eq", values: [3] },
          ],
        },
      }),
    ).toMatchObject({ items: [{ id: wares[0] }, { id: wares[1] }] });
  });

  it("orders, groups and summarizes like a field of the type", async () => {
    const { goods, formulas, wares } = await filled();
    const { base, table } = goods;
    const { text, number, day, moment, yes, list } = formulas;
    /** Page by page, so that every place in the order serves as a cursor. */
    async function ordered(fieldId: string, descending: boolean) {
      const found: number[] = [];
      let after: Parameters<typeof listBaseEntries>[3]["after"] = null;
      do {
        const page = await listBaseEntries(manager, base, table, {
          limit: 1,
          after,
          sort: [{ fieldId, descending }],
        });
        if (page.status !== "ok") throw new Error(JSON.stringify(page));
        found.push(...page.items.map(({ id }) => wares.indexOf(id)));
        after = page.next;
      } while (after);
      return found;
    }
    expect(await ordered(number, false)).toEqual([1, 0, 2]);
    expect(await ordered(number, true)).toEqual([0, 1, 2]);
    expect(await ordered(text, true)).toEqual([1, 0, 2]);
    expect(await ordered(day, true)).toEqual([1, 0, 2]);
    expect(await ordered(yes, true)).toEqual([1, 0, 2]);
    expect(await ordered(moment, false)).toHaveLength(3);
    const summarize = (
      fieldId: string,
      group: boolean,
      interval?: "month" | "year",
    ) =>
      summarizeBaseEntries(manager, base, table, {
        fieldIds: [fieldId],
        ...(group && { groupBy: { fieldId, interval } }),
      });
    const groups = async (fieldId: string, interval?: "month" | "year") => {
      const found = await summarize(fieldId, true, interval);
      if (found.status !== "ok") throw new Error(JSON.stringify(found));
      return found.groups.map(({ value, count }) => [value, count]);
    };
    expect(await groups(number)).toEqual([
      [3, 1],
      [6, 1],
      [null, 1],
    ]);
    expect(await groups(yes)).toEqual([
      [false, 2],
      [true, 1],
    ]);
    expect(await groups(day, "year")).toEqual([
      ["2026", 1],
      ["2027", 1],
      [null, 1],
    ]);
    expect(await groups(text)).toEqual([
      ["Nr. ", 1],
      ["Nr. 1", 1],
      ["Nr. 2", 1],
    ]);
    // The entries of a group are those that it has counted.
    const found = await readBaseEntries(manager, base, table, {
      offset: 0,
      limit: 5,
      group: { fieldId: day, interval: "month", value: "2027-01" },
    });
    expect(found).toMatchObject({ items: [{ id: wares[1] }] });
    expect(await summarize(number, false)).toMatchObject({
      summary: {
        [number]: { filled: 2, sum: 9, average: 4.5, min: 3, max: 6 },
      },
    });
    expect(await summarize(day, false)).toMatchObject({
      summary: { [day]: { filled: 2, min: "2026-02-01", max: "2027-01-01" } },
    });
    const times = await summarize(moment, false);
    expect(times).toMatchObject({
      summary: {
        [moment]: { max: expect.stringMatching(/^\d.*T.*\.\d{3}Z$/) },
      },
    });
    expect(await summarize(list, false)).toMatchObject({
      summary: { [list]: { filled: 3 } },
    });
    expect(await summarize(list, true)).toMatchObject({ status: "invalid" });
  });

  it("is read by lookups with its type, for who sees its base", async () => {
    const { orders, lookups, bought, time } = await filled();
    const [first] = bought;
    expect((await read(orders, first!)).values).toMatchObject({
      [lookups.text]: ["Nr. 1", "Nr. 2"],
      [lookups.sum]: 9,
      [lookups.list]: [1, 2, 2, 3],
      [lookups.first]: "2026-02-01",
    });
    const find = finder(orders, bought);
    const hidden = finder(orders, bought, actor("half"));
    const today = time.slice(0, 10);
    for (const [expected, ...condition] of [
      [[0], lookups.text, "eq", "Nr. 1"],
      [[1, 2], lookups.text, "ne", "Nr. 1"],
      [[1], lookups.sum, "eq", 3],
      [[0, 1], lookups.list, "eq", 3],
      [[0], lookups.list, "eq", 1],
      [[0, 1], lookups.latest, "gte", today],
      [[0, 1], lookups.moments, "eq", today],
      [[1], lookups.first, "gt", "2026-12-31"],
    ] as [number[], string, Comparison, ...unknown[]][]) {
      expect(await find(...condition), condition.join()).toEqual(expected);
      expect(await hidden(...condition), `half ${condition.join()}`).toEqual(
        condition[1] === "ne" ? [0, 1, 2] : [],
      );
    }
    const { base, table } = orders;
    expect(
      await summarizeBaseEntries(manager, base, table, {
        groupBy: { fieldId: lookups.sum },
        fieldIds: Object.values(lookups),
      }),
    ).toMatchObject({
      groups: [{ value: 3 }, { value: 9 }, { value: null }],
      summary: {
        [lookups.sum]: { sum: 12 },
        [lookups.list]: { filled: 2 },
        [lookups.latest]: { filled: 2 },
      },
    });
    const unseen = await read(orders, first!, actor("half"));
    for (const lookup of Object.values(lookups)) {
      expect(unseen.values).not.toHaveProperty(lookup);
      expect(unseen.lookups).toMatchObject({ [lookup]: { hidden: 2 } });
    }
  });

  it("is told as not calculated and refused elsewhere when it reads other entries or the time", async () => {
    const { goods, orders, bought, wares } = await filled();
    const over = await calculate(orders, "Über", "SUM({Ware.FZahl})");
    const now = await calculate(goods, "Jetzt", "TODAY()");
    for (const [place, id, field] of [
      [orders, bought[0]!, over],
      [goods, wares[0]!, now],
    ] as const) {
      const entry = await read(place, id);
      expect(entry.values).not.toHaveProperty(field);
      expect(entry.formulas).toEqual({ [field]: { status: "not_calculated" } });
      const { base, table } = place;
      const list = (query: object) =>
        listBaseEntries(manager, base, table, {
          limit: 5,
          after: null,
          ...query,
        });
      const refused = {
        status: "invalid",
        message: expect.stringContaining("whenever an entry is read"),
      };
      const isEmpty = { fieldId: field, comparison: "eq", values: [null] };
      expect(await list({ filter: [isEmpty] })).toMatchObject(refused);
      expect(
        await list({ sort: [{ fieldId: field, descending: false }] }),
      ).toMatchObject(refused);
      for (const query of [
        { fieldIds: [field] },
        { groupBy: { fieldId: field } },
      ]) {
        expect(
          await summarizeBaseEntries(manager, base, table, query),
        ).toMatchObject(refused);
      }
      expect(
        acting(
          "manager",
          `SELECT count(*) FROM app.base_entry_page('${table}', ${quoted({ filter: [{ field, op: "eq", values: [null] }], limit: 5 })});`,
        ),
      ).toContain("are not kept");
    }
  });
});

describe("a whole table", () => {
  /** Keeps an entry from being calculated by the worker, which goes on trying. */
  async function hold(id: string) {
    const session = psqlConnection("postgres");
    const locked = new Promise<void>((resolve) => {
      session.stdout!.setEncoding("utf8");
      session.stdout!.on("data", (text: string) => {
        if (text.includes("locked")) resolve();
      });
    });
    session.stdin!.write(
      `BEGIN;\nSELECT 'locked' FROM app.base_entry WHERE id = '${id}' FOR UPDATE;\n`,
    );
    await locked;
    return () =>
      new Promise<void>((resolve) => {
        session.on("close", () => resolve());
        session.stdin!.end("ROLLBACK;\n");
      });
  }
  const count = (place: Place, wanted: number) =>
    waitFor(
      async () => pending(place),
      (left) => left === wanted,
      60_000,
      200,
    );
  /** The changes of the table itself since then: the version of each. */
  const told = ({ table }: Place, from: number) =>
    json<(number | null)[]>(
      `SELECT COALESCE(json_agg(version ORDER BY seq), '[]') FROM app.change
        WHERE workspace_id = '${ws.own}' AND seq > ${from} AND object_type = 'base_table' AND object_id = '${table}'`,
    );
  const lastSeq = () =>
    Number(
      sql(
        `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
      ),
    );

  it("is calculated in the background after a new formula, and pages are told in between at most", async () => {
    const { goods, number } = await setup();
    const numbers = Array.from({ length: 1000 }, (_, n) => n);
    await write(
      goods,
      numbers.map((n) => ({ [number]: n })),
    );
    await write(goods, [{}]);
    const from = lastSeq();
    const half = await calculate(goods, "Kehrwert", "1 / Zahl");
    await settled(goods);
    const all = kept(goods);
    expect(all).toHaveLength(1001);
    // Those with 0 and without a number have an error, which held up nobody.
    expect(all.filter(({ values }) => half in values)).toHaveLength(999);
    expect(all.filter(({ errors }) => half in errors)).toHaveLength(2);
    // Told at the end and now and then before, never as another version.
    const versions = await waitFor(
      async () => told(goods, from),
      (all) => all.length > 0,
      30_000,
      200,
    );
    expect(new Set(versions)).toEqual(new Set([null]));
    expect(versions.length).toBeLessThan(10);
    expect(
      sql(
        `SELECT count(*) FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from} AND object_type = 'base_entry'`,
      ),
    ).toBe("0");
    expect(
      sql(
        `SELECT max(version) FROM app.base_entry WHERE table_id = '${goods.table}'`,
      ),
    ).toBe("1");
  });

  it("ends with the last formula when that changes twice meanwhile, and with an entry that did", async () => {
    const { goods, number } = await setup();
    const result = await calculate(goods, "Ergebnis", "Zahl");
    const some = await write(
      goods,
      Array.from({ length: 60 }, (_, n) => ({ [number]: n })),
    );
    const release = await hold(some[7]!);
    try {
      await change(goods, result, { formula: "Zahl * 2" });
      // The worker is at it, and cannot end.
      expect(await count(goods, 1)).toBe(1);
      const { base, table } = goods;
      expect(
        await listBaseEntries(manager, base, table, { limit: 1, after: null }),
      ).toMatchObject({ status: "ok", pendingEntries: 1 });
      await change(goods, result, { formula: '"x" & Zahl' });
      const changed = await edit(goods, some[3]!, { [number]: 500 }, editor);
      expect(changed.values[result]).toBe("x500");
      expect(await count(goods, 1)).toBe(1);
      // The one that waits has no text yet, and is not taken for one that has.
      const texts = await listBaseEntries(manager, base, table, {
        limit: 100,
        after: null,
        filter: [{ fieldId: result, comparison: "contains", values: ["x"] }],
      });
      expect(texts).toMatchObject({ items: { length: 59 } });
      await change(goods, result, { formula: "Zahl + 1" });
      expect(await count(goods, 1)).toBe(1);
      expect((await read(goods, some[7]!)).values[result]).toBe(8);
    } finally {
      await release();
    }
    await expectFresh(goods);
    const values = new Map(
      kept(goods).map(({ id, values }) => [id, values[result]]),
    );
    expect(some.map((id) => values.get(id))).toEqual(
      some.map((_, n) => (n === 3 ? 501 : n + 1)),
    );
  });

  it("goes on after the worker has died in the middle", async () => {
    const { goods, number } = await setup();
    const result = await calculate(goods, "Ergebnis", "Zahl");
    const some = await write(
      goods,
      Array.from({ length: 60 }, (_, n) => ({ [number]: n })),
    );
    const release = await hold(some[7]!);
    try {
      await change(goods, result, { formula: "Zahl * 2" });
      expect(await count(goods, 1)).toBe(1);
      await killWorker();
      await change(goods, result, { formula: "Zahl * 3" });
      await edit(goods, some[3]!, { [number]: 100 });
      expect(pending(goods)).toBe(59);
      // Takes over what the dead one was at without waiting for its time to run out.
      admin(`UPDATE app.job SET locked_at = now() - interval '1 hour'
              WHERE type = 'bases.calculate' AND status = 'running';`);
    } finally {
      await release();
      await startWorker();
    }
    await expectFresh(goods);
    const values = new Map(
      kept(goods).map(({ id, values }) => [id, values[result]]),
    );
    expect(some.map((id) => values.get(id))).toEqual(
      some.map((_, n) => (n === 3 ? 300 : n * 3)),
    );
  }, 180_000);

  it("loses the values of a formula that is no longer kept", async () => {
    const { goods, number } = await setup();
    const result = await calculate(goods, "Ergebnis", "Zahl * 2");
    const other = await calculate(goods, "Anderes", "Zahl + 1");
    const [id] = await write(goods, [{ [number]: 3 }]);
    await change(goods, result, { formula: "YEAR(TODAY())" });
    const entry = await read(goods, id!);
    expect(entry.values).toMatchObject({ [other]: 4 });
    expect(entry.values).not.toHaveProperty(result);
    await settled(goods);
    expect(kept(goods)).toEqual([{ id, values: { [other]: 4 }, errors: {} }]);

    // Also when it was the only one, and a new kept one begins from nothing.
    await change(goods, other, { formula: "YEAR(TODAY())" });
    await settled(goods);
    expect(kept(goods)).toEqual([{ id, values: {}, errors: {} }]);
    await edit(goods, id!, { [number]: 4 });
    expect(pending(goods)).toBe(0);
    await change(goods, result, { formula: '"n" & Zahl' });
    expect((await read(goods, id!)).values[result]).toBe("n4");
    await expectFresh(goods);
  });

  it("follows the names of options and people, and only where a formula reads them", async () => {
    const { goods, orders, number, kind, person, options } = await setup([
      "leaver",
    ]);
    const label = await calculate(goods, "Etikett", 'Art & "/" & Wer');
    const by = await calculate(goods, "Durch", "Von");
    await calculate(orders, "Fest", "1 + 1");
    const [one, two] = await write(goods, [
      { [kind]: options[0], [person]: ids.leaver },
      { [number]: 1 },
    ]);
    await write(orders, [{}]);
    await settled(goods, orders);
    const revisions = () =>
      [goods, orders].map(({ table }) =>
        Number(
          sql(
            `SELECT formula_revision FROM app.base_table WHERE id = '${table}'`,
          ),
        ),
      );
    const [first, second] = revisions();
    const { base, table } = goods;
    const set = async (change: { name?: string; color?: "blue" }) => {
      const page = await listBaseFieldOptions(manager, base, table, kind, {
        limit: 10,
        after: null,
      });
      const { version } = page!.items.find(({ id }) => id === options[0])!;
      return changeBaseFieldOption(manager, base, table, kind, options[0]!, {
        version,
        ...change,
      });
    };
    expect(await set({ color: "blue" })).toMatchObject({ status: "changed" });
    expect(revisions()).toEqual([first, second]);
    await set({ name: "Weiß" });
    expect(revisions()).toEqual([first! + 1, second]);
    expect((await read(goods, one!)).values[label]).toBe("Weiß/leaver");
    await expectFresh(goods);

    rename("leaver", "Lena");
    expect(revisions()).toEqual([first! + 2, second]);
    expect((await read(goods, one!)).values[label]).toBe("Weiß/Lena");
    // Nobody named it here.
    rename("half", "Hanna");
    rename("half", "half");
    expect(revisions()).toEqual([first! + 2, second]);
    rename("manager", "Mia");
    expect(revisions()).toEqual([first! + 3, second]);
    expect((await read(goods, two!)).values).toMatchObject({
      [label]: "/",
      [by]: "Mia",
    });
    await expectFresh(goods, orders);
    rename("manager", "manager");
    await expectFresh(goods);
  });

  it("forgets the name of a deleted account", async () => {
    // Nobody can use it afterwards.
    const { goods, person } = await setup(["leaver"]);
    const name = await calculate(goods, "Name von", "Wer");
    const by = await calculate(goods, "Durch", "Von");
    const [one] = await write(goods, [{ [person]: ids.leaver }]);
    const [two] = await write(goods, [{}], actor("leaver"));
    const now = (await read(goods, two!)).values[by];
    expect((await read(goods, one!)).values[name]).toBe(now);
    // Deleting an account is for an instance admin with a second factor.
    admin(`INSERT INTO app.instance_admin (user_id) VALUES ('${ids.outsider}');
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.outsider}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.outsider}';`);
    expect(
      acting(
        "outsider",
        `SELECT app.delete_account('${ids.leaver}') ->> 'status';`,
      ),
    ).toMatch(/^deleted$/m);
    await expectFresh(goods);
    expect((await read(goods, one!)).values).not.toHaveProperty(name);
    expect((await read(goods, two!)).values[by]).toBe("Gelöschtes Konto");
  });
});

it("keeps what anybody would calculate, whatever happens in whatever order", async () => {
  const { goods, orders, number, day, kind, person, options, link } =
    await setup();
  const label = await calculate(
    goods,
    "Etikett",
    'Art & "|" & Wer & "|" & DATETIME_FORMAT(Geändert, "HH:mm") & "|" & Von',
  );
  const first = await calculate(goods, "Erste", "100 / Zahl");
  // Takes a result of any type.
  await calculate(goods, "Zweite", 'IFERROR({Erste} & "!", "ohne")');
  await calculate(goods, "Tage", "Tag + Zahl");
  const ordered = await calculate(orders, "Fest", "1 + 1");
  // The same steps in every run.
  let seed = 244;
  const random = (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * below);
  };
  const pick = <T>(list: readonly T[]) => list[random(list.length)]!;
  const values = () => ({
    [number]: pick([null, 0, 1, 2.5, 7]),
    [day]: pick([null, "2026-03-28", "2026-12-31"]),
    [kind]: pick([null, ...options]),
    [person]: pick([null, ids.manager, ids.editor]),
  });
  const wares = await write(goods, Array.from({ length: 30 }, values));
  const bought = await write(orders, [{}, {}, {}]);
  const steps = [
    async () => void (await edit(goods, pick(wares), values())),
    async () => void (await edit(goods, pick(wares), values(), editor)),
    async () => void wares.push(...(await write(goods, [values(), values()]))),
    async () =>
      void (await edit(
        orders,
        pick(bought),
        { [link]: [...new Set([pick(wares), pick(wares)])] },
        pick([manager, editor]),
      )),
    () =>
      change(goods, first, {
        formula: pick([
          "100 / Zahl",
          'Zahl & "x"',
          "{Tag}",
          "Zahl * YEAR(TODAY())",
        ]),
      }),
    () => change(orders, ordered, { formula: pick(["1 + 1", '"fest"']) }),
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
      const { version } = (await getBase(manager, goods.base))!;
      const timeZone = pick(["Europe/Berlin", "Asia/Tokyo", "UTC"]);
      await changeBase(manager, goods.base, { version, timeZone });
    },
  ];
  for (let round = 0; round < 4; round++) {
    for (let step = 0; step < 12; step++) await pick(steps)();
    // What is told is right at any time, also before the worker is done.
    const told = new Map(
      (await readAll(goods)).map(({ id, values: all }) => [id, all[label]]),
    );
    await expectFresh(goods, orders);
    for (const { id, values: all } of kept(goods)) {
      expect(told.get(id)).toBe(all[label]);
    }
  }
  rename("manager", "manager");
  rename("editor", "editor");
}, 300_000);

it("lets nobody read or write results past the rights in the base", async () => {
  const { goods, number } = await setup();
  const twice = await calculate(goods, "Doppelt", "Zahl * 2");
  const [id] = await write(goods, [{ [number]: 21 }]);
  await idle(goods);
  const revision = Number(
    sql(
      `SELECT formula_revision FROM app.base_table WHERE id = '${goods.table}'`,
    ),
  );
  admin(`UPDATE app.base_entry SET formula_revision = 0 WHERE id = '${id}';`);
  const { base, table } = goods;
  const sources = `SELECT count(*) FROM app.base_formula_sources(ARRAY['${id}']::uuid[], false);`;
  const keep = (value: unknown, at = revision) =>
    `SELECT app.keep_base_results('${table}', ${at}, ${quoted([{ id, values: { [twice]: value }, errors: null }])});`;
  const state = () =>
    sql(`SELECT e::text FROM app.base_entry e WHERE id = '${id}'`);
  const before = state();
  for (const n of ["half", "plain", "stranger", "outsider"] as const) {
    expect(acting(n, sources).trim(), n).toBe("0");
    for (const at of [revision, revision - 1]) {
      expect(acting(n, keep(1, at)), n).toContain("does not see the table");
    }
    expect(
      acting(n, `SELECT app.base_pending_count('${table}');`).trim(),
      n,
    ).toBe("0");
    expect(await getBaseEntry(actor(n), base, table, id!), n).toBeNull();
    expect(
      await listBaseEntries(actor(n), base, table, { limit: 1, after: null }),
      n,
    ).toEqual({ status: "not_found" });
  }
  expect(acting("editor", sources).trim()).toBe("1");
  expect(
    acting("editor", `SELECT app.base_pending_count('${table}');`).trim(),
  ).toBe("1");
  // Only what a kept formula can result in, and only for the formulas as they are.
  for (const wrong of ["42", null, [42], [], true]) {
    expect(acting("editor", keep(wrong)), JSON.stringify(wrong)).toContain(
      "does not fit",
    );
  }
  expect(
    acting(
      "editor",
      `SELECT app.keep_base_results('${table}', ${revision}, ${quoted([{ id, values: { [number]: 1 }, errors: null }])});`,
    ),
  ).toContain("does not fit");
  expect(acting("editor", keep(42, revision - 1)).trim()).toBe("0");
  for (const statement of [
    `SELECT app.hold_pending_base_entries('${table}', -1, '${randomUUID()}', 5);`,
    `SELECT app.is_base_calculated('${table}');`,
    `SELECT app.tell_base_calculation('${table}');`,
  ]) {
    expect(acting("manager", statement), statement).toContain(
      "only the worker",
    );
  }
  for (const statement of [
    `UPDATE app.base_entry SET formula_revision = 9;`,
    `SELECT app.queue_base_formulas(ARRAY['${table}']::uuid[]);`,
    `SELECT app.outdate_base_tables(ARRAY['${table}']::uuid[]);`,
  ]) {
    expect(acting("manager", statement), statement).toContain(
      "permission denied",
    );
  }
  expect(state()).toBe(before);
  // Whoever sees the base sees the right value, and an entry that waits for nothing stays as it is.
  expect((await read(goods, id!, editor)).values[twice]).toBe(42);
  expect(acting("editor", keep(42)).trim()).toBe("1");
  expect(acting("editor", keep(1)).trim()).toBe("0");
  expect(kept(goods)).toEqual([{ id, values: { [twice]: 42 }, errors: {} }]);
});

it("is part of what the API tells", async () => {
  const { goods, number } = await setup();
  const half = await calculate(goods, "Kehrwert", "1 / Zahl");
  const now = await calculate(goods, "Heute", "TODAY()");
  const path = `bases/${goods.base}/tables/${goods.table}`;
  const get = async (rest: string) => {
    const response = await fetch(new URL(`/api/v1/${path}${rest}`, baseUrl), {
      headers: { Authorization: `Bearer ${token.token}` },
    });
    return { status: response.status, body: await response.json() };
  };
  const made = await createBaseEntry(manager, goods.base, goods.table, {
    values: { [number]: 0 },
  });
  if (!("entry" in made)) throw new Error(made.status);
  await write(goods, [{ [number]: 4 }]);
  expect(await get(`/entries/${made.entry.id}`)).toMatchObject({
    status: 200,
    body: {
      formulas: {
        [half]: { status: "error", code: "division_by_zero" },
        [now]: { status: "not_calculated" },
      },
    },
  });
  const filter = encodeURIComponent(JSON.stringify({ [half]: { lt: 1 } }));
  const list = await get(
    `/entries?filter=${filter}&fields=values.${half}&sort=values.${half}`,
  );
  expect(list).toMatchObject({
    status: 200,
    body: { data: [{ values: { [half]: 0.25 }, formulas: {} }] },
  });
  expect(list.body).not.toHaveProperty("pendingEntries");
  expect(await get(`/entries?sort=values.${now}`)).toMatchObject({
    status: 400,
    body: { error: { field: "sort" } },
  });
  expect(await get("")).toMatchObject({ body: { pendingEntries: 0 } });
  admin(
    `UPDATE app.base_entry SET formula_revision = 0 WHERE table_id = '${goods.table}';`,
  );
  expect(await get("")).toMatchObject({ body: { pendingEntries: 2 } });
  expect(await get("/entries")).toMatchObject({ body: { pendingEntries: 2 } });
  expect(await get(`/entries/summary?groupBy=values.${half}`)).toMatchObject({
    body: { pendingEntries: 2 },
  });
  expect(await get(`/fields/${half}`)).toMatchObject({
    body: { formula: { kept: true } },
  });
});
