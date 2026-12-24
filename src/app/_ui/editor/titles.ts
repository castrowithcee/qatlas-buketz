import type { Target } from "@/lib/pages/collab";
import { keyOf } from "@/lib/pages/collab/targets";
import type { TitleKind } from "@/lib/pages/format/write-inline";
import type { PageSymbol } from "@/lib/symbols/rules";

export type LoadTitles = (targets: Target[]) => Promise<
  (Target & {
    title: string | null;
    status?: string;
    place?: string;
    href?: string;
    symbol?: PageSymbol;
    /** Of a file: the address of its content for this reader, if it is not the usual one. */
    content?: string;
  })[]
>;

const WAIT_MS = 50;
/** After these waits a failed request is made again. */
const RETRY_MS = [1_000, 4_000];
/** As many as one request may ask for. */
export const MAX_TITLES = 500;

/** Titles of the objects a page points to, as far as the reader may see them. Each is asked for once. */
export class PageTitles {
  /** Undefined: not available. Null: deleted for good. */
  private readonly known = new Map<string, string | null | undefined>();
  private readonly statuses = new Map<string, string>();
  private readonly places = new Map<string, string>();
  private readonly hrefs = new Map<string, string>();
  private readonly symbols = new Map<string, PageSymbol>();
  private readonly contents = new Map<string, string>();
  private waiting = new Map<string, Target>();
  private round: Promise<void> | null = null;

  constructor(private readonly load: LoadTitles) {}

  readonly title = (kind: TitleKind, id: string) =>
    this.known.get(keyOf({ kind, id }));

  readonly status = (id: string) =>
    this.statuses.get(keyOf({ kind: "task", id }));

  readonly place = (kind: TitleKind, id: string) =>
    this.places.get(keyOf({ kind, id }));

  readonly href = (kind: TitleKind, id: string) =>
    this.hrefs.get(keyOf({ kind, id }));

  readonly symbol = (kind: TitleKind, id: string) =>
    this.symbols.get(keyOf({ kind, id }));
  readonly fileUrl = (id: string) =>
    this.contents.get(keyOf({ kind: "file", id }));

  /** Asks anew with the next `find`, such as for a file that may have been released meanwhile. */
  readonly forget = (kind: TitleKind, id: string) =>
    void this.known.delete(keyOf({ kind, id }));

  /** Resolves when all of them are known. Null when they are already. */
  find(targets: Target[]): Promise<void> | null {
    const missing = targets.filter((it) => !this.known.has(keyOf(it)));
    if (missing.length === 0) return null;
    for (const target of missing) this.waiting.set(keyOf(target), target);
    this.round ??= this.ask();
    return this.round;
  }

  /** A title that is only late must not pass for one the reader may not see. */
  private async tryLoad(part: Target[]) {
    for (const wait of RETRY_MS) {
      try {
        return await this.load(part);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
    return this.load(part);
  }

  private async ask() {
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    const asked = [...this.waiting.values()];
    this.waiting = new Map();
    this.round = null;
    for (let from = 0; from < asked.length; from += MAX_TITLES) {
      const part = asked.slice(from, from + MAX_TITLES);
      // Without an answer they read as not available, until the page is opened again.
      const found = await this.tryLoad(part).catch(() => []);
      for (const target of part) this.known.set(keyOf(target), undefined);
      for (const it of found) {
        this.known.set(keyOf(it), it.title);
        if (it.status) this.statuses.set(keyOf(it), it.status);
        if (it.place) this.places.set(keyOf(it), it.place);
        if (it.href) this.hrefs.set(keyOf(it), it.href);
        if (it.symbol) this.symbols.set(keyOf(it), it.symbol);
        if (it.content) this.contents.set(keyOf(it), it.content);
      }
    }
  }
}
