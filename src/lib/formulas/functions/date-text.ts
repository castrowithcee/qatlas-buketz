import {
  dateToString,
  isTimeZone,
  partsOf,
  toDay,
  type DateValue,
} from "../dates";
import { formatDate, parseDateText } from "../date-format";
import { fail } from "../errors";
import { MAX_DATE_PATTERN_LENGTH } from "../limits";
import { DAY, isMoment, MOMENT, TEXT } from "../types";
import { anyMoment } from "./date-common";
import { date, define, optional, text, type Param } from "./define";

const ZONE_HINT = "Diese Zeitzone gibt es nicht, zum Beispiel „Europe/Berlin“";

const datePattern: Param<string> = {
  ...text,
  read(value, run, type) {
    const read = text.read(value, run, type);
    if (read.length <= MAX_DATE_PATTERN_LENGTH) return read;
    return fail("invalid_argument", "Das Muster ist zu lang");
  },
};

const zone: Param<string> = {
  ...text,
  problem: (value) =>
    typeof value === "string" && !isTimeZone(value) ? ZONE_HINT : null,
  read(value, run, type) {
    const read = text.read(value, run, type);
    if (read === "") return read;
    run.spendZone(read);
    if (isTimeZone(read)) return read;
    return fail("invalid_time_zone", ZONE_HINT);
  },
};

function readDate(
  written: string,
  pattern: string | undefined,
  timeZone: string,
): DateValue | null {
  if (written.trim() === "") return null;
  return (
    parseDateText(written, pattern, timeZone) ??
    fail("invalid_value", "Das ist kein gültiges Datum")
  );
}

export const dateTextFunctions = [
  define({
    name: "DATESTR",
    group: "Datum",
    syntax: "DATESTR(datum)",
    description: "Das Datum als Text in der Form JJJJ-MM-TT.",
    examples: [["DATESTR({Lieferdatum})", "2027-01-31"]],
    keywords: ["iso", "text", "datum"],
    params: [date],
    result: TEXT,
    usesTimeZone: anyMoment,
    run: ({ timeZone }, value) => dateToString(toDay(value, timeZone)),
  }),
  define({
    name: "TIMESTR",
    group: "Datum",
    syntax: "TIMESTR(datum)",
    description: "Die Uhrzeit als Text in der Form HH:mm:ss.",
    examples: [["TIMESTR({Angelegt am})", "09:15:00"]],
    keywords: ["uhrzeit", "zeit", "text"],
    params: [date],
    result: TEXT,
    usesTimeZone: anyMoment,
    run({ timeZone }, value) {
      const { hour, minute, second } = partsOf(value, timeZone);
      return [hour, minute, second]
        .map((part) => String(part).padStart(2, "0"))
        .join(":");
    },
  }),
  define({
    name: "DATETIME_FORMAT",
    group: "Datum",
    syntax: "DATETIME_FORMAT(datum, muster, zeitzone)",
    description:
      "Schreibt ein Datum nach einem Muster wie DD.MM.YYYY, auf Wunsch in einer anderen Zeitzone.",
    examples: [
      [
        'DATETIME_FORMAT({Lieferdatum}, "dddd, D. MMMM YYYY")',
        "Sonntag, 31. Januar 2027",
      ],
      [
        'DATETIME_FORMAT({Angelegt am}, "HH:mm [Uhr]", "Asia/Tokyo")',
        "17:15 Uhr",
      ],
    ],
    keywords: ["format", "formatieren", "text", "darstellung"],
    params: [date, optional(datePattern), optional(zone)],
    result: TEXT,
    usesTimeZone: (call) => isMoment(call.types[0]!) && !call.constant(2),
    run: ({ timeZone }, value, pattern, other) =>
      formatDate(
        value,
        pattern || (value.time ? "DD.MM.YYYY, HH:mm" : "DD.MM.YYYY"),
        other || timeZone,
      ),
  }),
  define({
    name: "DATETIME_PARSE",
    group: "Datum",
    syntax: "DATETIME_PARSE(text, muster)",
    description:
      "Liest einen Zeitpunkt aus einem Text, ohne Muster in der Form TT.MM.JJJJ oder JJJJ-MM-TT.",
    examples: [
      ['DATETIME_PARSE("24.12.2026 18:00")', "24.12.2026, 18:00"],
      ['DATETIME_PARSE("12/2026", "MM/YYYY")', "01.12.2026, 00:00"],
    ],
    keywords: ["lesen", "umwandeln", "text in datum"],
    params: [text, optional(datePattern)],
    result: MOMENT,
    usesTimeZone: true,
    run: ({ timeZone }, written, pattern) =>
      readDate(written, pattern, timeZone),
  }),
  define({
    name: "DATEVALUE",
    group: "Datum",
    syntax: "DATEVALUE(text)",
    description: "Liest ein Datum ohne Uhrzeit aus einem Text.",
    examples: [['DATEVALUE("24.12.2026")', "24.12.2026"]],
    keywords: ["datwert", "lesen", "umwandeln"],
    params: [text],
    result: DAY,
    // A text with an offset can be another day here.
    usesTimeZone: true,
    run({ timeZone }, written) {
      const read = readDate(written, undefined, timeZone);
      return read && toDay(read, timeZone);
    },
  }),
];
