import { fieldOf, ME, NO_VALUE, NOBODY } from "@/app/_ui/display-options";
import type { Person } from "@/lib/tasks";
import { PRIORITIES } from "@/lib/tasks/rules";
import { entriesOfList, type ListIds } from "./task-lists";
import {
  filterGroups,
  type ViewGroup,
  type ViewOptions,
  type ViewSource,
} from "./view-options";

/** Values of a new task by the names of their inputs, sent and checked like entered ones. */
export type Presets = Record<string, string>;

/** Filters and groups by their key in the address, and the input that sets the value. */
const INPUTS: Record<string, string> = {
  status: "status",
  abschnitt: "section",
  zustaendig: "assignee",
  agent: "agent",
  prioritaet: "priority",
  typ: "type",
  etikett: "labels",
  meilenstein: "milestone",
};
const inputOf = (key: string) =>
  INPUTS[key] ??
  (key.startsWith("feld.") ? `field.${key.slice("feld.".length)}` : null);

const ids = (entries: { id: string }[]) => entries.map(({ id }) => id);
const active = (entries: { id: string; active: boolean }[]) =>
  ids(entries.filter((entry) => entry.active));

/** Without the lists of a project, on a page over several, a new task can still come into any. */
const listed = <E extends { id: string; listId?: string }>(
  entries: E[],
  { lists }: ViewSource,
  field: keyof ListIds,
) => (lists ? entriesOfList(entries, lists[field]) : entries);

/** Whether a new task can get this value, as its input sends it. */
function canHave(
  source: ViewSource,
  people: Person[],
  key: string,
  value: string,
): boolean {
  switch (key) {
    case "status":
      return active(listed(source.statuses, source, "status")).includes(value);
    case "abschnitt":
      return ids(source.sections).includes(value);
    case "zustaendig":
      return people.some(({ id, assignable }) => assignable && id === value);
    case "agent":
      return (source.agents ?? []).some(
        ({ id, selectable }) => selectable && id === value,
      );
    case "prioritaet":
      return (PRIORITIES as readonly string[]).includes(value);
    case "typ":
      return active(listed(source.types, source, "type")).includes(value);
    case "etikett":
      return active(source.labels).includes(value);
    case "meilenstein":
      return true;
  }
  const field = fieldOf(source.fields, key);
  if (!field || field.archived) return false;
  switch (field.type) {
    case "single_select":
    case "multi_select":
      return active(field.options).includes(value);
    case "person":
      return ids(people).includes(value);
    default:
      return true;
  }
}

/** The first chosen value in the order of the menu that a task can have. Null: that is none. */
function firstOf(
  source: ViewSource,
  people: Person[],
  key: string,
  chosen: string[],
): string | null {
  const offered = ids(
    filterGroups(source).find(({ id }) => id === key)!.options,
  );
  const isYesNo =
    key === "meilenstein" || fieldOf(source.fields, key)?.type === "checkbox";
  for (const raw of [...chosen].sort(
    (a, b) => offered.indexOf(a) - offered.indexOf(b),
  )) {
    if (["", NO_VALUE, NOBODY].includes(raw)) return null;
    const value = isYesNo ? String(raw === "ja") : raw === ME ? source.me : raw;
    if (canHave(source, people, key, value)) return value;
  }
  return null;
}

/**
 * What a new task gets where it is added: the value of its group, and else the first one of each
 * filter. Null: no new task can be in this group, such as one of a deactivated status.
 */
export function presetsOf(
  { group, filters }: Pick<ViewOptions, "group" | "filters">,
  source: ViewSource,
  /** Of those whom the filters and groups name the ones whom a task of the project can name. */
  people: Person[],
  /** Of the group; undefined for a place without one. */
  value?: ViewGroup["value"],
): Presets | null {
  const presets: Presets = {};
  const isGrouped = value !== undefined && group !== "keine";
  if (isGrouped && value !== null) {
    const input = inputOf(group);
    if (!input || !canHave(source, people, group, String(value))) return null;
    presets[input] = String(value);
  }
  for (const [key, chosen] of Object.entries(filters)) {
    const input = inputOf(key);
    if (!input || (isGrouped && key === group)) continue;
    const first = firstOf(source, people, key, chosen);
    if (first !== null) presets[input] = first;
  }
  return presets;
}
