/** What the app needs of a drawing surface, without a word of the package behind it. Only its adapter knows that one. */

import type { BoardElement, Patch } from "@/lib/boards/format/element";
import type { BoardLook } from "@/lib/boards/format/look";

export type BoardPoint = { x: number; y: number };

/** Somebody else on the board, or an agent that has just changed something on it. */
export type BoardFigure = {
  key: string;
  kind: "account" | "agent" | "guest";
  /** As it is written beside the pointer. That of a guest says that it is one. */
  name: string;
  /** Name of a text colour of pages (`--ink-*`). */
  color: string;
  /** In the coordinates of the board. An agent has none and stands at what it has changed. */
  pointer: BoardPoint | null;
  /** IDs of elements. */
  selection: string[];
};

export interface BoardEditor {
  /** Called when something may have been changed here. Often, so the caller collects. */
  onEdit(listener: () => void): () => void;
  /** What was changed here since the last call, and by nobody else. Copies. */
  takeEdits(): Patch[];
  /**
   * Shows how these elements are now, undefined for one that is gone. It does not become a step that can be undone
   * here. What is being drawn, written or moved stays as it is until `onFree`.
   */
  show(elements: ReadonlyMap<string, BoardElement | undefined>): void;
  /** The same for the whole board: what is not among them is gone. */
  showAll(elements: readonly BoardElement[]): void;
  /** Called with the elements that could not be shown, once they can. */
  onFree(listener: (ids: Iterable<string>) => void): () => void;
  /** Moves the view so that all of the board is seen. */
  fit(): void;
  /** Whether Escape would end something here, such as a selection or a text being written. */
  needsEscape(): boolean;

  showLook(look: BoardLook): void;
  /** Called when the background or the grid was changed here. */
  onLook(listener: (change: Partial<BoardLook>) => void): () => void;

  showFigures(figures: readonly BoardFigure[]): void;
  /** Called with the own pointer, null outside of the board, and the own selection. As often as they move. */
  onMove(
    listener: (pointer: BoardPoint | null, selection: string[]) => void,
  ): () => void;
}

/** The images of a board are files of the storage. An element only names one. */
export type BoardImages = {
  /** Where to load it from, null when it cannot be shown. */
  resolve: (fileId: string) => Promise<string | null>;
  /** The same for one that is pasted and may not be of this board, without waiting for it. */
  resolveNow?: (fileId: string) => Promise<string | null>;
  /**
   * Stores a pasted or dropped one and gives the ID of its file. Fails with a message for the person. Left out, no
   * image can be added.
   */
  store?: (file: File) => Promise<string>;
};

/** The properties of the component that draws. */
export type BoardSurfaceProps = {
  /** Gives the editor once it can be used, and again another one after the component was made anew. */
  onReady: (editor: BoardEditor) => void;
  isWritable: boolean;
  /** Whether the surface takes the focus when it appears. */
  autoFocus?: boolean;
  colorScheme: "light" | "dark";
  /** Stays the same one. */
  images: BoardImages;
  /**
   * Whether an address is not for this person. The surface shows an element without it, and nothing done here changes
   * what the board holds. Stays the same one.
   */
  hidesLink?: (link: string) => boolean;
  /** False where background and grid are only for others to change. */
  canSetLook?: boolean;
  /** Follows a link of an element. Only called with an address that a board may hold. */
  onOpenLink: (url: string) => void;
  /** Says why something was not taken. */
  onNotice: (message: string) => void;
};
