"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { isFilterGroup } from "@/lib/bases/entry-filter";
import { useConditionLevel } from "./condition-menu";
import { NO_CONDITIONS, type ConditionPlace } from "./conditions";
import type { Display } from "./display-context";
import {
  chosenColumns,
  NO_GROUP,
  shownColumns,
  type DisplayChoices,
  type DisplayOptions,
} from "./display-options";
import { BACK, useFilterLevel } from "./filter-level";
import type { MenuItem } from "./menu";

const NEW_CONDITION: ConditionPlace = { group: null, at: null };

/** What can be done with a column of a table, only as far as the page offers it for this one. */
export function columnItems(
  choices: DisplayChoices,
  options: DisplayOptions,
  column: string,
  /** Whether its field can be edited. */
  isField: boolean,
  /** Whether fields can be added beside it and described here. */
  canInsert = false,
): MenuItem[] {
  const isIn = (offered: { id: string }[]) =>
    offered.some(({ id }) => id === column);
  const shown = shownColumns(choices, options);
  const at = shown.indexOf(column);
  const name = [choices.nameColumn, ...choices.columns].find(
    ({ id }) => id === column,
  )?.name;
  const sorted = options.sort === column;
  const uses: MenuItem[] = [
    ...(isIn(choices.sorts)
      ? [
          {
            id: "up",
            label: "Aufsteigend sortieren",
            icon: "up" as const,
            checked: sorted && !options.descending,
            toggle: true,
          },
          {
            id: "down",
            label: "Absteigend sortieren",
            icon: "down" as const,
            checked: sorted && options.descending,
            toggle: true,
          },
        ]
      : []),
    ...(isIn(choices.conditions ?? choices.filters)
      ? [
          {
            id: "filter",
            label: "Danach filtern",
            icon: "filter" as const,
            more: true,
          },
        ]
      : []),
    ...(isIn(choices.groups)
      ? [
          {
            id: "group",
            label: "Danach gruppieren",
            icon: "layers" as const,
            checked: options.group === column,
            toggle: true,
          },
        ]
      : []),
  ];
  const table: MenuItem[] = [
    ...(canInsert && at >= 0
      ? [
          {
            id: "insert:left",
            label: "Feld links einfügen",
            icon: "insertLeft" as const,
          },
        ]
      : []),
    ...(canInsert
      ? [
          {
            id: "insert:right",
            label: "Feld rechts einfügen",
            icon: "insertRight" as const,
          },
        ]
      : []),
    ...(at >= 0
      ? [
          {
            id: "left",
            label: "Nach links schieben",
            icon: "back" as const,
            disabled: at === 0,
          },
          {
            id: "right",
            label: "Nach rechts schieben",
            icon: "forward" as const,
            disabled: at === shown.length - 1,
          },
          { id: "hide", label: "Ausblenden", icon: "eyeOff" as const },
        ]
      : []),
    ...(options.widths
      ? [
          {
            id: "widths",
            label: "Alle Breiten zurücksetzen",
            icon: "undo" as const,
          },
        ]
      : []),
  ];
  return [
    ...uses.map((item) => ({ ...item, group: name })),
    ...table.map((item, index) => ({ ...item, separated: index === 0 })),
    ...(isField
      ? [
          {
            id: "field",
            label: "Feld bearbeiten",
            icon: "edit" as const,
            separated: true,
          },
        ]
      : []),
    ...(isField && canInsert
      ? [
          {
            id: "description",
            label: "Beschreibung ändern",
            icon: "comment" as const,
          },
        ]
      : []),
    // The first field names the entries and cannot go.
    ...(isField && canInsert && column !== choices.nameColumn.id
      ? [
          {
            id: "delete",
            label: "Feld löschen",
            icon: "trash" as const,
            separated: true,
            danger: true,
          },
        ]
      : []),
  ];
}

/** The options after one of these items; choosing what is set takes it back. */
export function afterColumnItem<Options extends DisplayOptions>(
  choices: DisplayChoices,
  options: Options,
  column: string,
  item: string,
): Options {
  const shown = shownColumns(choices, options);
  switch (item) {
    case "up":
    case "down": {
      const descending = item === "down";
      const next =
        options.sort === column && options.descending === descending
          ? { ...options, sort: choices.defaultSort, descending: false }
          : { ...options, sort: column, descending };
      // The heading sorts by its column alone.
      return options.thenBy ? { ...next, thenBy: [] } : next;
    }
    case "group":
      return {
        ...options,
        group: options.group === column ? NO_GROUP : column,
      };
    case "hide":
      return {
        ...options,
        fields: chosenColumns(
          choices,
          shown.filter((id) => id !== column),
        ),
      };
    case "left":
    case "right": {
      const at = shown.indexOf(column);
      const next = shown.filter((id) => id !== column);
      next.splice(item === "left" ? at - 1 : at + 1, 0, column);
      return { ...options, fields: chosenColumns(choices, next) };
    }
    case "widths":
      return { ...options, widths: undefined };
  }
  return options;
}

/** What a column offers as the content of a menu, with the values of its filter behind one item. */
export function useColumnLevel<Options extends DisplayOptions>({
  choices,
  options,
  onChange,
  fieldLinks,
  columnActions,
  column,
  onBack,
}: Pick<Display, "choices" | "fieldLinks" | "columnActions"> & {
  options: Options;
  onChange: (next: Options) => void;
  column: string;
  /** For a menu in which the column was chosen: moving it keeps that menu open. */
  onBack?: () => void;
}) {
  const router = useRouter();
  const [isFiltering, setFiltering] = useState(false);
  /** The condition of the column that was there when its filter was opened, else a new one. */
  const [place, setPlace] = useState<ConditionPlace>(NEW_CONDITION);
  const condition = useConditionLevel({
    // Every heading has this level, and seldom one is open.
    fields: (isFiltering && choices.conditions) || [],
    filter: options.conditions ?? NO_CONDITIONS,
    onFilter: (conditions) => onChange({ ...options, conditions }),
    place,
    only: column,
  });
  const href = fieldLinks?.[column];
  const values = useFilterLevel({
    choices,
    options,
    onChange,
    field: isFiltering && !choices.conditions ? column : undefined,
    back: "Zurück",
  });
  const filter = !isFiltering ? null : choices.conditions ? condition : values;
  const own = columnItems(
    choices,
    options,
    column,
    href !== undefined || columnActions !== undefined,
    columnActions !== undefined,
  );
  function openFilter() {
    const at =
      options.conditions?.conditions.findIndex(
        (one) => !isFilterGroup(one) && one.fieldId === column,
      ) ?? -1;
    setPlace(at < 0 ? NEW_CONDITION : { group: null, at });
    setFiltering(true);
  }
  const chosen = [choices.nameColumn, ...choices.columns].find(
    ({ id }) => id === column,
  );
  return {
    label: filter?.label ?? `Spalte ${chosen?.name}`,
    description: filter ? undefined : chosen?.description,
    items: filter?.items ?? [
      ...own.map((item) => ({
        ...item,
        keep: onBack && (item.id === "left" || item.id === "right"),
      })),
      ...(onBack
        ? [
            {
              id: BACK,
              label: "Zurück",
              icon: "back" as const,
              keep: true,
              separated: true,
            },
          ]
        : []),
    ],
    footer: filter?.footer,
    lookup: filter?.lookup,
    select(id: string) {
      if (filter) {
        if (id === BACK) setFiltering(false);
        if (id !== BACK || choices.conditions) filter.select(id);
      } else if (id === BACK) onBack?.();
      else if (id === "filter") openFilter();
      else if (id === "insert:left") columnActions!.insert(column, "left");
      else if (id === "insert:right") columnActions!.insert(column, "right");
      else if (id === "description") columnActions!.edit(column, id);
      else if (id === "delete") columnActions!.remove(column);
      else if (id === "field" && columnActions) columnActions.edit(column);
      else if (id === "field") router.push(href!);
      else onChange(afterColumnItem(choices, options, column, id));
    },
    /** Once the menu is closed. */
    reset() {
      if (isFiltering && choices.conditions) condition.leave();
      setFiltering(false);
    },
  };
}
