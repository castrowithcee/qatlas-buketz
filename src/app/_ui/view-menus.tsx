"use client";

import { useState } from "react";
import type { ScheduleRule } from "@/lib/tasks/schedule";
import type { Presentation } from "@/lib/views/rules";
import { FilterChip } from "./chip";
import { useColumnLevel } from "./column-menu";
import type { FieldLinks } from "./display-context";
import {
  activeFilters,
  chosenColumns,
  shownColumns,
  type DisplayChoices,
  type DisplayOptions,
} from "./display-options";
import { BACK, filterLevel, setFilter } from "./filter-level";
import { Icon, type IconName } from "./icons";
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

/** From here on the columns are searched rather than scrolled through. */
const MANY_COLUMNS = 10;

const TRIGGER = "shrink-0 max-md:px-2!";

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
  const level = filterLevel({
    choices,
    options,
    onChange,
    field: field ?? opened,
    back: field ? undefined : "Alle Felder",
  });
  const count = activeFilters(options.filters, choices.filters).length;
  const items: MenuItem[] = level?.items ?? [
    ...choices.filters.map(({ id, name }) => {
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
    else if (id === BACK) setOpened(undefined);
    else if (level) level.select(id);
    else setOpened(id.slice("field:".length));
  }

  return (
    <Menu
      label={level?.label ?? "Filter"}
      look="quiet"
      className={className}
      items={items}
      onSelect={select}
      searchable
      onToggle={(isOpen) => {
        if (!isOpen) setOpened(undefined);
        onToggle?.(isOpen);
      }}
      footer={level?.footer}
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

const RULES: { id: ScheduleRule; name: string; icon: IconName }[] = [
  {
    id: "none",
    name: "Nicht verschieben, Konflikte zeigen",
    icon: "warning",
  },
  { id: "overlap", name: "Nur bei Überschneidung verschieben", icon: "follow" },
  {
    id: "gap",
    name: "Immer mit gleichem Abstand verschieben",
    icon: "forward",
  },
];

export const ruleName = (rule: ScheduleRule) =>
  RULES.find(({ id }) => id === rule)!.name;

/** What a Gantt chart does when a task moves in time. */
const scheduleItems = ({
  rule = "none",
  skipWeekends = false,
}: DisplayOptions): MenuItem[] => [
  ...RULES.map(({ id, name, icon }) => ({
    id: `rule:${id}`,
    label: name,
    icon,
    checked: rule === id,
    keep: true,
    group: "Abhängige Aufgaben beim Verschieben",
  })),
  {
    id: "weekends:skip",
    label: "Wochenenden überspringen",
    checked: skipWeekends,
    toggle: true,
    keep: true,
    group: "Arbeitstage",
  },
];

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
    case "rule":
      return { ...options, rule: value as ScheduleRule };
    case "weekends":
      return { ...options, skipWeekends: !options.skipWeekends };
  }
  const shown = shownColumns(choices, options);
  const fields = shown.includes(value)
    ? shown.filter((id) => id !== value)
    : [...shown, value];
  return { ...options, fields: chosenColumns(choices, fields) };
}

export type Lanes = { key: string; name: string }[];

/** Filter, sorting and display of what the page lists. */
export function ViewMenus<Options extends DisplayOptions>({
  lanes,
  fieldLinks,
  ...props
}: Props<Options> & {
  /** The columns of the board, to jump to one without swiping. */
  lanes?: Lanes;
  fieldLinks?: FieldLinks;
}) {
  const { choices, options, onChange } = props;
  const phone = useMedia(PHONE);
  // Steps into the menu of the display: first the columns, then what the chosen one offers.
  const [choosing, setChoosing] = useState(false);
  const [column, setColumn] = useState<string>();
  const presentation = options.presentation ?? choices.presentations[0];
  const count = activeFilters(options.filters, choices.filters).length;
  const columns = shownColumns(choices, options);
  const level = useColumnLevel({
    ...props,
    fieldLinks,
    column: column ?? choices.nameColumn.id,
    onBack: () => setColumn(undefined),
  });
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
      : // The days are the groups of a calendar.
        (presentation === "calendar" ? [] : choices.groups).map(
          ({ id, name }) => ({
            id: `group:${id}`,
            label: name,
            checked: options.group === id,
            keep: true,
            group: "Gruppieren nach",
          }),
        )),
    ...(presentation === "gantt" ? scheduleItems(options) : []),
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
          ...(options.fields
            ? [
                {
                  id: "default",
                  label: "Standardspalten",
                  icon: "undo" as const,
                  keep: true,
                  separated: true,
                },
              ]
            : []),
          // A phone shows no headings, which offer the same.
          ...(phone
            ? [
                {
                  id: "choose",
                  label: "Spalte wählen",
                  icon: "columns" as const,
                  more: true,
                  separated: !options.fields,
                },
              ]
            : []),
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

  const offered: MenuItem[] = [
    choices.nameColumn,
    ...columns.flatMap(
      (id) => choices.columns.find((one) => one.id === id) ?? [],
    ),
  ].map(({ id, name }) => ({
    id: `open:${id}`,
    label: name,
    more: true,
    group: "Spalte wählen",
  }));

  function select(id: string) {
    if (column !== undefined) level.select(id);
    else if (id === "choose") setChoosing(true);
    else if (id === BACK) setChoosing(false);
    else if (id.startsWith("open:")) setColumn(id.slice("open:".length));
    else if (id === "default") onChange({ ...options, fields: null });
    else if (id.startsWith("lane:")) {
      const lane = document.getElementById(laneId(id.slice("lane:".length)));
      lane?.scrollIntoView({ inline: "start", block: "nearest" });
      lane?.focus({ preventScroll: true });
    } else onChange(chosen(choices, options, id));
  }

  return (
    <div className="flex max-w-full shrink-0 flex-wrap items-center md:gap-0.5">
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
        label={
          column !== undefined
            ? level.label
            : choosing
              ? "Spalte wählen"
              : "Anzeige"
        }
        look="quiet"
        icon="sliders"
        className={TRIGGER}
        items={
          column !== undefined
            ? level.items
            : choosing
              ? [
                  ...offered,
                  {
                    id: BACK,
                    label: "Zurück",
                    icon: "back",
                    keep: true,
                    separated: true,
                  },
                ]
              : display
        }
        onSelect={select}
        searchable={
          column !== undefined ||
          (presentation === "table" && choices.columns.length > MANY_COLUMNS)
        }
        description={column !== undefined ? level.description : undefined}
        footer={column !== undefined && level.footer}
        onToggle={(isOpen) => {
          if (isOpen) return;
          setChoosing(false);
          setColumn(undefined);
          level.reset();
        }}
      >
        <span className="max-md:sr-only">Anzeige</span>
      </Menu>
    </div>
  );
}
