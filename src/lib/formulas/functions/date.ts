import { addToDate, dateValue, isTimeUnit, parseUnit, toDay } from "../dates";
import { DAY, isMoment, MOMENT, type Type } from "../types";
import { date, define, number, unit, type Call } from "./define";

/** Whether a day becomes a moment, which only a known unit rules out. */
const addsTime = ({ constant }: Call, argument: number) => {
  const name = constant(argument);
  const known = typeof name === "string" ? parseUnit(name) : null;
  return known === null || isTimeUnit(known);
};

const dateAfterAdding = (call: Call): Type => {
  const [type] = call.types;
  if (type?.kind !== "date") return type?.kind === "unknown" ? type : DAY;
  return addsTime(call, 2) ? MOMENT : type;
};

export const dateFunctions = [
  define({
    name: "TODAY",
    group: "Datum",
    syntax: "TODAY()",
    description: "Das heutige Datum.",
    examples: [["TODAY()", "24.12.2026"]],
    keywords: ["heute", "datum", "aktuell"],
    params: [],
    result: DAY,
    usesNow: true,
    usesTimeZone: true,
    run: ({ now, timeZone }) => toDay(dateValue(now, true), timeZone),
  }),
  define({
    name: "NOW",
    group: "Datum",
    syntax: "NOW()",
    description: "Das heutige Datum mit der Uhrzeit.",
    examples: [["NOW()", "24.12.2026, 10:30"]],
    keywords: ["jetzt", "uhrzeit", "zeitpunkt", "aktuell"],
    params: [],
    result: MOMENT,
    usesNow: true,
    run: ({ now }) => dateValue(now, true),
  }),
  define({
    name: "DATEADD",
    group: "Datum",
    syntax: "DATEADD(datum, anzahl, einheit)",
    description:
      "Rechnet eine Zeitspanne dazu, mit einer negativen Zahl zieht es sie ab.",
    examples: [
      ['DATEADD({Lieferdatum}, 2, "Wochen")', "14.02.2027"],
      ['DATEADD({Lieferdatum}, 1, "month")', "28.02.2027"],
      ['DATEADD({Lieferdatum}, 90, "Minuten")', "31.01.2027, 01:30"],
    ],
    keywords: ["dazurechnen", "verschieben", "später", "früher", "frist"],
    params: [date, number, unit],
    result: dateAfterAdding,
    usesTimeZone: (call) => isMoment(dateAfterAdding(call)),
    run: ({ timeZone }, from, amount, by) =>
      addToDate(from, amount.toNumber(), by, timeZone),
  }),
];
