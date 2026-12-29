import { useRef } from "react";
import { Button } from "../button";
import { PHONE } from "../touch";
import { useMedia } from "../use-media";
import type { ChatChannel } from "./api";
import { fieldBox, MessageField } from "./message-field";
import { useMessageText } from "./message-text";
import type { WorkspaceChat } from "./workspace-chat";

/** Where a new message is written. Render it in the browser only, as it begins with the draft. */
export function Composer({
  chat,
  channel: { id, name },
  onSend,
}: {
  chat: WorkspaceChat;
  channel: ChatChannel;
  onSend: (body: string) => void;
}) {
  const written = useMessageText(chat.draft(id));
  const field = useRef<HTMLTextAreaElement>(null);
  const isPhone = useMedia(PHONE);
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
        label={`Nachricht an ${name}`}
        placeholder={isPhone ? "Nachricht" : `Nachricht an #${name}`}
        written={written}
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
