import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { chatOf } from "./workspace-chat";

/**
 * How many messages are unread in the chat of the workspace. It follows them over the stream that
 * the tab has anyway, and with that keeps the chat up to date for everything else that shows it.
 */
export function useUnreadMessages(
  workspaceId: string | undefined,
  accountId: string,
  pathname: string,
): number {
  const end = useRef(() => {});
  useEffect(() => {
    if (!workspaceId) return;
    end.current = chatOf(workspaceId, accountId).start();
    return () => end.current();
  }, [workspaceId, accountId]);
  useEffect(() => {
    if (!workspaceId) return;
    const chat = chatOf(workspaceId, accountId);
    if (chat.channels.snapshot().connection !== "signed_out") return;
    // A page that opens shows that the account is signed in again.
    end.current();
    end.current = chat.start();
  }, [workspaceId, accountId, pathname]);
  return useSyncExternalStore(
    useCallback(
      (listener) =>
        workspaceId
          ? chatOf(workspaceId, accountId).channels.subscribe(listener)
          : () => {},
      [workspaceId, accountId],
    ),
    () =>
      workspaceId
        ? chatOf(workspaceId, accountId).channels.snapshot().unread
        : 0,
    () => 0,
  );
}
