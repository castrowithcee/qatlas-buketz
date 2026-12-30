// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropUnsent } from "../use-save";
import type { ChatMessage } from "./api";
import { PAGE, type Conversation } from "./conversation";
import { CHANNEL, FakeSource, fakeChat, ME } from "./test-chat";
import { MAX_HELD } from "./message-window";
import { READ_MS } from "./reads";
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
/** The chat of a tab whose stream is open. */
async function start(server: Server, workspace = `w${++workspaces}`) {
  const chat = createChat(workspace, ME, server.api);
  ends.push(chat.start());
  source().send("cursor", {}, "1");
  await wait();
  return chat;
}
async function open(
  chat: WorkspaceChat,
  server: Server,
  messageId?: string,
): Promise<Conversation> {
  const conversation = chat.open(server.channel(), { messageId });
  ends.push(conversation.close);
  await wait();
  return conversation;
}
const say = (server: Server, message: ChatMessage) =>
  source().send("chat", server.event(message));
const positions = (conversation: Conversation) =>
  conversation.snapshot().messages.map(({ position }) => position);
const texts = (conversation: Conversation) =>
  conversation.snapshot().messages.map(({ body }) => body);
const outgoing = (conversation: Conversation) =>
  conversation.snapshot().outgoing.map(({ body, state }) => [body, state]);
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const unread = (chat: WorkspaceChat) => chat.channels.snapshot().unread;

describe("the messages of a channel", () => {
  it("begins with the last ones and loads older ones page by page", async () => {
    const server = fakeChat(120);
    server.readTo(120);
    const conversation = await open(await start(server), server);
    expect(positions(conversation)).toEqual(range(71, 120));
    expect(conversation.snapshot()).toMatchObject({
      status: "ready",
      atEnd: true,
      hasOlder: true,
      newFrom: null,
    });
    conversation.loadOlder();
    conversation.loadOlder();
    expect(conversation.snapshot().older).toBe("loading");
    await wait();
    conversation.loadOlder();
    await wait();
    expect(positions(conversation)).toEqual(range(1, 120));
    expect(conversation.snapshot()).toMatchObject({
      hasOlder: false,
      older: "idle",
    });
    expect(server.api.messages).toHaveBeenCalledTimes(3);
  });

  it("loads around a linked message and from there in both directions", async () => {
    const server = fakeChat(300);
    server.readTo(300);
    const conversation = await open(await start(server), server, "m150");
    expect(positions(conversation)).toEqual(range(126, 175));
    expect(conversation.snapshot().atEnd).toBe(false);
    conversation.loadNewer();
    conversation.loadOlder();
    await wait();
    expect(positions(conversation)).toEqual(range(76, 225));
    // What is written meanwhile is known, but not held: there is a gap before it.
    say(server, server.write("anna", "neu"));
    expect(positions(conversation)).toEqual(range(76, 225));
    expect(conversation.snapshot().lastPosition).toBe(301);
    for (let i = 0; i < 2; i++) {
      conversation.loadNewer();
      await wait();
    }
    expect(positions(conversation)).toEqual(range(76, 301));
    expect(conversation.snapshot().atEnd).toBe(true);

    expect(await conversation.jumpTo("m80")).toBe("shown");
    expect(server.api.messages).toHaveBeenCalledTimes(5);
    expect(await conversation.jumpTo("m10")).toBe("shown");
    expect(positions(conversation)).toEqual(range(1, 35));
    expect(await conversation.jumpTo("none")).toBe("gone");
    expect(await conversation.toEnd()).toBe("shown");
    expect(positions(conversation)).toEqual(range(252, 301));
  });

  it("knows the end also when it is right behind the page", async () => {
    const server = fakeChat(175);
    server.readTo(175);
    const conversation = await open(await start(server), server, "m150");
    expect(positions(conversation)).toEqual(range(126, 175));
    expect(conversation.snapshot().atEnd).toBe(true);
  });

  it("starts at the end when the linked message is not there", async () => {
    const server = fakeChat(3);
    const conversation = await open(await start(server), server, "none");
    expect(positions(conversation)).toEqual([1, 2, 3]);
  });

  it("takes every message once and never an older state for a newer one", async () => {
    const server = fakeChat(3);
    const conversation = await open(await start(server), server);
    const first = server.write("anna", "eins");
    const second = server.write("anna", "zwei");
    // Written before it, but changed after it, so it comes later.
    const changed = server.amend(first.id, "eins!");
    for (const message of [second, changed, first, second]) {
      say(server, message);
    }
    expect(texts(conversation).slice(3)).toEqual(["eins!", "zwei"]);
    say(server, server.amend(second.id, null));
    say(server, second);
    expect(conversation.snapshot().messages.at(-1)).toMatchObject({
      body: null,
      deletedAt: expect.any(String),
    });
  });

  it("does not let a page that was on its way undo what came meanwhile", async () => {
    const server = fakeChat(120);
    server.readTo(120);
    const conversation = await open(await start(server), server);
    const release = server.hold("messages");
    conversation.loadOlder();
    say(server, server.amend("m60", "anders"));
    say(server, server.amend("m61", null));
    release();
    await wait();
    const messages = conversation.snapshot().messages;
    expect(messages.find(({ id }) => id === "m60")!.body).toBe("anders");
    expect(messages.find(({ id }) => id === "m61")!.body).toBeNull();
    expect(positions(conversation)).toEqual(range(21, 120));
  });

  it("holds only so many and never lets go of where the person looks", async () => {
    const server = fakeChat(MAX_HELD + 200);
    server.readTo(server.count());
    const conversation = await open(await start(server), server);
    while (conversation.snapshot().messages[0]!.position > 151) {
      conversation.loadOlder();
      await wait();
    }
    expect(positions(conversation)).toEqual(range(151, 150 + MAX_HELD));
    expect(conversation.snapshot().atEnd).toBe(false);
    // New ones belong to the end, which was let go.
    say(server, server.write("anna", "neu"));
    expect(positions(conversation)).toHaveLength(MAX_HELD);
    await conversation.toEnd();
    for (let i = 0; i < MAX_HELD; i++) {
      say(server, server.write("anna", "viel"));
    }
    expect(positions(conversation)).toEqual(
      range(server.count() - MAX_HELD + 1, server.count()),
    );
  });

  it("tells of a side that could not be loaded, and tries again when asked", async () => {
    const server = fakeChat(120);
    const conversation = await open(await start(server), server, "m60");
    server.fail("messages", 503);
    conversation.loadOlder();
    await wait();
    expect(conversation.snapshot().older).toBe("failed");
    expect(await conversation.toEnd()).toBe("failed");
    expect(positions(conversation)).toEqual(range(36, 85));
    server.fail("messages", null);
    conversation.loadOlder();
    await wait();
    expect(positions(conversation)).toEqual(range(1, 85));
  });
});

describe("an interrupted connection", () => {
  /** The browser connects again by itself. */
  function interrupt() {
    source().onerror!();
  }

  it("catches up from the cursor when the stream is back", async () => {
    const server = fakeChat(3);
    const chat = await start(server);
    const conversation = await open(chat, server);
    say(server, server.write("anna", "vier"));
    interrupt();
    server.write("anna", "fünf");
    server.amend("m1", null);
    // Not a word of that in the stream, only what happens from now on.
    source().send("cursor", {}, "2");
    say(server, server.write("anna", "sechs"));
    await wait();
    expect(texts(conversation)).toEqual([
      null,
      "Text 2",
      "Text 3",
      "vier",
      "fünf",
      "sechs",
    ]);
    expect(server.api.messages).toHaveBeenCalledOnce();
    // m1 is gone, the rest is unread.
    expect(unread(chat)).toBe(5);
    expect(FakeSource.all).toHaveLength(1);
  });

  it("does not go on from an event while it still has to catch up", async () => {
    const server = fakeChat(1);
    const conversation = await open(await start(server), server);
    interrupt();
    server.write("anna", "zwei");
    server.fail("changes", 503);
    source().send("cursor", {}, "2");
    await wait();
    say(server, server.write("anna", "drei"));
    server.fail("changes", null);
    await wait(2_000);
    expect(texts(conversation)).toEqual(["Text 1", "zwei", "drei"]);
  });

  it("reads the messages again when the cursor is unknown or too much was missed", async () => {
    const server = fakeChat(100);
    server.readTo(100);
    const conversation = await open(await start(server), server);
    interrupt();
    server.write("anna", "neu");
    server.restore();
    source().send("cursor", {}, "2");
    await wait();
    expect(positions(conversation)).toEqual(range(52, 101));
    expect(server.api.messages).toHaveBeenCalledTimes(2);

    interrupt();
    server.api.changes.mockClear();
    for (let i = 0; i < 2_000; i++) server.write("anna", "viel");
    source().send("cursor", {}, "3");
    await wait();
    expect(positions(conversation)).toEqual(range(2_052, 2_101));
    expect(server.api.changes.mock.calls.length).toBeLessThan(10);
  });

  it("stays where the person reads when it has to read again", async () => {
    const server = fakeChat(300);
    server.readTo(300);
    const conversation = await open(await start(server), server, "m150");
    conversation.lookAt(140);
    server.restore();
    interrupt();
    source().send("cursor", {}, "2");
    await wait();
    expect(positions(conversation)).toEqual(range(116, 165));
  });

  it("says that the channel is gone, and shows it again when it is back", async () => {
    const server = fakeChat(2);
    const conversation = await open(await start(server), server);
    const change = (kind: string) =>
      source().send("change", {
        type: "chat_channel",
        id: CHANNEL,
        projectId: null,
        kind,
      });
    for (const name of ["changes", "messages"] as const) server.fail(name, 404);
    change("access_lost");
    await wait();
    expect(conversation.snapshot()).toMatchObject({
      status: "gone",
      messages: [],
    });
    for (const name of ["changes", "messages"] as const) {
      server.fail(name, null);
    }
    change("access_gained");
    await wait();
    expect(positions(conversation)).toEqual([1, 2]);
  });

  it("goes on trying the first load", async () => {
    const server = fakeChat(2);
    const chat = await start(server);
    server.fail("messages", 0);
    const conversation = await open(chat, server);
    expect(conversation.snapshot().status).toBe("failed");
    server.fail("messages", null);
    await wait(1_000);
    expect(positions(conversation)).toEqual([1, 2]);
  });

  it("asks for the changes after a hint, for whoever is not in the channel", async () => {
    const server = fakeChat(1);
    const conversation = await open(await start(server), server);
    for (const body of ["zwei", "drei"]) {
      source().send("chat", {
        ...server.event(server.write("anna", body)),
        message: null,
      });
    }
    await wait(300);
    expect(texts(conversation)).toEqual(["Text 1", "zwei", "drei"]);
    expect(server.api.changes).toHaveBeenCalledOnce();
  });
});

describe("messages that the workspace no longer keeps", () => {
  /** Before this moment everything up to the position is over. */
  const after = (position: number) =>
    new Date(Date.UTC(2026, 0, 1) + position + 1).toISOString();

  it("go from the open channel with their threads, and from what is unread", async () => {
    const server = fakeChat(6);
    server.become({ joined: true });
    server.readTo(1);
    server.reply("m2", "tom", "Antwort");
    const chat = await start(server);
    const conversation = await open(chat, server);
    const thread = chat.openThread(server.channel(), "m3");
    ends.push(thread.close);
    await wait();
    expect(unread(chat)).toBe(5);
    source().send("chat", server.expire(after(4)));
    await wait(1_000);
    // The second one stays for its reply.
    expect(positions(conversation)).toEqual([2, 5, 6]);
    expect(conversation.snapshot()).toMatchObject({ hasOlder: false });
    expect(thread.snapshot().status).toBe("gone");
    expect(unread(chat)).toBe(3);
    // The next one still belongs to the end.
    say(server, server.write("tom", "neu"));
    expect(positions(conversation)).toEqual([2, 5, 6, 7]);
  });

  it("leave a gap over which one pages in both directions", async () => {
    const server = fakeChat(200);
    server.readTo(200);
    server.reply("m10", "tom", "Antwort");
    server.expire(after(100));
    const conversation = await open(await start(server), server);
    expect(positions(conversation)).toEqual(range(151, 200));
    for (let i = 0; i < 2; i++) {
      conversation.loadOlder();
      await wait();
    }
    expect(positions(conversation)).toEqual([10, ...range(101, 200)]);
    expect(conversation.snapshot().hasOlder).toBe(false);

    // From the only one that is left up to the end.
    expect(await conversation.jumpTo("m10")).toBe("shown");
    const other = await open(await start(server), server, "m10");
    expect(positions(other)).toEqual([10]);
    expect(other.snapshot().atEnd).toBe(false);
    for (let i = 0; i < 2; i++) {
      other.loadNewer();
      await wait();
    }
    expect(positions(other)).toEqual([10, ...range(101, 200)]);
    expect(other.snapshot().atEnd).toBe(true);
  });

  it("make room for what is there when all that was shown is gone", async () => {
    const server = fakeChat(300);
    server.readTo(300);
    const conversation = await open(await start(server), server, "m50");
    expect(positions(conversation)).toEqual(range(26, 75));
    source().send("chat", server.expire(after(280)));
    await wait(1_000);
    expect(positions(conversation)).toEqual(range(281, 300));
    // The line for what is new is still found when its place is gone.
    const behind = fakeChat(100);
    behind.readTo(20);
    behind.expire(after(40));
    const far = await open(await start(behind), behind);
    expect(positions(far)).toEqual(range(41, 45));
    expect(far.snapshot().newFrom).toBe("m41");
  });

  it("are announced once somebody reads a channel, until the time is taken back", async () => {
    const server = fakeChat(1);
    const next = { days: 30, from: "2026-01-08T00:00:00.000Z" };
    server.keep({ days: null, next });
    const chat = await start(server);
    expect(server.api.retention).not.toHaveBeenCalled();
    await open(chat, server);
    expect(chat.retention.snapshot()).toMatchObject({ next });
    server.keep({ days: null, next: null });
    source().send("change", {
      type: "chat_retention",
      id: "w",
      kind: "upsert",
      projectId: null,
    });
    await wait();
    expect(chat.retention.snapshot()).toMatchObject({ next: null });
  });
});

describe("sending", () => {
  it("shows a message at once and once, whether the stream or the answer is first", async () => {
    const server = fakeChat(1);
    const conversation = await open(await start(server), server);
    for (const isStreamFirst of [true, false]) {
      const release = server.hold("write");
      conversation.send("Hallo");
      expect(outgoing(conversation)).toEqual([["Hallo", "sending"]]);
      const { id } = conversation.snapshot().outgoing[0]!;
      const stored = await server.api.message(CHANNEL, id);
      if (isStreamFirst) say(server, stored);
      release();
      await wait();
      say(server, stored);
      expect(outgoing(conversation)).toEqual([]);
      expect(
        conversation.snapshot().messages.filter((m) => m.id === id),
      ).toHaveLength(1);
    }
    expect(positions(conversation)).toEqual([1, 2, 3]);
  });

  it("sends several in the order they were written", async () => {
    const server = fakeChat();
    const conversation = await open(await start(server), server);
    const release = server.hold("write");
    for (const body of ["eins", "zwei", "drei"]) conversation.send(body);
    await wait();
    expect(server.api.write).toHaveBeenCalledOnce();
    release();
    await wait();
    expect(texts(conversation)).toEqual(["eins", "zwei", "drei"]);
  });

  it("keeps what failed, in its order, and repeats it under the same id", async () => {
    const server = fakeChat();
    const conversation = await open(await start(server), server);
    server.fail("write", 0);
    conversation.send("eins");
    conversation.send("zwei");
    await wait();
    // The second one was not even tried, it would overtake the first.
    expect(server.api.write).toHaveBeenCalledOnce();
    expect(outgoing(conversation)).toEqual([
      ["eins", "failed"],
      ["zwei", "failed"],
    ]);
    const { id, error } = conversation.snapshot().outgoing[0]!;
    expect(error!.status).toBe(0);
    server.fail("write", null);
    conversation.resend();
    await wait();
    expect(server.api.write.mock.calls[1]![1].id).toBe(id);
    expect(texts(conversation)).toEqual(["eins", "zwei"]);
    expect(outgoing(conversation)).toEqual([]);
  });

  it("writes nothing twice when only the answer got lost", async () => {
    const server = fakeChat();
    const conversation = await open(await start(server), server);
    server.api.write.mockImplementationOnce(async (_channel, message) => {
      server.write(ME, message.body, message.id);
      throw new Error("lost");
    });
    conversation.send("Hallo");
    await wait();
    const { id } = conversation.snapshot().outgoing[0]!;
    // Changed on another device meanwhile.
    server.amend(id, "Hallo!");
    conversation.resend(id);
    await wait();
    expect(texts(conversation)).toEqual(["Hallo!"]);
    expect(outgoing(conversation)).toEqual([]);
    expect(server.count()).toBe(1);
  });

  it("refuses one without holding up the next, and drops it when told", async () => {
    const server = fakeChat();
    const conversation = await open(await start(server), server);
    server.fail("write", 400);
    conversation.send("zu lang");
    await wait();
    server.fail("write", null);
    conversation.send("gut");
    await wait();
    expect(texts(conversation)).toEqual(["gut"]);
    conversation.discard(conversation.snapshot().outgoing[0]!.id);
    expect(outgoing(conversation)).toEqual([]);
    expect(sessionStorage).toHaveLength(0);
  });

  it("goes to the end, where the message belongs", async () => {
    const server = fakeChat(300);
    server.readTo(300);
    const conversation = await open(await start(server), server, "m100");
    conversation.send("Hallo");
    await wait();
    expect(texts(conversation).at(-1)).toBe("Hallo");
    expect(positions(conversation)).toEqual(range(252, 301));
  });

  it("looks for what lies between when no stream tells of it", async () => {
    const server = fakeChat(1);
    const conversation = await open(await start(server), server);
    server.write("anna", "dazwischen");
    conversation.send("Hallo");
    await wait(300);
    expect(texts(conversation)).toEqual(["Text 1", "dazwischen", "Hallo"]);
  });
});

describe("changing and deleting", () => {
  it("puts the new text in place, and nothing older after it", async () => {
    const server = fakeChat();
    const written = server.write(ME, "Halo");
    const conversation = await open(await start(server), server);
    expect(await conversation.change(written, "Hallo")).toEqual({
      status: "done",
    });
    say(server, written);
    expect(texts(conversation)).toEqual(["Hallo"]);
    const [message] = conversation.snapshot().messages;
    expect(await conversation.remove(message!)).toEqual({ status: "done" });
    expect(texts(conversation)).toEqual([null]);
  });

  it("reports what another device did, and overwrites it only on demand", async () => {
    const server = fakeChat();
    const written = server.write(ME, "Halo");
    const conversation = await open(await start(server), server);
    server.amend(written.id, "Hallo zusammen");
    const answer = await conversation.change(written, "Hallo");
    expect(answer).toMatchObject({
      status: "conflict",
      current: { body: "Hallo zusammen", version: 2 },
    });
    expect(texts(conversation)).toEqual(["Hallo zusammen"]);
    if (answer.status !== "conflict") throw new Error(answer.status);
    await conversation.change(answer.current, "Hallo");
    expect(texts(conversation)).toEqual(["Hallo"]);
    // The answer to that got lost.
    expect(await conversation.change(answer.current, "Hallo")).toEqual({
      status: "done",
    });
    server.fail("change", 403);
    expect(await conversation.change(answer.current, "x")).toMatchObject({
      status: "refused",
      error: { status: 403 },
    });
  });
});

describe("text that is not sent", () => {
  it("is kept for each channel over closing and loading again", async () => {
    const server = fakeChat();
    const chat = await start(server);
    chat.draft("a").write("Entwurf A");
    chat.draft("b").write("Entwurf B");
    chat.draft("a", "m1").write("Änderung");
    const conversation = await open(chat, server);
    server.fail("write", 0);
    conversation.send("gescheitert");
    await wait();
    conversation.close();
    expect(outgoing(await open(chat, server))).toEqual([
      ["gescheitert", "failed"],
    ]);

    const later = await start(server);
    expect(later.draft("a").read()).toBe("Entwurf A");
    expect(later.draft("b").read()).toBe("Entwurf B");
    expect(later.draft("a", "m1").read()).toBe("Änderung");
    expect(later.draft(CHANNEL).read()).toBe("");
    const again = await open(later, server);
    expect(outgoing(again)).toEqual([["gescheitert", "failed"]]);
    server.fail("write", null);
    again.resend();
    await wait();
    expect(texts(again)).toEqual(["gescheitert"]);

    later.draft("a").write("");
    expect(later.draft("a").read()).toBe("");
    // Nobody else gets it.
    expect(createChat("w", "other", server.api).draft("b").read()).toBe("");
  });

  it("is no longer offered once the channel turns out to have it", async () => {
    const server = fakeChat();
    const chat = await start(server);
    const conversation = await open(chat, server);
    server.api.write.mockImplementationOnce(async (_channel, message) => {
      server.write(ME, message.body, message.id);
      throw new Error("lost");
    });
    conversation.send("Hallo");
    await wait();
    expect(outgoing(await open(await start(server), server))).toEqual([]);
  });

  it("goes on being sent while another channel is open", async () => {
    const server = fakeChat();
    const chat = await start(server);
    const conversation = await open(chat, server);
    const release = server.hold("write");
    conversation.send("unterwegs");
    conversation.close();
    release();
    await wait();
    const again = await open(chat, server);
    expect(texts(again)).toEqual(["unterwegs"]);
    expect(outgoing(again)).toEqual([]);
  });

  it("is dropped by signing out, also when an answer comes after that", async () => {
    const server = fakeChat();
    const chat = await start(server);
    chat.draft("a").write("Entwurf");
    const conversation = await open(chat, server);
    const release = server.hold("write");
    conversation.send("eins");
    conversation.send("zwei");
    dropUnsent();
    server.fail("write", 401);
    release();
    await wait();
    expect(sessionStorage).toHaveLength(0);
  });

  it("can be taken out of a channel that is gone", async () => {
    const server = fakeChat();
    const chat = await start(server);
    chat.draft(CHANNEL).write("Entwurf");
    chat.draft("b").write("bleibt");
    const conversation = await open(chat, server);
    server.fail("write", 404);
    conversation.send("zu spät");
    await wait();
    expect(
      chat
        .takeTexts(CHANNEL)
        .map(({ text }) => text)
        .sort(),
    ).toEqual(["Entwurf", "zu spät"]);
    expect(chat.takeTexts(CHANNEL)).toEqual([]);
    expect(sessionStorage).toHaveLength(1);
  });
});

describe("what is new", () => {
  it("draws the line where the channel was read when it was opened", async () => {
    const server = fakeChat(10);
    server.readTo(6);
    const chat = await start(server);
    expect(unread(chat)).toBe(4);
    const conversation = await open(chat, server);
    expect(conversation.snapshot().newFrom).toBe("m7");
    conversation.seen(10);
    say(server, server.write("anna", "elf"));
    await wait(READ_MS);
    expect(conversation.snapshot().newFrom).toBe("m7");
    expect(server.state().readPosition).toBe(10);
    conversation.seen(11);
    await wait(READ_MS);
    conversation.close();
    expect((await open(chat, server)).snapshot().newFrom).toBeNull();
  });

  it("does not draw it above own messages, or where its place is not loaded", async () => {
    const server = fakeChat(100);
    server.readTo(20);
    const own = server.write(ME, "eigene");
    server.readTo(100);
    const next = server.write("anna", "Antwort");
    const chat = await start(server);
    expect((await open(chat, server)).snapshot().newFrom).toBe(next.id);
    expect(own.position).toBe(101);
    server.readTo(20);
    const other = await start(server);
    // Far from the end, so it begins there.
    const conversation = await open(other, server);
    expect(conversation.snapshot().newFrom).toBe("m21");
    expect(positions(conversation)[0]).toBe(1);
    await conversation.toEnd();
    expect(positions(conversation)[0]).toBe(103 - PAGE);
    expect(conversation.snapshot().newFrom).toBeNull();
  });

  it("tells the server together and only forwards, and only what was seen", async () => {
    const server = fakeChat(10);
    const chat = await start(server);
    const conversation = await open(chat, server);
    await wait(60_000);
    expect(server.api.read).not.toHaveBeenCalled();
    for (const position of [3, 5, 4]) conversation.seen(position);
    expect(server.api.read).not.toHaveBeenCalled();
    await wait(READ_MS);
    expect(server.api.read.mock.calls).toEqual([[CHANNEL, 5]]);
    expect(unread(chat)).toBe(5);
    conversation.seen(2);
    conversation.seen(1_000);
    // At once here, the server hears of it later.
    expect(unread(chat)).toBe(0);
    await wait(READ_MS);
    expect(server.api.read.mock.calls.slice(1)).toEqual([[CHANNEL, 10]]);
  });

  it("tells it before the tab is hidden, and again after a failure", async () => {
    const server = fakeChat(10);
    const chat = await start(server);
    const conversation = await open(chat, server);
    server.fail("read", 503);
    conversation.seen(4);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await wait();
    expect(server.api.read).toHaveBeenCalledOnce();
    server.fail("read", null);
    await wait(1_000);
    expect(server.state().readPosition).toBe(4);
    vi.restoreAllMocks();
  });

  it("is no longer new once it was read on another device", async () => {
    const server = fakeChat(10);
    const chat = await start(server);
    const conversation = await open(chat, server);
    expect(unread(chat)).toBe(10);
    server.readTo(8);
    source().send("chat_read", { channelId: CHANNEL, ...server.state() });
    expect(unread(chat)).toBe(2);
    // The line of this opening stays, and what was read there need not be told again.
    expect(conversation.snapshot().newFrom).toBe("m1");
    conversation.seen(7);
    await wait(READ_MS);
    expect(server.api.read).not.toHaveBeenCalled();
  });

  it("counts each message of others once, whatever comes when", async () => {
    const server = fakeChat(2);
    server.readTo(2);
    const chat = await start(server);
    const third = server.write("anna", "drei");
    say(server, third);
    say(server, server.amend(third.id, "drei!"));
    say(server, server.write(ME, "eigene"));
    expect(unread(chat)).toBe(1);

    // Counted by the list already, and told once more.
    const release = server.hold("channels");
    source().onerror!();
    const fifth = server.write("anna", "fünf");
    source().send("cursor", {}, "2");
    say(server, fifth);
    const sixth = server.write("anna", "sechs");
    say(server, sixth);
    release();
    await wait();
    expect(unread(chat)).toBe(3);

    say(server, server.amend(sixth.id, null));
    await wait(300);
    expect(unread(chat)).toBe(2);
    say(server, server.amend(fifth.id, null));
    await wait(300);
    expect(unread(chat)).toBe(server.state().unread);
    expect(unread(chat)).toBe(1);
  });

  it("counts again what the server did not take", async () => {
    const server = fakeChat(3);
    const chat = await start(server);
    const conversation = await open(chat, server);
    server.fail("read", 403);
    conversation.seen(3);
    expect(unread(chat)).toBe(0);
    await wait(READ_MS + 300);
    expect(unread(chat)).toBe(3);
  });
});

describe("the list of channels", () => {
  it("holds an open channel only while it is looked at, until it is joined", async () => {
    const server = fakeChat(1);
    const channel = {
      ...server.channel(),
      id: "o",
      joined: false,
      readPosition: null,
      unread: null,
    };
    const joined = { ...channel, joined: true, readPosition: 1, unread: 0 };
    const chat = await start(server);
    server.api.channel.mockResolvedValue(channel);
    const conversation = chat.open(channel);
    await wait(300);
    const now = () => chat.channels.snapshot();
    expect(now().channels.map(({ id }) => id)).toEqual([CHANNEL]);
    expect(now().byId.get("o")).toMatchObject({ joined: false });
    server.api.channel.mockResolvedValue(joined);
    source().send("change", {
      type: "chat_channel_member",
      id: "o",
      projectId: null,
      kind: "upsert",
    });
    await wait(300);
    expect(now().channels).toHaveLength(2);
    server.api.channel.mockResolvedValue(channel);
    chat.refresh("o");
    await wait(300);
    conversation.close();
    expect(now().byId.has("o")).toBe(false);
  });

  it("counts what is written in a new channel while it is still asked for", async () => {
    const server = fakeChat(1);
    server.readTo(1);
    const chat = await start(server);
    const added = { ...server.channel(), id: "n" };
    let answer: (channel: typeof added) => void = () => {};
    server.api.channel.mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    );
    source().send("change", {
      type: "chat_channel",
      id: "n",
      projectId: null,
      kind: "access_gained",
    });
    await wait(300);
    source().send("chat", {
      ...server.event(server.write("anna", "neu")),
      channelId: "n",
    });
    answer(added);
    await wait();
    expect(chat.channels.snapshot().byId.get("n")!.unread).toBe(1);
  });

  it("lists the channel of a place once something is written in it, unless it is hidden", async () => {
    const server = fakeChat();
    server.become({ kind: "place", lastPosition: 0 });
    const chat = await start(server);
    const listed = () => chat.channels.snapshot().channels.map(({ id }) => id);
    expect(listed()).toEqual([]);
    expect(chat.channels.snapshot().byId.has(CHANNEL)).toBe(true);
    server.become({ kind: "place" });
    say(server, server.write("anna", "neu"));
    expect(listed()).toEqual([CHANNEL]);
    expect(unread(chat)).toBe(1);
    source().send("chat_read", {
      channelId: CHANNEL,
      ...server.state(),
      hidden: true,
    });
    expect(listed()).toEqual([]);
    expect(unread(chat)).toBe(0);
  });

  it("reads a channel that it hears of for the first time", async () => {
    const server = fakeChat();
    server.api.channels.mockResolvedValue([]);
    const chat = await start(server);
    server.become({ kind: "place" });
    say(server, server.write("anna", "neu"));
    await wait(300);
    expect(chat.channels.snapshot().channels).toMatchObject([
      { id: CHANNEL, unread: 1 },
    ]);
  });

  it("shares one connection with everything else that follows the workspace", async () => {
    const server = fakeChat(1);
    const chat = await start(server);
    const stop = chat.start();
    ends.push(stop);
    expect(FakeSource.all).toHaveLength(1);
    expect(server.api.channels).toHaveBeenCalledTimes(2);
  });
});
