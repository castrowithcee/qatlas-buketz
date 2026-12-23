import type { Target } from "@/lib/pages/collab";
import { keyOf } from "@/lib/pages/collab/targets";
import type { TitleKind } from "@/lib/pages/format/write-inline";

export type LoadTitles = (
  targets: Target[],
) => Promise<(Target & { title: string })[]>;

const WAIT_MS = 50;
/** As many as one request may ask for. */
export const MAX_TITLES = 500;

/** Titles of the objects a page points to, as far as the reader may see them. Each is asked for once. */
export class PageTitles {
  /** Undefined: not available. */
  private readonly known = new Map<string, string | undefined>();
  private waiting = new Map<string, Target>();
  private round: Promise<void> | null = null;

  constructor(private readonly load: LoadTitles) {}

  readonly title = (kind: TitleKind, id: string) =>
    this.known.get(keyOf({ kind, id }));

  /** Resolves when all of them are known. Null when they are already. */
  find(targets: Target[]): Promise<void> | null {
    const missing = targets.filter((it) => !this.known.has(keyOf(it)));
    if (missing.length === 0) return null;
    for (const target of missing) this.waiting.set(keyOf(target), target);
    this.round ??= this.ask();
    return this.round;
  }

  private async ask() {
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    const asked = [...this.waiting.values()];
    this.waiting = new Map();
    this.round = null;
    for (let from = 0; from < asked.length; from += MAX_TITLES) {
      const part = asked.slice(from, from + MAX_TITLES);
      // Without an answer they read as not available, until the page is opened again.
      const found = await this.load(part).catch(() => []);
      for (const target of part) this.known.set(keyOf(target), undefined);
      for (const it of found) this.known.set(keyOf(it), it.title);
    }
  }
}
