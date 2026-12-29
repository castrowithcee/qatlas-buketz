import { vi } from "vitest";
import {
  ChatError,
  type ChatApi,
  type ChatChannel,
  type ChatMessage,
} from "./api";

/** The other side of the chat for the tests: one channel, with the rules of the server. */

export const ME = "me";
export const CHANNEL = "c";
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

export function fakeChat(filled = 0) {
  const stored: Stored[] = [];
  let seq = 0;
  let readPosition = 0;
  /** Of the cursors before a restored backup. */
  let epoch = 0;
  /** What the channel is, apart from its messages. */
  const about: Partial<ChatChannel> = {};
  /** Requests by name that wait, or fail. */
  const gates = new Map<string, Promise<void>>();
  const faults = new Map<string, ChatError>();

  const without = <T extends object, K extends keyof T>(from: T, key: K) => {
    const rest: Omit<T, K> & Partial<T> = { ...from };
    delete rest[key];
    return rest as Omit<T, K>;
  };
  const shown = (message: Stored): ChatMessage => without(message, "seq");
  const unread = () =>
    stored.filter(
      ({ position, author, deletedAt }) =>
        position > readPosition && author.account!.id !== ME && !deletedAt,
    ).length;
  const state = () => ({
    readPosition,
    lastPosition: stored.length,
    unread: unread(),
  });
  const channel = (): ChatChannel => ({
    id: CHANNEL,
    name: "Team",
    kind: "open",
    general: false,
    description: "",
    archived: false,
    place: null,
    guests: null,
    joined: true,
    canManage: false,
    hidden: false,
    memberCount: 2,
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

  function write(who: string, body: string, id = `m${stored.length + 1}`) {
    const message: Stored = {
      id,
      position: stored.length + 1,
      seq: ++seq,
      author: {
        type: "account",
        tokenName: null,
        account: { id: who, name: who },
      } as Stored["author"],
      body,
      createdAt: "2026-01-01T00:00:00Z",
      editedAt: null,
      deletedAt: null,
      version: 1,
    };
    stored.push(message);
    return shown(message);
  }
  function amend(id: string, body: string | null) {
    const message = find(id);
    message.body = body;
    message.version += 1;
    message.seq = ++seq;
    if (body === null) message.deletedAt = "2026-01-01T00:00:00Z";
    else message.editedAt = "2026-01-01T00:00:00Z";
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
  const written = (message: ChatMessage) => without(message, "body");

  const api = {
    channels: vi.fn(() => answer("channels", () => [channel()])),
    channel: vi.fn(() => answer("channel", channel)),
    messages: vi.fn(
      (
        _id: string,
        { limit, before = Infinity }: { limit: number; before?: number },
      ) =>
        answer("messages", () => ({
          messages: stored
            .filter(({ position }) => position < before)
            .slice(-limit)
            .map(shown),
          changesCursor: `${epoch}:${seq}`,
        })),
    ),
    changes: vi.fn((_id: string, after: string) =>
      answer("changes", () => {
        const [of, from] = after.split(":").map(Number);
        if (of !== epoch) throw new ChatError(410, "cursor_expired");
        const open = stored
          .filter((message) => message.seq > from!)
          .sort((a, b) => a.seq - b.seq);
        const items = open.slice(0, 100);
        const hasMore = open.length > 100;
        return {
          messages: items.map(shown),
          cursor: `${epoch}:${hasMore ? items.at(-1)!.seq : seq}`,
          hasMore,
        };
      }),
    ),
    hide: vi.fn<ChatApi["hide"]>((_id, hidden) =>
      answer("hide", () => {
        Object.assign(about, { hidden });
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
    members: vi.fn(() =>
      answer("members", () => [
        { id: "anna", name: "Anna Muster", external: false, manages: false },
        { id: ME, name: "Mira", external: false, manages: true },
      ]),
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
    invite: vi.fn<ChatApi["invite"]>(() => answer("invite", () => null)),
    setManages: vi.fn<ChatApi["setManages"]>(() =>
      answer("setManages", () => null),
    ),
    removeMember: vi.fn<ChatApi["removeMember"]>(() =>
      answer("removeMember", () => null),
    ),
    candidates: vi.fn<ChatApi["candidates"]>(() =>
      answer("candidates", () => [
        { id: "gast", name: "Gabi Gast", external: true },
      ]),
    ),
    message: vi.fn((_channel: string, id: string) =>
      answer("message", () => shown(find(id))),
    ),
    write: vi.fn((_id: string, message: { id: string; body: string }) =>
      answer("write", () =>
        written(
          stored.some(({ id }) => id === message.id)
            ? shown(find(message.id))
            : write(ME, message.body, message.id),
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
    remove: vi.fn((_id: string, id: string, version: number) =>
      answer("remove", () => {
        if (find(id).version !== version) {
          throw new ChatError(409, "version_conflict");
        }
        return written(amend(id, null));
      }),
    ),
    read: vi.fn((_id: string, position: number) =>
      answer("read", () => {
        readPosition = Math.max(readPosition, position);
        return state();
      }),
    ),
  } satisfies ChatApi;

  for (let i = 0; i < filled; i++) write("anna", `Text ${i + 1}`);

  return {
    api,
    write,
    amend,
    state,
    channel,
    become: (now: Partial<ChatChannel>) => void Object.assign(about, now),
    count: () => stored.length,
    readTo(position: number) {
      readPosition = position;
    },
    /** As after a backup was restored. */
    restore() {
      epoch += 1;
    },
    /** Holds back answers of this kind until the returned function is called. */
    hold(name: keyof ChatApi): () => void {
      let release = () => {};
      gates.set(name, new Promise((resolve) => (release = resolve)));
      return () => {
        gates.delete(name);
        release();
      };
    },
    fail(name: keyof ChatApi, status: number | null) {
      if (status === null) faults.delete(name);
      else faults.set(name, new ChatError(status));
    },
    /** The event of the stream for a message as it is now. */
    event: (message: ChatMessage) => ({
      channelId: CHANNEL,
      changesCursor: `${epoch}:${seq}`,
      message,
    }),
  };
}
