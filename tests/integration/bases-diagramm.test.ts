import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseView,
  chartGroup,
  createBase,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  createBaseView,
  findBaseEntryOffset,
  listBaseEntries,
  listBaseFields,
  previewBaseConversion,
  previewBaseFieldDeletion,
  readBaseChart,
  readBaseEntries,
  resolveBaseView,
  summarizeBaseEntries,
  writeBaseEntries,
  type BaseChart,
  type BaseFilter,
  type BaseGroupValue,
} from "@/lib/bases";
import { CHART_KINDS } from "@/lib/bases/rules";
import {
  baseViewOptionsSchema,
  chartQuery,
  entryField,
  withChart,
} from "@/lib/bases/view-options";
import { withSharedTransaction } from "@/lib/db";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psqlSession } from "./stack";

// What a chart of the entries of a table draws, each number against the entries behind it. The operations run
// against the runtime role through psql-db.ts, the contract over HTTP.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "reader", // sees the base, but not the one that is linked
  "plain", // member of the workspace without a role in the base
  "stranger", // of no workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const tokens = { manager: createApiTokenValue(), plain: createApiTokenValue() };
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const manager = actor("manager");
const reader = actor("reader");
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const ALL = { limit: 500, after: null };

function got<R extends { status: string }, S extends R["status"]>(
  result: R,
  status: S,
) {
  expect(result, JSON.stringify(result)).toMatchObject({ status });
  return result as Extract<R, { status: S }>;
}

type Table = { base: string; id: string; name: string };
/** A table in a base of its own, whose first field is name. */
async function newTable(isSeen = true): Promise<Table> {
  const { base } = got(
    await createBase(manager, ws.own, { name: `B ${randomUUID()}` }),
    "created",
  );
  if (isSeen) {
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base.id}', '${ws.own}', 'base', '${ids.reader}', ${role("project_viewer")});`);
  }
  const { table } = got(
    await createBaseTable(manager, base.id, { name: "T" }),
    "created",
  );
  const fields = await listBaseFields(manager, base.id, table.id, ALL);
  return { base: base.id, id: table.id, name: fields!.items[0]!.id };
}
const addField = async (
  { base, id }: Table,
  input: Omit<Parameters<typeof createBaseField>[3], "name">,
) =>
  got(
    await createBaseField(manager, base, id, {
      name: input.type,
      ...input,
    } as Parameters<typeof createBaseField>[3]),
    "created",
  ).field.id;
async function addOptions({ base, id }: Table, field: string, count: number) {
  const made: string[] = [];
  for (let n = 1; n <= count; n++) {
    const input = { name: `Option ${n}`, color: "gray" } as const;
    const { option } = got(
      await createBaseFieldOption(manager, base, id, field, input),
      "created",
    );
    made.push(option.id);
  }
  return made;
}
async function addEntries({ base, id }: Table, all: object[]) {
  const written = got(
    await writeBaseEntries(
      manager,
      base,
      id,
      all.map((values) => ({ values: { ...values } })),
    ),
    "written",
  );
  return written.results.map((result) => {
    if (!("id" in result)) throw new Error(JSON.stringify(result));
    return result.id;
  });
}

type Amount = { count: number; amount: number | null };

/**
 * The chart that these options show, after each of its numbers was compared with the entries that readBaseEntries
 * reads behind it.
 */
const draw = (
  table: Table,
  options: object,
  { who = reader, filter }: { who?: Actor; filter?: BaseFilter } = {},
): Promise<BaseChart> =>
  withSharedTransaction(who, async () => {
    const at = [who, table.base, table.id] as const;
    const fields = (await listBaseFields(...at, ALL))!.items.map(entryField);
    const { value, groupBy } = chartQuery(
      withChart(baseViewOptionsSchema.parse(options), fields, "chart"),
    );
    const chart = got(
      await readBaseChart(...at, { value, groupBy, filter }),
      "ok",
    );
    const check = async (
      { count, amount }: Amount,
      group: BaseGroupValue[],
    ) => {
      const values: unknown[] = [];
      let read = 0;
      for (let offset = 0; ; offset += 200) {
        const { items } = got(
          await readBaseEntries(...at, { filter, group, offset, limit: 200 }),
          "ok",
        );
        read += items.length;
        for (const entry of items) {
          if ("fieldId" in value) values.push(entry.values[value.fieldId]);
        }
        if (items.length < 200) break;
      }
      const numbers = values.filter((one) => typeof one === "number");
      const sum = numbers.reduce((all, one) => all + one, 0);
      const label = JSON.stringify([options, group]).slice(0, 600);
      expect(count, label).toBe(read);
      if (value.summary === "count") expect(amount, label).toBe(read);
      else if (numbers.length === 0) expect(amount, label).toBeNull();
      else {
        expect(amount, label).toBeCloseTo(
          value.summary === "sum" ? sum : sum / numbers.length,
          6,
        );
      }
    };
    await check(chart, []);
    const [first, second] = groupBy;
    const { groups, secondGroups } = chart;
    const bySecond = secondGroups.map((part) =>
      chartGroup(second!, secondGroups, part),
    );
    for (const [n, part] of secondGroups.entries()) {
      await check(part, [bySecond[n]!]);
    }
    // Of many groups the first ones, the empty one and the rest.
    for (const part of [...groups.slice(0, 5), ...groups.slice(5).slice(-3)]) {
      const group = chartGroup(first!, groups, part);
      await check(part, [group]);
      for (const [n, cell] of (part.split ?? []).entries()) {
        await check(cell, [group, bySecond[n]!]);
      }
    }
    return chart;
  });
const amounts = (parts: BaseChart["groups"]) =>
  parts.map(({ name, value, combined, amount }) => [
    combined ? `rest of ${combined}` : (name ?? value),
    amount,
  ]);

const count = { summary: "count" } as const;
const sumOf = (fieldId: string) => ({ summary: "sum", fieldId }) as const;
const averageOf = (fieldId: string) =>
  ({ summary: "average", fieldId }) as const;

/** The table that most tests draw. */
let wines: Table;
let growers: Table; // in a base that the reader does not see
let amount = "";
let day = "";
let kind = "";
let tags = "";
let made = "";
let twice = ""; // a formula that the entries keep
let live = ""; // one that is calculated while reading
let grower = ""; // link to the growers
let price = ""; // lookup through it
let near = ""; // link within the table
let red = "";
let white = "";
let tag: string[] = [];

beforeAll(async () => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-diagramm-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Diagramm 1 ${run}'), ('${ws.other}', 'Diagramm 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["manager", "reader", "plain"] as const).map((n) => member(ws.own, n, "member")).join(",")},
  ${member(ws.other, "outsider", "admin")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.manager}', 'diagramm ${run}', '${tokens.manager.hash}', '${tokens.manager.displayPrefix}'),
  ('${ids.plain}', 'diagramm ${run}', '${tokens.plain.hash}', '${tokens.plain.displayPrefix}');`);

  growers = await newTable(false);
  const cost = await addField(growers, { type: "number" });
  const [north, south] = await addEntries(growers, [
    { [growers.name]: "Nord", [cost]: 5 },
    { [growers.name]: "Süd", [cost]: 7 },
  ]);
  wines = await newTable();
  amount = await addField(wines, { type: "number" });
  day = await addField(wines, { type: "date" });
  kind = await addField(wines, { type: "single_select" });
  tags = await addField(wines, { type: "multi_select" });
  made = await addField(wines, { type: "created_at" });
  twice = await addField(wines, {
    type: "formula",
    formula: "{number} * 2",
  });
  live = await addField(wines, {
    type: "formula",
    formula: "IF(NOW() > DATE(2000, 1, 1), {number} * 3, 0)",
  });
  const to = (tableId: string) =>
    ({
      type: "link",
      link: { kind: "entry", tableId, multiple: true },
    }) as const;
  grower = await addField(wines, to(growers.id));
  price = await addField(wines, {
    type: "lookup",
    lookup: { linkFieldId: grower, aggregation: "sum", fieldId: cost },
  });
  near = await addField(wines, to(wines.id));
  [red, white] = (await addOptions(wines, kind, 2)) as [string, string];
  tag = await addOptions(wines, tags, 12);
  await addEntries(wines, [
    {
      [wines.name]: "a",
      [amount]: 10,
      [day]: "2026-12-28",
      [kind]: red,
      [tags]: tag.slice(0, 2),
      [grower]: [north, south],
    },
    {
      [wines.name]: "b",
      [amount]: -4.5,
      [day]: "2027-01-03",
      [kind]: white,
      [tags]: tag,
      [grower]: [north],
    },
    {
      [wines.name]: "c",
      [amount]: 0,
      [day]: "2027-01-04",
      [kind]: white,
      [tags]: tag.slice(8),
    },
    { [wines.name]: "d", [day]: "2024-12-30", [kind]: red },
    { [wines.name]: "e", [amount]: 3 },
    {},
  ]);
}, 120_000);

afterAll(() =>
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN ('${ids.manager}', '${ids.plain}'));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

describe("a chart", () => {
  it("of every kind has the numbers of the entries behind it", async () => {
    const wanted = {
      count: [2, 2, 2],
      // Amounts below 0 stay what they are.
      sum: [10, -4.5, 3],
      average: [10, -2.25, 3],
    };
    for (const kindOf of CHART_KINDS) {
      for (const value of [count, sumOf(amount), averageOf(amount)]) {
        const chart = await draw(wines, { chart: { kind: kindOf, value } });
        expect(chart).toMatchObject({
          count: 6,
          amount: { count: 6, sum: 8.5, average: 2.125 }[value.summary],
          secondGroups: [],
        });
        // Without a choice by the first single select.
        const [first, second, none] = wanted[value.summary];
        expect(amounts(chart.groups), kindOf).toEqual(
          kindOf === "number"
            ? []
            : [
                [red, first],
                [white, second],
                [null, none],
              ],
        );
      }
    }
  });

  it("divides each group by a second one, whose rest counts an entry once", async () => {
    const chart = await draw(wines, {
      group: { fieldId: kind },
      chart: {
        kind: "column",
        value: sumOf(amount),
        secondGroup: { fieldId: tags },
      },
    });
    // The first two come to the most, all others to the same.
    expect(amounts(chart.secondGroups)).toEqual([
      ...tag.slice(0, 2).map((id) => [id, 5.5]),
      ...tag.slice(2, 8).map((id) => [id, -4.5]),
      [null, 3],
      ["rest of 4", -4.5],
    ]);
    expect(
      chart.groups.map(({ split }) => split!.map(({ count }) => count)),
    ).toEqual([
      [1, 1, 0, 0, 0, 0, 0, 0, 1, 0],
      [1, 1, 1, 1, 1, 1, 1, 1, 0, 2],
      [0, 0, 0, 0, 0, 0, 0, 0, 2, 0],
    ]);
    expect(chart.groups[0]!.split!.at(-1)).toEqual({ count: 0, amount: null });
  });

  it("goes by every type of field, turned around as well", async () => {
    for (const fieldId of [wines.name, amount, day, made, twice, live, near]) {
      const secondGroup = { fieldId: fieldId === made ? live : tags };
      const chart = await draw(wines, {
        group: { fieldId, descending: true },
        chart: { kind: "bar", value: sumOf(live), secondGroup },
      });
      expect(chart.amount).toBe(25.5);
      expect(chart.groups.reduce((all, one) => all + one.count, 0)).toBe(6);
    }
    const down = await draw(wines, {
      group: { fieldId: twice, descending: true },
      chart: { kind: "bar", value: count },
    });
    // Without a number it is 0 like in every formula.
    expect(amounts(down.groups)).toEqual([
      [20, 1],
      [6, 1],
      [0, 3],
      [-9, 1],
    ]);
  });

  it("has the entries of its filter alone", async () => {
    const filter: BaseFilter = {
      match: "any",
      conditions: [
        { fieldId: kind, comparison: "eq", values: [red] },
        { fieldId: live, comparison: "gt", values: [0] },
      ],
    };
    const options = {
      group: { fieldId: tags },
      chart: { kind: "bar", value: averageOf(amount) },
    };
    const chart = await draw(wines, options, { filter });
    expect(chart).toMatchObject({ count: 3, amount: 6.5 });
    expect(amounts(chart.groups)).toEqual([
      [tag[0], 10],
      [tag[1], 10],
      [null, 3],
    ]);
  });

  it("without any entries has no groups and no amount but the count", async () => {
    const filter: BaseFilter = {
      match: "all",
      conditions: [{ fieldId: wines.name, comparison: "eq", values: ["z"] }],
    };
    const none = { groups: [], secondGroups: [], count: 0 };
    const empty = await newTable();
    for (const [table, value, amounts] of [
      [wines, sumOf(amount), null],
      [wines, averageOf(live), null],
      [wines, count, 0],
      [empty, count, 0],
    ] as const) {
      const options = {
        group: { fieldId: table.name },
        chart: { kind: "line", value, secondGroup: { fieldId: table.name } },
      };
      expect(
        await draw(table, options, {
          filter: table === wines ? filter : undefined,
        }),
      ).toMatchObject({
        ...none,
        amount: amounts,
      });
    }
  });

  it("refuses what has no sum and what forms no groups", async () => {
    const at = [reader, wines.base, wines.id] as const;
    const by = (fieldId: string, interval?: "week") => ({
      fieldId,
      interval,
      most: 5,
    });
    for (const [value, ...groupBy] of [
      [sumOf(kind)],
      [averageOf(day)],
      [sumOf(growers.name)],
      [count, by(growers.name)],
      [count, by(kind, "week")],
      [count, by(kind), by(randomUUID())],
    ] as const) {
      expect(
        await readBaseChart(...at, { value, groupBy: [...groupBy] }),
        JSON.stringify([value, groupBy]),
      ).toMatchObject({ status: "invalid", field: "chart" });
    }
  });
});

describe("many groups", () => {
  let many: Table;
  let number = "";
  let date = "";
  let link = "";
  beforeAll(async () => {
    many = await newTable();
    number = await addField(many, { type: "number" });
    date = await addField(many, { type: "date" });
    link = await addField(many, {
      type: "link",
      link: { kind: "entry", tableId: many.id, multiple: true },
    });
    const start = Date.UTC(2026, 0, 1);
    // From -60 to 139, one a day.
    const all = await addEntries(many, [
      ...Array.from({ length: 200 }, (_, n) => ({
        [many.name]: `N${n}`,
        [number]: n - 60,
        [date]: new Date(start + n * 86_400_000).toISOString().slice(0, 10),
      })),
      // Among the lowest ones, but of the rest.
      { [many.name]: "N60", [number]: 40 },
    ]);
    await addEntries(many, [
      { [number]: 1, [link]: all.slice(0, 120) },
      { [number]: 7, [link]: all.slice(100, 160) },
    ]);
  }, 60_000);

  it("become one rest, but for those that come to the most", async () => {
    const options = (value: object, kindOf = "bar") => ({
      group: { fieldId: many.name },
      chart: { kind: kindOf, value },
    });
    const summed = await draw(many, options(sumOf(number)));
    expect(summed.groups).toHaveLength(52);
    expect(summed.groups[0]).toMatchObject({ value: "N150", amount: 90 });
    expect(summed.groups.at(-2)).toMatchObject({ value: null, amount: 8 });
    // -60 to 89, and 40.
    expect(summed.groups.at(-1)).toEqual({
      value: null,
      combined: 150,
      count: 151,
      amount: 2175 + 40,
    });
    // The average of its entries, not of the averages of its groups.
    const average = await draw(many, options(averageOf(number)));
    expect(average.groups.at(-1)!.amount).toBeCloseTo(2215 / 151, 6);
    const ring = await draw(many, options(sumOf(number), "ring"));
    expect(ring.groups).toHaveLength(10);
    expect(ring.groups.at(-1)).toMatchObject({ combined: 192, count: 193 });
  });

  it("of dates keep the latest ones", async () => {
    const chart = await draw(many, {
      group: { fieldId: date, interval: "day" },
      chart: { kind: "line", value: sumOf(number) },
    });
    // The 200th day of the year is the last one.
    expect(chart.groups.at(-3)).toMatchObject({ value: "2026-07-19" });
    expect(chart.groups[0]).toMatchObject({ value: "2026-05-31" });
    expect(chart.groups.at(-1)).toMatchObject({ combined: 150, amount: 2175 });
  });

  it("count an entry once in the rest, in how many of them it ever is", async () => {
    const group = { fieldId: link };
    const chart = await draw(many, {
      group,
      chart: { kind: "column", value: sumOf(number), secondGroup: group },
    });
    expect(chart.groups[0]).toMatchObject({ name: expect.any(String) });
    expect(chart.groups.at(-1)).toMatchObject({
      combined: 110,
      count: 2,
      amount: 8,
    });
    expect(chart.groups.at(-1)!.split!.at(-1)).toEqual({ count: 2, amount: 8 });
  });
});

describe("periods", () => {
  const groups = async (
    table: Table,
    fieldId: string,
    interval: "day" | "week" | "month",
  ) => {
    const found = got(
      await summarizeBaseEntries(reader, table.base, table.id, {
        groupBy: { fieldId, interval },
      }),
      "ok",
    ).groups.map(({ value, count }) => [value, count]);
    const chart = await draw(table, {
      group: { fieldId, interval },
      chart: { kind: "line", value: count },
    });
    expect(chart.groups.map(({ value, count }) => [value, count])).toEqual(
      found,
    );
    return found;
  };

  it("have weeks from Monday to Sunday, across the turn of the year", async () => {
    expect(await groups(wines, day, "week")).toEqual([
      ["2025-W01", 1],
      ["2026-W53", 2],
      ["2027-W01", 1],
      [null, 2],
    ]);
  });

  it("begin at midnight in the time zone of the base, in groups, windows and filters", async () => {
    const table = await newTable();
    const field = await addField(table, { type: "created_at" });
    // Within a second of midnight in Berlin.
    const times = [
      "2026-12-31 22:59:59.999+00",
      "2026-12-31 23:00:00+00",
      "2027-01-03 22:59:59+00",
      "2027-01-03 23:00:00+00",
      "2027-06-01 21:59:59+00",
      "2027-06-01 22:00:00+00",
    ];
    const entries = await addEntries(
      table,
      times.map(() => ({})),
    );
    admin(
      entries
        .map(
          (id, n) =>
            `UPDATE app.base_entry SET created_at = '${times[n]}' WHERE id = '${id}';`,
        )
        .join("\n"),
    );
    const at = [reader, table.base, table.id] as const;
    const on = async (value: string) =>
      got(
        await listBaseEntries(...at, {
          ...ALL,
          filter: [{ fieldId: field, comparison: "eq", values: [value] }],
        }),
        "ok",
      ).items.map(({ id }) => entries.indexOf(id));

    expect(await groups(table, field, "day")).toEqual([
      ["2026-12-31", 1],
      ["2027-01-01", 1],
      ["2027-01-03", 1],
      ["2027-01-04", 1],
      ["2027-06-01", 1],
      ["2027-06-02", 1],
    ]);
    expect(await groups(table, field, "week")).toEqual([
      ["2026-W53", 3],
      ["2027-W01", 1],
      ["2027-W22", 2],
    ]);
    expect(await groups(table, field, "month")).toEqual([
      ["2026-12", 1],
      ["2027-01", 3],
      ["2027-06", 2],
    ]);
    expect(await on("2027-01-01")).toEqual([1]);
    const week = { interval: "week", value: "2027-W01" } as const;
    expect(
      await findBaseEntryOffset(...at, entries[3]!, {
        group: { fieldId: field, ...week },
      }),
    ).toEqual({ status: "ok", offset: 0 });

    const zone = { version: 1, timeZone: "UTC" };
    got(await changeBase(manager, table.base, zone), "changed");
    expect(await groups(table, field, "day")).toEqual([
      ["2026-12-31", 2],
      ["2027-01-03", 2],
      ["2027-06-01", 2],
    ]);
    expect(await on("2026-12-31")).toEqual([0, 1]);
  });
});

describe("what is hidden", () => {
  it("counts nowhere, and the answer tells how much there is", async () => {
    const options = {
      group: { fieldId: grower },
      chart: {
        kind: "bar",
        value: sumOf(price),
        secondGroup: { fieldId: grower },
      },
    };
    const all = await draw(wines, options, { who: manager });
    expect(amounts(all.groups)).toEqual([
      ["Nord", 17],
      ["Süd", 12],
      [null, null],
    ]);
    expect(all).toMatchObject({
      amount: 17,
      hidden: { value: 0, group: 0, secondGroup: 0 },
    });
    const some = await draw(wines, options);
    expect(some).toEqual({
      status: "ok",
      count: 6,
      amount: null,
      groups: [
        {
          value: null,
          name: null,
          count: 6,
          amount: null,
          split: [{ count: 6, amount: null }],
        },
      ],
      secondGroups: [{ value: null, name: null, count: 6, amount: null }],
      hidden: { value: 3, group: 3, secondGroup: 3 },
    });
  });

  it("is the whole chart for whoever does not see the base", async () => {
    const query = { value: count, groupBy: [{ fieldId: kind, most: 5 }] };
    for (const n of names) {
      const isMember = n === "manager" || n === "reader";
      const answer = await readBaseChart(actor(n), wines.base, wines.id, query);
      if (isMember) expect(answer, n).toMatchObject({ status: "ok", count: 6 });
      else expect(answer, n).toEqual({ status: "not_found" });
      // Also by the function of the database itself, without the right to anything else.
      const request = { measure: "count", group: { field: kind, most: 5 } };
      const told = psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
SELECT 'chart ' || COALESCE(app.base_entry_chart('${wines.id}', '${JSON.stringify(request)}') ->> 'count', 'none');
COMMIT;`,
      );
      expect(told, n).toContain(isMember ? "chart 6" : "chart none");
    }
    // The table of another base.
    expect(await readBaseChart(manager, growers.base, wines.id, query)).toEqual(
      { status: "not_found" },
    );
  });
});

describe("a saved view", () => {
  const at = () => [manager, wines.base, wines.id] as const;
  const chart = () => ({
    kind: "column",
    value: sumOf(amount),
    secondGroup: { fieldId: tags },
  });

  it("can be a chart, also of a table without anything chosen", async () => {
    const { view } = got(
      await createBaseView(...at(), {
        name: "Bestand",
        presentation: "chart",
        options: {},
      }),
      "created",
    );
    expect(view).toMatchObject({ presentation: "chart" });
    const options = {
      group: { fieldId: day, interval: "week" },
      chart: chart(),
    };
    const { version } = got(
      await changeBaseView(...at(), view.id, {
        version: view.version,
        options,
      }),
      "changed",
    ).view;
    const opened = await resolveBaseView(...at(), view.id);
    expect(opened).toMatchObject({ options, ignored: [] });
    expect(
      await changeBaseView(...at(), view.id, {
        version,
        options: { chart: { ...chart(), value: sumOf(day) } },
      }),
    ).toEqual({
      status: "invalid_options",
      ignored: [{ key: "chartValue", fieldId: day, value: "sum" }],
    });
  });

  it("is named before a field that it draws goes or gets another type", async () => {
    const { view } = got(
      await createBaseView(...at(), {
        name: "Summe",
        presentation: "chart",
        options: { chart: chart() },
      }),
      "created",
    );
    for (const field of [amount, tags]) {
      const { views } = got(
        await previewBaseFieldDeletion(...at(), field),
        "ok",
      );
      expect(views.map(({ id }) => id)).toContain(view.id);
    }
    const { preview } = got(
      await previewBaseConversion(...at(), amount, "text"),
      "ok",
    );
    expect(preview.views.items.find(({ id }) => id === view.id)?.parts).toEqual(
      [{ key: "chartValue", fieldId: amount, value: "sum" }],
    );
  });
});

describe("over the API", () => {
  const send = async (path: string, token = tokens.manager, body?: object) => {
    const table = `/api/v1/bases/${wines.base}/tables/${wines.id}`;
    const response = await fetch(new URL(`${table}/${path}`, baseUrl), {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token.token}`,
        ...(body && {
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const summary = (query: Record<string, string>, token = tokens.manager) =>
    send(`entries/summary?${new URLSearchParams(query)}`, token);

  it("saves a chart and tells its numbers", async () => {
    const options = {
      group: { fieldId: day, interval: "week" },
      chart: {
        kind: "column",
        value: sumOf(amount),
        secondGroup: { fieldId: kind },
      },
    };
    const saved = await send("views", tokens.manager, {
      name: "Je Woche",
      presentation: "chart",
      options,
    });
    expect(saved).toMatchObject({
      status: 201,
      body: { presentation: "chart", options },
    });
    const { group, chart } = saved.body.options;
    const filter = JSON.stringify({ [amount]: { ne: null } });
    const told = await summary({
      chart: JSON.stringify({ ...chart, group }),
      filter,
    });
    expect(told).toEqual({
      status: 200,
      body: {
        count: 4,
        summary: {},
        groups: [],
        moreGroups: false,
        chart: {
          count: 4,
          amount: 8.5,
          groups: [
            {
              value: "2026-W53",
              count: 2,
              amount: 5.5,
              split: [
                { count: 1, amount: 10 },
                { count: 1, amount: -4.5 },
                { count: 0, amount: null },
              ],
            },
            {
              value: "2027-W01",
              count: 1,
              amount: 0,
              split: [
                { count: 0, amount: null },
                { count: 1, amount: 0 },
                { count: 0, amount: null },
              ],
            },
            {
              value: null,
              count: 1,
              amount: 3,
              split: [
                { count: 0, amount: null },
                { count: 0, amount: null },
                { count: 1, amount: 3 },
              ],
            },
          ],
          secondGroups: [
            { value: red, count: 1, amount: 10 },
            { value: white, count: 2, amount: -4.5 },
            { value: null, count: 1, amount: 3 },
          ],
          hidden: {},
        },
      },
    });
    // The same as groups, which know weeks as well.
    const weeks = await summary({
      groupBy: `values.${day}`,
      interval: "week",
      summarize: `values.${amount}`,
      filter,
    });
    expect(
      weeks.body.groups.map(
        (one: { value: string; summary: Record<string, { sum: number }> }) => [
          one.value,
          one.summary[amount]!.sum,
        ],
      ),
    ).toEqual([
      ["2026-W53", 5.5],
      ["2027-W01", 0],
      [null, 3],
    ]);
  });

  it("names what is wrong and tells others nothing", async () => {
    const chart = JSON.stringify({ kind: "number", value: sumOf(kind) });
    expect(await summary({ chart })).toMatchObject({
      status: 400,
      body: { error: { field: "chart" } },
    });
    expect((await summary({ chart }, tokens.plain)).status).toBe(404);
  });
});
