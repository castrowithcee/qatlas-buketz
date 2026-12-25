import type { TargetHit } from "@/lib/links/targets";
import type { LiveBase } from "../../bases/live-bases";
import { ShownBoards } from "../boards/shown";

/** The bases or apps that the text shows, and among them those that stand in it, with all or a part of what they show. */
export class LiveBlocks<
  T extends { element: HTMLElement } = LiveBase,
> extends ShownBoards {
  private readonly blocks = new Map<HTMLElement, T>();
  private shown: T[] = [];
  private readonly listeners = new Set<() => void>();

  readonly read = () => this.shown;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Null: nothing stands in that element any more. */
  set(element: HTMLElement, block: Omit<T, "element"> | null) {
    const now = this.blocks.get(element) as Record<string, unknown> | undefined;
    const isSame = block
      ? now !== undefined &&
        // What changes the block does the same every time, but is made anew.
        Object.entries(block).every(
          ([key, value]) =>
            typeof value === "function" ||
            JSON.stringify(now[key]) === JSON.stringify(value),
        )
      : !now;
    if (isSame) return;
    if (block) this.blocks.set(element, { ...block, element } as T);
    else this.blocks.delete(element);
    this.shown = [...this.blocks.values()];
    for (const listener of this.listeners) listener();
  }
}

/** What an editor needs to show bases and to offer them. Stays the same one. */
export type BaseSource = {
  pageId: string;
  blocks: LiveBlocks;
  /** Those that the author sees, without a text what changed last. Null when the page is not seen any more. */
  /** Whether the author may make one for the page. */
  canCreate: boolean;
  find: (text: string) => Promise<TargetHit<"base">[] | null>;
};
