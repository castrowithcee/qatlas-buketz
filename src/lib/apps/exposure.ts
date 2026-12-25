import { drawnBlocks } from "./draft-shape";
import { chartQuery } from "@/lib/bases/view-options";
import {
  findGaps,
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
 * and errs towards telling too much: what comes is taken generously, what was there before strictly.
 */

export type Publication = PublishedApp & {
  /** By table the field whose values are the names of its entries. */
  names: Record<string, string>;
  source: AppSource;
  gaps: AppGap[];
  /** Fields that not every reader reads. A chart that draws one of them does not count. Only for what was before. */
  unsure?: ReadonlySet<string>;
};

/**
 * With what its gaps leave out. Those about grants only hide a part from others. What is coming keeps what the database
 * may show although a condition or a fixed value does not fit any more, such as a filter on a field that was converted.
 */
export function toPublication(
  parts: Omit<Publication, "gaps" | "unsure">,
  side: "before" | "after",
): Publication {
  const gaps = findGaps(parts.app, parts.source).filter(
    ({ part }) =>
      part !== "grant" &&
      (side === "before" || (part !== "filter" && part !== "preset")),
  );
  return { ...parts, gaps };
}

/** As app.base_name_field: a value of another type does not name an entry. */
const NAME_TYPES = new Set([
  ...["text", "long_text", "url", "email"],
  ...["number", "date", "single_select"],
]);
export const readableNames = (
  names: Record<string, string>,
  typeOf: (fieldId: string) => string | undefined,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(names).filter(([, id]) => NAME_TYPES.has(typeOf(id) ?? "")),
  );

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
  /** Of a chart, what it adds up and by what. */
  draws?: string;
};

export type Through = { kind: "lookup" | "formula" | "link"; fieldId: string };

export type Use = {
  fieldId: string;
  /** form: a form names the field and offers its options, and with write adds entries. No values are read. */
  way: "value" | "name" | "form";
  through: Through | null;
  /** The shown field that led here, left out for itself. */
  start?: string;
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
  form: ({ tableId, fields }, { publication, window: open, tell }) => {
    const window = { tableId, own: null, filters: [], lists: false };
    for (const { fieldId } of fields) {
      tell(fieldId, "form", window);
      tell(fieldId, "form", window, true);
      // Whoever fills in a link looks for the entries of the other table by their names.
      const linked = publication.source.links.get(fieldId);
      const name = linked && publication.names[linked];
      if (!name) continue;
      const read = { ...window, tableId: linked, lists: true };
      open(read);
      tell(name, "name", read);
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
      ...(!lists && { draws: JSON.stringify(chartQuery(view.options)) }),
    };
    if (!lists && named.some((id) => publication.unsure?.has(id))) return;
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
    // A formula names linked entries by their first field, whether the publication does or not.
    const walk = (fieldId: string, behindFormula: boolean) => {
      const origin = origins.get(fieldId);
      if (!origin) return;
      const add = (
        next: string,
        kind: Through["kind"],
        way: Use["way"] = "value",
      ) => {
        const behind = behindFormula || kind === "formula";
        const key = `${next} ${kind} ${fieldId} ${behind}`;
        if (done.has(key)) return;
        done.add(key);
        all.push({
          ...start,
          fieldId: next,
          way,
          through: { kind, fieldId },
          start: start.fieldId,
        });
        walk(next, behind);
      };
      if (origin.lookupOf) add(origin.lookupOf, "lookup");
      const { link } = origin;
      const name =
        link &&
        (link.sameBase
          ? (names[link.tableId] ?? (behindFormula && link.firstFieldId))
          : link.firstFieldId);
      if (name) add(name, "link", "name");
      origin.formulaUses?.forEach((id) => add(id, "formula"));
    };
    walk(start.fieldId, false);
  }
  return { windows, uses: all };
}

/** Whether all entries that `next` reads were read through `before` already. */
const coversEntries = (before: EntryWindow, next: EntryWindow) =>
  before.tableId === next.tableId &&
  (before.own === null || before.own === next.own) &&
  before.filters.every((filter) => next.filters.includes(filter)) &&
  (before.lists || !next.lists);

/**
 * Whether `before` told what `next` tells of a field. Listed entries tell every value. A total tells only itself: the
 * same one of the same entries, as fewer of them or another grouping say more.
 */
const coversValues = (before: EntryWindow, next: EntryWindow) =>
  coversEntries(before, next) &&
  (before.lists ||
    (before.draws === next.draws &&
      before.own === next.own &&
      next.filters.every((filter) => before.filters.includes(filter))));

export type EntriesReason =
  /** The table was not shown. */
  | "table"
  /** It was limited to the own entries. */
  | "own"
  /** Only what entries add up to was told. */
  | "list"
  /** A condition is gone or not the same, or there is another way to more entries. */
  | "filter";

const keyOfUse = ({ fieldId, through, start, write, way }: Use) =>
  JSON.stringify([write, way === "form", fieldId, through, start ?? fieldId]);

export function addedBy(after: Exposure, before: Exposure) {
  const known = Map.groupBy(before.uses, keyOfUse);
  return {
    uses: after.uses.filter(
      (use) =>
        !known
          .get(keyOfUse(use))
          ?.some(({ window }) => coversValues(window, use.window)),
    ),
    windows: after.windows.flatMap((next) => {
      if (before.windows.some((one) => coversEntries(one, next))) return [];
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

export type ReaderGrant = {
  id: string;
  level: "view" | "edit";
  kind: "account" | "group" | "invitation";
  /** The accounts that hold it now. */
  accounts: string[];
};

/** Somebody who may come to the app: the holder of one grant, or an account that several grants reach. */
export type Reader = {
  grantIds: string[];
  /** Those of them that let change. */
  editIds: string[];
  /** Whether it sees, and whether it changes, the entries of the base without the app. */
  seesBase: boolean;
  editsBase: boolean;
};

/**
 * One for each grant, and one for each set of grants that an account has at once: app.app_access puts them together,
 * with the strongest level. A group or an invitation can hold somebody who does not see the base, so it counts.
 */
export function readersOf(
  grants: ReaderGrant[],
  seeing: ReadonlySet<string>,
  editing: ReadonlySet<string>,
): Reader[] {
  const reader = (held: ReaderGrant[], account?: string): Reader => ({
    grantIds: held.map(({ id }) => id),
    editIds: held.flatMap(({ id, level }) => (level === "edit" ? id : [])),
    seesBase: account !== undefined && seeing.has(account),
    editsBase: account !== undefined && editing.has(account),
  });
  const byAccount = Map.groupBy(
    grants.flatMap((grant) =>
      grant.accounts.map((account) => ({ account, grant })),
    ),
    ({ account }) => account,
  );
  const several = [...byAccount].flatMap(([account, held]) =>
    held.length > 1
      ? [
          reader(
            held.map(({ grant }) => grant),
            account,
          ),
        ]
      : [],
  );
  const all = [
    ...grants.map((grant) =>
      reader([grant], grant.kind === "account" ? grant.accounts[0] : undefined),
    ),
    ...several,
  ];
  return [...new Map(all.map((one) => [JSON.stringify(one), one])).values()];
}

/** Something with those who get it anew: all of them, or the holders of these grants. */
export type Told<T> = { item: T; grantIds: "all" | string[] };
type Added = ReturnType<typeof addedBy>;

/** `named` are the grants that the coming document names. `added` is asked with no grant for everybody. */
export function tellAdded(
  added: (grantIds: string[]) => Added,
  readers: Reader[],
  named: ReadonlySet<string>,
) {
  const collect = <T>(
    of: (added: Added) => T[],
    keyOf: (item: T) => string,
    counts: (reader: Reader) => boolean,
    attributed: (reader: Reader) => string[],
  ): Told<T>[] => {
    const found = new Map<string, Told<T>>(
      of(added([])).map((item) => [keyOf(item), { item, grantIds: "all" }]),
    );
    // Single grants first: what one of them brings by itself is not told of those that somebody has besides.
    const alone = new Map<string, Set<string>>();
    for (const reader of [...readers].sort(
      (a, b) => a.grantIds.length - b.grantIds.length,
    )) {
      // Without a grant that is named it gets what everybody gets.
      if (!counts(reader) || !reader.grantIds.some((id) => named.has(id)))
        continue;
      const isAlone = reader.grantIds.length === 1;
      for (const item of of(added(reader.grantIds))) {
        const key = keyOf(item);
        const by = alone.get(key) ?? new Set();
        if (isAlone) alone.set(key, by.add(reader.grantIds[0]!));
        else if (reader.grantIds.some((id) => by.has(id))) continue;
        const known = found.get(key) ?? { item, grantIds: [] };
        found.set(key, known);
        if (known.grantIds === "all") continue;
        known.grantIds = [
          ...new Set([...known.grantIds, ...attributed(reader)]),
        ];
      }
    }
    return [...found.values()];
  };
  const seen = (reader: Reader) => !reader.seesBase;
  const namedOf = ({ grantIds }: Reader) =>
    grantIds.length === 1 ? grantIds : grantIds.filter((id) => named.has(id));
  const uses = (write: boolean) => (added: Added) =>
    added.uses.filter((use) => use.write === write);
  const keyOf = ({ fieldId, way, through }: Use) =>
    JSON.stringify([fieldId, way, through]);
  return {
    visible: collect(uses(false), keyOf, seen, namedOf),
    writable: collect(
      uses(true),
      keyOf,
      // Seeing the base is not enough: without the grant nothing is changed.
      ({ editIds, editsBase }) => editIds.length > 0 && !editsBase,
      (reader) => [...new Set([...namedOf(reader), ...reader.editIds])],
    ),
    windows: collect(
      (added) => added.windows,
      ({ tableId, pageId, blockId, reason }) =>
        JSON.stringify([pageId, blockId, tableId, reason]),
      seen,
      namedOf,
    ),
  };
}
