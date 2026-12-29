// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ChatChannel, ChatMessage } from "./api";
import { ChannelView } from "./channel-view";
import { ChatFrame } from "./chat-frame";
import { ChatStart } from "./chat-start";
import { READ_MS } from "./reads";
import { CHANNEL, FakeSource, fakeChat, ME } from "./test-chat";
import { createChat, type WorkspaceChat } from "./workspace-chat";

const location = vi.hoisted(() => ({ pathname: "/workspaces/w/chat/c" }));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useRouter: () => router,
}));
const current = vi.hoisted(() => ({ chat: null as unknown }));
vi.mock("./workspace-chat", async (original) => ({
  ...(await original<typeof import("./workspace-chat")>()),
  chatOf: () => current.chat,
}));

const ROW = 50;
const ROOM = 600;
let isTouch = false;
let isWide = true;
let isFocused = true;
let ends: (() => void)[] = [];
let workspaces = 0;

// happy-dom has no popover API and no layout.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
  HTMLElement.prototype.showPopover ??= () => {};
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime("2026-01-01T12:00:00Z");
  vi.stubGlobal("EventSource", FakeSource);
  FakeSource.all = [];
  isTouch = false;
  isWide = true;
  isFocused = true;
  location.pathname = "/workspaces/w/chat/c";
  vi.spyOn(document, "hasFocus").mockImplementation(() => isFocused);
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query.includes("coarse")
          ? isTouch
          : query.includes("width <")
            ? !isWide
            : query.includes("width >=")
              ? isWide
              : false,
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList,
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(ROOM);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return { height: "row" in this.dataset ? ROW : 0 } as DOMRect;
    },
  );
});
afterEach(() => {
  cleanup();
  for (const end of ends) end();
  ends = [];
  sessionStorage.clear();
  router.push.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Server = ReturnType<typeof fakeChat>;
const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const source = () => FakeSource.all.at(-1)!;
const say = (server: Server, message: ChatMessage) =>
  act(() => source().send("chat", server.event(message)));

async function start(server: Server): Promise<WorkspaceChat> {
  const chat = createChat(`view${++workspaces}`, ME, server.api);
  current.chat = chat;
  ends.push(chat.start());
  source().send("cursor", {}, "1");
  await wait();
  return chat;
}
const view = (channel: ChatChannel, messageId: string | null = null) => (
  <ChatFrame workspaceId="w" accountId={ME}>
    <ChannelView
      key={channel.id}
      workspaceId="w"
      account={{ id: ME, name: "Mira" }}
      channel={channel}
      messageId={messageId}
    />
  </ChatFrame>
);
async function open(server: Server, messageId: string | null = null) {
  await start(server);
  const shown = render(view(server.channel(), messageId));
  await wait();
  return shown;
}

const log = () => screen.getByRole("log");
const field = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: /^Nachricht an/,
  });
const write = (text: string, to = field()) =>
  fireEvent.change(to, { target: { value: text } });
const drawn = () =>
  [...log().querySelectorAll<HTMLElement>("[data-row]")].map(
    ({ dataset }) => dataset.row,
  );
const row = (id: string) =>
  log().querySelector<HTMLElement>(`[data-row="${id}"]`)!;
function scroll(fromEnd: number) {
  log().scrollTop = -fromEnd;
  fireEvent.scroll(log());
}
/** How far the lower edge of a row is above the end of the window. */
function placeOf(id: string) {
  let below = 0;
  for (
    let next = row(id).nextElementSibling as HTMLElement | null;
    next;
    next = next.nextElementSibling as HTMLElement | null
  ) {
    below += "row" in next.dataset ? ROW : parseFloat(next.style.height);
  }
  return below + log().scrollTop;
}
const menuOf = (id: string) =>
  within(row(id))
    .getAllByRole("menuitem", { hidden: true })
    .map(({ textContent }) => textContent);
const pick = (id: string, name: string) =>
  fireEvent.click(
    within(row(id)).getByRole("menuitem", { name, hidden: true }),
  );

describe("the messages", () => {
  it("begin at the line for what is new, which stays while it is read", async () => {
    const server = fakeChat(60);
    server.readTo(40);
    await open(server);
    const line = within(log()).getByText("Neu");
    expect(row("m41").contains(line)).toBe(true);
    expect(log().scrollTop).toBe(-(20 * ROW - ROOM + 24));
    scroll(0);
    await wait(READ_MS);
    expect(server.state().unread).toBe(0);
    expect(within(row("m41")).getByText("Neu")).toBeTruthy();
    // It belongs to that one opening.
    cleanup();
    render(view(server.channel()));
    await wait();
    expect(screen.queryByText("Neu")).toBeNull();
  });

  it("are read as far as they were in sight, in a window that has the focus", async () => {
    const server = fakeChat(60);
    server.readTo(40);
    isFocused = false;
    await open(server);
    await wait(READ_MS);
    expect(server.api.read).not.toHaveBeenCalled();
    isFocused = true;
    fireEvent.focus(window);
    await wait(READ_MS);
    // 24 pixels are above the line, so the twelfth row is cut off.
    expect(server.state().readPosition).toBe(51);
    scroll(0);
    await wait(READ_MS);
    expect(server.state().readPosition).toBe(60);
  });

  it("say that they were changed or deleted", async () => {
    const server = fakeChat(3);
    server.amend("m2", "Anders");
    server.amend("m3", null);
    server.readTo(3);
    await open(server);
    expect(within(row("m1")).queryByText("bearbeitet")).toBeNull();
    expect(within(row("m2")).getByText("Anders")).toBeTruthy();
    expect(within(row("m2")).getByText("bearbeitet")).toBeTruthy();
    expect(within(row("m3")).getByText("Nachricht gelöscht")).toBeTruthy();
  });

  it("are drawn only around what is in sight, and stay where they are as older ones load", async () => {
    const server = fakeChat(10_000);
    server.readTo(10_000);
    await open(server);
    expect(drawn().at(-1)).toBe("m10000");
    for (let i = 0; i < 60; i++) {
      scroll(Math.abs(log().scrollTop) + 700);
      const ids = drawn();
      const seen = ids.findLast((id) => placeOf(id!) >= 0)!;
      const before = placeOf(seen);
      await wait();
      expect(placeOf(seen)).toBe(before);
      expect(drawn().length).toBeLessThan(150);
    }
    expect(Number(drawn()[0]!.slice(1))).toBeLessThan(9_600);
    // The last ones were let go meanwhile.
    fireEvent.click(screen.getByRole("button", { name: "Zum Ende" }));
    await wait();
    expect(drawn().at(-1)).toBe("m10000");
    expect(Math.abs(log().scrollTop)).toBe(0);
    expect(screen.queryByRole("button", { name: "Zum Ende" })).toBeNull();
  });

  it("keep the row that has the focus", async () => {
    const server = fakeChat(200);
    server.readTo(200);
    await open(server);
    const button = within(row("m198")).getByRole("button", { hidden: true });
    act(() => button.focus());
    scroll(2_400);
    await wait();
    scroll(4_000);
    await wait();
    expect(drawn()).toContain("m198");
    expect(drawn()).not.toContain("m190");
    expect(document.activeElement).toBe(button);
  });

  it("hold still while something comes, and a hint with the number leads down", async () => {
    const server = fakeChat(100);
    server.readTo(100);
    await open(server);
    say(server, server.write("anna", "Unten"));
    expect(Math.abs(log().scrollTop)).toBe(0);
    scroll(1_000);
    say(server, server.write("anna", "Eins"));
    say(server, server.write("anna", "Zwei"));
    // They are too far away to be drawn, so their heights are guessed.
    expect(log().scrollTop).toBe(-1_000 - 2 * 52);
    const hint = screen.getByRole("button", { name: "2 neue Nachrichten" });
    expect(screen.getByText("anna: Zwei").getAttribute("role")).toBe("status");
    fireEvent.click(hint);
    await wait(READ_MS);
    expect(Math.abs(log().scrollTop)).toBe(0);
    expect(server.state().unread).toBe(0);
    expect(screen.queryByRole("button", { name: /neue Nach/ })).toBeNull();
  });
});

describe("a link to a message", () => {
  const OLD = "00000000-0000-4000-8000-000000000001";
  /** One of the first of many. */
  function longChat() {
    const server = fakeChat(100);
    server.write("anna", "Gesucht", OLD);
    for (let i = 0; i < 1_000; i++) server.write("anna", `Später ${i}`);
    server.readTo(1_101);
    return server;
  }
  const expectShown = () => {
    const article = within(row(OLD)).getByText("Gesucht").closest("article");
    expect(document.activeElement).toBe(article);
    expect(article!.className).toContain("bg-notice-soft");
    expect(screen.queryByRole("alert")).toBeNull();
  };

  it("begins at a very old one", async () => {
    await open(longChat(), OLD);
    expectShown();
    // It stands out only for a moment.
    await wait(3_000);
    expect(row(OLD).innerHTML).not.toContain("bg-notice-soft");
  });

  it("leads there when the channel is open already", async () => {
    const server = longChat();
    const { rerender } = await open(server);
    expect(drawn()).not.toContain(OLD);
    rerender(view(server.channel(), OLD));
    await wait();
    expectShown();
  });

  it.each(["00000000-0000-4000-8000-000000000002", "kaputt"])(
    "says when there is none, as with %s",
    async (id) => {
      await open(longChat(), id);
      expect(screen.getByRole("alert").textContent).toBe(
        "Diese Nachricht gibt es hier nicht.",
      );
      expect(Math.abs(log().scrollTop)).toBe(0);
    },
  );
});

describe("writing", () => {
  it("sends with Enter, and not with Shift or while an input method composes", async () => {
    const server = fakeChat(1);
    await open(server);
    write("Eins");
    fireEvent.keyDown(field(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 });
    await wait();
    expect(server.count()).toBe(1);
    const release = server.hold("write");
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(false);
    expect(field().value).toBe("");
    expect(within(log()).getByText("Eins")).toBeTruthy();
    release();
    await wait();
    expect(server.count()).toBe(2);
    expect(within(log()).getAllByText("Eins")).toHaveLength(1);
  });

  it("leaves Enter to the text on a touch screen, where the button sends", async () => {
    const server = fakeChat(1);
    isTouch = true;
    await open(server);
    write("Eins");
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(true);
    await wait();
    expect(server.count()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Senden" }));
    await wait();
    expect(server.count()).toBe(2);
  });

  it("keeps a message that failed, to be sent again or given up", async () => {
    const server = fakeChat(1);
    await open(server);
    server.fail("write", 0);
    write("Eins");
    fireEvent.keyDown(field(), { key: "Enter" });
    write("Zwei");
    fireEvent.keyDown(field(), { key: "Enter" });
    await wait();
    const alerts = screen.getAllByRole("alert");
    expect(alerts.map(({ textContent }) => textContent)).toEqual([
      "Nicht gesendet. Keine Verbindung.",
      "Nicht gesendet. Keine Verbindung.",
    ]);
    server.fail("write", null);
    fireEvent.click(
      screen.getAllByRole("button", { name: "Erneut senden" })[0]!,
    );
    fireEvent.click(
      screen.getAllByRole("button", { name: "Verwerfen" }).at(-1)!,
    );
    await wait();
    expect(server.count()).toBe(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Zwei")).toBeNull();
  });

  it("keeps what was begun for each channel", async () => {
    const server = fakeChat(1);
    const { rerender } = await open(server);
    write("Begonnen");
    rerender(view({ ...server.channel(), id: "other", name: "Andere" }));
    await wait();
    expect(field().value).toBe("");
    write("Dort");
    rerender(view(server.channel()));
    await wait();
    expect(field().value).toBe("Begonnen");
  });

  it("mentions a member by name, and stores the account", async () => {
    const server = fakeChat(1);
    await open(server);
    act(() => field().focus());
    write("Hallo @an");
    field().setSelectionRange(9, 9);
    fireEvent.select(field());
    await wait(200);
    expect(screen.getByRole("option").textContent).toBe("Anna Muster");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(field().value).toBe("Hallo @Anna Muster ");
    expect(server.count()).toBe(1);
    fireEvent.keyDown(field(), { key: "Enter" });
    await wait();
    expect(server.api.write.mock.lastCall![1].body).toBe(
      "Hallo [@Anna Muster](buketz:account/anna)",
    );
  });

  it("offers to join in place of the field, and says when the channel is archived", async () => {
    const server = fakeChat(1);
    server.become({ joined: false });
    await open(server);
    expect(screen.queryByRole("textbox", { name: /^Nachricht/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Beitreten" }));
    await wait(1_000);
    expect(field()).toBeTruthy();
    write("Begonnen");
    server.become({ archived: true });
    act(() =>
      source().send("change", {
        ...{ type: "chat_channel", id: CHANNEL, kind: "upsert" },
        projectId: null,
      }),
    );
    await wait(1_000);
    expect(screen.getByText(/ist archiviert/)).toBeTruthy();
    // What was begun can still be copied.
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Noch nicht gesendet",
      }).value,
    ).toBe("Begonnen");
    expect(menuOf("m1")).toEqual(["Link kopieren", "Text kopieren"]);
  });
});

describe("what can be done with a message", () => {
  it("depends on whose it is and who manages the channel", async () => {
    const server = fakeChat(1);
    server.write(ME, "Meine");
    await open(server);
    const all = ["Link kopieren", "Text kopieren"];
    expect(menuOf("m1")).toEqual(all);
    expect(menuOf("m2")).toEqual([...all, "Bearbeiten", "Löschen"]);
    cleanup();
    server.become({ canManage: true });
    await open(server);
    expect(menuOf("m1")).toEqual([...all, "Löschen"]);
  });

  it("copies the address of the message", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await open(fakeChat(1));
    pick("m1", "Link kopieren");
    await wait();
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("/workspaces/w/chat/c?nachricht=m1"),
    );
    expect(screen.getByText("Link kopiert.")).toBeTruthy();
  });

  it("deletes after a question", async () => {
    const server = fakeChat(1);
    server.write(ME, "Meine");
    await open(server);
    pick("m2", "Löschen");
    const ask = within(
      screen.getByRole("dialog", { name: "Nachricht löschen?" }),
    );
    expect(within(row("m2")).getByText("Meine")).toBeTruthy();
    fireEvent.click(ask.getByRole("button", { name: "Löschen" }));
    await wait();
    expect(within(row("m2")).getByText("Nachricht gelöscht")).toBeTruthy();
    expect(within(row("m2")).queryByRole("menuitem")).toBeNull();
  });

  const edited = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Nachricht bearbeiten",
    });

  it("changes it where it stands, and Escape leaves it as it was", async () => {
    const server = fakeChat(1);
    server.write(ME, "Meine");
    await open(server);
    pick("m2", "Bearbeiten");
    expect(document.activeElement).toBe(edited());
    write("Anders", edited());
    fireEvent.keyDown(edited(), { key: "Escape" });
    expect(within(row("m2")).getByText("Meine")).toBeTruthy();
    pick("m2", "Bearbeiten");
    expect(edited().value).toBe("Meine");
    write("Anders", edited());
    fireEvent.keyDown(edited(), { key: "Enter" });
    await wait();
    expect(within(row("m2")).getByText("Anders")).toBeTruthy();
    expect(within(row("m2")).getByText("bearbeitet")).toBeTruthy();
  });

  it("loses no text to a change or deletion elsewhere", async () => {
    const server = fakeChat(1);
    server.write(ME, "Meine");
    await open(server);
    pick("m2", "Bearbeiten");
    write("Hier", edited());
    server.amend("m2", "Dort");
    fireEvent.keyDown(edited(), { key: "Enter" });
    await wait();
    expect(screen.getByRole("alert").textContent).toContain("geändert");
    expect(within(row("m2")).getByText("Dort")).toBeTruthy();
    expect(edited().value).toBe("Hier");
    say(server, server.amend("m2", null));
    expect(screen.getByRole("alert").textContent).toContain("gelöscht");
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Dein Text" })
        .value,
    ).toBe("Hier");
  });
});

describe("a finger that rests on a message", () => {
  it("opens its menu once it is lifted, and not after it moved", async () => {
    await open(fakeChat(1));
    const button = within(row("m1")).getByRole("button", { hidden: true });
    const opened = vi.fn();
    button.addEventListener("click", opened);
    const text = within(row("m1")).getByText("Text 1");
    const finger = {
      ...{ pointerType: "touch", isPrimary: true, bubbles: true },
      ...{ clientX: 50, clientY: 50 },
    };
    fireEvent(text, new PointerEvent("pointerdown", finger));
    fireEvent(
      text,
      new PointerEvent("pointermove", { ...finger, clientY: 90 }),
    );
    await wait(500);
    fireEvent.touchEnd(text);
    await wait();
    expect(opened).not.toHaveBeenCalled();
    fireEvent(text, new PointerEvent("pointerdown", finger));
    await wait(500);
    // Otherwise a click would follow.
    expect(fireEvent.touchEnd(text)).toBe(false);
    await wait();
    expect(opened).toHaveBeenCalledOnce();
  });
});

describe("a channel that is lost while it is open", () => {
  it("is gone with the workspace as well", async () => {
    await open(fakeChat(1));
    act(() => source().send("end", { reason: "access_lost" }));
    expect(
      screen.getByRole("heading", { name: "Nicht mehr verfügbar" }),
    ).toBeTruthy();
    expect(screen.queryByRole("log")).toBeNull();
  });

  it("says so and offers what was not sent, also after the next load", async () => {
    const server = fakeChat(1);
    await open(server);
    write("Begonnen");
    server.fail("changes", 404);
    server.fail("channel", 404);
    server.fail("messages", 404);
    act(() =>
      source().send("change", {
        ...{ type: "chat_channel_member", id: CHANNEL, kind: "delete" },
        projectId: null,
      }),
    );
    await wait(1_000);
    expect(
      screen.getByRole("heading", { name: "Nicht mehr verfügbar" }),
    ).toBeTruthy();
    expect(screen.queryByText("Team")).toBeNull();
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Nachricht" })
        .value,
    ).toBe("Begonnen");
    expect(createChat("again", ME, server.api).takeTexts(CHANNEL)).toEqual([
      { label: "Nachricht", text: "Begonnen" },
    ]);
  });
});

describe("the list of channels", () => {
  const channelOf = (
    name: string,
    more: Partial<ChatChannel> = {},
  ): ChatChannel => ({
    ...fakeChat().channel(),
    id: name,
    name,
    unread: 0,
    ...more,
  });
  async function list(channels: ChatChannel[], opened: string | null) {
    const server = fakeChat(1);
    server.api.channels.mockImplementation(async () => channels);
    server.api.channel.mockImplementation((async (id: string) =>
      channels.find((one) => one.id === id)) as never);
    await start(server);
    location.pathname = opened
      ? `/workspaces/w/chat/${opened}`
      : "/workspaces/w/chat";
    const element = (id: string | null) =>
      id === null ? (
        <ChatFrame workspaceId="w" accountId={ME}>
          <ChatStart workspaceId="w" account={{ id: ME, name: "Mira" }} />
        </ChatFrame>
      ) : (
        view(channels.find((one) => one.id === id)!)
      );
    const { rerender } = render(element(opened));
    await wait();
    return {
      server,
      show: async (id: string) => {
        rerender(element(id));
        await wait();
      },
    };
  }
  const nav = () =>
    within(screen.getByRole("navigation", { name: "Channels" }));
  const names = () =>
    nav()
      .queryAllByRole("link")
      .filter((link) => link.closest("ul"))
      .map((link) => link.getAttribute("href")!.split("/").at(-1));

  it("begins with those that have news, and holds the place of the one that is read", async () => {
    const { show } = await list(
      [
        channelOf("a"),
        channelOf("b", { lastPosition: 1, unread: 1 }),
        channelOf("c", { lastPosition: 1, unread: 1 }),
        channelOf("d", { archived: true, unread: 4 }),
      ],
      "a",
    );
    expect(names()).toEqual(["b", "c", "a"]);
    expect(nav().getByRole("link", { name: "b , 1 ungelesen" })).toBeTruthy();
    await show("c");
    await wait(READ_MS);
    expect(nav().getByRole("link", { current: "page" }).textContent).toBe("c");
    expect(names()).toEqual(["b", "c", "a"]);
    await show("b");
    expect(names()).toEqual(["b", "a", "c"]);
  });

  it("is searched with the keys and never endless", async () => {
    await list(
      Array.from({ length: 200 }, (_, i) =>
        channelOf(`k${String(i).padStart(3, "0")}`),
      ),
      "k199",
    );
    expect(names()).toHaveLength(51);
    expect(names().at(-1)).toBe("k199");
    expect(nav().getByText(/149 weitere/)).toBeTruthy();
    const search = nav().getByRole("searchbox", { name: "Channel suchen" });
    write("K12", search as HTMLTextAreaElement);
    expect(names()).toHaveLength(10);
    fireEvent.keyDown(search, { key: "Escape" });
    expect((search as HTMLInputElement).value).toBe("");
    write("K12", search as HTMLTextAreaElement);
    fireEvent.keyDown(search, { key: "Enter" });
    expect(router.push).toHaveBeenCalledWith("/workspaces/w/chat/k120");
  });

  it("opens the general one beside it without another address, and on a phone none", async () => {
    const channels = [channelOf("a"), channelOf("z", { general: true })];
    await list(channels, null);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("z");
    expect(nav().getByRole("link", { current: "page" }).textContent).toBe("z");
    cleanup();
    isWide = false;
    await list(channels, null);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Chat");
    expect(names()).toEqual(["a", "z"]);
    cleanup();
    await list([], null);
    expect(screen.getByText("Noch keine Channels")).toBeTruthy();
  });
});

describe("the channel of a place", () => {
  const place = { id: "p", kind: "project" as const, name: "Relaunch" };
  const ofPlace = (more: Partial<ChatChannel> = {}) => {
    const server = fakeChat(1);
    server.become({ kind: "place", place, memberCount: null, ...more });
    return server;
  };

  it("leads to the place, says that guests read along and can be hidden", async () => {
    const server = ofPlace({ guests: true });
    await open(server);
    expect(
      screen.getByRole("link", { name: "Zum Projekt" }).getAttribute("href"),
    ).toBe("/workspaces/w/projekte/p");
    expect(screen.getByText(/auch Gäste des Projekts mit/)).toBeTruthy();
    expect(
      screen.queryByRole("menuitem", { name: "Mitglieder", hidden: true }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Ausblenden", hidden: true }),
    );
    await wait(300);
    expect(server.api.hide).toHaveBeenCalledWith(CHANNEL, true);
    expect(
      screen.getByRole("menuitem", { name: "Einblenden", hidden: true }),
    ).toBeTruthy();
  });

  it("gives whoever may only read the reason in place of the field", async () => {
    await open(ofPlace({ canWrite: false, guests: false }));
    expect(screen.queryByRole("textbox", { name: /^Nachricht an/ })).toBeNull();
    expect(screen.getByText(/Recht zu kommentieren/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Beitreten" })).toBeNull();
    expect(screen.queryByText(/Gäste/)).toBeNull();
  });
});
