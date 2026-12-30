import {
  listChatMessagesForExport,
  listChatRepliesForExport,
  listChatsForExport,
  type ChatReplyCursor,
  type ExportedChat,
  type ExportedChatMessage,
} from "@/lib/chat";
import type { FileVersion } from "./archive";
import { chatMarkdown, type ReadMessage } from "./chat-markdown";
import { allPages, blocks, entriesByOwner, StreamedList } from "./json";
import { safeBaseName, uniqueNames } from "./names";
import type { ExportContext } from "./workspace-lists";
import type { ZipEntry } from "./zip";

/** Their texts can be long. */
const PAGE = 100;

type ChatContext = Pick<
  ExportContext,
  "actor" | "workspaceId" | "scope" | "onFile" | "enterChats" | "onChat"
>;
/** The one of the document that an archive has as Markdown as well, at the path. */
export type ListedChat = { chat: ExportedChat; path: string };

/** Learns of the chats of a document and gives each its path. */
export function collectChats() {
  const chats: ListedChat[] = [];
  const nameOf = uniqueNames();
  return {
    chats,
    onChat: (chat: ExportedChat) => {
      const path = `chat/${nameOf(safeBaseName(chat.name, "Chat"), ".md")}`;
      chats.push({ chat, path });
      return path;
    },
  };
}

/** The messages of a chat with their replies, each list read to its end before the next one. */
async function* messagesOf(
  { actor, scope, onFile }: Pick<ChatContext, "actor" | "scope" | "onFile">,
  chatId: string,
): AsyncGenerator<ReadMessage> {
  const note = (message: ExportedChatMessage) => {
    for (const { id, inChat } of message.files) {
      // It never gets a second version, and the files of a place are in a list of their own.
      if (inChat) onFile?.({ id, version: 1 } satisfies FileVersion);
    }
    return message;
  };
  const noted = async function* (messages: AsyncIterable<ExportedChatMessage>) {
    for await (const message of messages) yield note(message);
  };
  for await (const page of allPages(async (after: number | null) => {
    const { items, next } = await listChatMessagesForExport(
      actor,
      chatId,
      { limit: PAGE, after },
      scope,
    );
    return { items: [items], next };
  })) {
    const replies = entriesByOwner(
      allPages((after: ChatReplyCursor | null) =>
        listChatRepliesForExport(
          actor,
          page.flatMap(({ message, hasReplies }) =>
            hasReplies ? message.id : [],
          ),
          { limit: PAGE, after },
          scope,
        ),
      ),
    );
    for (const { message } of page) {
      yield { message: note(message), replies: noted(replies(message.id)) };
    }
  }
}

const asJson = ({ files, ...message }: ExportedChatMessage) => ({
  ...message,
  files: files.map(({ id, name, contentType, size, scanStatus }) => ({
    ...{ id, name, contentType, size, scanStatus },
  })),
});

async function* replyList(replies: AsyncIterable<ExportedChatMessage>) {
  for await (const reply of replies) yield asJson(reply);
}
async function* messageList(context: ChatContext, chatId: string) {
  for await (const { message, replies } of messagesOf(context, chatId)) {
    yield { ...asJson(message), replies: new StreamedList(replyList(replies)) };
  }
}

/** The chats of the document with everything that was written in them. */
export async function* chatList(context: ChatContext) {
  const { actor, workspaceId, scope, enterChats, onChat } = context;
  for (const chat of await listChatsForExport(actor, workspaceId, scope)) {
    await enterChats([chat.id]);
    const { person, agent, ...channel } = chat;
    const path = onChat?.(chat);
    yield {
      ...(scope === "own" ? { id: chat.id, person, agent } : channel),
      ...(path !== undefined && { path }),
      messages: new StreamedList(messageList(context, chat.id)),
    };
  }
}

/** The same chats as Markdown, from the same state of the database. */
export async function* chatEntries(
  chats: readonly ListedChat[],
  context: Pick<ChatContext, "actor" | "scope" | "enterChats">,
): AsyncGenerator<ZipEntry> {
  for (const { chat, path } of chats) {
    await context.enterChats([chat.id]);
    yield {
      name: path,
      content: blocks(chatMarkdown(chat, messagesOf(context, chat.id))),
    };
  }
}
