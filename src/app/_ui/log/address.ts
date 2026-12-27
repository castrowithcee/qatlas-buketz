/** What somebody looks for in a log, as its address holds it. */

import { addDays } from "@/lib/tasks/calendar-days";
import { toLocalTime } from "@/lib/tasks/local-time";

export const PERIODS = [
  { id: "", name: "Jederzeit" },
  { id: "heute", name: "Heute" },
  { id: "7", name: "Letzte 7 Tage" },
  { id: "30", name: "Letzte 30 Tage" },
] as const;

export type LogState = {
  text: string;
  /** Chosen ids per filter; a missing filter does not filter. */
  filters: Record<string, string[]>;
  /** An id of PERIODS. Empty as soon as from or to is set. */
  period: string;
  /** Calendar days, YYYY-MM-DD. */
  from: string | null;
  to: string | null;
};

export const EMPTY_STATE: LogState = {
  text: "",
  filters: {},
  period: "",
  from: null,
  to: null,
};

export type LogParams = Record<string, string | string[] | undefined>;

const TEXT_LENGTH = 200;
const VALUES = 50;

/** A real day as the date input writes it; the database knows no year 0. */
function day(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const time = Date.parse(`${value}T00:00:00Z`);
  if (value < "0001" || Number.isNaN(time)) return null;
  return new Date(time).toISOString().startsWith(value) ? value : null;
}

const first = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : value?.[0];

/**
 * Reads `suche`, `zeit`, `von`, `bis` and one parameter per filter. `filters` names these and says
 * which values are one. Invalid values are ignored.
 */
export function readLogState(
  params: LogParams,
  filters: Record<string, (value: string) => boolean>,
): LogState {
  const chosen = Object.entries(filters).flatMap(([id, isValue]) => {
    const values = [...new Set([params[id] ?? []].flat().filter(isValue))];
    return values.length ? [[id, values.slice(0, VALUES)]] : [];
  });
  const from = day(first(params.von));
  const to = day(first(params.bis));
  const period = first(params.zeit);
  return {
    text: (first(params.suche) ?? "").trim().slice(0, TEXT_LENGTH),
    filters: Object.fromEntries(chosen),
    period:
      !from && !to && PERIODS.some(({ id }) => id === period) ? period! : "",
    from,
    to,
  };
}

/** The query string of a state with its question mark, empty without anything to hold. */
export function logQuery(state: LogState): string {
  const params = new URLSearchParams();
  if (state.text) params.set("suche", state.text);
  for (const [id, values] of Object.entries(state.filters)) {
    for (const value of values) params.append(id, value);
  }
  if (state.period) params.set("zeit", state.period);
  if (state.from) params.set("von", state.from);
  if (state.to) params.set("bis", state.to);
  return params.size ? `?${params}` : "";
}

export const isFiltered = (state: LogState) => logQuery(state) !== "";

/** The first and last day to show, both included, in the time zone of who looks. */
export function logDays(
  { period, from, to }: LogState,
  now: string,
  timeZone: string,
): { from: string | null; to: string | null } {
  if (!period) return { from, to };
  const today = toLocalTime(now, timeZone).date;
  const before = period === "heute" ? 0 : Number(period) - 1;
  return { from: addDays(today, -before), to: today };
}
