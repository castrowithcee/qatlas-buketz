import {
  catalogGroups,
  choiceGroups,
  countedGroups,
  customFieldFilter,
  displayQuery,
  fieldChoices,
  fieldFilterGroup,
  fieldGroups,
  fieldKey,
  fieldOf,
  groupableFields,
  groupWithout,
  idsOrNull,
  ME_CHOICE,
  namedEntries,
  narrowTo,
  narrowToAny,
  NO_VALUE,
  NOBODY,
  NOBODY_CHOICE,
  oneMore,
  optionOf,
  readDisplay,
  YES_NO,
  type DisplayChoices,
  type DisplayField,
  type DisplayGroup,
  type DisplayOptions,
  type GroupEntry,
} from "@/app/_ui/display-options";
import type { FilterGroup } from "@/app/_ui/filter";
import type { CatalogEntry } from "@/lib/catalogs";
import {
  STATUS_CATEGORIES,
  statusMark,
  type Color,
  type StatusCategory,
} from "@/lib/catalogs/rules";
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
import type { PeopleScope } from "@/lib/people/rules";
import { PRESENTATIONS } from "@/lib/views/rules";
import {
  PRIORITY_LABELS,
  PRIORITY_TONES,
  type AgentEntry,
  type Choice,
} from "./values";
import {
  columnsOf,
  inStages,
  joinNamed,
  type Joined,
  type ListIds,
} from "./task-lists";

/**
 * The display options of the tasks of a project: the one place where the address and the filter
 * meet. Every presentation uses it alike.
 */

/** What the project offers to filter, group and sort by; only what the actor sees. */
export type ViewSource = {
  /** Account id of the actor. */
  me: string;
  statuses: CatalogEntry[];
  /** Over several projects: the lists of the statuses, to group the filter by. */
  statusLists?: Choice[];
  types: CatalogEntry[];
  /** On the page of a project: its lists. */
  lists?: ListIds;
  /** There, too: the other lists that tasks in it have their status or type from. */
  listsElsewhere?: string[];
  labels: CatalogEntry[];
  sections: Choice[];
  /** Those whose names are known: whom the filters choose by, whom the shown tasks name, and `outside`. */
  people: Choice[];
  /** By whom the tasks can be filtered. */
  peopleScope: PeopleScope;
  /** By whom they can be filtered as well, although a search does not find them. */
  outside?: Choice[];
  /** The agents to filter and group by. Without any there is no agent here. */
  agents?: AgentEntry[];
  /**
   * Set on the page with the own tasks of several projects: there are no sections, no order by hand
   * and no choice of the assignee, and each task names its project.
   */
  acrossProjects?: boolean;
  /** The projects to filter and group by, on that page. */
  projects?: (Choice & { color?: Color | null })[];
  fields: DisplayField[];
  /** Set in a calendar, where a deadline reads as it falls on the days of the account. */
  timeZone?: string;
};

export type ViewOptions = DisplayOptions & {
  /** What the columns of the board stand for, named like the groups of the list. */
  columns: "status" | "kategorie" | "abschnitt" | "projekt";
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

/** Address parameters of the filters, in the order they are written. Fields follow them. */
const FILTER_KEYS = [
  "status",
  "zeige",
  "zustaendig",
  "agent",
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
const GROUPS = {
  keine: "Keine",
  abschnitt: "Abschnitt",
  status: "Status",
  zustaendig: "Zuständig",
  agent: "Agent",
  prioritaet: "Priorität",
  typ: "Typ",
};
/** Only over several projects. */
const ACROSS_GROUPS = {
  kategorie: "Kategorie",
  deadline: "Deadline",
  projekt: "Projekt",
};
export const CATEGORY_NAMES: Record<StatusCategory, string> = {
  open: "Offen",
  done: "Erledigt",
  discarded: "Verworfen",
};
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

export const groupChoices = (source: ViewSource): Choice[] => [
  ...Object.entries(
    source.acrossProjects ? { ...GROUPS, ...ACROSS_GROUPS } : GROUPS,
  ).flatMap(([id, name]) =>
    (source.acrossProjects && (id === "abschnitt" || id === "zustaendig")) ||
    (id === "agent" && !source.agents?.length)
      ? []
      : [{ id, name }],
  ),
  ...fieldChoices(groupableFields(source.fields)),
];

export const sortChoices = (source: ViewSource): Choice[] => [
  ...Object.entries(SORTS).flatMap(([id, [, name]]) =>
    source.acrossProjects && id === "reihenfolge" ? [] : [{ id, name }],
  ),
  ...fieldChoices(source.fields),
];

const BUILT_IN_COLUMNS = {
  status: "Status",
  zustaendig: "Zuständig",
  agent: "Agent",
  prioritaet: "Priorität",
  typ: "Typ",
  etikett: "Etiketten",
  termin: "Termin",
  deadline: "Deadline",
};

/** The first column of the table. */
export const NAME_COLUMN = { id: "titel", name: "Aufgabe" };
/** Only over several projects. */
export const PROJECT_COLUMN = { id: "projekt", name: "Projekt" };

/** What the table can show beside the title. */
export const columnChoices = (source: ViewSource): Choice[] => [
  ...(source.acrossProjects ? [PROJECT_COLUMN] : []),
  ...Object.entries(BUILT_IN_COLUMNS).flatMap(([id, name]) =>
    id === "agent" && !source.agents?.length ? [] : [{ id, name }],
  ),
  ...fieldChoices(source.fields),
];

export const defaultColumns = (source: ViewSource): string[] => [
  ...(source.acrossProjects ? [PROJECT_COLUMN.id] : []),
  ...Object.keys(BUILT_IN_COLUMNS).filter(
    (id) => id !== "agent" || source.agents?.length,
  ),
  ...source.fields.filter(({ archived }) => !archived).map(fieldKey),
];

/** The statuses or types to filter by. On the page of a project only those that a task in it can have. */
function joinedEntries(
  { lists, listsElsewhere = [], ...source }: ViewSource,
  kind: "statuses" | "types",
): Joined<CatalogEntry>[] {
  const home = lists?.[kind === "statuses" ? "status" : "type"];
  const joined = joinNamed(source[kind], home);
  if (!lists) return joined;
  const met = new Set(
    source[kind].flatMap(({ id, listId = home }) =>
      listId === home || listsElsewhere.includes(listId!) ? [id] : [],
    ),
  );
  return joined.filter(({ ids }) => ids.some((id) => met.has(id)));
}

/** What an option that stands for several has to tell. */
const meaning = ({ ids }: { ids: string[] }) => (ids.length > 1 ? { ids } : {});

/**
 * With several lists each option names the ones it stands for, and those of the same lists stand together. The options
 * stay the joined ones, so that addresses and saved views mean what they meant.
 */
function byList<C extends { id: string; ids?: string[] }>(
  { statuses, statusLists }: ViewSource,
  options: C[],
): (C & { group?: string })[] {
  const lists = new Set(statuses.map(({ listId }) => listId));
  if (!statusLists || lists.size < 2) return options;
  const sections = new Map<string, (C & { group?: string })[]>();
  for (const option of options) {
    const { id, ids = [id] } = option;
    const own = new Set(
      statuses.flatMap((one) => (ids.includes(one.id) ? [one.listId] : [])),
    );
    const group = statusLists
      .flatMap((list) => (own.has(list.id) ? [list.name] : []))
      .join(", ");
    const section = sections.get(group) ?? [];
    sections.set(group, [...section, { ...option, ...(group && { group }) }]);
  }
  return [...sections.values()].flat();
}

export function filterGroups(source: ViewSource): FilterGroup[] {
  const statuses = joinedEntries(source, "statuses");
  const types = joinedEntries(source, "types");
  const people = { scope: source.peopleScope, outside: source.outside };
  return [
    {
      id: "status",
      name: "Status",
      options: byList(
        source,
        namedEntries(statuses).map((choice, at) => {
          const status = statuses[at]!;
          const { id, category, active, color } = status;
          const mark = category && statusMark(source.statuses, id, category);
          return {
            ...choice,
            ...meaning(status),
            category,
            active,
            color,
            mark,
          };
        }),
      ),
    },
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
          {
            id: "projekt",
            name: "Projekt",
            options: source.projects ?? [],
            kind: "project" as const,
          },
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
            people,
            options: [ME_CHOICE, NOBODY_CHOICE, ...source.people],
          },
        ]),
    ...(source.agents?.length
      ? [
          {
            id: "agent",
            name: "Agent",
            options: [...source.agents, { id: NO_VALUE, name: "Ohne Agent" }],
          },
        ]
      : []),
    {
      id: "prioritaet",
      name: "Priorität",
      options: PRIORITIES.map((id) => ({
        id,
        name: PRIORITY_LABELS[id],
        tone: PRIORITY_TONES[id],
      })),
    },
    {
      id: "typ",
      name: "Typ",
      options: [
        ...namedEntries(types).map((choice, at) => ({
          ...choice,
          ...meaning(types[at]!),
        })),
        { id: NO_VALUE, name: "Ohne Typ" },
      ],
    },
    {
      id: "etikett",
      name: "Etikett",
      options: [
        ...namedEntries(source.labels),
        { id: NO_VALUE, name: "Ohne Etikett" },
      ],
    },
    {
      id: "deadline",
      name: source.acrossProjects ? "Deadline bis" : "Deadline",
      single: true,
      input: "date",
      until: !source.acrossProjects,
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
    ...source.fields.map((field) =>
      fieldFilterGroup(source.people, field, people),
    ),
  ];
}

/** What filter, sorting and display of this page offer. */
export const displayChoices = (source: ViewSource): DisplayChoices => ({
  presentations: PRESENTATIONS,
  hasRule: true,
  filters: filterGroups(source),
  groups: groupChoices(source),
  sorts: sortChoices(source),
  defaultSort: DEFAULT_VIEW.sort,
  nameColumn: NAME_COLUMN,
  newGroup: source.acrossProjects ? "kategorie" : undefined,
  columns: columnChoices(source),
  defaultColumns: defaultColumns(source),
  lanes: [
    ...(source.acrossProjects
      ? [{ id: "kategorie", name: ACROSS_GROUPS.kategorie }]
      : []),
    { id: "status", name: "Status" },
    source.acrossProjects
      ? PROJECT_COLUMN
      : { id: "abschnitt", name: "Abschnitt" },
  ],
});

/** Reads the address. Whatever is invalid or no longer visible is left out without an error. */
export const readView = (params: URLSearchParams, source: ViewSource) =>
  readDisplay(
    params,
    displayChoices(source),
    defaultView(source),
  ) as ViewOptions;

/**
 * The filters in which the address names a status or type that is not offered here. They have to be told: without that
 * value the page shows other tasks than the address was made for.
 */
export const unknownFilters = (
  params: URLSearchParams,
  source: ViewSource,
): { key: string }[] =>
  filterGroups(source).flatMap((group) =>
    (group.id === "status" || group.id === "typ") &&
    params.getAll(group.id).some((raw) => raw !== "" && !optionOf(group, raw))
      ? [{ key: group.id }]
      : [],
  );

/** The query of the address for these options, see displayQuery. */
export const viewQuery = (options: ViewOptions, current?: URLSearchParams) =>
  displayQuery(
    options,
    {
      defaults: DEFAULT_VIEW,
      presentation: PRESENTATIONS[0],
      filterKeys: FILTER_KEYS,
    },
    current,
  );

/** `path` is the page that shows the view. */
export const savedViewHref = (path: string, options: ViewOptions) =>
  path + viewQuery(options);

/** The query that shows one more page of the group besides those in more. */
export const moreQuery = (options: ViewOptions, more: string[], key: string) =>
  viewQuery(options, oneMore(more, key));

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
  const orNull = (values: string[], empty: string) =>
    idsOrNull(values, empty, source.me);
  const allOf = (kind: "statuses" | "types", values: string[]) => {
    const joined = joinedEntries(source, kind);
    return values.flatMap(
      (value) => joined.find(({ id }) => id === value)?.ids ?? [value],
    );
  };

  // A chosen status shows its tasks, whatever its category is.
  if (filters.status) filter.status = allOf("statuses", filters.status);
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
  if (filters.agent) filter.agent = orNull(filters.agent, NO_VALUE);
  if (filters.prioritaet) {
    filter.priority = PRIORITIES.filter((p) => filters.prioritaet!.includes(p));
  }
  if (filters.typ) {
    filter.type = orNull(allOf("types", filters.typ), NO_VALUE);
  }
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
  const customFields = customFieldFilter(source.fields, filters, source.me);
  if (customFields) filter.customFields = customFields;

  const field = fieldOf(source.fields, options.sort);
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
  agent: "agent",
  prioritaet: "priority",
  typ: "type",
};

/** What countTaskGroups has to group by. Without groups any will do, the total is their sum. */
export function groupingOf(
  options: ViewOptions,
  source: ViewSource,
): TaskGrouping | "project" | "due" | "statusCategory" {
  if (options.group === "projekt") return "project";
  if (options.group === "kategorie") return "statusCategory";
  if (options.group === "deadline") return "due";
  const field = fieldOf(source.fields, options.group);
  return field
    ? { fieldId: field.fieldId }
    : (BUILT_IN_GROUPING[options.group] ?? "priority");
}

export type ViewGroup = DisplayGroup<ViewFilter>;

/**
 * What tasks are grouped by as their status: on the page of a project its statuses, over several projects those of all
 * lists. A retired one is only there while it holds tasks.
 */
export function statusGroups(
  source: ViewSource,
): (Joined<CatalogEntry> & { retired: boolean })[] {
  const { statuses, lists, acrossProjects } = source;
  const joined = acrossProjects
    ? inStages(joinNamed(statuses), statuses)
    : columnsOf(statuses, lists?.status);
  // Over several projects the first list of the workspace is the one that is always there.
  const home = acrossProjects ? statuses[0]?.listId : lists?.status;
  const own = new Set(
    statuses.flatMap(({ id, listId }) => (listId === home ? [id] : [])),
  );
  return joined.map((status) => ({
    ...status,
    retired: !status.active || !status.ids.some((id) => own.has(id)),
  }));
}

function groupEntries(source: ViewSource, group: string): GroupEntry[] {
  switch (group) {
    case "deadline":
      // Each only while it holds tasks.
      return DUE.map(([, value, name]) => ({ value, name, retired: true }));
    case "projekt":
      return choiceGroups(source.projects ?? []);
    case "kategorie":
      return STATUS_CATEGORIES.map((value) => ({
        value,
        name: CATEGORY_NAMES[value],
      }));
    case "abschnitt":
      return [...choiceGroups(source.sections), groupWithout("Ohne Abschnitt")];
    case "status": {
      const statuses = statusGroups(source);
      return catalogGroups(statuses).map((entry, at) => ({
        ...entry,
        retired: statuses[at]!.retired,
      }));
    }
    case "zustaendig":
      return [...choiceGroups(source.people), groupWithout("Niemand")];
    case "agent":
      return [...choiceGroups(source.agents ?? []), groupWithout("Ohne Agent")];
    case "prioritaet":
      return [...PRIORITIES]
        .reverse()
        .map((value) => ({ value, name: PRIORITY_LABELS[value] }));
    case "typ":
      return [
        ...catalogGroups(joinNamed(source.types, source.lists?.type)),
        groupWithout("Ohne Typ"),
      ];
  }
  return fieldGroups(source.people, fieldOf(source.fields, group)!);
}

/** The filter narrowed to one group; null when the filter excludes the whole group. */
function narrowed(
  source: ViewSource,
  group: string,
  filter: ViewFilter,
  value: GroupEntry["value"],
  /** All that the group holds. */
  all: GroupEntry["value"][],
): ViewFilter | null {
  const id = value as string | null;
  switch (group) {
    case "deadline": {
      const due = narrowTo(filter.due, value as DueGroup);
      return due && { ...filter, due };
    }
    case "projekt": {
      const project = narrowTo(filter.project, id!);
      return project && { ...filter, project };
    }
    case "abschnitt":
      return { ...filter, section: [id] };
    case "kategorie": {
      const category = value as StatusCategory;
      const statusCategory = narrowTo(filter.statusCategory, category);
      const chosen = source.statuses.filter(({ id }) =>
        filter.status?.includes(id),
      );
      const isExcluded =
        chosen.length > 0 && !chosen.some((one) => one.category === category);
      return statusCategory && !isExcluded
        ? { ...filter, statusCategory }
        : null;
    }
    case "status": {
      const status = narrowToAny(filter.status, all as string[]);
      const shown = filter.statusCategory;
      const known = source.statuses.filter(({ id }) => status?.includes(id));
      // One that is not known here was counted with this filter, so the filter does not hide it.
      const isHidden =
        shown &&
        known.length > 0 &&
        !known.some(({ category }) => shown.includes(category!));
      return status && !isHidden ? { ...filter, status } : null;
    }
    case "zustaendig": {
      const assignee = narrowTo(filter.assignee, id);
      return assignee && { ...filter, assignee };
    }
    case "agent": {
      const agent = narrowTo(filter.agent, id);
      return agent && { ...filter, agent };
    }
    case "prioritaet": {
      const priority = narrowTo(
        filter.priority,
        value as (typeof PRIORITIES)[number],
      );
      return priority && { ...filter, priority };
    }
    case "typ": {
      const type = narrowToAny(filter.type, all as (string | null)[]);
      return type && { ...filter, type };
    }
  }
  const { fieldId } = fieldOf(source.fields, group)!;
  const values = narrowTo<unknown>(filter.customFields?.[fieldId], value);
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
  return countedGroups(groupEntries(source, group), counts, (value, all) =>
    narrowed(source, group, filter, value, all),
  );
}

/** The query that also shows the tasks of this category, which the display with `shown` hides. */
function showing(
  options: ViewOptions,
  shown: StatusCategory[],
  category: StatusCategory,
): string {
  const chosen = options.filters.zeige ?? [];
  // Showing the open ones keeps what of the closed ones is shown.
  const zeige =
    category === "open"
      ? shown.map((one) => (one === "done" ? "erledigt" : "verworfen"))
      : [...chosen, category === "done" ? "erledigt" : "verworfen"];
  return viewQuery({ ...options, filters: { ...options.filters, zeige } });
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
  return statusGroups(source).flatMap(({ id, retired, category }) =>
    retired || !category || shown.includes(category)
      ? []
      : [{ id, query: showing(options, shown, category) }],
  );
}

/** Like hiddenStatuses for the categories. */
export function hiddenCategories(
  options: ViewOptions,
  source: ViewSource,
): { id: StatusCategory; query: string }[] {
  const shown = taskQuery(options, source).filter.statusCategory;
  if (!shown) return [];
  return STATUS_CATEGORIES.flatMap((id) =>
    shown.includes(id) ? [] : [{ id, query: showing(options, shown, id) }],
  );
}
