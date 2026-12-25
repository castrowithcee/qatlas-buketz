import {
  groupText,
  summaryText,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-text";
import { DEFAULT_TIME_ZONE } from "@/lib/accounts/time-zone-rules";
import type {
  AppEntry,
  AppEntryGroup,
  AppValue,
  AppViewSummary,
} from "@/lib/apps";
import { periodOf } from "@/lib/bases/periods";
import type { BaseInterval } from "@/lib/bases/rules";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import type { AppFields } from "./data";
import { shownField } from "./values";

/** What the groups and summaries of a view are called and come to. */

const NONE = "Ohne Wert";

/** What a group is called by its value, or by one of the values of an entry. */
export function groupName(
  value: AppEntryGroup["value"],
  fieldId: string,
  fields: AppFields,
  interval: BaseInterval = "day",
): string {
  if (value === null) return NONE;
  if (typeof value === "object") return value.name ?? "Ohne Namen";
  const field = shownField(fieldId, fields);
  // Of a link an entry only tells the name.
  if (!field || field.type === "link") return String(value);
  return groupText(field, { value }, interval, []);
}

const dayOf = new Intl.DateTimeFormat("sv-SE", {
  timeZone: DEFAULT_TIME_ZONE,
});
/**
 * The period of a date or time that an entry has.
 * shortcut: days begin as in the default time zone, tell that of the base once another one is in use.
 */
function periodIn(value: AppValue, interval: BaseInterval): AppValue {
  const day = String(value);
  return periodOf(
    day.includes("T") ? dayOf.format(new Date(day)) : day,
    interval,
  );
}

export type AppSection = {
  key: string;
  /** Undefined without groups. */
  title?: string;
  /** Of all its entries. Null when an entry is in several groups, so that nobody knows. */
  count: number | null;
  entries: AppEntry[];
};

/** Entries in the order of their groups, cut where another one begins. */
export function sectionsOf(
  entries: AppEntry[],
  group: BaseViewOptions["group"] | undefined,
  fields: AppFields,
  summary: AppViewSummary | null,
): AppSection[] {
  const field = group && shownField(group.fieldId, fields);
  if (!group || !field) return [{ key: "all", count: null, entries }];
  const { fieldId, interval = "day" } = group;
  const isPeriod = ["date", "created_at", "updated_at"].includes(field.type);
  const isSingle = field.type !== "multi_select" && field.type !== "link";
  const counts = new Map(
    summary?.groups.map(({ value, count }) => [
      groupName(value, fieldId, fields, interval),
      count,
    ]),
  );
  const sections: AppSection[] = [];
  for (const entry of entries) {
    const names = [entry.values[fieldId] ?? []]
      .flat()
      .map((value) =>
        groupName(
          isPeriod ? periodIn(value, interval) : value,
          fieldId,
          fields,
          interval,
        ),
      );
    const title = names.join(", ") || NONE;
    const last = sections.at(-1);
    if (last?.title === title) last.entries.push(entry);
    else {
      sections.push({
        key: `${sections.length} ${title}`,
        title,
        count: (isSingle && counts.get(title)) || null,
        entries: [entry],
      });
    }
  }
  return sections;
}

/** What the view says of the values of its entries, such as "Bestand: Summe 443". */
export const summaryTexts = (
  chosen: BaseViewOptions["summaries"],
  told: AppEntryGroup["summary"],
  fields: AppFields,
): string[] =>
  Object.entries(chosen).flatMap(([id, kind]) => {
    const field = shownField(id, fields);
    const value = told[id] ?? null;
    if (!field) return [];
    return `${field.name}: ${summaryText(field, kind, {
      filled: Number(value ?? 0),
      [kind]: value,
    })}`;
  });
