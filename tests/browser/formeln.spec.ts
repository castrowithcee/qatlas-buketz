import { runInThisContext } from "node:vm";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import type { EXAMPLE_CONTEXT, EXAMPLE_TABLE } from "@/lib/formulas/example";
import type * as Module from "@/lib/formulas/index";
import type { FormulaInput } from "@/lib/formulas/index";
import type { RandomFormulas } from "@/lib/formulas/random";

// Calculates the same formulas here and in the browser, with the same bundle. Needs neither the
// app nor an account.

type Bundle = typeof Module & {
  EXAMPLE_CONTEXT: typeof EXAMPLE_CONTEXT;
  EXAMPLE_TABLE: typeof EXAMPLE_TABLE;
  RandomFormulas: typeof RandomFormulas;
};
declare const Formulas: Bundle;

/** With other values of fields, by their names, than those of the example. */
type Case = {
  source: string;
  timeZone?: string;
  values?: Record<string, FormulaInput>;
};

const SEED = 31;

/** Runs in both, so it can only use what is in the bundle. As text, which keeps every character. */
const outcomesOf = (cases: string): string =>
  JSON.stringify(
    (JSON.parse(cases) as Case[]).map(({ source, timeZone, values }) => {
      const place = Formulas.EXAMPLE_TABLE;
      const pieces = Formulas.formulaPieces(source, place);
      const checked = Formulas.checkFormula(source, place);
      if (!checked.ok) return { source, pieces, errors: checked.errors };
      const { type, stored, uses } = checked.formula;
      const context = {
        ...Formulas.EXAMPLE_CONTEXT,
        ...(timeZone && { timeZone }),
        ...(values && {
          read: (_: string, id: string) =>
            values[place.schema.field(id)!.name] ?? null,
        }),
      };
      const result = Formulas.calculateFormula(checked.formula, context);
      const text =
        result.status === "value" &&
        Formulas.formatFormulaValue(result.value, type, context.timeZone);
      const shown = Formulas.showFormula(stored, place);
      return {
        source,
        timeZone,
        pieces,
        type,
        stored,
        uses,
        shown,
        result,
        text,
      };
    }),
  );

const NUMBERS = [
  ...["0.1 + 0.2", "1 / 3", "2 / 3 * 3", "1.005 * 100", "ROUND(1.005, 2)"],
  ...["ROUND(-2.5)", "ROUND(1234.5678, -2)", "POWER(1.0125, 360)", "SQRT(2)"],
  ...[
    "POWER(2, 0.5)",
    "EXP(1)",
    "LN(3)",
    "LOG(2)",
    "LOG(8, 2)",
    "1 / 3 * 3 = 1",
  ],
  ...["POWER(10, 21)", "POWER(10, -7)", "0.000001234", "123456789012345680000"],
  ...[
    "9007199254740993",
    "MOD(-7.5, 2)",
    "MOD(POWER(10, 300), 7)",
    "PI() * 1000",
  ],
  ...['{Preis} / 3 & ""', '{Rabatt} / 3 & ""', '-1234567.895 * {Preis} & ""'],
  ...[
    "FORMAT_NUMBER(1234567.005, 2)",
    'VALUE("1.234.567,891 €")',
    "1e5",
    "EXP(1000)",
  ],
];

const WORDS = [
  ...["Äpfel", "ÄPFEL", "A\u0308pfel", "apfel", "Zebra", "Straße", "STRASSE"],
  ...["straẞe", "İstanbul", "istanbul", "ISTANBUL", "ıslak", "ΟΔΟΣ", "οδος"],
  ...[
    "οδοσ",
    "Σ",
    "ς",
    "é",
    "É",
    "e\u0301",
    "ñ",
    "Ødegård",
    "Ærø",
    "Łódź",
    "ŋ",
  ],
  ...[
    "😀",
    "👩‍👩‍👧",
    "ﬁn",
    "한글",
    "\u1112\u1161\u11ab",
    "日本",
    "Привет",
    "ПРИВЕТ",
  ],
  ...["ДЖ", "ა", "Ა", "ǆ", "ǅ", "K", "Å", "", " ", "\u00a0x\u00a0", "ΐ", "ŉ"],
];
const text = (word: string) => `"${word}"`;
const TEXTS = [
  `SORT(LIST(${WORDS.map(text).join()}))`,
  `UNIQUE(LIST(${WORDS.map(text).join()}))`,
  ...WORDS.flatMap((word, index) => {
    const [own, other] = [text(word), text(WORDS[(index + 1) % WORDS.length]!)];
    return [
      `${own} = ${other}`,
      `${own} < ${other}`,
      `LOWER(${own}) & "|" & UPPER(${own}) & "|" & PROPER(${own})`,
      `LEN(${own}) & TRIM(${own}) & LEFT(${own}, 1) & RIGHT(${own}, 2)`,
      `SEARCH(${other}, "x" & UPPER(${other}))`,
      `CONTAINS("x" & UPPER(${own}), ${own})`,
      `ENCODE_URL_COMPONENT(${own})`,
      `REGEX_REPLACE(${own}, "(?i)[\\p{Lu}ä]|\\p{M}+|[σk]", "<$0>")`,
      `REGEX_EXTRACT(${own} & " 12", "\\b\\w+\\b|[^\\p{L}]")`,
    ];
  }),
];

const PATTERNS = [
  ...[
    "a*b|a",
    "(a|ab)(c|bcd)(d*)",
    "(?i)STRASSE|ß",
    "\\p{Greek}+",
    "[[:alpha:]]+",
  ],
  ...[
    "(?m)^.",
    "(?s).+",
    "x*",
    "\\p{Zs}",
    "[^\\x00-\\x7F]+",
    "(a)|(b)",
    "a{2,3}?",
  ],
].map(
  (pattern) =>
    `REGEX_REPLACE("aab abcd Straße αβγ 😀\\nxx a", "${pattern}", "[$0|$1|$2]")`,
);

const ZONES = [
  ...["Europe/Berlin", "America/New_York", "America/St_Johns", "UTC"],
  ...["Australia/Lord_Howe", "Pacific/Chatham", "Asia/Kathmandu"],
];
/** Days around the changes of the clock, and a leap day. */
const DAYS = [
  ...["2024-02-29", "2025-03-09", "2025-03-30", "2025-04-06", "2025-10-05"],
  ...["2025-10-26", "2025-11-02", "2026-03-08", "2026-03-29", "2026-04-05"],
  ...["2026-09-27", "2026-10-04", "2026-10-25", "2026-11-01", "2027-03-28"],
];
const DATES: Case[] = ZONES.flatMap((timeZone) => [
  ...DAYS.flatMap((day) =>
    [
      `MAP(SPLIT("00:30 01:30 02:15 02:45 03:30 23:59", " "), DATETIME_PARSE("${day} " & current))`,
      `MAP(LIST(0, 1, 2, 3, 13, 14, 15, 16, 23), DATETIME_PARSE("${day}T00:30:00Z") + current / 24 & "")`,
      `LET(d, DATEVALUE("${day}"), LIST(DATEADD(d, 3, "h"), ENDOF(d + 0, "h"), DATEADD(DATEADD(d, 150, "m"), 1, "Tag")))`,
      `LET(d, DATETIME_PARSE("${day} 12:00"), LIST(STARTOF(d, "Tag"), ENDOF(d, "Tag"), STARTOF(d, "Woche"), DATEADD(d, -1, "M")))`,
    ].map((source) => ({ source, timeZone })),
  ),
  ...[
    'DATETIME_FORMAT(NOW(), "dddd ddd, DD. MMMM (MMM) YYYY YY, HH:mm:ss h A, [KW] WW Q")',
    'DATEDIF({Angelegt am}, NOW(), "Tage")',
    "FROMNOW({Angelegt am}) & WEEKDAY(NOW()) & TIMESTR(NOW()) & DATESTR(NOW())",
    "WORKDAY(NOW(), 100, {Bestellungen.Datum})",
    "NOW() - TODAY()",
    'DATETIME_PARSE("1.2.0001")',
    'DATETIME_PARSE("31.12.9999 23:59")',
  ].map((source) => ({ source, timeZone })),
]);

/** What a stored moment can look like, right or wrong. */
const MOMENTS: Case[] = [
  ...[
    "2026-10-25T00:59:59.999Z",
    "2026-10-25T01:00:00.123456Z",
    "2026-01-01T00:00Z",
  ],
  ...["2026-02-30T10:00:00Z", "2026-13-01T10:00:00Z", "2026-01-01T24:00:00Z"],
  ...[
    "2026-01-01T10:00:00.9999999+05:45",
    "2026-01-01T10:00:00",
    "0001-01-01T00:00:00Z",
  ],
  ...[
    "2026-01-01T10:00:60Z",
    "2026-01-01T10:00:00+19:59",
    "1890-04-01T00:00:00Z",
  ],
].map((moment) => ({
  source: 'LIST({Angelegt am}, STARTOF({Angelegt am}, "Tag"))',
  values: { "Angelegt am": moment },
}));

const MISTAKES = [
  ...[
    "1,5 + 1",
    "SUMME({Preis})",
    "{Pries}",
    "{Name} + 1",
    "IF(1",
    "(",
    ")",
    "„x“",
  ],
  ...[
    "ROUND({Preis}",
    "LET(a, 1)",
    "{Bestellungen.Betrag} * 2",
    "1 / 0",
    "a || b",
  ],
  ...[
    'REPT("x", 1000000)',
    'DATEVALUE("30.2.2026")',
    "{Name",
    '"x',
    "MAP(1)",
    "😀 + 1",
  ],
  ...[
    'DATETIME_FORMAT(NOW(), "HH", "+01:00")',
    'REGEX_MATCH("a", "(")',
    "\ud83d",
    "",
  ],
  ...[
    "SQRT(-1)",
    "POWER(10, 400)",
    "DATE(0, 1, 1)",
    'ERROR("Halt")',
    "  Preis  ",
  ],
];

test("Formeln ergeben im Browser dasselbe wie auf dem Server", async ({
  page,
}) => {
  const { outputFiles } = await build({
    stdin: {
      contents: ["index", "example", "random"]
        .map((name) => `export * from "@/lib/formulas/${name}";`)
        .join("\n"),
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "iife",
    globalName: "Formulas",
    write: false,
  });
  const code = outputFiles[0]!.text;
  runInThisContext(code);

  const random = new Formulas.RandomFormulas(SEED);
  const cases: Case[] = [
    ...Formulas.FORMULA_FUNCTIONS.flatMap(({ examples }) =>
      examples.map(({ formula }) => ({ source: formula })),
    ),
    ...[...NUMBERS, ...TEXTS, ...PATTERNS, ...MISTAKES].map((source) => ({
      source,
    })),
    ...DATES,
    ...MOMENTS,
    ...Array.from({ length: 400 }, (_, index) => ({
      source: index % 4 === 0 ? random.noise() : random.formula(),
    })),
  ];
  const given = JSON.stringify(cases);
  await page.addScriptTag({ content: code });
  const inBrowser = JSON.parse(await page.evaluate(outcomesOf, given));
  expect(inBrowser).toEqual(JSON.parse(outcomesOf(given)));
});
