import type { PeopleChoice } from "../people-search";
import type {
  ChannelChoice,
  SearchChoices,
  SearchCount,
  SearchFilter,
} from "@/lib/search";
import { SEARCH_MAX_COUNT, type SearchKind } from "@/lib/search/kinds";
import type { FilterValue } from "../filter";
import type { IconName } from "../icons";
import type { SignKind } from "../symbol";

/**
 * What the address of a search says. The server reads it here into the filter, the browser writes it
 * here. Whatever is invalid or not visible to the account is left out without a word.
 */

export type SearchState = {
  text: string;
  /** One of SEARCH_TABS, null for all kinds. */
  tab: string | null;
  /** Chosen options per SearchGroup, without those that nothing is chosen of. */
  filters: FilterValue;
  titleOnly: boolean;
  /** The page of the trash: always what is deleted, which its address does not say. */
  trash?: boolean;
};

/** The kinds that have a trash, with the places into which each can be restored. */
export const TRASH_KINDS: Partial<
  Record<
    SearchKind,
    {
      places: readonly ("project" | "teamspace" | "personal" | "base")[];
      /** What comes along, for a kind that has something below it. */
      below?: [one: string, many: string];
    }
  >
> = {
  task: { places: ["project"], below: ["Unteraufgabe", "Unteraufgaben"] },
  page: {
    places: ["project", "teamspace", "personal"],
    below: ["Unterseite", "Unterseiten"],
  },
  board: { places: ["project", "teamspace", "personal"] },
  file: { places: ["project", "teamspace", "personal", "base"] },
  // A place only comes back as itself.
  project: { places: [] },
  teamspace: { places: [] },
  base: { places: [] },
  // Within a base, back into the table they were in.
  base_table: { places: [], below: ["Eintrag", "Einträge"] },
  base_field: { places: [] },
  base_entry: { places: [] },
};

/** People are no kind of object, see src/lib/search/people.ts. */
export const PEOPLE_TAB = "personen";
export const MESSAGES_TAB = "nachrichten";

/** Every kind that is shown belongs to one tab. */
export const SEARCH_TABS: {
  id: string;
  name: string;
  kinds: readonly SearchKind[];
}[] = [
  { id: "aufgaben", name: "Aufgaben", kinds: ["task"] },
  { id: "seiten", name: "Seiten", kinds: ["page"] },
  { id: "boards", name: "Boards", kinds: ["board"] },
  { id: "dateien", name: "Dateien", kinds: ["file"] },
  { id: "kommentare", name: "Kommentare", kinds: ["comment"] },
  { id: MESSAGES_TAB, name: "Nachrichten", kinds: ["message"] },
  {
    id: "orte",
    name: "Projekte und Teamspaces",
    kinds: ["project", "teamspace", "base", "personal"],
  },
  {
    id: "bases",
    name: "Bases",
    kinds: ["base_app", "base_table", "base_field", "base_entry"],
  },
  { id: PEOPLE_TAB, name: "Personen", kinds: [] },
];

export const SHOWN_KINDS = SEARCH_TABS.flatMap(({ kinds }) => kinds);

/** Those of a tab, all of them without one. In the trash without apps, which only the API restores yet. */
export function kindsOf(tab: string | null, trash: boolean) {
  const kinds = SEARCH_TABS.find(({ id }) => id === tab)?.kinds ?? SHOWN_KINDS;
  return trash ? kinds.filter((kind) => kind !== "base_app") : [...kinds];
}

export function sumCounts(
  counts: Record<SearchKind, SearchCount>,
  kinds: readonly SearchKind[],
): SearchCount {
  const all = kinds.map((kind) => counts[kind]);
  return {
    count: all.reduce((total, { count }) => total + count, 0),
    more: all.some(({ more }) => more),
  };
}

export type SearchCounts = Record<SearchKind, SearchCount> & {
  people: SearchCount;
};

/** What a tab holds. Without a text the people are only in their own one, as they are nothing that changed last. */
export function tabCount(
  counts: SearchCounts,
  { tab, text }: Pick<SearchState, "tab" | "text">,
  trash: boolean,
): SearchCount {
  const { count, more } = sumCounts(counts, kindsOf(tab, trash));
  const withPeople = tab === PEOPLE_TAB || (tab === null && text !== "");
  return withPeople
    ? { count: count + counts.people.count, more: more || counts.people.more }
    : { count, more };
}

/** Past the limit of one kind a sum says nothing but that there are many. */
export const countText = ({ count, more }: SearchCount) =>
  more
    ? `über ${Math.min(count, SEARCH_MAX_COUNT).toLocaleString("de-DE")}`
    : count.toLocaleString("de-DE");

export const PERSON = "person";
export const LABEL = "etikett";
export const CHANNEL = "channel";
export const PERIOD = "zeitraum";
export const STATE = "zustand";
export const ARCHIVED = "archiviert";
export const DELETED = "papierkorb";

/** Among the places: pages that the account sees in none of them. */
export const SHARED = "geteilt";
export const SHARED_NAME = "Mit mir geteilt";

const PERIODS = [
  { id: "gestern", name: "Heute und gestern", from: 1 },
  { id: "woche", name: "Letzte 7 Tage", from: 7 },
  { id: "monat", name: "Letzte 30 Tage", from: 30 },
  { id: "aelter", name: "Älter als 30 Tage", until: 31 },
];

const PLACE_GROUPS = [
  { kind: "project", name: "Projekte" },
  { kind: "teamspace", name: "Teamspaces" },
  { kind: "base", name: "Bases" },
  { kind: "personal", name: "Persönliche Bereiche" },
];

export type SearchGroup = {
  /** Also the name of its parameter. */
  id: string;
  name: string;
  icon: IconName;
  options: {
    id: string;
    name: string;
    /** What tells it from others with the same name. */
    detail?: string;
    group?: string;
    /** What has a symbol under this id. */
    kind?: SignKind;
  }[];
  /** Only one value applies: how it is called when none does. */
  none?: string;
  /** The options are only those that are chosen. All others are searched. */
  people?: Pick<PeopleChoice, "scope">;
};

export function searchGroups(
  { workspaces, places, shared, agents, labels }: SearchChoices,
  /** Those that the address names, as far as the account may filter by them. */
  people: { id: string; name: string }[],
  channels: ChannelChoice[] = [],
): SearchGroup[] {
  const workspaceOf = (id: string) =>
    workspaces.length > 1
      ? workspaces.find((workspace) => workspace.id === id)?.name
      : undefined;
  return [
    {
      id: "workspace",
      name: "Workspace",
      icon: "building",
      options: workspaces.map((one) => ({ ...one, kind: "workspace" })),
    },
    {
      id: "ort",
      name: "Ort",
      icon: "projects",
      options: [
        ...(shared ? [{ id: SHARED, name: SHARED_NAME }] : []),
        ...PLACE_GROUPS.flatMap(({ kind: wanted, name: group }) =>
          places
            .filter((place) => place.kind === wanted)
            .map(({ id, name, kind, workspaceId, archived }) => ({
              id,
              name,
              group,
              kind,
              detail:
                [workspaceOf(workspaceId), archived && "archiviert"]
                  .filter(Boolean)
                  .join(", ") || undefined,
            })),
        ),
      ],
    },
    {
      id: PERSON,
      name: "Person",
      icon: "account",
      options: people.map(({ id, name }) => ({ id, name })),
      people: { scope: { kind: "search_filter" } },
    },
    ...(agents.length > 0
      ? [
          {
            id: "agent",
            name: "Agent",
            icon: "agent" as const,
            options: agents,
          },
        ]
      : []),
    ...(labels.length > 0
      ? [
          {
            id: LABEL,
            name: "Etikett",
            icon: "tag" as const,
            options: labels.map(({ id, name, active, workspaceId }) => ({
              id,
              name,
              detail: active ? undefined : "deaktiviert",
              group: workspaceOf(workspaceId),
            })),
          },
        ]
      : []),
    ...(channels.length > 0
      ? [
          {
            id: CHANNEL,
            name: "Channel",
            icon: "chat" as const,
            options: [false, true].flatMap((direct) =>
              channels
                .filter(({ isDirect }) => isDirect === direct)
                .map(({ id, name, workspaceId, archived }) => ({
                  id,
                  name,
                  group: direct ? "Direktnachrichten" : "Channels",
                  detail:
                    [workspaceOf(workspaceId), archived && "archiviert"]
                      .filter(Boolean)
                      .join(", ") || undefined,
                })),
            ),
          },
        ]
      : []),
    {
      id: PERIOD,
      name: "Geändert",
      icon: "calendar",
      options: PERIODS.map(({ id, name }) => ({ id, name })),
      none: "Jederzeit",
    },
    {
      id: STATE,
      name: "Zustand",
      icon: "archive",
      options: [
        { id: ARCHIVED, name: "Archiviert" },
        { id: DELETED, name: "Im Papierkorb" },
      ],
      none: "Aktiv",
    },
  ];
}

export const inTrash = ({ filters, trash }: SearchState) =>
  trash === true || filters[STATE]?.[0] === DELETED;

export const isFiltered = ({ filters, titleOnly }: SearchState) =>
  titleOnly || Object.keys(filters).length > 0;

export function readSearch(
  params: URLSearchParams,
  groups: SearchGroup[],
  trash = false,
): SearchState {
  const filters: FilterValue = {};
  for (const { id, options, none } of groups) {
    const wanted = new Set(params.getAll(id));
    const values = options.filter((option) => wanted.has(option.id));
    if (values.length > 0) {
      filters[id] = (none ? values.slice(0, 1) : values).map(
        (option) => option.id,
      );
    }
  }
  return {
    text: (params.get("q") ?? "").trim(),
    tab: SEARCH_TABS.find(({ id }) => id === params.get("art"))?.id ?? null,
    filters,
    titleOnly: params.get("titel") === "1",
    ...(trash && { trash }),
  };
}

/** The query of the address, with "?" or empty. The same search has the same one. */
export function searchQuery({
  text,
  tab,
  filters,
  titleOnly,
}: SearchState): string {
  const query = new URLSearchParams();
  if (text) query.append("q", text);
  if (tab) query.append("art", tab);
  for (const id of Object.keys(filters).sort()) {
    for (const value of [...filters[id]!].sort()) query.append(id, value);
  }
  if (titleOnly) query.append("titel", "1");
  const written = query.toString();
  return written && `?${written}`;
}

const DAY_MS = 86_400_000;
/** YYYY-MM-DD in UTC, as everything the search says of days. */
export const utcDay = (instant: number) =>
  new Date(instant).toISOString().slice(0, 10);

export function searchFilter(
  state: SearchState,
  /** YYYY-MM-DD */
  today: string,
): SearchFilter {
  const { filters, tab, titleOnly } = state;
  const deleted = inTrash(state);
  const period = PERIODS.find(({ id }) => id === filters[PERIOD]?.[0]);
  const ago = (days: number | undefined) =>
    days === undefined ? undefined : utcDay(Date.parse(today) - days * DAY_MS);
  return {
    deleted,
    archived: deleted ? undefined : filters[STATE]?.[0] === ARCHIVED,
    workspace: filters.workspace,
    place: filters.ort?.filter((id) => id !== SHARED),
    shared: filters.ort?.includes(SHARED),
    person: filters.person,
    agent: filters.agent,
    label: filters[LABEL],
    channel: filters[CHANNEL],
    kind: kindsOf(tab, deleted),
    from: ago(period?.from),
    until: ago(period?.until),
    titleOnly,
  };
}
