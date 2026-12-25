import { drawnBlocks } from "./draft-shape";
import {
  showApp,
  withoutGaps,
  type AppBlock,
  type AppGap,
  type AppSource,
  type PublishedApp,
} from "./format";

/**
 * What somebody can read and change through a publication, and what another one adds to that. Without database access.
 * It starts from the same steps that publishing and opening take (showApp, withoutGaps and the drawing of the blocks),
 * and errs towards telling too much.
 */

export type Publication = PublishedApp & {
  /** By table the field whose values are the names of its entries. */
  names: Record<string, string>;
  source: AppSource;
  /** Without those about grants, which only hide a part from others. */
  gaps: AppGap[];
};

/** Where the value of a field comes from, as the tables are now. */
export type Origin = {
  link?: { tableId: string; sameBase: boolean; firstFieldId: string | null };
  lookupOf?: string;
  formulaUses?: string[];
};

/** Which entries are read. */
export type EntryWindow = {
  tableId: string;
  /** The way to the person, null for all entries. */
  own: string | null;
  /** All of them hold back. */
  filters: string[];
  /** Whether single entries are told, not only what they add up to. */
  lists: boolean;
};

export type Through = { kind: "lookup" | "formula" | "link"; fieldId: string };

export type Use = {
  fieldId: string;
  /** form: a form names the field and offers its options, and with write adds entries. No values are read. */
  way: "value" | "name" | "form";
  through: Through | null;
  write: boolean;
  window: EntryWindow;
};

export type Exposure = {
  windows: (EntryWindow & { pageId: string; blockId: string | null })[];
  uses: Use[];
};

type Seen = Parameters<typeof showApp>[1];

const ownKey = (own?: string[]) => (own ? own.join() : null);

type Reading = {
  window: (window: EntryWindow) => void;
  tell: (
    fieldId: string,
    way: Use["way"],
    window: EntryWindow,
    write?: boolean,
  ) => void;
  publication: Publication;
  /** Null on a free page. */
  list: EntryWindow | null;
  /** Fields that the drawn block shows, and those that it lets change. */
  named: string[];
  changed: string[];
};

/** One for every kind of block, so that a new one does not stay untold. */
const READS: {
  [Type in AppBlock["type"]]: (
    block: Extract<AppBlock, { type: Type }>,
    reading: Reading,
  ) => void;
} = {
  text: () => {},
  // It starts a rule, which shows nothing by itself.
  button: () => {},
  field: (_, { named, changed, list, tell }) => {
    named.forEach((id) => tell(id, "value", list!));
    changed.forEach((id) => tell(id, "value", list!, true));
  },
  linked: (_, { named, list, tell }) =>
    named.forEach((id) => tell(id, "value", list!)),
  form: ({ tableId, fields }, { tell }) => {
    const window = { tableId, own: null, filters: [], lists: false };
    for (const { fieldId } of fields) {
      tell(fieldId, "form", window);
      tell(fieldId, "form", window, true);
    }
  },
  view: (block, { named, changed, publication, window, tell }) => {
    const view = publication.views[block.viewId]!;
    const lists = view.presentation !== "chart";
    const read = {
      tableId: view.tableId,
      own: ownKey(block.own),
      filters: [view.options.filter, block.filter].flatMap((filter) =>
        filter && filter.conditions.length > 0 ? [JSON.stringify(filter)] : [],
      ),
      lists,
    };
    window(read);
    const name = publication.names[view.tableId];
    if (lists && name) tell(name, "name", read);
    named.forEach((id) => tell(id, "value", read));
    changed.forEach((id) => tell(id, "value", read, true));
  },
};

/** What the parts that are seen read, without what stands behind their fields. */
export function readsOf(publication: Publication, isSeen: Seen): Exposure {
  const { app, source, gaps, names } = publication;
  const kept = withoutGaps(showApp(publication, isSeen), gaps);
  const found: Exposure = { windows: [], uses: [] };
  for (const left of kept.app.pages) {
    const page = app.pages.find((one) => one.id === left.id)!;
    let blockId: string | null = null;
    const window: Reading["window"] = (read) =>
      found.windows.push({ ...read, pageId: page.id, blockId });
    const tell: Reading["tell"] = (fieldId, way, read, write = false) =>
      found.uses.push({ fieldId, way, through: null, write, window: read });
    let list: EntryWindow | null = null;
    if (page.kind === "list") {
      const { tableId, own } = page;
      list = { tableId, own: ownKey(own), filters: [], lists: true };
      window(list);
      if (names[tableId]) tell(names[tableId], "name", list);
      if (left.kind === "list" && left.subtitleFieldId)
        tell(left.subtitleFieldId, "value", list);
    }
    for (const drawn of drawnBlocks({ document: app, kept, source }, page)) {
      const block = page.blocks.find((one) => one.id === drawn.block.id)!;
      blockId = block.id;
      const read = READS[block.type] as (
        block: AppBlock,
        reading: Reading,
      ) => void;
      // A form that lost fields names those that are left.
      const shown =
        block.type === "form" && drawn.block.type === "form"
          ? { ...block, fields: drawn.block.fields }
          : block;
      read(shown, {
        window,
        tell,
        publication,
        list,
        named: drawn.named,
        changed: drawn.changed,
      });
    }
  }
  return found;
}

/** Adds what the values of the fields come from: looked up fields, names of linked entries, fields of formulas. */
export function expand(
  { windows, uses }: Exposure,
  origins: ReadonlyMap<string, Origin>,
  names: Record<string, string>,
): Exposure {
  const all: Use[] = [];
  for (const start of uses) {
    all.push(start);
    if (start.write || start.way === "form") continue;
    const done = new Set<string>();
    const walk = (fieldId: string) => {
      const origin = origins.get(fieldId);
      if (!origin) return;
      const add = (
        next: string,
        kind: Through["kind"],
        way: Use["way"] = "value",
      ) => {
        const key = `${next} ${kind} ${fieldId}`;
        if (done.has(key)) return;
        done.add(key);
        all.push({ ...start, fieldId: next, way, through: { kind, fieldId } });
        walk(next);
      };
      if (origin.lookupOf) add(origin.lookupOf, "lookup");
      const { link } = origin;
      const name =
        link && (link.sameBase ? names[link.tableId] : link.firstFieldId);
      if (name) add(name, "link", "name");
      origin.formulaUses?.forEach((id) => add(id, "formula"));
    };
    walk(start.fieldId);
  }
  return { windows, uses: all };
}

/** Whether all entries that `next` reads were read through `before` already. */
const covers = (before: EntryWindow, next: EntryWindow) =>
  before.tableId === next.tableId &&
  (before.own === null || before.own === next.own) &&
  before.filters.every((filter) => next.filters.includes(filter)) &&
  (before.lists || !next.lists);

export type EntriesReason =
  /** The table was not shown. */
  | "table"
  /** It was limited to the own entries. */
  | "own"
  /** Only what entries add up to was told. */
  | "list"
  /** A condition is gone or not the same, or there is another way to more entries. */
  | "filter";

const keyOfUse = ({ fieldId, through, write, way }: Use) =>
  JSON.stringify([write, way === "form", fieldId, through]);

export function addedBy(after: Exposure, before: Exposure) {
  const known = Map.groupBy(before.uses, keyOfUse);
  return {
    uses: after.uses.filter(
      (use) =>
        !known
          .get(keyOfUse(use))
          ?.some(({ window }) => covers(window, use.window)),
    ),
    windows: after.windows.flatMap((next) => {
      if (before.windows.some((one) => covers(one, next))) return [];
      const same = before.windows.filter(
        ({ tableId }) => tableId === next.tableId,
      );
      const comparable = same.filter(
        ({ own }) => own === null || own === next.own,
      );
      const reason: EntriesReason =
        same.length === 0
          ? "table"
          : comparable.length === 0
            ? "own"
            : comparable.every(({ lists }) => !lists) && next.lists
              ? "list"
              : "filter";
      return [{ ...next, reason }];
    }),
  };
}
