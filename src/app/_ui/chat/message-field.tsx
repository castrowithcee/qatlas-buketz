import { useContext, useMemo, type RefObject } from "react";
import { COMMENT_MAX_LENGTH } from "@/lib/tasks/rules";
import { MentionTextarea, type SearchPeople } from "../editor/mention-field";
import { PeopleContext } from "../people-search";
import type { useMessageText } from "./message-text";
import type { WorkspaceChat } from "./workspace-chat";

/** With a finger there is no other key for a new line. */
export const isTouch = () => window.matchMedia("(pointer: coarse)").matches;

/** The members of the channel, the best match first. */
function useMemberSearch(workspaceId: string, channelId: string) {
  const find = useContext(PeopleContext)?.find;
  return useMemo<SearchPeople | undefined>(
    () =>
      find &&
      (async (text, recent) => {
        const scope = { kind: "chat_member" as const, workspaceId, channelId };
        const { items } = await find(scope, { text, recent });
        return items.map(({ id, name, groups }) => ({
          ...{ id, name },
          detail: groups.map((group) => group.name).join(", "),
        }));
      }),
    [find, workspaceId, channelId],
  );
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
  const search = useMemberSearch(chat.workspaceId, channelId);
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
