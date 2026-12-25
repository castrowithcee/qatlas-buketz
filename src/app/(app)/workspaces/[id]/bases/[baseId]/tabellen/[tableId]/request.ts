import type {
  BaseChart,
  BaseEntry,
  BaseEntryGroup,
  BaseFieldSummary,
  BasePerson,
} from "@/lib/bases";
import { MAX_WINDOW_ENTRIES } from "@/lib/bases/rules";

/** What the page of a table asks its route for while it is open, beside its own address parameters. */

export type GroupValue = BaseEntryGroup["value"];
export type EntryWindow = {
  offset: number;
  limit: number;
  /** Of the group, undefined without groups. */
  value?: GroupValue;
};
/** What stands behind a part of a chart, each as groupKey names it: of one group, of a second one or of both. */
export type AskedPart = { group?: string; second?: string };
/** What the rest of the groups is named by. No value reads like that. */
export const REST = "rest";
/** Tells the groups of a chart apart, in its address as well. */
export const groupKey = ({
  value,
  combined,
}: {
  value: GroupValue;
  combined?: number;
}) => (combined ? REST : JSON.stringify(value));

export type EntriesRequest = {
  windows: EntryWindow[];
  /** How many entries and groups there are. */
  stand: boolean;
  /** What the last line tells, which can take long. */
  summary: boolean;
  /** An entry that is open and may be in none of the windows. */
  entryId: string | null;
  /** Where that one stands, which can take long. */
  offset: boolean;
  /** The numbers of the chart that the address names. */
  chart: boolean;
  /** Only the entries behind this part of the chart. */
  part: AskedPart | null;
};

/** How many entries there are, in all and in each group. */
export type Stand = {
  count: number;
  /** Null without a field to group by. */
  groups: Pick<BaseEntryGroup, "value" | "name" | "count">[] | null;
  moreGroups: boolean;
  /** The groups lack something, because the account may not see it. */
  hidden?: boolean;
  /** So many entries wait for their formulas to be calculated again, missing without any. */
  pendingEntries?: number;
};
export type Summaries = {
  /** By field id. */
  all: Record<string, BaseFieldSummary>;
  groups: Pick<BaseEntryGroup, "value" | "summary">[];
};
export type EntriesAnswer = {
  /** In the order they were asked for. */
  windows: BaseEntry[][];
  stand?: Stand;
  summary?: Summaries;
  /** Null when it is gone. */
  entry?: BaseEntry | null;
  /** Of one that is gone, for who may restore it. */
  trash?: { version: number } | null;
  /** Where the entry stands, null when the view does not have it. */
  offset?: Pick<EntryWindow, "offset" | "value"> | null;
  chart?: BaseChart;
  /** Whom these entries and groups name. */
  people: BasePerson[];
};

/** The error of the route when the formulas take too long for all entries of the table. */
export const TOO_SLOW = "calculation_too_long";

/** Of one request, so that neither its address nor its answer grows without bounds. */
export const MAX_WINDOWS = 40;
const MAX_OFFSET = 2 ** 31 - 1;

const WINDOW = "fenster";
const STAND = "stand";
const SUMMARY = "zusammenfassung";
const ENTRY = "eintrag";
const OFFSET = "stelle";
const CHART = "zahlen";
const PART = { group: "teil", second: "zweiter-teil" };

/** The parameters for a request, to put behind those of the address. */
export function requestParams({
  windows = [],
  stand,
  summary,
  entryId,
  offset,
  chart,
  part,
}: Partial<EntriesRequest>): [string, string][] {
  return [
    ...windows.map(({ offset, limit, value }): [string, string] => [
      WINDOW,
      [offset, limit, ...(value === undefined ? [] : [JSON.stringify(value)])]
        .map(String)
        .join(":"),
    ]),
    ...(stand ? [[STAND, "1"] as [string, string]] : []),
    ...(summary ? [[SUMMARY, "1"] as [string, string]] : []),
    ...(entryId ? [[ENTRY, entryId] as [string, string]] : []),
    ...(offset ? [[OFFSET, "1"] as [string, string]] : []),
    ...(chart ? [[CHART, "1"] as [string, string]] : []),
    ...(["group", "second"] as const).flatMap((of): [string, string][] => {
      const key = part?.[of];
      return key === undefined ? [] : [[PART[of], key]];
    }),
  ];
}

/** Null for what is no value of a group. */
export function readValue(text: string): { value: GroupValue } | null {
  try {
    const read: unknown = JSON.parse(text);
    return read === null ||
      ["string", "number", "boolean"].includes(typeof read)
      ? { value: read as GroupValue }
      : null;
  } catch {
    return null;
  }
}

function readWindow(raw: string): EntryWindow | null {
  const [, offset, limit, value] =
    /^(\d{1,10}):(\d{1,3})(?::(.+))?$/s.exec(raw) ?? [];
  const window = { offset: Number(offset), limit: Number(limit) };
  if (
    offset === undefined ||
    window.offset > MAX_OFFSET ||
    window.limit < 1 ||
    window.limit > MAX_WINDOW_ENTRIES
  ) {
    return null;
  }
  if (value === undefined) return window;
  const read = readValue(value);
  return read && { ...window, ...read };
}

/** Null when a part of it is not valid, or it asks for nothing or too much. */
export function readRequest(params: URLSearchParams): EntriesRequest | null {
  const raw = params.getAll(WINDOW);
  if (raw.length > MAX_WINDOWS) return null;
  const windows = raw.map(readWindow);
  if (!windows.every((window) => window !== null)) return null;
  const [group, second] = [params.get(PART.group), params.get(PART.second)];
  const keys = [group, second].filter((key) => key !== null);
  if (!keys.every((key) => key === REST || readValue(key))) return null;
  const request = {
    windows,
    stand: params.has(STAND),
    summary: params.has(SUMMARY),
    entryId: params.get(ENTRY),
    offset: params.has(OFFSET),
    chart: params.has(CHART),
    part:
      keys.length > 0
        ? {
            ...(group !== null && { group }),
            ...(second !== null && { second }),
          }
        : null,
  };
  return windows.length > 0 ||
    request.stand ||
    request.summary ||
    request.chart ||
    request.entryId !== null
    ? request
    : null;
}
