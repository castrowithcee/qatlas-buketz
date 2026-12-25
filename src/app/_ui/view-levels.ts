import type { BaseInterval } from "@/lib/bases/rules";
import type { BaseSummary } from "@/lib/bases/view-options";
import {
  sortedBy,
  withSorting,
  type DisplayChoices,
  type DisplayOptions,
} from "./display-options";
import { BACK } from "./filter-level";
import type { MenuItem } from "./menu";

/** What the menus of a view offer behind one of their items: several sortings and the last line. */

export type Level<Options> = {
  label: string;
  items: MenuItem[];
  /** The options after the choice; null when the level is left. */
  select: (id: string) => Options | null;
};

const back = (label: string): MenuItem => ({
  id: BACK,
  label,
  icon: "back",
  keep: true,
  separated: true,
});

const nameOf = (list: { id: string; name: string }[], id: string) =>
  list.find((one) => one.id === id)?.name ?? "";

/** For a page that sorts by several: the chosen ones in their order, then what can be added. */
export function sortItems(
  choices: DisplayChoices,
  options: DisplayOptions,
): MenuItem[] {
  const chosen = sortedBy(choices, options);
  const isFull = chosen.length >= (choices.maxSorts ?? 1);
  return [
    ...chosen.map(({ id, descending }, at) => ({
      id: `sorted:${id}`,
      label: `${at + 1}. ${nameOf(choices.sorts, id)}, ${descending ? "absteigend" : "aufsteigend"}`,
      icon: descending ? ("down" as const) : ("up" as const),
      more: true,
      group: "Sortiert nach",
    })),
    ...choices.sorts
      .filter(({ id }) => !chosen.some((one) => one.id === id))
      .map(({ id, name }) => ({
        id: `sort:${id}`,
        label: name,
        keep: true,
        // Without a field the usual order holds.
        checked: id === choices.defaultSort && chosen.length === 0,
        disabled: isFull && id !== choices.defaultSort,
        group: chosen.length > 0 ? "Danach nach" : "Sortieren nach",
      })),
  ];
}

export function addSort<Options extends DisplayOptions>(
  choices: DisplayChoices,
  options: Options,
  id: string,
): Options {
  return withSorting(
    choices,
    options,
    id === choices.defaultSort
      ? []
      : [...sortedBy(choices, options), { id, descending: false }],
  );
}

/** One of the chosen sortings: its direction and its place among them. */
export function sortLevel<Options extends DisplayOptions>(
  choices: DisplayChoices,
  options: Options,
  id: string,
): Level<Options> | null {
  const all = sortedBy(choices, options);
  const at = all.findIndex((one) => one.id === id);
  if (at < 0) return null;
  const { descending } = all[at]!;
  const direction = (isDown: boolean): MenuItem => ({
    id: isDown ? "down" : "up",
    label: isDown ? "Absteigend" : "Aufsteigend",
    icon: isDown ? "down" : "up",
    checked: descending === isDown,
    keep: true,
    group: nameOf(choices.sorts, id),
  });
  return {
    label: `Sortieren nach ${nameOf(choices.sorts, id)}`,
    items: [
      direction(false),
      direction(true),
      {
        id: "earlier",
        label: "Früher sortieren",
        disabled: at === 0,
        keep: true,
        separated: true,
      },
      {
        id: "later",
        label: "Später sortieren",
        disabled: at === all.length - 1,
        keep: true,
      },
      { id: "remove", label: "Nicht mehr danach sortieren", icon: "close" },
      back("Zurück"),
    ],
    select(item) {
      if (item === BACK) return null;
      const rest = all.filter((one) => one.id !== id);
      if (item === "earlier" || item === "later") {
        rest.splice(item === "earlier" ? at - 1 : at + 1, 0, all[at]!);
        return withSorting(choices, options, rest);
      }
      if (item === "remove") return withSorting(choices, options, rest);
      return withSorting(
        choices,
        options,
        all.map((one) =>
          one.id === id ? { id, descending: item === "down" } : one,
        ),
      );
    },
  };
}

export const INTERVALS: { id: BaseInterval; name: string }[] = [
  { id: "day", name: "Tag" },
  { id: "week", name: "Woche" },
  { id: "month", name: "Monat" },
  { id: "year", name: "Jahr" },
];

/** What a chosen grouping leaves to choose, for a page that knows periods. */
export function groupItems(
  choices: DisplayChoices,
  options: DisplayOptions,
): MenuItem[] {
  if (!choices.periods || options.group === choices.groups[0]!.id) return [];
  return [
    ...(choices.periods.includes(options.group)
      ? INTERVALS.map(({ id, name }) => ({
          id: `interval:${id}`,
          label: name,
          checked: (options.interval ?? "day") === id,
          keep: true,
          group: "Zeitraum der Gruppen",
        }))
      : []),
    ...["up", "down"].map((id) => ({
      id: `groups:${id}`,
      label: id === "up" ? "Aufsteigend" : "Absteigend",
      checked: Boolean(options.groupsDescending) === (id === "down"),
      keep: true,
      group:
        options.presentation === "board"
          ? "Reihenfolge der Spalten"
          : "Reihenfolge der Gruppen",
    })),
  ];
}

export const SUMMARY_NAMES: Record<BaseSummary, string> = {
  count: "Anzahl mit Wert",
  sum: "Summe",
  average: "Durchschnitt",
  min: "Kleinster Wert",
  max: "Größter Wert",
};

const summed = ({ nameColumn, columns, summaries = {} }: DisplayChoices) =>
  [nameColumn, ...columns].filter(({ id }) => summaries[id]);

/** All columns the last line can tell something about. */
export function summariesLevel<Options extends DisplayOptions>(
  choices: DisplayChoices,
  options: Options,
): Level<Options> {
  return {
    label: "Zusammenfassung",
    items: [
      ...summed(choices).map(({ id, name, icon }) => {
        const chosen = options.summaries?.[id];
        return {
          id: `summary:${id}`,
          label: chosen ? `${name}: ${SUMMARY_NAMES[chosen]}` : name,
          icon,
          more: true,
          group: "Zusammenfassung",
        };
      }),
      back("Zurück"),
    ],
    select: () => null,
  };
}

/** What the last line tells of one column. `most`: of how many columns it can tell something. */
export function summaryLevel<Options extends DisplayOptions>(
  choices: DisplayChoices,
  options: Options,
  id: string,
  most: number,
  /** For a menu in which the column was chosen. */
  isInner = false,
): Level<Options> {
  const { [id]: chosen, ...others } = options.summaries ?? {};
  const isFull = !chosen && Object.keys(others).length >= most;
  const name = nameOf([choices.nameColumn, ...choices.columns], id);
  return {
    label: `Zusammenfassung von ${name}`,
    items: [
      {
        id: "none",
        label: "Keine",
        checked: !chosen,
        keep: isInner,
        group: name,
      },
      ...(choices.summaries?.[id] ?? []).map((one) => ({
        id: one,
        label: SUMMARY_NAMES[one],
        checked: chosen === one,
        disabled: isFull,
        keep: isInner,
        group: name,
      })),
      ...(isInner ? [back("Zurück")] : []),
    ],
    select(item) {
      if (item === BACK) return null;
      return {
        ...options,
        summaries:
          item === "none" ? others : { ...others, [id]: item as BaseSummary },
      };
    },
  };
}
