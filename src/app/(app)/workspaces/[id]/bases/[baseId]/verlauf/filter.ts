import type { Query } from "@/app/_ui/history/items";
import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import type { BaseHistoryFilter } from "@/lib/bases";
import { addDays } from "@/lib/tasks/calendar-days";
import { fromLocalTime } from "@/lib/tasks/local-time";

/** The filter of the history of a base in its address. */
export const FILTER_KEYS = [
  "tabelle",
  "person",
  "agent",
  "von",
  "bis",
] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type AskedFilter = Partial<Record<FilterKey, string>>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (day: string) =>
  DAY.test(day) &&
  !Number.isNaN(Date.parse(day)) &&
  new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);
const startOf = (day: string) =>
  fromLocalTime({ date: day, time: "00:00" }, DEFAULT_TIME_ZONE) ?? undefined;

/** What the address asks for. Anything that cannot be is left out. */
export function askedFilter(query: Query): AskedFilter {
  return Object.fromEntries(
    FILTER_KEYS.flatMap((key) => {
      const value = query[key];
      if (typeof value !== "string" || value === "") return [];
      if ((key === "von" || key === "bis") && !isDay(value)) return [];
      return [[key, value]];
    }),
  );
}

/** The days are those of the time zone in which the history shows times, the last one included. */
export function toHistoryFilter({
  tabelle,
  person,
  agent,
  von,
  bis,
}: AskedFilter): BaseHistoryFilter {
  return {
    tableId: tabelle,
    accountId: person,
    tokenId: agent,
    from: von && startOf(von),
    to: bis && startOf(addDays(bis, 1)),
  };
}
