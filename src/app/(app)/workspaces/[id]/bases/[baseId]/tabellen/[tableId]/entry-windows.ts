import type { BaseEntry, BasePerson } from "@/lib/bases";
import type { FirstEntries } from "./data";
import {
  firstPages,
  pageOf,
  PAGE,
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

export type Snapshot = {
  stand: Stand;
  sections: Section[];
  /** By the key of a page. */
  pages: ReadonlyMap<string, Held>;
  /** Whom the loaded entries name, besides those the page knows. */
  people: ReadonlyMap<string, BasePerson>;
  summary: Summaries | null;
  /** The entry that is open, as it was loaded last. */
  opened: BaseEntry | null;
  /** The last request came to nothing. */
  failed: boolean;
  /** Because the formulas take too long, which the next one does not change. */
  isTooSlow: boolean;
};

export class CalculationTooLong extends Error {}

export class EntryWindows {
  private state: Snapshot;
  private listeners = new Set<() => void>();
  /** Counts the refreshes: an entry of an earlier round is shown, but loaded anew. */
  private round = 0;
  private wanted: Page[] = [];
  private loading: { control: AbortController; keys: string[] }[] = [];
  private settling: ReturnType<typeof setTimeout> | undefined;
  private refreshing: AbortController | null = null;
  private summing: { control: AbortController; again: boolean } | null = null;
  private openedId: string | null = null;
  /** The last refresh came to nothing, so more entries alone do not make it right. */
  private isBehind = false;
  /** The last refresh that was begun. */
  private latest: Promise<void> = Promise.resolve();
  /** Pages out of sight that the next refresh brings along. */
  private more: Page[] = [];

  constructor(
    { stand, windows }: Pick<FirstEntries, "stand" | "windows">,
    private load: LoadEntries,
  ) {
    this.state = {
      stand,
      sections: sectionsOf(stand),
      pages: new Map(
        firstPages(stand).map((page, at) => [
          page.key,
          { page, entries: windows[at] ?? [], round: 0 },
        ]),
      ),
      people: new Map(),
      summary: null,
      opened: null,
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

  readonly find = (entryId: string): BaseEntry | undefined => {
    const { opened, pages } = this.state;
    if (opened?.id === entryId) return opened;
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

  /** The pages in sight. Whatever else is being loaded is given up. */
  show(pages: Page[]) {
    const keys = pages.map(({ key }) => key).join("\n");
    if (keys === this.wanted.map(({ key }) => key).join("\n")) return;
    this.wanted = pages;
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
    this.wanted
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
      if (!this.wanted.some((page) => page.key === key)) pages.delete(key);
    }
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
    const pages = [
      ...new Map(
        [...this.more, ...this.wanted].map((page) => [page.key, page]),
      ).values(),
    ].slice(0, MAX_WINDOWS);
    void this.summarize();
    try {
      const answer = await this.load(
        { stand: true, windows: pages.map(windowOf), entryId: this.openedId },
        control.signal,
      );
      if (control.signal.aborted) return;
      this.more = [];
      this.isBehind = false;
      const { stand, entry } = answer;
      this.set({
        ...this.withPages(pages, answer, round),
        ...(stand && { stand, sections: sectionsOf(stand) }),
        // One that is gone stays as it was, so that nothing is lost while it is open.
        ...(entry && entry.id === this.openedId && { opened: entry }),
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

  /** The entry whose sheet is open: it stays up to date wherever it stands. */
  open(entry: BaseEntry | null) {
    this.openedId = entry?.id ?? null;
    this.set({ opened: entry });
  }

  /** An entry as this account has just changed it. It keeps its place until the next refresh. */
  put(entry: BaseEntry) {
    const pages = new Map(this.state.pages);
    for (const [key, held] of pages) {
      if (!held.entries.some(({ id }) => id === entry.id)) continue;
      pages.set(key, {
        ...held,
        entries: held.entries.map((one) => (one.id === entry.id ? entry : one)),
      });
    }
    const { opened } = this.state;
    this.set({ pages, ...(opened?.id === entry.id && { opened: entry }) });
  }

  /** Gives up everything that is on its way. */
  stop() {
    clearTimeout(this.settling);
    this.refreshing?.abort();
    this.summing?.control.abort();
    this.summing = null;
    for (const { control } of this.loading) control.abort();
    this.loading = [];
    this.wanted = [];
    this.summaries = "";
  }
}
