import { useSyncExternalStore } from "react";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import type { PagePlace } from "@/lib/pages";
import { MAX_WAIT_MS, QUIET_MS } from "./follow-changes";
import { PAGES_PER_PART, TREE_FIELDS, type LevelPart } from "./page-tree-part";

/**
 * The page trees of this tab: which nodes are open and what was loaded of each level. All trees of a
 * place share it, so that the sidebar and the page show the same. A level is the pages below one
 * node and has the id of that node, a page or the place itself.
 *
 * It lives in the browser only: on the server it would be shared by all accounts.
 */

export type Level = Omit<LevelPart, "next"> & {
  /** Where the next part starts; null at the end, undefined before the first part. */
  next: string | null | undefined;
  /** Someone asked for more and waits for it. */
  busy: boolean;
  failed: boolean;
};
type Trees = {
  open: ReadonlySet<string>;
  levels: ReadonlyMap<string, Level>;
};

const EMPTY: Level = { items: [], next: undefined, busy: false, failed: false };
const NO_TREES: Trees = { open: new Set(), levels: new Map() };
/** The current page is looked for up to here in its level. */
const SEARCHED_PAGES = 1_000;

let trees = NO_TREES;
const listeners = new Set<() => void>();

function set(change: Partial<Trees>) {
  trees = { ...trees, ...change };
  for (const listener of listeners) listener();
}
const setLevel = (id: string, level: Level) =>
  set({ levels: new Map(trees.levels).set(id, level) });

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function usePageTrees(): Trees {
  return useSyncExternalStore(
    subscribe,
    () => trees,
    () => NO_TREES,
  );
}

export function toggleNode(id: string) {
  const open = new Set(trees.open);
  if (!open.delete(id)) open.add(id);
  set({ open });
}

/** How a level is loaded, apart from what it shows. */
type Loading = {
  place: PagePlace;
  /** The mounted levels that show it. Without any it is not loaded. */
  shown: number;
  /** At least this many pages, if there are as many. */
  want: number;
  /** A page that has to be among them. */
  sought?: string;
  /** What was loaded is out of date. */
  stale: boolean;
  running: boolean;
};
const loadings = new Map<string, Loading>();

function loadingOf(place: PagePlace, id: string): Loading {
  const loading = loadings.get(id) ?? {
    place,
    shown: 0,
    want: 1,
    stale: false,
    running: false,
  };
  // A page may have moved here from another place.
  loading.place = place;
  loadings.set(id, loading);
  return loading;
}

async function readPart(
  place: PagePlace,
  id: string,
  cursor: string | undefined,
): Promise<LevelPart> {
  const query = new URLSearchParams({
    limit: String(PAGES_PER_PART),
    fields: TREE_FIELDS.join(),
  });
  if (id !== place.id) query.set("parent", id);
  if (cursor) query.set("cursor", cursor);
  // Not a server action: those run one after another and would hold up what a person does.
  const response = await fetch(
    `${API_V1_PREFIX}${place.kind === "personal" ? "personal-area" : place.kind}s/${place.id}/pages?${query}`,
  );
  // The place, or the page above the level, is not there any more for this account.
  if (response.status === 404 || response.status === 400) {
    return { items: [], next: null };
  }
  if (!response.ok) throw new Error(`Pages: ${response.status}`);
  const { data, nextCursor } = await response.json();
  return { items: data, next: nextCursor };
}

function isEnough({ want, sought }: Loading, { items, next }: Level) {
  if (next === null) return true;
  return (
    next !== undefined &&
    items.length >= want &&
    (!sought ||
      items.length >= SEARCHED_PAGES ||
      items.some(({ id }) => id === sought))
  );
}

/** Loads until the level is up to date and shows enough. Until then it stays as it was. */
async function load(id: string) {
  const loading = loadings.get(id)!;
  if (loading.running) return;
  loading.running = true;
  try {
    let level = trees.levels.get(id) ?? EMPTY;
    while (loading.stale || !isEnough(loading, level)) {
      if (loading.stale) level = EMPTY;
      loading.stale = false;
      const part = await readPart(loading.place, id, level.next ?? undefined);
      const known = new Set(level.items.map((page) => page.id));
      level = {
        ...EMPTY,
        items: [...level.items, ...part.items.filter((p) => !known.has(p.id))],
        next: part.next,
      };
    }
    loading.sought = undefined;
    setLevel(id, level);
  } catch {
    // The next try begins from the start.
    loading.stale = true;
    const level = trees.levels.get(id) ?? EMPTY;
    setLevel(id, { ...level, busy: false, failed: true });
  } finally {
    loading.running = false;
  }
}

/** Loads again what the level shows, and one more where it showed all, which may be a new one. */
function reload(id: string) {
  const loading = loadings.get(id)!;
  const { items, next } = trees.levels.get(id) ?? EMPTY;
  loading.want = Math.max(loading.want, items.length + (next === null ? 1 : 0));
  loading.stale = true;
  void load(id);
}

const reloadShown = (isMeant: (place: PagePlace) => boolean) => {
  for (const [id, { shown, place }] of loadings) {
    if (shown > 0 && isMeant(place)) reload(id);
  }
};

/**
 * Keeps a level loaded until the returned function is called. `first` is what the server rendered of
 * it.
 */
export function showLevel(
  place: PagePlace,
  id: string,
  first?: LevelPart,
): () => void {
  const loading = loadingOf(place, id);
  loading.shown += 1;
  if (loading.shown === 1) {
    // What is known already may be longer, and newer than what a layout rendered long ago.
    if (first && !trees.levels.has(id)) setLevel(id, { ...EMPTY, ...first });
    else reload(id);
  }
  return () => {
    loading.shown -= 1;
  };
}

/** The next part of a level, or another try. */
export function loadMore(id: string) {
  const level = trees.levels.get(id) ?? EMPTY;
  loadings.get(id)!.want = level.items.length + 1;
  setLevel(id, { ...level, busy: true, failed: false });
  void load(id);
}

/** Opens the way to a page and has it loaded, also when it is new. */
export function revealPage(
  place: PagePlace,
  ancestors: string[],
  pageId: string,
) {
  const way = [place.id, ...ancestors];
  const parent = way.at(-1)!;
  loadingOf(place, parent).sought = pageId;
  set({ open: new Set([...trees.open, ...way]) });
  const siblings = trees.levels.get(parent)?.items ?? [];
  if (siblings.some(({ id }) => id === pageId)) return;
  // All levels: a first subpage changes the row of the page above it.
  reloadPlace(place.id);
}

/** Loads the shown levels of a place again at once, after a change made in this tab. */
export function reloadPlace(placeId: string) {
  reloadShown(({ id }) => id === placeId);
}

/** Shows a title in all trees before the server has it; the next load brings the stored one. */
export function previewTitle(pageId: string, title: string) {
  const levels = new Map(trees.levels);
  for (const [id, level] of levels) {
    if (!level.items.some((page) => page.id === pageId)) continue;
    const items = level.items.map((page) =>
      page.id === pageId ? { ...page, title } : page,
    );
    levels.set(id, { ...level, items });
  }
  set({ levels });
}

/** A page as the trees show it, and the id of the level it is in. */
export function shownPage(placeId: string, pageId: string) {
  for (const [level, { shown, place }] of loadings) {
    if (shown === 0 || place.id !== placeId) continue;
    const { items } = trees.levels.get(level) ?? EMPTY;
    const page = items.find(({ id }) => id === pageId);
    if (page) return { ...page, level };
  }
}

/** Shows a page where it was just put, below the last of the pages above it. */
export function showMoved(
  place: PagePlace,
  ancestors: string[],
  pageId: string,
) {
  loadingOf(place, ancestors.at(-1) ?? place.id).sought = pageId;
  set({ open: new Set([...trees.open, ...ancestors]) });
  reloadPlace(place.id);
}

/** The address of the page that this tab showed last. */
let shownAt: string | null = null;
export const wasPageAt = (pathname: string) => shownAt === pathname;
export function noteShownPage(pathname: string) {
  shownAt = pathname;
}

let changed = new Set<string | null>();
let timer: ReturnType<typeof setTimeout> | undefined;
let lastReload = 0;

/** Loads the shown levels of the place again, of every place with null. Many calls make one. */
export function pagesChanged(placeId: string | null) {
  changed.add(placeId);
  timer ??= setTimeout(
    () => {
      const places = changed;
      changed = new Set();
      timer = undefined;
      lastReload = Date.now();
      reloadShown(({ id }) => places.has(null) || places.has(id));
    },
    // The clock may have been set back.
    Math.min(
      MAX_WAIT_MS,
      Math.max(QUIET_MS, lastReload + MAX_WAIT_MS - Date.now()),
    ),
  );
}
