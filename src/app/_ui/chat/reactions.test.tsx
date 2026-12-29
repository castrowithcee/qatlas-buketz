// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ReactionBar } from "./reaction-bar";
import { withWishes } from "./reactions";
import { CHANNEL, FakeSource, fakeChat, ME } from "./test-chat";
import { createChat } from "./workspace-chat";

beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
  HTMLElement.prototype.showPopover ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const me = { id: ME, name: "Mira" };

async function opened(server: ReturnType<typeof fakeChat>) {
  vi.stubGlobal("EventSource", FakeSource);
  const chat = createChat("reactions", ME, server.api);
  const conversation = chat.open(server.channel());
  await vi.waitFor(() => expect(conversation.snapshot().status).toBe("ready"));
  const shown = (emoji: string) => {
    const message = conversation.snapshot().messages[0]!;
    return withWishes(message, chat.wishes.snapshot(), me).reactions.find(
      (one) => one.emoji === emoji,
    );
  };
  return { chat, conversation, shown };
}

describe("a reaction", () => {
  it("shows at once and ends as it was last wanted, however fast", async () => {
    const server = fakeChat(1);
    const { chat, shown } = await opened(server);
    const release = server.hold("react");
    const first = chat.react(CHANNEL, "m1", "👍", true);
    expect(shown("👍")).toMatchObject({ count: 1, reacted: true });
    void chat.react(CHANNEL, "m1", "👍", false);
    expect(shown("👍")).toBeUndefined();
    void chat.react(CHANNEL, "m1", "👍", true);
    void chat.react(CHANNEL, "m1", "👍", false);
    release();
    expect(await first).toBeNull();
    expect(server.api.react.mock.calls.map((call) => call[3])).toEqual([
      true,
      false,
    ]);
    expect(shown("👍")).toBeUndefined();
    expect(server.get("m1").reactions).toEqual([]);
  });

  it("goes back when the server does not take it", async () => {
    const server = fakeChat(1);
    server.react("anna", "m1", "👍", true);
    const { chat, shown } = await opened(server);
    server.fail("react", 500);
    const set = chat.react(CHANNEL, "m1", "👍", true);
    expect(shown("👍")).toMatchObject({ count: 2, reacted: true });
    expect((await set)?.status).toBe(500);
    expect(shown("👍")).toMatchObject({ count: 1, reacted: false });
  });

  it("does not keep an old text when it was changed meanwhile", async () => {
    const server = fakeChat(1);
    const { chat, conversation } = await opened(server);
    server.amend("m1", "Anders");
    await chat.react(CHANNEL, "m1", "✅", true);
    expect(conversation.snapshot().messages[0]).toMatchObject({
      body: "Anders",
      reactions: [{ emoji: "✅", count: 1 }],
    });
  });
});

describe("the reactions below a message", () => {
  const people = ["Anna", "Ben", "Cem", "Dana", "Eli"].map((name) => ({
    id: name,
    name,
  }));
  const bar = (canReact: boolean) => {
    const onReact = vi.fn();
    const loadPeople = vi.fn(async () => [
      ...people,
      { id: "f", name: "Finn" },
    ]);
    const view = render(
      <ReactionBar
        reactions={[{ emoji: "👍", count: 6, reacted: false, people }]}
        canReact={canReact}
        onReact={onReact}
        loadPeople={loadPeople}
      />,
    );
    const button = view.container.querySelector("button")!;
    const said = () =>
      document.getElementById(button.getAttribute("aria-describedby")!)!
        .textContent;
    const names = () =>
      view.container.querySelector("[data-reaction-people]")?.textContent;
    return { button, said, names, onReact, loadPeople };
  };

  it("are pressed to join, and only read without the right to write", () => {
    const writer = bar(true);
    expect(writer.button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(writer.button);
    expect(writer.onReact).toHaveBeenCalledWith("👍", true);
    cleanup();
    const reader = bar(false);
    fireEvent.click(reader.button);
    expect(reader.onReact).not.toHaveBeenCalled();
    expect(reader.button.getAttribute("aria-disabled")).toBe("true");
  });

  it("show everybody to a finger that rests, without being pressed", async () => {
    vi.useFakeTimers();
    const { button, said, names, onReact, loadPeople } = bar(true);
    expect(said()).toBe("Reagiert: Anna, Ben, Cem, Dana, Eli und 1 weitere");
    expect(names()).toBeUndefined();
    fireEvent.pointerDown(button, { pointerType: "touch" });
    await act(() => vi.advanceTimersByTimeAsync(500));
    fireEvent.pointerUp(button, { pointerType: "touch" });
    fireEvent.click(button);
    expect(onReact).not.toHaveBeenCalled();
    expect(loadPeople).toHaveBeenCalledWith("👍");
    expect(names()).toBe("👍 Anna, Ben, Cem, Dana, Eli, Finn");
    fireEvent.pointerDown(document.body);
    expect(names()).toBeUndefined();
  });

  it("show everybody to a mouse that moves on them", async () => {
    vi.useFakeTimers();
    const { button, names } = bar(true);
    const at = { pointerType: "mouse", clientX: 600, clientY: 400 };
    fireEvent.pointerEnter(button.parentElement!, at);
    fireEvent.pointerMove(button, at);
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(names()).toBe("👍 Anna, Ben, Cem, Dana, Eli, Finn");
  });
});
