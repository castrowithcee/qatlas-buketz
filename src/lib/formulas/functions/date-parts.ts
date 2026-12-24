import {
  dateValue,
  difference,
  momentAt,
  partsOf,
  toMoment,
  utc,
  clockOf,
  isTimeUnit,
  parseUnit,
  type DateValue,
  type Unit,
} from "../dates";
import { dayNumber, isoWeek, weekdayOf } from "../date-format";
import { fail } from "../errors";
import {
  BOOLEAN,
  DAY,
  isMoment,
  MOMENT,
  NUMBER,
  TEXT,
  type Type,
} from "../types";
import { decimal, fold } from "../values";
import { anyMoment, mayBeTime, mixed } from "./date-common";
import {
  date,
  define,
  integer,
  optional,
  unit,
  type Call,
  type Param,
} from "./define";

const WEEK_STARTS = new Map([
  ["sunday", 0],
  ["sonntag", 0],
  ["monday", 1],
  ["montag", 1],
]);
const WEEK_HINT = "Die Woche beginnt mit „Sunday“ oder „Monday“";

const weekStart: Param<number> = {
  needs: "ein Wochentag",
  accepts: ({ kind }) =>
    kind === "text" || kind === "blank" || kind === "unknown",
  problem: (value) =>
    typeof value === "string" && WEEK_STARTS.has(fold(value))
      ? null
      : WEEK_HINT,
  read(value) {
    if (value === null) return 0;
    const found =
      typeof value === "string" ? WEEK_STARTS.get(fold(value)) : undefined;
    return found ?? fail("invalid_argument", WEEK_HINT);
  },
};

const dayOf = (value: DateValue, timeZone: string) => {
  const { year, month, day } = partsOf(value, timeZone);
  return dayNumber(year, month, day);
};

const part = (
  name: string,
  description: string,
  formula: string,
  result: string,
  keywords: string[],
  of: (value: DateValue, timeZone: string) => number,
) =>
  define({
    name,
    group: "Datum",
    syntax: `${name}(datum)`,
    description,
    examples: [[formula, result]],
    keywords,
    params: [date],
    result: NUMBER,
    usesTimeZone: anyMoment,
    run: ({ timeZone }, value) => decimal(of(value, timeZone)),
  });

/** The first moment of the period on the clock, and the first one of the next period. */
function periodOf(clock: number, by: Unit): [start: number, next: number] {
  const at = new Date(clock);
  const year = at.getUTCFullYear();
  const month = at.getUTCMonth() + 1;
  const day = at.getUTCDate();
  if (by === "year") return [utc(year, 1, 1), utc(year + 1, 1, 1)];
  if (by === "quarter" || by === "month") {
    const length = by === "quarter" ? 3 : 1;
    const first = month - ((month - 1) % length);
    return [utc(year, first, 1), utc(year, first + length, 1)];
  }
  if (by === "week") {
    const monday = day - ((weekdayOf(dayNumber(year, month, day)) + 6) % 7);
    return [utc(year, month, monday), utc(year, month, monday + 7)];
  }
  if (by === "day") return [utc(year, month, day), utc(year, month, day + 1)];
  const length = {
    hour: 3_600_000,
    minute: 60_000,
    second: 1000,
    millisecond: 1,
  }[by];
  const start = Math.floor(clock / length) * length;
  return [start, start + length];
}

function boundary(
  value: DateValue,
  by: Unit,
  end: boolean,
  timeZone: string,
): DateValue {
  const moment = value.time || isTimeUnit(by);
  const from = moment ? toMoment(value, timeZone) : value;
  const clock = clockOf(from, timeZone);
  const [start, next] = periodOf(clock, by);
  if (!moment) return dateValue(end ? next - 86_400_000 : start, false);
  // Within a day the offset stays, so that the second of two equal hours stays itself.
  if (isTimeUnit(by)) {
    return dateValue(from.at - (clock - (end ? next - 1 : start)), true);
  }
  return end
    ? dateValue(momentAt(next, timeZone).at - 1, true)
    : momentAt(start, timeZone);
}

const boundaryType = (call: Call): Type => {
  const [type] = call.types;
  if (type?.kind !== "date") return type?.kind === "unknown" ? type : DAY;
  return mayBeTime(call, 1) ? MOMENT : type;
};

const edge = (name: "STARTOF" | "ENDOF", word: string, result: string) =>
  define({
    name,
    group: "Datum",
    syntax: `${name}(datum, einheit)`,
    description: `Der ${word} Zeitpunkt oder Tag der Woche, des Monats oder einer anderen Einheit, in der das Datum liegt.`,
    examples: [[`${name}({Lieferdatum}, "Monat")`, result]],
    keywords:
      name === "STARTOF"
        ? ["beginn", "anfang", "monatsanfang"]
        : ["ende", "monatsende", "monatsletzter"],
    params: [date, unit],
    result: boundaryType,
    usesTimeZone: (call) => isMoment(boundaryType(call)),
    run: ({ timeZone }, value, by) =>
      boundary(value, by, name === "ENDOF", timeZone),
  });

const order = (name: "IS_BEFORE" | "IS_AFTER", word: string, result: string) =>
  define({
    name,
    group: "Datum",
    syntax: `${name}(datum1, datum2)`,
    description: `Ja, wenn das erste Datum ${word} dem zweiten liegt.`,
    examples: [[`${name}({Lieferdatum}, TODAY())`, result]],
    keywords: [word, "vergleichen", "datum"],
    params: [date, date],
    result: BOOLEAN,
    usesTimeZone: mixed,
    run(run, left, right) {
      const sign = run.compare(left, right)!;
      return name === "IS_BEFORE" ? sign < 0 : sign > 0;
    },
  });

const AGO: [Unit, one: string, more: string][] = [
  ["year", "Jahr", "Jahren"],
  ["month", "Monat", "Monaten"],
  ["day", "Tag", "Tagen"],
  ["hour", "Stunde", "Stunden"],
  ["minute", "Minute", "Minuten"],
];

const relative = (name: "FROMNOW" | "TONOW", description: string) =>
  define({
    name,
    group: "Datum",
    syntax: `${name}(datum)`,
    description,
    examples: [[`${name}({Angelegt am})`, "vor 1 Monat"]],
    keywords: ["abstand", "her", "relativ", "seit"],
    params: [date],
    result: TEXT,
    usesNow: true,
    usesTimeZone: true,
    run({ now, timeZone }, value) {
      let present = dateValue(now, true);
      // A day is only ever compared with today.
      if (!value.time) {
        present = dateValue(dayOf(present, timeZone) * 86_400_000, false);
      }
      for (const [by, one, more] of value.time ? AGO : AGO.slice(0, 3)) {
        const count = difference(present, value, by, timeZone);
        if (count === 0) continue;
        const words = `${Math.abs(count)} ${Math.abs(count) === 1 ? one : more}`;
        return count < 0 ? `vor ${words}` : `in ${words}`;
      }
      return value.time ? "gerade eben" : "heute";
    },
  });

/** Truncated, so that DATE(2027, 13, 1) is January of the next year and day 0 the one before. */
const calendarDate = (year: number, month: number, day: number) => {
  if (year < 1 || year > 9999) {
    fail("date_range", "Das Datum liegt außerhalb der Jahre 1 bis 9999");
  }
  return dateValue(utc(year, month, day), false);
};

export const calendarFunctions = [
  define({
    name: "DATE",
    group: "Datum",
    syntax: "DATE(jahr, monat, tag)",
    description:
      "Baut ein Datum, wobei zu große Monate und Tage in die nächste Zeit weiterzählen.",
    examples: [["DATE(2026, 12, 24)", "24.12.2026"]],
    keywords: ["datum", "erstellen", "zusammensetzen"],
    params: [integer, integer, integer],
    result: DAY,
    run: (_, year, month, day) => calendarDate(year, month, day),
  }),
  define({
    name: "DATEDIF",
    group: "Datum",
    syntax: "DATEDIF(von, bis, einheit)",
    description: "Die ganzen Einheiten vom ersten bis zum zweiten Datum.",
    examples: [['DATEDIF(TODAY(), {Lieferdatum}, "Tage")', "38"]],
    keywords: ["differenz", "abstand", "zeitraum", "dauer"],
    params: [date, date, unit],
    result: NUMBER,
    usesTimeZone: (call) =>
      mixed(call) || (anyMoment(call) && !isShort(call, 2)),
    run: ({ timeZone }, from, to, by) =>
      decimal(difference(from, to, by, timeZone)),
  }),
  define({
    name: "DATETIME_DIFF",
    group: "Datum",
    syntax: "DATETIME_DIFF(datum1, datum2, einheit)",
    description:
      "Das erste Datum minus das zweite in ganzen Einheiten, ohne Angabe in Sekunden, anders herum als DATEDIF.",
    examples: [['DATETIME_DIFF({Lieferdatum}, TODAY(), "Wochen")', "5"]],
    keywords: ["differenz", "abstand", "dauer"],
    params: [date, date, optional(unit)],
    result: NUMBER,
    usesTimeZone: (call) =>
      mixed(call) ||
      (anyMoment(call) && call.types.length > 2 && !isShort(call, 2)),
    run: ({ timeZone }, left, right, by = "second") =>
      decimal(difference(right, left, by, timeZone)),
  }),
  define({
    name: "DAYS",
    group: "Datum",
    syntax: "DAYS(bis, von)",
    description: "Die Tage vom zweiten bis zum ersten Datum.",
    examples: [["DAYS({Lieferdatum}, TODAY())", "38"]],
    keywords: ["tage", "differenz", "abstand"],
    params: [date, date],
    result: NUMBER,
    usesTimeZone: anyMoment,
    run: ({ timeZone }, to, from) =>
      decimal(difference(from, to, "day", timeZone)),
  }),
  part(
    "YEAR",
    "Das Jahr eines Datums.",
    "YEAR({Lieferdatum})",
    "2027",
    ["jahr"],
    (v, z) => partsOf(v, z).year,
  ),
  part(
    "MONTH",
    "Der Monat eines Datums als Zahl von 1 bis 12.",
    "MONTH({Lieferdatum})",
    "1",
    ["monat"],
    (v, z) => partsOf(v, z).month,
  ),
  part(
    "DAY",
    "Der Tag im Monat.",
    "DAY({Lieferdatum})",
    "31",
    ["tag"],
    (v, z) => partsOf(v, z).day,
  ),
  part(
    "HOUR",
    "Die Stunde eines Zeitpunkts von 0 bis 23.",
    "HOUR({Angelegt am})",
    "9",
    ["stunde", "uhrzeit"],
    (v, z) => partsOf(v, z).hour,
  ),
  part(
    "MINUTE",
    "Die Minute eines Zeitpunkts.",
    "MINUTE({Angelegt am})",
    "15",
    ["minute"],
    (v, z) => partsOf(v, z).minute,
  ),
  part(
    "SECOND",
    "Die Sekunde eines Zeitpunkts.",
    "SECOND({Angelegt am})",
    "0",
    ["sekunde"],
    (v, z) => partsOf(v, z).second,
  ),
  define({
    name: "WEEKDAY",
    group: "Datum",
    syntax: "WEEKDAY(datum, wochenbeginn)",
    description:
      "Der Wochentag als Zahl ab 0, ab Sonntag oder mit „Monday“ ab Montag.",
    examples: [
      ["WEEKDAY({Lieferdatum})", "0"],
      ['WEEKDAY({Lieferdatum}, "Monday")', "6"],
    ],
    keywords: ["wochentag"],
    params: [date, optional(weekStart)],
    result: NUMBER,
    usesTimeZone: (call) => isMoment(call.types[0]!),
    run: ({ timeZone }, value, start = 0) =>
      decimal((weekdayOf(dayOf(value, timeZone)) - start + 7) % 7),
  }),
  part(
    "WEEKNUM",
    "Die Kalenderwoche nach ISO, wie in Deutschland üblich.",
    "WEEKNUM({Lieferdatum})",
    "4",
    ["kalenderwoche", "kw", "woche"],
    (v, z) => isoWeek(dayOf(v, z)),
  ),
  part(
    "QUARTER",
    "Das Quartal von 1 bis 4.",
    "QUARTER({Lieferdatum})",
    "1",
    ["quartal", "vierteljahr"],
    (v, z) => Math.ceil(partsOf(v, z).month / 3),
  ),
  define({
    name: "IS_SAME",
    group: "Datum",
    syntax: "IS_SAME(datum1, datum2, einheit)",
    description:
      "Ja, wenn beide Daten in derselben Einheit liegen, ohne Angabe wenn sie genau gleich sind.",
    examples: [['IS_SAME({Lieferdatum}, DATE(2027, 1, 1), "Monat")', "Ja"]],
    keywords: ["gleich", "selber", "derselbe"],
    params: [date, date, optional(unit)],
    result: BOOLEAN,
    usesTimeZone: (call) =>
      mixed(call) || (call.types.length > 2 && anyMoment(call)),
    run(run, left, right, by) {
      if (!by) return run.compare(left, right) === 0;
      const start = (value: DateValue) =>
        boundary(value, by, false, run.timeZone);
      return run.compare(start(left), start(right)) === 0;
    },
  }),
  order("IS_BEFORE", "vor", "Nein"),
  order("IS_AFTER", "nach", "Ja"),
  edge("STARTOF", "erste", "01.01.2027"),
  edge("ENDOF", "letzte", "31.01.2027"),
  relative(
    "FROMNOW",
    "Sagt in Worten, wie lange ein Datum her ist oder wann es kommt.",
  ),
  relative(
    "TONOW",
    "Sagt wie FROMNOW in Worten, wie lange ein Datum her ist oder wann es kommt.",
  ),
];

/** Whether the unit is known to be shorter than a day, which needs no zone between moments. */
function isShort({ constant }: Call, argument: number) {
  const name = constant(argument);
  const known = typeof name === "string" ? parseUnit(name) : null;
  return known !== null && isTimeUnit(known);
}
