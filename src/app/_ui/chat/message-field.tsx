import { useMemo, type RefObject } from "react";
import { COMMENT_MAX_LENGTH } from "@/lib/tasks/rules";
import { MentionTextarea, type SearchPeople } from "../editor/mention-field";
import type { useMessageText } from "./message-text";
import type { WorkspaceChat } from "./workspace-chat";

/** With a finger there is no other key for a new line. */
export const isTouch = () => window.matchMedia("(pointer: coarse)").matches;
const SUGGESTIONS = 8;
const loose = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Asks for the members with the first "@", and from then on looks among them. */
function searchMembers(chat: WorkspaceChat, channelId: string): SearchPeople {
  let members: ReturnType<WorkspaceChat["members"]> | null = null;
  return async (name) => {
    members ??= chat.members(channelId);
    const all = await members.catch(() => {
      // Another try with the next letter.
      members = null;
      return [];
    });
    const wanted = loose(name.trim());
    return all
      .filter((person) => loose(person.name).includes(wanted))
      .slice(0, SUGGESTIONS);
  };
}

/** The text of a message. Enter sends it, with Shift it is a new line. */
export function MessageField({
  label,
  placeholder,
  written,
  chat,
  channelId,
  ref,
  onSend,
  onEscape,
}: {
  label: string;
  placeholder?: string;
  written: ReturnType<typeof useMessageText>;
  chat: WorkspaceChat;
  channelId: string;
  ref: RefObject<HTMLTextAreaElement | null>;
  onSend: () => void;
  onEscape?: () => void;
}) {
  const search = useMemo(
    () => searchMembers(chat, channelId),
    [chat, channelId],
  );
  return (
    // The people to mention stand above the text, which is at the lower edge of the window.
    <div className="flex min-w-0 flex-1 flex-col-reverse gap-1">
      <MentionTextarea
        ref={ref}
        rows={1}
        aria-label={label}
        placeholder={placeholder}
        maxLength={COMMENT_MAX_LENGTH}
        isGrowing
        value={written.text}
        onText={written.write}
        search={search}
        writeMention={written.mention}
        onKeyDown={(event) => {
          // Safari ends the input method before it tells of the key, by its code alone.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && onEscape) {
            event.preventDefault();
            event.stopPropagation();
            onEscape();
          }
          if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
          if (isTouch()) return;
          event.preventDefault();
          onSend();
        }}
        className="placeholder:text-muted field-sizing-content max-h-[11.25rem] w-full resize-none bg-transparent px-1.5 py-[0.4375rem] leading-[1.3125rem] outline-none"
      />
    </div>
  );
}

/** The frame of a field for messages. It shows the focus of the text in it. */
export const fieldBox =
  "border-control bg-bg rounded-box has-[textarea:focus]:border-accent has-[textarea:focus]:ring-accent flex items-end gap-0.5 border p-[0.3125rem] has-[textarea:focus]:ring-1";
