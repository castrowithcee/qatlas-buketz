import {
  catalogGroups,
  choiceGroups,
  countedGroups,
  customFieldFilter,
  displayQuery,
  fieldChoices,
  fieldFilterGroup,
  fieldGroups,
  fieldOf,
  groupableFields,
  groupWithout,
  idsOrNull,
  ME,
  ME_CHOICE,
  namedEntries,
  narrowTo,
  NO_VALUE,
  NOBODY,
  oneMore,
  readDisplay,
  type Choice,
  type DisplayChoices,
  type DisplayField,
  type DisplayGroup,
  type DisplayOptions,
  type GroupEntry,
} from "@/app/_ui/display-options";
import type { FilterGroup } from "@/app/_ui/filter";
import type { FixedView } from "@/app/_ui/view-bar";
import type { CatalogEntry } from "@/lib/catalogs";
import type { ProjectFilter, ProjectGroup } from "@/lib/projects";
import type {
  ProjectGrouping,
  ProjectOrder,
  ProjectSort,
} from "@/lib/projects/overview-rules";
import { PROJECT_VIEW_PRESENTATIONS } from "@/lib/views/rules";

/**
 * The display options of the project overview: the one place where the address and the filter meet.
 * Table and board use it alike.
 */

/** What there is to filter, group and sort by; only what the actor sees. */
export type ProjectSource = {
  /** Account id of the actor. */
  me: string;
  /** The project statuses, not those of tasks. */
  statuses: CatalogEntry[];
  people: Choice[];
  /** The groups responsible for a project. */
  groups: Choice[];
  /** The custom fields of the projects. */
  fields: DisplayField[];
};

export const DEFAULT_PROJECT_VIEW: DisplayOptions = {
  group: "keine",
  sort: "name",
  descending: false,
  columns: "status",
  filters: {},
  fields: null,
};

/** Address parameters of the filters, in the order they are written. Fields follow them. */
const FILTER_KEYS = [
  "status",
  "leitung",
  "beteiligt",
  "verantwortlich",
  "zieltermin",
  "zeige",
];

const BUILT_IN = {
  status: "Status",
  leitung: "Leitung",
  fortschritt: "Fortschritt",
  zieltermin: "Zieltermin",
  verantwortlich: "Verantwortliche Gruppe",
  beteiligt: "Beteiligte",
  links: "Links",
};
const DEFAULT_COLUMNS = ["status", "leitung", "fortschritt", "zieltermin"];

const GROUPS: Record<string, Extract<ProjectGrouping, string>> = {
  status: "status",
  leitung: "lead",
  verantwortlich: "responsibleGroup",
};
const SORTS: Record<string, ProjectSort> = {
  name: "name",
  status: "status",
  leitung: "lead",
  fortschritt: "progress",
  zieltermin: "targetDate",
};
const nameOf = (id: string) => BUILT_IN[id as keyof typeof BUILT_IN] ?? "Name";
const builtIn = (ids: string[]): Choice[] =>
  ids.map((id) => ({ id, name: nameOf(id) }));

const OVERDUE = "ueberfaellig";
const ARCHIVED = "archivierte";
const ARCHIVED_ONLY = "nur-archivierte";

function filterGroups(source: ProjectSource): FilterGroup[] {
  const { statuses, people, groups, fields } = source;
  return [
    {
      ...builtIn(["status"])[0]!,
      options: [
        ...namedEntries(statuses),
        { id: NO_VALUE, name: "Ohne Status" },
      ],
    },
    {
      ...builtIn(["leitung"])[0]!,
      options: [ME_CHOICE, { id: NOBODY, name: "Ohne Leitung" }, ...people],
    },
    { ...builtIn(["beteiligt"])[0]!, options: [ME_CHOICE, ...people] },
    {
      ...builtIn(["verantwortlich"])[0]!,
      options: [...groups, { id: NO_VALUE, name: "Ohne Gruppe" }],
    },
    {
      ...builtIn(["zieltermin"])[0]!,
      single: true,
      input: "date",
      until: true,
      options: [
        { id: OVERDUE, name: "Überfällig" },
        { id: NO_VALUE, name: "Ohne Zieltermin" },
      ],
    },
    {
      id: "zeige",
      name: "Einblenden",
      options: [
        { id: ARCHIVED, name: "Archivierte" },
        { id: ARCHIVED_ONLY, name: "Nur archivierte" },
      ],
    },
    ...fields.map((field) => fieldFilterGroup(people, field)),
  ];
}

/** What filter, sorting and display of the page offer. */
export const projectDisplay = (source: ProjectSource): DisplayChoices => ({
  presentations: PROJECT_VIEW_PRESENTATIONS,
  filters: filterGroups(source),
  groups: [
    { id: "keine", name: "Keine" },
    ...builtIn(Object.keys(GROUPS)),
    ...fieldChoices(groupableFields(source.fields)),
  ],
  sorts: [...builtIn(Object.keys(SORTS)), ...fieldChoices(source.fields)],
  defaultSort: DEFAULT_PROJECT_VIEW.sort,
  columns: [...builtIn(Object.keys(BUILT_IN)), ...fieldChoices(source.fields)],
  defaultColumns: DEFAULT_COLUMNS,
  // The columns of the board always stand for the status.
  lanes: [],
});

/** How the address names the fixed view by status. */
export const BY_STATUS = "stand";

/** Reads the address. Whatever is invalid or no longer visible is left out without an error. */
export const readProjectView = (
  params: URLSearchParams,
  source: ProjectSource,
) =>
  readDisplay(params, projectDisplay(source), DEFAULT_PROJECT_VIEW, [
    BY_STATUS,
  ]);

/** The query of the address for these options, see displayQuery. */
export const projectViewQuery = (
  options: DisplayOptions,
  current?: URLSearchParams,
) =>
  displayQuery(
    options,
    {
      defaults: DEFAULT_PROJECT_VIEW,
      presentation: PROJECT_VIEW_PRESENTATIONS[0],
      filterKeys: FILTER_KEYS,
    },
    current,
  );

/** The query that shows one more page of the group besides those in more. */
export const moreProjectsQuery = (
  options: DisplayOptions,
  more: string[],
  key: string,
) => projectViewQuery(options, oneMore(more, key));

/** The views that are always there. `path` is the page that shows them. */
export const fixedProjectViews = (path: string): FixedView[] => [
  { name: "Alle Projekte", href: path, presentation: "table" },
  {
    id: BY_STATUS,
    name: "Nach Stand",
    href:
      path +
      projectViewQuery({
        ...DEFAULT_PROJECT_VIEW,
        sort: "zieltermin",
        presentation: "board",
        view: BY_STATUS,
      }),
    presentation: "board",
  },
];

/** The query that sorts by a column, the other way round when it already does; null when it cannot. */
export function sortQuery(
  options: DisplayOptions,
  source: ProjectSource,
  column: string,
): string | null {
  if (!projectDisplay(source).sorts.some(({ id }) => id === column)) {
    return null;
  }
  const descending = options.sort === column && !options.descending;
  return projectViewQuery({ ...options, sort: column, descending });
}

export type ProjectQuery = {
  filter: ProjectFilter;
  sort: ProjectOrder;
  descending: boolean;
};

/** What listProjectsPage and countProjectGroups take for these options. */
export function projectQuery(
  options: DisplayOptions,
  source: ProjectSource,
): ProjectQuery {
  const { filters } = options;
  const { me, fields } = source;
  const shown = filters.zeige ?? [];
  const filter: ProjectFilter = {
    archive: shown.includes(ARCHIVED_ONLY)
      ? "archived"
      : shown.includes(ARCHIVED)
        ? "all"
        : "active",
  };
  if (filters.status) filter.status = idsOrNull(filters.status, NO_VALUE, me);
  if (filters.leitung) filter.lead = idsOrNull(filters.leitung, NOBODY, me);
  if (filters.beteiligt) {
    filter.member = filters.beteiligt.map((id) => (id === ME ? me : id));
  }
  if (filters.verantwortlich) {
    filter.responsibleGroup = idsOrNull(filters.verantwortlich, NO_VALUE, me);
  }
  const targetDate = filters.zieltermin?.[0];
  if (targetDate) {
    filter.targetDate =
      targetDate === OVERDUE
        ? "overdue"
        : targetDate === NO_VALUE
          ? "none"
          : { until: targetDate };
  }
  const customFields = customFieldFilter(fields, filters, me);
  if (customFields) filter.customFields = customFields;

  const field = fieldOf(fields, options.sort);
  return {
    filter,
    sort: field ? { fieldId: field.fieldId } : (SORTS[options.sort] ?? "name"),
    descending: options.descending,
  };
}

/** What countProjectGroups has to group by. Without groups any will do, the total is their sum. */
export function projectGrouping(
  { group }: DisplayOptions,
  { fields }: ProjectSource,
): ProjectGrouping {
  const field = fieldOf(fields, group);
  return field ? { fieldId: field.fieldId } : (GROUPS[group] ?? "status");
}

function groupEntries(source: ProjectSource, group: string): GroupEntry[] {
  switch (group) {
    case "status":
      return [...catalogGroups(source.statuses), groupWithout("Ohne Status")];
    case "leitung":
      return [...choiceGroups(source.people), groupWithout("Ohne Leitung")];
    case "verantwortlich":
      return [...choiceGroups(source.groups), groupWithout("Ohne Gruppe")];
  }
  return fieldGroups(source.people, fieldOf(source.fields, group)!);
}

/** The filter narrowed to one group; null when the filter excludes the whole group. */
function narrowed(
  source: ProjectSource,
  group: string,
  filter: ProjectFilter,
  value: GroupEntry["value"],
): ProjectFilter | null {
  const id = value as string | null;
  switch (group) {
    case "status": {
      const status = narrowTo(filter.status, id);
      return status && { ...filter, status };
    }
    case "leitung": {
      const lead = narrowTo(filter.lead, id);
      return lead && { ...filter, lead };
    }
    case "verantwortlich": {
      const responsibleGroup = narrowTo(filter.responsibleGroup, id);
      return responsibleGroup && { ...filter, responsibleGroup };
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
 * countProjectGroups for projectQuery and projectGrouping.
 */
export function projectGroups(
  options: DisplayOptions,
  source: ProjectSource,
  counts: ProjectGroup[],
): DisplayGroup<ProjectFilter>[] {
  const { filter } = projectQuery(options, source);
  const { group } = options;
  if (group === "keine") {
    const count = counts.reduce((sum, c) => sum + c.count, 0);
    return [{ key: "alle", name: "Projekte", value: null, filter, count }];
  }
  return countedGroups(groupEntries(source, group), counts, (value) =>
    narrowed(source, group, filter, value),
  );
}

/** The ways out when nothing is shown: no filter, and what is hidden for being archived. */
export const withoutFilters = (options: DisplayOptions) =>
  projectViewQuery({ ...options, filters: {} });
export const withArchived = (options: DisplayOptions) =>
  projectViewQuery({ ...options, filters: { zeige: [ARCHIVED] } });
