import { useMemo } from "react";
import { authClient } from "@/lib/auth/client";
import { sessionStore, useOpenBoard, type OpenBoard } from "./open-board";

async function whoAmI(): Promise<string | null> {
  const { data, error } = await authClient.getSession();
  if (error) throw new Error("No answer");
  return data?.user.id ?? null;
}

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
    () => sessionStore({ boardId, member: { accountId, placeId, whoAmI } }),
    [accountId, boardId, placeId],
  );
  return useOpenBoard(store);
}
