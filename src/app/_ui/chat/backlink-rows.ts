import { chatMessagePath, chatThreadPath } from "@/lib/auth/routes";
import type { ChatBacklink, ChatBacklinkCursor } from "@/lib/chat";
import { isConversationKind } from "@/lib/chat/rules";
import { actorLabel } from "../actor";
import { momentOf, dayOf } from "./message-rows";
import { previewText } from "./message-text";

export const CHAT_BACKLINKS_PER_PAGE = 5;
/** More of a message is never seen in a list. */
const TEXT_LENGTH = 300;

/** A message that names something, as the lists of a task and a page show it. */
export type ChatBacklinkRow = {
  id: string;
  href: string;
  channel: { name: string; isPrivate: boolean };
  person: string;
  at: string;
  /** Day and time in words. */
  moment: string;
  text: string;
};
export type ChatBacklinkRows = {
  items: ChatBacklinkRow[];
  next: string | null;
};

export function toBacklinkRows(
  workspaceId: string,
  page: { items: ChatBacklink[]; next: ChatBacklinkCursor | null },
  origin: string,
): ChatBacklinkRows {
  const today = dayOf(new Date());
  return {
    items: page.items.map(({ id, channel, message }) => ({
      id,
      href: message.threadId
        ? chatThreadPath(workspaceId, channel.id, message.threadId, id)
        : chatMessagePath(workspaceId, channel.id, id),
      channel: {
        name: channel.name,
        isPrivate:
          channel.kind === "private" || isConversationKind(channel.kind),
      },
      person: actorLabel(message.author),
      at: message.createdAt,
      moment: momentOf(message.createdAt, today),
      text: previewText(message.body ?? "", origin).slice(0, TEXT_LENGTH),
    })),
    next: page.next && `${page.next.key}:${page.next.id}`,
  };
}
