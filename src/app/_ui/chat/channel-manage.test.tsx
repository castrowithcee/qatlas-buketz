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
import type { ChatChannel } from "./api";
import { ChannelBrowse } from "./channel-browse";
import { ChannelView } from "./channel-view";
import { ChatFrame } from "./chat-frame";
import { FakeSource, fakeChat, ME } from "./test-chat";
import { finderOf, WithPeople } from "../people-test";
import { createChat, type WorkspaceChat } from "./workspace-chat";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/w/chat",
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
const current = vi.hoisted(() => ({ chat: null as unknown }));
vi.mock("./workspace-chat", async (original) => ({
  ...(await original<typeof import("./workspace-chat")>()),
  chatOf: () => current.chat,
}));

let ends: (() => void)[] = [];
let workspaces = 0;

// happy-dom has no popover and no dialog API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
  HTMLElement.prototype.showPopover ??= () => {};
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  vi.spyOn(window, "matchMedia").mockImplementation(
    () =>
      ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList,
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

const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

type Server = ReturnType<typeof fakeChat>;

/** The list of an account: the general channel, unless it is a guest, and the one under test. */
async function start(server: Server, { guest = false } = {}) {
  const general: ChatChannel = {
    ...fakeChat().channel(),
    id: "g",
    name: "allgemein",
    general: true,
  };
  server.api.channels.mockImplementation(async () =>
    guest ? [server.channel()] : [general, server.channel()],
  );
  const chat = createChat(`manage${++workspaces}`, ME, server.api);
  current.chat = chat;
  ends.push(chat.start());
  await wait();
  return chat;
}

async function open(server: Server, options?: { guest?: boolean }) {
  await start(server, options);
  render(
    <WithPeople
      find={finderOf([{ id: "gast", name: "Gabi Gast", external: true }])}
    >
      <ChatFrame workspaceId="w" accountId={ME} maxFileBytes={100}>
        <ChannelView
          workspaceId="w"
          account={{ id: ME, name: "Mira" }}
          channel={server.channel()}
        />
      </ChatFrame>
    </WithPeople>,
  );
  await wait();
}

const click = async (role: "button" | "menuitem", name: string | RegExp) => {
  fireEvent.click(screen.getByRole(role, { name, hidden: true }));
  await wait();
};
const menu = () =>
  within(screen.getByRole("menu", { name: "Channel-Menü", hidden: true }))
    .getAllByRole("menuitem", { hidden: true })
    .map(({ textContent }) => textContent);
const dialog = () => screen.getByRole("dialog", { hidden: true });
const type = (name: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });

describe("creating a channel", () => {
  it("opens it and lists it, and is not offered to a guest", async () => {
    const server = fakeChat();
    await open(server);
    await click("button", "Channel anlegen");
    expect(dialog().textContent).toContain("später nicht ändern");
    type("Name", " einkauf ");
    fireEvent.click(screen.getByRole("radio", { name: /Privat/ }));
    await click("button", "Anlegen");
    expect(server.api.create).toHaveBeenCalledWith({
      name: "einkauf",
      kind: "private",
    });
    expect(router.push).toHaveBeenCalledWith("/workspaces/w/chat/new");
    expect(screen.getByRole("link", { name: /einkauf/ })).toBeTruthy();
    cleanup();
    await open(fakeChat(), { guest: true });
    expect(
      screen.queryByRole("button", { name: "Channel anlegen" }),
    ).toBeNull();
    expect(screen.queryByRole("link", { name: /durchsuchen/ })).toBeNull();
  });
});

describe("browsing the channels", () => {
  const channel = (
    i: number,
    more: Partial<ChatChannel> = {},
  ): ChatChannel => ({
    ...fakeChat().channel(),
    id: `k${i}`,
    name: `kanal-${String(i).padStart(3, "0")}`,
    joined: false,
    ...more,
  });
  async function browse(server: Server, options?: { guest?: boolean }) {
    await start(server, options);
    render(<ChannelBrowse workspaceId="w" accountId={ME} />);
    await wait();
  }

  it("loads page by page, finds what is not loaded yet and joins", async () => {
    const server = fakeChat();
    const pages = [
      Array.from({ length: 100 }, (_, i) => channel(i)),
      [channel(100), channel(101, { kind: "private" })],
    ];
    server.api.page.mockImplementation(async ({ cursor }) => ({
      data: pages[cursor ? 1 : 0]!,
      nextCursor: cursor ? null : "next",
    }));
    server.api.channel.mockImplementation((async (id: string) =>
      channel(Number(id.slice(1)), { joined: true })) as never);
    await browse(server);
    expect(server.api.page).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("listitem")).toHaveLength(50);
    type("Alle Channels suchen", "kanal-10");
    await wait();
    expect(server.api.page).toHaveBeenCalledTimes(2);
    // The private one is not among the open ones.
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    await click("button", "kanal-100 beitreten");
    expect(server.api.join).toHaveBeenCalledWith("k100");
    expect(screen.getByText("Du bist dabei")).toBeTruthy();
  });

  it("never lists a direct conversation, also when something changed in it", async () => {
    const server = fakeChat();
    server.api.page.mockResolvedValue({ data: [], nextCursor: null });
    await browse(server);
    fireEvent.click(screen.getByRole("radio", { name: "Ausgeblendete" }));
    await wait();
    const direct = { kind: "direct", name: "Anna", hidden: true } as const;
    server.api.channel.mockResolvedValue(channel(7, direct));
    act(() =>
      FakeSource.all.at(-1)!.send("change", {
        ...{ type: "chat_channel_member", id: "k7", projectId: null },
        kind: "upsert",
      }),
    );
    await wait(1_000);
    expect(server.api.channel).toHaveBeenCalledWith("k7");
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(screen.queryByText("Anna")).toBeNull();
  });

  it("lists the deleted ones page by page and brings one back", async () => {
    const server = fakeChat();
    const gone = (i: number) => ({
      id: `k${i}`,
      kind: "private" as const,
      name: `weg-${i}`,
      deletedAt: "2026-01-02T10:00:00Z",
      deletedBy: {
        type: "account" as const,
        tokenName: null,
        account: { id: "anna", name: "Anna Muster" },
      },
      restorableUntil: i === 1 ? "2026-02-01T10:00:00Z" : null,
      version: 3,
    });
    server.api.trashed.mockImplementation((async (cursor: string | null) => ({
      data: [gone(cursor ? 2 : 1)],
      nextCursor: cursor ? null : "next",
    })) as never);
    await browse(server);
    fireEvent.click(screen.getByRole("radio", { name: "Gelöschte" }));
    await wait();
    expect(screen.getByRole("listitem").textContent).toMatch(
      /Gelöscht am 02\.01\.26.*von Anna Muster.*Zurückholbar bis 01\.02\.26/,
    );
    await click("button", "Mehr anzeigen");
    expect(server.api.trashed).toHaveBeenLastCalledWith("next");
    expect(screen.getAllByRole("listitem")[1]!.textContent).toContain(
      "ohne Frist",
    );
    await click("button", "weg-1 zurückholen");
    expect(server.api.restore).toHaveBeenCalledWith("k1", 3);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("„weg-1“ ist zurück.")).toBeTruthy();
  });

  it("shows a guest nothing", async () => {
    const server = fakeChat();
    await browse(server, { guest: true });
    expect(screen.getByText(/Als Gast/)).toBeTruthy();
    expect(server.api.page).not.toHaveBeenCalled();
  });
});

describe("the menu of a channel", () => {
  it("offers what the account may do", async () => {
    const server = fakeChat();
    await open(server);
    expect(menu()).toEqual(["Mitglieder", "Verlassen"]);
    cleanup();
    const managed = fakeChat();
    managed.become({ canManage: true });
    await open(managed);
    expect(menu()).toEqual([
      "Einstellungen",
      "Mitglieder",
      "Archivieren",
      "Verlassen",
      "Löschen",
    ]);
    cleanup();
    const general = fakeChat();
    general.become({ canManage: true, general: true });
    await open(general);
    expect(menu()).toEqual(["Einstellungen", "Mitglieder"]);
  });

  it("archives, and deletes after a question", async () => {
    const server = fakeChat();
    server.become({ canManage: true });
    await open(server);
    await click("menuitem", "Archivieren");
    expect(server.api.update).toHaveBeenCalledWith("c", {
      version: 1,
      archived: true,
    });
    await click("menuitem", "Löschen");
    expect(dialog().textContent).toContain("bei „Gelöschte“");
    await click("button", "Löschen");
    expect(server.api.trash).toHaveBeenCalledWith("c", 2);
    expect(router.push).toHaveBeenCalledWith("/workspaces/w/chat");
  });

  it("keeps what was typed when somebody else changed the channel", async () => {
    const server = fakeChat();
    server.become({ canManage: true });
    await open(server);
    await click("menuitem", "Einstellungen");
    type("Beschreibung", "Unser Ziel");
    server.become({ name: "Neu", version: 2 });
    await click("button", "Speichern");
    expect(dialog().textContent).toContain("heißt jetzt „Neu“");
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("Beschreibung").value,
    ).toBe("Unser Ziel");
    await click("button", "Speichern");
    // The name of the other one stays, as only the description was changed here.
    expect(server.channel()).toMatchObject({
      name: "Neu",
      description: "Unser Ziel",
      version: 3,
    });
  });

  it("warns the last one in a private channel before it leaves", async () => {
    const server = fakeChat();
    server.become({ kind: "private", memberCount: 1 });
    await open(server);
    await click("menuitem", "Verlassen");
    expect(dialog().textContent).toContain("Ohne Einladung");
    expect(dialog().textContent).toContain("Papierkorb");
    expect(dialog().textContent).toContain("bei „Gelöschte“");
    await click("button", "Verlassen");
    expect(server.api.leave).toHaveBeenCalledWith("c");
    expect(router.push).toHaveBeenCalledWith("/workspaces/w/chat");
  });
});

describe("what of a channel is told", () => {
  const levels = () =>
    screen
      .queryAllByRole("menuitemradio", { hidden: true })
      .map((item) => [
        item.textContent,
        item.getAttribute("aria-checked") === "true",
      ]);
  const list = () => (current.chat as WorkspaceChat).channels.snapshot();

  it("offers no mentions only in a conversation with one person or agent, and nothing to an outsider", async () => {
    const server = fakeChat();
    await open(server);
    expect(levels()).toEqual([
      ["Alles", false],
      ["Nur Erwähnungen", true],
      ["Stumm", false],
    ]);
    cleanup();
    for (const kind of ["direct", "agent"] as const) {
      const direct = fakeChat();
      direct.become({ kind });
      await open(direct);
      expect(levels()).toEqual([
        ["Alles", true],
        ["Stumm", false],
      ]);
      cleanup();
    }
    const outside = fakeChat();
    outside.become({ joined: false, notify: null });
    await open(outside);
    expect(levels()).toEqual([]);
  });

  it("mutes at once, stops counting and goes back after a failure", async () => {
    const server = fakeChat(2);
    await start(server);
    const chat = current.chat as WorkspaceChat;
    expect(chat.unread.snapshot()).toBe(2);
    const release = server.hold("notify");
    const sent = chat.setNotify(list().byId.get("c")!, "muted");
    expect(chat.unread.snapshot()).toBe(0);
    release();
    await sent;
    await wait(1_000);
    expect(list().byId.get("c")!.notify).toBe("muted");

    server.fail("notify", 500);
    await expect(
      chat.setNotify(list().byId.get("c")!, "all"),
    ).rejects.toThrow();
    await wait(1_000);
    expect(list().byId.get("c")!.notify).toBe("muted");
    expect(chat.unread.snapshot()).toBe(0);
  });

  it("marks a muted channel in the list", async () => {
    const server = fakeChat();
    await open(server);
    await click("menuitemradio" as "menuitem", "Stumm");
    expect(server.api.notify).toHaveBeenCalledWith("c", "muted");
    expect(screen.getByRole("link", { name: /Team.*stumm/ })).toBeTruthy();
  });
});

describe("the members of a channel", () => {
  async function members(server: Server) {
    await open(server);
    await click("menuitem", "Mitglieder");
  }

  it("can be invited into an open channel, but not managed, by a member", async () => {
    const server = fakeChat();
    await members(server);
    expect(dialog().textContent).toContain("Mira (du), Verwalter");
    expect(
      screen.queryByRole("button", { name: /Aktionen für/, hidden: true }),
    ).toBeNull();
    await click("button", "Person einladen");
    await vi.dynamicImportSettled();
    await wait();
    fireEvent.click(screen.getByText("Gabi Gast"));
    await wait();
    expect(server.api.invite).toHaveBeenCalledWith("c", "gast");
  });

  it("are read page by page and searched on the server", async () => {
    const server = fakeChat();
    server.become({ memberCount: 122 });
    for (let n = 1; n <= 120; n++) {
      server.members.push({
        id: `p${n}`,
        name: `Person ${n}`,
        external: false,
        manages: false,
      });
    }
    await members(server);
    const listed = () =>
      within(
        screen.getByRole("list", { name: "Mitglieder", hidden: true }),
      ).queryAllByRole("listitem", { hidden: true }).length;
    expect(server.api.members).toHaveBeenCalledOnce();
    expect(listed()).toBe(50);
    expect(dialog().textContent).toContain("122 Mitglieder");
    await click("button", "Weitere Mitglieder laden");
    expect(listed()).toBe(100);
    type("Mitglieder suchen", "mira");
    await wait(300);
    expect(listed()).toBe(1);
    expect(dialog().textContent).toContain("1 gefunden");
    expect(server.api.members).toHaveBeenLastCalledWith("c", {
      text: "mira",
      cursor: null,
    });
  });

  it("are invited into a private channel only by its managers", async () => {
    const server = fakeChat();
    server.become({ kind: "private" });
    await members(server);
    expect(
      screen.queryByRole("button", { name: "Person einladen", hidden: true }),
    ).toBeNull();
  });

  it("are made managers and removed by a manager, with the refusal in words", async () => {
    const server = fakeChat();
    server.become({ kind: "private", canManage: true });
    await members(server);
    server.fail("setManages", 409);
    await click("menuitem", "Zum Verwalter machen");
    expect(dialog().textContent).toContain("braucht eine Verwaltung");
    await click("menuitem", "Entfernen");
    expect(
      screen.getAllByRole("dialog", { hidden: true })[1]!.textContent,
    ).toContain("Ohne Einladung");
    await click("button", "Entfernen");
    expect(server.api.removeMember).toHaveBeenCalledWith("c", "anna");
  });

  it("include agents, which are invited, shown as such and only removed", async () => {
    const server = fakeChat();
    server.become({ general: true, canManage: true });
    server.agents.writable = [
      {
        ...{ id: "a1", name: "Nachtlauf" },
        ...{ workspaceAgent: true, reachable: true, runningUntil: null },
      },
    ];
    server.members.push({
      ...{ id: "acc", name: "Martina", external: false, manages: false },
      agent: {
        ...{ id: "a2", deleted: false, runningUntil: null },
        responsible: null,
      },
    });
    await members(server);
    expect(dialog().textContent).toContain("Martina Agent");
    await click("button", "Aktionen für Martina");
    const actions = within(
      screen.getByRole("menu", { name: "Aktionen für Martina", hidden: true }),
    );
    expect(
      actions
        .getAllByRole("menuitem", { hidden: true })
        .map(({ textContent }) => textContent),
    ).toEqual(["Entfernen"]);
    fireEvent.click(actions.getByRole("menuitem", { hidden: true }));
    await wait();
    await click("button", "Entfernen");
    expect(server.api.removeMember).toHaveBeenCalledWith("c", "acc");
    await click("button", "Agent einladen");
    fireEvent.change(
      screen.getByRole("combobox", { name: "Agent suchen", hidden: true }),
      { target: { value: "Nacht" } },
    );
    await wait(200);
    fireEvent.click(
      screen.getByRole("option", { name: /Nachtlauf/, hidden: true }),
    );
    await wait();
    expect(server.api.invite).toHaveBeenCalledWith("c", "a1");
  });
});
