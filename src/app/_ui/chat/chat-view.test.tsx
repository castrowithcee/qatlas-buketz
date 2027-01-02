// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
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
import { ChatPerson } from "./chat-person";
import { ChatStart } from "./chat-start";
import { ThreadsView } from "./threads-view";
import { READ_MS } from "./reads";
import { WithFrameTexts } from "@/i18n/test-texts";
import { finderOf, WithPeople } from "../people-test";
import { CHANNEL, FakeSource, fakeChat, ME } from "./test-chat";
import { createChat, type WorkspaceChat } from "./workspace-chat";

const render = (ui: React.ReactElement) =>
  renderBare(ui, { wrapper: WithFrameTexts });

const location = vi.hoisted(() => ({ pathname: "/workspaces/w/chat/c" }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(window.location.search),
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
  document.cookie = "qatlas-one-chat-projects=; Path=/; Max-Age=0";
  router.push.mockClear();
  router.replace.mockClear();
  window.history.replaceState(null, "", "/");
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
const ANNA = "00000000-0000-4000-8000-00000000000a";
const find = vi.fn(
  finderOf([
    { id: ANNA, name: "Anna Muster" },
    { id: ME, name: "Mira" },
    { id: "tom", name: "Tom" },
  ]),
);
const view = (channel: ChatChannel, messageId: string | null = null) => (
  <WithPeople find={find}>
    <ChatFrame workspaceId="w" accountId={ME} maxFileBytes={100}>
      <ChannelView
        key={channel.id}
        workspaceId="w"
        account={{ id: ME, name: "Mira" }}
        channel={channel}
        messageId={messageId}
      />
    </ChatFrame>
  </WithPeople>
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
const menuButton = (id: string) =>
  within(row(id)).getByRole("button", { name: /^Nachricht von/, hidden: true });
const menuOf = (id: string) =>
  within(row(id))
    .getAllByRole("menuitem", { hidden: true })
    .map(({ textContent }) => textContent);
const pick = (id: string, name: string) =>
  fireEvent.click(
    within(row(id)).getByRole("menuitem", { name, hidden: true }),
  );

describe("the search in a channel", () => {
  const button = () =>
    screen.getByRole("button", { name: "In diesem Channel suchen" });
  const input = () =>
    screen.getByRole("combobox", { name: "Nachricht suchen", hidden: true });
  const hits = () => screen.getAllByRole("option", { hidden: true });
  const type = async (text: string) => {
    fireEvent.change(input(), { target: { value: text } });
    await wait(200);
  };

  it("finds messages and replies and leads to their place with the keyboard", async () => {
    const server = fakeChat();
    const { id: T } = server.write("anna", "Angebot der Kellerei");
    const { id: R } = server.reply(T, "tom", "Angebot angenommen");
    window.history.replaceState(null, "", "/workspaces/w/chat/c");
    await open(server);
    fireEvent.click(button());
    await wait();
    expect(hits().map(({ textContent }) => textContent)).toEqual([
      "Mit Filtern suchenNach Person und Zeitraum",
    ]);
    await type("Angebot");
    expect(server.api.find).toHaveBeenCalledWith(CHANNEL, "Angebot");
    expect(hits()).toHaveLength(2);
    expect(hits()[0]!.textContent).toContain("Angebot angenommen");
    expect(hits()[0]!.textContent).toContain("im Thread");
    expect(hits()[1]!.textContent).toContain("anna, Heute");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(router.push).toHaveBeenLastCalledWith(
      `/workspaces/w/chat/c?thread=${T}&nachricht=${R}`,
    );
    expect(document.activeElement).toBe(button());

    fireEvent.click(button());
    await wait();
    await type("Kellerei");
    fireEvent.click(hits()[0]!);
    expect(router.push).toHaveBeenLastCalledWith(
      `/workspaces/w/chat/c?nachricht=${T}`,
    );
  });

  it("says that nothing was found or that it cannot tell", async () => {
    const server = fakeChat(1);
    await open(server);
    fireEvent.click(button());
    await wait();
    await type("fehlt");
    expect(screen.getByText(/Nichts gefunden/)).toBeTruthy();
    server.api.find.mockRejectedValueOnce(new Error());
    await type("anders");
    expect(screen.getByText(/gerade nicht laden/)).toBeTruthy();
  });
});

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

  it("say from when on they are kept for a shorter time, until that is taken back", async () => {
    const server = fakeChat(1);
    server.keep({
      ...{ days: null, next: { days: 90, from: "2026-01-08T11:30:00.000Z" } },
    });
    await open(server);
    const notice =
      "Ab dem 8. Januar 2026 um 12:30 löscht Qatlas One hier Nachrichten, die älter als 90 Tage sind. Ein Thread zählt nach seiner letzten Antwort.";
    expect(screen.getByText(notice)).toBeTruthy();
    server.keep({ days: null, next: null });
    act(() =>
      source().send("change", {
        type: "chat_retention",
        id: "w",
        kind: "upsert",
        projectId: null,
      }),
    );
    await wait();
    expect(screen.queryByText(notice)).toBeNull();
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
    const button = menuButton("m198");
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

  it("leads there once more from the search in the channel", async () => {
    const path = `/workspaces/w/chat/c?nachricht=${OLD}`;
    window.history.replaceState(null, "", path);
    await open(longChat(), OLD);
    await wait(3_000);
    expect(row(OLD).innerHTML).not.toContain("bg-notice-soft");
    fireEvent.click(
      screen.getByRole("button", { name: "In diesem Channel suchen" }),
    );
    await wait();
    fireEvent.change(
      screen.getByRole("combobox", { name: "Nachricht suchen", hidden: true }),
      { target: { value: "Gesucht" } },
    );
    await wait(200);
    fireEvent.click(screen.getAllByRole("option", { hidden: true })[0]!);
    await wait();
    expect(router.push).not.toHaveBeenCalled();
    expectShown();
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
    expect(screen.getByRole("option", { name: "Anna Muster" })).toBeTruthy();
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(field().value).toBe("Hallo @Anna Muster ");
    expect(server.count()).toBe(1);
    fireEvent.keyDown(field(), { key: "Enter" });
    await wait();
    expect(server.api.write.mock.lastCall![1].body).toBe(
      `Hallo [@Anna Muster](qatlas-one:account/${ANNA})`,
    );
    expect(find.mock.lastCall![0]).toEqual({
      kind: "mentionable",
      at: { kind: "chat_channel", id: "c" },
    });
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
    const all = [
      "Im Thread antworten",
      "Alle Emojis",
      "Aufgabe daraus machen",
      "Link kopieren",
      "Text kopieren",
    ];
    expect(menuOf("m1")).toEqual(all);
    expect(menuOf("m2")).toEqual([...all, "Bearbeiten", "Löschen"]);
    cleanup();
    server.become({ canManage: true });
    await open(server);
    expect(menuOf("m1")).toEqual([...all, "Löschen"]);
  });

  it("takes a reaction at once, and back with a hint when it fails", async () => {
    const server = fakeChat(1);
    await open(server);
    const release = server.hold("react");
    server.fail("react", 0);
    fireEvent.click(
      within(row("m1")).getByRole("button", {
        name: "Mit 👍 reagieren",
        hidden: true,
      }),
    );
    const shown = () => row("m1").querySelector("[data-reaction]");
    expect(shown()!.getAttribute("aria-pressed")).toBe("true");
    release();
    await wait();
    expect(shown()).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(
      "Reaktion nicht gespeichert. Keine Verbindung.",
    );
  });

  it("offers every emoji with a search", async () => {
    const server = fakeChat(1);
    await open(server);
    fireEvent.click(
      within(row("m1")).getByRole("button", {
        name: "Alle Emojis",
        hidden: true,
      }),
    );
    // Loaded only now, which takes real time.
    vi.useRealTimers();
    const picker = () => screen.getByRole("dialog", { hidden: true });
    const search = within(picker()).getByRole("searchbox", { hidden: true });
    await waitFor(() =>
      expect(picker().querySelector("[data-emoji]")).toBeTruthy(),
    );
    fireEvent.change(search, { target: { value: "Daumen hoch" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    const first = document.activeElement as HTMLElement;
    expect(first.getAttribute("aria-label")).toBe("Daumen hoch");
    fireEvent.click(first);
    await waitFor(() =>
      expect(server.get("m1").reactions).toMatchObject([{ emoji: "👍" }]),
    );
    expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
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

describe("what a message names", () => {
  const TASK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const PAGE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const task = `:ref[]{task="${TASK}"}`;
  const cards = (inside: HTMLElement = row("m1")) =>
    [...inside.querySelectorAll<HTMLElement>("[data-card]")].map(
      ({ textContent }) => textContent,
    );
  const popover = (name: string) =>
    within(screen.getByRole("dialog", { name, hidden: true }));
  const make = (id: string) =>
    within(row(id)).getByRole("button", {
      name: "Aufgabe daraus machen",
      hidden: true,
    });
  const change = (type: string, id: string) =>
    act(() =>
      source().send("change", { type, id, kind: "upsert", projectId: null }),
    );

  it("stands on a card that keeps up, and in place of a text that is nothing else", async () => {
    const server = fakeChat();
    server.show("task", TASK, "Etiketten");
    server.write("anna", task);
    server.write("anna", `Siehe ${task} und :ref[Geheim]{page="${PAGE}"}`);
    await open(server);
    await wait(100);
    expect(row("m1").querySelector("[data-markdown]")).toBeNull();
    expect(cards()).toEqual(["Aufgabe: WEB-1 Etiketten, Status: Offen"]);
    const markdown = row("m2").querySelector("[data-markdown]")!;
    expect(markdown.textContent).toBe("Siehe Etiketten und Kein Zugriff");
    expect(cards(row("m2"))[1]).toBe("Seite: Kein Zugriff");
    expect(log().innerHTML).not.toContain("Geheim");
    fireEvent.click(within(row("m2")).getByRole("link", { name: "Etiketten" }));
    expect(router.push).toHaveBeenCalledWith(`/ziel/${TASK}`);

    server.show("task", TASK, "Etiketten", "Erledigt");
    change("task", TASK);
    await wait(500);
    expect(cards()).toEqual(["Aufgabe: WEB-1 Etiketten, Status: Erledigt"]);
    server.hide(TASK);
    change("task", TASK);
    await wait(500);
    expect(log().innerHTML).not.toContain("Etiketten");
    expect(cards()).toEqual(["Aufgabe: Kein Zugriff"]);
  });

  it("shows a few cards and the rest on demand", async () => {
    const server = fakeChat();
    const ids = [1, 2, 3, 4, 5].map((n) => TASK.slice(0, -1) + n);
    server.write("anna", ids.map((id) => `:ref[]{page="${id}"}`).join(" "));
    await open(server);
    expect(cards()).toHaveLength(3);
    fireEvent.click(
      within(row("m1")).getByRole("button", { name: "2 weitere" }),
    );
    expect(cards()).toHaveLength(5);
  });

  it("is found with the plus, stands in the field by its title and is sent as an address", async () => {
    const server = fakeChat(1);
    const FILE = TASK.slice(0, -1) + "9";
    server.show("file", FILE, "Preisliste");
    server.show("page", PAGE, "Anforderungen");
    const { rerender } = await open(server);
    write("Siehe hier");
    field().setSelectionRange(5, 5);
    fireEvent.click(
      screen.getByRole("button", { name: "Anhängen oder verlinken" }),
    );
    await wait(200);
    const search = popover("Anhängen oder verlinken").getByRole("combobox", {
      hidden: true,
    });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "Preis" } });
    await wait(200);
    expect(
      popover("Anhängen oder verlinken")
        .getAllByRole("option", { hidden: true })
        .map(({ textContent }) => textContent),
    ).toEqual(["PreislisteDatei in Website"]);
    // The form around it does not get the key.
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
    expect(server.count()).toBe(1);
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe("Siehe Preisliste hier");
    expect(field().selectionStart).toBe("Siehe Preisliste ".length);
    fireEvent.keyDown(field(), { key: "Enter" });
    await wait();
    expect(server.api.write.mock.lastCall![1].body).toMatch(
      /^Siehe http\S+ hier$/,
    );

    const address = `${window.location.origin}/api/v1/files/${FILE}/content`;
    write(`Neu: ${address}`);
    // It comes in later, and changes nothing under whoever writes.
    await wait(100);
    expect(field().value).toBe(`Neu: ${address}`);
    expect(cards(field().form!)).toEqual(["Datei: Preisliste"]);
    // What was begun comes back by the title that is known by now.
    rerender(view({ ...server.channel(), id: "other", name: "Andere" }));
    await wait();
    rerender(view(server.channel()));
    await wait();
    expect(field().value).toBe("Neu: Preisliste");
    write("Neu: Preislisten");
    expect(cards(field().form!)).toEqual([]);
    write("");
    write(`Neu: ${address}`);
    await wait(100);
    expect(cards(field().form!)).toEqual(["Datei: Preisliste"]);
    // It is the same while it is not sent.
    server.fail("write", 0);
    fireEvent.keyDown(field(), { key: "Enter" });
    await wait(100);
    const failed = [...log().querySelectorAll<HTMLElement>("[data-row]")].at(
      -1,
    )!;
    expect(cards(failed)).toEqual(["Datei: Preisliste"]);
    expect(failed.querySelector("[data-markdown]")!.textContent).toBe(
      "Neu: Preisliste",
    );
    expect(field().value).toBe("");
  });

  it("stands by its title in a message that is changed, which stores the address", async () => {
    const server = fakeChat();
    const FILE = TASK.slice(0, -1) + "9";
    const address = `${window.location.origin}/api/v1/files/${FILE}/content`;
    server.show("file", FILE, "Preisliste");
    server.write(ME, `Siehe ${address}`);
    await open(server);
    await wait(100);
    const edited = () =>
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Nachricht bearbeiten",
      });
    pick("m1", "Bearbeiten");
    expect(edited().value).toBe("Siehe Preisliste");
    // Nothing was changed.
    fireEvent.keyDown(edited(), { key: "Enter" });
    await wait();
    expect(server.api.change).not.toHaveBeenCalled();
    pick("m1", "Bearbeiten");
    write("Siehe Preisliste.", edited());
    fireEvent.keyDown(edited(), { key: "Enter" });
    await wait();
    expect(server.get("m1").body).toBe(`Siehe ${address}.`);
  });

  it("mentions somebody whom the button finds, and Enter sends right after", async () => {
    const server = fakeChat(1);
    await open(server);
    write("Danke");
    field().setSelectionRange(5, 5);
    const button = screen.getByRole("button", { name: "Jemanden erwähnen" });
    fireEvent.click(button);
    await wait(200);
    const search = () =>
      popover("Jemanden erwähnen").getByRole("combobox", { hidden: true });
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
    expect(document.activeElement).toBe(field());
    fireEvent.click(button);
    await wait(200);
    // The own account comes first.
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(field().value).toBe("Danke @Tom ");
    fireEvent.select(field());
    await wait(200);
    expect(screen.queryByRole("option")).toBeNull();
    fireEvent.keyDown(field(), { key: "Enter" });
    await wait();
    expect(server.api.write.mock.lastCall![1].body).toBe(
      "Danke [@Tom](qatlas-one:account/tom)",
    );
  });

  it("becomes a task with two clicks, which stands at the message from then on", async () => {
    const server = fakeChat(1);
    server.setProjects([
      { id: "p1", name: "Alpha" },
      { id: "p2", name: "Website" },
    ]);
    await open(server);
    const options = () =>
      popover("Aufgabe anlegen in")
        .getAllByRole("option", { hidden: true })
        .map(({ textContent }) => textContent);
    fireEvent.click(make("m1"));
    await wait(200);
    expect(options()).toEqual(["Alpha", "Website"]);
    fireEvent.click(
      popover("Aufgabe anlegen in").getByRole("option", {
        name: "Website",
        hidden: true,
      }),
    );
    await wait(100);
    expect(server.api.makeTask).toHaveBeenCalledWith(CHANNEL, "m1", "p2");
    expect(cards()).toEqual(["Aufgabe: WEB-1 Text 1, Status: Offen"]);
    expect(screen.getByText(/Aufgabe in „Website“ angelegt/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Aufgabe öffnen" }).getAttribute("href"),
    ).toMatch(/^\/workspaces\/w\/projekte\/p2\/aufgaben\//);
    // Now it leads there.
    pick("m1", "Zur Aufgabe");
    expect(router.push).toHaveBeenCalledWith(
      expect.stringMatching(/^\/ziel\//),
    );

    server.write("anna", "Zwei");
    say(server, server.get("m2"));
    fireEvent.click(make("m2"));
    await wait(200);
    expect(options()).toEqual(["Website", "Alpha"]);
  });

  it("says why there is no task", async () => {
    const server = fakeChat(1);
    server.setProjects([]);
    await open(server);
    fireEvent.click(make("m1"));
    await wait(200);
    expect(
      popover("Aufgabe anlegen in").getByText(/noch kein Projekt/),
    ).toBeTruthy();
    fireEvent.keyDown(
      popover("Aufgabe anlegen in").getByRole("combobox", { hidden: true }),
      { key: "Escape" },
    );
    server.setProjects([{ id: "p1", name: "Alpha" }]);
    const makeOne = async () => {
      fireEvent.click(make("m1"));
      await wait(200);
      fireEvent.click(
        popover("Aufgabe anlegen in").getByRole("option", { hidden: true }),
      );
      await wait(100);
    };
    server.fail("makeTask", 403);
    await makeOne();
    expect(screen.getByRole("alert").textContent).toBe(
      "Keine Aufgabe angelegt. Dir fehlt das Recht dazu, im Projekt oder in diesem Channel.",
    );
    // Somebody else was faster, and this browser has not heard of it yet.
    server.fail("makeTask", null);
    await server.api.makeTask(CHANNEL, "m1", "p1");
    await makeOne();
    expect(screen.getByRole("alert").textContent).toBe(
      "Aus dieser Nachricht gibt es schon eine Aufgabe.",
    );
    expect(cards()).toHaveLength(1);
  });
});

describe("a finger that rests on a message", () => {
  it("opens its menu once it is lifted, and not after it moved", async () => {
    await open(fakeChat(1));
    const button = menuButton("m1");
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
        <WithPeople find={find}>
          <ChatFrame workspaceId="w" accountId={ME} maxFileBytes={100}>
            <ChatStart workspaceId="w" account={{ id: ME, name: "Mira" }} />
          </ChatFrame>
        </WithPeople>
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
    type("K12");
    expect(options()).toHaveLength(10);
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search().value).toBe("");
    expect(names()).toHaveLength(51);
    type("K12");
    // At once, whatever the server says about people.
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(router.push).toHaveBeenCalledWith("/workspaces/w/chat/k120");
    expect(search().value).toBe("");
  });

  it("shows the direct conversations below, with what is new there", async () => {
    const server = fakeChat(2);
    direct(server);
    // So that nothing is read.
    isFocused = false;
    await start(server);
    render(view(server.channel()));
    await wait();
    const below = within(
      nav().getByRole("list", { name: "Direktnachrichten" }),
    );
    expect(
      below.getByRole("link", { name: "Anna Muster , 2 ungelesen" }),
    ).toBeTruthy();
    expect(nav().queryByRole("button", { name: "Mehr anzeigen" })).toBeNull();
    // Further channels are none.
    expect(nav().getByText(/^Noch keine\./)).toBeTruthy();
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
    // A guest without a channel can write to somebody all the same.
    expect(
      nav().getByRole("button", { name: "Nachricht schreiben" }),
    ).toBeTruthy();
  });
});

/** The channel of the server is the direct conversation with Anna. */
const direct = (server: Server, more: Partial<ChatChannel> = {}) =>
  server.become({
    kind: "direct",
    name: "Anna Muster",
    person: { id: ANNA, name: "Anna Muster", deleted: false },
    memberCount: null,
    ...more,
  });
const search = () =>
  screen.getByRole<HTMLInputElement>("combobox", {
    name: "Person oder Channel suchen",
  });
const type = (value: string) => {
  fireEvent.change(search(), { target: { value } });
};
const key = (name: string) => fireEvent.keyDown(search(), { key: name });
const options = () => screen.queryAllByRole("option");
const selected = () =>
  document.getElementById(search().getAttribute("aria-activedescendant")!)
    ?.textContent;
const TYPED = 150;

describe("finding somebody in the chat", () => {
  const id = (n: number) =>
    `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
  const people = [
    { id: id(1), name: "Anna Berger", groups: [{ id: "g", name: "Verkauf" }] },
    { id: id(2), name: "Anna Becker" },
    { id: id(3), name: "Ben Teamer" },
  ];
  const person = (n: number) => `/workspaces/w/chat/mit/${id(n)}`;
  const ask = finderOf(people);
  /** Every question waits until the test answers it. */
  let asked: { text: string; answer: () => Promise<void> }[] = [];
  beforeEach(async () => {
    asked = [];
    find.mockImplementation(
      (scope, input) =>
        new Promise((resolve) => {
          asked.push({
            text: input.text,
            answer: () => act(async () => resolve(await ask(scope, input))),
          });
        }),
    );
    await open(fakeChat(1));
  });
  afterEach(() => {
    find.mockImplementation(finderOf([{ id: ANNA, name: "Anna Muster" }]));
  });

  it("asks for whom one can write to, and marks the best one", async () => {
    type("ann");
    await wait(TYPED);
    expect(find).toHaveBeenLastCalledWith(
      { kind: "chat_direct", workspaceId: "w" },
      { text: "ann", recent: [] },
    );
    await asked[0]!.answer();
    expect(screen.getByRole("group", { name: "Personen" })).toBeTruthy();
    expect(search().getAttribute("aria-expanded")).toBe("true");
    expect(selected()).toContain("Anna Berger");
    expect(selected()).toContain("Verkauf");
    expect(screen.getByText("2 Treffer").getAttribute("role")).toBe("status");
    key("ArrowDown");
    key("ArrowDown");
    expect(selected()).toContain("Anna Becker");
    key("Enter");
    expect(router.push.mock.calls).toEqual([[person(2)]]);
    expect(options()).toHaveLength(0);
  });

  it("opens with an early Enter whoever belongs to what was typed", async () => {
    type("ben");
    await wait(TYPED);
    await asked[0]!.answer();
    type("anna be");
    // Ben still stands there.
    expect(selected()).toContain("Ben Teamer");
    key("ArrowDown");
    key("Enter");
    expect(router.push).not.toHaveBeenCalled();
    await wait(TYPED);
    await asked[1]!.answer();
    await wait();
    expect(router.push.mock.calls).toEqual([[person(1)]]);
  });

  it("never lets an earlier answer win, and forgets Enter when more is typed", async () => {
    type("ben");
    await wait(TYPED);
    key("Enter");
    type("bec");
    await wait(TYPED);
    await asked[0]!.answer();
    expect(options()).toHaveLength(0);
    await asked[1]!.answer();
    expect(options()).toHaveLength(1);
    await asked[0]!.answer();
    await wait();
    expect(selected()).toContain("Anna Becker");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("has a channel first when its name begins like that, otherwise a person", async () => {
    type("team");
    expect(selected()).toBe("Team");
    await wait(TYPED);
    await asked[0]!.answer();
    expect(options().map(({ textContent }) => textContent)).toEqual([
      "Team",
      "BTBen Teamer",
    ]);
    type("eam");
    await wait(TYPED);
    await asked[1]!.answer();
    expect(options().map(({ textContent }) => textContent)).toEqual([
      "BTBen Teamer",
      "Team",
    ]);
  });

  it("says when there is nobody, and when they could not be loaded", async () => {
    type("xyz");
    await wait(TYPED);
    expect(screen.getByText("Wird geladen…")).toBeTruthy();
    await asked[0]!.answer();
    expect(screen.getByText("Nichts gefunden")).toBeTruthy();
    find.mockRejectedValueOnce(new Error("offline"));
    type("eam");
    key("Enter");
    await wait(TYPED);
    expect(screen.getByText(/Personen wurden nicht geladen/)).toBeTruthy();
    // It would have been somebody else.
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("a direct conversation", () => {
  it("shows the person, and can only be hidden", async () => {
    const server = fakeChat(1);
    direct(server);
    await open(server);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Anna Muster",
    );
    expect(field().placeholder).toBe("Nachricht an Anna Muster");
    const menu = within(
      screen.getByRole("menu", { name: "Menü der Unterhaltung", hidden: true }),
    );
    expect(
      menu
        .getAllByRole("menuitem", { hidden: true })
        .map(({ textContent }) => textContent),
    ).toEqual(["Ausblenden"]);
    fireEvent.click(menu.getByRole("menuitem", { hidden: true }));
    await wait(300);
    expect(server.api.hide).toHaveBeenCalledWith(CHANNEL, true);
    expect(menu.getByRole("menuitem", { hidden: true }).textContent).toBe(
      "Einblenden",
    );
    const listed = () =>
      within(
        screen.getByRole("list", { name: "Direktnachrichten" }),
      ).queryAllByRole("link");
    expect(listed()).toHaveLength(0);
    server.become({ hidden: false });
    say(server, server.write("anna", "Bin wieder da"));
    expect(listed()).toHaveLength(1);
  });

  it("gives a short reason in place of the field, and nothing about anybody's rights", async () => {
    const server = fakeChat(1);
    direct(server, { canWrite: false });
    await open(server);
    expect(screen.queryByRole("textbox", { name: /^Nachricht an/ })).toBeNull();
    expect(
      screen.getByText("Du kannst dieser Person gerade nicht schreiben."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Beitreten" })).toBeNull();
    cleanup();
    const gone = fakeChat(1);
    direct(gone, {
      canWrite: false,
      name: "Gelöschtes Konto",
      person: { id: ANNA, name: "Gelöschtes Konto", deleted: true },
    });
    await open(gone);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Gelöschtes Konto",
    );
    expect(screen.getByText(/Dieses Konto gibt es nicht mehr/)).toBeTruthy();
  });

  it("is called like the agent when it is with one, also once that is deleted", async () => {
    const server = fakeChat(1);
    const agent = {
      ...{ id: "a", name: "Martina", deleted: false },
      ...{ workspaceAgent: true, reachable: true, runningUntil: null },
    };
    const about = { kind: "agent", name: "Martina", person: null } as const;
    direct(server, { ...about, agent });
    await open(server);
    expect(field().placeholder).toBe("Nachricht an Martina");
    expect(
      screen.getByRole("button", { name: "In dieser Unterhaltung suchen" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("region", { name: "Unterhaltung mit Martina" }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Agents" })).getByRole("link")
        .textContent,
    ).toContain("Martina");
    expect(
      within(
        screen.getByRole("list", { name: "Direktnachrichten" }),
      ).queryAllByRole("link"),
    ).toHaveLength(0);
    cleanup();
    const gone = fakeChat(1);
    direct(gone, {
      ...{ ...about, canWrite: false },
      agent: { ...agent, deleted: true },
    });
    await open(gone);
    expect(screen.getByText(/Diesen Agent gibt es nicht mehr/)).toBeTruthy();
  });

  it("opens by the person, with the focus in the field", async () => {
    const server = fakeChat();
    direct(server);
    await start(server);
    location.pathname = `/workspaces/w/chat/mit/${ANNA}`;
    const page = <ChatPerson workspaceId="w" accountId={ME} personId={ANNA} />;
    const { rerender } = render(page);
    await wait();
    expect(server.api.converse).toHaveBeenCalledWith(ANNA);
    expect(router.replace).toHaveBeenCalledWith(`/workspaces/w/chat/c`);
    rerender(view(server.channel()));
    await wait();
    expect(document.activeElement).toBe(field());
    // Only that once.
    cleanup();
    render(view(server.channel()));
    await wait();
    expect(document.activeElement).toBe(document.body);
  });

  it("does not open with whom one cannot write to, and tries again after a failure", async () => {
    const server = fakeChat();
    await start(server);
    server.fail("converse", 503);
    render(<ChatPerson workspaceId="w" accountId={ME} personId={ANNA} />);
    await wait();
    expect(screen.getByText(/lässt sich gerade nicht öffnen/)).toBeTruthy();
    server.fail("converse", 404);
    fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await wait();
    expect(
      screen.getByText("Du kannst dieser Person gerade nicht schreiben."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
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

  const make = () =>
    screen.getByRole("button", { name: "Aufgabe daraus machen" });
  it("makes a task from a message in its project without a choice, once", async () => {
    const server = ofPlace();
    await open(server);
    fireEvent.click(make());
    fireEvent.click(make());
    await wait(100);
    expect(server.api.makeTask).toHaveBeenCalledExactlyOnceWith(
      CHANNEL,
      "m1",
      "p",
    );
    expect(server.api.taskProjects).not.toHaveBeenCalled();
    expect(
      screen.getByText(new RegExp(`Aufgabe in „${place.name}“ angelegt`)),
    ).toBeTruthy();
  });

  it("asks for the project in the channel of a teamspace", async () => {
    const server = ofPlace({ place: { ...place, kind: "teamspace" } });
    server.setProjects([{ id: "p1", name: "Alpha" }]);
    await open(server);
    fireEvent.click(make());
    await wait(200);
    expect(
      screen.getByRole("option", { name: "Alpha", hidden: true }),
    ).toBeTruthy();
    expect(server.api.makeTask).not.toHaveBeenCalled();
  });

  it("gives whoever may only read the reason in place of the field", async () => {
    await open(ofPlace({ canWrite: false, guests: false }));
    expect(screen.queryByRole("textbox", { name: /^Nachricht an/ })).toBeNull();
    expect(screen.getByText(/Recht zu kommentieren/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Beitreten" })).toBeNull();
    expect(screen.queryByText(/Gäste/)).toBeNull();
  });
});

describe("a thread beside its channel", () => {
  const T = "00000000-0000-4000-8000-00000000000a";
  const U = "00000000-0000-4000-8000-00000000000b";
  /** Two messages of the account, the first one with replies of somebody else. */
  function answered(replies = 2) {
    const server = fakeChat();
    server.write(ME, "Frage", T);
    server.write(ME, "Andere", U);
    server.readTo(2);
    for (let i = 1; i <= replies; i++) {
      server.reply(T, "tom", `Antwort ${i}`, `r${i}`);
    }
    return server;
  }
  const thread = () =>
    within(screen.getByRole("complementary", { name: "Thread" }));
  const isOpen = () =>
    screen.queryByRole("complementary", { name: "Thread" }) !== null;
  const channelLog = () => screen.getByRole("log", { name: /^Nachrichten/ });
  const replies = () => thread().getByRole("log", { name: /^Antworten/ });
  const rowIn = (box: HTMLElement, id: string) =>
    box.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
  const answers = () => screen.getByRole("button", { name: /^2 Antworten/ });
  const answer = () =>
    thread().getByRole<HTMLTextAreaElement>("textbox", { name: "Antworten" });
  const address = () => window.location.pathname + window.location.search;
  const tell = (server: Server, reply: ChatMessage) =>
    act(() => {
      for (const [type, data] of server.replyEvents(reply)) {
        source().send(type, data);
      }
    });

  it("opens from the number of replies, and what is written there stays out of the channel", async () => {
    const server = answered();
    window.history.replaceState(null, "", "/workspaces/w/chat/c");
    await open(server);
    expect(answers().textContent).toContain("2 neu");
    act(() => answers().focus());
    fireEvent.click(answers());
    await wait();
    expect(address()).toBe(`/workspaces/w/chat/c?thread=${T}`);
    expect(document.activeElement).toBe(answer());
    expect(within(rowIn(replies(), T)).getByText("Frage")).toBeTruthy();
    expect(within(rowIn(replies(), T)).getByText("2 Antworten")).toBeTruthy();
    expect(within(replies()).getByText("Antwort 2")).toBeTruthy();
    write("Danke", answer());
    fireEvent.keyDown(answer(), { key: "Enter" });
    await wait();
    expect(within(replies()).getByText("Danke")).toBeTruthy();
    expect(within(channelLog()).queryByText("Danke")).toBeNull();
    expect(server.count()).toBe(2);
    await wait(READ_MS);
    expect(server.threadState(T).unread).toBe(0);

    fireEvent.keyDown(answer(), { key: "Escape" });
    await wait();
    expect(isOpen()).toBe(false);
    expect(address()).toBe("/workspaces/w/chat/c");
    expect(document.activeElement!.hasAttribute("data-thread")).toBe(true);
  });

  it("opens by its address, and from a message that nobody has replied to", async () => {
    const server = answered();
    const own = `/workspaces/w/chat/c?thread=${T}`;
    window.history.replaceState(null, "", own);
    await open(server);
    expect(within(replies()).getByText("Antwort 1")).toBeTruthy();
    // Nobody asked for the focus.
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(
      within(rowIn(channelLog(), U)).getByRole("button", {
        name: "Im Thread antworten",
        hidden: true,
      }),
    );
    await wait();
    expect(address()).toBe(`/workspaces/w/chat/c?thread=${U}`);
    expect(within(replies()).getByText("Noch keine Antworten")).toBeTruthy();
    fireEvent.click(thread().getByRole("button", { name: "Thread schließen" }));
    await wait();
    expect(isOpen()).toBe(false);
    // There is nothing behind it that going back could lead to.
    expect(address()).toBe("/workspaces/w/chat/c");
    expect(document.activeElement).toBe(
      rowIn(channelLog(), U).querySelector("article"),
    );
  });

  it("leads to a reply, whose menu copies that address", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const server = answered(1);
    const R = "00000000-0000-4000-8000-00000000000c";
    server.reply(T, "tom", "Gesucht", R);
    for (let i = 0; i < 198; i++) server.reply(T, "tom", `Später ${i}`);
    const own = `/workspaces/w/chat/c?thread=${T}&nachricht=${R}`;
    window.history.replaceState(null, "", own);
    await open(server);
    expect(document.activeElement!.textContent).toContain("Gesucht");
    const menu = within(rowIn(replies(), R));
    fireEvent.click(
      menu.getByRole("menuitem", { name: "Link kopieren", hidden: true }),
    );
    await wait();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(own));
    expect(menu.queryByText("Im Thread antworten")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    // Of 200 replies only those around what is in sight are drawn.
    replies().scrollTop = 0;
    fireEvent.scroll(replies());
    await wait();
    expect(replies().querySelectorAll("[data-row]").length).toBeLessThan(80);
  });

  it("keeps the place of a first message that was deleted", async () => {
    const server = answered();
    await open(server);
    say(server, server.amend(T, null));
    expect(
      within(rowIn(channelLog(), T)).getByText("Nachricht gelöscht"),
    ).toBeTruthy();
    fireEvent.click(answers());
    await wait();
    expect(
      within(rowIn(replies(), T)).getByText("Nachricht gelöscht"),
    ).toBeTruthy();
    expect(within(replies()).getByText("Antwort 1")).toBeTruthy();
    expect(answer()).toBeTruthy();
  });

  it("is a page of its own where there is no room, and the channel under it is not read", async () => {
    isWide = false;
    const server = answered();
    window.history.replaceState(null, "", "/workspaces/w/chat/c");
    await open(server);
    fireEvent.click(answers());
    await wait();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Thread",
    );
    say(server, server.write("anna", "Neu im Channel"));
    tell(server, server.reply(T, "tom", "Neu im Thread"));
    await wait(READ_MS);
    expect(server.threadState(T).unread).toBe(0);
    expect(server.state().unread).toBe(1);
    fireEvent.click(screen.getByRole("link", { name: "Zurück zum Channel" }));
    await wait(READ_MS);
    expect(isOpen()).toBe(false);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Team");
    expect(server.state().unread).toBe(0);
  });

  it("says when there is none", async () => {
    window.history.replaceState(null, "", `/workspaces/w/chat/c?thread=${U}`);
    await open(fakeChat(1));
    expect(
      thread().getByText("Diesen Thread gibt es hier nicht."),
    ).toBeTruthy();
    expect(within(channelLog()).getByText("Text 1")).toBeTruthy();
  });

  it("is found in the overview, with what is new there", async () => {
    const server = answered();
    server.reply(U, ME, "Nachtrag");
    location.pathname = "/workspaces/w/chat/threads";
    await start(server);
    render(
      <ChatFrame workspaceId="w" accountId={ME} maxFileBytes={100}>
        <ThreadsView workspaceId="w" accountId={ME} />
      </ChatFrame>,
    );
    await wait();
    const nav = within(screen.getByRole("navigation", { name: "Channels" }));
    const entry = nav.getByRole("link", { name: "Threads , 2 ungelesen" });
    expect(entry.getAttribute("aria-current")).toBe("page");
    const links = () =>
      within(screen.getByRole("main"))
        .getAllByRole("link")
        .filter((link) => link.getAttribute("href")!.includes("?thread="));
    expect(links().map((link) => link.getAttribute("href"))).toEqual([
      `/workspaces/w/chat/c?thread=${U}`,
      `/workspaces/w/chat/c?thread=${T}`,
    ]);
    expect(links()[0]!.textContent).not.toContain("neue");
    expect(links()[1]!.textContent).toMatch(
      /Team2 neue Antworten.*Frage.*2 AntwortenLetzte Antwort: Heute, 01:00/,
    );
    tell(server, server.reply(T, "tom", "Noch eine"));
    expect(links()[0]!.textContent).toContain("3 neue Antworten");
  });
});

describe("agents", () => {
  const AGENT = "00000000-0000-4000-8000-0000000000aa";
  const martina = {
    ...{ id: AGENT, name: "Martina" },
    ...{ workspaceAgent: false, reachable: true, runningUntil: null },
  };
  const until = () => new Date(Date.now() + 90_000).toISOString();
  const withAgent = (server: Server, more: Partial<typeof martina> = {}) =>
    server.become({
      ...{ kind: "agent", name: "Martina", person: null, memberCount: null },
      agent: { ...martina, ...more, deleted: false },
    });

  it("says in their conversation whether they run, until the time is over", async () => {
    const server = fakeChat(1);
    withAgent(server);
    await open(server);
    expect(
      screen.getByText(
        "Martina läuft gerade nicht und liest deine Nachricht beim nächsten Start.",
      ),
    ).toBeTruthy();
    act(() =>
      source().send("chat_agent", { agentId: AGENT, runningUntil: until() }),
    );
    expect(screen.getByText("Martina läuft gerade und antwortet")).toBeTruthy();
    await wait(91_000);
    expect(screen.getByText(/läuft gerade nicht und liest/)).toBeTruthy();
  });

  it("tells that a token cannot read, and who reads along", async () => {
    const server = fakeChat(1);
    withAgent(server, { reachable: false, workspaceAgent: true });
    await open(server);
    expect(
      screen.getByText("Sein Token darf den Chat nicht lesen."),
    ).toBeTruthy();
    // Without the right there is no page to lead to.
    expect(screen.queryByRole("link", { name: "Zu den Tokens" })).toBeNull();
    expect(
      screen.getByText("Mitlesen kann, wer ein Token dieses Agents hat."),
    ).toBeTruthy();
    cleanup();
    const own = fakeChat(1);
    withAgent(own, { reachable: false });
    await open(own);
    expect(
      screen.getByRole("link", { name: "Zu den Tokens" }).getAttribute("href"),
    ).toBe("/konto/tokens");
  });

  it("can be written to from the list", async () => {
    const server = fakeChat();
    server.agents.writable = [martina];
    await open(server);
    fireEvent.click(screen.getByRole("button", { name: "Agent anschreiben" }));
    await wait(200);
    fireEvent.click(
      screen.getByRole("option", { name: /Martina/, hidden: true }),
    );
    await wait();
    expect(server.api.converseWithAgent).toHaveBeenCalledWith(AGENT);
    expect(router.push).toHaveBeenCalledWith("/workspaces/w/chat/c");
  });

  it("are mentioned after @, with a line when they do not run", async () => {
    const server = fakeChat(1);
    server.agents.mentionable = [martina];
    await open(server);
    write("Danke @Mart");
    field().setSelectionRange(11, 11);
    fireEvent.select(field());
    await wait(200);
    const option = screen.getByRole("option", { name: /Martina/ });
    expect(option.textContent).toContain("Agent · läuft gerade nicht");
    fireEvent.click(option);
    await wait();
    expect(field().value).toBe("Danke @Martina ");
    expect(
      screen.getByText(
        "Martina läuft gerade nicht und liest das beim nächsten Start.",
      ),
    ).toBeTruthy();
    act(() =>
      source().send("chat_agent", { agentId: AGENT, runningUntil: until() }),
    );
    expect(screen.queryByText(/liest das beim nächsten Start/)).toBeNull();
    fireEvent.keyDown(field(), { key: "Enter" });
    await wait();
    expect(server.api.write.mock.lastCall![1].body).toBe(
      `Danke [@Martina](qatlas-one:agent/${AGENT})`,
    );
  });
});
