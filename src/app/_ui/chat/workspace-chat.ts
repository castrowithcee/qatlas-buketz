import type { ChatNotifyLevel } from "@/lib/chat/rules";
import { joinStream } from "../follow-changes";
import type { OwnText } from "../own-text";
import {
  chatApi,
  ChatError,
  type ChatApi,
  type ChatChannel,
  type ChatMessage,
  type ChatRetention,
  type WrittenMessage,
} from "./api";
import { createChannelList, type ChannelListState } from "./channel-list";
import {
  createConversation,
  type Conversation,
  type ConversationInput,
} from "./conversation";
import { draftOf, takeChatTexts, type Draft } from "./kept-text";
import { createLinkTargets, type LinkTargets } from "./link-targets";
import { createOutbox, type Outbox } from "./outbox";
import { createPendingFiles, type PendingFiles } from "./pending-files";
import { createReactions, type Wishes } from "./reactions";
import { createReads } from "./reads";
import { createRunningAgents, type RunningAgents } from "./running";
import { createRetention } from "./retention";
import { createStore, type Store } from "./store";
import { createThreadList, type ThreadListState } from "./thread-list";
import {
  createThreadPages,
  type ThreadPages,
  type ThreadPagesInput,
} from "./thread-pages";

/**
 * The chat of a workspace in this tab, the same for everything that shows some of it. It follows
 * the stream that the tab has anyway and tells the list and the open channels.
 */
export type WorkspaceChat = {
  workspaceId: string;
  /** Follows the stream and loads the list, until everybody who asked has called what it returns. */
  start: () => () => void;
  channels: Store<ChannelListState>;
  /** The agents that run, as far as any answer has told. */
  running: RunningAgents;
  /** How many replies are unread in the threads that the account takes part in. */
  threads: Store<ThreadListState>;
  /** How long messages are kept, null until it is known. */
  retention: Store<ChatRetention | null>;
  /** All unread messages and replies together. */
  unread: Store<number>;
  /** Reads a channel again after it was changed here, such as joined. */
  refresh: (channelId: string) => void;
  /** Null when the account is in it now, which the list shows a moment later. */
  join: (channelId: string) => Promise<ChatError | null>;
  /** Chooses what of a channel is told, shown at once. Throws a ChatError and goes back then. */
  setNotify: (channel: ChatChannel, level: ChatNotifyLevel) => Promise<void>;
  /** What messages name, as the account may see it. */
  links: LinkTargets;
  /** Makes a task from a message, which names it from then on. Throws a ChatError. */
  makeTask: (
    channelId: string,
    messageId: string,
    projectId: string,
  ) => Promise<{ id: string; projectId: string }>;
  /** For what is not kept here: pages of channels and what manages one. */
  api: ChatApi;
  /** Reactions that are on their way. */
  wishes: Store<Wishes>;
  /** Sets a reaction. Null unless it failed. */
  react: ReturnType<typeof createReactions>["set"];
  /** Lists more of the direct conversations. */
  moreConversations: () => void;
  /**
   * The direct conversation with somebody, a new one when there is none, to write in it: the next view that opens it
   * takes the focus, see isToWrite. Returns its id.
   */
  converse: (accountId: string) => Promise<string>;
  /** The same for the conversation with an agent. */
  converseWithAgent: (agentId: string) => Promise<string>;
  /** Whether the channel is to be opened to write in it. */
  isToWrite: (channelId: string) => boolean;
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
  /** The same for the thread of one of its messages, whether there is a reply or not. */
  openThread: (
    channel: ChatChannel,
    threadId: string,
    options?: { messageId?: string | null; root?: ChatMessage | null },
  ) => Conversation;
  /** The threads that the account takes part in. Close it afterwards. */
  openThreadPages: () => ThreadPages;
  /** For the text of a new message or, with a thread, reply, or for that of a change. */
  draft: (
    channelId: string,
    messageId?: string | null,
    threadId?: string | null,
  ) => Draft;
  /** What is attached to a new message or, with a thread, reply. */
  files: (channelId: string, threadId?: string | null) => PendingFiles;
  /** Takes everything out that was written for a channel and its threads, once it is gone. */
  takeTexts: (channelId: string) => OwnText[];
};

/** The same calls, with every answer told to the listener before the caller gets it. */
function listening(api: ChatApi, listener: (answer: unknown) => void): ChatApi {
  type Call = (...args: unknown[]) => unknown;
  return Object.fromEntries(
    Object.keys(api).map((name) => [
      name,
      (...args: unknown[]) => {
        const result = (api[name as keyof ChatApi] as Call)(...args);
        if (result instanceof Promise) void result.then(listener, () => {});
        return result;
      },
    ]),
  ) as ChatApi;
}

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
  calls: ChatApi = chatApi(workspaceId),
): WorkspaceChat {
  const running = createRunningAgents();
  const api = listening(calls, running.learn);
  const list = createChannelList(accountId, api);
  const reads = createReads({
    api,
    onState: list.readState,
    onRefused: list.unread,
  });
  const threads = createThreadList(api);
  const retention = createRetention(api);
  const unread = createStore(0);
  const count = () => {
    const now = list.snapshot().unread + threads.snapshot().unread;
    if (now !== unread.snapshot()) unread.set(now);
  };
  list.subscribe(count);
  threads.subscribe(count);
  /** Both by placeKey. */
  const outboxes = new Map<string, Outbox>();
  const attached = new Map<string, PendingFiles>();
  const listeners = new Set<(channelId: string | null) => void>();
  const changed = (channelId: string | null) => {
    for (const listener of listeners) listener(channelId);
  };
  type Open = {
    channelId: string;
    /** Null for the channel itself. */
    threadId: string | null;
  } & ConversationInput;
  const open = new Set<Open>();
  const pages = new Set<ThreadPagesInput>();
  /** All that is open of a channel, its threads as well. */
  const each = (channelId: string, tell: (one: Open) => void) => {
    for (const one of open) if (one.channelId === channelId) tell(one);
  };
  const placeKey = (channelId: string, threadId: string | null) =>
    threadId === null ? channelId : `${channelId} ${threadId}`;
  const written = (channelId: string, message: WrittenMessage) => {
    const taken: Promise<void>[] = [];
    each(channelId, (one) => void taken.push(one.written(message)));
    return Promise.all(taken);
  };
  const reactions = createReactions(api, written);
  const links = createLinkTargets(api);

  function filesOf(channelId: string, threadId: string | null): PendingFiles {
    const key = placeKey(channelId, threadId);
    const files =
      attached.get(key) ??
      createPendingFiles({
        accountId,
        channelId,
        threadId,
        url: api.filesUrl(channelId),
        onStored: (upload) => outboxes.get(key)?.stored(upload),
      });
    attached.set(key, files);
    return files;
  }

  function outboxOf(channelId: string, threadId: string | null): Outbox {
    const key = placeKey(channelId, threadId);
    const outbox =
      outboxes.get(key) ??
      createOutbox({
        accountId,
        channelId,
        threadId,
        api,
        files: filesOf(channelId, threadId),
        onSent(message) {
          if (message && threadId === null) list.said(channelId, message);
          each(channelId, (one) => {
            if (one.threadId === threadId) one.sent(message);
          });
        },
      });
    outboxes.set(key, outbox);
    return outbox;
  }

  /** Keeps it up to date until it is closed. */
  function hold(
    place: Pick<Open, "channelId" | "threadId">,
    channel: ChatChannel,
    create: (onClose: () => void) => Conversation & ConversationInput,
  ): Conversation {
    const unwatch = list.watch(channel);
    const conversation = create(() => {
      open.delete(entry);
      unwatch();
    });
    const entry = { ...conversation, ...place };
    open.add(entry);
    // Only whoever reads a channel is told of it.
    retention.ask();
    return conversation;
  }

  function follow(): () => void {
    let isConnected = false;
    const leave = joinStream(workspaceId, {
      connection: list.connection,
      connected() {
        isConnected = true;
        list.reload();
        threads.reload();
        retention.reload();
        for (const one of [...open, ...pages]) one.missed();
        changed(null);
      },
      // Of the changes. The list is read again with every connection, which is more often.
      missed: links.missed,
      changed(change) {
        const { type, id } = change;
        links.changed(change);
        if (type === "chat_retention") retention.reload();
        else if (type === "chat_channel" || type === "chat_channel_member") {
          list.refresh(id);
          // It may be gone, or be one that the stream did not follow yet.
          each(id, (one) => one.missed());
          changed(id);
          // Those of a channel count only for whoever is in it.
          threads.refresh();
          for (const one of pages) one.missed();
        } else if (
          type === "role" ||
          (type === "workspace_member" && id === accountId)
        ) {
          list.reload();
          links.missed();
          threads.refresh();
          changed(null);
        }
      },
      chatAgent: running.learn,
      chat(channelId, said) {
        running.learn(said);
        const { message } = said;
        if (message) {
          outboxes.get(channelId)?.arrived(message.id);
          list.said(channelId, message);
          for (const one of pages) one.message(message);
        }
        each(channelId, (one) => {
          if (one.threadId === null) one.said(said);
          else if (message?.id === one.threadId) one.root(message);
          // It may have been a reply. To whoever is not in the channel nobody tells more.
          else if (!message) one.said(said);
        });
        // To whoever is in it, that is only told when messages are gone, which may have been unread.
        if (!message && list.snapshot().byId.get(channelId)?.joined) {
          list.refresh(channelId);
          threads.refresh();
          for (const one of pages) one.missed();
        }
      },
      chatRead(channelId, state) {
        const before = list.snapshot().byId.get(channelId);
        list.readState(channelId, state);
        // Whether those in the channel count, only the server knows.
        if (state.notify && before && before.notify !== state.notify) {
          threads.refresh();
        }
      },
      chatReply(channelId, threadId, said) {
        running.learn(said);
        const { message } = said;
        if (message) {
          outboxes.get(placeKey(channelId, threadId))?.arrived(message.id);
        }
        each(channelId, (one) => {
          if (one.threadId === threadId) one.said(said);
        });
      },
      chatThread(channelId, threadId, state) {
        threads.changed(channelId, threadId, state);
        for (const one of pages) one.changed(threadId);
      },
    });
    // It may take a while, or there are too many streams already.
    if (!isConnected) {
      list.reload();
      threads.reload();
    }
    const flush = () => {
      reads.flush();
      threads.flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
      leave();
    };
  }

  /** The conversation that converse has found last, until it is open. */
  let toWrite: string | null = null;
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
    threads: { subscribe: threads.subscribe, snapshot: threads.snapshot },
    unread: { subscribe: unread.subscribe, snapshot: unread.snapshot },
    running,
    retention: {
      subscribe: retention.subscribe,
      snapshot: retention.snapshot,
    },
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
    async setNotify(channel, notify) {
      // The stream tells how a direct conversation really counts.
      list.add({ ...channel, notify, counts: notify !== "muted" });
      try {
        await api.notify(channel.id, notify);
      } catch (error) {
        const now = list.snapshot().byId.get(channel.id);
        const { notify: before, counts } = channel;
        if (now) list.add({ ...now, notify: before, counts });
        throw error;
      } finally {
        list.refresh(channel.id);
        // Its threads count with it.
        threads.refresh();
      }
    },
    links,
    async makeTask(channelId, messageId, projectId) {
      try {
        const made = await api.makeTask(channelId, messageId, projectId);
        await written(channelId, made.message);
        return made;
      } catch (error) {
        // Somebody was faster, or an earlier answer got lost. The message names it by now.
        if (error instanceof ChatError && error.code === "task_exists") {
          const message = await api
            .message(channelId, messageId)
            .catch(() => null);
          if (message) await written(channelId, message);
        }
        throw error;
      }
    },
    api,
    wishes: {
      subscribe: reactions.subscribe,
      snapshot: reactions.snapshot,
    },
    react: reactions.set,
    moreConversations: list.moreConversations,
    async converse(personId) {
      const conversation = await api.converse(personId);
      list.add(conversation);
      toWrite = conversation.id;
      return conversation.id;
    },
    async converseWithAgent(agentId) {
      const conversation = await api.converseWithAgent(agentId);
      list.add(conversation);
      toWrite = conversation.id;
      return conversation.id;
    },
    isToWrite: (channelId) => channelId === toWrite,
    show: list.add,
    drop: list.drop,
    watchChanges(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    open(channel, { messageId } = {}) {
      const { id: channelId } = channel;
      toWrite = null;
      return hold({ channelId, threadId: null }, channel, (onClose) => {
        const { readPosition, lastPosition, unread } =
          list.snapshot().byId.get(channelId) ?? channel;
        return createConversation({
          accountId,
          channelId,
          api,
          outbox: outboxOf(channelId, null),
          readPosition: unread ? readPosition : null,
          lastPosition,
          messageId,
          seen(position) {
            if (list.readTo(channelId, position))
              reads.read(channelId, position);
          },
          onClose,
        });
      });
    },
    openThread(channel, threadId, { messageId, root = null } = {}) {
      const { id: channelId } = channel;
      return hold({ channelId, threadId }, channel, (onClose) =>
        createConversation({
          accountId,
          channelId,
          thread: { threadId, root, onThread: threads.know },
          api,
          outbox: outboxOf(channelId, threadId),
          messageId,
          seen: (position) => threads.readTo(threadId, position),
          onClose,
        }),
      );
    },
    openThreadPages() {
      const opened = createThreadPages(api, {
        onRead: threads.know,
        onClose: () => void pages.delete(opened),
      });
      pages.add(opened);
      return opened;
    },
    draft: (channelId, messageId, threadId) =>
      draftOf(accountId, channelId, messageId, threadId),
    files: (channelId, threadId = null) => filesOf(channelId, threadId),
    takeTexts(channelId) {
      const isOf = (key: string) => key.split(" ")[0] === channelId;
      for (const [key, outbox] of outboxes) {
        if (!isOf(key)) continue;
        outbox.close();
        outboxes.delete(key);
      }
      for (const [key, files] of attached) {
        if (!isOf(key)) continue;
        files.forget(files.take());
        attached.delete(key);
      }
      return takeChatTexts(accountId, channelId);
    },
  };
}
