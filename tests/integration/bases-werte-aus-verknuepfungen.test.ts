import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseEntry,
  changeBaseField,
  createBase,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  duplicateBaseTable,
  getBaseEntry,
  listBaseEntries,
  listBaseFields,
  readBaseEntries,
  summarizeBaseEntries,
  writeBaseEntries,
  type BaseCondition,
  type BaseFilter,
  type LookupAggregation,
} from "@/lib/bases";
import type { BaseFieldType } from "@/lib/fields/value";
import { toLocalTime } from "@/lib/tasks/local-time";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psqlSession } from "./stack";

// Values that are read through links, and lists and summaries by links. Like
// bases-verknuepfungen.test.ts the operations run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // of every base
  "editor", // edits in the first base, sees the second one
  "half", // manages the first base, does not see the second one
  "reader", // sees both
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
  half: createApiTokenValue(),
};
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const [manager, editor, half, reader] = [
  actor("manager"),
  actor("editor"),
  actor("half"),
  actor("reader"),
];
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

/** What an operation did, or an error with its refusal. */
function done<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as Extract<T, { status: S }>;
}

type Place = { base: string; table: string; name: string };

const placeMember = (
  place: string,
  kind: "base" | "project",
  n: Name,
  key: string,
) =>
  `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place}', '${ws.own}', '${kind}', '${ids[n]}', ${role(key)});`;
/** A base of the manager with one table. name is its first field. */
async function newPlace(
  roles: Partial<Record<Name, string>> = {},
): Promise<Place> {
  const made = await createBase(manager, ws.own, { name: `B ${randomUUID()}` });
  const base = done(made, "created").base.id;
  for (const [n, key] of Object.entries(roles)) {
    admin(placeMember(base, "base", n as Name, key));
  }
  const table = await createBaseTable(manager, base, { name: "T" });
  const { id } = done(table, "created").table;
  return {
    base,
    table: id,
    name: (await fieldsOf({ base, table: id }))[0]!.id,
  };
}
const fieldsOf = async (
  { base, table }: Pick<Place, "base" | "table">,
  who = manager,
) =>
  (await listBaseFields(who, base, table, { limit: 100, after: null }))!.items;
type NewField = Partial<Parameters<typeof createBaseField>[3]>;
const create = (
  { base, table }: Place,
  input: NewField & { type: BaseFieldType },
  who = manager,
) => createBaseField(who, base, table, { name: input.type, ...input });
const addField = async (...args: Parameters<typeof create>) =>
  done(await create(...args), "created").field;
const reading = (
  linkFieldId: string,
  aggregation: LookupAggregation,
  fieldId?: string,
) =>
  ({
    type: "lookup",
    lookup: { linkFieldId, aggregation, ...(fieldId && { fieldId }) },
  }) as NewField & { type: "lookup" };
const addLookup = async (
  place: Place,
  ...what: Parameters<typeof reading>
): Promise<string> => (await addField(place, reading(...what))).id;
const addOption = async ({ base, table }: Place, field: string, name: string) =>
  done(
    await createBaseFieldOption(manager, base, table, field, {
      name,
      color: "gray",
    }),
    "created",
  ).option.id;
async function addAll({ base, table }: Place, ...all: object[]) {
  const written = await writeBaseEntries(
    manager,
    base,
    table,
    all.map((values) => ({ values: { ...values } })),
  );
  return done(written, "written").results.map((result) => {
    if (!("id" in result)) throw new Error(JSON.stringify(result));
    return result.id;
  });
}
const read = async ({ base, table }: Place, entry: string, who = manager) =>
  (await getBaseEntry(who, base, table, entry))!;
async function set(place: Place, entry: string, values: object) {
  const { version } = await read(place, entry);
  const { base, table } = place;
  done(
    await changeBaseEntry(manager, base, table, entry, {
      version,
      values: { ...values },
    }),
    "changed",
  );
}

type Query = Partial<Parameters<typeof listBaseEntries>[3]>;
const ask = ({ base, table }: Place, query: Query = {}, who = manager) =>
  listBaseEntries(who, base, table, { limit: 100, after: null, ...query });
const list = async (...args: Parameters<typeof ask>) =>
  done(await ask(...args), "ok");
type SummaryQuery = Parameters<typeof summarizeBaseEntries>[3];
const askSummary = (
  { base, table }: Place,
  query: SummaryQuery = {},
  who = manager,
) => summarizeBaseEntries(who, base, table, query);
const summarize = async (...args: Parameters<typeof askSummary>) =>
  done(await askSummary(...args), "ok");
const when = (
  fieldId: string,
  comparison: BaseCondition["comparison"],
  ...values: unknown[]
): BaseCondition => ({ fieldId, comparison, values });
const by = (fieldId: string, descending = false) => ({ fieldId, descending });
/** The names of the entries that match, in one word. The count has to say the same. */
async function matching(
  place: Place,
  filter: BaseCondition[] | BaseFilter,
  who = manager,
) {
  const { items } = await list(place, { filter }, who);
  expect((await summarize(place, { filter }, who)).count).toBe(items.length);
  return items.map(({ name }) => name).join("");
}
/** The names of all entries in this order, the same in one page and in many. */
async function sorted(place: Place, sort: Query["sort"], who = manager) {
  const whole = (await list(place, { sort }, who)).items.map(({ id }) => id);
  const paged: string[] = [];
  let after: Query["after"] = null;
  do {
    const page: Awaited<ReturnType<typeof list>> = await list(
      place,
      { sort, limit: 2, after },
      who,
    );
    paged.push(...page.items.map(({ id }) => id));
    after = page.next;
  } while (after);
  expect(paged).toEqual(whole);
  const { items } = await list(place, { sort }, who);
  return items.map(({ name }) => name).join("");
}

/** Orders link to customers, with a field for the other side. */
let source: Place;
let target: Place;
let amount: string;
let link: string;
let back: string;
const TYPES = [
  "number",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "person",
  "long_text",
  "url",
  "created_at",
  "updated_by",
] as const;
type Type = (typeof TYPES)[number];
/** The fields of the target, and the lists of their values at the source. */
const field = {} as Record<Type, string>;
const listOf = {} as Record<Type | "name", string>;
let red: string, blue: string, k1: string, k2: string, k3: string;
const lookup = {} as Record<
  "count" | "sum" | "average" | "min" | "max" | "first" | "last" | "made",
  string
>;
const behind = {} as Record<"count" | "sum" | "names", string>;
let x: string, y: string, z: string, empty: string;
let a: string, b: string, c: string, d: string;

beforeAll(async () => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-lookups-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Lookups 1 ${run}'), ('${ws.other}', 'Lookups 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "editor", "half", "reader", "plain"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${(["manager", "half"] as const).map((n) => `('${ids[n]}', 'lookups ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);

  source = await newPlace({
    editor: "project_editor",
    half: "project_manager",
    reader: "project_viewer",
  });
  target = await newPlace({
    editor: "project_viewer",
    reader: "project_viewer",
  });
  for (const type of TYPES) field[type] = (await addField(target, { type })).id;
  red = await addOption(target, field.single_select, "Rot");
  blue = await addOption(target, field.single_select, "Blau");
  k1 = await addOption(target, field.multi_select, "K1");
  k2 = await addOption(target, field.multi_select, "K2");
  k3 = await addOption(target, field.multi_select, "K3");
  amount = (await addField(source, { type: "number" })).id;
  const made = await addField(source, {
    type: "link",
    link: {
      kind: "entry",
      tableId: target.table,
      multiple: true,
      otherSide: { name: "R", multiple: true },
    },
  });
  link = made.id;
  back = made.link!.target!.fieldId!;
  [x, y, z, empty] = (await addAll(
    target,
    {
      [target.name]: "Zeta",
      [field.number]: 10,
      [field.date]: "2027-03-01",
      [field.checkbox]: true,
      [field.single_select]: red,
      [field.multi_select]: [k1, k2],
      [field.person]: ids.reader,
      [field.long_text]: "Lang",
      [field.url]: "https://example.com/",
    },
    {
      [target.name]: "Alpha",
      [field.number]: 0.5,
      [field.date]: "2027-01-01",
      [field.checkbox]: false,
      [field.single_select]: blue,
      [field.multi_select]: [k2],
    },
    { [target.name]: "Mitte", [field.number]: -3 },
    {},
  )) as [string, string, string, string];
  [a, b, c, d] = (await addAll(
    source,
    { [source.name]: "A", [amount]: 1, [link]: [x, y] },
    { [source.name]: "B", [amount]: 2, [link]: [y, z, empty] },
    { [source.name]: "C", [amount]: 4, [link]: [empty] },
    { [source.name]: "D", [amount]: 8 },
    { [source.name]: "E", [amount]: 16, [link]: [x] },
  )) as [string, string, string, string];
  lookup.count = await addLookup(source, link, "count");
  for (const how of ["sum", "average", "min", "max"] as const) {
    lookup[how] = await addLookup(source, link, how, field.number);
  }
  lookup.first = await addLookup(source, link, "min", field.date);
  lookup.last = await addLookup(source, link, "max", field.date);
  lookup.made = await addLookup(source, link, "max", field.created_at);
  for (const type of TYPES) {
    listOf[type] = await addLookup(source, link, "list", field[type]);
  }
  listOf.name = await addLookup(source, link, "list", target.name);
  behind.count = await addLookup(target, back, "count");
  behind.sum = await addLookup(target, back, "sum", amount);
  behind.names = await addLookup(target, back, "list", source.name);
});

afterAll(() =>
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN ('${ids.manager}', '${ids.half}'));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

describe("a lookup", () => {
  it("counts, sums, averages and finds the smallest and largest value", async () => {
    const of = async (entry: string) => {
      const { values, lookups } = await read(source, entry);
      expect(lookups).toEqual({});
      return (
        ["count", "sum", "average", "min", "max", "first", "last"] as const
      ).map((how) => values[lookup[how]] ?? null);
    };
    expect(await of(a)).toEqual([
      2,
      10.5,
      5.25,
      0.5,
      10,
      "2027-01-01",
      "2027-03-01",
    ]);
    expect(await of(b)).toEqual([
      3,
      -2.5,
      -1.25,
      -3,
      0.5,
      "2027-01-01",
      "2027-01-01",
    ]);
    // Empty values are none, and without any there is nothing, which differs from 0.
    const nothing = [null, null, null, null, null, null];
    expect(await of(c)).toEqual([1, ...nothing]);
    expect(await of(d)).toEqual([0, ...nothing]);
    expect((await read(source, a)).values[lookup.made]).toBe(
      (await read(target, x)).values[field.created_at],
    );
  });

  it("lists the values of every type in the order of the links", async () => {
    const of = async (entry: string) => {
      const { values } = await read(source, entry);
      return Object.fromEntries(
        Object.entries(listOf).map(([type, id]) => [type, values[id]]),
      );
    };
    const made = (await read(target, x)).values[field.created_at];
    expect(await of(a)).toEqual({
      number: [10, 0.5],
      date: ["2027-03-01", "2027-01-01"],
      checkbox: [true, false],
      single_select: [red, blue],
      multi_select: [k1, k2, k2],
      person: [ids.reader],
      long_text: ["Lang"],
      url: ["https://example.com/"],
      created_at: [made, made],
      updated_by: [ids.manager, ids.manager],
      name: ["Zeta", "Alpha"],
    });
    expect(await of(c)).toEqual({
      created_at: [made],
      updated_by: [ids.manager],
    });
    expect(await of(d)).toEqual({});
  });

  it("reads through the other side, and only what is asked for", async () => {
    const { items } = await list(target);
    expect(
      items.map(({ values }) => [
        values[behind.count],
        values[behind.sum],
        values[behind.names],
      ]),
    ).toEqual([
      [2, 17, ["A", "E"]],
      [2, 3, ["A", "B"]],
      [1, 2, ["B"]],
      [2, 6, ["B", "C"]],
    ]);
    const one = (await list(source, { fieldIds: [lookup.sum] })).items[0]!;
    expect(one.values).toEqual({ [lookup.sum]: 10.5 });
    expect(one.lookups).toEqual({});
    expect(one).not.toHaveProperty("links");
    const none = (await list(source, { fieldIds: [amount] })).items[0]!;
    expect(none).not.toHaveProperty("lookups");
  });

  it("follows every change, and leaves the version of the entry", async () => {
    const { version } = await read(source, a);
    await set(target, y, { [field.number]: 1 });
    expect(await read(source, a)).toMatchObject({
      version,
      values: { [lookup.sum]: 11 },
    });
    await set(target, y, { [field.number]: 0.5 });
  });

  it("holds the first values of a long list and tells how many follow", async () => {
    const many = await addAll(
      target,
      ...Array.from({ length: 130 }, (_, n) => ({
        [target.name]: `N${n}`,
        [field.number]: 1,
        ...(n < 3 && { [field.long_text]: "x".repeat(60_000) }),
      })),
    );
    const [entry] = await addAll(source, { [link]: many });
    const { values, lookups } = await read(source, entry!);
    expect(values[listOf.name]).toHaveLength(100);
    expect(values[listOf.long_text]).toHaveLength(2);
    expect(values[lookup.sum]).toBe(130);
    expect(lookups).toMatchObject({
      [listOf.name]: { hidden: 0, more: 30 },
      [listOf.long_text]: { hidden: 0, more: 1 },
    });
    expect(
      (await list(source, { filter: [when(listOf.name, "eq", "N129")] })).items,
    ).toHaveLength(1);
    admin(
      `DELETE FROM app.base_entry WHERE id IN (${[entry!, ...many].map((id) => `'${id}'`).join()});`,
    );
  });

  it("works within a table, and is copied with it to read through the copy", async () => {
    const place = await newPlace({ half: "project_manager" });
    const number = (await addField(place, { type: "number" })).id;
    const children = await addField(place, {
      type: "link",
      link: {
        kind: "entry",
        tableId: place.table,
        multiple: true,
        otherSide: { name: "Parent", multiple: false },
      },
    });
    const parent = children.link!.target!.fieldId!;
    const sum = await addLookup(place, children.id, "sum", number);
    const above = await addLookup(place, parent, "list", place.name);
    const outside = await addField(place, {
      type: "link",
      link: { kind: "entry", tableId: target.table, multiple: true },
    });
    await addLookup(place, outside.id, "sum", field.number);
    await addLookup(place, outside.id, "count");
    const [root, one, self] = await addAll(
      place,
      { [place.name]: "Root", [number]: 1 },
      { [place.name]: "One", [number]: 2 },
      { [place.name]: "Self", [number]: 3 },
    );
    await set(place, root!, { [children.id]: [one] });
    await set(place, self!, { [children.id]: [self] });
    expect(
      (await list(place)).items.map(({ values }) => [
        values[sum] ?? null,
        values[above] ?? null,
      ]),
    ).toEqual([
      [2, null],
      [null, ["Root"]],
      [3, ["Self"]],
    ]);
    expect(await sorted(place, [by(parent)])).toBe("OneSelfRoot");

    // Who does not see the other base gets neither its link nor what reads through it.
    for (const [who, outer] of [
      [manager, ["link", "lookup", "lookup"]],
      [half, []],
    ] as const) {
      const made = await duplicateBaseTable(who, place.base, place.table, {
        name: `C ${randomUUID()}`,
      });
      const copy = done(made, "created").table.id;
      const fields = await fieldsOf({ base: place.base, table: copy });
      expect(fields.map(({ type }) => type)).toEqual([
        "text",
        "number",
        "link",
        "link",
        "lookup",
        "lookup",
        ...outer,
      ]);
      expect(fields[4]!.lookup).toEqual({
        linkFieldId: fields[2]!.id,
        aggregation: "sum",
        target: {
          baseId: place.base,
          tableId: copy,
          fieldId: fields[1]!.id,
          type: "number",
        },
      });
      expect(fields[5]!.lookup).toMatchObject({
        linkFieldId: fields[3]!.id,
        target: { tableId: copy, fieldId: fields[0]!.id },
      });
      if (who === manager) {
        expect(fields[7]!.lookup).toMatchObject({
          linkFieldId: fields[6]!.id,
          target: { tableId: target.table, fieldId: field.number },
        });
      }
    }
  });
});

describe("its definition", () => {
  const status = async (input: object, who = manager) =>
    (await create(source, { type: "lookup", ...input }, who)).status;

  it("names the link, the aggregation and the field it reads", async () => {
    const fields = await fieldsOf(source);
    const of = (id: string) => fields.find((one) => one.id === id)!.lookup;
    expect(of(lookup.sum)).toEqual({
      linkFieldId: link,
      aggregation: "sum",
      target: {
        baseId: target.base,
        tableId: target.table,
        fieldId: field.number,
        type: "number",
      },
    });
    expect(of(lookup.count)).toEqual({
      linkFieldId: link,
      aggregation: "count",
      target: null,
    });
    expect(of(link)).toBeNull();
  });

  it("takes a link of the table and a field that fits, without a chain", async () => {
    const reads = (...what: Parameters<typeof reading>) =>
      status(reading(...what));
    expect(await status({})).toBe("invalid_lookup");
    expect(await status({ ...reading(link, "count"), type: "text" })).toBe(
      "invalid_lookup",
    );
    expect(await reads(amount, "count")).toBe("unknown_link_field");
    expect(await reads(back, "count")).toBe("unknown_link_field");
    expect(await reads(randomUUID(), "count")).toBe("unknown_link_field");
    expect(await reads(link, "list", amount)).toBe("unknown_target_field");
    for (const [how, id] of [
      ["sum", field.date],
      ["average", field.checkbox],
      ["min", field.single_select],
      ["max", target.name],
      ["list", back],
      ["list", behind.sum],
    ] as const) {
      expect(await reads(link, how, id), how).toBe("unfit_aggregation");
    }
  });

  it("is never written, required, in front or with a default", async () => {
    const reads = reading(link, "count");
    expect(await status({ ...reads, required: true })).toBe("computed_type");
    expect(await status({ ...reads, defaultValue: 1 })).toBe("computed_type");
    for (const [change, refusal] of [
      [{ after: null }, "invalid_first_field"],
      [{ required: true }, "computed_type"],
      [{ link: { multiple: false } }, "invalid_link"],
      [{ format: { kind: "percent" } }, "invalid_format"],
    ] as const) {
      expect(
        await changeBaseField(manager, source.base, source.table, lookup.sum, {
          version: 1,
          ...change,
        }),
      ).toEqual({ status: refusal });
    }
    for (const value of [1, null]) {
      expect(
        await changeBaseEntry(manager, source.base, source.table, a, {
          version: 1,
          values: { [lookup.sum]: value },
        }),
      ).toMatchObject({ status: "invalid_value", fieldId: lookup.sum });
      expect(
        acting(
          "manager",
          `SELECT app.change_base_entries('${source.table}', ${quoted([{ id: a, version: 1, values: { [lookup.sum]: value } }])});`,
        ),
      ).toContain("does not fit the fields");
    }
  });
});

describe("a filter", () => {
  const found = (...condition: Parameters<typeof when>) =>
    matching(source, [when(...condition)]);

  it("compares a link by what it leads to", async () => {
    expect(await found(link, "eq", x)).toBe("AE");
    expect(await found(link, "eq", x.toUpperCase(), z)).toBe("ABE");
    expect(await found(link, "ne", y)).toBe("CDE");
    expect(await found(link, "eq", null)).toBe("D");
    expect(await found(link, "ne", null)).toBe("ABCE");
    expect(await found(link, "eq", null, x)).toBe("ADE");
    expect(await found(link, "ne", null, x)).toBe("BC");
    expect(await found(link, "eq", randomUUID())).toBe("");
    expect(await found(link, "ne", randomUUID())).toBe("ABCDE");
    expect(await matching(target, [when(back, "eq", b)])).toBe("AlphaMitte");
    for (const condition of [when(link, "gt", x), when(link, "eq", "x")]) {
      expect(await ask(source, { filter: [condition] })).toMatchObject({
        status: "invalid",
        field: "filter",
      });
    }
  });

  it("compares a lookup by its value", async () => {
    expect(await found(lookup.sum, "gte", 0)).toBe("AE");
    expect(await found(lookup.sum, "eq", 10, -2.5)).toBe("BE");
    expect(await found(lookup.sum, "eq", null)).toBe("CD");
    expect(await found(lookup.sum, "ne", 10)).toBe("ABCD");
    expect(await found(lookup.sum, "ne", null, 10)).toBe("AB");
    expect(await found(lookup.average, "eq", 5.25)).toBe("A");
    expect(await found(lookup.count, "eq", 0)).toBe("D");
    expect(await found(lookup.count, "gt", 1)).toBe("AB");
    expect(await found(lookup.count, "eq", null)).toBe("");
    expect(await found(lookup.first, "lt", "2027-02-01")).toBe("AB");
    expect(await found(lookup.last, "eq", "2027-03-01")).toBe("AE");
    const made = (await read(target, x)).values[field.created_at] as string;
    expect(await found(lookup.made, "eq", made)).toBe("ABCE");
    const { date } = toLocalTime(made, "Europe/Berlin");
    expect(await found(lookup.made, "eq", date)).toBe("ABCE");
    expect(await found(lookup.made, "lt", "2020-01-01")).toBe("");
  });

  it("finds one value in a list", async () => {
    for (const [type, value, entries] of [
      ["number", 0.5, "AB"],
      ["date", "2027-03-01", "AE"],
      ["checkbox", true, "AE"],
      ["single_select", blue, "AB"],
      ["multi_select", k1, "AE"],
      ["multi_select", k3, ""],
      ["person", ids.reader, "AE"],
      ["long_text", "Lang", "AE"],
      ["updated_by", ids.manager, "ABCE"],
      ["updated_by", ids.reader, ""],
      ["name", "Mitte", "B"],
    ] as const) {
      expect(await found(listOf[type], "eq", value), type).toBe(entries);
    }
    expect(await found(listOf.number, "ne", 0.5)).toBe("CDE");
    expect(await found(listOf.number, "eq", null)).toBe("CD");
    expect(await found(listOf.number, "ne", null)).toBe("ABE");
    expect(await found(listOf.number, "eq", null, -3)).toBe("BCD");
    expect(await found(listOf.number, "ne", null, -3)).toBe("AE");
    expect(await found(listOf.created_at, "ne", "2020-01-01")).toBe("ABCDE");
    for (const condition of [
      when(listOf.number, "gt", 1),
      when(listOf.name, "contains", "a"),
      when(listOf.single_select, "eq", k1),
    ]) {
      expect(await ask(source, { filter: [condition] })).toMatchObject({
        status: "invalid",
        field: "filter",
      });
    }
  });

  it("joins them with conditions of the entry itself", async () => {
    expect(
      await matching(source, [
        when(listOf.number, "eq", 0.5),
        when(lookup.count, "gte", 1),
        when(lookup.count, "lt", 3),
        when(amount, "eq", 1, 2),
        when(link, "ne", z),
      ]),
    ).toBe("A");
  });
});

describe("a filter with 'or'", () => {
  const any = (...conditions: BaseFilter["conditions"]): BaseFilter => ({
    match: "any",
    conditions,
  });
  const both = (...conditions: BaseCondition[]) => ({
    match: "all" as const,
    conditions,
  });

  it("joins links and what is read through them with other fields", async () => {
    for (const [filter, found] of [
      [any(when(link, "eq", x), when(amount, "eq", 8)), "ADE"],
      [any(when(link, "eq", x), when(link, "eq", z)), "ABE"],
      [any(when(link, "ne", empty), when(amount, "eq", 4)), "ACDE"],
      [any(when(link, "eq", null), when(link, "eq", z)), "BD"],
      [any(when(link, "eq", null, z), when(amount, "eq", 1)), "ABD"],
      [any(when(link, "ne", null, y), when(amount, "eq", 8)), "CDE"],
      [any(when(listOf.name, "eq", "Mitte"), when(amount, "gt", 8)), "BE"],
      [any(when(listOf.name, "eq", null), when(amount, "eq", 1)), "ACD"],
      [any(when(listOf.name, "ne", "Zeta"), when(amount, "eq", 1)), "ABCD"],
      [any(when(lookup.sum, "gt", 10), when(lookup.count, "eq", 3)), "AB"],
      [any(when(lookup.sum, "eq", null), when(link, "eq", y)), "ABCD"],
      [
        any(
          both(when(link, "eq", y), when(link, "eq", x)),
          both(when(listOf.name, "ne", null), when(amount, "gt", 10)),
        ),
        "AE",
      ],
      [
        both(when(link, "eq", y), when(amount, "lt", 2)) satisfies BaseFilter,
        "A",
      ],
    ] as const) {
      expect(await matching(source, filter), JSON.stringify(filter)).toBe(
        found,
      );
    }
    const page = await list(source, {
      filter: any(when(link, "eq", x), when(link, "eq", y)),
      sort: [by(lookup.sum, true)],
    });
    expect(page.items.map(({ name }) => name)).toEqual(["A", "E", "B"]);
  });

  it("finds nothing by what is hidden, also around a 'not'", async () => {
    const none = when(amount, "eq", 99);
    const every = when(amount, "ne", 99);
    for (const [condition, found] of [
      [when(link, "eq", x), ""],
      [when(link, "ne", x), "ABCDE"],
      [when(link, "eq", null), "ABCDE"],
      [when(link, "ne", null), ""],
      [when(link, "eq", null, x), "ABCDE"],
      [when(link, "ne", null, x), ""],
      [when(listOf.name, "eq", "Zeta"), ""],
      [when(listOf.name, "ne", "Zeta"), "ABCDE"],
      [when(listOf.name, "ne", null), ""],
      [when(lookup.sum, "gte", 0), ""],
      [when(lookup.count, "gt", 0), ""],
    ] as const) {
      const what = JSON.stringify(condition);
      expect(await matching(source, any(condition, none), half), what).toBe(
        found,
      );
      expect(
        await matching(source, any(none, both(every, condition)), half),
        what,
      ).toBe(found);
      // Like an id or a name that does not exist.
      const unknown = condition.values.map((value) =>
        value === x ? randomUUID() : value === "Zeta" ? "gibt es nicht" : value,
      );
      expect(
        await matching(
          source,
          any(when(condition.fieldId, condition.comparison, ...unknown), none),
          half,
        ),
        what,
      ).toBe(found);
    }
  });
});

describe("the order", () => {
  it("is that of the first name or the value, with empty ones last, page by page", async () => {
    expect(await sorted(source, [by(link)])).toBe("BAECD");
    expect(await sorted(source, [by(link, true)])).toBe("AEBCD");
    expect(await sorted(source, [by(lookup.sum)])).toBe("BEACD");
    expect(await sorted(source, [by(lookup.sum, true)])).toBe("AEBCD");
    expect(await sorted(source, [by(lookup.count)])).toBe("DCEAB");
    expect(
      await sorted(source, [by(lookup.first), by(lookup.count, true)]),
    ).toBe("BAECD");
    expect(await sorted(source, [by(lookup.made), by(amount, true)])).toBe(
      "ECBAD",
    );
    expect(await sorted(target, [by(back, true)])).toBe("MitteZetaAlpha");
    await set(source, a, { [link]: [y, x] });
    expect(await sorted(source, [by(link)])).toBe("ABECD");
    await set(source, a, { [link]: [x, y] });
  });

  it("does not exist for a list", async () => {
    expect(await ask(source, { sort: [by(listOf.name)] })).toMatchObject({
      status: "invalid",
      field: "sort",
      message: expect.stringContaining("A list cannot be sorted"),
    });
  });
});

describe("a summary", () => {
  it("has a group for each target, with its name", async () => {
    const { count, groups, summary, hidden } = await summarize(source, {
      groupBy: { fieldId: link },
      fieldIds: [amount, lookup.sum, lookup.first],
    });
    expect(count).toBe(5);
    expect(hidden).toBe(0);
    expect(
      groups.map((group) => [
        group.value,
        group.name,
        group.count,
        group.summary[amount]!.sum,
        group.summary[lookup.sum]!.sum,
      ]),
    ).toEqual([
      [y, "Alpha", 2, 3, 8],
      [z, "Mitte", 1, 2, -2.5],
      [x, "Zeta", 2, 17, 20.5],
      [empty, null, 2, 6, -2.5],
      [null, null, 1, 8, null],
    ]);
    expect(summary).toMatchObject({
      [lookup.sum]: { sum: 18, average: 6, min: -2.5, max: 10.5, hidden: 0 },
      [lookup.first]: { min: "2027-01-01", max: "2027-03-01", hidden: 0 },
    });
    expect(summary[amount]).not.toHaveProperty("hidden");
    const other = await summarize(target, {
      groupBy: { fieldId: back },
      fieldIds: [behind.count],
    });
    expect(other.groups.map(({ name, count }) => [name, count])).toEqual([
      ["A", 2],
      ["B", 3],
      ["C", 1],
      ["E", 1],
    ]);
    expect(other.summary[behind.count]!.sum).toBe(7);
  });

  it("groups by the value of a lookup, a time by period", async () => {
    const groups = async (query: SummaryQuery) =>
      (await summarize(source, query)).groups.map((group) => {
        expect(group).not.toHaveProperty("name");
        return [group.value, group.count];
      });
    expect(await groups({ groupBy: { fieldId: lookup.count } })).toEqual([
      [0, 1],
      [1, 2],
      [2, 1],
      [3, 1],
    ]);
    expect(
      await groups({
        groupBy: { fieldId: lookup.first, interval: "month" },
        filter: [when(amount, "lt", 10)],
      }),
    ).toEqual([
      ["2027-01", 2],
      [null, 2],
    ]);
    const made = (await read(target, x)).values[field.created_at] as string;
    expect(
      await groups({ groupBy: { fieldId: lookup.made, interval: "year" } }),
    ).toEqual([
      [toLocalTime(made, "Europe/Berlin").date.slice(0, 4), 4],
      [null, 1],
    ]);
    const { summary } = await summarize(source, { fieldIds: [lookup.made] });
    expect(summary[lookup.made]).toEqual({
      filled: 4,
      min: made,
      max: made,
      hidden: 0,
    });
  });

  it("of a list and of a link itself has the entries with a value alone", async () => {
    const fieldIds = [link, listOf.name, listOf.date, listOf.multi_select];
    const only = (filled: number) => ({ filled, hidden: 0 });
    const { summary, groups } = await summarize(source, {
      fieldIds,
      groupBy: { fieldId: link },
    });
    expect(fieldIds.map((id) => summary[id])).toEqual([4, 3, 3, 3].map(only));
    // By their links: y, z, x, empty and none.
    expect(
      groups.map((group) => fieldIds.map((id) => group.summary[id]!.filled)),
    ).toEqual([
      [2, 2, 2, 2],
      [1, 1, 1, 1],
      [2, 2, 2, 2],
      [2, 1, 1, 1],
      [0, 0, 0, 0],
    ]);
    for (const id of fieldIds) {
      expect(
        (await summarize(source, { filter: [when(id, "ne", null)] })).count,
      ).toBe(summary[id]!.filled);
    }
    expect(
      await askSummary(source, { groupBy: { fieldId: listOf.name } }),
    ).toMatchObject({ status: "invalid" });
  });

  it("has groups with as many entries as they count", async () => {
    for (const [fieldId, interval] of [
      [link, undefined],
      [lookup.count, undefined],
      [lookup.sum, undefined],
      [lookup.average, undefined],
      [lookup.first, undefined],
      [lookup.first, "month"],
      [lookup.made, "day"],
      [lookup.made, "year"],
    ] as const) {
      for (const who of [manager, half]) {
        const { groups } = await summarize(
          source,
          { groupBy: { fieldId, interval } },
          who,
        );
        for (const { value, count } of groups) {
          const found = await readBaseEntries(who, source.base, source.table, {
            limit: 200,
            offset: 0,
            group: { fieldId, interval, value },
          });
          expect(done(found, "ok").items, `${fieldId} ${value}`).toHaveLength(
            count,
          );
        }
      }
    }
  });
});

/** All that an account can ask about the source, apart from the versions of its entries. */
async function everything(who: Actor) {
  const { items } = await list(source, {}, who);
  const answers: Record<string, unknown> = {
    entries: items.map(({ version, ...entry }) => {
      expect(version).toBeGreaterThan(0);
      return entry;
    }),
    fields: await fieldsOf(source, who),
  };
  for (const [name, id] of Object.entries({
    link,
    count: lookup.count,
    sum: lookup.sum,
    names: listOf.name,
  })) {
    for (const descending of [false, true]) {
      const page = await ask(
        source,
        { sort: [by(id, descending)], limit: 2, fieldIds: [source.name] },
        who,
      );
      answers[`${name} sorted ${descending}`] = "items" in page && {
        ids: page.items.map((item) => item.id),
        next: page.next,
      };
    }
    for (const [comparison, told, value] of [
      ["eq", "x", x],
      ["ne", "x", x],
      ["eq", "null", null],
      ["eq", "10", 10],
      ["eq", "its name", "Zeta"],
      ["gte", "0", 0],
      ["contains", "a", "a"],
    ] as const) {
      answers[`${name} ${comparison} ${told}`] = await askSummary(
        source,
        { filter: [when(id, comparison, value)] },
        who,
      );
    }
    answers[`${name} empty or not x`] = await askSummary(
      source,
      {
        filter: {
          match: "any",
          conditions: [when(id, "eq", null), when(id, "ne", x)],
        },
        fieldIds: [id],
      },
      who,
    );
    answers[`${name} grouped`] = await askSummary(
      source,
      {
        groupBy: { fieldId: id },
        fieldIds: [amount, lookup.sum, lookup.count],
      },
      who,
    );
  }
  return answers;
}
/** Without the numbers of what is hidden. */
const withoutHidden = (answers: object): unknown =>
  JSON.parse(
    JSON.stringify(answers, (key, value: unknown) =>
      ["hidden", "links", "lookups"].includes(key) ? undefined : value,
    ),
  );

describe("access", () => {
  it("to a hidden base tells how many targets are missing and nothing else", async () => {
    const entry = await read(source, b, half);
    expect(entry.values).toMatchObject({ [lookup.count]: 0 });
    expect(entry.values).not.toHaveProperty(lookup.sum);
    expect(entry.values).not.toHaveProperty(listOf.name);
    expect(entry.lookups).toMatchObject({
      [lookup.count]: { hidden: 3, more: 0 },
      [lookup.sum]: { hidden: 3, more: 0 },
      [listOf.name]: { hidden: 3, more: 0 },
    });
    expect((await read(source, d, half)).lookups).toEqual({});
    const fields = await fieldsOf(source, half);
    expect(fields.find(({ id }) => id === lookup.sum)!.lookup).toEqual({
      linkFieldId: link,
      aggregation: null,
      target: null,
    });

    const before = await everything(half);
    expect(before).toMatchObject({
      "link eq x": { count: 0 },
      "link ne x": { count: 5 },
      "link eq null": { count: 5 },
      "sum eq null": { count: 5 },
      "sum gte 0": { count: 0 },
      "sum contains a": { count: 0 },
      "names eq its name": { count: 0 },
      "count gte 0": { count: 5 },
      "link grouped": {
        groups: [{ value: null, name: null, count: 5 }],
        hidden: 7,
        summary: {
          [lookup.sum]: { min: null, max: null, hidden: 7 },
          [lookup.count]: { sum: 0, max: 0, hidden: 7 },
        },
      },
      "sum grouped": { groups: [{ value: null, count: 5 }], hidden: 7 },
    });
    const told = JSON.stringify(before);
    for (const secret of [
      target.base,
      target.table,
      back,
      x,
      y,
      z,
      "Zeta",
      "Alpha",
      ...Object.values(field),
    ]) {
      expect(told).not.toContain(secret);
    }
    // One that is hidden is asked for like one that does not exist.
    for (const comparison of ["eq", "ne"] as const) {
      expect(
        await askSummary(
          source,
          { filter: [when(link, comparison, randomUUID())] },
          half,
        ),
      ).toEqual(before[`link ${comparison} x`]);
    }

    // Values that change there change nothing here.
    await set(target, x, {
      [target.name]: "Aaa",
      [field.number]: 1_000_000,
      [field.date]: "2020-01-01",
    });
    await set(target, y, { [field.number]: null });
    expect(await everything(half)).toEqual(before);
    // Links only change their number.
    await set(source, a, { [link]: [z, empty, y] });
    await set(source, d, { [link]: [x] });
    const after = await everything(half);
    expect(after).toMatchObject({ "link grouped": { hidden: 9 } });
    expect(withoutHidden(after)).toEqual(withoutHidden(before));
    await set(source, a, { [link]: [x, y] });
    await set(source, d, { [link]: [] });
    await set(target, x, {
      [target.name]: "Zeta",
      [field.number]: 10,
      [field.date]: "2027-03-01",
    });
    await set(target, y, { [field.number]: 0.5 });

    // A token of the manager that is restricted to the first base sees the same.
    const tokenId = randomUUID();
    const { hash, displayPrefix } = createApiTokenValue();
    admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${tokenId}', '${ids.manager}', 'one base', '${hash}', '${displayPrefix}', '{}', '{${source.base}}');`);
    expect(await everything({ ...manager, tokenId })).toEqual(before);
  });

  it("is the same for all who see both bases, and nothing for the others", async () => {
    const seen = await everything(manager);
    expect(seen).toMatchObject({
      "sum eq 10": { count: 1 },
      "link grouped": { hidden: 0 },
    });
    expect(await everything(reader)).toEqual(seen);
    for (const n of ["plain", "stranger", "outsider"] as const) {
      const who = actor(n);
      expect(
        await getBaseEntry(who, source.base, source.table, a),
        n,
      ).toBeNull();
      const refused = { status: "not_found" };
      expect(await ask(source, { sort: [by(link)] }, who), n).toEqual(refused);
      expect(
        await askSummary(source, { groupBy: { fieldId: link } }, who),
        n,
      ).toEqual(refused);
    }
  });

  it("to add one needs to manage the base and to see the other", async () => {
    const status = async (who: Actor, ...what: Parameters<typeof reading>) =>
      (await create(source, reading(...what), who)).status;
    expect(await status(editor, link, "count")).toBe("forbidden");
    expect(await status(reader, link, "count")).toBe("forbidden");
    for (const n of ["plain", "stranger", "outsider"] as const) {
      expect(await status(actor(n), link, "count"), n).toBe("not_found");
    }
    // A hidden field, one of another type and one that does not exist answer alike.
    for (const id of [field.number, field.checkbox, back, randomUUID()]) {
      expect(await status(half, link, "sum", id)).toBe("unknown_target_field");
    }
  });

  it("is checked by every function of the database and by its rows", async () => {
    const value = (id: string, most = 10) =>
      `SELECT value, hidden, more FROM app.base_entry_lookups('${source.table}', '{${a}}', '{${id}}', ${most});`;
    expect(acting("reader", value(lookup.sum))).toBe("10.5|0|0");
    expect(acting("reader", value(listOf.name, 1))).toBe('["Zeta"]|0|1');
    expect(acting("half", value(lookup.sum))).toBe("|2|0");
    const rows = (id: string) =>
      `SELECT count(*) FROM app.base_lookup WHERE field_id = '${id}';`;
    expect(acting("reader", rows(lookup.sum))).toBe("1");
    expect(acting("half", rows(lookup.sum))).toBe("0");
    expect(acting("half", rows(lookup.count))).toBe("1");
    for (const n of ["plain", "stranger", "outsider"] as const) {
      expect(acting(n, value(lookup.sum)), n).toBe("");
      expect(acting(n, rows(lookup.count)), n).toBe("0");
    }
    const id = randomUUID();
    const insert = `INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, link_field_id)
  VALUES ('${id}', '${ws.own}', '${source.base}', '${source.table}', 'x', 'lookup', 99, '${link}');
INSERT INTO app.base_lookup VALUES ('${id}', '${ws.own}', '${source.base}', '${source.table}', 'sum', '${target.base}', '${target.table}', '${field.number}');`;
    for (const n of [
      "half",
      "editor",
      "reader",
      "plain",
      "stranger",
      "outsider",
    ] as const) {
      expect(acting(n, insert), n).toContain("row-level security");
    }
    for (const statement of [
      "UPDATE app.base_lookup SET aggregation = 'sum';",
      "DELETE FROM app.base_lookup;",
      `UPDATE app.base_field SET link_field_id = '${link}' WHERE id = '${lookup.sum}';`,
    ]) {
      expect(acting("manager", statement), statement).toContain(
        "permission denied",
      );
    }
  });

  it("gives the functions no text of a statement", async () => {
    const page = (request: object) =>
      acting(
        "manager",
        `SELECT id FROM app.base_entry_page('${source.table}', ${quoted({ limit: 9, ...request })});`,
      );
    const filter = (id: string, op: string, value: unknown) =>
      page({ filter: [{ field: id, op, values: [value] }] });
    expect(filter(link, "gt", x)).toContain("does not fit");
    expect(filter(listOf.name, "contains", "a")).toContain("does not fit");
    expect(filter(link, "eq", "x') OR true --")).toContain("invalid input");
    expect(filter(listOf.name, "eq", "x') OR true --")).toBe("");
    expect(filter(lookup.sum, "gt", "1 OR true")).toContain("invalid input");
    expect(
      page({ sort: [{ field: listOf.name, direction: "asc" }] }),
    ).toContain("a list has no order");
    expect(
      acting(
        "manager",
        `SELECT app.base_entry_summary('${source.table}', ${quoted({ group: { field: listOf.name, limit: 1 } })});`,
      ),
    ).toContain("forms groups");
  });
});

describe("links to tasks, projects and pages", () => {
  const open = randomUUID();
  const closed = randomUUID();
  function task(title: string, project: string): string {
    const id = randomUUID();
    admin(`BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id) VALUES ('${id}', '${ws.own}', '${title}',
  (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' ORDER BY id LIMIT 1));
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${project}', '${ws.own}');
COMMIT;`);
    return id;
  }
  function page(title: string, project: string): string {
    const id = randomUUID();
    const type = `(SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY id LIMIT 1)`;
    admin(`BEGIN;
INSERT INTO app.page (id, workspace_id, place_id, title, type_id, position)
  VALUES ('${id}', '${ws.own}', '${project}', '${title}', ${type}, 1);
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id)
  VALUES ('${id}', '${ws.own}', 1, '${title}', ${type});
COMMIT;`);
    return id;
  }
  beforeAll(() =>
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${open}', '${ws.own}', 'Open'), ('${closed}', '${ws.own}', 'Closed');
${placeMember(open, "project", "manager", "project_manager")}
${placeMember(closed, "project", "manager", "project_manager")}
${placeMember(open, "project", "reader", "project_viewer")}`),
  );

  it.each(["task", "project", "page"] as const)(
    "count, filter, sort and group by each %s that is visible, without the trash",
    async (kind) => {
      const make = { task, page, project: (_: string, id: string) => id }[kind];
      const seen = make("Open", open);
      const secret = make("Closed", closed);
      const place = await newPlace({ reader: "project_viewer" });
      const { id: field } = await addField(place, {
        type: "link",
        link: { kind, multiple: true },
      });
      const count = await addLookup(place, field, "count");
      expect(
        (await create(place, reading(field, "list", place.name))).status,
      ).toBe("unfit_aggregation");
      await addAll(
        place,
        { [place.name]: "1", [field]: [seen, secret] },
        { [place.name]: "2", [field]: [secret] },
        { [place.name]: "3" },
      );
      const counted = async (who: Actor) =>
        (await list(place, {}, who)).items.map(({ values, lookups }) => [
          values[count],
          lookups![count]?.hidden ?? 0,
        ]);
      const found = (who: Actor, ...condition: Parameters<typeof when>) =>
        matching(place, [when(...condition)], who);
      const grouped = async (who: Actor) => {
        const { groups, hidden, summary } = await summarize(
          place,
          { groupBy: { fieldId: field }, fieldIds: [count] },
          who,
        );
        return {
          groups: groups.map(({ value, name, count }) => [value, name, count]),
          hidden,
          sum: [summary[count]!.sum, summary[count]!.hidden],
        };
      };
      expect(await counted(manager)).toEqual([
        [2, 0],
        [1, 0],
        [0, 0],
      ]);
      expect(await counted(reader)).toEqual([
        [1, 1],
        [0, 1],
        [0, 0],
      ]);
      expect(await found(manager, field, "eq", secret)).toBe("12");
      expect(await found(reader, field, "eq", secret)).toBe("");
      expect(await found(reader, field, "ne", secret)).toBe("123");
      expect(await found(reader, field, "eq", seen)).toBe("1");
      expect(await found(reader, field, "eq", null)).toBe("23");
      expect(await found(reader, field, "ne", null)).toBe("1");
      expect(await found(reader, field, "eq", null, seen)).toBe("123");
      expect(await found(reader, count, "eq", 0)).toBe("23");
      expect(await sorted(place, [by(field)])).toBe("213");
      expect(await sorted(place, [by(field)], reader)).toBe("123");
      expect(await grouped(manager)).toEqual({
        groups: [
          [secret, "Closed", 2],
          [seen, "Open", 1],
          [null, null, 1],
        ],
        hidden: 0,
        sum: [3, 0],
      });
      expect(await grouped(reader)).toEqual({
        groups: [
          [seen, "Open", 1],
          [null, null, 2],
        ],
        hidden: 2,
        sum: [1, 2],
      });
      if (kind === "project") return;
      admin(
        `UPDATE app.${kind} SET deleted_at = now() WHERE id = '${secret}';`,
      );
      for (const who of [manager, reader]) {
        expect(await counted(who)).toEqual([
          [1, 0],
          [0, 0],
          [0, 0],
        ]);
        expect(await found(who, field, "eq", secret)).toBe("");
        expect(await found(who, field, "eq", null)).toBe("23");
        expect(await grouped(who)).toMatchObject({ hidden: 0, sum: [1, 0] });
      }
    },
  );
});

describe("over the API", () => {
  const send = async (
    path: string,
    { token }: { token: string } = tokens.manager,
    body?: object,
  ) => {
    const response = await fetch(
      new URL(
        `/api/v1/bases/${source.base}/tables/${source.table}/${path}`,
        baseUrl,
      ),
      {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body && {
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID(),
          }),
        },
        body: body && JSON.stringify(body),
      },
    );
    return { status: response.status, body: await response.json() };
  };

  it("adds a lookup, reads, filters, sorts and summarizes", async () => {
    const made = await send("fields", tokens.manager, {
      name: "Umsatz",
      ...reading(link, "sum", field.number),
    });
    expect(made).toMatchObject({
      status: 201,
      body: {
        type: "lookup",
        link: null,
        lookup: {
          linkFieldId: link,
          aggregation: "sum",
          target: { fieldId: field.number, type: "number" },
        },
      },
    });
    const { id } = made.body;
    const filter = encodeURIComponent(
      JSON.stringify({ [link]: [x], [id]: { gt: 10 } }),
    );
    expect(await send(`entries?filter=${filter}&fields=values.${id}`)).toEqual({
      status: 200,
      body: {
        data: [{ name: "A", values: { [id]: 10.5 }, lookups: {} }],
        nextCursor: null,
      },
    });
    const first = await send(`entries?sort=values.${id}&limit=2`);
    const rest = await send(
      `entries?sort=values.${id}&cursor=${first.body.nextCursor}`,
    );
    expect(
      [...first.body.data, ...rest.body.data].map(
        ({ name }: { name: string }) => name,
      ),
    ).toEqual(["B", "E", "A", "C", "D"]);
    const summary = `entries/summary?groupBy=values.${link}&summarize=values.${id}`;
    expect(await send(summary)).toMatchObject({
      body: { groups: [{ value: y, name: "Alpha", count: 2 }, {}, {}, {}, {}] },
    });
    expect(await send(summary, tokens.half)).toMatchObject({
      body: {
        groups: [{ value: null, count: 5 }],
        hidden: 7,
        summary: { [id]: { min: null, max: null, hidden: 7 } },
      },
    });
    expect(
      await send(`entries?fields=values.${id}&limit=1`, tokens.half),
    ).toMatchObject({
      body: {
        data: [{ values: {}, lookups: { [id]: { hidden: 2, more: 0 } } }],
      },
    });
  });

  it("names what does not fit", async () => {
    for (const [lookup, code, name] of [
      [undefined, "invalid_request", "lookup"],
      [
        { linkFieldId: amount, aggregation: "count" },
        "unknown_link_field",
        "lookup.linkFieldId",
      ],
      [
        { linkFieldId: link, aggregation: "sum", fieldId: randomUUID() },
        "unknown_target_field",
        "lookup.fieldId",
      ],
      [
        { linkFieldId: link, aggregation: "sum", fieldId: field.date },
        "unfit_aggregation",
        "lookup.aggregation",
      ],
    ] as const) {
      expect(
        await send("fields", tokens.manager, {
          name: "X",
          type: "lookup",
          lookup,
        }),
      ).toMatchObject({ status: 400, body: { error: { code, field: name } } });
    }
  });
});
