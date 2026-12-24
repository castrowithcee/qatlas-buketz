import { describe, expect, it } from "vitest";
import { EXAMPLE_CONTEXT, EXAMPLE_TABLE } from "./example";
import {
  calculateFormula,
  checkFormula,
  formatFormulaValue,
  type FormulaContext,
} from "./index";

/** The result as shown, or the code of the error. */
function show(source: string, context: Partial<FormulaContext> = {}) {
  const checked = checkFormula(source, EXAMPLE_TABLE);
  if (!checked.ok) return `check:${checked.errors[0]!.code}`;
  const used = { ...EXAMPLE_CONTEXT, ...context };
  const result = calculateFormula(checked.formula, used);
  if (result.status === "error") return result.error.code;
  if (result.status !== "value") return result.status;
  return formatFormulaValue(result.value, checked.formula.type, used.timeZone);
}

const cases = (rows: [formula: string, expected: string][]) => {
  it.each(rows)("%s", (formula, expected) => {
    expect(show(formula)).toBe(expected);
  });
};

describe("logic", () => {
  cases([
    ["XOR(1, 1)", "Nein"],
    ['IFS(0, "a", 0, "b")', ""],
    ['IFS(0, "a", 1, 2)', "check:type_mismatch"],
    ['COALESCE(BLANK(), "", 0)', "0"],
    ["COALESCE(BLANK(), 0, 5)", "0"],
    ['ERROR("Halt")', "custom_error"],
    ['IFERROR(ERROR("Halt"), "weiter")', "weiter"],
    ["ISERROR(1 / 0)", "Ja"],
    ['IF(FALSE, ERROR("nie"), 1)', "1"],
  ]);
});

describe("text", () => {
  cases([
    ['LEFT("Ä🧀ö", 2)', "Ä🧀"],
    ['RIGHT("Ä🧀ö", 2)', "🧀ö"],
    ['LEFT("ab", 1000000000000)', "ab"],
    ['RIGHT("ab", 0)', ""],
    ['LEFT("ab", -1)', "invalid_argument"],
    ['MID("ab", 0, 1)', "invalid_argument"],
    ['MID("ab", 5, 1)', ""],
    ['FIND("ö", "Ä🧀ö")', "3"],
    ['FIND("z", "abc")', "0"],
    ['SEARCH("z", "abc")', ""],
    ['FIND("a", "abca", 2)', "4"],
    ['FIND("A", "abc")', "0"],
    ['SEARCH("ÄB", "xäb")', "2"],
    ['FIND("", "abc", 9)', "0"],
    ['SUBSTITUTE("aaa", "", "b")', "aaa"],
    ['SUBSTITUTE("aaaa", "aa", "b")', "bb"],
    ['SUBSTITUTE("a-b", "-", "+", 5)', "a-b"],
    ['REPLACE("a🧀c", 2, 1, "b")', "abc"],
    ['REPLACE("abc", 10, 1, "d")', "abcd"],
    ['REPT("", 1000000000000)', ""],
    ['REPT("ab", -1)', "invalid_argument"],
    ['REPT("ab", 1000000000)', "limit"],
    ['IFERROR(REPT("ab", 1000000000), "x")', "limit"],
    ['SPLIT("a🧀", "")', "a, 🧀"],
    ['SPLIT(",a,,b,", ",")', "a, b"],
    ['SPLIT(REPT(",", 20000), ",")', "limit"],
    ['PROPER("éCOLE o\'neil")', "École O'neil"],
    ['VALUE("19 %") * 100', "19"],
    ['VALUE("0.125")', "0,125"],
    ['VALUE("-1.234.567,5")', "-1234567,5"],
    ['VALUE("zwölf")', "invalid_value"],
    ['VALUE("")', ""],
    ['ENCODE_URL_COMPONENT("ä &")', "%C3%A4%20%26"],
    ["FORMAT_NUMBER(-0.001, 2)", "0,00"],
    ["FORMAT_NUMBER(-1234.5)", "-1.235"],
    ['CONTAINS("Straße", "RAß")', "Ja"],
    ["T(5)", ""],
    ['REGEX_EXTRACT("abc", "z")', ""],
    ['REGEX_REPLACE("abc", "x*", "-")', "-a-b-c-"],
    ['REGEX_REPLACE("ab", "(a)", "$$$1$9")', "$a$9b"],
    ['REGEX_REPLACE("ab", "(", "x")', "check:invalid_argument"],
    ['REGEX_EXTRACT("ab", "(?=a)")', "check:invalid_argument"],
    ['REGEX_REPLACE(REPT("a", 100000), "a*b|a", "")', "limit"],
    ['REGEX_REPLACE(REPT("a", 100000), "a", REPT("b", 100))', "limit"],
    ['REGEX_REPLACE(REPT("a", 1000), "", REPT("$0", 40000))', "limit"],
    ['LEN(REGEX_REPLACE(REPT("ab ", 2000), " ", ""))', "4000"],
    ['FIND(REPT("a", 50000) & "b", REPT("a", 100000))', "0"],
  ]);
});

describe("numbers", () => {
  cases([
    ["ABS(-2.5)", "2,5"],
    ["ROUND(-2.5)", "-3"],
    ["ROUNDUP(-2.1)", "-3"],
    ["ROUNDDOWN(-2.9)", "-2"],
    ["ROUNDUP(0.1 + 0.2, 1)", "0,3"],
    ["ROUNDDOWN(1 / 3 * 3)", "1"],
    ["CEILING(-2.5)", "-2"],
    ["FLOOR(-2.5)", "-3"],
    ["CEILING(7, 0)", "0"],
    ["CEILING(0.3, 0.1)", "0,3"],
    ["EVEN(-0.1)", "-2"],
    ["ODD(0)", "1"],
    ["MOD(-7, 3)", "2"],
    ["MOD(7, -3)", "-2"],
    ["MOD(1, 0)", "division_by_zero"],
    ["MOD(POWER(10, 300), 7)", "1"],
    ["POWER(2, 0.5) > 1.414", "Ja"],
    ["POWER(0, -1)", "division_by_zero"],
    ["POWER(-8, 0.5)", "invalid_argument"],
    ["POWER(10, 1000)", "number_range"],
    ["POWER(1.0000001, POWER(10, 300))", "number_range"],
    ["EXP(100000)", "number_range"],
    ["EXP(-POWER(10, 300))", "0"],
    ["SQRT(-1)", "invalid_argument"],
    ["LN(0)", "invalid_argument"],
    ["LOG(8, 2)", "3"],
    ["LOG(8, 1)", "invalid_argument"],
    ["PRODUCT(POWER(10, 300), POWER(10, 300), 0)", "number_range"],
    ["AVERAGE({Notiz.x})", "check:unknown_field"],
    ["MEDIAN(4, 1, 3, 2)", "2,5"],
    ["SIGN(0)", "0"],
  ]);
});

describe("dates", () => {
  cases([
    ["DATE(2028, 2, 29)", "29.02.2028"],
    ["DATE(2027, 2, 29)", "01.03.2027"],
    ["DATE(2027, 13, 0)", "31.12.2027"],
    ["DATE(0, 1, 1)", "date_range"],
    ["DATE(2027, 1000000000000, 1)", "date_range"],
    ['DATEVALUE("29.02.2027")', "invalid_value"],
    ['DATEVALUE("morgen")', "invalid_value"],
    ['DATETIME_PARSE("29.03.2026 02:30")', "29.03.2026, 03:30"],
    ['DATETIME_PARSE("1.2.26 3 PM", "D.M.YY h A")', "01.02.2026, 15:00"],
    ['DATETIME_PARSE("31/4/2026", "D/M/YYYY")', "invalid_value"],
    ['WEEKNUM(DATEVALUE("2027-01-01"))', "53"],
    ['WEEKNUM(DATEVALUE("2024-12-30"))', "1"],
    ['STARTOF(DATEVALUE("2026-12-31"), "Woche")', "28.12.2026"],
    ['ENDOF(DATEVALUE("2028-02-10"), "Monat")', "29.02.2028"],
    ['ENDOF(DATEVALUE("2026-05-10"), "Quartal")', "30.06.2026"],
    ['ENDOF(DATETIME_PARSE("29.03.2026 12:00"), "Tag")', "29.03.2026, 23:59"],
    [
      'DATETIME_DIFF(ENDOF(DATETIME_PARSE("29.03.2026"), "Tag"), DATETIME_PARSE("29.03.2026"), "Stunden")',
      "22",
    ],
    [
      'DATETIME_FORMAT(STARTOF(DATETIME_PARSE("2026-10-25T01:30:00Z"), "Stunde"), "HH:mm", "UTC")',
      "01:00",
    ],
    ['DATEDIF(DATE(2026, 1, 31), DATE(2026, 2, 28), "M")', "1"],
    ['DATETIME_DIFF(TODAY(), DATE(2026, 12, 25), "Tage")', "-1"],
    ['FROMNOW(DATEADD(NOW(), 2, "Stunden"))', "in 2 Stunden"],
    ["FROMNOW(TODAY())", "heute"],
    ["TONOW(DATE(2026, 12, 23))", "vor 1 Tag"],
    ['WEEKDAY(TODAY(), "Mittwoch")', "check:invalid_argument"],
    ['DATETIME_FORMAT(NOW(), "HH", "Mond/Basis")', "check:invalid_argument"],
    ['DATETIME_FORMAT(NOW(), "[YY] YY WW Q ddd MMM")', "YY 26 52 4 Do Dez"],
    ["WORKDAY(DATE(2026, 12, 26), 1)", "28.12.2026"],
    ["WORKDAY(DATE(2026, 12, 26), -1)", "25.12.2026"],
    ["WORKDAY(DATE(2026, 12, 28), -1, DATE(2026, 12, 25))", "24.12.2026"],
    ["WORKDAY(TODAY(), 1000000000000)", "date_range"],
    ["WORKDAY_DIFF(DATE(2026, 12, 28), DATE(2026, 12, 24))", "-3"],
    ["WORKDAY_DIFF(DATE(2026, 12, 26), DATE(2026, 12, 27))", "0"],
    ['WORKDAY(TODAY(), 1, "bald")', "invalid_value"],
    ["YEAR({Notiz})", "check:type_mismatch"],
    ["YEAR(BLANK())", ""],
  ]);
});

describe("lists", () => {
  cases([
    ['SORT(LIST("z", "Ä", "a"))', "a, Ä, z"],
    ["SORT(LIST(TRUE, FALSE))", "Nein, Ja"],
    ["SORT({Schlagworte}, LIST(1))", "check:type_mismatch"],
    ["FIRST(FILTER({Schlagworte}, FALSE))", ""],
    ["AT({Schlagworte}, 0)", ""],
    ["AT({Schlagworte}, 99)", ""],
    ["SLICE({Schlagworte}, 0)", "invalid_argument"],
    ["FIRST({Bestellungen}).Betrag", "100,00\u00a0€"],
    ["INCLUDES({Schlagworte}, 1)", "check:type_mismatch"],
    ["EVERY(FILTER({Schlagworte}, FALSE), FALSE)", "Ja"],
    ["LIST(1, LIST(2, 3), BLANK())", "1, 2, 3"],
    ['LIST(1, "a")', "check:type_mismatch"],
    ['COUNTALL("", {Schlagworte})', "3"],
    ['COUNTA("", {Schlagworte})', "2"],
    ['UNIQUE(SPLIT(REPT("a,", 5000), ","))', "a"],
  ]);
});

describe("dependence on the context", () => {
  it.each([
    ["DATETIME_DIFF(NOW(), {Angelegt am})", false],
    ['DATEDIF({Angelegt am}, NOW(), "Stunden")', false],
    ['DATEDIF({Angelegt am}, NOW(), "Tage")', true],
    ['DATETIME_FORMAT(NOW(), "HH", "UTC")', false],
    ["HOUR({Angelegt am})", true],
    ["YEAR({Lieferdatum})", false],
  ])("%s", (formula, expected) => {
    const checked = checkFormula(formula, EXAMPLE_TABLE);
    expect(checked.ok && checked.formula.usesTimeZone).toBe(expected);
  });
});
