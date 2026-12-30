// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "./api";
import type { Conversation } from "./conversation";
import { READ_MS } from "./reads";
import { CHANNEL, FakeSource, fakeChat, ME } from "./test-chat";
import { createChat, type WorkspaceChat } from "./workspace-chat";

let ends: (() => void)[];
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const source = () => FakeSource.all.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  FakeSource.all = [];
  sessionStorage.clear();
  ends = [];
});
afterEach(() => {
  for (const end of ends) end();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Server = ReturnType<typeof fakeChat>;
let workspaces = 0;
async function start(server: Server) {
  const chat = createChat(`threads${++workspaces}`, ME, server.api);
  ends.push(chat.start());
  source().send("cursor", {}, "1");
  await wait();
  return chat;
}
async function openThread(
  chat: WorkspaceChat,
  server: Server,
  threadId = "m1",
  messageId?: string,
): Promise<Conversation> {
  const conversation = chat.openThread(server.channel(), threadId, {
    messageId,
  });
  ends.push(conversation.close);
  await wait();
  return conversation;
}
/** Tells of what happened to a reply, as the stream does. */
function tell(server: Server, reply: ChatMessage) {
  for (const [type, data] of server.replyEvents(reply)) {
    source().send(type, data);
  }
}
const texts = (conversation: Conversation) =>
  conversation.snapshot().messages.map(({ body }) => body);
const positions = (conversation: Conversation) =>
  conversation.snapshot().messages.map(({ position }) => position);

describe("a thread", () => {
  it("holds the replies apart from the channel, which only counts them", async () => {
    const server = fakeChat(2);
    server.readTo(2);
    const chat = await start(server);
    const channel = chat.open(server.channel());
    ends.push(channel.close);
    const thread = await openThread(chat, server);
    expect(thread.snapshot()).toMatchObject({
      status: "ready",
      root: { id: "m1" },
      messages: [],
      atEnd: true,
      hasOlder: false,
    });
    tell(server, server.reply("m1", "tom", "eins"));
    tell(server, server.reply("m1", "tom", "zwei"));
    expect(texts(thread)).toEqual(["eins", "zwei"]);
    expect(thread.snapshot().root!.thread!.replies).toBe(2);
    expect(texts(channel)).toEqual(["Text 1", "Text 2"]);
    // The version of the message is still the same.
    expect(channel.snapshot().messages[0]).toMatchObject({
      version: 1,
      thread: { replies: 2, people: [{ id: "anna" }, { id: "tom" }] },
    });
    // A page that is older does not take that back.
    source().send("chat", {
      ...server.event({ ...server.get("m1"), revision: 1, thread: null }),
    });
    expect(channel.snapshot().messages[0]!.thread).not.toBeNull();
    expect(chat.channels.snapshot().unread).toBe(0);
  });

  it("loads a long one page by page and leads to one of its replies", async () => {
    const server = fakeChat(1);
    for (let i = 1; i <= 200; i++) server.reply("m1", "tom", `Antwort ${i}`);
    const chat = await start(server);
    const thread = await openThread(chat, server);
    expect(positions(thread)).toHaveLength(50);
    expect(thread.snapshot().hasOlder).toBe(true);
    expect(await thread.jumpTo("m1r20")).toBe("shown");
    expect(positions(thread)).toContain(20);
    expect(positions(await openThread(chat, server, "m1", "m1r100"))).toContain(
      100,
    );
    // Each only where it stands.
    expect(await thread.jumpTo("m1")).toBe("gone");
    const channel = chat.open(server.channel(), { messageId: "m1r20" });
    ends.push(channel.close);
    await wait();
    expect(texts(channel)).toEqual(["Text 1"]);
    expect(await channel.jumpTo("m1r20")).toBe("gone");
  });

  it("stays when its first message is deleted or changed", async () => {
    const server = fakeChat(1);
    server.reply("m1", "tom", "eins");
    const chat = await start(server);
    const thread = await openThread(chat, server);
    source().send("chat", server.event(server.amend("m1", null)));
    expect(thread.snapshot().root!.body).toBeNull();
    expect(texts(thread)).toEqual(["eins"]);
  });

  it("is changed and deleted from in the same way as a channel", async () => {
    const server = fakeChat();
    server.write(ME, "Meine");
    server.reply("m1", ME, "Antwort");
    const thread = await openThread(await start(server), server);
    const { root, messages } = thread.snapshot();
    expect(await thread.change(root!, "Anders")).toEqual({ status: "done" });
    expect(await thread.remove(messages[0]!)).toEqual({ status: "done" });
    expect(thread.snapshot().root!.body).toBe("Anders");
    expect(texts(thread)).toEqual([null]);
  });

  it("catches up with its replies and its first message after an interruption", async () => {
    const server = fakeChat(1);
    server.reply("m1", "tom", "eins");
    const thread = await openThread(await start(server), server);
    source().onerror!();
    server.reply("m1", "tom", "zwei");
    server.amend("m1r1", null);
    server.amend("m1", "Anders");
    source().send("cursor", {}, "2");
    await wait();
    expect(texts(thread)).toEqual([null, "zwei"]);
    expect(thread.snapshot().root).toMatchObject({
      body: "Anders",
      thread: { replies: 1 },
    });
  });

  it("follows a hint, for whoever is not in the channel", async () => {
    const server = fakeChat(1);
    const thread = await openThread(await start(server), server);
    const reply = server.reply("m1", "tom", "eins");
    source().send("chat", { ...server.event(reply), message: null });
    await wait(300);
    expect(texts(thread)).toEqual(["eins"]);
  });

  it("is not there without its message", async () => {
    const thread = await openThread(
      await start(fakeChat(1)),
      fakeChat(1),
      "none",
    );
    expect(thread.snapshot().status).toBe("gone");
  });
});

describe("a reply on its way", () => {
  it("goes to its thread, and what failed is kept apart from the channel", async () => {
    const server = fakeChat(2);
    const chat = await start(server);
    const thread = await openThread(chat, server);
    server.fail("write", 0);
    chat.draft(CHANNEL).write("im Channel");
    chat.draft(CHANNEL, null, "m1").write("im Thread");
    thread.send("eins");
    await wait();
    const outgoing = (one: Conversation) =>
      one.snapshot().outgoing.map(({ body, state }) => [body, state]);
    expect(outgoing(thread)).toEqual([["eins", "failed"]]);
    const channel = chat.open(server.channel());
    ends.push(channel.close);
    expect(outgoing(channel)).toEqual([]);
    expect(outgoing(await openThread(chat, server, "m2"))).toEqual([]);
    // As after a reload.
    const later = await start(server);
    const again = await openThread(later, server);
    expect(later.draft(CHANNEL).read()).toBe("im Channel");
    expect(later.draft(CHANNEL, null, "m1").read()).toBe("im Thread");
    expect(outgoing(again)).toEqual([["eins", "failed"]]);
    server.fail("write", null);
    again.resend();
    await wait();
    expect(texts(again)).toEqual(["eins"]);
    expect(server.count("m1")).toBe(1);
    expect(server.count()).toBe(2);
  });

  it("is offered with everything else once the channel is gone", async () => {
    const server = fakeChat(1);
    const chat = await start(server);
    const thread = await openThread(chat, server);
    chat.draft(CHANNEL).write("im Channel");
    server.fail("write", 404);
    thread.send("zu spät");
    await wait();
    expect(
      chat
        .takeTexts(CHANNEL)
        .map(({ text }) => text)
        .sort(),
    ).toEqual(["im Channel", "zu spät"]);
    expect(sessionStorage).toHaveLength(0);
  });
});

describe("what is unread in threads", () => {
  /** A message of the account with two replies of somebody else. */
  function answered() {
    const server = fakeChat();
    server.write(ME, "Frage");
    server.write("anna", "Andere");
    server.readTo(2);
    server.reply("m1", "tom", "eins");
    server.reply("m1", "tom", "zwei");
    return server;
  }

  it("counts with the channels, and only where the account takes part", async () => {
    const server = answered();
    server.reply("m2", "tom", "nicht beteiligt");
    const chat = await start(server);
    expect(chat.threads.snapshot()).toEqual({
      unread: 2,
      byId: new Map([["m1", 2]]),
    });
    expect(chat.channels.snapshot().unread).toBe(0);
    expect(chat.unread.snapshot()).toBe(2);
    tell(server, server.reply("m1", "tom", "drei"));
    tell(server, server.reply("m2", "tom", "vier"));
    source().send("chat", server.event(server.write("anna", "Neu")));
    expect(chat.unread.snapshot()).toBe(4);
    tell(server, server.amend("m1r3", null));
    expect(chat.unread.snapshot()).toBe(3);
  });

  it("is read by what was seen there, and nothing in the channel is", async () => {
    const server = answered();
    const chat = await start(server);
    source().send("chat", server.event(server.write("anna", "Neu")));
    const thread = await openThread(chat, server);
    expect(thread.snapshot().newFrom).toBe("m1r1");
    thread.seen(1);
    await wait(READ_MS);
    expect(server.api.readThread.mock.calls).toEqual([[CHANNEL, "m1", 1]]);
    expect(chat.threads.snapshot().unread).toBe(1);
    thread.seen(2);
    // At once here, the server hears of it later.
    expect(chat.threads.snapshot().unread).toBe(0);
    await wait(READ_MS);
    expect(server.threadState("m1")).toMatchObject({ unread: 0 });
    expect(chat.unread.snapshot()).toBe(1);
    expect(server.api.read).not.toHaveBeenCalled();
    await wait(1_000);
    expect(chat.unread.snapshot()).toBe(1);
  });

  it("is no longer new once it was read on another device", async () => {
    const server = answered();
    const chat = await start(server);
    await server.api.readThread(CHANNEL, "m1", 2);
    source().send("chat_thread", {
      ...{ channelId: CHANNEL, threadId: "m1" },
      ...server.threadState("m1"),
    });
    expect(chat.unread.snapshot()).toBe(0);
  });

  it("does not stay for the first reply to an own message, when it was in sight before the account took part", async () => {
    const server = fakeChat();
    server.write(ME, "Frage");
    server.readTo(1);
    const chat = await start(server);
    const thread = await openThread(chat, server);
    const [reply, ...rest] = server.replyEvents(
      server.reply("m1", "tom", "eins"),
    );
    source().send(...reply!);
    thread.seen(1);
    for (const event of rest) source().send(...event);
    expect(chat.unread.snapshot()).toBe(0);
    await wait(READ_MS);
    expect(server.threadState("m1")).toMatchObject({ readPosition: 1 });
    expect(chat.unread.snapshot()).toBe(0);
  });

  it("is right again when a thread nobody knew of comes, or the server refuses", async () => {
    const server = answered();
    const chat = await start(server);
    server.write(ME, "Noch eine");
    tell(server, server.reply("m3", "tom", "neu"));
    await wait(300);
    expect(chat.unread.snapshot()).toBe(3);
    const thread = await openThread(chat, server);
    server.fail("readThread", 403);
    thread.seen(2);
    expect(chat.unread.snapshot()).toBe(1);
    await wait(READ_MS + 300);
    expect(chat.unread.snapshot()).toBe(3);
  });

  it("does not count in a muted channel, which the stream tells of", async () => {
    const server = answered();
    const chat = await start(server);
    expect(chat.unread.snapshot()).toBe(2);
    server.api.threadStates.mockImplementation(async () => ({
      data: [
        {
          ...{ id: "m1", readPosition: 0, lastPosition: 2, unread: 2 },
          channel: { id: CHANNEL, name: "Team", kind: "open", archived: false },
          counts: false,
        },
      ],
      nextCursor: null,
      unread: 0,
    }));
    source().send("chat_read", {
      ...{ channelId: CHANNEL, ...server.state() },
      ...{ hidden: false, notify: "muted", counts: false },
    });
    await wait(1_000);
    expect(chat.threads.snapshot()).toEqual({
      unread: 0,
      byId: new Map([["m1", 2]]),
    });
    expect(chat.unread.snapshot()).toBe(0);
  });

  it("does not count in an archived channel", async () => {
    const server = answered();
    server.become({ archived: true });
    server.api.threadStates.mockResolvedValue({
      data: [
        {
          ...{ id: "m1", readPosition: 0, lastPosition: 2, unread: 2 },
          counts: true,
          channel: { id: CHANNEL, name: "Team", kind: "open", archived: true },
        },
      ],
      nextCursor: null,
      unread: 0,
    });
    const chat = await start(server);
    expect(chat.threads.snapshot()).toEqual({
      unread: 0,
      byId: new Map([["m1", 0]]),
    });
  });
});

describe("the overview of threads", () => {
  /** So many threads that the account takes part in, the last one replied to last. */
  function many(count: number) {
    const server = fakeChat();
    for (let i = 1; i <= count; i++) {
      server.write(ME, `Frage ${i}`);
      server.reply(`m${i}`, "tom", "Antwort");
    }
    return server;
  }
  async function open(server: Server) {
    const pages = (await start(server)).openThreadPages();
    ends.push(pages.close);
    await wait();
    return pages;
  }
  type Pages = Awaited<ReturnType<typeof open>>;
  const ids = (pages: Pages) => pages.snapshot().threads.map(({ id }) => id);

  it("comes page by page, and as many again after an interruption", async () => {
    const server = many(60);
    const pages = await open(server);
    expect(ids(pages)).toHaveLength(25);
    expect(ids(pages)[0]).toBe("m60");
    pages.more();
    pages.more();
    await wait();
    expect(ids(pages)).toHaveLength(50);
    expect(pages.snapshot().hasMore).toBe(true);
    source().onerror!();
    server.reply("m1", "tom", "noch eine");
    source().send("cursor", {}, "2");
    await wait(300);
    expect(ids(pages)).toHaveLength(50);
    expect(ids(pages)[0]).toBe("m1");
    pages.more();
    await wait();
    expect(ids(pages)).toHaveLength(60);
    expect(pages.snapshot().hasMore).toBe(false);
  });

  it("follows what happens in the threads", async () => {
    const server = many(3);
    const pages = await open(server);
    tell(server, server.reply("m1", "tom", "neu"));
    expect(ids(pages)).toEqual(["m1", "m3", "m2"]);
    expect(pages.snapshot().threads[0]!.message.thread!.replies).toBe(2);
    server.write("anna", "Andere");
    tell(server, server.reply("m4", ME, "Ich auch"));
    await wait(300);
    expect(ids(pages)[0]).toBe("m4");
    tell(server, server.amend("m4r1", null));
    expect(ids(pages)).toEqual(["m1", "m3", "m2"]);
  });

  it("goes on trying", async () => {
    const server = many(1);
    server.fail("threads", 503);
    const pages = await open(server);
    expect(pages.snapshot().status).toBe("failed");
    server.fail("threads", null);
    await wait(1_000);
    expect(ids(pages)).toEqual(["m1"]);
  });
});
