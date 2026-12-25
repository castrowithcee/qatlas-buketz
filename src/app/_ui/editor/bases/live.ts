import type { TargetHit } from "@/lib/links/targets";
import type { LiveBase } from "../../bases/live-bases";
import { ShownBoards } from "../boards/shown";

/** The bases that the text shows, and among them those that stand in it, with their entries or a part of them. */
export class LiveBlocks extends ShownBoards {
  private readonly blocks = new Map<HTMLElement, LiveBase>();
  private shown: LiveBase[] = [];
  private readonly listeners = new Set<() => void>();

  readonly read = () => this.shown;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Null: nothing stands in that element any more. */
  set(element: HTMLElement, block: Omit<LiveBase, "element"> | null) {
    const now = this.blocks.get(element);
    const isSame = block
      ? now?.baseId === block.baseId &&
        now.viewId === block.viewId &&
        JSON.stringify(now.part) === JSON.stringify(block.part) &&
        now.name === block.name
      : !now;
    if (isSame) return;
    if (block) this.blocks.set(element, { ...block, element });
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
