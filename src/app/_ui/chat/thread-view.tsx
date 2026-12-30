import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "../button";
import type { Connection } from "../follow-changes";
import type { ChatChannel, ChatMessage } from "./api";
import {
  ConversationView,
  useConversation,
  UUID,
  type ChatAccount,
} from "./conversation-view";
import { NO_THREADS } from "./thread-list";
import type { WorkspaceChat } from "./workspace-chat";

/** Below that there is no room for a channel and a thread side by side. The `xl:` of the styles. */
export const NO_ROOM_BESIDE = "(width < 80rem)";

/**
 * A message with its replies, beside its channel or over it. Give it the id of the message as its
 * key. On a phone its name and the way back are in the head of the page.
 */
export function ThreadView({
  chat,
  workspaceId,
  account,
  channel,
  threadId,
  root,
  replyId,
  jumps,
  connection,
  takesFocus,
  onClose,
}: {
  chat: WorkspaceChat;
  workspaceId: string;
  account: ChatAccount;
  channel: ChatChannel;
  threadId: string;
  /** The message, when the channel holds it. */
  root: ChatMessage | null;
  /** The reply to begin with. */
  replyId: string | null;
  /** See ConversationView. */
  jumps: number;
  connection: Connection;
  /** It was opened by somebody who is here, not by its address. */
  takesFocus: boolean;
  onClose: () => void;
}) {
  const messageId = replyId !== null && UUID.test(replyId) ? replyId : null;
  const { conversation, state } = useConversation(chat, channel.id, () =>
    chat.openThread(channel, threadId, { messageId, root }),
  );
  const { byId } = useSyncExternalStore(
    chat.threads.subscribe,
    chat.threads.snapshot,
    () => NO_THREADS,
  );
  const area = useRef<HTMLElement>(null);
  useEffect(() => {
    // The field takes it from here where there is one.
    if (takesFocus) area.current!.focus({ preventScroll: true });
  }, [takesFocus]);
  return (
    <aside
      ref={area}
      aria-label="Thread"
      tabIndex={-1}
      onKeyDown={(event) => {
        // While the input method composes, Escape belongs to it.
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        if (event.defaultPrevented || event.keyCode === 229) return;
        event.preventDefault();
        onClose();
      }}
      className="bg-bg border-line flex min-h-0 min-w-0 flex-col outline-none max-xl:absolute max-xl:inset-0 xl:w-[22.5rem] xl:shrink-0 xl:border-l"
    >
      <header className="flex items-center gap-2 pt-1.5 pr-2.5 pl-4 max-md:hidden md:pl-[1.375rem]">
        <h2 className="font-semibold">Thread</h2>
        <Button
          look="quiet"
          icon="close"
          label="Thread schließen"
          className="ml-auto"
          onClick={onClose}
        />
      </header>
      {state.status === "gone" ? (
        <p role="status" className="p-4 md:px-[1.375rem]">
          Diesen Thread gibt es hier nicht.
        </p>
      ) : (
        conversation && (
          <ConversationView
            chat={chat}
            workspaceId={workspaceId}
            account={account}
            channel={channel}
            threadId={threadId}
            conversation={conversation}
            state={state}
            messageId={replyId}
            jumps={jumps}
            unread={byId.get(threadId) ?? 0}
            connection={connection}
            takesFocus={takesFocus}
          />
        )
      )}
    </aside>
  );
}
