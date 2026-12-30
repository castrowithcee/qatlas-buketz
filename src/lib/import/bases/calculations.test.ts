import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withCurrentName } from "@/lib/former-name";
import {
  isExport,
  type BaseFile,
  type SourceField,
  type SourceTable,
} from "./format";
import {
  newTexts,
  originKey,
  resolveBaseMapping,
  type BaseDecision,
  type TargetField,
  type TargetTable,
} from "./mapping";
import { findComparable } from "./results";
import {
  MAX_BASE_FORMULAS,
  MAX_BASE_TABLES,
  MAX_FORMULA_CHARACTERS,
  MAX_TABLE_FIELDS,
} from "./rules";

const uuid = (n: number) =>
  `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const at = (...ids: number[]) => ids.map((n) => `{#${uuid(n)}}`).join(".");
const field = (
  n: number,
  type = "text",
  more: Partial<SourceField> = {},
): SourceField => ({ id: uuid(n), name: `F${n}`, type, ...more });
const formula = (n: number, text: string, type = "number"): SourceField =>
  field(n, type, { formula: text, ownFormula: true });
const table = (id: string, fields: SourceField[]): SourceTable => ({
  ...{ id, name: id, fields, entryCount: 0 },
});
const target = (
  n: number,
  type: TargetField["type"],
  more: Partial<TargetField> = {},
): TargetField => ({
  ...{ id: uuid(n + 900), name: `F${n}`, type, required: false },
  ...{ hasDefault: false, link: null, options: [], ...more },
});

/** 1 name, 2 price, 3 link to the parts. 11 name, 12 hours of the parts. */
const things = (...more: SourceField[]) =>
  table("things", [
    field(1),
    field(2, "number"),
    field(3, "link", {
      link: { kind: "entry", multiple: true, table: "parts" },
    }),
    ...more,
  ]);
const parts = (...more: SourceField[]) =>
  table("parts", [field(11), field(12, "number"), ...more]);
const resolve = (
  tables: SourceTable[],
  decisions: BaseDecision[] = [],
  targets: TargetTable[] = [],
) =>
  resolveBaseMapping({ tables, persons: [] }, decisions, {
    tables: targets,
    persons: [],
    origins: new Map(
      targets.flatMap(({ id, fields }) => [
        [originKey("table", null, null, id), id] as const,
        ...fields.map(
          (one) =>
            [
              originKey("field", id, null, `F${one.name.slice(1)}`),
              one.id,
            ] as const,
        ),
      ]),
    ),
  });
const outcome = (...args: Parameters<typeof resolve>) => {
  const { tables } = resolve(...args);
  return (n: number) => {
    for (const { fields } of tables.values()) {
      const found = fields.get(uuid(n));
      if (found) return [found.type, ...found.entry.notices];
    }
  };
};
const skip = (n: number, of = "things"): BaseDecision => ({
  ...{ kind: "field", table: of, field: null, source: uuid(n) },
  ...{ action: "skip", target: null, type: null },
});

describe("formulas of the source", () => {
  it("come in an order in which each follows what it reads, with other ids", () => {
    const { tables, calculations } = resolve([
      things(
        formula(6, `${at(5)} + 1`),
        formula(5, `${at(2)} * SUM(${at(3, 13)}) & "${at(2)}"`, "text"),
        field(4, "lookup", {
          lookup: { link: uuid(3), aggregation: "sum", field: uuid(13) },
        }),
      ),
      parts(formula(13, `${at(12)} * 2`)),
    ]);
    const of = (id: string, n: number) => tables.get(id)!.fields.get(uuid(n))!;
    // Text plus one makes no number.
    expect(of("things", 6).type).toBe("text");
    const [own, total, hours] = [
      of("things", 5),
      of("things", 4),
      of("parts", 13),
    ];
    expect([own, total, hours].map(({ type }) => type)).toEqual([
      "formula",
      "lookup",
      "formula",
    ]);
    expect(calculations.place(hours)).toBeLessThan(calculations.place(own));
    expect(calculations.place(hours)).toBeLessThan(calculations.place(total));
    const other = calculations.translate(own, ({ source }) =>
      source.id.replace("0000", "abcd"),
    );
    // Not in a text, which only looks like a field.
    expect(other).toBe(
      `${at(2)} * SUM(${at(3, 13)})`.replaceAll("{#0000", "{#abcd") +
        ` & "${at(2)}"`,
    );
    expect(calculations.translate(own, () => null)).toBeNull();
  });

  it("stay text where they name what does not come or make no sense", () => {
    const of = outcome(
      [
        things(
          formula(5, `${at(2)} * 2`),
          formula(6, `${at(5)} + 1`),
          formula(7, `${at(77)} + 1`),
          formula(8, `${at(2)} +`),
          formula(9, `${at(3, 13)}`, "list"),
          field(10, "number", { formula: "{F2} * 2" }),
        ),
        // It changes with the time, so nothing reads it over a link.
        parts(formula(13, "TODAY()", "date")),
      ],
      [skip(2)],
    );
    for (const n of [5, 6, 7, 8, 9, 10]) {
      expect(of(n), String(n)).toEqual(["text", "formula"]);
    }
    expect(of(13)).toEqual(["formula"]);
  });

  it("stay text in a circle, over a link too, with whatever reads them", () => {
    const of = outcome([
      things(
        formula(4, `${at(5)}`),
        formula(5, `${at(4)} + 1`),
        formula(6, `${at(5)} + 1`),
        formula(7, `${at(2)} + 1`),
        formula(8, `COUNT(${at(3, 14)})`),
      ),
      parts(
        field(15, "link", {
          link: { kind: "entry", multiple: true, table: "things" },
        }),
        formula(14, `COUNT(${at(15, 8)})`),
      ),
    ]);
    for (const n of [4, 5, 6, 8, 14]) {
      expect(of(n), String(n)).toEqual(["text", "formula"]);
    }
    expect(of(7)).toEqual(["formula"]);
  });

  it("name no field whose id is there twice", () => {
    const double = parts({ ...field(2, "number"), name: "Zwei" });
    expect(outcome([things(formula(5, at(2))), double])(5)).toEqual([
      "text",
      "formula",
    ]);
  });

  it("go into a lookup only when they are kept, which is text without its link", () => {
    const lookup = (n: number, read: number) =>
      field(n, "lookup", {
        lookup: { link: uuid(3), aggregation: "sum", field: uuid(read) },
      });
    const tables = [
      things(lookup(4, 13), lookup(5, 14), formula(6, `${at(4)} + 1`)),
      parts(formula(13, `${at(12)} * 2`), formula(14, "DAY(TODAY())")),
    ];
    const of = outcome(tables);
    expect([4, 5, 6].map(of)).toEqual([
      ["lookup"],
      ["text", "lookup_as_text"],
      ["formula"],
    ]);
    const without = outcome(tables, [skip(3)]);
    expect([4, 6].map(without)).toEqual([
      ["text", "lookup_as_text"],
      ["text", "formula"],
    ]);
  });

  it("tell the names of the fields in the description, also of those left out", () => {
    const { tables } = resolve([things(formula(5, `${at(2)} * 2`))], [skip(2)]);
    const { source, formula: text } = tables
      .get("things")!
      .fields.get(uuid(5))!;
    expect(newTexts(source, text).description).toBe(
      "Formel in der Quelle: {F2} * 2",
    );
    const own = resolve([things(formula(5, `${at(2)} * 2`))]).tables;
    const calculated = own.get("things")!.fields.get(uuid(5))!;
    expect(newTexts(calculated.source, calculated.formula).description).toBe(
      "",
    );
  });

  it("are only so many, and only so many in a row", () => {
    const chains = (length: number, count: number) =>
      outcome([
        things(
          ...Array.from({ length: count }, (_, n) =>
            formula(1000 + n, n % length === 0 ? at(2) : `${at(999 + n)} + 1`),
          ),
        ),
      ]);
    const many = chains(40, MAX_BASE_FORMULAS + 1);
    expect(many(1000 + MAX_BASE_FORMULAS - 1)).toEqual(["formula"]);
    expect(many(1000 + MAX_BASE_FORMULAS)).toEqual(["text", "formula"]);
    const chain = chains(60, 60);
    expect(chain(1049)).toEqual(["formula"]);
    expect(chain(1050)).toEqual(["text", "formula"]);
    expect(chain(1059)).toEqual(["text", "formula"]);
  });

  it("have only so many characters together", () => {
    const long = `${at(2)} + 1${" ".repeat(9000)}`;
    const fits = Math.floor(MAX_FORMULA_CHARACTERS / long.length);
    const { tables, calculations } = resolve([
      things(
        ...Array.from({ length: fits + 2 }, (_, n) => formula(1000 + n, long)),
      ),
    ]);
    const { fields } = tables.get("things")!;
    const of = (n: number) => fields.get(uuid(1000 + n))!;
    expect(of(fits - 1).type).toBe("formula");
    for (const n of [fits, fits + 1]) {
      expect(of(n)).toMatchObject({
        ...{ type: "text", entry: { notices: ["formula"] } },
        formula: long.replace(at(2), "{F2}"),
      });
    }
    // Whoever asks again gets what was read before.
    const read = calculations.formula(of(0));
    expect(read).not.toBeNull();
    expect(calculations.formula(of(0))).toBe(read);
    expect(calculations.formula(of(fits))).toBeNull();
  });

  it("are found in circles at once, in the largest structure too", () => {
    const start = performance.now();
    for (const other of [0, 1]) {
      const { tables } = resolve(
        Array.from({ length: MAX_BASE_TABLES }, (_, t) => {
          const n = 1000 * (t + 1);
          return table(`t${t}`, [
            field(n),
            field(n + 1, "link", {
              link: { kind: "entry", multiple: true, table: `t${t}` },
            }),
            // Each reads itself, or two read each other.
            ...Array.from({ length: MAX_TABLE_FIELDS - 2 }, (_, i) =>
              t < 5
                ? formula(n + 2 + i, `COUNT(${at(n + 2 + (i ^ other))})`)
                : field(n + 2 + i, "lookup", {
                    lookup: {
                      ...{ link: uuid(n + 1), aggregation: "list" },
                      field: uuid(n + 2 + (i ^ other)),
                    },
                  }),
            ),
          ]);
        }),
      );
      const types = new Set(
        [...tables.values()].flatMap(({ fields }) =>
          [...fields.values()].map(({ type }) => type),
        ),
      );
      expect(types).toEqual(new Set(["text", "link"]));
    }
    // Takes a fraction of a second. One circle after the other took minutes.
    expect(performance.now() - start).toBeLessThan(20_000);
  });

  it("read no lookup through another one", () => {
    const lookup = (n: number, read: number) =>
      field(n, "lookup", {
        lookup: { link: uuid(3), aggregation: "list", field: uuid(read) },
      });
    const self = things(lookup(4, 1), lookup(5, 4), formula(6, at(5), "list"));
    self.fields[2]!.link!.table = "things";
    expect([4, 5, 6].map(outcome([self]))).toEqual([
      ["lookup"],
      ["text", "lookup_as_text"],
      ["text", "formula"],
    ]);
  });

  it("stay as they are in the base, and tell when that is another one", () => {
    const source = things(formula(5, `${at(2)} * 2`));
    const own = (text: string) => {
      const there: TargetTable = {
        ...{ id: "things", name: "things" },
        fields: [
          target(1, "text"),
          target(2, "number"),
          target(5, "formula", { formula: text }),
        ],
      };
      const { fields } = resolve([source, parts()], [], [there]).tables.get(
        "things",
      )!;
      return fields.get(uuid(5))!.entry;
    };
    expect(own(`${at(902)} * 2`)).toMatchObject({
      ...{ action: "existing", notices: [] },
    });
    expect(own(`${at(902)} * 3`)).toMatchObject({
      ...{ action: "existing", notices: ["formula_changed"] },
    });
  });

  it("of an export are those of the sample", () => {
    const file = withCurrentName(
      JSON.parse(
        readFileSync("tests/compat/import-base/export-v1.json", "utf8"),
      ) as BaseFile,
    );
    expect(isExport(file)).toBe(true);
    expect(isExport({ source: "qatlas-one:mine" })).toBe(false);
    const { tables, calculations } = resolve(
      file.tables.map(({ id, name, fields }) => ({
        ...{ id, name, entryCount: 0 },
        fields: fields.map((one) =>
          one.sourceType === "formula" ? { ...one, ownFormula: true } : one,
        ),
      })),
    );
    const fields = [...tables.values()].flatMap((one) => [
      ...one.fields.values(),
    ]);
    const formulas = fields.filter(({ source }) => source.formula);
    expect(
      formulas.map((one) => [
        one.source.name,
        one.type,
        calculations.format(one),
      ]),
    ).toEqual([
      ["Gesamt", "formula", null],
      ["Hinweis", "formula", null],
      ["Fällig heute", "formula", null],
    ]);
  });
});

describe("results", () => {
  const tables = [
    things(
      formula(5, `${at(2)} * 2`),
      formula(6, `SUM(${at(3, 12)}) + ${at(5)}`),
      formula(7, "TODAY()", "date"),
      formula(8, `HOUR(DATETIME_PARSE("2026-01-01 10:00"))`),
      field(9, "person"),
      formula(10, `${at(9)} & ""`, "text"),
    ),
    parts(),
  ];
  const there = (id: string, fields: TargetField[]): TargetTable => ({
    ...{ id, name: id, fields },
  });
  const targets = [
    there("things", [
      target(1, "text"),
      target(2, "number"),
      target(3, "link", {
        link: { multiple: true, tableId: "parts", otherSideId: null },
      }),
      target(5, "formula", { formula: `${at(902)} * 2` }),
      target(6, "formula", {
        formula: `SUM(${at(903, 912)}) + ${at(905)}`,
      }),
      target(7, "formula", { formula: "TODAY()" }),
      target(9, "person"),
      target(10, "formula", { formula: `${at(909)} & ""` }),
    ]),
    there("parts", [target(11, "text"), target(12, "number")]),
  ];
  const names = (...lacking: string[]) => {
    const found = findComparable(
      resolve(tables, [], targets),
      true,
      new Set(lacking),
    );
    return (found.get("things") ?? []).map(({ field }) => field.source.name);
  };

  it("are compared only where nothing else decides about them", () => {
    expect(names()).toEqual(["F5", "F6"]);
    // What lacks at some entry matters where a formula reads others.
    expect(names(JSON.stringify(["parts", uuid(12)]))).toEqual(["F5"]);
    expect(names(JSON.stringify(["parts"]))).toEqual(["F5"]);
  });

  it("are not compared where the base shows or reads something else", () => {
    const sum = (n: number) =>
      field(n, "lookup", {
        lookup: { link: uuid(3), aggregation: "sum", field: uuid(12) },
      });
    const source = [
      things(formula(5, `${at(2)} * 2`), sum(4), formula(6, `${at(4)} + 1`)),
      parts(field(13, "number")),
    ];
    const compared = (
      format: TargetField["format"],
      lookup: TargetField["lookup"],
    ) => {
      const own = there("things", [
        ...targets[0]!.fields.filter(({ name }) =>
          ["F1", "F2", "F3"].includes(name),
        ),
        target(4, "lookup", { lookup }),
        target(5, "formula", { formula: `${at(902)} * 2`, format }),
        target(6, "formula", { formula: `${at(904)} + 1` }),
      ]);
      const other = there("parts", [
        ...targets[1]!.fields,
        target(13, "number"),
      ]);
      const plan = resolve(source, [], [own, other]);
      return findComparable(plan, true, new Set())
        .get("things")
        ?.map((one) => one.field.source.name);
    };
    const reads = (n: number, aggregation: "sum" | "min" = "sum") => ({
      ...{ linkFieldId: uuid(903), aggregation },
      target: {
        ...{ baseId: "b", tableId: "parts", fieldId: uuid(n) },
        type: "number" as const,
      },
    });
    expect(compared(null, reads(912))).toEqual(["F5", "F6"]);
    expect(compared({ kind: "percent" }, reads(912))).toEqual(["F6"]);
    expect(compared(null, reads(913))).toEqual(["F5"]);
    expect(compared(null, reads(912, "min"))).toEqual(["F5"]);
    // Not known, or not to be seen.
    expect(compared(null, undefined)).toEqual(["F5"]);
    expect(compared(null, { ...reads(912), aggregation: null })).toEqual([
      "F5",
    ]);
  });
});
