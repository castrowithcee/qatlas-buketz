// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropUnsent } from "../use-save";
import type { Conversation } from "./conversation";
import type { PendingFiles } from "./pending-files";
import { CHANNEL, FakeSource, fakeChat, FakeUpload, ME } from "./test-chat";
import { createChat, type WorkspaceChat } from "./workspace-chat";

let ends: (() => void)[];
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
type Server = ReturnType<typeof fakeChat>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  FakeSource.all = [];
  FakeUpload.all = [];
  sessionStorage.clear();
  ends = [];
});
afterEach(() => {
  for (const end of ends) end();
  // The uploads live as long as the page.
  createChat("w", ME, fakeChat().api).takeTexts(CHANNEL);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

let workspaces = 0;
async function start(server: Server) {
  const chat = createChat(`f${++workspaces}`, ME, server.api);
  ends.push(chat.start());
  FakeSource.all.at(-1)!.send("cursor", {}, "1");
  await wait();
  return chat;
}
async function open(chat: WorkspaceChat, server: Server) {
  const conversation = chat.open(server.channel());
  ends.push(conversation.close);
  await wait();
  return conversation;
}
const file = (name: string, size = 1) =>
  new File(["x".repeat(size)], name, { type: "image/png" });
const states = (files: PendingFiles) =>
  files.snapshot().map((one) => [one.name, files.stateOf(one).status]);
const outgoing = (conversation: Conversation) =>
  conversation
    .snapshot()
    .outgoing.map(({ body, state, files }) => [
      body,
      state,
      ...files.map(({ name }) => name),
    ]);
const sent = (conversation: Conversation) =>
  conversation
    .snapshot()
    .messages.map(({ body, files }) => [body, ...files.map(({ id }) => id)]);
const upload = (at: number) => FakeUpload.all.at(at)!;

describe("files for a message", () => {
  it("are uploaded at once, no more than ten", async () => {
    const chat = await start(fakeChat());
    const files = chat.files(CHANNEL);
    const many = Array.from({ length: 12 }, (_, i) => file(`${i}.png`));
    expect(files.add(many, 100)).toBe(2);
    expect(FakeUpload.all).toHaveLength(10);
    expect(files.add([file("mehr.png")], 100)).toBe(1);
    files.remove(files.snapshot()[0]!);
    expect(upload(0).isAborted).toBe(true);
    expect(files.add([file("groß.png", 101)], 100)).toBe(0);
    expect(FakeUpload.all).toHaveLength(10);
    expect(files.stateOf(files.snapshot().at(-1)!)).toEqual({
      ...{ status: "failed", message: "Die Datei ist zu groß." },
      canRetry: false,
    });
    expect(chat.files(CHANNEL, "thread").snapshot()).toEqual([]);
  });

  it("go out with it once they are uploaded, and what was written later after it", async () => {
    const server = fakeChat();
    const chat = await start(server);
    const conversation = await open(chat, server);
    const files = chat.files(CHANNEL);
    files.add([file("a.png"), file("b.png")], 100);
    upload(0).answer("a");
    conversation.send("mit Bildern", files.take());
    conversation.send("danach");
    // Another channel is open meanwhile.
    conversation.close();
    await wait();
    expect(files.snapshot()).toEqual([]);
    expect(server.count()).toBe(0);
    upload(1).answer("b");
    await wait();
    const again = await open(chat, server);
    expect(sent(again)).toEqual([["mit Bildern", "a", "b"], ["danach"]]);
    expect(again.snapshot().messages[0]!.files[0]!.name).toBe("a.png");
  });

  it("hold the message and those behind it when one fails, and are sent again under the same id", async () => {
    const server = fakeChat();
    const chat = await start(server);
    const conversation = await open(chat, server);
    const files = chat.files(CHANNEL);
    files.add([file("a.png"), file("b.png")], 100);
    conversation.send("", files.take());
    conversation.send("danach");
    upload(0).answer("a");
    upload(1).fail();
    await wait();
    expect(outgoing(conversation)).toEqual([
      ["", "failed", "a.png", "b.png"],
      ["danach", "failed"],
    ]);
    const { id } = conversation.snapshot().outgoing[0]!;
    conversation.resend();
    expect(FakeUpload.all).toHaveLength(3);
    upload(2).answer("b");
    await wait();
    expect(sent(conversation)).toEqual([["", "a", "b"], ["danach"]]);
    expect(server.api.write.mock.calls[0]![1]).toEqual({
      ...{ id, body: "" },
      files: ["a", "b"],
    });
  });

  it("can be taken out while the message waits for them", async () => {
    const server = fakeChat();
    const chat = await start(server);
    const conversation = await open(chat, server);
    const files = chat.files(CHANNEL);
    files.add([file("a.png"), file("b.png")], 100);
    conversation.send("Text", files.take());
    files.add([file("c.png")], 100);
    conversation.send("", files.take());
    const [first, second] = conversation.snapshot().outgoing;
    upload(0).answer("a");
    conversation.dropFile(first!.id, first!.files[1]!);
    expect(upload(1).isAborted).toBe(true);
    await wait();
    expect(sent(conversation)).toEqual([["Text", "a"]]);
    // Nothing else was in it.
    conversation.dropFile(second!.id, second!.files[0]!);
    await wait();
    expect(outgoing(conversation)).toEqual([]);
    expect(server.count()).toBe(1);
  });

  it("are written once when only the answer got lost", async () => {
    const server = fakeChat();
    const chat = await start(server);
    const conversation = await open(chat, server);
    const files = chat.files(CHANNEL);
    files.add([file("a.png")], 100);
    upload(0).answer("a");
    const { write } = server.api;
    const answer = write.getMockImplementation()!;
    write.mockImplementationOnce(async (...asked) => {
      await answer(...asked);
      throw new Error("lost");
    });
    conversation.send("", files.take());
    await wait();
    expect(outgoing(conversation)).toEqual([["", "failed", "a.png"]]);
    conversation.resend();
    await wait();
    expect(sent(conversation)).toEqual([["", "a"]]);
    expect(outgoing(conversation)).toEqual([]);
  });

  it("are missing when the server does not know them any more", async () => {
    const server = fakeChat();
    const chat = await start(server);
    const conversation = await open(chat, server);
    const files = chat.files(CHANNEL);
    files.add([file("a.png")], 100);
    upload(0).answer("a");
    server.fail("write", 400, "files");
    conversation.send("Text", files.take());
    await wait();
    const [item] = conversation.snapshot().outgoing;
    expect(files.stateOf(item!.files[0]!)).toMatchObject({
      ...{ status: "failed", canRetry: false },
    });
    server.fail("write", null);
    conversation.dropFile(item!.id, item!.files[0]!);
    conversation.resend(item!.id);
    await wait();
    expect(sent(conversation)).toEqual([["Text"]]);
  });

  it("are kept over a reload as far as they were uploaded", async () => {
    const server = fakeChat();
    const chat = await start(server);
    const files = chat.files(CHANNEL);
    files.add([file("a.png"), file("b.png")], 100);
    upload(0).answer("a", "image/webp");
    const conversation = await open(chat, server);
    conversation.send("", files.take());
    files.add([file("c.png"), file("d.png")], 100);
    upload(2).answer("c");
    const kept = { ...sessionStorage };
    // The uploads end with the page.
    chat.takeTexts(CHANNEL);
    for (const [key, text] of Object.entries(kept)) {
      sessionStorage.setItem(key, text);
    }

    const later = await start(server);
    expect(states(later.files(CHANNEL))).toEqual([
      ["c.png", "uploaded"],
      ["d.png", "failed"],
    ]);
    const [item] = (await open(later, server)).snapshot().outgoing;
    expect(item).toMatchObject({
      state: "failed",
      files: [
        { id: "a", contentType: "image/webp" },
        { id: null, name: "b.png" },
      ],
    });
  });

  it("are dropped by signing out, and with a channel that is gone", async () => {
    const server = fakeChat();
    const chat = await start(server);
    const files = chat.files(CHANNEL);
    files.add([file("a.png")], 100);
    dropUnsent();
    upload(0).answer("a");
    expect(sessionStorage).toHaveLength(0);

    files.add([file("b.png")], 100);
    chat.draft(CHANNEL).write("Entwurf");
    expect(chat.takeTexts(CHANNEL)).toEqual([
      { label: "Nachricht", text: "Entwurf" },
    ]);
    expect(upload(1).isAborted).toBe(true);
    expect(sessionStorage).toHaveLength(0);
  });
});
