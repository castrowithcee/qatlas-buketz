import { joinStream } from "../follow-changes";
import type { OwnText } from "../own-text";
import { chatApi, ChatError, type ChatApi, type ChatChannel } from "./api";
import { createChannelList, type ChannelListState } from "./channel-list";
import {
  createConversation,
  type Conversation,
  type ConversationInput,
} from "./conversation";
import { draftOf, takeChatTexts, type Draft } from "./kept-text";
import { createOutbox, type Outbox } from "./outbox";
import { createReads } from "./reads";
import type { Store } from "./store";

/**
 * The chat of a workspace in this tab, the same for everything that shows some of it. It follows
 * the stream that the tab has anyway and tells the list and the open channels.
 */
export type WorkspaceChat = {
  workspaceId: string;
  /** Follows the stream and loads the list, until everybody who asked has called what it returns. */
  start: () => () => void;
  channels: Store<ChannelListState>;
  /** Reads a channel again after it was changed here, such as joined. */
  refresh: (channelId: string) => void;
  /** Null when the account is in it now, which the list shows a moment later. */
  join: (channelId: string) => Promise<ChatError | null>;
  /** A page of who is in a channel, sorted by name. */
  members: ChatApi["members"];
  /** For what is not kept here: pages of channels and what manages one. */
  api: ChatApi;
  /** Takes a channel into the list that was made or changed here. */
  show: (channel: ChatChannel) => void;
  /** Takes a channel out that was deleted or left here. */
  drop: (channelId: string) => void;
  /** Tells of a channel or its members that changed, with null when anything may have. */
  watchChanges: (listener: (channelId: string | null) => void) => () => void;
  /**
   * Opens a channel that is known from the list or from the server. The line for what is new
   * belongs to this opening. Close it afterwards.
   */
  open: (
    channel: ChatChannel,
    options?: { messageId?: string | null },
  ) => Conversation;
  /** For the text of a new message, or for that of a change. */
  draft: (channelId: string, messageId?: string) => Draft;
  /** Takes everything out that was written for a channel, once it is gone. */
  takeTexts: (channelId: string) => OwnText[];
};

const chats = new Map<string, WorkspaceChat>();

/** Call it in the browser only: on the server it would be shared by all accounts. */
export function chatOf(workspaceId: string, accountId: string): WorkspaceChat {
  const key = `${workspaceId} ${accountId}`;
  const chat = chats.get(key) ?? createChat(workspaceId, accountId);
  if (typeof window !== "undefined") chats.set(key, chat);
  return chat;
}

export function createChat(
  workspaceId: string,
  accountId: string,
  api: ChatApi = chatApi(workspaceId),
): WorkspaceChat {
  const list = createChannelList(accountId, api);
  const reads = createReads({
    api,
    onState: list.readState,
    onRefused: list.unread,
  });
  const outboxes = new Map<string, Outbox>();
  const listeners = new Set<(channelId: string | null) => void>();
  const changed = (channelId: string | null) => {
    for (const listener of listeners) listener(channelId);
  };
  const open = new Set<{ channelId: string } & ConversationInput>();
  const each = (channelId: string, tell: (one: ConversationInput) => void) => {
    for (const one of open) if (one.channelId === channelId) tell(one);
  };

  function outboxOf(channelId: string): Outbox {
    const outbox =
      outboxes.get(channelId) ??
      createOutbox({
        accountId,
        channelId,
        api,
        onSent(message) {
          if (message) list.said(channelId, message);
          each(channelId, (one) => one.sent(message));
        },
      });
    outboxes.set(channelId, outbox);
    return outbox;
  }

  function follow(): () => void {
    let isConnected = false;
    const leave = joinStream(workspaceId, {
      connection: list.connection,
      connected() {
        isConnected = true;
        list.reload();
        for (const one of open) one.missed();
        changed(null);
      },
      // Of the changes. The list is read again with every connection, which is more often.
      missed() {},
      changed({ type, id }) {
        if (type === "chat_channel" || type === "chat_channel_member") {
          list.refresh(id);
          // It may be gone, or be one that the stream did not follow yet.
          each(id, (one) => one.missed());
          changed(id);
        } else if (
          type === "role" ||
          (type === "workspace_member" && id === accountId)
        ) {
          list.reload();
          changed(null);
        }
      },
      chat(channelId, said) {
        const { message } = said;
        if (message) {
          outboxes.get(channelId)?.arrived(message.id);
          list.said(channelId, message);
        }
        each(channelId, (one) => one.said(said));
      },
      chatRead: list.readState,
    });
    // It may take a while, or there are too many streams already.
    if (!isConnected) list.reload();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") reads.flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      reads.flush();
      leave();
    };
  }

  let followers = 0;
  let end = () => {};
  return {
    workspaceId,
    start() {
      if (followers++ === 0) end = follow();
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        if (--followers === 0) end();
      };
    },
    channels: { subscribe: list.subscribe, snapshot: list.snapshot },
    refresh: list.refresh,
    async join(channelId) {
      try {
        await api.join(channelId);
        return null;
      } catch (error) {
        return error instanceof ChatError ? error : new ChatError(0);
      } finally {
        list.refresh(channelId);
      }
    },
    members: api.members,
    api,
    show: list.add,
    drop: list.drop,
    watchChanges(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    open(channel, { messageId } = {}) {
      const { id: channelId } = channel;
      const unwatch = list.watch(channel);
      const { readPosition, lastPosition, unread } =
        list.snapshot().byId.get(channelId) ?? channel;
      const conversation = createConversation({
        accountId,
        channelId,
        api,
        outbox: outboxOf(channelId),
        readPosition: unread ? readPosition : null,
        lastPosition,
        messageId,
        seen(position) {
          if (list.readTo(channelId, position)) reads.read(channelId, position);
        },
        onClose() {
          open.delete(entry);
          unwatch();
        },
      });
      const entry = { channelId, ...conversation };
      open.add(entry);
      return conversation;
    },
    draft: (channelId, messageId) => draftOf(accountId, channelId, messageId),
    takeTexts(channelId) {
      outboxes.delete(channelId);
      return takeChatTexts(accountId, channelId);
    },
  };
}
