import { randomBytes, randomUUID } from "node:crypto";
import { decode } from "@toon-format/toon";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { encodeCursor } from "@/lib/api/query";
import { expandEntries } from "../expand-entries";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseFieldOption,
  createBase,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  findBaseEntryOffset,
  getBase,
  listBaseEntries,
  listBaseFields,
  readBaseEntries,
  summarizeBaseEntries,
  writeBaseEntries,
  type BaseCondition,
  type BaseFilter,
} from "@/lib/bases";
import type { BaseFieldType } from "@/lib/fields/value";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Lists and summaries of the entries of a table. The operations run against the runtime role
// through psql-db.ts, the functions of the database also with SQL, the contract over HTTP.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "editor",
  "reader",
  "plain", // member of the workspace without a role in the base
  "stranger", // of no workspace
  "outsider", // admin of another workspace
  "left", // was a member
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const token = createApiTokenValue(); // of the reader
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const manager = actor("manager");
const reader = actor("reader");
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

type Place = { base: string; table: string; name: string };

/** A base with one table, the editor and the reader in it. name is its first field. */
async function setup(): Promise<Place> {
  const made = await createBase(manager, ws.own, { name: `B ${randomUUID()}` });
  if (made.status !== "created") throw new Error(made.status);
  const base = made.base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.editor}', ${role("project_editor")}),
  ('${base}', '${ws.own}', 'base', '${ids.reader}', ${role("project_viewer")});`);
  const table = await createBaseTable(manager, base, { name: "T" });
  if (table.status !== "created") throw new Error(table.status);
  const fields = await listBaseFields(manager, base, table.table.id, {
    limit: 1,
    after: null,
  });
  return { base, table: table.table.id, name: fields!.items[0]!.id };
}
async function addField({ base, table }: Place, type: BaseFieldType) {
  const result = await createBaseField(manager, base, table, {
    name: type,
    type,
  });
  if (result.status !== "created") throw new Error(result.status);
  return result.field.id;
}
async function addOptions(
  { base, table }: Place,
  field: string,
  ...labels: string[]
): Promise<string[]> {
  const made: string[] = [];
  for (const name of labels) {
    const result = await createBaseFieldOption(manager, base, table, field, {
      name,
      color: "gray",
    });
    if (result.status !== "created") throw new Error(result.status);
    made.push(result.option.id);
  }
  return made;
}
/** Adds entries with these values and returns their ids. */
async function addEntries({ base, table }: Place, all: object[]) {
  const written = await writeBaseEntries(
    manager,
    base,
    table,
    all.map((values) => ({ values: { ...values } })),
  );
  if (written.status !== "written") throw new Error(written.status);
  return written.results.map((result) => {
    if (!("id" in result)) throw new Error(JSON.stringify(result));
    return result.id;
  });
}

type Query = Partial<Parameters<typeof listBaseEntries>[3]>;
type Filter = NonNullable<Query["filter"]>;
const ask = ({ base, table }: Place, query: Query = {}, who = reader) =>
  listBaseEntries(who, base, table, { limit: 100, after: null, ...query });
async function list(place: Place, query: Query = {}) {
  const page = await ask(place, query);
  if (page.status !== "ok") throw new Error(JSON.stringify(page));
  return page;
}
type SummaryQuery = Parameters<typeof summarizeBaseEntries>[3];
async function summarize({ base, table }: Place, query: SummaryQuery = {}) {
  const result = await summarizeBaseEntries(reader, base, table, query);
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result;
}
const when = (
  fieldId: string,
  comparison: BaseCondition["comparison"],
  ...values: unknown[]
): BaseCondition => ({ fieldId, comparison, values });

/** The table most tests read, its entries are told by their place in it. */
let place: Place;
let elsewhere: Place;
let entries: string[];
const field = {} as Record<
  Exclude<BaseFieldType, "text"> | "name" | "text",
  string
>;
let low: string, mid: string, high: string;
let a: string, b: string, c: string;

beforeAll(async () => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-lesen-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Lesen 1 ${run}'), ('${ws.other}', 'Lesen 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "editor", "reader", "plain", "left"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix)
  VALUES ('${ids.reader}', 'lesen ${run}', '${token.hash}', '${token.displayPrefix}');`);

  place = await setup();
  // The times below are told in UTC.
  expect(
    await changeBase(manager, place.base, { version: 1, timeZone: "UTC" }),
  ).toMatchObject({ status: "changed" });
  elsewhere = await setup();
  await addEntries(elsewhere, [{ [elsewhere.name]: "anderswo" }]);
  field.name = place.name;
  for (const type of [
    "text",
    "long_text",
    "url",
    "email",
    "number",
    "date",
    "checkbox",
    "single_select",
    "multi_select",
    "person",
    "created_at",
    "updated_at",
    "created_by",
    "updated_by",
  ] as const) {
    field[type] = await addField(place, type);
  }
  [low, mid, high] = (await addOptions(
    place,
    field.single_select,
    "Z niedrig",
    "M mittel",
    "A hoch",
  )) as [string, string, string];
  [a, b, c] = (await addOptions(place, field.multi_select, "A", "B", "C")) as [
    string,
    string,
    string,
  ];
  entries = await addEntries(place, [
    {
      [field.name]: "100 % sicher",
      [field.long_text]: "Zeile 1\nzeile ZWEI",
      [field.number]: 0,
      [field.date]: "2027-01-15",
      [field.checkbox]: false,
      [field.single_select]: low,
      [field.multi_select]: [b, a],
      [field.person]: ids.editor,
    },
    {
      [field.name]: "a_b \\ c",
      [field.url]: "https://example.com/A?b=1%20",
      [field.number]: 10,
      [field.date]: "2027-01-31",
      [field.checkbox]: true,
      [field.single_select]: mid,
      [field.multi_select]: [b],
    },
    {
      [field.name]: 'Sie sagte "ja"',
      [field.email]: "Eine@example.com",
      [field.number]: -2.5,
      [field.date]: "2027-02-01",
      [field.single_select]: high,
      [field.multi_select]: [c],
    },
    { [field.name]: "It's ÄPFEL", [field.number]: 0.1 },
    {},
    {
      [field.name]: "äpfel",
      [field.number]: 0.2,
      [field.checkbox]: false,
      [field.single_select]: low,
      [field.person]: ids.left,
    },
  ]);
  const created = [
    "2026-12-31 23:59:59.999999+00",
    "2027-01-01 00:00:00.123456+00",
    "2027-01-01 23:59:59.9+00",
    "2027-01-02 00:00:00+00",
    "2027-02-01 12:00:00+00",
    "2028-02-01 12:00:00+00",
  ];
  admin(
    entries
      .map(
        (id, n) =>
          `UPDATE app.base_entry SET created_at = '${created[n]}', updated_by = ${n < 2 ? `'${ids.editor}'` : "NULL"} WHERE id = '${id}';`,
      )
      .join("\n") +
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.left}';`,
  );
  expect(
    await changeBaseFieldOption(
      manager,
      place.base,
      place.table,
      field.single_select,
      mid,
      { version: 1, active: false },
    ),
  ).toMatchObject({ status: "changed" });
});

afterAll(() =>
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id = '${ids.reader}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

/** The places of the entries that match. The count has to say the same. */
async function matching(...filter: BaseCondition[]) {
  return matchingAll(filter);
}
async function matchingAll(filter: Filter) {
  const { items } = await list(place, { filter });
  expect((await summarize(place, { filter })).count).toBe(items.length);
  return items.map(({ id }) => entries.indexOf(id));
}
const sorted = async (...sort: NonNullable<Query["sort"]>) =>
  (await list(place, { sort })).items.map(({ id }) => entries.indexOf(id));

describe("a filter", () => {
  it("compares texts and takes every character as it is", async () => {
    const { name } = field;
    for (const [condition, found] of [
      [when(name, "eq", "100 % sicher"), [0]],
      [when(name, "eq", "100 % SICHER"), []],
      [when(name, "eq", 'Sie sagte "ja"', "It's ÄPFEL"), [2, 3]],
      [when(name, "eq", "%"), []],
      [when(name, "ne", "äpfel"), [0, 1, 2, 3, 4]],
      [when(name, "ne", "äpfel", null), [0, 1, 2, 3]],
      [when(name, "eq", null), [4]],
      [when(name, "eq", null, "äpfel"), [4, 5]],
      [when(name, "ne", null), [0, 1, 2, 3, 5]],
      [when(name, "contains", "%"), [0]],
      [when(name, "contains", "_"), [1]],
      [when(name, "contains", "\\"), [1]],
      [when(name, "contains", '"JA"'), [2]],
      [when(name, "contains", "'"), [3]],
      [when(name, "contains", "Äpfel"), [3, 5]],
      [when(name, "contains", "SICHER", "sagte"), [0, 2]],
      [when(name, "contains", "' OR true --"), []],
      [when(field.long_text, "contains", "1\nZeile"), [0]],
      [when(field.url, "contains", "%20"), [1]],
      [when(field.url, "eq", "https://example.com/A?b=1%20"), [1]],
      [when(field.email, "contains", "eine@"), [2]],
    ] as const) {
      expect(await matching(condition), JSON.stringify(condition)).toEqual(
        found,
      );
    }
  });

  it("keeps empty, 0 and false apart", async () => {
    const { number, checkbox } = field;
    for (const [condition, found] of [
      [when(number, "eq", 0), [0]],
      [when(number, "eq", null), [4]],
      [when(number, "eq", null, 0), [0, 4]],
      [when(number, "ne", 0), [1, 2, 3, 4, 5]],
      [when(number, "ne", 0, null), [1, 2, 3, 5]],
      [when(checkbox, "eq", false), [0, 5]],
      [when(checkbox, "eq", null), [2, 3, 4]],
      [when(checkbox, "ne", false), [1, 2, 3, 4]],
      [when(checkbox, "ne", true, null), [0, 5]],
    ] as const) {
      expect(await matching(condition), JSON.stringify(condition)).toEqual(
        found,
      );
    }
  });

  it("compares numbers, dates and times by size", async () => {
    const { number, date, created_at: created } = field;
    for (const [condition, found] of [
      [when(number, "lt", 0), [2]],
      [when(number, "lte", 0), [0, 2]],
      [when(number, "gt", 0.1), [1, 5]],
      [when(number, "gte", 0.1), [1, 3, 5]],
      [when(date, "eq", "2027-01-31"), [1]],
      [when(date, "ne", "2027-01-31"), [0, 2, 3, 4, 5]],
      [when(date, "lt", "2027-01-31"), [0]],
      [when(date, "lte", "2027-01-31"), [0, 1]],
      [when(date, "gt", "2027-01-31"), [2]],
      [when(date, "gte", "2027-01-31"), [1, 2]],
      // A date is the whole day in UTC, a time as exact as the API tells it.
      [when(created, "eq", "2027-01-01"), [1, 2]],
      [when(created, "ne", "2027-01-01"), [0, 3, 4, 5]],
      [when(created, "lt", "2027-01-01"), [0]],
      [when(created, "lte", "2027-01-01"), [0, 1, 2]],
      [when(created, "gt", "2027-01-01"), [3, 4, 5]],
      [when(created, "gte", "2027-01-01"), [1, 2, 3, 4, 5]],
      [when(created, "eq", "2027-01-01T01:00:00.123+01:00"), [1]],
      [when(created, "lte", "2027-01-01T00:00:00.123Z"), [0, 1]],
      [when(created, "gt", "2027-01-01T00:00:00.123Z"), [2, 3, 4, 5]],
      [when(created, "eq", null), []],
    ] as const) {
      expect(await matching(condition), JSON.stringify(condition)).toEqual(
        found,
      );
    }
  });

  it("finds inactive options and accounts that left", async () => {
    const { single_select: one, multi_select: many, person } = field;
    for (const [condition, found] of [
      [when(one, "eq", mid), [1]],
      [when(one, "eq", mid, high), [1, 2]],
      [when(one, "ne", low), [1, 2, 3, 4]],
      [when(one, "eq", null), [3, 4]],
      [when(many, "eq", b), [0, 1]],
      [when(many, "eq", a, c), [0, 2]],
      [when(many, "ne", b), [2, 3, 4, 5]],
      [when(many, "ne", b, null), [2]],
      [when(many, "eq", null), [3, 4, 5]],
      [when(person, "eq", ids.left), [5]],
      [when(person, "eq", ids.outsider), []],
      [when(person, "ne", ids.left, null), [0]],
      [when(field.created_by, "eq", ids.manager), [0, 1, 2, 3, 4, 5]],
      [when(field.created_by, "ne", ids.manager), []],
      [when(field.updated_by, "eq", ids.editor), [0, 1]],
      [when(field.updated_by, "ne", ids.editor), [2, 3, 4, 5]],
      [when(field.updated_by, "eq", null), [2, 3, 4, 5]],
    ] as const) {
      expect(await matching(condition), JSON.stringify(condition)).toEqual(
        found,
      );
    }
  });

  it("needs every condition to be met", async () => {
    const { number, checkbox, single_select: one, multi_select: many } = field;
    expect(
      await matching(when(number, "gte", 0), when(number, "lt", 10)),
    ).toEqual([0, 3, 5]);
    expect(
      await matching(
        when(one, "eq", low),
        when(checkbox, "eq", false),
        when(many, "eq", null),
        when(field.created_at, "gt", "2027-12-31"),
      ),
    ).toEqual([5]);
    expect(await matching(when(one, "eq", low), when(one, "eq", high))).toEqual(
      [],
    );
    expect(await matching()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("names a wrong value and a field that is not of the table", async () => {
    for (const [condition, message] of [
      [when(field.number, "eq", "0"), "Expected a number."],
      [when(field.date, "lt", "1.2.2027"), "Expected a date"],
      [when(field.checkbox, "eq", "false"), "Expected true or false."],
      [when(field.single_select, "eq", a), "Expected the id"],
      [when(field.person, "eq", "editor"), "Expected the id"],
      [when(field.name, "gt", "a"), "has no 'gt'"],
      [when(field.number, "contains", "1"), "has no 'contains'"],
      [when(randomUUID(), "eq", 1), "Not a field of this table."],
      [when(elsewhere.name, "eq", "anderswo"), "Not a field of this table."],
      [when("x' OR true --", "eq", 1), "Not a field of this table."],
    ] as const) {
      const refused = {
        status: "invalid",
        field: "filter",
        message: expect.stringContaining(message),
      };
      const filter = [when(field.name, "ne", null), condition];
      expect(await ask(place, { filter })).toEqual(refused);
      expect(
        await summarizeBaseEntries(reader, place.base, place.table, {
          filter,
        }),
      ).toEqual(refused);
    }
  });
});

describe("a filter with 'and' and 'or'", () => {
  const any = (...conditions: BaseFilter["conditions"]): BaseFilter => ({
    match: "any",
    conditions,
  });
  const all = (...conditions: BaseFilter["conditions"]): BaseFilter => ({
    match: "all",
    conditions,
  });
  const group = (match: "all" | "any", ...conditions: BaseCondition[]) => ({
    match,
    conditions,
  });

  it("takes one of the conditions or groups as enough, or needs all", async () => {
    const { number, checkbox, single_select: one, name } = field;
    const [zero, ten] = [when(number, "eq", 0), when(number, "eq", 10)];
    const isLow = when(one, "eq", low);
    for (const [filter, found] of [
      [any(zero, ten), [0, 1]],
      [all(zero, ten), []],
      [any(isLow, when(name, "eq", null)), [0, 4, 5]],
      [any(isLow, when(one, "ne", low)), [0, 1, 2, 3, 4, 5]],
      // An empty value makes a comparison neither true nor false.
      [any(when(checkbox, "eq", true), when(number, "lt", 0)), [1, 2]],
      [any(ten, group("all", isLow, when(checkbox, "eq", false))), [0, 1, 5]],
      [any(ten, group("all", isLow, when(number, "gt", 0))), [1, 5]],
      [any(group("all", isLow, zero), group("any", ten, zero)), [0, 1]],
      [all(isLow, group("any", zero, ten)), [0]],
      [all(group("any", zero, ten), group("any", ten, isLow)), [0, 1]],
      [all(when(number, "ne", null), group("all", isLow, zero)), [0]],
      // A group without conditions counts as left out.
      [any(), [0, 1, 2, 3, 4, 5]],
      [all(group("any")), [0, 1, 2, 3, 4, 5]],
      [any(ten, group("all")), [1]],
      [any(ten, group("any", zero)), [0, 1]],
    ] as const) {
      expect(await matchingAll(filter), JSON.stringify(filter)).toEqual(found);
    }
  });

  it("names a wrong condition of a group and counts all of them", async () => {
    const good = when(field.number, "eq", 0);
    for (const [filter, message] of [
      [
        any(good, group("all", good, when(field.number, "eq", "0"))),
        "Expected a number.",
      ],
      [any(good, group("all", when(randomUUID(), "eq", 0))), "Not a field"],
      [any(good, group("all", ...Array(50).fill(good))), "At most 50"],
    ] as const) {
      expect(await ask(place, { filter }), message).toEqual({
        status: "invalid",
        field: "filter",
        message: expect.stringContaining(message),
      });
    }
  });
});

describe("a window", () => {
  const windowOf = async (
    query: Omit<Parameters<typeof readBaseEntries>[3], "limit" | "offset"> & {
      limit?: number;
      offset?: number;
    },
    who = reader,
  ) => {
    const page = await readBaseEntries(who, place.base, place.table, {
      limit: 200,
      offset: 0,
      ...query,
    });
    if (page.status !== "ok") throw new Error(JSON.stringify(page));
    return page.items.map(({ id }) => entries.indexOf(id));
  };

  it("starts anywhere in the order and in what the filter finds", async () => {
    const sort = [{ fieldId: field.number, descending: false }];
    const whole = [2, 0, 3, 5, 1, 4];
    for (let offset = 0; offset < 8; offset++) {
      expect(await windowOf({ offset, limit: 2 })).toEqual(
        [0, 1, 2, 3, 4, 5].slice(offset, offset + 2),
      );
      expect(await windowOf({ sort, offset, limit: 3 })).toEqual(
        whole.slice(offset, offset + 3),
      );
    }
    const filter = [when(field.number, "gt", 0)];
    expect(await windowOf({ filter, sort, offset: 1 })).toEqual([5, 1]);
    expect(
      await readBaseEntries(reader, place.base, place.table, {
        fieldIds: [field.number],
        limit: 1,
        offset: 1,
      }),
    ).toEqual({
      status: "ok",
      items: [
        expect.objectContaining({
          name: "a_b \\ c",
          values: { [field.number]: 10 },
        }),
      ],
    });
  });

  it("has a limit and no place in front of the first entry", async () => {
    for (const wrong of [{ limit: 201 }, { offset: -1 }, { offset: 0.5 }]) {
      await expect(windowOf(wrong)).rejects.toThrow(RangeError);
    }
  });

  it("is for members of the base alone", async () => {
    for (const n of ["plain", "stranger", "outsider"] as const) {
      expect(
        await readBaseEntries(actor(n), place.base, place.table, {
          limit: 1,
          offset: 0,
          group: { fieldId: randomUUID(), value: 1 },
        }),
        n,
      ).toEqual({ status: "not_found" });
    }
  });

  it("of a group has as many entries as the group counts, for every type", async () => {
    const { number } = field;
    const filters: Filter[] = [
      [],
      {
        match: "any",
        conditions: [
          when(number, "gte", 1),
          {
            match: "all",
            conditions: [
              when(number, "lt", 1),
              when(field.created_at, "gte", "2027-01-01"),
            ],
          },
        ],
      },
    ];
    let groups = 0;
    for (const [type, fieldId] of Object.entries(field)) {
      if (type === "long_text") continue;
      const periods = ["date", "created_at", "updated_at"].includes(type)
        ? ([undefined, "day", "month", "year"] as const)
        : [undefined];
      for (const interval of periods) {
        for (const filter of filters) {
          const summary = await summarize(place, {
            filter,
            groupBy: { fieldId, interval },
          });
          const seen = new Set<number>();
          for (const { value, count } of summary.groups) {
            const found = await windowOf({
              filter,
              group: { fieldId, interval, value },
            });
            expect(found.length, `${type} ${interval} ${value}`).toBe(count);
            found.forEach((n) => seen.add(n));
            groups++;
          }
          expect(seen.size, type).toBe(summary.count);
        }
      }
    }
    expect(groups).toBeGreaterThan(60);
  });

  it("tells the place of every entry, in all and in its group", async () => {
    const { number, single_select, date } = field;
    const sort = [{ fieldId: number, descending: true }];
    const queries: Parameters<typeof findBaseEntryOffset>[4][] = [
      {},
      { sort },
      { filter: [when(number, "gt", 0)], sort },
      { sort, group: { fieldId: single_select, value: low } },
      { group: { fieldId: single_select, value: null } },
      { group: { fieldId: date, interval: "month", value: "2027-01" } },
    ];
    for (const query of queries) {
      const shown = await windowOf(query);
      for (const [n, id] of entries.entries()) {
        const at = shown.indexOf(n);
        expect(
          await findBaseEntryOffset(reader, place.base, place.table, id, query),
          JSON.stringify([query, n]),
        ).toEqual({ status: "ok", offset: at < 0 ? null : at });
      }
    }
    for (const id of ["x", randomUUID()]) {
      expect(
        await findBaseEntryOffset(reader, place.base, place.table, id, {}),
      ).toEqual({ status: "ok", offset: null });
    }
  });

  it("tells no place to whoever does not see the base, nor in another table", async () => {
    const find = (who: Actor, { base, table } = place) =>
      findBaseEntryOffset(who, base, table, entries[1]!, {});
    for (const n of ["manager", "editor", "reader"] as const) {
      expect(await find(actor(n)), n).toEqual({ status: "ok", offset: 1 });
    }
    for (const n of ["plain", "stranger", "outsider"] as const) {
      expect(await find(actor(n)), n).toEqual({ status: "not_found" });
    }
    expect(await find(manager, elsewhere)).toEqual({
      status: "ok",
      offset: null,
    });
    expect(await find(manager, { ...elsewhere, table: place.table })).toEqual({
      status: "not_found",
    });
  });

  it("refuses a group that there is none of", async () => {
    for (const [group, part] of [
      [{ fieldId: field.long_text, value: "a" }, "groupBy"],
      [{ fieldId: elsewhere.name, value: "a" }, "groupBy"],
      [{ fieldId: field.number, value: "a" }, "groupBy"],
      [{ fieldId: field.date, interval: "month", value: "2027" }, "groupBy"],
      [{ fieldId: field.number, interval: "month", value: 1 }, "interval"],
    ] as const) {
      expect(
        await readBaseEntries(reader, place.base, place.table, {
          limit: 1,
          offset: 0,
          group,
        }),
      ).toMatchObject({ status: "invalid", field: part });
    }
  });
});

describe("the order", () => {
  it("follows the type of a field, with empty values last", async () => {
    const both = async (fieldId: string) => [
      await sorted({ fieldId, descending: false }),
      await sorted({ fieldId, descending: true }),
    ];
    expect(await sorted()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(await both(field.name)).toEqual([
      [0, 1, 5, 3, 2, 4],
      [2, 3, 5, 1, 0, 4],
    ]);
    expect(await both(field.number)).toEqual([
      [2, 0, 3, 5, 1, 4],
      [1, 5, 3, 0, 2, 4],
    ]);
    expect(await both(field.date)).toEqual([
      [0, 1, 2, 3, 4, 5],
      [2, 1, 0, 3, 4, 5],
    ]);
    expect(await both(field.checkbox)).toEqual([
      [0, 5, 1, 2, 3, 4],
      [1, 0, 5, 2, 3, 4],
    ]);
    // By the order of the options, not by their names.
    expect(await both(field.single_select)).toEqual([
      [0, 5, 1, 2, 3, 4],
      [2, 1, 0, 5, 3, 4],
    ]);
    // By the first of the options, whatever the order in the value.
    expect(await both(field.multi_select)).toEqual([
      [0, 1, 2, 3, 4, 5],
      [2, 1, 0, 3, 4, 5],
    ]);
    // editor, left
    expect(await both(field.person)).toEqual([
      [0, 5, 1, 2, 3, 4],
      [5, 0, 1, 2, 3, 4],
    ]);
    expect(await both(field.created_at)).toEqual([
      [0, 1, 2, 3, 4, 5],
      [5, 4, 3, 2, 1, 0],
    ]);
    expect(await both(field.updated_by)).toEqual([
      [0, 1, 2, 3, 4, 5],
      [0, 1, 2, 3, 4, 5],
    ]);
  });

  it("takes several fields, each with its direction", async () => {
    expect(
      await sorted(
        { fieldId: field.checkbox, descending: false },
        { fieldId: field.number, descending: true },
      ),
    ).toEqual([5, 0, 1, 3, 2, 4]);
  });

  it("refuses fields that are none, twice the same and too many", async () => {
    const by = (...fieldIds: string[]) =>
      ask(place, {
        sort: fieldIds.map((fieldId) => ({ fieldId, descending: false })),
      });
    for (const refused of [
      by(elsewhere.name),
      by(field.name, field.name.toUpperCase()),
      by(...Object.values(field).slice(0, 6)),
    ]) {
      expect(await refused).toMatchObject({ status: "invalid", field: "sort" });
    }
  });

  it("goes on behind a cursor without a gap and without a duplicate", async () => {
    const many = await setup();
    const number = await addField(many, "number");
    const one = await addField(many, "single_select");
    const day = await addField(many, "date");
    const person = await addField(many, "person");
    const created = await addField(many, "created_at");
    const options = await addOptions(many, one, "Z", "Y", "X");
    const people = [ids.editor, ids.manager, ids.reader]; // by name
    // Null is empty. The remainders make equal and empty values in every combination.
    const keys = Array.from({ length: 60 }, (_, n) => ({
      [many.name]: [null, "a", "A", "ä", "b"][n % 5],
      [number]: [null, 0, -1.5][n % 3],
      [one]: [null, 0, 1, 2][n % 4],
      [day]: [null, "2027-01-01", "2027-01-02"][(n >> 1) % 3],
      [person]: [null, 0, 1, 2][(n >> 2) % 4],
    }));
    const made = await addEntries(
      many,
      keys.map((key) => {
        const [option, account] = [key[one], key[person]];
        return {
          ...key,
          [one]: typeof option === "number" ? options[option] : null,
          [person]: typeof account === "number" ? people[account] : null,
        };
      }),
    );
    const { compare } = new Intl.Collator("und");
    const textOrder = ["a", "A", "ä", "b"].sort(compare);
    const rank = (fieldId: string, n: number) => {
      const value = keys[n]![fieldId]!;
      return fieldId === many.name ? textOrder.indexOf(String(value)) : value;
    };
    const asc = (fieldId: string) => ({ fieldId, descending: false });
    const desc = (fieldId: string) => ({ fieldId, descending: true });
    for (const sort of [
      [],
      [asc(many.name)],
      [desc(many.name)],
      [asc(number)],
      [desc(number)],
      [asc(one), desc(number)],
      [desc(one), asc(day), desc(many.name)],
      [asc(person), asc(number), desc(day)],
      [desc(person), desc(number), asc(one), asc(day), asc(many.name)],
    ]) {
      const expected = keys
        .map((_, n) => n)
        .sort((x, y) => {
          for (const { fieldId, descending } of sort) {
            const empty = [x, y].map((n) => keys[n]![fieldId] === null);
            if (empty[0] !== empty[1]) return empty[0] ? 1 : -1;
            if (empty[0]) continue;
            const [p, q] = [rank(fieldId, x), rank(fieldId, y)];
            if (p !== q) return p < q === descending ? 1 : -1;
          }
          return x - y;
        });
      const label = JSON.stringify(sort);
      const seen: number[] = [];
      let after: Query["after"] = null;
      do {
        const page = await list(many, { sort, limit: 7, after });
        seen.push(...page.items.map(({ id }) => made.indexOf(id)));
        after = page.next;
      } while (after && seen.length <= keys.length);
      expect(seen, label).toEqual(expected);
    }
    // All of one call are equal by their time.
    const first = await list(many, { sort: [desc(created)], limit: 31 });
    const rest = await list(many, {
      sort: [desc(created)],
      after: first.next,
    });
    expect([...first.items, ...rest.items].map(({ id }) => id)).toEqual(made);
    expect(rest.next).toBeNull();
  });

  it("refuses a cursor that does not fit it", async () => {
    const id = randomUUID();
    const number = [{ fieldId: field.number, descending: false }];
    for (const [sort, after] of [
      [number, { keys: [], position: "1", id }],
      [number, { keys: ["1 OR true"], position: "1", id }],
      [number, { keys: ["1e5"], position: "1", id }],
      [[], { keys: ["1"], position: "1", id }],
      [[], { keys: [], position: "x", id }],
      [
        [{ fieldId: field.name, descending: false }],
        { keys: ["\0"], position: "1", id },
      ],
    ] as const) {
      expect(
        await ask(place, {
          sort: [...sort],
          after: { ...after, keys: [...after.keys] },
        }),
      ).toMatchObject({ status: "invalid", field: "cursor" });
    }
  });
});

describe("the fields", () => {
  it("are all without a choice and otherwise only the ones named", async () => {
    const all = (await list(place)).items[0]!;
    expect(all).toMatchObject({
      name: "100 % sicher",
      tableId: place.table,
      version: 1,
    });
    expect(all.values).toEqual({
      [field.name]: "100 % sicher",
      [field.long_text]: "Zeile 1\nzeile ZWEI",
      [field.number]: 0,
      [field.date]: "2027-01-15",
      [field.checkbox]: false,
      [field.single_select]: low,
      [field.multi_select]: [b, a],
      [field.person]: ids.editor,
      [field.created_at]: "2026-12-31T23:59:59.999Z",
      [field.updated_at]: expect.stringMatching(/Z$/),
      [field.created_by]: ids.manager,
      [field.updated_by]: ids.editor,
    });
    const some = await list(place, {
      fieldIds: [field.number.toUpperCase(), field.created_by],
    });
    expect(some.items.map(({ name, values }) => [name, values])).toEqual(
      [
        ["100 % sicher", 0],
        ["a_b \\ c", 10],
        ['Sie sagte "ja"', -2.5],
        ["It's ÄPFEL", 0.1],
        [null, null],
        ["äpfel", 0.2],
      ].map(([name, number]) => [
        name,
        {
          ...(number !== null && { [field.number]: number }),
          [field.created_by]: ids.manager,
        },
      ]),
    );
    expect((await list(place, { fieldIds: [] })).items[0]).toMatchObject({
      name: "100 % sicher",
      values: {},
    });
    expect(await ask(place, { fieldIds: [elsewhere.name] })).toMatchObject({
      status: "invalid",
      field: "fields",
    });
    // What the database hands over, not only what the operation shows.
    expect(
      acting(
        "reader",
        `SELECT count(*) FROM app.base_entry_page('${place.table}', ${quoted({ fields: [field.number] })}) p, jsonb_object_keys(p.doc) k WHERE k <> '${field.number}';`,
      ),
    ).toMatch(/^0$/m);
  });
});

describe("a summary", () => {
  const nothing = { filled: 0, sum: null, average: null, min: null, max: null };

  it("has number, sum, average, smallest and largest value", async () => {
    const { number, date, created_at: created } = field;
    const fieldIds = [number, date, created];
    expect(await summarize(place, { fieldIds })).toEqual({
      status: "ok",
      count: 6,
      summary: {
        [number]: { filled: 5, sum: 7.8, average: 1.56, min: -2.5, max: 10 },
        [date]: { filled: 3, min: "2027-01-15", max: "2027-02-01" },
        [created]: {
          filled: 6,
          min: "2026-12-31T23:59:59.999Z",
          max: "2028-02-01T12:00:00.000Z",
        },
      },
      groups: [],
      moreGroups: false,
    });
    expect(
      await summarize(place, {
        filter: [when(number, "eq", 0)],
        fieldIds: [number],
      }),
    ).toMatchObject({
      count: 1,
      summary: { [number]: { filled: 1, sum: 0, average: 0, min: 0, max: 0 } },
    });
    // Without values, with and without an entry.
    for (const [value, count] of [
      [null, 1],
      [99, 0],
    ] as const) {
      expect(
        await summarize(place, {
          filter: [when(number, "eq", value)],
          fieldIds: [number, date],
        }),
      ).toMatchObject({
        count,
        summary: {
          [number]: nothing,
          [date]: { filled: 0, min: null, max: null },
        },
      });
    }
  });

  it("tells of every type how many entries have a value", async () => {
    const filled = async (query: SummaryQuery) => {
      const fieldIds = [
        ...[field.name, field.long_text, field.url, field.checkbox],
        ...[field.single_select, field.multi_select, field.person],
        ...[field.updated_by, field.created_by],
      ];
      const { summary, groups } = await summarize(place, {
        ...query,
        fieldIds,
      });
      const told = (of: typeof summary) => fieldIds.map((id) => of[id]);
      return [summary, ...groups.map((group) => group.summary)].map((of) =>
        told(of).map((one) => {
          expect(Object.keys(one!)).toEqual(["filled"]);
          return one!.filled;
        }),
      );
    };
    expect(await filled({})).toEqual([[5, 1, 1, 3, 4, 3, 2, 2, 6]]);
    // By option of the select, the group without one last.
    expect(await filled({ groupBy: { fieldId: field.single_select } })).toEqual(
      [
        [5, 1, 1, 3, 4, 3, 2, 2, 6],
        [2, 1, 0, 2, 2, 1, 2, 1, 2],
        [1, 0, 1, 1, 1, 1, 0, 1, 1],
        [1, 0, 0, 0, 1, 1, 0, 0, 1],
        [1, 0, 0, 0, 0, 0, 0, 0, 2],
      ],
    );
  });

  it("turns the groups around, but for the empty one", async () => {
    const values = async (fieldId: string, interval?: "month") =>
      (
        await summarize(place, {
          groupBy: { fieldId, interval, descending: true },
        })
      ).groups.map(({ value }) => value);
    expect(await values(field.single_select)).toEqual([high, mid, low, null]);
    expect(await values(field.number)).toEqual([10, 0.2, 0.1, 0, -2.5, null]);
    expect(await values(field.date, "month")).toEqual([
      "2027-02",
      "2027-01",
      null,
    ]);
    expect(await values(field.person)).toEqual([ids.left, ids.editor, null]);
  });

  it("forms groups with their own results, the empty one last", async () => {
    const { number } = field;
    const groups = async (
      groupBy: SummaryQuery["groupBy"],
      filter: BaseCondition[] = [],
    ) =>
      (
        await summarize(place, { groupBy, filter, fieldIds: [number] })
      ).groups.map(({ value, count, summary }) => {
        const { sum, average, min, max } = summary[number]!;
        return [value, count, sum, average, min, max];
      });
    expect(await groups({ fieldId: field.single_select })).toEqual([
      [low, 2, 0.2, 0.1, 0, 0.2],
      [mid, 1, 10, 10, 10, 10],
      [high, 1, -2.5, -2.5, -2.5, -2.5],
      [null, 2, 0.1, 0.1, 0.1, 0.1],
    ]);
    // An entry with two options counts in both groups.
    expect(await groups({ fieldId: field.multi_select })).toEqual([
      [a, 1, 0, 0, 0, 0],
      [b, 2, 10, 5, 0, 10],
      [c, 1, -2.5, -2.5, -2.5, -2.5],
      [null, 3, 0.3, 0.15, 0.1, 0.2],
    ]);
    expect(
      await groups({ fieldId: field.checkbox }, [when(number, "lt", 10)]),
    ).toEqual([
      [false, 2, 0.2, 0.1, 0, 0.2],
      [null, 2, -2.4, -1.2, -2.5, 0.1],
    ]);
    expect(
      await groups({ fieldId: number }, [when(field.name, "eq", null)]),
    ).toEqual([[null, 1, null, null, null, null]]);
  });

  it("groups every other type by its value and times by period", async () => {
    const counts = async (
      fieldId: string,
      interval?: "day" | "month" | "year",
    ) =>
      (await summarize(place, { groupBy: { fieldId, interval } })).groups.map(
        ({ value, count }) => [value, count],
      );
    expect(await counts(field.name)).toEqual([
      ["100 % sicher", 1],
      ["a_b \\ c", 1],
      ["äpfel", 1],
      ["It's ÄPFEL", 1],
      ['Sie sagte "ja"', 1],
      [null, 1],
    ]);
    expect(await counts(field.number)).toEqual([
      [-2.5, 1],
      [0, 1],
      [0.1, 1],
      [0.2, 1],
      [10, 1],
      [null, 1],
    ]);
    expect(await counts(field.person)).toEqual([
      [ids.editor, 1],
      [ids.left, 1],
      [null, 4],
    ]);
    expect(await counts(field.updated_by)).toEqual([
      [ids.editor, 2],
      [null, 4],
    ]);
    expect(await counts(field.date)).toEqual([
      ["2027-01-15", 1],
      ["2027-01-31", 1],
      ["2027-02-01", 1],
      [null, 3],
    ]);
    expect(await counts(field.date, "month")).toEqual([
      ["2027-01", 2],
      ["2027-02", 1],
      [null, 3],
    ]);
    expect(await counts(field.date, "year")).toEqual([
      ["2027", 3],
      [null, 3],
    ]);
    expect(await counts(field.created_at, "day")).toEqual([
      ["2026-12-31", 1],
      ["2027-01-01", 2],
      ["2027-01-02", 1],
      ["2027-02-01", 1],
      ["2028-02-01", 1],
    ]);
    expect(await counts(field.created_at, "month")).toEqual([
      ["2026-12", 1],
      ["2027-01", 3],
      ["2027-02", 1],
      ["2028-02", 1],
    ]);
  });

  it("tells when there are more groups than it holds", async () => {
    const many = await setup();
    const number = await addField(many, "number");
    await addEntries(many, [
      ...Array.from({ length: 500 }, (_, n) => ({ [number]: n })),
      {},
    ]);
    const groupBy = { fieldId: number };
    const all = await summarize(many, { groupBy });
    expect(all).toMatchObject({ count: 501, moreGroups: true });
    expect(all.groups).toHaveLength(500);
    expect(all.groups.at(0)).toMatchObject({ value: 0 });
    expect(all.groups.at(-1)).toMatchObject({ value: null, count: 1 });
    const fewer = await summarize(many, {
      groupBy,
      filter: [when(number, "ne", null)],
    });
    expect(fewer.moreGroups).toBe(false);
    expect(fewer.groups).toHaveLength(500);
  });

  it("refuses what has none", async () => {
    for (const [query, part] of [
      [{ fieldIds: [elsewhere.name] }, "summarize"],
      [{ groupBy: { fieldId: field.long_text } }, "groupBy"],
      [{ groupBy: { fieldId: elsewhere.name } }, "groupBy"],
      [{ groupBy: { fieldId: field.number, interval: "day" } }, "interval"],
    ] as const) {
      expect(
        await summarizeBaseEntries(reader, place.base, place.table, {
          ...query,
          fieldIds: "fieldIds" in query ? [...query.fieldIds] : [],
        }),
      ).toMatchObject({ status: "invalid", field: part });
    }
  });
});

describe("access", () => {
  const page = (table: string, request: object = {}) =>
    `SELECT 'found ' || count(*) FROM app.base_entry_page('${table}', ${quoted(request)});`;
  const summary = (table: string, request: object = {}) =>
    `SELECT 'summary ' || COALESCE(app.base_entry_summary('${table}', ${quoted(request)}) ->> 'count', 'none');`;

  it("is for members of the base alone, also to numbers and groups", async () => {
    const groupBy = { fieldId: field.single_select };
    for (const n of ["manager", "editor", "reader"] as const) {
      expect((await ask(place, {}, actor(n))).status, n).toBe("ok");
      expect(acting(n, page(place.table)), n).toContain("found 6");
      expect(acting(n, summary(place.table)), n).toContain("summary 6");
    }
    for (const n of ["plain", "stranger", "outsider"] as const) {
      const who = actor(n);
      expect(await ask(place, {}, who), n).toEqual({ status: "not_found" });
      // Not even that a field is none of the table.
      expect(
        await ask(place, { filter: [when(randomUUID(), "eq", 1)] }, who),
        n,
      ).toEqual({ status: "not_found" });
      expect(
        await summarizeBaseEntries(who, place.base, place.table, { groupBy }),
        n,
      ).toEqual({ status: "not_found" });
      for (const table of [place.table, randomUUID()]) {
        for (const request of [
          {},
          { group: { field: field.single_select, limit: 5 } },
          { filter: [{ field: "x", op: "x", values: [] }] },
          { sort: [{ field: "x", direction: "x" }] },
        ]) {
          expect(acting(n, page(table, request)), n).toContain("found 0");
          expect(acting(n, summary(table, request)), n).toContain(
            "summary none",
          );
        }
      }
    }
  });

  it("reaches only the table that is named, in its own base", async () => {
    expect(
      await listBaseEntries(manager, elsewhere.base, place.table, {
        limit: 1,
        after: null,
      }),
    ).toEqual({ status: "not_found" });
    expect(
      await summarizeBaseEntries(manager, elsewhere.base, place.table, {}),
    ).toEqual({ status: "not_found" });
    expect((await list(elsewhere)).items.map(({ name }) => name)).toEqual([
      "anderswo",
    ]);
    // A base of the same workspace without the editor.
    const made = await createBase(manager, ws.own, {
      name: `B ${randomUUID()}`,
    });
    if (made.status !== "created") throw new Error(made.status);
    const table = await createBaseTable(manager, made.base.id, { name: "T" });
    if (table.status !== "created") throw new Error(table.status);
    const hidden = { base: made.base.id, table: table.table.id, name: "" };
    expect((await ask(hidden, {}, manager)).status).toBe("ok");
    expect(await ask(hidden, {}, actor("editor"))).toEqual({
      status: "not_found",
    });
  });

  it("stays in an archived base", async () => {
    const archived = await setup();
    await addEntries(archived, [{}]);
    expect(
      await changeBase(manager, archived.base, {
        version: (await getBase(manager, archived.base))!.version,
        archived: true,
      }),
    ).toMatchObject({ status: "changed" });
    expect((await list(archived)).items).toHaveLength(1);
    expect((await summarize(archived)).count).toBe(1);
  });

  it("of the runtime role gives the functions no text of a statement", async () => {
    const { number, name } = field;
    const drop = "0; DROP TABLE app.base_entry; --";
    const ok = { field: number, op: "eq", values: [0] };
    const wrongFilters = [
      { ...ok, field: drop },
      { ...ok, field: `${number}' OR true --` },
      { ...ok, field: elsewhere.name },
      { ...ok, field: null },
      { ...ok, op: "= 0 OR true --" },
      { ...ok, op: "like" },
      { ...ok, op: null },
      { ...ok, op: "gt", values: [1, 2] },
      { ...ok, op: "contains" },
      { ...ok, field: name, op: "lt", values: ["a"] },
      { ...ok, values: "0) OR (true" },
      { field: number },
    ];
    const refusal =
      /not a field of the table|does not fit the field|matches all or any/;
    const nested = [
      { match: "any) OR (true", conditions: [ok] },
      { conditions: [ok] },
      { match: "any" },
      { match: "any", conditions: ok },
      { match: "any", conditions: [ok, { conditions: [ok] }] },
      { match: "any", conditions: ["conditions"] },
      ...wrongFilters.flatMap((condition) => [
        { match: "any", conditions: [ok, condition] },
        {
          match: "all",
          conditions: [ok, { match: "any", conditions: [ok, condition] }],
        },
      ]),
    ];
    for (const filter of [...wrongFilters.map((one) => [one]), ...nested]) {
      const request = { filter };
      const what = JSON.stringify(filter);
      expect(acting("reader", page(place.table, request)), what).toMatch(
        refusal,
      );
      expect(acting("reader", summary(place.table, request)), what).toMatch(
        refusal,
      );
    }
    for (const [request, reason] of [
      [{ sort: [{ field: drop, direction: "asc" }] }, "not a field"],
      [{ sort: [{ field: elsewhere.name, direction: "asc" }] }, "not a field"],
      [{ sort: [{ field: number, direction: "desc, 1" }] }, "the direction"],
      [{ sort: [{ field: number, direction: "DESC" }] }, "the direction"],
      [{ sort: [{ field: number }] }, "the direction"],
      [{ limit: "1; DROP" }, "invalid input syntax"],
      [{ offset: "1; DROP" }, "invalid input syntax"],
      [
        {
          sort: [{ field: number, direction: "asc" }],
          after: { keys: ["0 OR true"], position: "1", id: randomUUID() },
        },
        "invalid input syntax",
      ],
    ] as const) {
      expect(
        acting("reader", page(place.table, request)),
        JSON.stringify(request),
      ).toContain(reason);
    }
    for (const [request, reason] of [
      [{ fields: [drop] }, "that has a summary"],
      [{ fields: [elsewhere.name] }, "that has a summary"],
      [{ group: { field: drop } }, "that forms groups"],
      [{ group: { field: elsewhere.name } }, "that forms groups"],
      [{ group: { field: number, direction: "desc; DROP" } }, "the direction"],
      [
        { group: { field: field.date, interval: "10); DROP" } },
        "the interval is",
      ],
    ] as const) {
      expect(
        acting("reader", summary(place.table, request)),
        JSON.stringify(request),
      ).toContain(reason);
    }
    const group = { field: number, most: 5 };
    for (const [request, reason] of [
      [{ measure: "count(*); DROP" }, "the measure is"],
      [{ measure: "sum", fields: [name], group }, "not a number"],
      [{ measure: "count", group: { ...group, field: drop } }, "forms groups"],
      [{ measure: "count", group: { ...group, most: "1; DROP" } }, "syntax"],
      [
        { measure: "count", group, second: { ...group, direction: "; DROP" } },
        "the direction",
      ],
    ] as const) {
      expect(
        acting(
          "reader",
          `SELECT app.base_entry_chart('${place.table}', '${JSON.stringify(request)}');`,
        ),
        JSON.stringify(request),
      ).toContain(reason);
    }
    // A value is only ever compared.
    for (const values of [["' OR true --"], [{ a: 1 }], [[]]]) {
      expect(
        acting(
          "reader",
          page(place.table, { filter: [{ field: name, op: "eq", values }] }),
        ),
      ).toContain("found 0");
    }
    for (const statement of [
      `SELECT app.base_filter_sql('${place.table}', '{}', '{}');`,
      "SELECT * FROM app.base_filter_conditions('{}');",
      "SELECT app.base_linked_filled_sql(NULL);",
      `SELECT app.base_matching_sql('e', '${number}', 'number', '', 'eq', '[]', '', 'UTC', '{}');`,
      `SELECT app.base_group_sql('${place.table}', '{}', '{}', 'o');`,
      `SELECT app.base_zone('${place.table}');`,
      `SELECT app.count_hidden_in_groups(NULL, '${place.table}', '{}', '', '', '{}', '{}', NULL);`,
      `SELECT app.base_value_sql('${number}', 'number');`,
      `SELECT app.base_option_order('${field.single_select}');`,
      `SELECT app.base_linked_fields('${place.table}', '{}');`,
      "SELECT app.base_linked_rows_sql(NULL, false);",
      "SELECT app.base_linked_targets_sql(NULL, '', false);",
      "SELECT app.base_linked_values_sql(NULL, false);",
      "SELECT app.base_linked_joins('{}', '');",
      `SELECT app.base_link_name_sql('${place.table}');`,
      "SELECT app.join_without_loops();",
    ]) {
      expect(acting("reader", statement), statement).toContain(
        "permission denied",
      );
    }
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry WHERE table_id = '${place.table}'`,
      ),
    ).toBe("6");
  });
});

describe("over the API", () => {
  const get = async (
    path: string,
    query: Record<string, string> = {},
    at = place,
  ) => {
    const url = new URL(
      `/api/v1/bases/${at.base}/tables/${at.table}/${path}?${new URLSearchParams(query)}`,
      baseUrl,
    );
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token.token}` },
    });
    const text = await response.text();
    return {
      status: response.status,
      body:
        query.format === "toon" && response.ok
          ? path === "entries"
            ? expandEntries(decode(text))
            : decode(text)
          : JSON.parse(text),
    };
  };
  const of = (fieldId: string) => `values.${fieldId}`;

  it("lists with filter, order, fields and cursor, as JSON and TOON", async () => {
    const { number, single_select: one } = field;
    const query = {
      filter: JSON.stringify({
        [number]: { gte: 0, ne: 10 },
        [field.name]: { contains: ["%", "ÄPFEL"] },
      }),
      sort: `${of(one)},${of(number)}`,
      order: "asc,desc",
      fields: `id,${of(number)}`,
      limit: "2",
    };
    const first = await get("entries", query);
    expect(first).toEqual({
      status: 200,
      body: {
        data: [
          { id: entries[5], name: "äpfel", values: { [number]: 0.2 } },
          { id: entries[0], name: "100 % sicher", values: { [number]: 0 } },
        ],
        nextCursor: expect.any(String),
      },
    });
    expect((await get("entries", { ...query, format: "toon" })).body).toEqual(
      first.body,
    );
    const cursor = first.body.nextCursor;
    expect((await get("entries", { ...query, cursor })).body).toEqual({
      data: [{ id: entries[3], name: "It's ÄPFEL", values: { [number]: 0.1 } }],
      nextCursor: null,
    });
    // Of another order, another table and no order at all.
    for (const [other, at] of [
      [{ ...query, order: "asc" }, place],
      [{ limit: "2" }, place],
      [{}, elsewhere],
    ] as const) {
      expect(await get("entries", { ...other, cursor }, at)).toMatchObject({
        status: 400,
        body: { error: { code: "invalid_request", field: "cursor" } },
      });
    }
    const foreign = encodeCursor({
      table: elsewhere.table,
      order: "",
      keys: [],
      position: "1",
      id: randomUUID(),
    });
    expect((await get("entries", { cursor: foreign })).status).toBe(400);
    const plain = await get("entries", { limit: "1" });
    expect(Object.keys(plain.body.data[0]).sort()).toEqual([
      "id",
      "name",
      "values",
      "version",
    ]);
  });

  it("summarizes as JSON and TOON", async () => {
    const { number, date } = field;
    const query = {
      filter: JSON.stringify({ [date]: { ne: null } }),
      groupBy: of(date),
      interval: "month",
      summarize: of(number),
    };
    const result = await get("entries/summary", query);
    expect(result).toEqual({
      status: 200,
      body: {
        count: 3,
        summary: {
          [number]: { filled: 3, sum: 7.5, average: 2.5, min: -2.5, max: 10 },
        },
        groups: [
          {
            value: "2027-01",
            count: 2,
            summary: {
              [number]: { filled: 2, sum: 10, average: 5, min: 0, max: 10 },
            },
          },
          {
            value: "2027-02",
            count: 1,
            summary: {
              [number]: {
                filled: 1,
                sum: -2.5,
                average: -2.5,
                min: -2.5,
                max: -2.5,
              },
            },
          },
        ],
        moreGroups: false,
      },
    });
    expect(
      (await get("entries/summary", { ...query, format: "toon" })).body,
    ).toEqual(result.body);
  });

  it("takes a filter with 'or' for the list and the summary", async () => {
    const filter = JSON.stringify({
      match: "any",
      conditions: [
        { fieldId: field.number, comparison: "eq", values: [10] },
        {
          match: "all",
          conditions: [
            { fieldId: field.checkbox, comparison: "eq", values: [false] },
            { fieldId: field.number, comparison: "gt", values: [0] },
          ],
        },
      ],
    });
    const found = await get("entries", { filter, fields: "id" });
    expect(found.body.data.map(({ id }: { id: string }) => id)).toEqual([
      entries[1],
      entries[5],
    ]);
    expect((await get("entries/summary", { filter })).body.count).toBe(2);
    expect(
      await get("entries", { filter: filter.replace("any", "none") }),
    ).toMatchObject({
      status: 400,
      body: { error: { field: "filter.match" } },
    });
  });

  it("takes 20 conditions and names the wrong one", async () => {
    const wide = await setup();
    const numbers: string[] = [];
    for (let n = 0; n < 20; n++) numbers.push(await addField(wide, "number"));
    await addEntries(wide, [
      Object.fromEntries(numbers.map((id) => [id, 5])),
      Object.fromEntries(numbers.map((id, n) => [id, n === 19 ? 9 : 5])),
    ]);
    const conditions = Object.fromEntries(
      numbers.map((id) => [id, { gte: 1, lte: 5 }]),
    );
    const found = await get(
      "entries",
      { filter: JSON.stringify(conditions) },
      wide,
    );
    expect(found.status).toBe(200);
    expect(found.body.data).toHaveLength(1);
    for (const path of ["entries", "entries/summary"]) {
      const wrong = await get(
        path,
        { filter: JSON.stringify({ ...conditions, [numbers[7]!]: "5" }) },
        wide,
      );
      expect(wrong).toMatchObject({
        status: 400,
        body: {
          error: {
            code: "invalid_request",
            field: "filter",
            message: `'${numbers[7]}': Expected a number.`,
          },
        },
      });
    }
  });

  it("does not know the table of somebody else", async () => {
    const at = { ...place, base: randomUUID() };
    for (const path of ["entries", "entries/summary"]) {
      expect((await get(path, {}, at)).status).toBe(404);
    }
  });
});
