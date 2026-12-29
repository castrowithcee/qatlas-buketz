"use client";

import { useState } from "react";
import type { ScheduleRule } from "@/lib/tasks/schedule";
import type { BaseInterval, CardSize } from "@/lib/bases/rules";
import { MAX_SUMMARY_FIELDS } from "@/lib/bases/rules";
import { FilterChip } from "./chip";
import { useColumnLevel } from "./column-menu";
import { ConditionChips } from "./condition-chips";
import { ConditionMenu } from "./condition-menu";
import { NO_CONDITIONS } from "./conditions";
import type { ColumnActions, FieldLinks } from "./display-context";
import {
  activeFilters,
  chosenColumns,
  filterCount,
  shownColumns,
  type Choice,
  type DisplayChoices,
  type DisplayOptions,
} from "./display-options";
import { BACK, setFilter, useFilterLevel } from "./filter-level";
import { Icon, type IconName } from "./icons";
import { laneId } from "./lane";
import { Menu, type MenuItem } from "./menu";
import { SEARCH_FROM } from "./option";
import { PRESENTATION, type AnyPresentation } from "./presentations";
import { useMedia } from "./use-media";
import {
  addSort,
  groupItems,
  sortItems as sortingItems,
  sortLevel,
  summariesLevel,
  summaryLevel,
} from "./view-levels";

type Props<Options extends DisplayOptions> = {
  choices: DisplayChoices;
  options: Options;
  /** Takes effect at once. */
  onChange: (next: Options) => void;
  /** Leads to what connects conditions, where the page offers them. */
  onNest?: () => void;
};

/** A phone has no room for a button of its own for sorting. */
const PHONE = "(width < 48rem)";

const TRIGGER = "shrink-0 max-md:px-2!";

const conditionsOf = <Options extends DisplayOptions>({
  choices,
  options,
  onChange,
}: Props<Options>) =>
  choices.conditions && {
    fields: choices.conditions,
    filter: options.conditions ?? NO_CONDITIONS,
    onFilter: (conditions: DisplayOptions["conditions"]) =>
      onChange({ ...options, conditions }),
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
  const [isOpen, setOpen] = useState(false);
  const level = useFilterLevel({
    choices,
    options,
    onChange,
    field: field ?? opened,
    isOpen: isOpen || field === undefined,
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
      lookup={level?.lookup}
      onToggle={(isOpen) => {
        setOpen(isOpen);
        if (!isOpen) setOpened(undefined);
        onToggle?.(isOpen);
      }}
      footer={level?.footer}
    >
      {children}
    </Menu>
  );
}

/** What is filtered by, to change and remove it, and behind that another way into the filters. */
export function FilterChips<Options extends DisplayOptions>(
  props: Props<Options>,
) {
  const conditions = conditionsOf(props);
  return !conditions ? (
    <ValueChips {...props} />
  ) : conditions.filter.conditions.length > 0 ? (
    <ConditionChips {...conditions} onNest={props.onNest!} />
  ) : null;
}

/** One chip per filtered field. */
function ValueChips<Options extends DisplayOptions>(props: Props<Options>) {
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
  choices: DisplayChoices,
  options: DisplayOptions,
): MenuItem[] {
  if (choices.maxSorts) return sortingItems(choices, options);
  const { sorts } = choices;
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
const scheduleItems = (
  { hasRule }: DisplayChoices,
  { rule = "none", skipWeekends = false }: DisplayOptions,
): MenuItem[] => [
  ...(hasRule ? RULES : []).map(({ id, name, icon }) => ({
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

const CARD_SIZE: Record<CardSize, string> = {
  small: "Klein",
  medium: "Mittel",
  large: "Groß",
};

const imageItems = (images: Choice[], chosen = ""): MenuItem[] =>
  images.map(({ id, name, icon }) => ({
    id: `image:${id}`,
    label: name,
    icon,
    checked: chosen === id,
    keep: true,
    group: "Bild aus",
  }));
/** On a board there is an image only once a field for it is chosen. */
const NO_IMAGE: Choice = { id: "", name: "Kein Bild", icon: "close" };

/** What the cards of a gallery look like. */
const cardItems = (
  { images = [] }: DisplayChoices,
  { imageField = images[0]?.id, cardSize = "medium" }: DisplayOptions,
): MenuItem[] => [
  ...imageItems(images, imageField),
  ...(Object.keys(CARD_SIZE) as CardSize[]).map((size) => ({
    id: `size:${size}`,
    label: CARD_SIZE[size],
    checked: cardSize === size,
    keep: true,
    group: "Kartengröße",
  })),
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
      return choices.maxSorts
        ? addSort(choices, options, value)
        : { ...options, sort: value };
    case "direction":
      return { ...options, descending: value === "down" };
    case "view":
      return { ...options, presentation: value as AnyPresentation };
    case "group":
      return { ...options, group: value };
    case "columns":
      return { ...options, columns: value };
    case "rule":
      return { ...options, rule: value as ScheduleRule };
    case "weekends":
      return { ...options, skipWeekends: !options.skipWeekends };
    case "image": {
      // A gallery takes the first one without a choice.
      const isUsual =
        options.presentation === "gallery" &&
        options.imageField === undefined &&
        choices.images?.[0]?.id === value;
      return isUsual ? options : { ...options, imageField: value || undefined };
    }
    case "size":
      return { ...options, cardSize: value as CardSize };
    case "interval":
      return { ...options, interval: value as BaseInterval };
    case "groups":
      return { ...options, groupsDescending: value === "down" };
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
  columnActions,
  ...props
}: Props<Options> & {
  /** The columns of the board, to jump to one without swiping. */
  lanes?: Lanes;
  fieldLinks?: FieldLinks;
  columnActions?: ColumnActions;
}) {
  const { choices, options, onChange } = props;
  const phone = useMedia(PHONE);
  // Steps into the menu of the display: first the columns, then what the chosen one offers.
  const [choosing, setChoosing] = useState(false);
  const [column, setColumn] = useState<string>();
  /** Behind an item of sorting: the field. */
  const [sorting, setSorting] = useState<string>();
  /** Behind the summaries: the column, or null for all of them. */
  const [summary, setSummary] = useState<string | null>();
  const presentation = options.presentation ?? choices.presentations[0];
  const count = filterCount(choices, options);
  const conditions = conditionsOf(props);
  /** The columns of a list are what stands beside its names, and nothing else can move them. */
  const isFields = conditions !== undefined;
  /** Its groups are chosen beside it, and nothing else of the display changes what it draws. */
  const isChart = presentation === "chart";
  const hasColumns = !isChart && (presentation === "table" || isFields);
  const inner =
    (sorting !== undefined && sortLevel(choices, options, sorting)) ||
    (summary === null && summariesLevel(choices, options)) ||
    (summary &&
      summaryLevel(choices, options, summary, MAX_SUMMARY_FIELDS, true)) ||
    null;
  const columns = shownColumns(choices, options);
  const level = useColumnLevel({
    ...props,
    fieldLinks,
    columnActions,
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
    ...(presentation === "gallery" ? cardItems(choices, options) : []),
    ...(presentation === "board" && choices.images?.length
      ? imageItems([NO_IMAGE, ...choices.images], options.imageField)
      : []),
    ...(presentation === "board"
      ? choices.lanes.map(({ id, name, icon }) => ({
          // Where fields are listed the columns are the groups, so that both have the same entries.
          id: `${isFields ? "group" : "columns"}:${id}`,
          label: name,
          icon,
          checked: (isFields ? options.group : options.columns) === id,
          keep: true,
          group: "Spalten nach",
        }))
      : // The days are the groups of a calendar.
        (presentation === "calendar" || isChart ? [] : choices.groups).map(
          ({ id, name, icon }) => ({
            id: `group:${id}`,
            label: name,
            icon,
            checked: options.group === id,
            keep: true,
            group: "Gruppieren nach",
          }),
        )),
    ...(presentation === "gantt" ? scheduleItems(choices, options) : []),
    ...(isChart ? [] : groupItems(choices, options)),
    ...(phone && !isChart ? sortItems(choices, options) : []),
    ...(hasColumns
      ? [
          ...choices.columns.map(({ id, name, icon }) => ({
            id: `column:${id}`,
            label: name,
            icon,
            checked: columns.includes(id),
            toggle: true,
            keep: true,
            group: isFields ? "Felder zeigen" : "Spalten",
          })),
          ...(options.fields
            ? [
                {
                  id: "default",
                  label: !isFields
                    ? "Standardspalten"
                    : presentation === "gallery" || presentation === "board"
                      ? "Übliche Felder zeigen"
                      : "Alle Felder zeigen",
                  icon: "undo" as const,
                  keep: true,
                  separated: true,
                },
              ]
            : []),
          // The headings of a table offer the same, but there are none on a phone and elsewhere.
          ...(phone || presentation !== "table"
            ? [
                {
                  id: "choose",
                  label: isFields ? "Felder ordnen" : "Spalte wählen",
                  icon: "columns" as const,
                  more: true,
                  separated: !options.fields,
                },
              ]
            : []),
        ]
      : []),
    ...(choices.summaries && !isChart
      ? [
          {
            id: "summaries",
            label: "Zusammenfassung",
            icon: "hash" as const,
            more: true,
            separated: true,
          },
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
    group: isFields ? "Felder ordnen" : "Spalte wählen",
  }));

  function select(id: string) {
    if (inner) {
      if (id.startsWith("summary:")) {
        return setSummary(id.slice("summary:".length));
      }
      const next = inner.select(id);
      if (next) return onChange(next);
      setSorting(undefined);
      setSummary(summary ? null : undefined);
    } else if (id.startsWith("sorted:")) {
      setSorting(id.slice("sorted:".length));
    } else if (id === "summaries") setSummary(null);
    else if (column !== undefined) level.select(id);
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

  const leave = () => {
    setSorting(undefined);
    setSummary(undefined);
  };
  const filterSign = (
    <>
      <Icon name="filter" />
      <span className="max-md:sr-only">Filter</span>
      {count > 0 && <b className="tabular-nums">{count}</b>}
    </>
  );
  return (
    <div className="flex max-w-full shrink-0 flex-wrap items-center md:gap-0.5">
      {conditions ? (
        <span data-filters className="flex">
          <ConditionMenu
            {...conditions}
            place={{ group: null, at: null }}
            onNest={props.onNest}
            className={TRIGGER}
          >
            {filterSign}
          </ConditionMenu>
        </span>
      ) : (
        <FilterMenu {...props} className={TRIGGER}>
          {filterSign}
        </FilterMenu>
      )}
      {!phone && !isChart && (
        <span className="max-md:hidden">
          <Menu
            label={inner?.label ?? "Sortieren"}
            look="quiet"
            icon="sort"
            className={TRIGGER}
            items={inner?.items ?? sortItems(choices, options)}
            onSelect={select}
            searchable
            onToggle={(isOpen) => {
              if (!isOpen) leave();
            }}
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
              ? isFields
                ? "Felder ordnen"
                : "Spalte wählen"
              : (inner?.label ?? "Anzeige")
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
              : (inner?.items ?? display)
        }
        onSelect={select}
        searchable={
          column !== undefined ||
          (hasColumns && choices.columns.length >= SEARCH_FROM)
        }
        lookup={column !== undefined ? level.lookup : undefined}
        description={column !== undefined ? level.description : undefined}
        footer={column !== undefined && level.footer}
        onToggle={(isOpen) => {
          if (isOpen) return;
          setChoosing(false);
          setColumn(undefined);
          leave();
          level.reset();
        }}
      >
        <span className="max-md:sr-only">Anzeige</span>
      </Menu>
    </div>
  );
}
