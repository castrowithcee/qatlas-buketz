import { addDays, monthOf, todayIn } from "@/lib/tasks/calendar-days";

/**
 * Which part of the calendar is shown stands in the address beside the display options. It is none
 * of them: no view stores it, and turning the page does not count as a change of the view.
 */

const MONTH_PARAM = "monat";
const DAY_PARAM = "tag";
export const CALENDAR_PARAMS = [MONTH_PARAM, DAY_PARAM];

export type Shown = {
  /** YYYY-MM */
  month: string;
  /** The day whose tasks a phone lists below the month. */
  day: string;
  today: string;
  /** What of it the address names. */
  params: URLSearchParams;
};

/** Four digits also for the days beside the month. */
const MONTH = /^(?!9999)[1-9]\d{3}-(0[1-9]|1[0-2])$/;
const isMonth = (text: string) => MONTH.test(text);
export const isDay = (text: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(text) &&
  isMonth(monthOf(text)) &&
  !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) &&
  addDays(text, 0) === text;

/** Without a valid month it is the one of today, without a valid day today or the first. */
export function readShown(
  query: URLSearchParams,
  timeZone: string,
  now = new Date(),
): Shown {
  const today = todayIn(timeZone, now);
  const params = new URLSearchParams();
  const asked = {
    month: query.get(MONTH_PARAM) ?? "",
    day: query.get(DAY_PARAM) ?? "",
  };
  const named = isDay(asked.day) ? asked.day : undefined;
  let month = named ? monthOf(named) : monthOf(today);
  if (isMonth(asked.month)) {
    month = asked.month;
    params.set(MONTH_PARAM, month);
  }
  if (named && monthOf(named) === month) params.set(DAY_PARAM, named);
  const day =
    params.get(DAY_PARAM) ?? (monthOf(today) === month ? today : `${month}-01`);
  return { month, day, today, params };
}

export const monthParams = (month: string) =>
  new URLSearchParams({ [MONTH_PARAM]: month });
export const dayParams = (day: string) =>
  new URLSearchParams({ [MONTH_PARAM]: monthOf(day), [DAY_PARAM]: day });

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat("de-DE", {
    ...options,
    timeZone: "UTC",
  });
  return (day: string) => formatter.format(new Date(`${day}T00:00:00Z`));
};
/** Donnerstag, 24. Dezember */
export const longDay = format({
  weekday: "long",
  day: "numeric",
  month: "long",
});
/** Dezember 2026 */
export const monthName = format({ month: "long", year: "numeric" });
