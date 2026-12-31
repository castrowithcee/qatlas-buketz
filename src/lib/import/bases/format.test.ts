import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cutEntries, parsePart } from "./cut";
import {
  BASE_FORMAT,
  baseExportSchema,
  baseFormatSchema,
  checkEntry,
  collectLeftOut,
  entrySchema,
  keyOf,
  lacksViews,
  linkEnds,
  structureSchema,
  type BaseFile,
} from "./format";
import {
  MAX_BASE_ENTRIES,
  MAX_ENTRY_BYTES,
  MAX_FIELD_OPTIONS,
  MAX_STRUCTURE_BYTES,
  MAX_TABLE_VIEWS,
} from "./rules";

// As a file of today, tests/compat reads it as it is.
const sample = Buffer.from(
  readFileSync("tests/compat/import-base/v1.json", "utf8").replace(
    "buketz-base",
    BASE_FORMAT,
  ),
);
const file = () => JSON.parse(sample.toString()) as BaseFile;
/** The first thing that is wrong about the sample after a change. */
function issueOf(change: (file: BaseFile) => void) {
  const changed = file();
  change(changed);
  const issue = baseFormatSchema.safeParse(changed).error?.issues[0];
  return issue && issue.path.join(".");
}
const cut = (text: string) => {
  const bytes = Buffer.from(text);
  const { rest, entries } = cutEntries(bytes);
  return {
    rest: parsePart(rest),
    entries: entries.map(({ table, start, end }) => [
      table,
      parsePart(bytes.subarray(start, end)),
    ]),
  };
};
const refusal = (text: string | Buffer) => {
  try {
    cutEntries(Buffer.from(text));
  } catch (error) {
    return error;
  }
};

describe("the entries of a file", () => {
  it("are cut out one by one, and the rest is parsed without them", () => {
    const whole = file();
    const { rest, entries } = cut(sample.toString());
    expect(entries).toEqual(
      whole.tables.flatMap((table, index) =>
        table.entries.map((entry) => [index, entry]),
      ),
    );
    for (const table of whole.tables) table.entries = [];
    expect(rest).toEqual(whole);
    expect(structureSchema.safeParse(rest).success).toBe(true);
  });

  it("are only those of a table, whatever texts and other lists hold", () => {
    const text = `{"entries":[{"a":1}],"base":{"tables":[{"entries":[1]}]},"x":"\\"tables\\":[{\\"entries\\":[{}]}]\\\\",
      "tables" : [ {"fields":[{"entries":[{}]}],"name":"]}{[\\"","entries" : [ {"v":"}],{"} , {"v":[{}]} ]}, {}, {"entries":[]} ]}`;
    const { rest, entries } = cut(text);
    expect(entries).toEqual([
      [0, { v: "}],{" }],
      [0, { v: [{}] }],
    ]);
    const all = JSON.parse(text);
    all.tables[0].entries = [];
    expect(rest).toEqual(all);
  });

  it("come without the lists that no import takes, however long these are", () => {
    const long = `[{"entries":[1],"a":"]${"x".repeat(MAX_STRUCTURE_BYTES)}"}]`;
    const text = `{"apps":${long},"tables":[{"comments":${long},"entries":[{"id":"1"}]},{"comments":[ ]}],"base":{"apps":[1]}}`;
    const { rest, entries, leftOut } = cutEntries(Buffer.from(text));
    expect(entries).toHaveLength(1);
    expect(leftOut).toEqual(["apps", "tables.comments"]);
    expect(parsePart(rest)).toEqual({
      apps: [],
      tables: [{ comments: [], entries: [] }, { comments: [] }],
      base: { apps: [1] },
    });
  });

  it.each([
    ["a list that never ends", '{"tables":[{"entries":[{}'],
    ["a missing comma", '{"tables":[{"entries":[{}{}]}]}'],
    ["an entry that is no object", '{"tables":[{"entries":[1]}]}'],
    ["a comma at the end", '{"tables":[{"entries":[{},]}]}'],
    ["a text that never ends", '{"tables":[{"entries":[{"a":"b\\"}]}]}'],
    ["two lists of a table", '{"tables":[{"entries":[],"entries":[{}]}]}'],
    ["two lists of tables", '{"tables":[],"tables":[]}'],
    ["nothing but brackets", "[".repeat(1000)],
  ])("are refused for %s", (_, text) => {
    expect(refusal(text)).toMatchObject({
      code: expect.stringMatching(/^invalid_/),
    });
  });

  it("have limits that hold before anything is parsed", () => {
    const list = (entries: string) =>
      `{"tables":[{"id":"t","entries":[${entries}]}]}`;
    expect(refusal(list("{},".repeat(MAX_BASE_ENTRIES) + "{}"))).toMatchObject({
      code: "too_large",
      path: [],
    });
    expect(
      refusal(list(`{},{"a":"${"x".repeat(MAX_ENTRY_BYTES)}"}`)),
    ).toMatchObject({
      code: "too_large",
      path: ["tables", 0, "entries", 1],
    });
    expect(
      refusal(`{"persons":[${"{},".repeat(MAX_STRUCTURE_BYTES / 3)}{}]}`),
    ).toMatchObject({ code: "too_large" });
  });

  it("read escaped names of properties as nothing that is known", () => {
    const { rest, entries } = cut(
      '{"tables":[{"entri\\u0065s":[{"id":"1"}]}]}',
    );
    expect(entries).toEqual([]);
    expect(structureSchema.safeParse(rest).success).toBe(false);
  });
});

describe("the format", () => {
  it("takes the sample, and more properties without another version", () => {
    expect(issueOf(() => {})).toBeUndefined();
    const more = file() as unknown as Record<string, unknown> & BaseFile;
    Object.assign(more.tables[0]!, { views: [{ id: "v" }] });
    Object.assign(more.tables[0]!.fields[0]!, { width: 3 });
    Object.assign(more.tables[0]!.entries[0]!, { locked: true });
    more.theme = "dark";
    Object.assign(more.tables[0]!.entries[0]!, { attachments: 7 });
    more.apps = [];
    more.webhooks = null as never;
    more.automations = "any" as never;
    // Whatever is in what no import takes, nothing of it refuses the file.
    for (const { entries } of more.tables) {
      for (const entry of entries) entrySchema.parse(entry);
    }
    const parsed = structureSchema.parse({
      ...more,
      tables: more.tables.map((table) => ({ ...table, entries: [] })),
    });
    expect(parsed.tables[0]!.views).toEqual([]);
    expect(lacksViews(more, parsed.tables)).toBe(true);
    expect(parsed).not.toHaveProperty("automations");
    const names = { unknown: new Set<string>(), notTaken: new Set<string>() };
    collectLeftOut(more, "", names);
    expect([...names.unknown]).toEqual([
      "fields.width",
      "entries.locked",
      "theme",
    ]);
    expect([...names.notTaken]).toEqual(["entries.attachments", "automations"]);
  });

  it("takes the views that are as described, each once and only so many", () => {
    const view = (id: string, more: object = {}) => ({
      ...{ id, name: id, shared: true, own: false, presentation: "chart" },
      ...{ options: {}, ...more },
    });
    const read = (views: unknown) => {
      const own = file();
      Object.assign(own.tables[0]!, { views });
      const { tables } = structureSchema.parse({
        ...own,
        tables: own.tables.map((table) => ({ ...table, entries: [] })),
      });
      const ids = tables[0]!.views?.map(({ id }) => id);
      return [ids, lacksViews(own, tables)];
    };
    expect(read([view("a"), view("b")])).toEqual([["a", "b"], false]);
    const wrong = [7, view("a"), view("a"), view("b", { options: 1 })];
    expect(read(wrong)).toEqual([["a"], true]);
    expect(read([view("c", { presentation: "map" })])).toEqual([[], true]);
    const [many, lacks] = read(
      Array.from({ length: MAX_TABLE_VIEWS + 1 }, (_, n) => view(`v${n}`)),
    );
    expect([(many as string[]).length, lacks]).toEqual([MAX_TABLE_VIEWS, true]);
    for (const none of [undefined, "x", {}]) expect(read(none)[1]).toBe(false);
  });

  it("keeps nothing that the database cannot hold", () => {
    const own = file();
    const view = (id: string, options: object) => ({
      ...{ id, name: id, shared: true, own: false, presentation: "table" },
      options,
    });
    const deep = Array.from({ length: 50 }).reduce<object>(
      (inside) => ({ inside }),
      {},
    );
    for (const bad of ["\0", "\ud83d", "a\udc00"]) {
      own.base.timeZone = bad;
      own.tables[0]!.fields[0]!.label = bad;
      Object.assign(own.tables[0]!, {
        views: [
          view("good", { filter: { conditions: [{ values: ["🙂"] }] } }),
          view("value", { filter: { conditions: [{ values: [bad] }] } }),
          view("key", { widths: { [bad]: 1 } }),
          view("deep", deep),
          { ...view("name", {}), name: `a${bad}b` },
          view(`id${bad}`, {}),
        ],
      });
      const structure = structureSchema.parse({
        ...own,
        tables: own.tables.map((table) => ({ ...table, entries: [] })),
      });
      expect(structure.base.timeZone).toBeUndefined();
      expect(structure.tables[0]!.fields[0]!.label).toBeUndefined();
      expect(structure.tables[0]!.views?.map(({ id }) => id)).toEqual(["good"]);
    }
  });

  it("limits an import, not what an export holds", () => {
    const large = file();
    const [option] = large.tables[0]!.fields[7]!.options!;
    large.tables[0]!.fields[7]!.options = Array.from(
      { length: MAX_FIELD_OPTIONS + 1 },
      (_, n) => ({ ...option!, id: `z${n}` }),
    );
    expect(baseFormatSchema.safeParse(large).success).toBe(false);
    expect(baseExportSchema.safeParse(large).success).toBe(true);
  });

  it.each<[string, (file: BaseFile) => void, string]>([
    [
      "a table twice",
      ({ tables }) => void (tables[1]!.id = "geraete"),
      "tables.1.id",
    ],
    [
      "a field twice",
      ({ tables }) => void (tables[0]!.fields[1]!.id = "name"),
      "tables.0.fields.1.id",
    ],
    [
      "an id with spaces around it",
      ({ tables }) => void (tables[0]!.id = " a"),
      "tables.0.id",
    ],
    [
      "a link to no table",
      ({ tables }) => void (tables[0]!.fields[16]!.link!.table = "x"),
      "tables.0.fields.16.link.table",
    ],
    [
      "another side that leads elsewhere",
      ({ tables }) =>
        void (tables[0]!.fields[16]!.link!.otherSide = "ausleihen"),
      "tables.0.fields.16.link.otherSide",
    ],
    [
      "a lookup through no link",
      ({ tables }) => void (tables[0]!.fields[21]!.lookup!.link = "name"),
      "tables.0.fields.21.lookup.link",
    ],
    [
      "a lookup of an unknown field",
      ({ tables }) => void (tables[0]!.fields[21]!.lookup!.field = "x"),
      "tables.0.fields.21.lookup.field",
    ],
    [
      "a path out of the archive",
      ({ files }) => void (files[0]!.path = "files/../../x"),
      "files.0.path",
    ],
    [
      "an address of another kind",
      ({ files }) => void (files[1]!.address = "javascript:alert(1)"),
      "files.1.address",
    ],
    [
      "a character that cannot be stored",
      ({ tables }) => void (tables[0]!.entries[0]!.values.name = "a\0"),
      "tables.0.entries.0.values.name",
    ],
  ])("refuses %s", (_, change, path) => {
    expect(issueOf(change)).toBe(path);
  });

  it("knows the fields that an entry may name and lists of ids for links", () => {
    const { fields } = file().tables[1]!;
    const known = new Map(fields.map((field) => [field.id, field]));
    const check = (values: object, more = {}) =>
      checkEntry(known, entrySchema.parse({ id: "1", values, ...more }));
    expect(check({ geraet: ["g1"], dauer: "x" })).toBeNull();
    expect(check({ geraet: null })).toBeNull();
    expect(check({ geraet: "g1" })?.path).toEqual(["values", "geraet"]);
    expect(check({ geraet: [{ name: "A" }] })?.path).toEqual([
      "values",
      "geraet",
    ]);
    expect(check({ constructor: 1 })?.path).toEqual(["values", "constructor"]);
    expect(check({}, { hidden: { x: 1 } })?.path).toEqual(["hidden", "x"]);
  });

  it("gives both sides of a link one number, whichever names the other", () => {
    const { tables } = file();
    delete tables[1]!.fields[2]!.link!.otherSide;
    const ends = linkEnds(tables);
    const one = ends.get(keyOf("geraete", "ausleihen"));
    expect(one).toEqual({
      link: 15,
      outgoing: true,
      table: "leihe",
      otherMultiple: false,
    });
    expect(ends.get(keyOf("leihe", "geraet"))).toEqual({
      link: 15,
      outgoing: false,
      table: "geraete",
      otherMultiple: true,
    });
    expect(ends.get(keyOf("geraete", "zubehoer"))).toMatchObject({
      outgoing: true,
      otherMultiple: true,
    });
    expect(ends.has(keyOf("geraete", "lager"))).toBe(false);
  });
});
