/** The stored previews of the foreign addresses an editor shows. */

import type { CardResult, LinkPreviewCard } from "@/lib/link-previews";

export type PreviewSource = {
  load: (addresses: string[]) => Promise<LinkPreviewCard[]>;
  request: (address: string, reload: boolean) => Promise<CardResult>;
};

/** Between the reads while a page is being fetched. After the last one it is left as it is. */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
/** As many as one request may ask for. */
const MAX_ADDRESSES = 500;

export class LinkPreviews {
  private readonly cards = new Map<string, LinkPreviewCard>();
  private readonly watched = new Map<string, Set<() => void>>();
  private readonly asked = new Set<string>();
  private readonly waiting = new Set<string>();
  private round: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private step = 0;

  constructor(private readonly source: PreviewSource) {}

  readonly card = (href: string) => this.cards.get(href);

  /** `listener` hears of every new state of the preview. Returns how to stop. */
  watch(href: string, listener: () => void): () => void {
    const listeners = this.watched.get(href) ?? new Set();
    this.watched.set(href, listeners.add(listener));
    if (!this.asked.has(href)) void this.ask([href]);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.watched.delete(href);
    };
  }

  /** Fetches the page if there is no preview yet, with `reload` anew. */
  async request(href: string, reload = false): Promise<CardResult["status"]> {
    const result = await this.source
      .request(href, reload)
      .catch((): CardResult => ({ status: "not_found" }));
    if (result.status === "ok") {
      this.step = 0;
      this.take([result.card]);
    }
    return result.status;
  }

  private take(cards: LinkPreviewCard[]) {
    for (const card of cards) {
      this.cards.set(card.href, card);
      this.watched.get(card.href)?.forEach((it) => it());
    }
    this.poll();
  }

  private poll() {
    if (this.timer !== undefined || this.step >= WAITS_MS.length) return;
    const busy = [...this.watched.keys()].filter((href) => {
      const card = this.cards.get(href);
      return card?.status === "loading" || card?.reloading;
    });
    if (busy.length === 0) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.step++;
      void this.ask(busy);
    }, WAITS_MS[this.step]);
  }

  private ask(addresses: string[]): Promise<void> {
    for (const href of addresses) {
      this.asked.add(href);
      this.waiting.add(href);
    }
    this.round ??= this.answer();
    return this.round;
  }

  private async answer() {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const asked = [...this.waiting];
    this.waiting.clear();
    this.round = null;
    for (let from = 0; from < asked.length; from += MAX_ADDRESSES) {
      // Without an answer the address stands there.
      this.take(
        await this.source
          .load(asked.slice(from, from + MAX_ADDRESSES))
          .catch(() => []),
      );
    }
  }
}
