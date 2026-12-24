import { useMemo, useSyncExternalStore } from "react";
import { authClient } from "@/lib/auth/client";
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

async function whoAmI(): Promise<string | null> {
  const { data, error } = await authClient.getSession();
  if (error) throw new Error("No answer");
  return data?.user.id ?? null;
}

/** The board is open as long as somebody listens. */
function sessionStore(options: Parameters<typeof openBoardSession>[0]) {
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
  };
}

export type OpenBoard = BoardState & {
  /** Stays the same one while the board does. */
  store: ReturnType<typeof sessionStore>;
};

/** Opens a board for as long as the component is there. For its head and for BoardCanvas. */
export function useBoard({
  accountId,
  boardId,
  placeId,
}: {
  accountId: string;
  boardId: string;
  placeId: string;
}): OpenBoard {
  const store = useMemo(
    () => sessionStore({ accountId, boardId, placeId, whoAmI }),
    [accountId, boardId, placeId],
  );
  const state = useSyncExternalStore(
    store.subscribe,
    store.getState,
    () => CLOSED,
  );
  return { ...state, store };
}
