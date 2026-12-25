import { useSyncExternalStore } from "react";
import type { Patch } from "@/lib/boards/format/element";
import {
  openBoardSession,
  type BoardSession,
  type BoardState,
} from "./board-session";

const CLOSED: BoardState = {
  document: null,
  presence: null,
  canEdit: false,
  save: "confirmed",
  isOffline: false,
  end: null,
  loss: null,
};

/** The board is open as long as somebody listens. */
export function sessionStore(options: Parameters<typeof openBoardSession>[0]) {
  let session: BoardSession | null = null;
  return {
    getState: () => session?.getState() ?? CLOSED,
    subscribe(listener: () => void) {
      const opened = openBoardSession(options);
      session = opened;
      opened.subscribe(listener);
      return () => {
        session = null;
        opened.release();
      };
    },
    edit: (patches: readonly Patch[]) => session?.edit(patches),
    onCollect: (listener: () => void) =>
      session?.onCollect(listener) ?? (() => {}),
    retry: () => session?.retry(),
    dismissLoss: () => session?.dismissLoss(),
    forget: () => session?.forget(),
  };
}

export type OpenBoard = BoardState & {
  /** Stays the same one while the board does. */
  store: ReturnType<typeof sessionStore>;
};

export function useOpenBoard(store: OpenBoard["store"]): OpenBoard {
  const state = useSyncExternalStore(
    store.subscribe,
    store.getState,
    () => CLOSED,
  );
  return { ...state, store };
}
