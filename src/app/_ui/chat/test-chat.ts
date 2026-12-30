import { vi } from "vitest";
import { isConversationKind } from "@/lib/chat/rules";
import { findNamed } from "@/lib/chat/named";
import type { ShownHit } from "../search/hit";
import {
  ChatError,
  MEMBERS_PER_PAGE,
  type ChatApi,
  type ChatChannel,
  type ChatFile,
  type ChatMember,
  type ChatLinkTarget,
  type ChatMessage,
  type ChatRetention,
  type ChatThread,
} from "./api";

/** The other side of the chat for the tests: one channel with its threads, with the rules of the server. */

export const ME = "me";
export const CHANNEL = "c";
/** Of the ids of the tasks that are made here. */
const TASK_END = "-0000-4000-8000-0000000000ff";
type Stored = ChatMessage & { seq: number };

export class FakeSource extends EventTarget {
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 0;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    super();
    FakeSource.all.push(this);
  }
  close() {
    this.readyState = 2;
  }
  send(type: string, data: object = {}, lastEventId = "") {
    this.dispatchEvent(
      new MessageEvent(type, { data: JSON.stringify(data), lastEventId }),
    );
  }
}

/** In place of XMLHttpRequest: an upload that waits for its answer. */
export class FakeUpload {
  static all: FakeUpload[] = [];
  upload: {
    onprogress?: (event: {
      lengthComputable: boolean;
      loaded: number;
      total: number;
    }) => void;
  } = {};
  onloadend?: () => void;
  status = 0;
  responseText = "";
  url = "";
  isAborted = false;
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  send() {
    FakeUpload.all.push(this);
  }
  abort() {
    this.isAborted = true;
  }
  progress(loaded: number, total: number) {
    this.upload.onprogress!({ lengthComputable: true, loaded, total });
  }
  answer(id: string, contentType = "image/png") {
    this.status = 201;
    this.responseText = JSON.stringify({ id, contentType });
    this.onloadend!();
  }
  fail(status = 0) {
    this.status = status;
    this.onloadend!();
  }
}

/** A file of a message that everybody gets. */
export const chatFile = (
  id: string,
  more: Partial<ChatFile> = {},
): ChatFile => ({
  id,
  name: `${id}.png`,
  contentType: "image/png",
  size: 2_048,
  scanStatus: "clean",
  hasPreview: true,
  ...more,
});

export function fakeChat(filled = 0) {
  const stored: Stored[] = [];
  let seq = 0;
  let readPosition = 0;
  /** By thread, how far each of those who take part has read. */
  const parts = new Map<string, Map<string, number>>();
  /** Of the cursors before a restored backup. */
  let epoch = 0;
  const members: ChatMember[] = [
    { id: "anna", name: "Anna Muster", external: false, manages: false },
    { id: ME, name: "Mira", external: false, manages: true },
  ];
  /** What the channel is, apart from its messages. */
  const about: Partial<ChatChannel> = {};
  /** The agents that can be written to and mentioned. */
  const agents: {
    writable: Awaited<ReturnType<ChatApi["writableAgents"]>>;
    mentionable: Awaited<ReturnType<ChatApi["mentionableAgents"]>>;
  } = { writable: [], mentionable: [] };
  /** Requests by name that wait, or fail. */
  const gates = new Map<string, Promise<void>>();
  const faults = new Map<string, ChatError>();

  /** What messages can name, by id, as the account sees it. */
  const objects = new Map<string, ChatLinkTarget>();
  let projects = [{ id: "p1", name: "Website" }];
  const linksIn = (body: string | null) =>
    findNamed(
      body ?? "",
      "w",
      new URL(globalThis.window?.location.origin ?? "https://qatlas-one.test"),
    ).flatMap((one) => ("kind" in one ? [{ ...one, madeHere: false }] : []));

  const without = <T extends object, K extends keyof T>(from: T, key: K) => {
    const rest: Omit<T, K> & Partial<T> = { ...from };
    delete rest[key];
    return rest as Omit<T, K>;
  };
  const shown = (message: Stored): ChatMessage => without(message, "seq");
  /** Null: the messages of the channel. */
  const inPlace = (threadId: string | null) =>
    stored.filter((message) => message.threadId === threadId);
  /** Also when that one is gone. */
  let lastPosition = 0;
  const lastIn = (threadId: string | null) =>
    threadId === null ? lastPosition : inPlace(threadId).length;
  let expiredBefore: string | null = null;
  let retention: ChatRetention = { days: null, next: null, version: 1 };
  const stateOf = (threadId: string | null, readPosition: number) => ({
    readPosition,
    lastPosition: lastIn(threadId),
    unread: inPlace(threadId).filter(
      ({ position, author, deletedAt }) =>
        position > readPosition && author.account!.id !== ME && !deletedAt,
    ).length,
    counts: true,
  });
  const state = () => stateOf(null, readPosition);
  const channel = (): ChatChannel => ({
    id: CHANNEL,
    name: "Team",
    kind: "open",
    general: false,
    description: "",
    archived: false,
    place: null,
    person: null,
    agent: null,
    guests: null,
    joined: true,
    canManage: false,
    hidden: false,
    memberCount: 2,
    notify: isConversationKind(about.kind ?? "open") ? "all" : "mentions",
    version: 1,
    ...state(),
    ...about,
    // As the server says it, unless a test says otherwise.
    canWrite:
      about.canWrite ?? ((about.joined ?? true) && !(about.archived ?? false)),
  });
  const find = (id: string) => {
    const found = stored.find((message) => message.id === id);
    if (!found) throw new ChatError(404, "not_found");
    return found;
  };

  function threadState(threadId: string) {
    const read = parts.get(threadId)?.get(ME);
    return read === undefined
      ? {
          readPosition: null,
          lastPosition: inPlace(threadId).length,
          unread: null,
          counts: false,
        }
      : stateOf(threadId, read);
  }
  function thread(threadId: string): ChatThread {
    const { id, name, kind, archived } = channel();
    return {
      id: threadId,
      channel: { id, name, kind, archived },
      message: shown(find(threadId)),
      ...threadState(threadId),
    };
  }
  const threads = () =>
    [...parts]
      .filter(([id, people]) => people.has(ME) && find(id).thread)
      .map(([id]) => thread(id))
      .sort((a, b) =>
        b.message.thread!.lastReplyAt.localeCompare(
          a.message.thread!.lastReplyAt,
        ),
      );
  /** What happened to a reply happened to its message as well. */
  function touch(threadId: string) {
    const root = find(threadId);
    const left = inPlace(threadId).filter(({ deletedAt }) => !deletedAt);
    root.seq = ++seq;
    root.revision += 1;
    root.thread =
      left.length === 0
        ? null
        : {
            replies: left.length,
            lastReplyAt: left.at(-1)!.createdAt,
            people: [...parts.get(threadId)!.keys()].map((id) => ({
              id,
              name: id,
            })),
          };
  }

  function reply(threadId: string, who: string, body: string, id?: string) {
    const position = inPlace(threadId).length + 1;
    const message = write(who, body, id ?? `${threadId}r${position}`, threadId);
    const people = parts.get(threadId) ?? new Map<string, number>();
    parts.set(threadId, people);
    const root = find(threadId).author.account!.id;
    if (!people.has(root)) people.set(root, who === root ? position : 0);
    if (!people.has(who)) people.set(who, position);
    touch(threadId);
    return message;
  }
  function write(
    who: string,
    body: string,
    id = `m${lastPosition + 1}`,
    threadId: string | null = null,
  ) {
    const message: Stored = {
      id,
      position: lastIn(threadId) + 1,
      seq: ++seq,
      author: {
        type: "account",
        tokenName: null,
        account: { id: who, name: who },
      } as Stored["author"],
      body,
      // Each later than the one before.
      createdAt: new Date(
        Date.UTC(2026, 0, 1) + (threadId ? seq * 1_000 : lastPosition + 1),
      ).toISOString(),
      editedAt: null,
      deletedAt: null,
      version: 1,
      ...{ threadId, revision: 1, thread: null, reactions: [] },
      ...{ links: linksIn(body), mentions: [], mentionedAgents: [], files: [] },
    };
    stored.push(message);
    if (threadId === null) lastPosition += 1;
    return shown(message);
  }
  function amend(id: string, body: string | null) {
    const message = find(id);
    message.body = body;
    message.links = linksIn(body);
    message.version += 1;
    message.revision += 1;
    message.seq = ++seq;
    if (body === null) message.files = [];
    if (body === null) message.deletedAt = "2026-01-01T00:00:00Z";
    else message.editedAt = "2026-01-01T00:00:00Z";
    if (body === null && message.threadId) touch(message.threadId);
    return shown(message);
  }

  /** By message and emoji, those who reacted. */
  const reacting = new Map<string, Set<string>>();
  function react(who: string, id: string, emoji: string, reacted: boolean) {
    const message = find(id);
    const key = `${id} ${emoji}`;
    const people = reacting.get(key) ?? new Set<string>();
    reacting.set(key, people);
    if (people.has(who) === reacted) return shown(message);
    if (reacted) people.add(who);
    else people.delete(who);
    const emojis = [...reacting.keys()].filter((one) =>
      one.startsWith(`${id} `),
    );
    message.reactions = emojis.flatMap((one) => {
      const all = [...reacting.get(one)!];
      return all.length === 0
        ? []
        : [
            {
              emoji: one.slice(id.length + 1),
              count: all.length,
              reacted: all.includes(ME),
              people: all.slice(0, 5).map((who) => ({ id: who, name: who })),
            },
          ];
    });
    message.revision += 1;
    message.seq = ++seq;
    return shown(message);
  }

  /** Answers as of the moment the request arrives, whenever the answer does. */
  const answer = async <T>(name: string, make: () => T): Promise<T> => {
    const fault = faults.get(name);
    if (fault) {
      await gates.get(name);
      throw fault;
    }
    const made = make();
    await gates.get(name);
    return made;
  };
  const written = (message: ChatMessage) => ({
    ...without(message, "body"),
    files: message.files.map((file) => without(file, "name")),
  });
  /** What is behind an id. The scan of what is new is not through. */
  const attach = (id: string, files: string[] = []) => {
    find(id).files = files.map((file) =>
      chatFile(file, { scanStatus: "pending", hasPreview: false }),
    );
    return shown(find(id));
  };
  /** Lets the account see something, as it is from now on. */
  function show(
    kind: ChatLinkTarget["kind"],
    id: string,
    title: string,
    status = "Offen",
  ) {
    objects.set(id, {
      ...{ kind, id, title, access: true, href: `/ziel/${id}` },
      ...{ place: "Website", symbol: null, picture: null },
      shortId: kind === "task" ? "WEB-1" : null,
      status:
        kind === "task" ? { name: status, color: "gray", mark: "open" } : null,
    });
  }

  const api = {
    channels: vi.fn(() =>
      answer("channels", () =>
        isConversationKind(about.kind ?? "") ? [] : [channel()],
      ),
    ),
    conversations: vi.fn<ChatApi["conversations"]>(() =>
      answer("conversations", () => {
        const { unread } = state();
        const isListed =
          isConversationKind(about.kind ?? "") &&
          !about.hidden &&
          inPlace(null).length > 0;
        const lastMessageAt = inPlace(null).at(-1)?.createdAt ?? null;
        return {
          conversations: isListed ? [{ ...channel(), lastMessageAt }] : [],
          hasMore: false,
          unread: isListed ? unread : 0,
        };
      }),
    ),
    converse: vi.fn<ChatApi["converse"]>(() => answer("converse", channel)),
    channel: vi.fn(() => answer("channel", channel)),
    messages: vi.fn(
      (
        _id: string,
        {
          limit,
          before = Infinity,
          after,
        }: { limit: number; before?: number; after?: number },
        threadId: string | null = null,
      ) =>
        answer(threadId ? "thread" : "messages", () => {
          const all = inPlace(threadId);
          const split = all.findIndex(({ position }) =>
            after === undefined ? position >= before : position > after,
          );
          const at = split < 0 ? all.length : split;
          const [from, to] =
            after === undefined
              ? [Math.max(0, at - limit), at]
              : [at, Math.min(at + limit, all.length)];
          return {
            messages: all.slice(from, to).map(shown),
            changesCursor: `${epoch}:${seq}`,
            hasOlder: from > 0,
            hasNewer: to < all.length,
          };
        }),
    ),
    changes: vi.fn(
      (_id: string, after: string, threadId: string | null = null) =>
        answer("changes", () => {
          const [of, from] = after.split(":").map(Number);
          if (of !== epoch) throw new ChatError(410, "cursor_expired");
          const open = inPlace(threadId)
            .filter((message) => message.seq > from!)
            .sort((a, b) => a.seq - b.seq);
          const items = open.slice(0, 100);
          const hasMore = open.length > 100;
          return {
            messages: items.map(shown),
            cursor: `${epoch}:${hasMore ? items.at(-1)!.seq : seq}`,
            hasMore,
            expiredBefore: threadId === null ? expiredBefore : null,
          };
        }),
    ),
    retention: vi.fn(() => answer("retention", () => retention)),
    hide: vi.fn<ChatApi["hide"]>((_id, hidden) =>
      answer("hide", () => {
        Object.assign(about, { hidden });
        return null;
      }),
    ),
    notify: vi.fn<ChatApi["notify"]>((_id, notify) =>
      answer("notify", () => {
        Object.assign(about, { notify, counts: notify !== "muted" });
        return null;
      }),
    ),
    switchPlace: vi.fn<ChatApi["switchPlace"]>(() =>
      answer("switchPlace", () => null),
    ),
    join: vi.fn(() =>
      answer("join", () => {
        Object.assign(about, { joined: true });
        return null;
      }),
    ),
    members: vi.fn<ChatApi["members"]>(
      (_id, { text = "", cursor = null } = {}) =>
        answer("members", () => {
          const found = members.filter(({ name }) =>
            name.toLowerCase().includes(text.toLowerCase()),
          );
          const end = Number(cursor) + MEMBERS_PER_PAGE;
          return {
            data: found.slice(Number(cursor), end),
            nextCursor: end < found.length ? String(end) : null,
          };
        }),
    ),
    linkable: vi.fn<ChatApi["linkable"]>((text) =>
      answer("linkable", () =>
        [...objects.values()].flatMap((one) =>
          one.access && one.title.includes(text)
            ? [
                {
                  ...{ kind: one.kind, id: one.id, title: one.title },
                  ...{ shortId: one.shortId, symbol: null, section: null },
                  ...{ workspace: { id: "w", name: "Weingut" }, parent: null },
                  place: { id: "p1", kind: "project", name: "Website" },
                } as ShownHit,
              ]
            : [],
        ),
      ),
    ),
    /** Those that hold the text, the last one first. */
    find: vi.fn<ChatApi["find"]>((channelId, text) =>
      answer("find", () => ({
        hits: stored
          .filter(({ body }) => body?.includes(text))
          .reverse()
          .map(
            ({ id, body, author, threadId, createdAt }) =>
              ({
                ...{ kind: "message", id, title: "Runde", deletion: null },
                ...{ workspace: { id: "w", name: "Weingut" }, place: null },
                excerpt: { text: body, matches: [] },
                person: author,
                message: {
                  channel: {
                    ...{ id: channelId, name: "Runde" },
                    ...{ kind: "open", archived: false },
                  },
                  threadId,
                  sentAt: createdAt,
                },
              }) as unknown as ShownHit,
          ),
        hasMore: false,
      })),
    ),
    linkTargets: vi.fn<ChatApi["linkTargets"]>((targets) =>
      answer("linkTargets", () =>
        targets.map(
          ({ kind, id }) => objects.get(id) ?? { kind, id, access: false },
        ),
      ),
    ),
    taskProjects: vi.fn<ChatApi["taskProjects"]>(() =>
      answer("taskProjects", () => projects),
    ),
    makeTask: vi.fn<ChatApi["makeTask"]>((_channel, id, projectId) =>
      answer("makeTask", () => {
        const message = find(id);
        if (message.links.some(({ madeHere }) => madeHere)) {
          throw new ChatError(409, "task_exists");
        }
        const taskId = `${objects.size}`.padStart(8, "0") + TASK_END;
        show("task", taskId, message.body!);
        message.links = [
          ...message.links,
          { kind: "task", id: taskId, madeHere: true },
        ];
        message.revision += 1;
        message.seq = ++seq;
        return { id: taskId, projectId, message: written(shown(message)) };
      }),
    ),
    page: vi.fn<ChatApi["page"]>(() =>
      answer("page", () => ({ data: [channel()], nextCursor: null })),
    ),
    create: vi.fn<ChatApi["create"]>((input) =>
      answer("create", () => ({ ...channel(), id: "new", ...input })),
    ),
    update: vi.fn<ChatApi["update"]>((_id, { version, ...change }) =>
      answer("update", () => {
        if (version !== channel().version) {
          throw new ChatError(409, "version_conflict");
        }
        Object.assign(about, change, { version: version + 1 });
        return channel();
      }),
    ),
    trash: vi.fn<ChatApi["trash"]>(() => answer("trash", () => null)),
    leave: vi.fn<ChatApi["leave"]>(() =>
      answer("leave", () => {
        Object.assign(about, { joined: false });
        return null;
      }),
    ),
    trashed: vi.fn<ChatApi["trashed"]>(() =>
      answer("trashed", () => ({ data: [], nextCursor: null })),
    ),
    restore: vi.fn<ChatApi["restore"]>(() => answer("restore", channel)),
    writableAgents: vi.fn<ChatApi["writableAgents"]>(() =>
      answer("writableAgents", () => agents.writable),
    ),
    mentionableAgents: vi.fn<ChatApi["mentionableAgents"]>((_id, text) =>
      answer("mentionableAgents", () =>
        agents.mentionable.filter(({ name }) =>
          name.toLowerCase().includes(text.toLowerCase()),
        ),
      ),
    ),
    converseWithAgent: vi.fn<ChatApi["converseWithAgent"]>(() =>
      answer("converseWithAgent", channel),
    ),
    candidates: vi.fn<ChatApi["candidates"]>((_id, search) =>
      answer("candidates", () =>
        agents.writable.flatMap(({ id, name }) =>
          name.toLowerCase().includes(search.toLowerCase())
            ? [{ id, name, agent: true as const }]
            : [],
        ),
      ),
    ),
    invite: vi.fn<ChatApi["invite"]>(() => answer("invite", () => null)),
    setManages: vi.fn<ChatApi["setManages"]>(() =>
      answer("setManages", () => null),
    ),
    removeMember: vi.fn<ChatApi["removeMember"]>(() =>
      answer("removeMember", () => null),
    ),
    message: vi.fn((_channel: string, id: string) =>
      answer("message", () => shown(find(id))),
    ),
    write: vi.fn(
      (
        _id: string,
        { id, body, files }: { id: string; body: string; files?: string[] },
        threadId: string | null = null,
      ) =>
        answer("write", () =>
          written(
            stored.some((message) => message.id === id)
              ? shown(find(id))
              : attach(
                  (threadId
                    ? reply(threadId, ME, body, id)
                    : write(ME, body, id)
                  ).id,
                  files,
                ),
          ),
        ),
    ),
    change: vi.fn(
      (_id: string, id: string, change: { version: number; body: string }) =>
        answer("change", () => {
          if (find(id).version !== change.version) {
            throw new ChatError(409, "version_conflict");
          }
          return written(amend(id, change.body));
        }),
    ),
    filesUrl: () => "/files",
    storeFile: vi.fn<ChatApi["storeFile"]>(() =>
      answer("storeFile", () => ({ id: "copy" })),
    ),
    remove: vi.fn((_id: string, id: string, version: number) =>
      answer("remove", () => {
        if (find(id).version !== version) {
          throw new ChatError(409, "version_conflict");
        }
        return written(amend(id, null));
      }),
    ),
    react: vi.fn(
      (_channel: string, id: string, emoji: string, reacted: boolean) =>
        answer("react", () => written(react(ME, id, emoji, reacted))),
    ),
    reactors: vi.fn((_channel: string, id: string, emoji: string) =>
      answer("reactors", () =>
        [...(reacting.get(`${id} ${emoji}`) ?? [])].map((who) => ({
          id: who,
          name: who,
        })),
      ),
    ),
    read: vi.fn((_id: string, position: number) =>
      answer("read", () => {
        readPosition = Math.max(readPosition, position);
        return state();
      }),
    ),
    thread: vi.fn((_id: string, threadId: string) =>
      answer("thread", () => thread(threadId)),
    ),
    readThread: vi.fn((_id: string, threadId: string, position: number) =>
      answer("readThread", () => {
        const people = parts.get(threadId);
        const before = people?.get(ME);
        if (before !== undefined) people!.set(ME, Math.max(before, position));
        return threadState(threadId);
      }),
    ),
    threads: vi.fn((cursor: string | null) =>
      answer("threads", () => {
        const from = Number(cursor ?? 0);
        const all = threads();
        return {
          data: all.slice(from, from + 25),
          nextCursor: all.length > from + 25 ? String(from + 25) : null,
        };
      }),
    ),
    threadStates: vi.fn(() =>
      answer("threadStates", () => ({
        data: threads().map((one) => without(one, "message")),
        nextCursor: null,
        unread: threads().reduce((sum, { unread }) => sum + unread!, 0),
      })),
    ),
  } satisfies ChatApi;

  for (let i = 0; i < filled; i++) write("anna", `Text ${i + 1}`);

  return {
    api,
    /** Who is in the channel. */
    members,
    agents,
    write,
    reply,
    amend,
    react,
    show,
    hide: (id: string) => void objects.delete(id),
    setProjects: (now: typeof projects) => void (projects = now),
    threadState,
    get: (id: string) => shown(find(id)),
    state,
    channel,
    become: (now: Partial<ChatChannel>) => void Object.assign(about, now),
    count: (threadId: string | null = null) => inPlace(threadId).length,
    readTo(position: number) {
      readPosition = position;
    },
    /** As after a backup was restored. */
    restore() {
      epoch += 1;
    },
    /** What is over before the moment is gone, with its thread, and the workspace keeps messages so long now. */
    expire(before: string) {
      expiredBefore = before;
      seq += 1;
      for (const root of inPlace(null)) {
        if ((root.thread?.lastReplyAt ?? root.createdAt) >= before) continue;
        for (const one of [root, ...inPlace(root.id)]) {
          stored.splice(stored.indexOf(one), 1);
        }
        parts.delete(root.id);
      }
      return {
        channelId: CHANNEL,
        changesCursor: `${epoch}:${seq}`,
        message: null,
      };
    },
    keep: (now: Omit<ChatRetention, "version">) =>
      void (retention = { ...now, version: retention.version + 1 }),
    /** Holds back answers of this kind until the returned function is called. */
    hold(name: keyof ChatApi): () => void {
      let release = () => {};
      gates.set(name, new Promise((resolve) => (release = resolve)));
      return () => {
        gates.delete(name);
        release();
      };
    },
    fail(name: keyof ChatApi, status: number | null, field?: string) {
      if (status === null) faults.delete(name);
      else faults.set(name, new ChatError(status, null, field));
    },
    /** The files of a message as they are from now on. */
    setFiles(id: string, files: ChatFile[]) {
      const message = find(id);
      message.files = files;
      message.revision += 1;
      message.seq = ++seq;
      return shown(message);
    },
    /** The event of the stream for a message as it is now. */
    event: (message: ChatMessage) => ({
      channelId: CHANNEL,
      changesCursor: `${epoch}:${seq}`,
      message,
    }),
    /** The events for something that happened to a reply, in their order. */
    replyEvents: (reply: ChatMessage): [string, object][] => {
      const threadId = reply.threadId!;
      const about = { channelId: CHANNEL, changesCursor: `${epoch}:${seq}` };
      const now = threadState(threadId);
      return [
        ["chat_reply", { ...about, threadId, message: reply }],
        ["chat", { ...about, message: shown(find(threadId)) }],
        ...(now.readPosition === null
          ? []
          : ([["chat_thread", { channelId: CHANNEL, threadId, ...now }]] as [
              string,
              object,
            ][])),
      ];
    },
  };
}
