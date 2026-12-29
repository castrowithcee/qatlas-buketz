import { useEffect, useRef } from "react";
import { Button } from "../button";
import { PHONE } from "../touch";
import { useMedia } from "../use-media";
import type { ChatChannel } from "./api";
import { fieldBox, isTouch, MessageField } from "./message-field";
import { useAddressTitle } from "./message-links";
import { useMessageText } from "./use-message-text";
import type { WorkspaceChat } from "./workspace-chat";

/** Where a new message is written. Render it in the browser only, as it begins with the draft. */
export function Composer({
  workspaceId,
  chat,
  channel: { id, name, person, agent },
  threadId,
  takesFocus,
  onSend,
}: {
  workspaceId: string;
  chat: WorkspaceChat;
  channel: ChatChannel;
  /** With one it is a reply. */
  threadId: string | null;
  /** From the start. With a finger that would open the keyboard. */
  takesFocus: boolean;
  onSend: (body: string) => void;
}) {
  const written = useMessageText(
    chat.draft(id, null, threadId),
    useAddressTitle(chat.links, workspaceId),
  );
  const field = useRef<HTMLTextAreaElement>(null);
  const isPhone = useMedia(PHONE);
  useEffect(() => {
    if (takesFocus && !isTouch()) field.current!.focus({ preventScroll: true });
  }, [takesFocus]);
  function send() {
    const body = written.markdown();
    if (!body.trim()) return;
    onSend(body);
    written.write("");
    field.current!.focus();
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      // A tap on the button must not close the keyboard.
      onMouseDown={(event) => {
        if ((event.target as Element).closest("button")) event.preventDefault();
      }}
      className={`${fieldBox} mx-3 mb-3 md:mx-[1.375rem] md:mb-[1.125rem]`}
    >
      <MessageField
        ref={field}
        label={threadId ? "Antworten" : `Nachricht an ${name}`}
        placeholder={
          threadId
            ? "Antworten"
            : isPhone
              ? "Nachricht"
              : `Nachricht an ${(person ?? agent) ? "" : "#"}${name}`
        }
        written={written}
        workspaceId={workspaceId}
        chat={chat}
        channelId={id}
        onSend={send}
      />
      <Button
        type="submit"
        look="primary"
        icon="send"
        label="Senden"
        title={undefined}
        disabled={!written.text.trim()}
      />
    </form>
  );
}
