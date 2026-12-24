// Measures the formulas of bases, without a database: ten common ones for every entry of a table,
// loading apart from calculating, and then the input that takes longest for what a single check or
// calculation may cost.
//
//   npx esbuild tests/load/formulas.ts --bundle --platform=node --outfile=<file>.js
//   node <file>.js
//
// Sizes come from MEASURE_ENTRIES and MEASURE_RUNS. The first run is not counted, because the
// engine still translates the code. Milliseconds are those of the clock.
import {
  calculateFormula,
  checkFormula,
  FormulaSchema,
  loadFormula,
  UNAVAILABLE,
  type Formula,
  type FormulaContext,
  type FormulaField,
  type FormulaInput,
} from "@/lib/formulas";

const env = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const ENTRIES = env("MEASURE_ENTRIES", 10_000);
const RUNS = env("MEASURE_RUNS", 11);
/** Entries of the linked tables. */
const LINKED = Math.max(1, Math.floor(ENTRIES / 5));

const WARES = "wares";
const MAKERS = "makers";
const ORDERS = "orders";

let fieldCount = 0;
const field = (
  tableId: string,
  name: string,
  type: FormulaField["type"],
  rest: Partial<FormulaField> = {},
): FormulaField => ({
  id: `00000000-0000-4000-8000-${String(++fieldCount).padStart(12, "0")}`,
  tableId,
  name,
  type,
  format: null,
  link: null,
  lookup: null,
  ...rest,
});
const euro = { format: { kind: "currency", currency: "EUR" } } as const;
const linkTo = (tableId: string, multiple: boolean) =>
  ({
    link: {
      kind: "entry",
      multiple,
      target: { baseId: "base", tableId, fieldId: null },
    },
  }) as const;

const entry = (tableId: string, index: number) => ({
  id: `${tableId}-${index % LINKED}`,
  name: `${tableId} ${index % LINKED}`,
});
const day = (index: number) =>
  new Date(Date.UTC(2026, 0, 1 + (index % 700))).toISOString().slice(0, 10);

/** Every field with its value in the entry of this number. */
const FIELDS: [FormulaField, (index: number) => FormulaInput][] = [
  [field(WARES, "Name", "text"), (i) => `Riesling  Kabinett ${i} trocken`],
  [field(WARES, "Preis", "number", euro), (i) => (i % 5_000) / 100],
  [field(WARES, "Bestand", "number"), (i) => i % 240],
  [field(WARES, "Mindestbestand", "number"), (i) => (i % 7 ? 24 : null)],
  [field(WARES, "Jahrgang", "number"), (i) => 2000 + (i % 26)],
  [field(WARES, "Aktiv", "checkbox"), (i) => i % 3 !== 0],
  [field(WARES, "Lieferdatum", "date"), (i) => (i % 9 ? day(i) : null)],
  [
    field(WARES, "Schlagworte", "multi_select"),
    (i) => ["Weiß", `Lage ${i % 9}`],
  ],
  [
    field(WARES, "Notiz", "long_text"),
    (i) =>
      `Charge LX-${1000 + (i % 9000)}.  Eingang  geprüft, Regal ${i % 40}. `.repeat(
        4,
      ),
  ],
  [
    field(WARES, "Winzer", "link", linkTo(MAKERS, false)),
    (i) => [entry(MAKERS, i)],
  ],
  [
    field(WARES, "Bestellungen", "link", linkTo(ORDERS, true)),
    (i) =>
      Array.from({ length: i % 8 }, (_, other) => entry(ORDERS, i + other)),
  ],
  [
    field(MAKERS, "Region", "single_select"),
    (i) => ["Mosel", "Pfalz", "Saale"][i % 3]!,
  ],
  [field(ORDERS, "Betrag", "number", euro), (i) => (i % 90_000) / 100],
  [field(ORDERS, "Datum", "date"), day],
  [field(ORDERS, "Bezahlt", "checkbox"), (i) => i % 4 !== 0],
];

const COMMON: Record<string, string> = {
  "stock value": "{Bestand} * {Preis}",
  "price with tax": "ROUND({Preis} * 1.19, 2)",
  "label with LET":
    'LET(jahr, IF({Jahrgang}, " " & {Jahrgang}, ""), ort, Winzer.Region, TRIM({Name}) & jahr & IF(ort, " (" & ort & ")", ""))',
  "due date":
    'IF(ISBLANK({Lieferdatum}), "ohne Termin", IF({Lieferdatum} < TODAY(), "überfällig", DATETIME_DIFF({Lieferdatum}, TODAY(), "Tage") & " Tage"))',
  deadline:
    'WORKDAY(DATEADD({Lieferdatum}, 2, "Wochen"), 3, "2026-12-25, 2027-01-01")',
  "sum over links":
    "SUM({Bestellungen.Betrag}) / MAX(1, COUNT({Bestellungen}))",
  "FILTER over links":
    "SUM(MAP(FILTER({Bestellungen}, NOT(aktuell.Bezahlt)), aktuell.Betrag))",
  "list as text":
    'JOIN(SORT(UNIQUE(MAP({Bestellungen}, DATETIME_FORMAT(aktuell.Datum, "MM/YYYY")))), " | ")',
  "regular expression":
    'REGEX_EXTRACT({Notiz}, "LX-\\d+") & ": " & REGEX_REPLACE({Notiz}, "\\s+", " ")',
  conditions:
    'IFS(NOT({Aktiv}), "inaktiv", {Bestand} = 0, "leer", {Bestand} < COALESCE({Mindestbestand}, 12), "knapp", INCLUDES({Schlagworte}, "Lage 3"), "Lage", "genug")',
};

const place = {
  schema: new FormulaSchema(FIELDS.map(([known]) => known)),
  tableId: WARES,
};
const context: Omit<FormulaContext, "entryId" | "read"> = {
  now: new Date("2026-12-24T09:30:00Z"),
  timeZone: "Europe/Berlin",
};

function formulaOf(source: string): Formula {
  const checked = checkFormula(source, place);
  if (!checked.ok) {
    throw new Error(`${source}: ${JSON.stringify(checked.errors[0])}`);
  }
  return checked.formula;
}

/** Times of the counted runs, sorted. */
function measure(work: () => void): number[] {
  const times: number[] = [];
  for (let run = 0; run <= RUNS; run++) {
    const start = performance.now();
    work();
    if (run > 0) times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b);
}

function report(name: string, times: number[], more = "") {
  const median = times[Math.floor(times.length / 2)]!;
  const [from, to] = [median, times.at(-1)!].map((ms) =>
    ms.toFixed(1).padStart(9),
  );
  console.log(`${name.padEnd(34)}${from}${to}  ${more}`);
}

/** The values are ready before, as the caller has them loaded. */
function fill(): FormulaContext["read"] {
  const values = new Map<string, Map<string, FormulaInput>>();
  for (const [{ id, tableId }, valueOf] of FIELDS) {
    const count = tableId === WARES ? ENTRIES : LINKED;
    const column = new Map<string, FormulaInput>();
    for (let index = 0; index < count; index++) {
      column.set(`${tableId}-${index}`, valueOf(index));
    }
    values.set(id, column);
  }
  return (entryId, fieldId) => values.get(fieldId)?.get(entryId) ?? null;
}

function measureCommon() {
  const read = fill();
  const entryIds = Array.from(
    { length: ENTRIES },
    (_, index) => `${WARES}-${index}`,
  );
  const sources = Object.entries(COMMON);
  const formulas = new Map(
    sources.map(([name, source]) => [name, formulaOf(source)]),
  );
  const calculate = (formula: Formula) => {
    for (const entryId of entryIds) {
      const result = calculateFormula(formula, { ...context, entryId, read });
      if (result.status !== "value") throw new Error(JSON.stringify(result));
    }
  };

  report(
    "check all ten",
    measure(() => sources.forEach(([, source]) => formulaOf(source))),
  );
  report(
    "load all ten",
    measure(() => {
      for (const { stored } of formulas.values()) loadFormula(stored, place);
    }),
  );
  report(
    `calculate all ten, ${ENTRIES} times`,
    measure(() => formulas.forEach(calculate)),
  );
  for (const [name, formula] of formulas) {
    report(
      `  ${name}`,
      measure(() => calculate(formula)),
    );
  }
}

/** Texts and lists as long as they can be, for formulas that make the most of them. */
const LONG = "a".repeat(100_000);
const WORST: Record<string, string> = {
  "plain steps":
    "COUNTIF({Bestellungen}, COUNTIF({Bestellungen}, index / 3 > 0) > 0)",
  "calculating with money":
    'COUNTIF({Bestellungen}, ISBLANK({Preis} / 3 & "" & CEILING(index, 7)))',
  logarithms: "SUM(MAP({Bestellungen}, LOG(index + 1, 7)))",
  "powers and roots": "SUM(MAP({Bestellungen}, POWER(SQRT(index), 0.5)))",
  "times in a zone":
    'COUNTIF({Bestellungen}, DATETIME_PARSE("29.03.2026 02:30") + index > TODAY())',
  "lists of dates": "COUNTIF({Bestellungen}, COUNT({Bestellungen.Datum}) > 0)",
  "holidays in a list":
    "COUNT(MAP({Bestellungen}, WORKDAY(TODAY(), 1, {Bestellungen.Datum})))",
  "comparing long texts":
    'COUNTIF({Bestellungen}, {Notiz} < LEFT({Notiz}, 99999) & "b")',
  "searching long texts": "COUNTIF({Bestellungen}, SEARCH(index, {Notiz}) > 0)",
  "pattern: many ways": 'REGEX_MATCH({Notiz}, "(?i)[\\p{L}]{900}x")',
  "pattern: the rest again": 'REGEX_REPLACE({Notiz}, "a*b|a", "")',
  "pattern: many groups": `REGEX_REPLACE({Notiz}, "(${"(a)|".repeat(200)}b)*", "$1")`,
  "pattern: always another":
    'COUNTIF({Bestellungen}, REGEX_MATCH("a", REPT("(?i)\\p{L}", 60) & index))',
};
const LONG_SOURCES: Record<string, string> = {
  "check: many values": `COUNT(LIST(${"1,".repeat(4_900)}1))`,
  "check: many variables": `LET(${Array.from({ length: 600 }, (_, index) => `v${index},1,`).join("")}v0${"+V0".repeat(900)})`,
  "check: many wrong names": `${"{Bestandd}+".repeat(900)}1`,
};

function measureWorst() {
  const links = Array.from({ length: 10_000 }, (_, index) =>
    entry(ORDERS, index),
  );
  const read = (_: string, fieldId: string): FormulaInput => {
    const found = place.schema.field(fieldId);
    if (found?.name === "Bestellungen") return links;
    if (found?.name === "Notiz") return LONG;
    if (found?.name === "Datum") return "2026-12-24";
    return found?.name === "Preis" ? 12.5 : UNAVAILABLE;
  };
  for (const [name, source] of Object.entries(WORST)) {
    const formula = formulaOf(source);
    const calculate = () =>
      calculateFormula(formula, { ...context, entryId: "any", read });
    const result = calculate();
    report(
      name,
      measure(calculate),
      result.status === "error" ? result.error.code : result.status,
    );
  }
  for (const [name, source] of Object.entries(LONG_SOURCES)) {
    const { ok } = checkFormula(source, place);
    report(
      name,
      measure(() => checkFormula(source, place)),
      ok ? "right" : "wrong",
    );
  }
}

console.log(`${"milliseconds".padEnd(34)}   median  highest`);
measureCommon();
measureWorst();
