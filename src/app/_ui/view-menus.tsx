"use client";

import { useState } from "react";
import type { Presentation } from "@/lib/views/rules";
import { FilterChip } from "./chip";
import { ColumnSheet } from "./column-sheet";
import {
  activeFilters,
  chosenColumns,
  filterValueName,
  type DisplayChoices,
  type DisplayOptions,
} from "./display-options";
import { TypedValue } from "./filter";
import { Icon } from "./icons";
import { laneId } from "./lane";
import { Menu, type MenuItem } from "./menu";
import { PRESENTATION } from "./presentations";
import { useMedia } from "./use-media";

type Props<Options extends DisplayOptions> = {
  choices: DisplayChoices;
  options: Options;
  /** Takes effect at once. */
  onChange: (next: Options) => void;
};

/** A phone has no room for a button of its own for sorting. */
const PHONE = "(width < 48rem)";

const TRIGGER = "shrink-0 max-md:px-2!";

const setFilter = <Options extends DisplayOptions>(
  options: Options,
  key: string,
  values: string[],
): Options => {
  const filters = { ...options.filters };
  if (values.length > 0) filters[key] = values;
  else delete filters[key];
  return { ...options, filters };
};

/** The values of one field, or first the fields and then the values of the chosen one. */
function FilterMenu<Options extends DisplayOptions>({
  choices,
  options,
  onChange,
  field,
  onToggle,
  children,
  className,
}: Props<Options> & {
  /** The menu is that of this field alone. */
  field?: string;
  onToggle?: (isOpen: boolean) => void;
  children: React.ReactNode;
  className?: string;
}) {
  const [opened, setOpened] = useState<string>();
  const groups = choices.filters;
  const group = groups.find(({ id }) => id === (field ?? opened));
  const chosen = (group && options.filters[group.id]) ?? [];
  const values = group
    ? [
        ...group.options.map(({ id }) => id),
        ...chosen.filter((id) => !group.options.some((one) => one.id === id)),
      ]
    : [];
  const count = activeFilters(options.filters, choices.filters).length;
  const items: MenuItem[] = group
    ? [
        ...(group.single
          ? [{ id: "all", label: "Alle", checked: chosen.length === 0 }]
          : []
        ).map((item) => ({ ...item, keep: true, group: group.name })),
        ...values.map((value) => ({
          id: `value:${value}`,
          label: filterValueName(group, value),
          checked: chosen.includes(value),
          toggle: !group.single,
          keep: true,
          group: group.name,
        })),
        ...(chosen.length > 0
          ? [
              {
                id: "remove",
                label: "Filter entfernen",
                icon: "close" as const,
                separated: true,
              },
            ]
          : []),
        ...(field
          ? []
          : [
              {
                id: "back",
                label: "Alle Felder",
                icon: "back" as const,
                more: false,
                keep: true,
                separated: chosen.length === 0,
              },
            ]),
      ]
    : [
        ...groups.map(({ id, name }) => {
          const set = options.filters[id]?.length;
          return {
            id: `field:${id}`,
            label: set ? `${name} (${set})` : name,
            more: true,
            group: "Filtern nach",
          };
        }),
        ...(count > 0
          ? [
              {
                id: "clear",
                label: "Alle Filter entfernen",
                icon: "close" as const,
                separated: true,
              },
            ]
          : []),
      ];

  function select(id: string) {
    if (id === "clear") onChange({ ...options, filters: {} });
    else if (id === "back") setOpened(undefined);
    else if (id.startsWith("field:")) setOpened(id.slice("field:".length));
    else if (group) {
      const value = id.slice("value:".length);
      const next =
        id === "remove" || id === "all"
          ? []
          : group.single
            ? [value]
            : chosen.includes(value)
              ? chosen.filter((one) => one !== value)
              : [...chosen, value];
      onChange(setFilter(options, group.id, next));
    }
  }

  return (
    <Menu
      label={group ? `Filter: ${group.name}` : "Filter"}
      look="quiet"
      className={className}
      items={items}
      onSelect={select}
      searchable
      onToggle={(isOpen) => {
        if (!isOpen) setOpened(undefined);
        onToggle?.(isOpen);
      }}
      footer={
        group?.input && (
          <TypedValue
            key={group.id}
            group={group}
            onAdd={(typed) =>
              onChange(
                setFilter(
                  options,
                  group.id,
                  group.single ? [typed] : [...new Set([...chosen, typed])],
                ),
              )
            }
          />
        )
      }
    >
      {children}
    </Menu>
  );
}

/** One chip per filtered field and, behind them, another way into the filters. */
export function FilterChips<Options extends DisplayOptions>(
  props: Props<Options>,
) {
  const { choices, options, onChange } = props;
  // The chip of an open menu stays, also when its last value has just been unchecked.
  const [open, setOpen] = useState<string>();
  const active = activeFilters(options.filters, choices.filters);
  const chips = choices.filters.flatMap(({ id, name }) => {
    const filter = active.find(({ key }) => key === id);
    return filter || id === open
      ? [{ key: id, name, values: filter?.values ?? "" }]
      : [];
  });
  if (chips.length === 0) return null;
  return (
    <>
      {chips.map(({ key, name, values }) => (
        <FilterChip
          key={key}
          removeLabel={`Filter ${name}${values && `: ${values}`} entfernen`}
          onRemove={() => {
            setOpen(undefined);
            onChange(setFilter(options, key, []));
          }}
        >
          <FilterMenu
            {...props}
            field={key}
            className="min-w-0 px-2!"
            onToggle={(isOpen) => setOpen(isOpen ? key : undefined)}
          >
            <span className="text-muted">{name}</span>
            <span className="max-w-64 truncate">{values}</span>
          </FilterMenu>
        </FilterChip>
      ))}
      <FilterMenu {...props} className="shrink-0">
        <Icon name="plus" />
        Filter
      </FilterMenu>
    </>
  );
}

const DIRECTIONS = [
  { id: "up", name: "Aufsteigend" },
  { id: "down", name: "Absteigend" },
];

function sortItems(
  { sorts }: DisplayChoices,
  options: DisplayOptions,
): MenuItem[] {
  return [
    ...sorts.map(({ id, name }) => ({
      id: `sort:${id}`,
      label: name,
      checked: options.sort === id,
      keep: true,
      group: "Sortieren nach",
    })),
    ...DIRECTIONS.map(({ id, name }) => ({
      id: `direction:${id}`,
      label: name,
      checked: options.descending === (id === "down"),
      keep: true,
      group: "Richtung",
    })),
  ];
}

/** The options after a choice in one of the items of sorting or display. */
function chosen<Options extends DisplayOptions>(
  choices: DisplayChoices,
  options: Options,
  item: string,
): Options {
  const [kind, ...rest] = item.split(":");
  const value = rest.join(":");
  switch (kind) {
    case "sort":
      return { ...options, sort: value };
    case "direction":
      return { ...options, descending: value === "down" };
    case "view":
      return { ...options, presentation: value as Presentation };
    case "group":
      return { ...options, group: value };
    case "columns":
      return { ...options, columns: value };
  }
  const shown = options.fields ?? choices.defaultColumns;
  const fields = shown.includes(value)
    ? shown.filter((id) => id !== value)
    : [...shown, value];
  return { ...options, fields: chosenColumns(choices, fields) };
}

export type Lanes = { key: string; name: string }[];

/** Filter, sorting and display of what the page lists. */
export function ViewMenus<Options extends DisplayOptions>({
  lanes,
  columnHint,
  ...props
}: Props<Options> & {
  /** The columns of the board, to jump to one without swiping. */
  lanes?: Lanes;
  /** Stands where the columns of the table are ordered. */
  columnHint: string;
}) {
  const { choices, options, onChange } = props;
  const phone = useMedia(PHONE);
  const [ordering, setOrdering] = useState(false);
  const presentation = options.presentation ?? choices.presentations[0];
  const count = activeFilters(options.filters, choices.filters).length;
  const columns = options.fields ?? choices.defaultColumns;
  const sorted =
    options.sort !== choices.defaultSort &&
    choices.sorts.find(({ id }) => id === options.sort)?.name;

  const display: MenuItem[] = [
    ...choices.presentations.map((id) => ({
      id: `view:${id}`,
      label: PRESENTATION[id].name,
      icon: PRESENTATION[id].icon,
      checked: presentation === id,
      keep: true,
      group: "Darstellung",
    })),
    ...(presentation === "board"
      ? choices.lanes.map(({ id, name }) => ({
          id: `columns:${id}`,
          label: name,
          checked: options.columns === id,
          keep: true,
          group: "Spalten nach",
        }))
      : choices.groups.map(({ id, name }) => ({
          id: `group:${id}`,
          label: name,
          checked: options.group === id,
          keep: true,
          group: "Gruppieren nach",
        }))),
    ...(phone ? sortItems(choices, options) : []),
    ...(presentation === "table"
      ? [
          ...choices.columns.map(({ id, name }) => ({
            id: `column:${id}`,
            label: name,
            checked: columns.includes(id),
            toggle: true,
            keep: true,
            group: "Spalten",
          })),
          { id: "order", label: "Spalten ordnen …", icon: "move" as const },
        ]
      : []),
    ...(presentation === "board" && lanes && lanes.length > 1
      ? lanes.map(({ key, name }) => ({
          id: `lane:${key}`,
          label: name,
          group: "Zur Spalte",
        }))
      : []),
  ];

  function select(id: string) {
    if (id === "order") setOrdering(true);
    else if (id.startsWith("lane:")) {
      const lane = document.getElementById(laneId(id.slice("lane:".length)));
      lane?.scrollIntoView({ inline: "start", block: "nearest" });
      lane?.focus({ preventScroll: true });
    } else onChange(chosen(choices, options, id));
  }

  return (
    <div className="flex shrink-0 items-center md:gap-0.5">
      <FilterMenu {...props} className={TRIGGER}>
        <Icon name="filter" />
        <span className="max-md:sr-only">Filter</span>
        {count > 0 && <b className="tabular-nums">{count}</b>}
      </FilterMenu>
      {!phone && (
        <span className="max-md:hidden">
          <Menu
            label="Sortieren"
            look="quiet"
            icon="sort"
            className={TRIGGER}
            items={sortItems(choices, options)}
            onSelect={select}
          >
            {sorted && <span className="sr-only">Sortiert nach </span>}
            <span className="max-w-40 truncate">{sorted || "Sortieren"}</span>
          </Menu>
        </span>
      )}
      <Menu
        label="Anzeige"
        look="quiet"
        icon="sliders"
        className={TRIGGER}
        items={display}
        onSelect={select}
      >
        <span className="max-md:sr-only">Anzeige</span>
      </Menu>
      {ordering && (
        <ColumnSheet
          choices={choices}
          hint={columnHint}
          columns={columns}
          onChange={(fields) =>
            onChange({ ...options, fields: chosenColumns(choices, fields) })
          }
          onClose={() => setOrdering(false)}
        />
      )}
    </div>
  );
}
