import { API_V1_PREFIX } from "@/lib/auth/routes";
import type {
  ChatAgent,
  ChatAgentChoice,
  ChatBacklink as Backlink,
  ChatChannel as Channel,
  ChatLinkTarget,
  ChatMessage as Message,
  ChatParticipant,
  ChatPerson,
  ChatRetention,
  ChatThread as Thread,
  ChatThreadReadState as ThreadReadState,
  TrashedChatChannel,
} from "@/lib/chat";
import type { NamedObject } from "@/lib/chat/named";
import { CHAT_LINK_KINDS, type ChatNotifyLevel } from "@/lib/chat/rules";
import type { ShownHit } from "../search/hit";

/**
 * The chat as the browser gets it. Not server actions: those run one after another and cannot be
 * given up, so a page that loads would hold up what a person writes.
 */

export type ChatChannel = Omit<Channel, "workspaceId"> & {
  /** Of a direct conversation, as far as it is known. Null while there is no message. */
  lastMessageAt?: string | null;
};
export type ChatMessage = Omit<Message, "seq">;
/** What a write answers: the text and the names of files are only with whoever sent them. */
export type WrittenMessage = Omit<ChatMessage, "body" | "files"> & {
  files: Omit<ChatMessage["files"][number], "name">[];
};
/** With the text and the names that the message had before, whose files never change. */
export const wholeMessage = (
  written: WrittenMessage,
  body: string | null,
  before: readonly { id: string | null; name: string }[],
): ChatMessage => ({
  ...written,
  body,
  files: written.files.flatMap((file) => {
    const known = before.find(({ id }) => id === file.id);
    return known ? [{ ...file, name: known.name }] : [];
  }),
});
export type ReadState = {
  readPosition: number;
  lastPosition: number;
  unread: number;
  /** Told by the stream. */
  hidden?: boolean;
  notify?: ChatChannel["notify"];
  counts?: boolean;
};
export type ChatFile = ChatMessage["files"][number];
/** The message that a thread hangs on, with how far the account has read its replies. */
export type ChatThread = Omit<Thread, "message"> & { message: ChatMessage };
/** What stands around a position, or the last messages, the oldest first. */
export type MessagePage = {
  messages: ChatMessage[];
  changesCursor: string;
  /** Whether others come before these, and after them. */
  hasOlder: boolean;
  hasNewer: boolean;
};
export type {
  ChatLinkTarget,
  ChatParticipant,
  ChatPerson,
  ChatRetention,
  NamedObject,
  ThreadReadState,
};
/** The message that names an object, with its channel. */
export type ChatBacklink = Omit<Backlink, "message"> & { message: ChatMessage };
/** An event of the stream. Without a message in a channel that the account is not in. */
export type ChatSaid = { changesCursor: string; message: ChatMessage | null };

export type ChatMember = {
  id: string;
  name: string;
  external: boolean;
  manages: boolean;
  /** Only of an agent of the workspace. */
  agent?: ChatAgent;
};
export type { TrashedChatChannel };

export class ChatError extends Error {
  constructor(
    /** 0 without an answer. */
    readonly status: number,
    readonly code: string | null = null,
    /** What of the request was refused. */
    readonly field: string | null = null,
  ) {
    super(`The chat answered ${status}`);
  }
}

/** Codes of failures that no answer of the server is behind: files are missing, or the message before. */
export const NOT_UPLOADED = "not_uploaded";
export const HELD_BACK = "held_back";

/** Whether the same may work later, so that it is no answer to what was asked. */
export const isMomentary = (error: unknown) =>
  !(error instanceof ChatError) ||
  [0, 401, 429].includes(error.status) ||
  error.status >= 500;

export const isStatus = (error: unknown, status: number) =>
  error instanceof ChatError && error.status === status;

const ANSWER_TIMEOUT_MS = 20_000;
/** The server copies the whole content before it answers. */
const COPY_TIMEOUT_MS = 5 * 60_000;
const CHANNELS_PER_PAGE = 100;
const CONVERSATIONS_PER_PAGE = 100;
const CHANGES_PER_PAGE = 100;
export const MEMBERS_PER_PAGE = 50;
const TRASHED_PER_PAGE = 50;
const REACTIONS_PER_PAGE = 100;
const PROJECTS_PER_PAGE = 100;
/** Of people and of objects, for one text searched for. */
const SUGGESTIONS = 8;
/** As many hits of a search in a channel stand in its list. */
const FOUND = 20;
export const THREADS_PER_PAGE = 25;
/** So many of the threads with the latest replies are counted here, others by the server. */
const THREAD_STATES = 100;
const CHANNEL_FIELDS: (keyof ChatChannel)[] = [
  "id",
  "name",
  "kind",
  "general",
  "description",
  "archived",
  "place",
  "person",
  "agent",
  "guests",
  "joined",
  "canWrite",
  "canManage",
  "hidden",
  "memberCount",
  "lastPosition",
  "readPosition",
  "unread",
  "notify",
  "counts",
  "version",
];

/** Unlike crypto.randomUUID it is there without HTTPS as well. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

async function ask<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  let answer: unknown;
  try {
    response = await fetch(path, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(ANSWER_TIMEOUT_MS),
    });
    answer = response.status === 204 ? null : await response.json();
  } catch {
    throw new ChatError(0);
  }
  if (response.ok) return answer as T;
  const { error } = answer as { error?: { code?: string; field?: string } };
  throw new ChatError(response.status, error?.code, error?.field);
}

const send = <T>(
  method: string,
  path: string,
  body?: object,
  init: RequestInit & { headers?: Record<string, string> } = {},
) =>
  ask<T>(path, {
    ...init,
    method,
    headers: {
      // A new one for every try: a message is known by its own id, and a refusal must not stay.
      "Idempotency-Key": newId(),
      ...(body && { "Content-Type": "application/json" }),
      ...init.headers,
    },
    body: body && JSON.stringify(body),
  });

export type ChatApi = ReturnType<typeof chatApi>;

export function chatApi(workspaceId: string) {
  const channels = `${API_V1_PREFIX}workspaces/${workspaceId}/chat-channels`;
  const conversations = `${API_V1_PREFIX}workspaces/${workspaceId}/chat-conversations`;
  const threads = `${API_V1_PREFIX}workspaces/${workspaceId}/chat-threads`;
  const messages = (channelId: string) => `${channels}/${channelId}/messages`;
  /** Of the channel, or the replies in one of its threads. */
  const log = (channelId: string, threadId: string | null) =>
    threadId === null
      ? messages(channelId)
      : `${messages(channelId)}/${threadId}/replies`;
  const member = (channelId: string, accountId: string) =>
    `${channels}/${channelId}/members/${accountId}`;
  return {
    /** A part of all that the account may read, sorted by name. */
    page({
      archived,
      cursor,
      hidden = false,
    }: {
      archived: boolean;
      cursor: string | null;
      /** Instead only those that the account has hidden, archived or not. */
      hidden?: boolean;
    }) {
      const query = new URLSearchParams({
        archive: hidden ? "all" : archived ? "archived" : "active",
        ...(hidden && { hidden: "true" }),
        limit: String(CHANNELS_PER_PAGE),
        fields: CHANNEL_FIELDS.join(),
        ...(cursor && { cursor }),
      });
      return ask<{ data: ChatChannel[]; nextCursor: string | null }>(
        `${channels}?${query}`,
      );
    },
    create: (input: { name: string; kind: ChatChannel["kind"] }) =>
      send<ChatChannel>("POST", channels, input),
    update: (
      channelId: string,
      change: {
        version: number;
        name?: string;
        description?: string;
        archived?: boolean;
      },
    ) => send<ChatChannel>("PATCH", `${channels}/${channelId}`, change),
    trash: (channelId: string, version: number) =>
      send<null>("DELETE", `${channels}/${channelId}`, undefined, {
        headers: { "If-Match": String(version) },
      }),
    leave: (channelId: string) =>
      send<null>("POST", `${channels}/${channelId}/leave`),
    /** The deleted ones that the account may bring back, the last deleted one first. */
    trashed(cursor: string | null) {
      const query = new URLSearchParams({
        limit: String(TRASHED_PER_PAGE),
        ...(cursor && { cursor }),
      });
      return ask<{ data: TrashedChatChannel[]; nextCursor: string | null }>(
        `${API_V1_PREFIX}workspaces/${workspaceId}/trash/chat-channels?${query}`,
      );
    },
    restore: (channelId: string, version: number) =>
      send<ChatChannel>("POST", `${channels}/${channelId}/restore`, {
        version,
      }),
    /** The agents that the account can write to. */
    async writableAgents(text: string) {
      const query = new URLSearchParams(text && { q: text });
      const answer = await ask<{ data: ChatAgentChoice[] }>(
        `${API_V1_PREFIX}workspaces/${workspaceId}/chat-agents?${query}`,
      );
      return answer.data;
    },
    async mentionableAgents(channelId: string, text: string) {
      const query = new URLSearchParams(text && { q: text });
      const answer = await ask<{ data: ChatAgentChoice[] }>(
        `${channels}/${channelId}/mentionable-agents?${query}`,
      );
      return answer.data;
    },
    /** The conversation with an agent, a new one when there is none. */
    converseWithAgent: (agentId: string) =>
      send<ChatChannel>(
        "PUT",
        `${API_V1_PREFIX}workspaces/${workspaceId}/chat-agents/${agentId}/conversation`,
      ),
    /** Whom to invite, by a part of the name. */
    async candidates(channelId: string, search: string) {
      const query = new URLSearchParams({ search });
      const answer = await ask<{
        data: { id: string; name: string; agent?: true }[];
      }>(`${channels}/${channelId}/candidates?${query}`);
      return answer.data;
    },
    invite: (channelId: string, accountId: string) =>
      send<null>("POST", `${channels}/${channelId}/members`, { accountId }),
    setManages: (channelId: string, accountId: string, manages: boolean) =>
      send<null>("PATCH", member(channelId, accountId), { manages }),
    removeMember: (channelId: string, accountId: string) =>
      send<null>("DELETE", member(channelId, accountId)),
    /** What a message can name, by its title. Without a text what changed last. */
    async linkable(text: string) {
      const query = new URLSearchParams({
        workspace: workspaceId,
        kind: CHAT_LINK_KINDS.join(),
        limit: String(SUGGESTIONS),
        titleOnly: "true",
        // Without a place there is no address in the workspace.
        shared: "false",
        ...(text.trim() && { q: text.trim() }),
      });
      const answer = await ask<{ data: ShownHit[] }>(
        `${API_V1_PREFIX}search?${query}`,
      );
      return answer.data;
    },
    /** The messages of a channel and its threads that match a text, the last one first. */
    async find(channelId: string, text: string) {
      const query = new URLSearchParams({
        channel: channelId,
        kind: "message",
        limit: String(FOUND),
        q: text,
      });
      const { data, nextCursor } = await ask<{
        data: ShownHit[];
        nextCursor: string | null;
      }>(`${API_V1_PREFIX}search?${query}`);
      return { hits: data, hasMore: nextCursor !== null };
    },
    /** What the account may know of these now, in their order. */
    async linkTargets(targets: NamedObject[]) {
      const query = new URLSearchParams({
        targets: targets.map(({ kind, id }) => `${kind}:${id}`).join(),
      });
      const answer = await ask<{ data: ChatLinkTarget[] }>(
        `${API_V1_PREFIX}workspaces/${workspaceId}/chat-links?${query}`,
      );
      return answer.data;
    },
    /** All projects that the account may add tasks to, sorted by name. */
    async taskProjects() {
      const all: { id: string; name: string }[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({
          archive: "active",
          editable: "true",
          limit: String(PROJECTS_PER_PAGE),
          ...(cursor && { cursor }),
        });
        const page: { data: typeof all; nextCursor: string | null } = await ask(
          `${API_V1_PREFIX}workspaces/${workspaceId}/projects?${query}`,
        );
        all.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
      return all;
    },
    makeTask: (channelId: string, messageId: string, projectId: string) =>
      send<{ id: string; projectId: string; message: WrittenMessage }>(
        "POST",
        `${messages(channelId)}/${messageId}/task`,
        { projectId },
      ),
    /** All that the account is in, sorted by name. */
    async channels(): Promise<ChatChannel[]> {
      const all: ChatChannel[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({
          joined: "true",
          limit: String(CHANNELS_PER_PAGE),
          fields: CHANNEL_FIELDS.join(),
          ...(cursor && { cursor }),
        });
        const page: { data: ChatChannel[]; nextCursor: string | null } =
          await ask(`${channels}?${query}`);
        all.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
      return all;
    },
    /** So many of the direct conversations, those with the latest messages, and what is unread in all of them. */
    async conversations(count: number) {
      const all: ChatChannel[] = [];
      let cursor: string | null = null;
      let unread = 0;
      do {
        const query = new URLSearchParams({
          limit: String(Math.min(count - all.length, CONVERSATIONS_PER_PAGE)),
          fields: [...CHANNEL_FIELDS, "lastMessageAt"].join(),
          ...(cursor && { cursor }),
        });
        const page: {
          data: ChatChannel[];
          nextCursor: string | null;
          unread: number;
        } = await ask(`${conversations}?${query}`);
        if (!cursor) unread = page.unread;
        all.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor && all.length < count);
      return { conversations: all, hasMore: cursor !== null, unread };
    },
    /** The direct conversation with somebody, a new one when there is none. */
    converse: (accountId: string) =>
      send<ChatChannel>("PUT", `${conversations}/${accountId}`),
    /** Also a direct conversation. */
    channel: (channelId: string) =>
      ask<ChatChannel>(`${channels}/${channelId}`),
    hide: (channelId: string, hidden: boolean) =>
      send<null>("PUT", `${channels}/${channelId}/hidden`, { hidden }),
    notify: (channelId: string, notify: ChatNotifyLevel) =>
      send<null>("PUT", `${channels}/${channelId}/notifications`, { notify }),
    switchPlace: (
      place: { kind: "project" | "teamspace"; id: string },
      enabled: boolean,
    ) =>
      send<unknown>(
        "PUT",
        `${API_V1_PREFIX}${place.kind}s/${place.id}/chat-channel`,
        { enabled },
      ),
    join: (channelId: string) =>
      send<null>("POST", `${channels}/${channelId}/join`),
    /** A page of the members, sorted by name, with a text only of those who match it. */
    members(
      channelId: string,
      {
        text = "",
        cursor = null,
      }: { text?: string; cursor?: string | null } = {},
    ) {
      const query = new URLSearchParams({
        limit: String(MEMBERS_PER_PAGE),
        fields: "id,name,external,manages,agent",
        ...(text && { q: text }),
        ...(cursor && { cursor }),
      });
      return ask<{ data: ChatMember[]; nextCursor: string | null }>(
        `${channels}/${channelId}/members?${query}`,
      );
    },
    /**
     * The last ones before a position, or of all without one, or the first ones after one. The oldest first. With a
     * thread its replies.
     */
    async messages(
      channelId: string,
      {
        limit,
        before,
        after,
      }: { limit: number; before?: number; after?: number },
      threadId: string | null = null,
    ): Promise<MessagePage> {
      const query = new URLSearchParams({
        limit: String(limit),
        ...(before !== undefined && { before: String(before) }),
        ...(after !== undefined && { after: String(after) }),
      });
      const { data, changesCursor, nextCursor, hasNewer } = await ask<{
        data: ChatMessage[];
        changesCursor: string;
        nextCursor: string | null;
        hasNewer: boolean;
      }>(`${log(channelId, threadId)}?${query}`);
      return {
        messages: data.reverse(),
        changesCursor,
        hasOlder: nextCursor !== null,
        hasNewer,
      };
    },
    /** What happened since the cursor. An unknown one is refused with 410. */
    async changes(
      channelId: string,
      after: string,
      threadId: string | null = null,
    ) {
      const query = new URLSearchParams({
        limit: String(CHANGES_PER_PAGE),
        after,
      });
      const page = await ask<{
        data: ChatMessage[];
        nextCursor: string;
        hasMore: boolean;
        expiredBefore?: string | null;
      }>(`${log(channelId, threadId)}/changes?${query}`);
      return {
        messages: page.data,
        cursor: page.nextCursor,
        hasMore: page.hasMore,
        /** Of the channel: what is over before this moment is gone, once there are no more changes. */
        expiredBefore: page.expiredBefore ?? null,
      };
    },
    /** How long messages are kept, and from when on a shorter time counts. */
    retention: () =>
      ask<ChatRetention>(
        `${API_V1_PREFIX}workspaces/${workspaceId}/chat-retention`,
      ),
    /** Of the channel, or a reply. */
    message: (channelId: string, messageId: string) =>
      ask<ChatMessage>(`${messages(channelId)}/${messageId}`),
    write: (
      channelId: string,
      message: { id: string; body: string; files?: string[] },
      threadId: string | null = null,
    ) => send<WrittenMessage>("POST", log(channelId, threadId), message),
    change: (
      channelId: string,
      messageId: string,
      change: { version: number; body: string },
    ) =>
      send<WrittenMessage>(
        "PATCH",
        `${messages(channelId)}/${messageId}`,
        change,
      ),
    /** Takes a file for a message by POST. */
    filesUrl: (channelId: string) => `${channels}/${channelId}/files`,
    /** Copies a file of a message into a project or teamspace and tells the id of the copy. */
    storeFile: (
      channelId: string,
      fileId: string,
      place: { kind: "project" | "teamspace"; id: string },
      folderId: string | null,
    ) =>
      send<{ id: string }>(
        "POST",
        `${channels}/${channelId}/files/${fileId}/copy`,
        { [`${place.kind}Id`]: place.id, folderId },
        { signal: AbortSignal.timeout(COPY_TIMEOUT_MS) },
      ),
    remove: (channelId: string, messageId: string, version: number) =>
      send<WrittenMessage>(
        "DELETE",
        `${messages(channelId)}/${messageId}`,
        undefined,
        { headers: { "If-Match": String(version) } },
      ),
    /** Sets the reaction of the account to a message or takes it back. */
    react: (
      channelId: string,
      messageId: string,
      emoji: string,
      reacted: boolean,
    ) =>
      send<WrittenMessage>(
        "PUT",
        `${messages(channelId)}/${messageId}/reactions`,
        { emoji, reacted },
      ),
    /** Everybody who reacted with an emoji, the first one first. */
    async reactors(
      channelId: string,
      messageId: string,
      emoji: string,
    ): Promise<ChatParticipant[]> {
      const all: ChatParticipant[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({
          emoji,
          limit: String(REACTIONS_PER_PAGE),
          fields: "id,name,agent",
          ...(cursor && { cursor }),
        });
        const page: { data: ChatParticipant[]; nextCursor: string | null } =
          await ask(`${messages(channelId)}/${messageId}/reactions?${query}`);
        all.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
      return all;
    },
    /** Goes through also when the tab is closed meanwhile. */
    read: (channelId: string, position: number) =>
      send<ReadState>(
        "PUT",
        `${channels}/${channelId}/read`,
        { position },
        { keepalive: true },
      ),
    /** Also before there is a reply. */
    thread: (channelId: string, threadId: string) =>
      ask<ChatThread>(`${messages(channelId)}/${threadId}/thread`),
    readThread: (channelId: string, threadId: string, position: number) =>
      send<ThreadReadState>(
        "PUT",
        `${messages(channelId)}/${threadId}/thread/read`,
        { position },
        { keepalive: true },
      ),
    /** Those the account takes part in, the one with the latest reply first. */
    threads(cursor: string | null) {
      const query = new URLSearchParams({
        limit: String(THREADS_PER_PAGE),
        ...(cursor && { cursor }),
      });
      return ask<{ data: ChatThread[]; nextCursor: string | null }>(
        `${threads}?${query}`,
      );
    },
    /** How far those with the latest replies are read, and what is unread in all of them. */
    threadStates() {
      const query = new URLSearchParams({
        limit: String(THREAD_STATES),
        fields: "id,channel,readPosition,lastPosition,unread,counts",
      });
      return ask<{
        data: Omit<ChatThread, "message">[];
        nextCursor: string | null;
        unread: number;
      }>(`${threads}?${query}`);
    },
  };
}
