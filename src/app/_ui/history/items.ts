import type { ReactNode } from "react";
import type { ShownActor } from "@/app/_ui/actor";

/** What the history page shows, whatever object it is about. */

export const HISTORY_PAGE = 30;

export type HistoryKind = "content" | "details" | "comments";
export type HistoryFilter = HistoryKind | null;

/** The filters by their value in the address. */
export const FILTERS: Record<string, { kind: HistoryKind; label: string }> = {
  inhalt: { kind: "content", label: "Inhalt" },
  angaben: { kind: "details", label: "Angaben" },
  kommentare: { kind: "comments", label: "Kommentare" },
};

export type Query = Record<string, string | string[] | undefined>;

/** Everything for a value that is no filter, or none of this object. */
export function filterOf(
  { filter }: Query,
  kinds: readonly HistoryKind[],
): HistoryFilter {
  if (typeof filter !== "string" || !Object.hasOwn(FILTERS, filter)) {
    return null;
  }
  const { kind } = FILTERS[filter]!;
  return kinds.includes(kind) ? kind : null;
}

export type HistoryEntry = {
  id: string;
  kind: HistoryKind;
  /** As ISO 8601, null when that is not known. */
  at: string | null;
  /** Everybody who took part, nobody when that is not known. */
  actors: ShownActor[];
  /** What was done, after the name of who did it: "hat …". */
  text: string;
  /** A remark in small letters. */
  note?: string;
  /** What was written. */
  body?: ReactNode;
  /** The version that came about, to compare it. */
  version?: number;
  /** The id of an entry that tells of the same, less exactly. */
  replaces?: string;
  /** Too important to stand in a bundle with others. */
  alone?: boolean;
};

/** An entry about something the reader may not see. Nothing but its number is told. */
export type HiddenEntry = { id: string; isHidden: true };
export type HistoryItem = HistoryEntry | HiddenEntry;
export const isHidden = (item: HistoryItem): item is HiddenEntry =>
  "isHidden" in item;

/** The newest first; next is what the loading of older ones takes. */
export type HistoryPart = { items: HistoryItem[]; next: string | null };

type SourceEntry = { at: string | null; cursor: string; item: HistoryItem };
/** The next entries of one source, the newest first. */
export type SourcePart = { entries: SourceEntry[]; hasMore: boolean };
/**
 * Where each source goes on: after an entry, with FROM in front at this entry itself, or null for its
 * beginning. A source without any more is not in it.
 */
export type Cursors = Record<string, string | null>;
/** For a source that gave nothing yet: from its beginning it would give what was added meanwhile. */
const FROM = "^";
/** Reads a cursor: the entry after which to read, or with `including` the one to begin with. */
export const startOf = (cursor: string | null) =>
  cursor?.startsWith(FROM)
    ? { after: cursor.slice(FROM.length), including: true }
    : { after: cursor, including: false };

const timeOf = (at: string | null) =>
  at === null ? -Infinity : Date.parse(at);

/**
 * One list out of several, each of which keeps its own order and its own place. So nothing is lost
 * or shown twice, whatever is added meanwhile. Of the same moment the source named first comes first.
 */
export function mergeSources(
  parts: Record<string, SourcePart>,
  from: Cursors,
  limit = HISTORY_PAGE,
): HistoryPart {
  const sources = Object.entries(parts).map(([name, part]) => ({
    ...part,
    name,
    taken: 0,
    cursor: from[name] ?? null,
  }));
  const items: HistoryItem[] = [];
  while (items.length < limit) {
    let newest: (typeof sources)[number] | undefined;
    let isOpen = false;
    for (const source of sources) {
      const head = source.entries[source.taken];
      if (!head) {
        // What it would give next is not known.
        if (source.hasMore) isOpen = true;
      } else if (
        !newest ||
        timeOf(head.at) > timeOf(newest.entries[newest.taken]!.at)
      ) {
        newest = source;
      }
    }
    if (!newest || isOpen) break;
    const entry = newest.entries[newest.taken]!;
    newest.taken += 1;
    newest.cursor = entry.cursor;
    items.push(entry.item);
  }
  const cursors: Cursors = {};
  let isEnd = true;
  for (const { name, entries, taken, hasMore, cursor } of sources) {
    const goesOn = hasMore || taken < entries.length;
    if (goesOn) isEnd = false;
    // One that began and is over keeps its place: from its beginning it would come again.
    if (goesOn || cursor !== null) {
      cursors[name] = cursor ?? FROM + entries[0]!.cursor;
    }
  }
  return { items, next: isEnd ? null : JSON.stringify(cursors) };
}

/** The cursors that mergeSources gave, null for anything else. They come from the browser. */
export function readCursors(
  value: unknown,
  checks: Record<string, (cursor: string) => boolean>,
): Cursors | null {
  if (typeof value !== "string" || value.length > 1000) return null;
  let read: unknown;
  try {
    read = JSON.parse(value);
  } catch {
    return null;
  }
  if (read === null || typeof read !== "object") return null;
  const entries = Object.entries(read as Record<string, unknown>);
  const isValid = entries.every(
    ([name, cursor]) =>
      Object.hasOwn(checks, name) &&
      (cursor === null ||
        (typeof cursor === "string" && checks[name]!(startOf(cursor).after!))),
  );
  return isValid ? (Object.fromEntries(entries) as Cursors) : null;
}

/** A positive number that the database can hold, null for anything else. */
export const numberOf = (value: unknown): number | null =>
  typeof value === "string" && /^[1-9]\d{0,8}$/.test(value)
    ? Number(value)
    : null;

/** How long somebody may pause within one bundle. */
const PAUSE_MS = 15 * 60_000;

/** The account together with the token or a rule; nobody can be told apart from a deleted account. */
const whoOf = ({ id, actors }: HistoryEntry) =>
  actors.length > 0 && actors.every(({ account }) => account?.id)
    ? JSON.stringify(
        actors.map(({ account, tokenName, byRule }) => [
          account!.id,
          tokenName,
          Boolean(byRule),
        ]),
      )
    : id;

/**
 * Puts together what the same ones did in quick succession: their changes of the content in one
 * bundle, those of details in another. It takes the whole list, so that a bundle does not end where a
 * part was loaded.
 */
export function bundlesOf(
  items: HistoryItem[],
  dayOf: (at: string) => string,
): HistoryEntry[][] {
  const entries = items.flatMap((item) => (isHidden(item) ? [] : [item]));
  const replaced = new Set(entries.map(({ replaces }) => replaces));
  const bundles: HistoryEntry[][] = [];
  let open = new Map<HistoryKind, HistoryEntry[]>();
  let last: HistoryEntry | undefined;
  for (const entry of entries) {
    if (replaced.has(entry.id)) continue;
    const goesOn =
      last !== undefined &&
      last.at !== null &&
      entry.at !== null &&
      whoOf(last) === whoOf(entry) &&
      Math.abs(Date.parse(last.at) - Date.parse(entry.at)) <= PAUSE_MS &&
      dayOf(last.at) === dayOf(entry.at);
    if (!goesOn) open = new Map();
    last = entry;
    const isAlone = entry.alone || entry.kind === "comments";
    const bundle = isAlone ? undefined : open.get(entry.kind);
    if (bundle) bundle.push(entry);
    else {
      const added = [entry];
      bundles.push(added);
      if (!isAlone) open.set(entry.kind, added);
    }
  }
  return bundles;
}

/** The two versions to compare; `to` is null for the current state that no version holds yet. */
export type Sides = { from: number | undefined; to: number | null };

/**
 * Which versions the address asks for. Without the newer one it is the current state, without the
 * older one the version before. `from` is undefined where there is none before.
 */
export async function sidesOf(
  asked: { from: number | undefined; to: number | undefined },
  /** The version of the current state, null when none holds it yet. */
  now: number | null,
  /** The version before another one, for null the newest. */
  previous: (before: number | null) => Promise<number | undefined>,
): Promise<Sides> {
  if (asked.to === undefined && asked.from !== undefined && asked.from === now)
    return { from: await previous(now), to: now };
  const to = asked.to ?? now;
  const from = asked.from ?? (await previous(to));
  return to !== null && from !== undefined && from > to
    ? { from: to, to: from }
    : { from, to };
}

/** The address of the history with a filter and what is compared. */
export function historyHref(
  path: string,
  filter: HistoryFilter,
  compare: Record<string, string | number | null | undefined> = {},
): string {
  const query = new URLSearchParams();
  const name = Object.keys(FILTERS).find(
    (key) => FILTERS[key]!.kind === filter,
  );
  if (name) query.set("filter", name);
  for (const [key, value] of Object.entries(compare)) {
    if (value !== null && value !== undefined) query.set(key, String(value));
  }
  return query.size > 0 ? `${path}?${query}` : path;
}
