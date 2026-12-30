import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CHAT_FILES_MAX } from "@/lib/chat/rules";
import { Button } from "../button";
import { pastedFiles } from "../editor/files/incoming";
import { ObjectDrop } from "../files/object-drop";
import { Notice } from "../form";
import { PHONE } from "../touch";
import { useUploads } from "../uploads/uploads";
import { useMedia } from "../use-media";
import { AsleepLine } from "./agent-notes";
import type { ChatChannel } from "./api";
import { useMaxFileBytes } from "./chat-frame";
import {
  fieldBox,
  isTouch,
  MessageField,
  type AttachWay,
} from "./message-field";
import { useAddressTitle } from "./message-links";
import { agentMentionsIn } from "./message-text";
import { PendingFileList } from "./pending-file-list";
import { stateOf, type PendingFile } from "./pending-files";
import { useMessageText } from "./use-message-text";
import type { WorkspaceChat } from "./workspace-chat";

const NO_FILES: PendingFile[] = [];

/** What a screen reader hears of the uploads, besides those that failed. */
function progressText(running: number, uploaded: number): string {
  if (running > 0) {
    return running === 1
      ? "1 Datei wird hochgeladen"
      : `${running} Dateien werden hochgeladen`;
  }
  if (uploaded === 0) return "";
  return uploaded === 1 ? "1 Datei angehängt" : `${uploaded} Dateien angehängt`;
}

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
  onSend: (body: string, files: PendingFile[]) => void;
}) {
  const written = useMessageText(
    chat.draft(id, null, threadId),
    useAddressTitle(chat.links, workspaceId),
  );
  const pending = chat.files(id, threadId);
  const files = useSyncExternalStore(
    pending.subscribe,
    pending.snapshot,
    () => NO_FILES,
  );
  const uploads = useUploads(pending.scope);
  const states = files.map((file) => stateOf(file, uploads));
  const countOf = (status: (typeof states)[number]["status"]) =>
    states.filter((state) => state.status === status).length;
  const maxBytes = useMaxFileBytes();
  const [problem, setProblem] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const inputs = useRef(new Map<AttachWay, HTMLInputElement>());
  const isPhone = useMedia(PHONE);
  const mentioned = agentMentionsIn(written.markdown());
  const hasMentioned = mentioned.length > 0;
  // A draft from before may name agents that nothing has told of yet.
  useEffect(() => {
    if (hasMentioned) void chat.api.mentionableAgents(id, "").catch(() => {});
  }, [chat, id, hasMentioned]);
  useEffect(() => {
    if (takesFocus && !isTouch()) field.current!.focus({ preventScroll: true });
  }, [takesFocus]);

  /** With a finger that would open the keyboard. Where it is open, the field has the focus already. */
  const toField = () => {
    if (!isTouch()) field.current!.focus();
  };
  function attach(chosen: Iterable<File>) {
    const left = pending.add(chosen, maxBytes);
    setProblem(
      left === 0
        ? null
        : `Eine Nachricht nimmt höchstens ${CHAT_FILES_MAX} Dateien. ${left === 1 ? "1 Datei wurde" : `${left} Dateien wurden`} nicht angehängt.`,
    );
    toField();
  }
  function send() {
    const body = written.markdown();
    if (!body.trim() && files.length === 0) return;
    const failed = files[states.findIndex(({ status }) => status === "failed")];
    if (failed) {
      return setProblem(
        `Noch nicht gesendet: „${failed.name}“ ist nicht hochgeladen. Lade die Datei noch einmal hoch oder entferne sie.`,
      );
    }
    setProblem(null);
    onSend(body.trim() && body, pending.take());
    written.write("");
    toField();
  }
  const input = (way: AttachWay) => (
    <input
      ref={(element) => {
        if (element) inputs.current.set(way, element);
      }}
      type="file"
      hidden
      multiple={way !== "camera"}
      accept={
        way === "file"
          ? undefined
          : way === "photos"
            ? "image/*,video/*"
            : "image/*"
      }
      capture={way === "camera" ? "environment" : undefined}
      aria-label={
        way === "file"
          ? "Dateien zum Anhängen"
          : way === "photos"
            ? "Fotos zum Anhängen"
            : "Foto von der Kamera"
      }
      onChange={(event) => {
        attach(event.target.files ?? []);
        // The same file can be chosen again.
        event.target.value = "";
      }}
    />
  );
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
      onPaste={(event) => {
        const pasted = pastedFiles(event.clipboardData);
        if (!pasted) return;
        event.preventDefault();
        attach(pasted);
      }}
      className={`${fieldBox} mx-3 mb-3 md:mx-[1.375rem] md:mb-[1.125rem]`}
    >
      <ObjectDrop
        name={threadId ? "Antwort" : name}
        within="section"
        onFiles={attach}
      />
      {input("file")}
      {input("photos")}
      {input("camera")}
      {problem && (
        <div className="basis-full">
          <Notice tone="error">{problem}</Notice>
        </div>
      )}
      {files.length > 0 && (
        <div className="max-h-[min(13.5rem,30dvh)] basis-full overflow-y-auto overscroll-contain pb-1">
          <PendingFileList
            label="Angehängt"
            scope={pending.scope}
            files={files}
            onRetry={(file) => {
              pending.retry(file);
              setProblem(null);
            }}
            onRemove={(file) => () => {
              pending.remove(file);
              setProblem(null);
              toField();
            }}
          />
        </div>
      )}
      <p role="status" className="sr-only">
        {progressText(countOf("running"), countOf("uploaded"))}
      </p>
      <AsleepLine agents={mentioned} running={chat.running} />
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
        onAttach={(way) => inputs.current.get(way)!.click()}
      />
      <Button
        type="submit"
        look="primary"
        icon="send"
        label="Senden"
        data-tip={undefined}
        disabled={!written.text.trim() && files.length === 0}
      />
    </form>
  );
}
