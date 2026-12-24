import { describe, expect, it } from "vitest";
import {
  calculateFormula,
  checkFormula,
  copyFormula,
  formatFormulaValue,
  formulaPieces,
  FormulaSchema,
  loadFormula,
  showFormula,
  UNAVAILABLE,
  type FormulaContext,
  type FormulaField,
  type FormulaInput,
} from "./index";

const id = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const field = (
  number: number,
  name: string,
  type: FormulaField["type"],
  rest: Partial<FormulaField> = {},
): FormulaField => ({
  id: id(number),
  tableId: "wares",
  name,
  type,
  format: null,
  link: null,
  lookup: null,
  ...rest,
});
const link = (tableId: string | null, multiple: boolean) => ({
  link: {
    kind: "entry",
    multiple,
    target: tableId ? { baseId: "base", tableId, fieldId: null } : null,
  } as const,
});
const euro = { format: { kind: "currency", currency: "EUR" } } as const;
const maker = { tableId: "makers" };

const FIELDS = [
  field(1, "Name", "text"),
  field(2, "Preis", "number", euro),
  field(3, "Menge", "number"),
  field(4, "Tag", "date"),
  field(5, "Zeit", "created_at"),
  field(6, "Fertig", "checkbox"),
  field(7, "Hersteller", "link", link("makers", false)),
  field(8, "Partner", "link", link("makers", true)),
  field(9, "Farben", "multi_select"),
  field(10, "Preis (netto) {EUR}", "number"),
  field(11, "Größe 📏", "number"),
  field(12, "Nr. 5", "number"),
  field(13, 'Das "Beste"', "text"),
  field(14, "Kosten", "number", {
    format: { kind: "currency", currency: "USD" },
  }),
  field(15, "Steuer", "number", { format: { kind: "percent" } }),
  field(16, "Schatz", "number", { state: "hidden" }),
  field(17, "Alt", "number", { state: "deleted" }),
  field(18, "Fremd", "link", link(null, true)),
  field(19, "Summe", "lookup", {
    lookup: {
      linkFieldId: id(8),
      aggregation: "sum",
      target: {
        baseId: "base",
        tableId: "makers",
        fieldId: id(32),
        type: "number",
      },
    },
  }),
  field(20, "Orte", "lookup", {
    lookup: {
      linkFieldId: id(8),
      aggregation: "list",
      target: {
        baseId: "base",
        tableId: "makers",
        fieldId: id(31),
        type: "text",
      },
    },
  }),
  field(21, "Ergebnis", "formula", { result: { kind: "date", time: false } }),
  field(22, "Aufgabe", "link", {
    link: { kind: "task", multiple: false, target: null },
  }),
  field(23, "Zwilling", "number"),
  field(24, "Zwilling", "text"),
  field(25, "Lager", "number"),
  field(26, "LAGER", "number"),
  field(27, "Belege", "file"),
  field(30, "Name", "text", maker),
  field(31, "Ort", "text", maker),
  field(32, "Umsatz", "number", { ...maker, ...euro }),
  field(33, "Kunden", "link", { ...maker, ...link("wares", true) }),
  field(34, "Wichtige Orte", "multi_select", maker),
];
const place = { schema: new FormulaSchema(FIELDS), tableId: "wares" };

const VALUES: Record<string, Record<string, FormulaInput>> = {
  ware: {
    Name: "Tisch",
    Preis: 100,
    Menge: 3,
    Tag: "2024-02-29",
    Zeit: "2026-03-28T23:30:00Z",
    Fertig: true,
    Hersteller: [{ id: "m1", name: "Holz & Co" }],
    Partner: [
      { id: "m1", name: "Holz & Co" },
      { id: "m2", name: "Stahl" },
    ],
    Farben: ["Rot", "Blau"],
    "Preis (netto) {EUR}": 1,
    "Größe 📏": 2,
    "Nr. 5": 5,
    'Das "Beste"': 'sagt "ja"',
    Kosten: 10,
    Steuer: 0.19,
    Summe: 30,
    Orte: ["Ulm"],
    Ergebnis: "2026-01-01",
    Aufgabe: [{ id: "t1", name: "Prüfen" }],
    Zwilling: 7,
  },
  blank: {},
  m1: {
    Name: "Holz & Co",
    Ort: "Ulm",
    Umsatz: 10,
    "Wichtige Orte": ["A", "B"],
  },
  m2: { Name: "Stahl", Umsatz: 20 },
};
const names = new Map(FIELDS.map((known) => [known.id, known.name]));
const context = (
  entryId = "ware",
  other: Record<string, FormulaInput> = {},
): FormulaContext => ({
  entryId,
  read(entry, fieldId) {
    const name = names.get(fieldId)!;
    if (name in other) return other[name]!;
    return VALUES[entry]![name] ?? null;
  },
  now: new Date("2026-12-31T23:30:00Z"),
  timeZone: "Europe/Berlin",
});

const check = (source: string, at = place) => {
  const checked = checkFormula(source, at);
  if (!checked.ok) {
    throw new Error(`${source}: ${JSON.stringify(checked.errors)}`);
  }
  return checked.formula;
};
const result = (source: string, at = context()) =>
  calculateFormula(check(source), at);
/** The value, or the code of the error. */
const value = (source: string, at = context()) => {
  const calculated = result(source, at);
  return calculated.status === "value"
    ? calculated.value
    : calculated.status === "error"
      ? calculated.error.code
      : calculated.status;
};
const blank = (source: string) => value(source, context("blank"));
const errors = (source: string, at = place) => {
  const checked = checkFormula(source, at);
  return checked.ok
    ? []
    : checked.errors.map(({ start, end, message, suggestion }) => [
        source.slice(start, end),
        message,
        ...(suggestion ? [suggestion.replacement ?? suggestion.text] : []),
      ]);
};

describe("numbers", () => {
  it.each([
    ["0.1 + 0.2", 0.3],
    ["0.1 + 0.2 = 0.3", true],
    ["1 / 3 * 3 = 1", true],
    ["1 / 3 * 3 < 1", false],
    ["2 + 3 * 4 - 6 / 2", 11],
    ["10 - 3 - 2", 5],
    ["-(2 + 3) * -2", 10],
    ["0 * -1", 0],
    ["ROUND(2.5) + ROUND(-2.5) + ROUND(0.5)", 1],
    ["ROUND(1.005, 2)", 1.01],
    ["ROUND(1 / 3 * 1.5)", 1],
    ["ROUND(12345678901234.56, 2)", 12345678901234.56],
    ["1 / 0", "division_by_zero"],
    ["1 / {Menge}", 1 / 3],
    [`1${"0".repeat(300)} * 1${"0".repeat(300)}`, "number_range"],
  ])("calculates %s", (source, expected) => {
    expect(value(source)).toBe(expected);
  });

  it("carries the format of a number", () => {
    const format = (source: string) => {
      const { type } = check(source);
      if (type?.kind !== "number") throw new Error(source);
      return type.format.kind === "currency"
        ? type.format.currency
        : type.format.kind;
    };
    expect(format("{Preis} * {Menge}")).toBe("EUR");
    expect(format("{Preis} * (1 + {Steuer})")).toBe("EUR");
    expect(format("{Preis} / {Preis}")).toBe("plain");
    expect(format("{Preis} / {Steuer}")).toBe("EUR");
    expect(format("{Steuer} + {Steuer}")).toBe("percent");
    expect(format("{Preis} + {Kosten}")).toBe("plain");
    expect(format("{Preis} + {Kosten} + {Preis}")).toBe("plain");
    expect(format("ROUND(IF({Fertig}, {Preis}, 0), 1)")).toBe("EUR");
    expect(format("MAX(0, SUM({Partner.Umsatz}, {Preis}))")).toBe("EUR");
  });
});

describe("blank values", () => {
  it.each([
    ["{Menge} + 1", 1],
    ["{Menge} * 2", 0],
    ["1 / {Menge}", "division_by_zero"],
    ['{Name} & "!"', "!"],
    ["{Menge} = 0", true],
    ['{Name} = ""', true],
    ["{Fertig} = nein", true],
    ["{Name} = {Menge} & {Name}", true],
    ["{Tag} = {Tag}", true],
    ["{Tag} <= {Tag}", false],
    ["{Tag} > TODAY()", false],
    ["{Tag} < TODAY()", false],
    ["{Tag} + 1", null],
    ["TODAY() - {Tag}", null],
    ["{Tag} - TODAY()", null],
    ['"" - TODAY()', null],
    ["TODAY() + {Menge}", "2027-01-01"],
    ['DATEADD({Tag}, 1, "day")', null],
    ["ISBLANK({Menge})", true],
    ["ISBLANK({Menge} + 0)", false],
    ["ISBLANK({Fertig} = ja)", false],
    ["ISBLANK({Farben})", true],
    ['{Farben} = ""', true],
    ["COUNT({Farben}, {Menge}, 0)", 1],
    ["MIN({Menge}, 5)", 5],
    ["MIN({Menge})", null],
    ["SUM({Menge})", 0],
    ["{Hersteller.Ort}", null],
    ["{Partner.Ort}", null],
    ["{Name}", null],
    ['""', null],
    ['"  "', null],
    ["IF({Menge}, 1)", null],
    ['IF({Menge}, 1, "")', null],
    ["NOT({Farben})", true],
  ])("calculates %s", (source, expected) => {
    expect(blank(source)).toBe(expected);
  });
});

describe("text", () => {
  it.each([
    [String.raw`"a\"b" & 'c\'d' & "\\"`, String.raw`a"bc'd` + "\\"],
    [`'sagt "ja"' = {Das "Beste"}`, true],
    [String.raw`"\d" & "\n"`, "\\d\n"],
    ['"TISCH" = {Name}', true],
    ['"Äpfel" < "Birnen"', true],
    ['"Zebra" > "ähnlich"', true],
    ['"" & 2022', "2022"],
    ['"" & 1234.5', "1234,5"],
    ['"" & {Preis} * 12.345', "1.234,50\u00a0€"],
    ['"" & -{Preis}', "-100,00\u00a0€"],
    ['"" & {Steuer}', "19\u00a0%"],
    ['"" & {Tag}', "29.02.2024"],
    ['"" & {Zeit}', "29.03.2026, 00:30"],
    ['"" & {Fertig}', "Ja"],
    ['"" & {Farben}', "Rot, Blau"],
    ['"" & {Hersteller}', "Holz & Co"],
    ['LEN("🧀é")', 2],
  ])("calculates %s", (source, expected) => {
    expect(value(source)).toBe(expected);
  });

  it("writes large and small numbers alike everywhere", () => {
    const number = { kind: "number", format: { kind: "plain" } } as const;
    expect(formatFormulaValue(1e21, number, "UTC")).toBe("1e+21");
    expect(formatFormulaValue(0.000001, number, "UTC")).toBe("0,000001");
    const yen = {
      kind: "number",
      format: { kind: "currency", currency: "JPY" },
    } as const;
    expect(formatFormulaValue(1234567.5, yen, "UTC")).toBe("1.234.568\u00a0¥");
  });
});

describe("dates", () => {
  it.each([
    ["{Tag} + 1", "2024-03-01"],
    ["{Tag} - 29", "2024-01-31"],
    ['DATEADD({Tag}, 1, "Jahr")', "2025-02-28"],
    ["TODAY()", "2027-01-01"],
    ["TODAY() - {Tag}", 1037],
    ["NOW()", "2026-12-31T23:30:00.000Z"],
    // Across the change to summer time the clock stays the same.
    ['DATEADD({Zeit}, 1, "Tag")', "2026-03-29T22:30:00.000Z"],
    ['DATEADD({Zeit}, 24, "Stunden")', "2026-03-29T23:30:00.000Z"],
    // Midnight in Berlin.
    ["{Zeit} >= {Ergebnis}", true],
    ["IF(ja, {Ergebnis}, NOW())", "2025-12-31T23:00:00.000Z"],
    ['DATEADD({Tag}, 1, "Tagen") = {Tag} + 1', true],
    ['DATEADD({Tag}, 1, {Name} & "")', "invalid_argument"],
    ['DATEADD({Tag}, 9999, "years")', "date_range"],
  ])("calculates %s", (source, expected) => {
    expect(value(source)).toBe(expected);
  });

  it("tells whether the time and the zone matter", () => {
    const { usesNow, usesTimeZone } = check("TODAY()");
    expect([usesNow, usesTimeZone]).toEqual([true, true]);
    for (const [source, expected] of [
      ["{Zeit}", false],
      ["{Zeit} > {Zeit}", false],
      ["{Zeit} > {Tag}", true],
      ['{Zeit} & ""', true],
      ["IF(ja, {Zeit}, {Tag})", true],
      ["{Zeit} + 1", true],
      ["{Tag} + 1", false],
      ['DATEADD({Tag}, 1, "Tag")', false],
      ['DATEADD({Tag}, 1, "Stunde")', true],
      ["JOIN(MAP({Partner}, NOW()))", true],
    ] as const) {
      expect([source, check(source).usesTimeZone]).toEqual([source, expected]);
    }
  });

  it("refuses an unknown time zone", () => {
    expect(value("1", { ...context(), timeZone: "Mars/Base" })).toBe(
      "invalid_time_zone",
    );
  });
});

describe("fields", () => {
  it.each([
    [String.raw`{Preis (netto) \{EUR\}} + 1`, 2],
    ["{Größe 📏}", 2],
    ["{größe 📏} + Menge", 5],
    ["{Nr. 5}", 5],
    [String.raw`{Nr\. 5}`, 5],
    ['{Das "Beste"}', 'sagt "ja"'],
    ["{Hersteller.Ort}", "Ulm"],
    ["{Hersteller}.{Ort}", "Ulm"],
    ["Hersteller.Ort", "Ulm"],
    ["{Hersteller}", "Holz & Co"],
    ["{Summe} + 1", 31],
    ["JOIN({Orte})", "Ulm"],
    ["{Aufgabe}", "Prüfen"],
    ["{lager} = {LAGER}", "ambiguous"],
  ])("reads %s", (source, expected) => {
    if (expected === "ambiguous") {
      expect(errors(source)[0]![1]).toBe(
        "Mehrere Felder heißen „lager“. Wähl das richtige aus der Liste der Felder",
      );
    } else {
      expect(value(source)).toBe(expected);
    }
  });

  it("reads several entries as a flat list", () => {
    expect(value('{Farben} != ""')).toBe(true);
    expect(value("{Partner}")).toEqual(["Holz & Co", "Stahl"]);
    expect(value("{Partner.Ort}")).toEqual(["Ulm"]);
    expect(value("{Partner.Wichtige Orte}")).toEqual(["A", "B"]);
    expect(value("MAP({Partner}, aktuell.{Umsatz} * index)")).toEqual([10, 40]);
  });

  it("lists what a formula reads and on which way", () => {
    const { uses, crossesEntries } = check(
      "{Preis} + SUM(MAP({Partner}, SUM(current.Umsatz, current.Kunden.Menge)))",
    );
    expect(crossesEntries).toBe(true);
    expect(uses).toEqual([
      { tableId: "wares", fieldId: id(2), via: [] },
      { tableId: "wares", fieldId: id(8), via: [] },
      { tableId: "makers", fieldId: id(32), via: [id(8)] },
      { tableId: "makers", fieldId: id(33), via: [id(8)] },
      { tableId: "wares", fieldId: id(3), via: [id(8), id(33)] },
    ]);
    expect(check("{Preis}").crossesEntries).toBe(false);
    expect(check("{Summe}").crossesEntries).toBe(true);
  });

  it("does not take a value of another type", () => {
    expect(value("{Menge} + 1", context("ware", { Menge: "3" }))).toBe(
      "invalid_value",
    );
    expect(value("{Menge} + 1", context("ware", { Menge: Infinity }))).toBe(
      "invalid_value",
    );
    expect(
      result("1 + {Menge}", context("ware", { Menge: { error: "Kaputt" } })),
    ).toEqual({
      status: "error",
      error: { code: "field_error", start: 4, end: 11, message: "Kaputt" },
    });
  });
});

describe("the stored form", () => {
  it.each([
    [String.raw`{Preis (netto) \{EUR\}}  + 1`, `{#${id(10)}}  + 1`],
    ['{Nr. 5} & "{Nr. 5}"', `{#${id(12)}} & "{Nr. 5}"`],
    ["{Größe 📏}", `{#${id(11)}}`],
    ["{Hersteller.Ort}", `{#${id(7)}}.{#${id(31)}}`],
    ["{LAGER} - {Lager}", `{#${id(26)}} - {#${id(25)}}`],
    ["LET(preis, {Preis}, preis * 2)", `LET(preis, {#${id(2)}}, preis * 2)`],
    [
      "MAP( {Partner}, aktuell.Ort & aktuell.{Wichtige Orte} )",
      `MAP( {#${id(8)}}, aktuell.{#${id(31)}} & aktuell.{#${id(34)}} )`,
    ],
  ])("keeps %s", (source, stored) => {
    expect(check(source).stored).toBe(stored);
    expect(showFormula(stored, place)).toBe(source);
    const loaded = loadFormula(stored, place);
    expect(loaded.ok && loaded.formula.stored).toBe(stored);
  });

  it("reads other fields in a copy, told apart by the way to them", () => {
    const stored = `{#${id(2)}} / SUM({#${id(8)}}.{#${id(33)}}.{#${id(2)}}) & {#${id(1)}}`;
    const ways: string[] = [];
    const copy = copyFormula(stored, place, (field, paths) => {
      ways.push(`${paths.map((path) => path.length)}`);
      return paths[0]!.length > 0 || field === id(1) ? field : id(3);
    });
    expect(copy).toBe(
      `{#${id(3)}} / SUM({#${id(3)}}.{#${id(33)}}.{#${id(2)}}) & {#${id(1)}}`,
    );
    expect(ways).toEqual(["0", "0", "1", "2", "0"]);
    expect(copyFormula(stored, place, () => null)).toBeNull();
  });

  it("knows whether the format of a number is part of the result", () => {
    for (const [source, writes] of [
      ['{Preis} & ""', true],
      ['JOIN({Hersteller.Kunden.Menge}, ";")', true],
      ["CONCATENATE({Preis})", true],
      ["{Preis} * 2", false],
      ["{Name} & {Tag}", false],
      ["IF({Preis} > 2, {Name}, {Hersteller.Ort})", false],
    ] as const) {
      const checked = checkFormula(source, place);
      if (checked.ok)
        expect(checked.formula.writesNumbers, source).toBe(writes);
      else if (writes) expect.fail(source);
    }
  });

  it("sees the format of a formula in place of the calculated one", () => {
    const schema = (format: FormulaField["format"]) =>
      new FormulaSchema([
        field(90, "F", "formula", {
          format,
          result: { kind: "list", of: { kind: "number", ...euro } },
        }),
      ]);
    const type = (format: FormulaField["format"]) => {
      const at = { schema: schema(format), tableId: "wares" };
      const checked = checkFormula("SUM({F})", at);
      return checked.ok && checked.formula.type;
    };
    expect(type(null)).toEqual({ kind: "number", ...euro });
    expect(type({ kind: "percent" })).toEqual({
      kind: "number",
      format: { kind: "percent" },
    });
  });

  const renamed = (changes: Record<number, Partial<FormulaField>>) => ({
    ...place,
    schema: new FormulaSchema(
      FIELDS.map((known) => ({
        ...known,
        ...changes[Number(known.id.slice(-4))],
      })),
    ),
  });

  it("lists the fields of a table that can be seen, also those that share a name", () => {
    const listed = place.schema.fields("wares");
    const seen = FIELDS.filter(
      ({ tableId, state }) => tableId === "wares" && !state,
    );
    expect(listed).toEqual(seen);
    expect(listed.filter(({ name }) => name === "Zwilling")).toHaveLength(2);
    expect(place.schema.fields("elsewhere")).toEqual([]);
  });

  it("follows a field to its new name", () => {
    const { stored } = check("Preis * Hersteller.Umsatz");
    const at = renamed({
      2: { name: "Netto\\Preis {neu}" },
      32: { name: "Umsatz p.a." },
    });
    const shown = showFormula(stored, at);
    expect(shown).toBe(
      String.raw`{Netto\\Preis \{neu\}} * {Hersteller.Umsatz p.a.}`,
    );
    expect(check(shown, at).stored).toBe(stored);
    const loaded = loadFormula(stored, at);
    expect(loaded.ok && calculateFormula(loaded.formula, context())).toEqual({
      status: "value",
      value: 1000,
    });
  });

  it("never lets a name lead to another field", () => {
    const { stored } = check(
      "LET(x, ja, IF(x, {Preis} + {Hersteller.Umsatz}, 0))",
    );
    const at = renamed({
      // Now there are two of this name, a path with the name of a field, and a field called Ja.
      3: { name: "Preis" },
      12: { name: "Hersteller.Umsatz" },
      25: { name: "Ja" },
    });
    const shown = showFormula(stored, at);
    expect(shown).toBe(
      `LET(x, TRUE(), IF(x, {#${id(2)}} + {Hersteller}.{Umsatz}, 0))`,
    );
    expect(check(shown, at).stored).toBe(stored.replace("ja", "TRUE()"));
  });

  it("names a deleted field as an error", () => {
    const { stored } = check("{Preis} + 1");
    const deleted = renamed({ 2: { state: "deleted" } });
    expect(loadFormula(stored, deleted)).toMatchObject({
      ok: false,
      errors: [
        {
          code: "deleted_field",
          message: "Das Feld „Preis“ wurde gelöscht",
        },
      ],
    });
    expect(showFormula(stored, deleted)).toBe(stored);
    expect(errors(`{#${id(99)}}`)).toEqual([
      [`{#${id(99)}}`, "Ein Feld dieser Formel wurde gelöscht"],
    ]);
  });

  it("gives away nothing about a hidden field", () => {
    const source = `{#${id(16)}} + 1`;
    expect(errors("{Schatz}")[0]![1]).toBe(
      "Ein Feld „Schatz“ gibt es in dieser Tabelle nicht",
    );
    const formula = check(source);
    expect(formula.type).toBeNull();
    expect(showFormula(source, place)).toBe(source);
    expect(calculateFormula(formula, context())).toEqual({
      status: "unavailable",
    });
    expect(formulaPieces(source, place)[0]).toMatchObject({
      kind: "field",
      path: [{ name: null, type: null, state: "hidden" }],
    });
    // Behind a link to a hidden table every field is hidden.
    expect(value(`SUM({Fremd}.{#${id(98)}})`)).toBe("unavailable");
    expect(errors("{Fremd.Umsatz}")).toHaveLength(1);
  });
});

it("tells that a field with files cannot be read", () => {
  for (const source of ["{Belege}", "COUNT({Belege})"]) {
    expect(errors(source)[0]![1], source).toBe(
      "„Belege“ enthält Dateien. Formeln können Dateien nicht lesen",
    );
  }
});

describe("variables", () => {
  it.each([
    ["LET(a, 1, b, a + 1, A, 10, a + b + A)", 13],
    ["LET(a, 1, LET(a, 2, a) + a)", 3],
    ["LET(name, 5, name + 1)", 6],
    ["LET(ja, 5, ja)", 5],
    ["LET(unused, 1 / 0, 2)", 2],
    ["SUM(MAP({Partner}, LET(p, aktuell, SUM(MAP({Farben}, p.Umsatz)))))", 60],
    [
      "JOIN(MAP({Farben}, JOIN(MAP({Partner}, index)) & current))",
      "1, 2Rot, 1, 2Blau",
    ],
  ])("calculates %s", (source, expected) => {
    expect(value(source)).toBe(expected);
  });

  it("calculates a value once and only when it is needed", () => {
    let reads = 0;
    const counting = {
      ...context(),
      read: () => {
        reads++;
        return 2;
      },
    };
    expect(value("LET(a, {Menge}, a * a * a)", counting)).toBe(8);
    expect(reads).toBe(1);
    value("LET(a, {Menge}, IF(nein, a, 1))", counting);
    expect(reads).toBe(1);
  });
});

describe("what is not available", () => {
  const hidden = context("ware", { Menge: UNAVAILABLE });
  it.each([
    "{Menge}",
    "{Menge} * 0",
    "IFERROR({Menge}, 0)",
    "IFERROR(1 / {Menge}, 0)",
    "ISBLANK({Menge})",
    "COUNT({Menge})",
    "SUM(1, {Menge})",
    "IF({Menge}, 1, 1)",
    "OR({Menge}, ja)",
    'LET(x, {Menge}, x & "")',
    "FILTER({Farben}, {Menge})",
    "{Menge} = {Menge}",
    "{Menge} + 1 / 0",
  ])("makes %s unavailable", (source) => {
    expect(result(source, hidden)).toEqual({ status: "unavailable" });
  });

  it("does not matter where it is not calculated", () => {
    expect(value("IF(ja, 1, {Menge})", hidden)).toBe(1);
    expect(value("OR(ja, {Menge})", hidden)).toBe(true);
    expect(value("AND(nein, {Menge})", hidden)).toBe(false);
    expect(value("LET(x, {Menge}, 1)", hidden)).toBe(1);
  });

  it("takes a whole list with it", () => {
    const partly = context("ware", {
      Farben: ["Rot", { error: "Kaputt" }, UNAVAILABLE],
    });
    expect(result("COUNT({Farben})", partly).status).toBe("unavailable");
    const broken = context("ware", { Farben: ["Rot", { error: "Kaputt" }] });
    expect(value("IFERROR(COUNT({Farben}), 7)", broken)).toBe(7);
  });
});

describe("errors", () => {
  it.each([
    ["", ["", "Schreib eine Formel oder wähl ein Feld"]],
    ["1 +", ["+", "Nach „+“ fehlt ein Wert"]],
    ["* 2", ["*", "Vor „*“ fehlt ein Wert"]],
    ["{Preis} {Menge}", ["{Menge}", "Hier fehlt ein Rechenzeichen"]],
    ["SUM(1, (2)", ["(", "Klammer fehlt: Diese hier wird nicht geschlossen"]],
    ["1)", [")", "Klammer zu viel: Diese hier wurde nie geöffnet"]],
    ["{Preis", ["{Preis", "Hier fehlt die schließende Klammer }", "{Preis}"]],
    ['"abc', ['"abc', "Am Ende fehlt das Anführungszeichen"]],
    [
      "„Hallo“",
      [
        "„Hallo“",
        'Text steht in geraden Anführungszeichen, zum Beispiel "Text"',
        '"Hallo"',
      ],
    ],
    [
      "1,5 * 2",
      [
        "1,5",
        "Dezimalzahlen stehen in Formeln mit Punkt, zum Beispiel 12.90",
        "1.5",
      ],
    ],
    ["SUME(1)", ["SUME", "Die Funktion SUME gibt es nicht", "SUM"]],
    ["WENN(1, 2)", ["WENN", "Die Funktion WENN gibt es nicht", "IF"]],
    [
      "{Priis}",
      [
        "{Priis}",
        "Ein Feld „Priis“ gibt es in dieser Tabelle nicht",
        "{Preis}",
      ],
    ],
    [
      "{Hersteller.Orrt}",
      [
        "{Hersteller.Orrt}",
        "„Hersteller“ hat kein Feld „Orrt“",
        "{Hersteller.Ort}",
      ],
    ],
    [
      "MAP({Partner}, aktuell.Umsats)",
      ["Umsats", "Der verknüpfte Eintrag hat kein Feld „Umsats“", "{Umsatz}"],
    ],
    [
      "{Zwilling}",
      [
        "{Zwilling}",
        "Mehrere Felder heißen „Zwilling“. Wähl das richtige aus der Liste der Felder",
      ],
    ],
    [
      "{Name} + 1",
      ["+", "Text lässt sich nicht addieren. Zum Verbinden nimm &", "&"],
    ],
    [
      "{Partner.Umsatz} * 2",
      [
        "{Partner.Umsatz}",
        "Eine Liste lässt sich nicht multiplizieren. Nimm zuerst zum Beispiel SUM",
        "SUM({Partner.Umsatz})",
      ],
    ],
    ["{Name} < 1", ["<", "Text und eine Zahl lassen sich nicht vergleichen"]],
    [
      'IF({Fertig}, "a", {Menge} + 1)',
      [
        "{Menge} + 1",
        "Das ist eine Zahl, an anderer Stelle steht hier Text. Beides muss vom selben Typ sein",
        '({Menge} + 1) & ""',
      ],
    ],
    ["NOT()", ["NOT()", "NOT braucht 1 Angabe: NOT(bedingung)"]],
    [
      "LET(sum, 1, sum)",
      ["sum", "„sum“ heißt schon eine Funktion. Nimm einen anderen Namen"],
    ],
    [
      'REGEX_MATCH("", "(")',
      ['"("', "Das Muster ist kein gültiger regulärer Ausdruck"],
    ],
    [
      "{Aufgabe}.Name",
      [
        "Name",
        "Von Aufgaben, Projekten und Seiten gibt es in Formeln nur den Namen",
      ],
    ],
    ['"a\0"', ["\0", "Hier steht ein ungültiges Zeichen"]],
  ])("explains %s", (source, expected) => {
    expect(errors(source)[0]).toEqual(expected);
  });

  it("finds several at once and writes them well", () => {
    const all = errors(
      "SUMM({Priis}, {Name} * 2) + LET(a, {Menge} & 1, a * 2) + TODAY() * 2",
    );
    expect(all.map(([where]) => where)).toEqual([
      "SUMM",
      "{Priis}",
      "{Name}",
      "a",
      "TODAY()",
    ]);
    for (const [, message] of all) expect(message).not.toMatch(/[;–—]/);
  });

  it("points at what went wrong while calculating", () => {
    expect(result("1 + 2 / (3 - 3)")).toMatchObject({
      status: "error",
      error: { code: "division_by_zero", start: 8, end: 15 },
    });
  });
});

describe("limits", () => {
  const nested = (count: number, open: string, close: string) =>
    open.repeat(count) + "1" + close.repeat(count);

  it("reads what is nested deeply, and refuses what is too deep", () => {
    expect(value(nested(99, "(", ")"))).toBe(1);
    expect(value(nested(95, 'IF("1"="0"&1+1*', ",2,3)"))).toBe(3);
    for (const source of [
      nested(4_999, "(", ")"),
      nested(1_500, "NOT(", ")"),
      "-".repeat(9_000) + "1",
      "(".repeat(10_000),
    ]) {
      expect(errors(source)).toHaveLength(1);
    }
    expect(value(`1${"+1".repeat(4_900)}`)).toBe(4_901);
    expect(errors("1+".repeat(5_000) + "1")[0]![1]).toBe(
      "Eine Formel hat höchstens 10.000 Zeichen",
    );
  });

  const chain = (count: number, step: (before: string) => string) =>
    `LET(a0, "xx", ${Array.from({ length: count }, (_, index) => `a${index + 1}, ${step(`a${index}`)}`).join(", ")}, a${count})`;

  it.each([
    ["text", chain(40, (before) => `${before} & ${before}`), '""'],
    ["dependence", chain(400, (before) => `${before}&1`), '""'],
    [
      "lists",
      `COUNT(${"MAP({Partner}, ".repeat(20)}current${")".repeat(20)})`,
      "0",
    ],
    [
      "matching",
      `REGEX_MATCH(${chain(15, (before) => `${before} & ${before}`)}, "(x?){200}[^x]")`,
      "nein",
    ],
    [
      "patterns",
      `COUNT(${Array.from({ length: 20 }, (_, index) => `REGEX_MATCH("", {Menge} & "${index}a{999}")`).join()})`,
      "0",
    ],
  ])("ends too much %s, and IFERROR does not hide it", (_, source, instead) => {
    expect(value(`IFERROR(${source}, ${instead})`)).toBe("limit");
  });

  it("does not spend long on patterns while checking", () => {
    const patterns = Array.from(
      { length: 300 },
      (_, index) => `REGEX_MATCH("","${index}a{999}")`,
    );
    expect(errors(`OR(${patterns.join()})`)[0]![1]).toBe(
      "Diese Formel hat zu aufwendige Muster",
    );
  });
});

describe("pieces", () => {
  it.each([
    "SUM({Preis}, Menge) & 'x' ",
    "LET(a, {Preis}, a + ",
    "MAP({Partner}, aktuell.Ort)) „",
    '{Preis {Menge} ;; ^ 😀 "',
    "((",
    "1".repeat(20_000),
    "",
  ])("cover all of %s", (source) => {
    const pieces = formulaPieces(source, place);
    expect(
      pieces.map(({ start, end }) => source.slice(start, end)).join(""),
    ).toBe(source);
    expect(pieces.every(({ start, end }) => start < end)).toBe(true);
  });

  it("tell what they are", () => {
    const kinds = (source: string) =>
      formulaPieces(source, place)
        .filter(({ kind }) => kind !== "space")
        .map(({ kind }) => kind)
        .join(" ");
    expect(kinds('LET(a, {Preis}, IF(ja, a & "x", 1))')).toBe(
      "function bracket variable comma field comma function bracket boolean comma variable operator text comma number bracket bracket",
    );
    // As far as the names speak for themselves.
    expect(kinds("LET(a, Preis, a * (nix")).toBe(
      "function bracket variable comma field comma variable operator bracket bad",
    );
    expect(formulaPieces("{Hersteller.Ort} * (1)", place)).toMatchObject([
      {
        kind: "field",
        path: [
          { fieldId: id(7), name: "Hersteller", type: "link" },
          { fieldId: id(31), name: "Ort", type: "text", state: "present" },
        ],
      },
      {},
      {},
      {},
      { kind: "bracket", depth: 0, partner: 21 },
      {},
      { kind: "bracket", depth: 0, partner: 19 },
    ]);
  });
});
