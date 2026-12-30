// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatError, type ChatChannel } from "./api";
import { CONVERSATIONS } from "./channel-list";
import { FakeSource, fakeChat, ME } from "./test-chat";
import { createChat } from "./workspace-chat";

let ends: (() => void)[] = [];
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const source = () => FakeSource.all.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  FakeSource.all = [];
  sessionStorage.clear();
});
afterEach(() => {
  for (const end of ends) end();
  ends = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Talk = {
  id: string;
  /** Whether the one who wrote is somebody else, by position. */
  messages: { at: string; isOther: boolean }[];
  read: number;
  hiddenThrough: number | null;
};
let workspaces = 0;

/** A server with direct conversations alone, with its rules, and a tab that follows it. */
async function start(count: number) {
  const talks = new Map<string, Talk>();
  let clock = Date.UTC(2026, 0, 1);
  const stateOf = ({ messages, read, hiddenThrough }: Talk) => ({
    lastPosition: messages.length,
    readPosition: read,
    unread: messages.slice(read).filter(({ isOther }) => isOther).length,
    hidden: hiddenThrough !== null && messages.length <= hiddenThrough,
  });
  const base = fakeChat();
  const channelOf = (talk: Talk): ChatChannel => ({
    ...base.channel(),
    id: talk.id,
    name: `Person ${talk.id}`,
    kind: "direct",
    person: { id: `p${talk.id}`, name: `Person ${talk.id}`, deleted: false },
    memberCount: null,
    ...stateOf(talk),
  });
  const listed = () =>
    [...talks.values()]
      .filter((talk) => talk.messages.length > 0 && !stateOf(talk).hidden)
      .sort((a, b) =>
        b.messages.at(-1)!.at.localeCompare(a.messages.at(-1)!.at),
      );
  const unread = () =>
    listed().reduce((sum, talk) => sum + stateOf(talk).unread, 0);
  const { api } = base;
  api.channels.mockImplementation(async () => []);
  api.channel.mockImplementation((async (id: string) => {
    const talk = talks.get(id);
    if (!talk) throw new ChatError(404);
    return channelOf(talk);
  }) as never);
  api.conversations.mockImplementation(async (size) => ({
    conversations: listed()
      .slice(0, size)
      .map((talk) => ({
        ...channelOf(talk),
        lastMessageAt: talk.messages.at(-1)!.at,
      })),
    hasMore: listed().length > size,
    unread: unread(),
  }));
  api.hide.mockImplementation(async (id, hidden) => {
    const talk = talks.get(id)!;
    talk.hiddenThrough = hidden ? talk.messages.length : null;
    tellRead(talk);
    return null;
  });

  const tellRead = (talk: Talk) =>
    source().send("chat_read", { channelId: talk.id, ...stateOf(talk) });
  function write(id: string, isOther = true, tells = true) {
    const talk = talks.get(id) ?? {
      ...{ id, messages: [], read: 0, hiddenThrough: null },
    };
    const isNew = talk.messages.length === 0;
    talks.set(id, talk);
    clock += 1_000;
    const at = new Date(clock).toISOString();
    talk.messages.push({ at, isOther });
    const position = talk.messages.length;
    if (!isOther) talk.read = position;
    if (!tells) return;
    if (isNew) {
      source().send("change", {
        ...{ type: "chat_channel", id, projectId: null },
        kind: "access_gained",
      });
    }
    source().send("chat", {
      channelId: id,
      changesCursor: `0:${position}`,
      message: {
        ...base.write(isOther ? "anna" : ME, "Hallo", `${id}-${position}`),
        position,
        createdAt: at,
      },
    });
    if (!isOther) tellRead(talk);
  }
  for (let i = 0; i < count; i++) write(`${i}`, true, false);

  const chat = createChat(`list${++workspaces}`, ME, api);
  ends.push(chat.start());
  source().send("cursor", {}, "1");
  await wait();
  const shown = () => chat.channels.snapshot();
  return {
    api,
    chat,
    write,
    talks,
    names: () => shown().conversations.map(({ id }) => id),
    unread: () => shown().unread,
    read(id: string) {
      const talk = talks.get(id)!;
      talk.read = talk.messages.length;
      tellRead(talk);
    },
    hide: (id: string, hidden: boolean) => api.hide(id, hidden),
    reconnect() {
      source().onerror!();
      source().send("cursor", {}, "2");
    },
    /** What the server would answer now. */
    truth: (size: number) => ({
      names: listed()
        .slice(0, size)
        .map(({ id }) => id),
      unread: unread(),
      hasMore: listed().length > size,
    }),
    state: () => ({
      names: shown().conversations.map(({ id }) => id),
      unread: shown().unread,
      hasMore: shown().hasMoreConversations,
    }),
  };
}

describe("the direct conversations", () => {
  it("are listed with the latest ones first, never all at once, and all counted", async () => {
    const { api, chat, names, unread } = await start(40);
    expect(names()).toHaveLength(CONVERSATIONS);
    expect(names()[0]).toBe("39");
    expect(chat.channels.snapshot().channels).toEqual([]);
    expect(unread()).toBe(40);
    expect(chat.unread.snapshot()).toBe(40);
    chat.moreConversations();
    await wait();
    expect(names()).toHaveLength(2 * CONVERSATIONS);
    chat.moreConversations();
    await wait();
    expect(names()).toHaveLength(40);
    expect(chat.channels.snapshot().hasMoreConversations).toBe(false);
    const sizes = api.conversations.mock.calls.map(([size]) => size);
    expect([...new Set(sizes)]).toEqual([
      CONVERSATIONS,
      2 * CONVERSATIONS,
      3 * CONVERSATIONS,
    ]);
  });

  it("follow the stream without another request, once they are listed", async () => {
    const { api, names, unread, write, read } = await start(5);
    api.conversations.mockClear();
    write("1");
    expect(names()[0]).toBe("1");
    expect(unread()).toBe(6);
    read("1");
    expect(unread()).toBe(4);
    await wait(1_000);
    expect(api.conversations).not.toHaveBeenCalled();
    expect(api.channel).not.toHaveBeenCalled();
  });

  it("do not count while they are muted, whatever comes", async () => {
    const { unread, write } = await start(5);
    const choose = (notify: "all" | "muted", unread: number) =>
      source().send("chat_read", {
        ...{ channelId: "1", readPosition: 0, lastPosition: unread, unread },
        ...{ hidden: false, notify, counts: notify === "all" },
      });
    choose("muted", 1);
    expect(unread()).toBe(4);
    write("1");
    expect(unread()).toBe(4);
    choose("all", 2);
    expect(unread()).toBe(6);
  });

  it("show a new one and one from further down with their message", async () => {
    const { names, unread, write } = await start(40);
    write("new");
    write("3");
    await wait(1_000);
    expect(names().slice(0, 3)).toEqual(["3", "new", "39"]);
    expect(names()).toHaveLength(CONVERSATIONS);
    expect(unread()).toBe(42);
  });

  it("are hidden until the next message, on every device", async () => {
    const { names, unread, write, hide } = await start(3);
    await hide("1", true);
    expect(names()).toEqual(["2", "0"]);
    expect(unread()).toBe(2);
    write("1");
    expect(names()).toEqual(["1", "2", "0"]);
    // What was unread before counts again.
    expect(unread()).toBe(4);
    await hide("0", true);
    await hide("0", false);
    await wait(1_000);
    expect(names()).toEqual(["1", "2", "0"]);
  });

  it("show one that is open but further down only by its message, and count it once", async () => {
    const { chat, names, unread, write } = await start(40);
    const conversation = chat.open(await chat.api.channel("2"));
    ends.push(conversation.close);
    await wait(1_000);
    expect(names()).not.toContain("2");
    expect(unread()).toBe(40);
    write("2");
    expect(names()[0]).toBe("2");
    expect(unread()).toBe(41);
  });

  it("agree with the server after anything that happens in any order", async () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    const { chat, write, read, hide, reconnect, truth, state, talks } =
      await start(30);
    let size = CONVERSATIONS;
    for (let step = 0; step < 400; step++) {
      const id = `${random(45)}`;
      const talk = talks.get(id);
      const what = random(12);
      if (what < 5) write(id, random(4) > 0);
      else if (what < 7 && talk) read(id);
      else if (what < 9 && talk) await hide(id, random(3) > 0);
      else if (what === 9) {
        for (let n = 0; n < 3; n++) write(`${random(45)}`, true, false);
        reconnect();
      } else if (what === 10 && random(8) === 0) {
        size += CONVERSATIONS;
        chat.moreConversations();
      } else if (what === 11 && talk) {
        ends.push(chat.open(await chat.api.channel(id)).close);
      }
      // Sometimes several things happen before an answer comes.
      if (random(3) === 0) {
        await wait(1_000);
        expect(state(), `step ${step}`).toEqual(truth(size));
      }
    }
  });
});
