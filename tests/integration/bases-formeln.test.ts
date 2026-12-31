import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseField,
  checkBaseFormula,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseTable,
  duplicateBaseTable,
  getBase,
  getBaseField,
  listBaseEntries,
  listBaseFields,
  listFormulasUsing,
  summarizeBaseEntries,
  type BaseField,
  type FormulaText,
  type NewBaseFieldLookup,
} from "@/lib/bases";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Formulas as fields of bases: what is stored of them, who sees and changes them and how they depend
// on each other. The operations run against the runtime role through psql-db.ts, what the database
// refuses by itself with SQL, the contract over HTTP.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // of every base
  "half", // manages the orders, does not see the goods
  "editor", // edits the orders, sees the goods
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
const tokens = {
  manager: createApiTokenValue(),
  editor: createApiTokenValue(),
};
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const [manager, half, editor] = [
  actor("manager"),
  actor("half"),
  actor("editor"),
];
const sql = (text: string) => psql("postgres", text);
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

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-formulas-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Formulas 1 ${run}'), ('${ws.other}', 'Formulas 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "half", "editor", "plain"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${(["manager", "editor"] as const).map((n) => `('${ids[n]}', 'formulas ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
});

afterAll(() =>
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

type Place = { base: string; table: string };
async function newPlace(
  name: string,
  roles: Partial<Record<Name, string>>,
): Promise<Place> {
  const made = await createBase(manager, ws.own, { name });
  if (made.status !== "created") throw new Error(made.status);
  const base = made.base.id;
  for (const [n, key] of Object.entries(roles)) {
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids[n as Name]}', ${role(key)});`);
  }
  const table = await createBaseTable(manager, base, { name: `T ${name}` });
  if (table.status !== "created") throw new Error(table.status);
  return { base, table: table.table.id };
}
type Input = Parameters<typeof createBaseField>[3];
const make = ({ base, table }: Place, input: Input, who = manager) =>
  createBaseField(who, base, table, input);
async function add(place: Place, input: Input): Promise<BaseField> {
  const result = await make(place, input);
  if (result.status !== "created") throw new Error(JSON.stringify(result));
  return result.field;
}
const calculate = (place: Place, name: string, formula: string) =>
  add(place, { name, type: "formula", formula });
const read = async (place: Place, field: string, who = manager) =>
  (await getBaseField(who, place.base, place.table, field))!;
/** Based on the current version. */
const change = async (
  place: Place,
  field: string,
  rest: Omit<Parameters<typeof changeBaseField>[4], "version">,
  who = manager,
) =>
  changeBaseField(who, place.base, place.table, field, {
    version: (await read(place, field)).version,
    ...rest,
  });
const using = (place: Place, field: string, who = manager, limit = 100) =>
  listFormulasUsing(who, place.base, place.table, field, {
    limit,
    after: null,
  });
const listed = async ({ base, table }: Place) =>
  (await listBaseFields(manager, base, table, { limit: 100, after: null }))!
    .items;

const EURO = { kind: "currency", currency: "EUR" } as const;
const PLAIN = { kind: "plain" } as const;
const number = (format: typeof EURO | typeof PLAIN) => ({
  kind: "number",
  format,
});
const HIDDEN = { text: null, stored: null, result: null, kept: false };

/** An order leads to one of the goods, whose base "half" does not see. */
async function setup() {
  const goods = await newPlace("Waren", { editor: "project_viewer" });
  const orders = await newPlace("Bestellungen", {
    half: "project_manager",
    editor: "project_editor",
  });
  const price = await add(goods, {
    name: "Preis",
    type: "number",
    format: EURO,
  });
  const taxed = await calculate(goods, "Brutto", "{Preis} * 1.19");
  const link = await add(orders, {
    name: "Ware",
    type: "link",
    link: { kind: "entry", tableId: goods.table, multiple: false },
  });
  const amount = await add(orders, { name: "Menge", type: "number" });
  const total = await calculate(orders, "Summe", "{Ware.Brutto} * Menge");
  return {
    goods,
    orders,
    price: price.id,
    taxed: taxed.id,
    link: link.id,
    amount: amount.id,
    total: total.id,
  };
}

const kept = (field: string) =>
  sql(`SELECT stored FROM app.base_formula WHERE field_id = '${field}'`) ===
  "t";
const revision = ({ table }: Place) =>
  Number(
    sql(`SELECT formula_revision FROM app.base_table WHERE id = '${table}'`),
  );
const lastSeq = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
/** The fields recorded since then: base, field and version. */
const recorded = (from: number) =>
  sql(
    `SELECT COALESCE(string_agg(concat_ws(' ', project_id, object_id, version), ','), '')
       FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from} AND object_type = 'base_field'`,
  )
    .split(",")
    .filter(Boolean)
    .sort();
/** Everything that a refused call must leave as it is. */
const stateOf = (...places: Place[]) => {
  const bases = places.map(({ base }) => `'${base}'`).join();
  return sql(`SELECT (SELECT string_agg(f::text, ';' ORDER BY id) FROM app.base_field f WHERE base_id IN (${bases}))
    || (SELECT string_agg(m::text, ';' ORDER BY field_id) FROM app.base_formula m WHERE base_id IN (${bases}))
    || (SELECT string_agg(t::text, ';' ORDER BY id) FROM app.base_table t WHERE base_id IN (${bases}))
    || (SELECT string_agg(b::text, ';' ORDER BY id) FROM app.base b WHERE id IN (${bases}))`);
};

describe("a formula", () => {
  it("is stored with ids and told with names, and a new name changes nothing", async () => {
    const { goods, price, taxed } = await setup();
    const formula = {
      text: "{Preis} * 1.19",
      stored: `{#${price}} * 1.19`,
      result: number(EURO),
    };
    expect(await read(goods, taxed)).toMatchObject({
      type: "formula",
      required: false,
      defaultValue: null,
      formula,
      version: 1,
    });
    const stored = () =>
      sql(`SELECT m::text FROM app.base_formula m WHERE field_id = '${taxed}'`);
    const before = [stored(), revision(goods)];
    expect(before[0]).toContain(`{#${price}} * 1.19`);
    expect(
      await change(goods, price, { name: "Netto (ab Werk)" }),
    ).toMatchObject({ status: "changed" });
    expect([stored(), revision(goods)]).toEqual(before);
    expect(await read(goods, taxed)).toMatchObject({
      formula: { text: "{Netto (ab Werk)} * 1.19" },
      version: 1,
    });
    const fields = await listed(goods);
    expect(fields.map(({ formula: one }) => one?.result ?? null)).toEqual([
      null,
      null,
      formula.result,
    ]);
  });

  it("belongs to its type alone and is neither required nor in front", async () => {
    const { goods, price, taxed } = await setup();
    const before = stateOf(goods);
    for (const [input, status] of [
      [{ type: "formula" }, "no_formula"],
      [{ type: "text", formula: "1" }, "no_formula"],
      [{ type: "formula", formula: "1", required: true }, "computed_type"],
      [{ type: "formula", formula: "1", defaultValue: 1 }, "computed_type"],
      [{ type: "text", format: EURO }, "invalid_format"],
    ] as const) {
      expect(await make(goods, { name: "X", ...input }), status).toEqual({
        status,
      });
    }
    for (const [field, rest, status] of [
      [price, { formula: "1" }, "no_formula"],
      [price, { format: null }, "invalid_format"],
      [taxed, { required: true }, "computed_type"],
      [taxed, { after: null }, "invalid_first_field"],
    ] as const) {
      expect(await change(goods, field, rest), status).toEqual({ status });
    }
    expect(stateOf(goods)).toBe(before);
  });

  it("tells where it is wrong and keeps nothing of it", async () => {
    const { goods, orders, taxed } = await setup();
    const before = stateOf(goods, orders);
    const wrong = {
      status: "invalid_formula",
      errors: [
        {
          code: "unknown_name",
          start: 0,
          end: 5,
          message: expect.stringContaining("weder Feld noch Variable"),
          suggestion: { text: "Meintest du „Preis“?", replacement: "{Preis}" },
        },
      ],
    };
    expect(
      await make(goods, { name: "X", type: "formula", formula: "Preiß" }),
    ).toEqual(wrong);
    expect(await change(goods, taxed, { formula: "Preiß" })).toEqual(wrong);
    expect(await change(goods, taxed, { formula: "" })).toMatchObject({
      errors: [{ code: "empty" }],
    });
    expect(stateOf(goods, orders)).toBe(before);
  });

  it("keeps its values only when nothing but its entry and no time decides about them", async () => {
    const { goods, orders, total } = await setup();
    expect(kept(total)).toBe(false);
    for (const [name, text, expected] of [
      ["A", "Preis + 1", true],
      ["B", "{A} * 2", true],
      ["C", "YEAR(TODAY())", false],
      ["D", "{C} + 1", false],
    ] as const) {
      expect(kept((await calculate(goods, name, text)).id), name).toBe(
        expected,
      );
    }
    // One that is not kept takes those with it that read it.
    const [a, b] = (await listed(goods)).slice(3);
    expect(await change(goods, a!.id, { formula: "{C}" })).toMatchObject({
      status: "changed",
    });
    expect([kept(a!.id), kept(b!.id)]).toEqual([false, false]);
    expect(await change(goods, a!.id, { formula: "Preis" })).toMatchObject({
      status: "changed",
    });
    expect([kept(a!.id), kept(b!.id)]).toEqual([true, true]);
    expect(revision(orders)).toBe(0);
  });

  it("counts for its table what makes kept values outdated, which is no change of the table", async () => {
    const { goods, orders, price, taxed, total } = await setup();
    const at = () => [revision(goods), revision(orders)];
    expect(at()).toEqual([1, 0]);
    await change(goods, taxed, { formula: "Preis * 1.07" });
    expect(at()).toEqual([2, 0]);
    // The same again, and what is never kept.
    await change(goods, taxed, { formula: "{Preis} * 1.07" });
    await change(orders, total, { formula: "Menge * {Ware.Brutto}" });
    await calculate(goods, "Heute", "TODAY()");
    expect(at()).toEqual([2, 0]);
    // Another format changes no number, but the texts that are made of one.
    await change(goods, price, { format: PLAIN });
    expect(at()).toEqual([2, 0]);
    await calculate(goods, "Etikett", '{Brutto} & ""');
    expect(at()).toEqual([3, 0]);
    await change(goods, price, { format: EURO });
    expect(at()).toEqual([4, 0]);
    await change(goods, taxed, { format: { kind: "percent" } });
    expect(at()).toEqual([5, 0]);
    // Which it no longer reaches there.
    await change(goods, price, { format: PLAIN });
    expect(at()).toEqual([5, 0]);
    expect(
      sql(`SELECT version FROM app.base_table WHERE id = '${goods.table}'`),
    ).toBe("1");
  });
});

describe("the format of a formula", () => {
  it("takes the place of the calculated one, for what reads the field as well", async () => {
    const { goods, orders, taxed, total } = await setup();
    const euro = (await read(goods, taxed)).formula;
    expect(await read(goods, taxed)).toMatchObject({ format: null });
    expect(await change(goods, taxed, { format: PLAIN })).toMatchObject({
      status: "changed",
      field: { format: PLAIN, formula: euro, version: 2 },
    });
    expect(await read(orders, total)).toMatchObject({
      format: null,
      formula: { result: number(PLAIN) },
      version: 2,
    });
    expect(await change(goods, taxed, { format: null })).toMatchObject({
      status: "changed",
      field: { format: null, version: 3 },
    });
    expect((await read(orders, total)).formula!.result).toEqual(number(EURO));
    expect(
      await make(goods, {
        name: "X",
        type: "formula",
        formula: "LIST(1, 2)",
        format: EURO,
      }),
    ).toMatchObject({ status: "created", field: { format: EURO } });
  });

  it("is for numbers alone and leaves together with them", async () => {
    const { goods, orders, total } = await setup();
    const text = '"a"';
    const unfit = { status: "unfit_format" };
    expect(
      await make(goods, {
        name: "X",
        type: "formula",
        formula: text,
        format: EURO,
      }),
    ).toEqual(unfit);
    await change(orders, total, { format: EURO });
    const before = stateOf(goods, orders);
    expect(await change(orders, total, { formula: text })).toEqual(unfit);
    expect(
      await checkBaseFormula(manager, orders.base, orders.table, {
        formula: text,
        fieldId: total,
      }),
    ).toMatchObject({ errors: [{ code: "unfit_format", start: 0, end: 3 }] });
    expect(stateOf(goods, orders)).toBe(before);
    expect(
      await change(orders, total, { formula: text, format: null }),
    ).toMatchObject({
      status: "changed",
      field: { format: null, formula: { result: { kind: "text" } } },
    });
    expect(await change(orders, total, { format: EURO })).toEqual(unfit);
  });

  it("is hidden with its formula, and only taken away without knowing it", async () => {
    const { orders, total } = await setup();
    await change(orders, total, { format: PLAIN });
    expect(await read(orders, total, half)).toMatchObject({
      format: null,
      formula: HIDDEN,
    });
    expect(await change(orders, total, { format: EURO }, half)).toEqual({
      status: "unfit_format",
    });
    expect(await change(orders, total, { format: null }, half)).toMatchObject({
      status: "changed",
    });
  });
});

it("does not mind how an id is written", async () => {
  const { goods, taxed } = await setup();
  const base = goods.base.toUpperCase();
  const table = goods.table.toUpperCase();
  const made = await make(
    { base, table },
    { name: "X", type: "formula", formula: "{Brutto} * 2" },
  );
  expect(made).toMatchObject({
    status: "created",
    field: { formula: { text: "{Brutto} * 2", result: number(EURO) } },
  });
  expect(
    await getBaseField(manager, base, table, taxed.toUpperCase()),
  ).toMatchObject({ formula: { text: "{Preis} * 1.19" } });
});

it("takes a formula as it is stored, with the same checks", async () => {
  const { goods, orders, price, taxed, link, amount, total } = await setup();
  const { stored } = (await read(orders, total)).formula!;
  expect(stored).toBe(`{#${link}}.{#${taxed}} * {#${amount}}`);
  const doubled = { stored: `${stored} * 2` };
  expect(await change(orders, total, { formula: doubled })).toMatchObject({
    status: "changed",
    field: { formula: { ...doubled, text: "{Ware.Brutto} * {Menge} * 2" } },
  });
  const before = stateOf(goods, orders);
  const invalid = (formula: string, who = manager) =>
    change(orders, total, { formula: { stored: formula } }, who);
  for (const [formula, code] of [
    ["", "empty"],
    ["Menge", "unknown_name"],
    [`{#${total}}`, "circular_field"],
    [`{#${price}}`, "deleted_field"],
    [`{#${randomUUID()}}`, "deleted_field"],
  ]) {
    expect(await invalid(formula!), formula).toMatchObject({
      status: "invalid_formula",
      errors: [{ code }],
    });
  }
  // What the account does not see is the same as what does not exist, by its id as well.
  for (const id of [price, taxed, randomUUID()]) {
    const start = link.length + 4;
    const error = {
      code: "unknown_field",
      message: expect.stringContaining("keinen Zugriff"),
    };
    expect(await invalid(`{#${link}}.{#${id}}`, half)).toMatchObject({
      errors: [{ ...error, start }],
    });
    expect(
      await change(orders, total, { formula: `{#${link}.#${id}}` }, half),
    ).toMatchObject({ errors: [error] });
  }
  expect(stateOf(goods, orders)).toBe(before);
});

describe("formulas that read each other", () => {
  it("never in a circle or too many in a row", async () => {
    const { goods, orders, taxed, total } = await setup();
    const text = await calculate(orders, "Text", '{Summe} & " €"');
    const before = stateOf(goods, orders);
    expect(await change(orders, total, { formula: "{Text}" })).toEqual({
      status: "invalid_formula",
      errors: [
        {
          code: "circular_field",
          start: 0,
          end: 6,
          message:
            "Diese Felder brauchen einander im Kreis: „Summe“, „Text“, „Summe“",
        },
      ],
    });
    expect(await change(goods, taxed, { formula: "{Brutto}" })).toMatchObject({
      errors: [{ code: "circular_field" }],
    });
    expect(stateOf(goods, orders)).toBe(before);
    expect(await read(orders, text.id)).toMatchObject({ version: 1 });

    let last = "Preis";
    for (let n = 1; n < 50; n++) {
      last = (await calculate(goods, `K${n}`, `{${last}} + 1`)).name;
    }
    await calculate(goods, "K50", `{${last}} + 1`);
    expect(
      await make(goods, { name: "X", type: "formula", formula: "{K50} + 1" }),
    ).toMatchObject({
      status: "invalid_formula",
      errors: [
        {
          code: "chain_too_long",
          message: expect.stringContaining("„K50“, „K49“"),
        },
      ],
    });
  });

  it("over a link only what is kept, by a lookup as well", async () => {
    const { goods, orders, taxed, link } = await setup();
    const today = await calculate(goods, "Heute", "TODAY()");
    const list = await calculate(goods, "Liste", "LIST(Preis, 1)");
    expect(
      await make(orders, {
        name: "X",
        type: "formula",
        formula: "{Ware.Heute}",
      }),
    ).toMatchObject({
      errors: [{ code: "unstored_formula", start: 0, end: 12 }],
    });
    const lookup = async (
      aggregation: Exclude<NewBaseFieldLookup["aggregation"], "count">,
      fieldId: string,
    ) =>
      (
        await make(orders, {
          name: "L",
          type: "lookup",
          lookup: { linkFieldId: link, aggregation, fieldId },
        })
      ).status;
    expect(await lookup("max", today.id)).toBe("unstored_formula");
    expect(await lookup("max", list.id)).toBe("unfit_aggregation");
    expect(await lookup("list", list.id)).toBe("created");
    expect(await lookup("sum", taxed)).toBe("created");
    const read = await calculate(orders, "Aus L", "SUM({Ware.Liste}) + 1");
    expect(kept(read.id)).toBe(false);
  });

  it("follow a new type, over bases too, and keep a change away that they cannot take", async () => {
    const { goods, orders, price, taxed, link, total } = await setup();
    await add(orders, {
      name: "Höchster",
      type: "lookup",
      lookup: { linkFieldId: link, aggregation: "max", fieldId: taxed },
    });
    const from = lastSeq();
    expect(
      await change(goods, price, { format: PLAIN, name: "Netto" }),
    ).toMatchObject({ status: "changed", field: { version: 2 } });
    expect((await read(goods, taxed)).formula!.result).toEqual(number(PLAIN));
    expect((await read(orders, total)).formula!.result).toEqual(number(PLAIN));
    expect(recorded(from)).toEqual(
      [
        `${goods.base} ${price} 2`,
        `${goods.base} ${taxed} 2`,
        `${orders.base} ${total} 2`,
      ].sort(),
    );

    const before = stateOf(goods, orders);
    const named = (...fields: string[]) => ({
      status: "formula_in_use",
      fields: fields.map((name) =>
        expect.objectContaining({
          name,
          tableId: orders.table,
          tableName: "T Bestellungen",
          baseId: orders.base,
          baseName: "Bestellungen",
        }),
      ),
      hidden: 0,
    });
    for (const formula of ['Netto & ""', "YEAR(TODAY())"]) {
      expect(await change(goods, taxed, { formula }), formula).toEqual(
        named("Summe", "Höchster"),
      );
    }
    expect(await change(orders, link, { link: { multiple: true } })).toEqual(
      named("Summe"),
    );
    expect(stateOf(goods, orders)).toBe(before);

    // Who does not see the orders learns only how many there are.
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${goods.base}', '${ws.own}', 'base', '${ids.plain}', ${role("project_manager")});`);
    expect(
      await change(goods, taxed, { formula: '""' }, actor("plain")),
    ).toEqual({ status: "formula_in_use", fields: [], hidden: 2 });
    expect(await using(goods, taxed, actor("plain"))).toEqual({
      items: [],
      hidden: 1,
      next: null,
    });
  });
});

describe("who may do what", () => {
  it("tells of a formula over a hidden base only that there is one", async () => {
    const { orders, link, total } = await setup();
    const text = await calculate(orders, "Text", '{Summe} & " €"');
    for (const field of [total, text.id]) {
      expect(await read(orders, field, half)).toMatchObject({
        type: "formula",
        formula: HIDDEN,
      });
      expect((await read(orders, field, editor)).formula).toEqual(
        (await read(orders, field)).formula,
      );
    }
    for (const table of ["base_formula", "base_formula_use"]) {
      const rows = (n: Name) =>
        acting(
          n,
          `SELECT count(*) FROM app.${table} WHERE field_id = '${total}';`,
        ).trim();
      expect(Number(rows("editor")), table).toBeGreaterThan(0);
      for (const n of ["half", "plain", "stranger", "outsider"] as const) {
        expect(rows(n), `${n} ${table}`).toBe("0");
      }
    }
    expect(await using(orders, link, half)).toEqual({
      items: [],
      hidden: 1,
      next: null,
    });

    // It can be used, takes its type from what it really is and is hidden as well.
    const more = await make(
      orders,
      { name: "Mehr", type: "formula", formula: "{Summe} * 2" },
      half,
    );
    expect(more).toMatchObject({
      status: "created",
      field: { formula: HIDDEN },
    });
    if (more.status !== "created") return;
    expect((await read(orders, more.field.id)).formula).toMatchObject({
      text: "{Summe} * 2",
      result: number(EURO),
    });
    for (const formula of ["{Text} * 2", "{Ware.Brutto}"]) {
      const result = await make(
        orders,
        { name: "X", type: "formula", formula },
        half,
      );
      expect(result, formula).toMatchObject({
        status: "invalid_formula",
        errors: [{ message: expect.stringContaining("keinen Zugriff") }],
      });
    }
    // How many a link takes is theirs to change as well, which gives nothing away.
    const several = () =>
      change(orders, link, { link: { multiple: true } }, half);
    expect(await several()).toEqual({
      status: "formula_in_use",
      fields: [],
      hidden: 1,
    });
    await change(orders, total, { formula: "SUM({Ware.Brutto})" });
    expect(await several()).toMatchObject({ status: "changed" });
    expect((await read(orders, total, half)).formula).toEqual(HIDDEN);
    expect((await read(orders, total)).formula).toMatchObject({
      text: "SUM({Ware.Brutto})",
      result: number(EURO),
    });
    // Only as a whole, the name stays theirs to change.
    expect(await change(orders, text.id, { name: "T" }, half)).toMatchObject({
      status: "changed",
      field: { name: "T", formula: HIDDEN },
    });
    expect(
      await change(orders, text.id, { formula: "Menge" }, half),
    ).toMatchObject({
      status: "changed",
      field: { formula: { text: "{Menge}", result: number(PLAIN) } },
    });
  });

  it("lets only managers write and check, and nobody else know of anything", async () => {
    const { goods, orders, amount, total } = await setup();
    const before = stateOf(goods, orders);
    const zone = { version: 1, timeZone: "UTC" };
    for (const [n, status] of [
      ["editor", "forbidden"],
      ["plain", "not_found"],
      ["stranger", "not_found"],
      ["outsider", "not_found"],
    ] as const) {
      const who = actor(n);
      const formula = "Menge";
      expect(
        await make(orders, { name: "X", type: "formula", formula }, who),
        n,
      ).toEqual({ status });
      expect(await change(orders, total, { formula }, who), n).toEqual({
        status,
      });
      expect(
        await checkBaseFormula(who, orders.base, orders.table, {
          formula,
        }),
        n,
      ).toEqual({ status });
      expect(await changeBase(who, orders.base, zone), n).toEqual({ status });
      const uses = await using(orders, amount, who);
      if (n === "editor") expect(uses?.items).toHaveLength(1);
      else {
        expect(uses, n).toBeNull();
        expect(
          await getBaseField(who, orders.base, orders.table, total),
          n,
        ).toBeNull();
      }
    }
    expect(stateOf(goods, orders)).toBe(before);
  });

  it("is refused by the database as well", async () => {
    const { goods, orders, price, taxed, amount, total } = await setup();
    const before = stateOf(goods, orders);
    const definition = {
      version: 1,
      source: "1",
      result: null,
      stored: true,
      bases: [],
      uses: [],
    };
    const set = (place: Place, id: string) =>
      `SELECT * FROM app.set_base_formulas('${place.table}', ${quoted([{ id, ...definition }])});`;
    for (const n of names.filter((n) => n !== "manager" && n !== "half")) {
      expect(acting(n, set(orders, total)), n).toContain("may not manage");
      expect(
        acting(
          n,
          `SELECT count(*) FROM app.all_base_formula_fields('${orders.table}', NULL);`,
        ).trim(),
        n,
      ).toBe("0");
      expect(
        acting(
          n,
          `SELECT app.outdate_base_formulas(ARRAY['${goods.table}']::uuid[]);`,
        ),
        n,
      ).not.toContain("ERROR");
    }
    for (const n of ["plain", "stranger", "outsider"] as const) {
      expect(
        acting(
          n,
          `SELECT (SELECT count(*) FROM app.base_formula_fields(ARRAY['${orders.table}']::uuid[])),
                  app.count_hidden_base_formulas('${amount}');`,
        ).trim(),
        n,
      ).toBe("0|0");
    }
    expect(acting("half", set(goods, taxed))).toContain("may not manage");
    // Not one of the table, nor one that depends on it.
    for (const id of [price, taxed]) {
      expect(acting("half", set(orders, id))).toContain("depends on the table");
    }
    for (const statement of [
      `INSERT INTO app.base_formula_use VALUES ('${total}', '${price}');`,
      `UPDATE app.base_formula SET stored = true;`,
      `DELETE FROM app.base_formula;`,
      `UPDATE app.base_table SET formula_revision = 9;`,
      `UPDATE app.base_field SET version = 9;`,
      `SELECT app.base_formula_dependents('{}');`,
    ]) {
      expect(acting("manager", statement), statement).toContain(
        "permission denied",
      );
    }
    const value = [{ id: randomUUID(), values: { [taxed]: 1 } }];
    expect(
      acting(
        "manager",
        `SELECT app.create_base_entries('${goods.table}', ${quoted(value)});`,
      ),
    ).toContain("does not fit");
    expect(stateOf(goods, orders)).toBe(before);
  });
});

it("tells which formulas use a field, page by page", async () => {
  const { goods, orders, price, taxed, link, total } = await setup();
  const more = await calculate(goods, "Mehr", "Preis + {Brutto}");
  const idsOf = async (place: Place, field: string) =>
    (await using(place, field))!.items.map(({ id }) => id);
  expect(await idsOf(goods, price)).toEqual([taxed, more.id].sort());
  expect(await idsOf(goods, taxed)).toEqual([more.id, total].sort());
  expect(await idsOf(orders, link)).toEqual([total]);
  expect(await idsOf(orders, total)).toEqual([]);
  const first = (await using(goods, price, manager, 1))!;
  expect(first.next).toEqual({ id: first.items[0]!.id });
  const second = await listFormulasUsing(
    manager,
    goods.base,
    goods.table,
    price,
    { limit: 1, after: first.next },
  );
  expect(second).toMatchObject({
    items: [{ id: [taxed, more.id].sort()[1], tableName: "T Waren" }],
    next: null,
  });
});

it("checks a formula like saving it, and saves nothing", async () => {
  const { goods, orders, taxed } = await setup();
  const before = stateOf(goods, orders);
  const check = (
    place: Place,
    formula: FormulaText,
    fieldId?: string,
    who = manager,
  ) => checkBaseFormula(who, place.base, place.table, { formula, fieldId });
  const right = {
    status: "checked",
    errors: [],
    inUse: null,
    preview: null,
  };
  expect(await check(orders, "{Ware.Preis} / 2")).toEqual({
    ...right,
    result: number(EURO),
  });
  expect(await check(orders, "{Summe}", undefined, half)).toEqual({
    ...right,
    result: null,
  });
  expect(await check(orders, "{Ware.Preis")).toMatchObject({
    errors: [{ code: "syntax" }],
    result: null,
  });
  expect(await check(goods, '"x"', taxed)).toMatchObject({
    errors: [],
    inUse: { fields: [{ name: "Summe" }], hidden: 0 },
  });
  expect(await check(goods, "{Brutto}", taxed)).toMatchObject({
    errors: [{ code: "circular_field" }],
  });
  for (const id of [randomUUID(), "x", (await listed(goods))[0]!.id]) {
    expect(await check(goods, "1", id)).toEqual({ status: "not_found" });
  }
  expect(stateOf(goods, orders)).toBe(before);
});

it("reads the copies in a copy of the table", async () => {
  const { goods, orders, price, link } = await setup();
  const parts = await add(goods, {
    name: "Teile",
    type: "link",
    link: { kind: "entry", tableId: goods.table, multiple: true },
  });
  const back = await add(goods, {
    name: "In",
    type: "link",
    link: {
      kind: "entry",
      tableId: orders.table,
      multiple: true,
      otherSide: { name: "Waren", multiple: true },
    },
  });
  await calculate(goods, "Mit Teilen", "Preis + SUM({Teile.Preis})");
  await calculate(goods, "Anteil", "Preis / SUM({In.Waren.Preis})");
  const copy = await duplicateBaseTable(manager, goods.base, goods.table, {
    name: "Kopie",
  });
  if (copy.status !== "created") throw new Error(copy.status);
  const place = { base: goods.base, table: copy.table.id };
  const fields = await listed(place);
  const texts = (all: BaseField[]) =>
    all.flatMap(({ formula }) =>
      formula ? [formula.text, formula.result] : [],
    );
  expect(texts(fields)).toEqual(texts(await listed(goods)));
  const id = (name: string) => fields.find((one) => one.name === name)!.id;
  const source = (name: string) =>
    sql(`SELECT source FROM app.base_formula WHERE field_id = '${id(name)}'`);
  expect(source("Brutto")).toBe(`{#${id("Preis")}} * 1.19`);
  expect(source("Mit Teilen")).toBe(
    `{#${id("Preis")}} + SUM({#${id("Teile")}}.{#${id("Preis")}})`,
  );
  // From the orders back it is the table that was copied.
  expect(source("Anteil")).toBe(
    `{#${id("Preis")}} / SUM({#${id("In")}}.{#${back.link!.target!.fieldId}}.{#${price}})`,
  );
  expect(id("Teile")).not.toBe(parts.id);

  // What the account does not see all of is left out, with what reads it.
  await calculate(orders, "Text", '{Summe} & " €"');
  const other = await duplicateBaseTable(half, orders.base, orders.table, {
    name: "Kopie",
  });
  if (other.status !== "created") throw new Error(other.status);
  const names = (
    await listed({ base: orders.base, table: other.table.id })
  ).map(({ name }) => name);
  expect(names).toEqual(["Name", "Menge"]);
  expect((await read(orders, link)).name).toBe("Ware");
});

it("has the values of a base read in its own time zone", async () => {
  const { goods, orders } = await setup();
  expect(await getBase(editor, goods.base)).toMatchObject({
    timeZone: "Europe/Berlin",
    version: 1,
  });
  const set = (version: number, timeZone: string) =>
    changeBase(manager, goods.base, { version, timeZone });
  for (const wrong of ["", "Mars/Base", "berlin'; --"]) {
    expect(await set(1, wrong), wrong).toEqual({ status: "invalid_time_zone" });
  }
  expect(await set(1, "America/New_York")).toMatchObject({
    status: "changed",
    base: { timeZone: "America/New_York", version: 2 },
  });
  expect(revision(goods)).toBe(2);
  expect(await set(2, "America/New_York")).toMatchObject({
    base: { version: 2 },
  });
  expect(revision(goods)).toBe(2);
  expect(revision(orders)).toBe(0);
});

it("does not stand in the way of reading and writing entries", async () => {
  const { goods, orders, price, taxed, link } = await setup();
  const lookup = await add(orders, {
    name: "L",
    type: "lookup",
    lookup: { linkFieldId: link, aggregation: "max", fieldId: taxed },
  });
  const entry = ({ base, table }: Place, values: Record<string, unknown>) =>
    createBaseEntry(manager, base, table, { values });
  expect(await entry(goods, { [taxed]: 1 })).toMatchObject({
    status: "invalid_value",
    fieldId: taxed,
  });
  const ware = await entry(goods, { [price]: 10 });
  if (!("entry" in ware)) throw new Error(ware.status);
  expect(await entry(orders, { [link]: [ware.entry.id] })).toHaveProperty(
    "entry",
  );
  for (const [place, fieldId] of [
    [goods, taxed],
    [orders, lookup.id],
  ] as const) {
    expect(
      await listBaseEntries(manager, place.base, place.table, {
        limit: 10,
        after: null,
        filter: [{ fieldId, comparison: "ne", values: [randomUUID()] }],
      }),
    ).toMatchObject({ status: "invalid" });
    expect(
      await listBaseEntries(manager, place.base, place.table, {
        limit: 10,
        after: null,
        sort: [{ fieldId, descending: true }],
      }),
    ).toMatchObject({ status: "ok", items: [{}] });
    expect(
      await summarizeBaseEntries(manager, place.base, place.table, {
        fieldIds: [fieldId],
        groupBy: { fieldId },
      }),
    ).toMatchObject({ status: "ok", count: 1 });
  }
});

describe("over the API", () => {
  const send = async (
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: object,
    token = tokens.manager,
  ) => {
    const response = await fetch(new URL(`/api/v1/bases/${path}`, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${token.token}`,
        ...(method !== "GET" && { "Content-Type": "application/json" }),
        ...(method !== "GET" &&
          !path.endsWith("/formula-check") && {
            "Idempotency-Key": randomUUID(),
          }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  it("creates, checks, reads and changes a formula and tells what uses a field", async () => {
    const { goods, orders, price, taxed, total } = await setup();
    const path = `${goods.base}/tables/${goods.table}`;
    const made = await send("POST", `${path}/fields`, {
      name: "Rabatt",
      type: "formula",
      formula: "Preis * 0.9",
    });
    expect(made).toMatchObject({
      status: 201,
      body: {
        type: "formula",
        formula: { text: "{Preis} * 0.9", result: number(EURO) },
      },
    });
    const checked = await send("POST", `${path}/formula-check`, {
      formula: "Preis +",
    });
    expect(checked).toMatchObject({
      status: 200,
      body: { valid: false, errors: [{ start: 6, end: 7 }], result: null },
    });
    expect(
      await send("POST", `${path}/formula-check`, {
        formula: "TODAY()",
        fieldId: taxed,
      }),
    ).toMatchObject({
      status: 200,
      body: { valid: false, errors: [], inUse: { fields: [{ id: total }] } },
    });
    expect(
      await send(
        "POST",
        `${path}/formula-check`,
        { formula: "1" },
        tokens.editor,
      ),
    ).toMatchObject({ status: 403 });

    const field = `${path}/fields/${taxed}`;
    expect(
      await send("PATCH", field, { version: 1, formula: "Preis +" }),
    ).toMatchObject({
      status: 400,
      body: {
        error: {
          code: "invalid_formula",
          field: "formula",
          formulaErrors: checked.body.errors,
        },
      },
    });
    expect(
      await send("PATCH", field, { version: 1, formula: "TODAY()" }),
    ).toMatchObject({
      status: 409,
      body: {
        error: {
          code: "formula_in_use",
          message: expect.stringContaining(
            '"Summe" in the table "T Bestellungen" of the base "Bestellungen"',
          ),
        },
      },
    });
    expect(
      await send("PATCH", field, { version: 1, formula: "Preis * 1.07" }),
    ).toMatchObject({
      status: 200,
      body: { formula: { text: "{Preis} * 1.07" }, version: 2 },
    });
    expect(
      await send("PATCH", field, {
        version: 2,
        formula: { stored: `{#${price}} & ""` },
        format: EURO,
      }),
    ).toMatchObject({ status: 400, body: { error: { code: "unfit_format" } } });
    expect(
      await send("PATCH", field, {
        version: 2,
        formula: { stored: `{#${price}} * 2` },
        format: PLAIN,
      }),
    ).toMatchObject({
      status: 200,
      body: { formula: { text: "{Preis} * 2" }, format: PLAIN, version: 3 },
    });
    expect(
      await send("GET", `${path}/fields/${price}/formulas?limit=1`),
    ).toMatchObject({
      status: 200,
      body: { data: [{}], hidden: 0, nextCursor: expect.any(String) },
    });
    expect(
      await send(
        "GET",
        `${orders.base}/tables/${orders.table}/fields/${total}`,
        undefined,
        tokens.editor,
      ),
    ).toMatchObject({
      status: 200,
      body: { formula: { text: "{Ware.Brutto} * {Menge}" } },
    });
  });

  it("tells and changes the time zone of a base", async () => {
    const { goods } = await setup();
    expect(
      await send("PATCH", goods.base, { version: 1, timeZone: "Nowhere" }),
    ).toMatchObject({ status: 400, body: { error: { field: "timeZone" } } });
    expect(
      await send("PATCH", goods.base, { version: 1, timeZone: "UTC" }),
    ).toMatchObject({ status: 200, body: { timeZone: "UTC", version: 2 } });
    expect(
      await send(
        "PATCH",
        goods.base,
        { version: 2, timeZone: "UTC" },
        tokens.editor,
      ),
    ).toMatchObject({ status: 403 });
  });
});
