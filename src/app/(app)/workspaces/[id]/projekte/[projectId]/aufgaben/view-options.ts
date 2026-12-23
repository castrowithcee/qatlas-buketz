import type { FilterGroup, FilterValue } from "@/app/_ui/filter";
import type { CatalogEntry } from "@/lib/catalogs";
import type { ProjectFieldWithOptions } from "@/lib/fields";
import {
  checkFieldValue,
  type FieldType,
  type FieldValue,
} from "@/lib/fields/value";
import type {
  TaskFilter,
  TaskGroup,
  TaskGrouping,
  WorkspaceTaskFilter,
} from "@/lib/tasks";
import {
  PRIORITIES,
  type DueGroup,
  type TaskOrder,
  type TaskSort,
} from "@/lib/tasks/rules";
import { PRESENTATIONS, type Presentation } from "@/lib/views/rules";
import { choicesOf, PRIORITY_LABELS, type Choice } from "./values";

/**
 * The display options of the tasks of a project: the one place where the address and the filter
 * meet. List, board and table use it alike.
 */

/** What the project offers to filter, group and sort by; only what the actor sees. */
export type ViewSource = {
  /** Account id of the actor. */
  me: string;
  statuses: CatalogEntry[];
  types: CatalogEntry[];
  labels: CatalogEntry[];
  sections: Choice[];
  people: Choice[];
  /**
   * Set on the page with the own tasks of several projects: there are no sections, no order by hand
   * and no choice of the assignee, and each task names its project.
   */
  acrossProjects?: boolean;
  /** The projects to filter and group by, on that page. */
  projects?: Choice[];
  fields: Pick<
    ProjectFieldWithOptions,
    "fieldId" | "name" | "type" | "archived" | "options"
  >[];
};

/** Everything as it is written in the address. */
export type ViewOptions = {
  group: string;
  sort: string;
  descending: boolean;
  /** What the columns of the board stand for, named like the groups of the list. */
  columns: "status" | "abschnitt" | "projekt";
  /** Address parameter to its chosen values. */
  filters: FilterValue;
  /** Columns of the table beside the title, in their order; null for the default. */
  fields: string[] | null;
  /** Without it the address leaves the presentation to the open saved view. */
  presentation?: Presentation;
  /** The open saved view; it travels with the display, which may differ from it. */
  view?: string;
};

export const DEFAULT_VIEW: ViewOptions = {
  group: "abschnitt",
  sort: "reihenfolge",
  descending: false,
  columns: "status",
  filters: {},
  fields: null,
};

/** What an address without options shows. */
export const defaultView = ({ acrossProjects }: ViewSource): ViewOptions =>
  acrossProjects
    ? { ...DEFAULT_VIEW, group: "keine", sort: "deadline" }
    : DEFAULT_VIEW;

const FIELD_PREFIX = "feld.";
const NO_VALUE = "ohne";
const NOBODY = "niemand";
const ME = "ich";

/** Address parameters of the filters, in the order they are written. Fields follow them. */
const FILTER_KEYS = [
  "status",
  "zeige",
  "zustaendig",
  "prioritaet",
  "typ",
  "etikett",
  "projekt",
  "faellig",
  "deadline",
  "blockiert",
  "inarbeit",
  "meilenstein",
  "unvollstaendig",
];
const OWN_KEYS = [
  "felder",
  "gruppe",
  "spalten",
  "sortierung",
  "richtung",
  ...FILTER_KEYS,
];
const isOwn = (key: string) =>
  OWN_KEYS.includes(key) ||
  key === VIEW_PARAM ||
  key === PRESENTATION_PARAM ||
  key.startsWith(FIELD_PREFIX);

const VIEW_PARAM = "ansicht";
const PRESENTATION_PARAM = "darstellung";
const PRESENTATION_VALUES: Record<Presentation, string> = {
  list: "liste",
  board: "kanban",
  table: "tabelle",
};
const VIEW_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GROUPS = {
  keine: "Keine",
  abschnitt: "Abschnitt",
  status: "Status",
  zustaendig: "Zuständig",
  prioritaet: "Priorität",
  typ: "Typ",
};
/** Only over several projects. */
const ACROSS_GROUPS = { deadline: "Deadline", projekt: "Projekt" };
/** As written in the address, the group and its name; in the order of the groups. */
const DUE: [string, DueGroup, string][] = [
  ["ueberfaellig", "overdue", "Überfällig"],
  ["heute-morgen", "soon", "Heute und morgen"],
  ["sieben-tage", "week", "In den nächsten 7 Tagen"],
  ["spaeter", "later", "Später"],
  ["ohne", "none", "Ohne Deadline"],
  ["vergangen", "past", "Vergangen"],
];
const CLOSED_ONLY = "nur-abgeschlossene";
const SORTS: Record<string, [TaskSort, string]> = {
  reihenfolge: ["position", "Reihenfolge im Projekt"],
  prioritaet: ["priority", "Priorität"],
  deadline: ["deadline", "Deadline"],
  angelegt: ["createdAt", "Angelegt"],
  geaendert: ["updatedAt", "Letzte Änderung"],
};
const GROUPABLE: FieldType[] = ["single_select", "person", "checkbox"];

type Field = ViewSource["fields"][number];
const fieldKey = (field: Field) => `${FIELD_PREFIX}${field.fieldId}`;
const fieldName = ({ name, archived }: Field) =>
  archived ? `${name} (archiviert)` : name;
const fieldOf = (source: ViewSource, key: string) =>
  source.fields.find((field) => fieldKey(field) === key);
/** A blank text is no value, so it cannot collide with a text that reads "ohne". */
const emptyToken = (type: FieldType) =>
  type === "text" ? "" : type === "person" ? NOBODY : NO_VALUE;

const named = (entries: CatalogEntry[] | Field["options"]): Choice[] =>
  choicesOf(
    entries,
    entries.map(({ id }) => id),
  );

export const groupChoices = (source: ViewSource): Choice[] => [
  ...Object.entries(
    source.acrossProjects ? { ...GROUPS, ...ACROSS_GROUPS } : GROUPS,
  ).flatMap(([id, name]) =>
    source.acrossProjects && (id === "abschnitt" || id === "zustaendig")
      ? []
      : [{ id, name }],
  ),
  ...source.fields
    .filter(({ type }) => GROUPABLE.includes(type))
    .map((field) => ({ id: fieldKey(field), name: fieldName(field) })),
];

export const sortChoices = (source: ViewSource): Choice[] => [
  ...Object.entries(SORTS).flatMap(([id, [, name]]) =>
    source.acrossProjects && id === "reihenfolge" ? [] : [{ id, name }],
  ),
  ...source.fields.map((field) => ({
    id: fieldKey(field),
    name: fieldName(field),
  })),
];

const BUILT_IN_COLUMNS = {
  status: "Status",
  zustaendig: "Zuständige Person",
  prioritaet: "Priorität",
  typ: "Typ",
  etikett: "Etiketten",
  termin: "Termin",
  deadline: "Deadline",
};

/** Only over several projects. */
export const PROJECT_COLUMN = { id: "projekt", name: "Projekt" };

/** What the table can show beside the title. */
export const columnChoices = (source: ViewSource): Choice[] => [
  ...(source.acrossProjects ? [PROJECT_COLUMN] : []),
  ...Object.entries(BUILT_IN_COLUMNS).map(([id, name]) => ({ id, name })),
  ...source.fields.map((field) => ({
    id: fieldKey(field),
    name: fieldName(field),
  })),
];

export const defaultColumns = (source: ViewSource): string[] => [
  ...(source.acrossProjects ? [PROJECT_COLUMN.id] : []),
  ...Object.keys(BUILT_IN_COLUMNS),
  ...source.fields.filter(({ archived }) => !archived).map(fieldKey),
];

/** The chosen columns as they are kept: null when they are the default. */
export function chosenColumns(
  source: ViewSource,
  ids: string[],
): string[] | null {
  return ids.join() === defaultColumns(source).join() ? null : ids;
}

/** The sorting that the heading of a column stands for, null when it cannot be sorted by. */
export const sortOfColumn = (source: ViewSource, column: string) =>
  sortChoices(source).some(({ id }) => id === column) ? column : null;

/** An empty "felder=" is the title alone; only invalid ids are as good as none. */
function readColumns(
  params: URLSearchParams,
  source: ViewSource,
): string[] | null {
  const raw = params.getAll("felder");
  const known = columnChoices(source).map(({ id }) => id);
  const ids = [...new Set(raw.filter((id) => known.includes(id)))];
  if (ids.length === 0 && !(raw.length === 1 && raw[0] === "")) return null;
  return chosenColumns(source, ids);
}

const NOBODY_CHOICE = { id: NOBODY, name: "Niemand" };
const ME_CHOICE = { id: ME, name: "Ich" };
const YES_NO = [
  { id: "ja", name: "Ja" },
  { id: "nein", name: "Nein" },
];

const DEADLINE_UNTIL = "Deadline bis";

function fieldFilterGroup(source: ViewSource, field: Field): FilterGroup {
  const empty = { id: emptyToken(field.type), name: "Ohne Wert" };
  const group = { id: fieldKey(field), name: fieldName(field) };
  switch (field.type) {
    case "text":
    case "number":
    case "date":
      return { ...group, input: field.type, options: [empty] };
    case "checkbox":
      return { ...group, options: [...YES_NO, empty] };
    case "single_select":
    case "multi_select":
      return { ...group, options: [...named(field.options), empty] };
    case "person":
      return {
        ...group,
        options: [ME_CHOICE, NOBODY_CHOICE, ...source.people],
      };
  }
}

export function filterGroups(source: ViewSource): FilterGroup[] {
  return [
    { id: "status", name: "Status", options: named(source.statuses) },
    {
      id: "zeige",
      name: "Einblenden",
      options: [
        { id: "erledigt", name: "Erledigte" },
        { id: "verworfen", name: "Verworfene" },
        { id: CLOSED_ONLY, name: "Nur abgeschlossene" },
      ],
    },
    ...(source.acrossProjects
      ? [
          { id: "projekt", name: "Projekt", options: source.projects ?? [] },
          {
            id: "faellig",
            name: "Deadline",
            options: DUE.map(([id, , name]) => ({ id, name })),
          },
        ]
      : [
          {
            id: "zustaendig",
            name: "Zuständig",
            options: [ME_CHOICE, NOBODY_CHOICE, ...source.people],
          },
        ]),
    {
      id: "prioritaet",
      name: "Priorität",
      options: PRIORITIES.map((id) => ({ id, name: PRIORITY_LABELS[id] })),
    },
    {
      id: "typ",
      name: "Typ",
      options: [...named(source.types), { id: NO_VALUE, name: "Ohne Typ" }],
    },
    {
      id: "etikett",
      name: "Etikett",
      options: [
        ...named(source.labels),
        { id: NO_VALUE, name: "Ohne Etikett" },
      ],
    },
    {
      id: "deadline",
      name: source.acrossProjects ? DEADLINE_UNTIL : "Deadline",
      single: true,
      input: "date",
      // Over several projects the periods are a filter of their own.
      options: source.acrossProjects
        ? []
        : [
            { id: "ueberfaellig", name: "Überfällig" },
            { id: NO_VALUE, name: "Ohne Deadline" },
          ],
    },
    { id: "blockiert", name: "Blockiert", single: true, options: YES_NO },
    { id: "inarbeit", name: "In Bearbeitung", single: true, options: YES_NO },
    { id: "meilenstein", name: "Meilensteine", single: true, options: YES_NO },
    {
      id: "unvollstaendig",
      name: "Unvollständig",
      single: true,
      options: YES_NO,
    },
    ...source.fields.map((field) => fieldFilterGroup(source, field)),
  ];
}

/** The value as it is written in the address; null when it cannot be chosen. */
function readValue(
  source: ViewSource,
  group: FilterGroup,
  raw: string,
): string | null {
  const known = group.options.find(
    ({ id }) => id === raw || id === raw.toLowerCase(),
  );
  if (known) return known.id;
  if (!group.input) return null;
  if (group.input === "number" && raw.trim() === "") return null;
  const checked = checkFieldValue(
    group.input,
    group.input === "number" ? Number(raw) : raw,
    { optionIds: new Set(), accountIds: new Set() },
  );
  if (!checked.ok) return null;
  if (checked.value !== null) return String(checked.value);
  const empty = emptyToken(group.input);
  return group.options.some(({ id }) => id === empty) ? empty : null;
}

/** What Next.js hands to a page, as URLSearchParams. */
export function toSearchParams(
  record: Record<string, string | string[] | undefined>,
): URLSearchParams {
  return new URLSearchParams(
    Object.entries(record).flatMap(([key, value]) =>
      [value ?? []].flat().map((entry) => [key, entry]),
    ),
  );
}

/** Reads the address. Whatever is invalid or no longer visible is left out without an error. */
export function readView(
  params: URLSearchParams,
  source: ViewSource,
): ViewOptions {
  const chosen = (key: string, choices: Choice[], fallback: string) => {
    const raw = params.get(key);
    return choices.some(({ id }) => id === raw) ? raw! : fallback;
  };
  const filters: FilterValue = {};
  for (const group of filterGroups(source)) {
    const values = params
      .getAll(group.id)
      .map((raw) => readValue(source, group, raw))
      .filter((value) => value !== null);
    if (values.length > 0) {
      filters[group.id] = group.single ? [values[0]!] : [...new Set(values)];
    }
  }
  const defaults = defaultView(source);
  const view = params.get(VIEW_PARAM);
  const presentation = PRESENTATIONS.find(
    (one) => PRESENTATION_VALUES[one] === params.get(PRESENTATION_PARAM),
  );
  return {
    ...(presentation && { presentation }),
    ...(view && VIEW_ID.test(view) && { view: view.toLowerCase() }),
    group: chosen("gruppe", groupChoices(source), defaults.group),
    sort: chosen("sortierung", sortChoices(source), defaults.sort),
    descending: params.get("richtung") === "ab",
    columns:
      params.get("spalten") !==
      (source.acrossProjects ? "projekt" : "abschnitt")
        ? "status"
        : source.acrossProjects
          ? "projekt"
          : "abschnitt",
    filters,
    fields: readColumns(params, source),
  };
}

/**
 * The query of the address for these options, with "?" or empty. Defaults are left out, the order
 * is stable and parameters of others in current stay.
 */
export function viewQuery(
  options: ViewOptions,
  current: URLSearchParams = new URLSearchParams(),
): string {
  const query = new URLSearchParams(
    [...current].filter(([key]) => !isOwn(key)),
  );
  // The list is the default, but beside a saved view it has to be said.
  const { presentation } = options;
  if (presentation && (presentation !== "list" || options.view)) {
    query.append(PRESENTATION_PARAM, PRESENTATION_VALUES[presentation]);
  }
  if (options.group !== DEFAULT_VIEW.group) {
    query.append("gruppe", options.group);
  }
  if (options.columns !== DEFAULT_VIEW.columns) {
    query.append("spalten", options.columns);
  }
  if (options.sort !== DEFAULT_VIEW.sort) {
    query.append("sortierung", options.sort);
  }
  if (options.descending) query.append("richtung", "ab");
  if (options.fields) {
    for (const id of options.fields.length > 0 ? options.fields : [""]) {
      query.append("felder", id);
    }
  }
  const fields = Object.keys(options.filters)
    .filter((key) => key.startsWith(FIELD_PREFIX))
    .sort();
  for (const key of [...FILTER_KEYS, ...fields]) {
    for (const value of [...(options.filters[key] ?? [])].sort()) {
      query.append(key, value);
    }
  }
  if (options.view) query.append(VIEW_PARAM, options.view);
  const text = query.toString();
  return text && `?${text}`;
}

/** Address parameter that names a group once per further page of it. */
export const MORE_PARAM = "mehr";

/** The query that shows one more page of the group besides those in more. */
export const moreQuery = (options: ViewOptions, more: string[], key: string) =>
  viewQuery(
    options,
    new URLSearchParams([...more, key].map((one) => [MORE_PARAM, one])),
  );

/** How a chosen value reads; typed ones are not among the options of the group. */
export function filterValueName(group: FilterGroup, value: string): string {
  const known = group.options.find(({ id }) => id === value)?.name;
  if (known !== undefined) return known;
  if (group.input === "date") {
    const date = value.split("-").reverse().join(".");
    return group.id === "deadline" && group.name !== DEADLINE_UNTIL
      ? `bis ${date}`
      : date;
  }
  return group.input === "number" ? value.replace(".", ",") : value;
}

/** The filtered fields in the order of the filters, each with its chosen values in words. */
export function activeFilters(
  options: ViewOptions,
  source: ViewSource,
): { key: string; name: string; values: string }[] {
  return filterGroups(source).flatMap((group) => {
    const chosen = options.filters[group.id];
    if (!chosen?.length) return [];
    const values = chosen.map((value) => filterValueName(group, value));
    return [{ key: group.id, name: group.name, values: values.join(", ") }];
  });
}

function fieldValue(type: FieldType, me: string, value: string): FieldValue {
  if (value === emptyToken(type)) return null;
  if (type === "number") return Number(value);
  if (type === "checkbox") return value === "ja";
  return value === ME ? me : value;
}

/** Over several projects also what only the tasks of a workspace can be narrowed to. */
export type ViewFilter = TaskFilter &
  Pick<WorkspaceTaskFilter, "project" | "due">;

export type TaskQuery = {
  filter: ViewFilter;
  sort: TaskOrder;
  descending: boolean;
};

/** What listTasksPage and countTaskGroups take for these options. */
export function taskQuery(options: ViewOptions, source: ViewSource): TaskQuery {
  const { filters } = options;
  const filter: ViewFilter = {};
  const orNull = (values: string[], empty: string) => [
    ...new Set(
      values.map((v) => (v === empty ? null : v === ME ? source.me : v)),
    ),
  ];

  // A chosen status shows its tasks, whatever its category is.
  if (filters.status) filter.status = filters.status;
  else {
    const shown = filters.zeige ?? [];
    const closed = [
      ...(shown.includes("erledigt") ? (["done"] as const) : []),
      ...(shown.includes("verworfen") ? (["discarded"] as const) : []),
    ];
    if (shown.includes(CLOSED_ONLY)) {
      filter.statusCategory = closed.length
        ? closed
        : (["done", "discarded"] as const).slice();
    } else if (closed.length < 2) {
      filter.statusCategory = ["open", ...closed];
    }
  }
  if (source.acrossProjects) {
    filter.assignee = [source.me];
    if (filters.projekt) filter.project = filters.projekt;
    if (filters.faellig) {
      filter.due = DUE.flatMap(([id, due]) =>
        filters.faellig!.includes(id) ? [due] : [],
      );
    }
  } else if (filters.zustaendig) {
    filter.assignee = orNull(filters.zustaendig, NOBODY);
  }
  if (filters.prioritaet) {
    filter.priority = PRIORITIES.filter((p) => filters.prioritaet!.includes(p));
  }
  if (filters.typ) filter.type = orNull(filters.typ, NO_VALUE);
  if (filters.etikett) filter.label = orNull(filters.etikett, NO_VALUE);
  const deadline = filters.deadline?.[0];
  if (deadline) {
    filter.deadline =
      deadline === "ueberfaellig"
        ? "overdue"
        : deadline === NO_VALUE
          ? "none"
          : { until: deadline };
  }
  if (filters.blockiert) filter.blocked = filters.blockiert[0] === "ja";
  if (filters.inarbeit) filter.claimed = filters.inarbeit[0] === "ja";
  if (filters.meilenstein) filter.milestone = filters.meilenstein[0] === "ja";
  if (filters.unvollstaendig) {
    filter.incomplete = filters.unvollstaendig[0] === "ja";
  }
  for (const field of source.fields) {
    const values = filters[fieldKey(field)];
    if (!values) continue;
    filter.customFields = {
      ...filter.customFields,
      [field.fieldId]: values.map((v) => fieldValue(field.type, source.me, v)),
    };
  }

  const field = fieldOf(source, options.sort);
  return {
    filter,
    sort: field
      ? { fieldId: field.fieldId }
      : (SORTS[options.sort] ?? SORTS.reihenfolge!)[0],
    descending: options.descending,
  };
}

const BUILT_IN_GROUPING: Record<string, Extract<TaskGrouping, string>> = {
  abschnitt: "section",
  status: "status",
  zustaendig: "assignee",
  prioritaet: "priority",
  typ: "type",
};

/** What countTaskGroups has to group by. Without groups any will do, the total is their sum. */
export function groupingOf(
  options: ViewOptions,
  source: ViewSource,
): TaskGrouping | "project" | "due" {
  if (options.group === "projekt") return "project";
  if (options.group === "deadline") return "due";
  const field = fieldOf(source, options.group);
  return field
    ? { fieldId: field.fieldId }
    : (BUILT_IN_GROUPING[options.group] ?? "priority");
}

export type ViewGroup = {
  /** Stable within one grouping. */
  key: string;
  name: string;
  /** The value of the tasks in it, null for those without one. */
  value: string | boolean | null;
  /** The complete filter for listTasksPage that yields the tasks of this group. */
  filter: ViewFilter;
  count: number;
};

type Entry = {
  value: string | boolean | null;
  name: string;
  /** Only listed while it holds tasks. */
  retired?: boolean;
};

const entriesOf = (entries: CatalogEntry[] | Field["options"]): Entry[] =>
  named(entries).map(({ id, name }) => ({
    value: id,
    name,
    retired: !entries.find((entry) => entry.id === id)!.active,
  }));
const peopleEntries = (people: Choice[]): Entry[] =>
  people.map(({ id, name }) => ({ value: id, name }));

function groupEntries(source: ViewSource, group: string): Entry[] {
  const without = (name: string): Entry => ({ value: null, name });
  switch (group) {
    case "deadline":
      // Each only while it holds tasks.
      return DUE.map(([, value, name]) => ({ value, name, retired: true }));
    case "projekt":
      return (source.projects ?? []).map(({ id, name }) => ({
        value: id,
        name,
      }));
    case "abschnitt":
      return [
        ...source.sections.map(({ id, name }) => ({ value: id, name })),
        without("Ohne Abschnitt"),
      ];
    case "status":
      return entriesOf(source.statuses);
    case "zustaendig":
      return [...peopleEntries(source.people), without("Niemand")];
    case "prioritaet":
      return [...PRIORITIES]
        .reverse()
        .map((value) => ({ value, name: PRIORITY_LABELS[value] }));
    case "typ":
      return [...entriesOf(source.types), without("Ohne Typ")];
  }
  const field = fieldOf(source, group)!;
  const values: Entry[] =
    field.type === "checkbox"
      ? [
          { value: true, name: "Ja" },
          { value: false, name: "Nein" },
        ]
      : field.type === "person"
        ? peopleEntries(source.people)
        : entriesOf(field.options);
  return [...values, without("Ohne Wert")];
}

/** The filter narrowed to one group; null when the filter excludes the whole group. */
function narrowed(
  source: ViewSource,
  group: string,
  filter: ViewFilter,
  value: Entry["value"],
): ViewFilter | null {
  const only = <T>(accepted: T[] | undefined, one: T) =>
    accepted && !accepted.includes(one) ? null : [one];
  const id = value as string | null;
  switch (group) {
    case "deadline": {
      const due = only(filter.due, value as DueGroup);
      return due && { ...filter, due };
    }
    case "projekt": {
      const project = only(filter.project, id!);
      return project && { ...filter, project };
    }
    case "abschnitt":
      return { ...filter, section: [id] };
    case "status": {
      const category = source.statuses.find((s) => s.id === id)?.category;
      const status = only(filter.status, id!);
      return status &&
        (!filter.statusCategory || filter.statusCategory.includes(category!))
        ? { ...filter, status }
        : null;
    }
    case "zustaendig": {
      const assignee = only(filter.assignee, id);
      return assignee && { ...filter, assignee };
    }
    case "prioritaet": {
      const priority = only(
        filter.priority,
        value as (typeof PRIORITIES)[number],
      );
      return priority && { ...filter, priority };
    }
    case "typ": {
      const type = only(filter.type, id);
      return type && { ...filter, type };
    }
  }
  const { fieldId } = fieldOf(source, group)!;
  const values = only<unknown>(filter.customFields?.[fieldId], value);
  return (
    values && {
      ...filter,
      customFields: { ...filter.customFields, [fieldId]: values },
    }
  );
}

/**
 * The groups of the chosen grouping in their order, empty ones included, with the counts of
 * countTaskGroups for taskQuery and groupingOf.
 */
export function viewGroups(
  options: ViewOptions,
  source: ViewSource,
  counts: TaskGroup[],
): ViewGroup[] {
  const { filter } = taskQuery(options, source);
  const { group } = options;
  if (group === "keine") {
    const count = counts.reduce((sum, c) => sum + c.count, 0);
    return [{ key: "alle", name: "Aufgaben", value: null, filter, count }];
  }
  const entries = groupEntries(source, group);
  // Such as somebody who left the project and is still named by tasks.
  for (const { value } of counts) {
    if (!entries.some((entry) => entry.value === value)) {
      entries.push({ value, name: "Unbekannt" });
    }
  }
  return entries.flatMap(({ value, name, retired }) => {
    const own = narrowed(source, group, filter, value);
    const count = counts.find((c) => c.value === value)?.count ?? 0;
    if (!own || (retired && count === 0)) return [];
    const key = value === null ? NO_VALUE : String(value);
    return [{ key, name, value, filter: own, count }];
  });
}

/**
 * The active statuses whose tasks only the default display hides, each with the query that shows
 * them.
 */
export function hiddenStatuses(
  options: ViewOptions,
  source: ViewSource,
): { id: string; query: string }[] {
  const shown = taskQuery(options, source).filter.statusCategory;
  if (!shown) return [];
  return source.statuses.flatMap(({ id, active, category }) => {
    if (!active || !category || shown.includes(category)) return [];
    const chosen = options.filters.zeige ?? [];
    // Showing the open ones keeps what of the closed ones is shown.
    const zeige =
      category === "open"
        ? shown.map((one) => (one === "done" ? "erledigt" : "verworfen"))
        : [...chosen, category === "done" ? "erledigt" : "verworfen"];
    const filters = { ...options.filters, zeige };
    return [{ id, query: viewQuery({ ...options, filters }) }];
  });
}
