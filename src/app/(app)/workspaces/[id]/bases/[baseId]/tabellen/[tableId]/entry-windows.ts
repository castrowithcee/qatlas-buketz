import type { BaseChart, BaseEntry, BasePerson } from "@/lib/bases";
import type { FirstEntries } from "./data";
import {
  firstPages,
  pageOf,
  PAGE,
  sectionKey,
  sectionsOf,
  windowOf,
  type EntryPlace,
  type Page,
  type Section,
} from "./lines";
import {
  MAX_WINDOWS,
  type EntriesAnswer,
  type EntriesRequest,
  type Stand,
  type Summaries,
} from "./request";

/**
 * The entries of a table or list as far as they were in sight. It holds a bounded number of pages,
 * asks for those that come into sight once scrolling pauses there, and brings only those up to date.
 * What is shown stays until its replacement is there.
 */

/** Scrolling past a page asks for nothing. */
export const SETTLE_MS = 100;
/** With what is in sight, about 1,500 entries. */
export const KEPT_PAGES = 30;

export type LoadEntries = (
  request: Partial<EntriesRequest>,
  signal: AbortSignal,
  /** Of the address, by default the one the entries are asked for with. */
  query?: string,
) => Promise<EntriesAnswer>;

type Held = { page: Page; entries: BaseEntry[]; round: number };

/** The entry that is open. */
export type OpenedEntry = {
  id: string;
  /** As it was loaded last. Null until then, and once nothing of it may be shown any more. */
  entry: BaseEntry | null;
  /**
   * deleted: it lies in the trash, from where this account may restore it. lost: it was there and is not any
   * more, for whatever reason. unknown: it never was, or the account does not see it.
   */
  state: "there" | "deleted" | "lost" | "unknown";
  /** Of a deleted one, to restore it from. */
  version?: number;
};

export type Snapshot = {
  stand: Stand;
  sections: Section[];
  /** By the key of a page. */
  pages: ReadonlyMap<string, Held>;
  /** Whom the loaded entries name, besides those the page knows. */
  people: ReadonlyMap<string, BasePerson>;
  summary: Summaries | null;
  /** Of a view that is one, whose entries are only those behind the chosen part. */
  chart?: BaseChart;
  opened: OpenedEntry | null;
  /** One more that is kept up to date, for a window of its own. */
  followed: BaseEntry | null;
  /** The last request came to nothing. */
  failed: boolean;
  /** Because the formulas take too long, which the next one does not change. */
  isTooSlow: boolean;
};

export class CalculationTooLong extends Error {}

/** The lists come without descriptions. */
const withDescription = (entry: BaseEntry, known: BaseEntry): BaseEntry =>
  entry.descriptionRevision === undefined
    ? {
        ...entry,
        description: known.description,
        descriptionRevision: known.descriptionRevision,
      }
    : entry;

/** What the server says of the open entry. */
function openedAs(
  { id, entry: known, state }: OpenedEntry,
  entry: BaseEntry | null,
  trash: EntriesAnswer["trash"],
): OpenedEntry {
  if (entry) {
    // Something newer came first.
    const isOlder = known && known.version > entry.version;
    return { id, entry: isOlder ? known : entry, state: "there" };
  }
  if (known && trash) {
    return { id, entry: known, state: "deleted", version: trash.version };
  }
  return {
    id,
    entry: null,
    state: known || state === "lost" ? "lost" : "unknown",
  };
}

const distinct = (pages: Page[]) => [
  ...new Map(pages.map((page) => [page.key, page])).values(),
];
const samePages = (a: Page[], b: Page[]) =>
  a.length === b.length && a.every(({ key }, at) => key === b[at]!.key);

export class EntryWindows {
  private state: Snapshot;
  private listeners = new Set<() => void>();
  /** Counts the refreshes: an entry of an earlier round is shown, but loaded anew. */
  private round = 0;
  /** In sight. */
  private wanted: Page[] = [];
  /** Around the open entry. */
  private kept: Page[] = [];
  private loading: { control: AbortController; keys: string[] }[] = [];
  private settling: ReturnType<typeof setTimeout> | undefined;
  private refreshing: AbortController | null = null;
  private summing: { control: AbortController; again: boolean } | null = null;
  private opening: AbortController | null = null;
  /** The last refresh came to nothing, so more entries alone do not make it right. */
  private isBehind = false;
  /** The last refresh that was begun. */
  private latest: Promise<void> = Promise.resolve();
  /** Pages out of sight that the next refresh brings along. */
  private more: Page[] = [];
  /** The last entry that this account has brought to another column of a board. */
  private moved: { id: string; version: number; key: string } | null = null;
  /** Whether each section is a column of a board now. */
  private hasLanes = false;

  constructor(
    {
      stand,
      windows,
      byLane,
      chart,
    }: Pick<FirstEntries, "stand" | "windows" | "byLane" | "chart">,
    private load: LoadEntries,
  ) {
    this.state = {
      stand,
      sections: sectionsOf(stand),
      pages: new Map(
        firstPages(stand, byLane)
          .slice(0, windows.length)
          .map((page, at) => [
            page.key,
            { page, entries: windows[at]!, round: 0 },
          ]),
      ),
      people: new Map(),
      summary: null,
      chart,
      opened: null,
      followed: null,
      failed: false,
      isTooSlow: false,
    };
  }

  readonly read = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private set(change: Partial<Snapshot>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  /** What stands at a place, undefined until it is loaded. */
  readonly entryAt = (section: Section, offset: number) =>
    this.state.pages.get(pageOf(section, offset).key)?.entries[offset % PAGE];

  /** Whether the page of this place is loaded, however old. */
  readonly holds = (section: Section, offset: number) =>
    this.state.pages.has(pageOf(section, offset).key);

  readonly find = (entryId: string): BaseEntry | undefined => {
    const { opened, followed, pages } = this.state;
    if (opened?.id === entryId && opened.entry) return opened.entry;
    if (followed?.id === entryId) return followed;
    const at = this.locate(entryId);
    return at && pages.get(at.page.key)?.entries[at.offset % PAGE];
  };

  /** Where an entry stands as far as it is loaded, in this section or else in any. */
  locate(
    entryId: string,
    key?: string,
  ): { page: Page; offset: number } | undefined {
    let best: { page: Page; offset: number; round: number } | undefined;
    for (const { page, entries, round } of this.state.pages.values()) {
      if (key !== undefined && page.section.key !== key) continue;
      const at = entries.findIndex(({ id }) => id === entryId);
      // An older page can still hold one that has moved since.
      if (at < 0 || (best && best.round >= round)) continue;
      best = { page, offset: page.number * PAGE + at, round };
    }
    return best;
  }

  private fail(error: unknown) {
    this.set({ failed: true, isTooSlow: error instanceof CalculationTooLong });
  }

  private isFresh = ({ key }: Page) =>
    this.state.pages.get(key)?.round === this.round;

  /** What stands at these places, asked for unless it is up to date here. It is not kept. */
  async collect(places: EntryPlace[]): Promise<(BaseEntry | undefined)[]> {
    const pageAt = ({ section, offset }: EntryPlace) => pageOf(section, offset);
    const pages = [
      ...new Map(places.map(pageAt).map((page) => [page.key, page])).values(),
    ];
    const found = new Map(
      pages
        .filter(this.isFresh)
        .map(({ key }) => [key, this.state.pages.get(key)!.entries]),
    );
    const missing = pages.filter(({ key }) => !found.has(key));
    for (let at = 0; at < missing.length; at += MAX_WINDOWS) {
      const asked = missing.slice(at, at + MAX_WINDOWS);
      const { windows } = await this.load(
        { windows: asked.map(windowOf) },
        new AbortController().signal,
      );
      asked.forEach(({ key }, n) => found.set(key, windows[n] ?? []));
    }
    return places.map(
      (place) => found.get(pageAt(place).key)?.[place.offset % PAGE],
    );
  }

  /** A board shows the sections as its columns, until the returned function is called. */
  showLanes(): () => void {
    this.hasLanes = true;
    const pages = new Map(this.state.pages);
    this.keepInOneLane(pages);
    this.set({ pages });
    return () => {
      this.hasLanes = false;
    };
  }

  /** The pages in sight. Whatever else is being loaded is given up. */
  show(pages: Page[]) {
    if (samePages(pages, this.wanted)) return;
    this.wanted = pages;
    this.need();
  }

  /** The pages that the open entry can be left for, loaded as if they were in sight. */
  keep(pages: Page[]) {
    if (samePages(pages, this.kept)) return;
    this.kept = pages;
    this.need();
  }

  private needed = () => [...this.wanted, ...this.kept];
  private need() {
    const pages = this.needed();
    this.loading = this.loading.filter(({ control, keys }) => {
      const isWanted = keys.some((key) => pages.some((one) => one.key === key));
      if (!isWanted) control.abort();
      return isWanted;
    });
    this.settle();
  }

  private settle() {
    clearTimeout(this.settling);
    if (this.missing().length === 0) return;
    this.settling = setTimeout(() => void this.loadMissing(), SETTLE_MS);
  }

  private missing = () =>
    distinct(this.needed())
      .filter(
        (page) =>
          !this.isFresh(page) &&
          !this.loading.some(({ keys }) => keys.includes(page.key)),
      )
      .slice(0, MAX_WINDOWS);

  private async loadMissing() {
    const pages = this.missing();
    if (pages.length === 0) return;
    const { round } = this;
    const request = {
      control: new AbortController(),
      keys: pages.map(({ key }) => key),
    };
    this.loading.push(request);
    try {
      const answer = await this.load(
        { windows: pages.map(windowOf) },
        request.control.signal,
      );
      if (request.control.signal.aborted) return;
      this.set({
        ...this.withPages(pages, answer, round),
        failed: this.isBehind,
      });
    } catch (error) {
      if (!request.control.signal.aborted) this.fail(error);
      return;
    } finally {
      this.loading = this.loading.filter((one) => one !== request);
    }
    this.settle();
  }

  /** With these pages, and without those that were in sight longest ago. */
  private withPages(
    loaded: Page[],
    { windows, people }: EntriesAnswer,
    round: number,
  ): Pick<Snapshot, "pages" | "people"> {
    const pages = new Map(this.state.pages);
    loaded.forEach((page, at) => {
      // Something newer came first.
      if ((pages.get(page.key)?.round ?? 0) > round) return;
      pages.delete(page.key);
      pages.set(page.key, { page, entries: windows[at] ?? [], round });
    });
    for (const key of [...pages.keys()]) {
      if (pages.size <= KEPT_PAGES) break;
      if (!this.needed().some((page) => page.key === key)) pages.delete(key);
    }
    this.keepInOneLane(pages);
    // The same map unless it has more to tell, so that not every row renders anew.
    const isKnown = people.every(
      ({ id, name, member }) =>
        this.state.people.get(id)?.name === name &&
        this.state.people.get(id)?.member === member,
    );
    const known = isKnown
      ? this.state.people
      : new Map([
          ...this.state.people,
          ...people.map((person) => [person.id, person] as const),
        ]);
    return { pages, people: known };
  }

  /**
   * An entry stands in one column of a board. The pages of two columns can be from before and after it was moved,
   * even in the same answer, and then only the later one keeps it.
   */
  private keepInOneLane(pages: Map<string, Held>) {
    if (!this.hasLanes) return;
    const { moved } = this;
    const isLater = (
      [entry, { page, round }]: [BaseEntry, Held],
      [other, held]: [BaseEntry, Held],
    ) =>
      entry.version !== other.version
        ? entry.version > other.version
        : entry.id === moved?.id && entry.version === moved.version
          ? page.section.key === moved.key
          : round > held.round;
    const latest = new Map<string, [BaseEntry, Held]>();
    for (const held of pages.values()) {
      for (const entry of held.entries) {
        const other = latest.get(entry.id);
        if (!other || isLater([entry, held], other)) {
          latest.set(entry.id, [entry, held]);
        }
      }
    }
    for (const [key, held] of pages) {
      const entries = held.entries.filter(
        ({ id }) =>
          latest.get(id)![1].page.section.key === held.page.section.key,
      );
      if (entries.length < held.entries.length) {
        pages.set(key, { ...held, entries });
      }
    }
  }

  /**
   * Brings the numbers and what is in sight up to date in one step, and the last line behind it.
   * Ends with the last refresh that was begun meanwhile.
   */
  async refresh(more: Page[] = []): Promise<void> {
    this.more.push(...more);
    let run = (this.latest = this.bringUp());
    await run;
    // A refresh ends without an answer when the next one gives it up.
    while (run !== this.latest) {
      run = this.latest;
      await run;
    }
  }

  private async bringUp() {
    this.refreshing?.abort();
    const control = new AbortController();
    this.refreshing = control;
    const round = ++this.round;
    const pages = distinct([...this.more, ...this.needed()]).slice(
      0,
      MAX_WINDOWS,
    );
    const { followed, opened } = this.state;
    const entryId = (followed ?? opened)?.id ?? null;
    if (entryId === opened?.id) this.opening?.abort();
    void this.summarize();
    try {
      const answer = await this.load(
        {
          stand: true,
          windows: pages.map(windowOf),
          entryId,
          ...(this.state.chart && { chart: true }),
        },
        control.signal,
      );
      if (control.signal.aborted) return;
      this.more = [];
      this.isBehind = false;
      const { stand, chart } = answer;
      this.set({
        ...this.withPages(pages, answer, round),
        ...(stand && { stand, sections: sectionsOf(stand) }),
        ...(chart && { chart }),
        ...(entryId && this.withEntry(entryId, answer)),
        failed: false,
      });
    } catch (error) {
      if (control.signal.aborted) return;
      this.isBehind = true;
      this.fail(error);
      return;
    }
    this.settle();
  }

  private summaries = "";
  /** The query of the address that names what the last line tells, empty without any. */
  setSummaries(query: string) {
    if (query === this.summaries) return;
    this.summaries = query;
    this.summing?.control.abort();
    this.summing = null;
    void this.summarize();
  }

  private async summarize() {
    if (this.summaries === "") return;
    if (this.summing) {
      // Refreshes can come faster than this is answered.
      this.summing.again = true;
      return;
    }
    const request = { control: new AbortController(), again: false };
    this.summing = request;
    const { signal } = request.control;
    try {
      const { summary } = await this.load(
        { summary: true },
        signal,
        this.summaries,
      );
      if (!signal.aborted && summary) this.set({ summary });
    } catch (error) {
      if (!signal.aborted) this.fail(error);
    }
    if (this.summing !== request) return;
    this.summing = null;
    if (request.again) void this.summarize();
  }

  private withEntry(
    id: string,
    { entry, trash }: EntriesAnswer,
  ): Pick<Snapshot, "opened" | "followed"> {
    const { opened, followed } = this.state;
    return {
      opened:
        entry !== undefined && opened?.id === id
          ? openedAs(opened, entry, trash)
          : opened,
      // One that is gone stays as it was, so that nothing is lost while its window is open.
      followed: entry && followed?.id === id ? entry : followed,
    };
  }

  /**
   * The entry that is open, with what is known of it: it stays up to date wherever it stands. What is
   * missing of it is loaded.
   */
  open(id: string | null, known: BaseEntry | null = null) {
    if (id !== this.state.opened?.id) {
      this.opening?.abort();
      this.opening = null;
      this.set({
        opened: id === null ? null : { id, entry: known, state: "there" },
      });
    }
    const { opened } = this.state;
    if (opened?.state !== "there") return;
    if (opened.entry?.descriptionRevision === undefined && !this.opening) {
      void this.loadOpened(opened.id);
    }
  }

  private async loadOpened(entryId: string) {
    const control = new AbortController();
    this.opening = control;
    try {
      const answer = await this.load({ entryId }, control.signal);
      if (control.signal.aborted) return;
      this.set({
        ...this.withPages([], answer, this.round),
        ...this.withEntry(entryId, answer),
      });
    } catch (error) {
      if (!control.signal.aborted) this.fail(error);
    } finally {
      if (this.opening === control) this.opening = null;
    }
  }

  /** Another entry whose window is open, until called with null. */
  follow(entry: BaseEntry | null) {
    const { followed, opened } = this.state;
    this.set({ followed: entry });
    // It had to wait meanwhile.
    if (!entry && followed && opened && opened.id !== followed.id) {
      void this.refresh();
    }
  }

  /** Where the view has an entry, null when it does not. Asks the server. */
  async placeOf(
    entryId: string,
  ): Promise<{ key: string; offset: number } | null> {
    const { offset: place } = await this.load(
      { entryId, offset: true },
      new AbortController().signal,
    );
    return place
      ? {
          key: place.value === undefined ? "" : sectionKey(place.value),
          offset: place.offset,
        }
      : null;
  }

  /**
   * An entry as this account has just changed it. It keeps its place until the next refresh. key: of the column that
   * it was brought to.
   */
  put(entry: BaseEntry, key?: string) {
    if (key !== undefined) {
      this.moved = { id: entry.id, version: entry.version, key };
    }
    const pages = new Map(this.state.pages);
    for (const [key, held] of pages) {
      if (!held.entries.some(({ id }) => id === entry.id)) continue;
      pages.set(key, {
        ...held,
        entries: held.entries.map((one) => (one.id === entry.id ? entry : one)),
      });
    }
    this.keepInOneLane(pages);
    const { opened, followed } = this.state;
    this.set({
      pages,
      ...(opened?.entry &&
        opened.id === entry.id && {
          opened: { ...opened, entry: withDescription(entry, opened.entry) },
        }),
      ...(followed?.id === entry.id && { followed: entry }),
    });
  }

  /** Gives up everything that is on its way. */
  stop() {
    clearTimeout(this.settling);
    this.refreshing?.abort();
    this.opening?.abort();
    this.opening = null;
    this.summing?.control.abort();
    this.summing = null;
    for (const { control } of this.loading) control.abort();
    this.loading = [];
    this.wanted = [];
    this.kept = [];
    this.summaries = "";
  }
}
