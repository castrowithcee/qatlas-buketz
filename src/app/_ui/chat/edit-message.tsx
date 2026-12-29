import { useEffect, useRef, useState } from "react";
import { Button } from "../button";
import { Notice } from "../form";
import { OwnTexts } from "../own-text";
import type { ChatMessage } from "./api";
import { problemText } from "./chat-text";
import type { Conversation } from "./conversation";
import { fieldBox, MessageField } from "./message-field";
import { useAddressTitle } from "./message-links";
import { toShown } from "./message-text";
import { useMessageText } from "./use-message-text";
import type { WorkspaceChat } from "./workspace-chat";

/**
 * Changes a message where it stands. What was entered stays until it is stored or given up, also
 * when the message was changed or deleted meanwhile.
 */
export function EditMessage({
  workspaceId,
  chat,
  channelId,
  message,
  onChange,
  onEnd,
}: {
  workspaceId: string;
  chat: WorkspaceChat;
  channelId: string;
  message: ChatMessage;
  onChange: Conversation["change"];
  onEnd: () => void;
}) {
  const draft = chat.draft(channelId, message.id);
  /** As it was when it was begun. */
  const [first] = useState(message);
  /** What somebody else, or another device, made of it meanwhile. */
  const [conflict, setConflict] = useState<ChatMessage | null>(null);
  const written = useMessageText(
    draft,
    useAddressTitle(chat.links, workspaceId),
    first.body ?? "",
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const canSave = Boolean(written.text.trim()) || message.files.length > 0;
  useEffect(() => {
    const text = field.current;
    if (!text) return;
    text.focus({ preventScroll: true });
    text.setSelectionRange(text.value.length, text.value.length);
    text.scrollIntoView({ block: "nearest" });
  }, []);

  function end() {
    draft.write("");
    onEnd();
  }
  async function save() {
    const body = written.markdown();
    if (isBusy || !canSave) return;
    if (!conflict && !written.isChanged()) return end();
    setBusy(true);
    setProblem(null);
    const result = await onChange(conflict ?? first, body);
    setBusy(false);
    if (result.status === "done") return end();
    if (result.status === "refused") {
      return setProblem(
        `Nicht gespeichert. ${problemText(result.error)} Dein Text bleibt hier stehen.`,
      );
    }
    setConflict(result.current);
  }

  if (message.body === null) {
    return (
      <div className="flex w-full flex-col items-start gap-2 py-1">
        <Notice tone="error">
          Die Nachricht wurde inzwischen gelöscht. Dein Text ist nicht
          gespeichert.
        </Notice>
        <div className="w-full">
          <OwnTexts texts={[{ label: "Dein Text", text: written.linked }]} />
        </div>
        <Button onClick={end}>Verwerfen</Button>
      </div>
    );
  }
  return (
    <form
      className="flex w-full flex-col gap-2 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {conflict && conflict.body !== null && (
        <div className="flex flex-col gap-1">
          <Notice tone="error">
            Die Nachricht wurde inzwischen geändert. Speichern ersetzt diese
            Fassung:
          </Notice>
          <p className="border-line rounded-box border p-2 text-sm wrap-anywhere whitespace-pre-wrap">
            {toShown(conflict.body).text || "Ohne Text"}
          </p>
        </div>
      )}
      <div className={fieldBox}>
        <MessageField
          ref={field}
          label="Nachricht bearbeiten"
          written={written}
          workspaceId={workspaceId}
          chat={chat}
          channelId={channelId}
          onSend={() => void save()}
          onEscape={end}
        />
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" look="primary" disabled={isBusy || !canSave}>
          Speichern
        </Button>
        <Button onClick={end}>Abbrechen</Button>
      </div>
    </form>
  );
}
