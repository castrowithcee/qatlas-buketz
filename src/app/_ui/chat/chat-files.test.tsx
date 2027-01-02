// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render as renderBare,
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
import { WithFrameTexts } from "../../../../tests/intl";
import { finderOf, WithPeople } from "../people-test";
import type { ChatMessage } from "./api";
import { ChannelView } from "./channel-view";
import { ChatFrame } from "./chat-frame";
import {
  CHANNEL,
  chatFile,
  FakeSource,
  fakeChat,
  FakeUpload,
  ME,
} from "./test-chat";
import { ThreadsView } from "./threads-view";
import { createChat } from "./workspace-chat";

const render = (ui: React.ReactElement) =>
  renderBare(ui, { wrapper: WithFrameTexts });

vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/w/chat/c",
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
const current = vi.hoisted(() => ({ chat: null as unknown }));
vi.mock("./workspace-chat", async (original) => ({
  ...(await original<typeof import("./workspace-chat")>()),
  chatOf: () => current.chat,
}));
const storePlacesAction = vi.hoisted(() => vi.fn());
vi.mock("./file-places-action", () => ({ storePlacesAction }));

let isTouch = false;
let workspaces = 0;
let end = () => {};
const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

// happy-dom has no popover API and no layout.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
  HTMLElement.prototype.showPopover ??= () => {};
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ data: [], nextCursor: null })),
  );
  FakeSource.all = [];
  FakeUpload.all = [];
  isTouch = false;
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query.includes("coarse") ? isTouch : query.includes("width >"),
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList,
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    height: 50,
  } as DOMRect);
});
afterEach(() => {
  cleanup();
  end();
  createChat("w", ME, fakeChat().api).takeTexts(CHANNEL);
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Server = ReturnType<typeof fakeChat>;
async function start(server: Server) {
  const chat = createChat(`files${++workspaces}`, ME, server.api);
  current.chat = chat;
  end = chat.start();
  FakeSource.all.at(-1)!.send("cursor", {}, "1");
  await wait();
}
async function open(server: Server) {
  await start(server);
  render(
    <WithPeople find={finderOf([])}>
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
const say = (server: Server, message: ChatMessage) =>
  act(() => FakeSource.all.at(-1)!.send("chat", server.event(message)));
const row = (id: string) =>
  screen
    .getByRole("log")
    .querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)!;
const last = () =>
  [...screen.getByRole("log").querySelectorAll<HTMLElement>("[data-row]")].at(
    -1,
  )!;
const field = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Nachricht an/ });
const enter = () => fireEvent.keyDown(field(), { key: "Enter" });
const picture = (name: string, size = 1) =>
  new File(["x".repeat(size)], name, { type: "image/png" });
const choose = (...files: File[]) =>
  fireEvent.change(screen.getByLabelText("Dateien zum Anhängen"), {
    target: { files },
  });
const clipboard = (files: File[], texts: Record<string, string> = {}) => ({
  clipboardData: {
    files,
    types: [...Object.keys(texts), "Files"],
    getData: (type: string) => texts[type] ?? "",
  },
});
const tray = () => within(screen.getByRole("list", { name: "Angehängt" }));
const upload = (at: number) => FakeUpload.all.at(at)!;

describe("attaching files", () => {
  it("shows how far each is and sends them without a text", async () => {
    const server = fakeChat(1);
    await open(server);
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Senden",
    });
    expect(send.disabled).toBe(true);
    choose(picture("a.png"), picture("b.png"));
    expect(upload(0).url).toBe("/files?name=a.png");
    act(() => upload(0).progress(1, 4));
    expect(tray().getByLabelText("Upload von „a.png“")).toBeTruthy();
    expect(tray().getByText("25 %")).toBeTruthy();
    expect(screen.getByText("2 Dateien werden hochgeladen")).toBeTruthy();
    fireEvent.click(tray().getByRole("button", { name: "Abbrechen: „b.png“" }));
    act(() => upload(0).answer("a"));
    expect(tray().getAllByRole("listitem")).toHaveLength(1);
    expect(tray().getByText("1 B")).toBeTruthy();
    expect(screen.getByText("1 Datei angehängt")).toBeTruthy();

    fireEvent.click(send);
    await wait();
    expect(server.api.write.mock.lastCall![1]).toMatchObject({
      body: "",
      files: ["a"],
    });
    expect(screen.queryByRole("list", { name: "Angehängt" })).toBeNull();
    expect(within(last()).getByText("Wird geprüft")).toBeTruthy();
  });

  it("takes pictures from the clipboard, but no text with a picture of it", async () => {
    await open(fakeChat(1));
    const office = clipboard([picture("image.png")], {
      "text/html": "<table><td>Preis</td></table>",
      "text/plain": "Preis",
    });
    // The browser puts the text into the field.
    expect(fireEvent.paste(field(), office)).toBe(true);
    expect(FakeUpload.all).toHaveLength(0);
    expect(fireEvent.paste(field(), clipboard([picture("image.png")]))).toBe(
      false,
    );
    expect(tray().getByText("image.png")).toBeTruthy();
  });

  it("takes files that are dropped on the messages", async () => {
    await open(fakeChat(1));
    const dataTransfer = {
      types: ["Files"],
      files: [picture("a.png")],
      dropEffect: "none",
    };
    fireEvent.dragOver(row("m1"), { dataTransfer });
    expect(screen.getByText("An „Team“ anhängen")).toBeTruthy();
    fireEvent.drop(row("m1"), { dataTransfer });
    expect(tray().getByText("a.png")).toBeTruthy();
    fireEvent.drop(field(), { dataTransfer });
    expect(tray().getAllByRole("listitem")).toHaveLength(2);
  });

  it("offers it with the plus above what can be linked, with a finger the camera too", async () => {
    await open(fakeChat(1));
    const plus = screen.getByRole("button", {
      name: "Anhängen oder verlinken",
    });
    const options = () =>
      screen
        .getAllByRole("option", { hidden: true })
        .map(({ textContent }) => textContent);
    fireEvent.click(plus);
    // At once, without waiting for what can be linked.
    expect(options()).toEqual(["Datei anhängen"]);
    const input = screen.getByLabelText<HTMLInputElement>(
      "Dateien zum Anhängen",
    );
    const opened = vi.spyOn(input, "click");
    fireEvent.keyDown(
      within(
        screen.getByRole("dialog", {
          name: "Anhängen oder verlinken",
          hidden: true,
        }),
      ).getByRole("combobox", { hidden: true }),
      {
        key: "Enter",
      },
    );
    expect(opened).toHaveBeenCalledOnce();
    expect(screen.queryByRole("option", { hidden: true })).toBeNull();

    isTouch = true;
    fireEvent.click(plus);
    expect(options()).toEqual([
      "Datei anhängen",
      "Fotos anhängen",
      "Foto aufnehmen",
    ]);
    fireEvent.change(
      within(
        screen.getByRole("dialog", {
          name: "Anhängen oder verlinken",
          hidden: true,
        }),
      ).getByRole("combobox", { hidden: true }),
      {
        target: { value: "Plan" },
      },
    );
    expect(screen.queryByRole("option", { hidden: true })).toBeNull();
  });

  it("says what is too much, and does not send without what failed", async () => {
    const server = fakeChat(1);
    await open(server);
    choose(...Array.from({ length: 12 }, (_, i) => picture(`${i}.png`)));
    expect(tray().getAllByRole("listitem")).toHaveLength(10);
    expect(screen.getByRole("alert").textContent).toBe(
      "Eine Nachricht nimmt höchstens 10 Dateien. 2 Dateien wurden nicht angehängt.",
    );
    act(() => upload(3).fail());
    expect(tray().getByRole("alert").textContent).toBe(
      "Die Verbindung wurde unterbrochen.",
    );
    enter();
    await wait();
    expect(server.count()).toBe(1);
    expect(screen.getAllByRole("alert")[0]!.textContent).toContain(
      "„3.png“ ist nicht hochgeladen",
    );
    fireEvent.click(
      tray().getByRole("button", { name: "Erneut hochladen: „3.png“" }),
    );
    expect(FakeUpload.all).toHaveLength(11);
    expect(tray().queryByRole("alert")).toBeNull();
  });

  it("keeps a message that waits for them, to be sent again or without one", async () => {
    const server = fakeChat(1);
    await open(server);
    choose(picture("a.png"), picture("b.png"));
    fireEvent.change(field(), { target: { value: "Fotos" } });
    enter();
    expect(within(last()).getByText("Fotos")).toBeTruthy();
    expect(within(last()).getByLabelText("Upload von „a.png“")).toBeTruthy();
    act(() => upload(0).answer("a"));
    // Only what is not there yet can be taken out.
    expect(
      within(last()).queryByRole("button", { name: /„a.png“/ }),
    ).toBeNull();
    act(() => upload(1).fail(400));
    await wait();
    expect(within(last()).queryByText("Erneut senden")).toBeNull();
    fireEvent.click(
      within(last()).getByRole("button", { name: "Entfernen: „b.png“" }),
    );
    fireEvent.click(within(last()).getByText("Erneut senden"));
    await wait();
    expect(server.count()).toBe(2);
    expect(server.api.write.mock.lastCall![1].files).toEqual(["a"]);
  });
});

describe("the files of a message", () => {
  const PDF = {
    name: "Angebot.pdf",
    contentType: "application/zip",
    hasPreview: false,
  };
  const contents = () =>
    [...row("m1").querySelectorAll("img, a[href*='/files/']")].map(
      (one) => one.getAttribute("src") ?? one.getAttribute("href"),
    );

  it("lead nowhere before they are released, and never when they are blocked", async () => {
    const server = fakeChat();
    server.write("anna", "");
    server.setFiles("m1", [
      chatFile("a", { scanStatus: "pending", hasPreview: false }),
      chatFile("b", { ...PDF, scanStatus: "blocked" }),
    ]);
    await open(server);
    expect(contents()).toEqual([]);
    expect(within(row("m1")).getByText("Wird geprüft")).toBeTruthy();
    expect(
      within(row("m1")).getByText("Gesperrt: Schadsoftware gefunden"),
    ).toBeTruthy();
    expect(
      within(row("m1")).queryByRole("menuitem", {
        name: "Text kopieren",
        hidden: true,
      }),
    ).toBeNull();
    say(
      server,
      server.setFiles("m1", [
        chatFile("a"),
        chatFile("b", { ...PDF, scanStatus: "blocked" }),
      ]),
    );
    expect(contents()).toEqual([
      "/api/v1/files/a/content?disposition=inline&purpose=thumbnail#v1",
      "/api/v1/files/a/content",
    ]);
  });

  it("open in place, and close when they are gone", async () => {
    const server = fakeChat();
    server.write("anna", "Hier");
    server.setFiles("m1", [chatFile("a"), chatFile("b", PDF)]);
    await open(server);
    fireEvent.click(
      screen.getByRole("button", { name: "Bild öffnen: „a.png“" }),
    );
    const viewer = within(screen.getByRole("dialog", { name: "a.png" }));
    expect(viewer.getByRole("img", { name: "a.png" })).toBeTruthy();
    expect(
      viewer.getByRole("link", { name: "Herunterladen" }).getAttribute("href"),
    ).toBe("/api/v1/files/a/content");
    say(server, server.amend("m1", null));
    expect(screen.queryByRole("dialog", { name: "a.png" })).toBeNull();
  });

  it("are copied into a project, with the way to the copy", async () => {
    storePlacesAction.mockResolvedValue([
      { id: "p", kind: "project", name: "Website" },
    ]);
    const server = fakeChat();
    server.write("anna", "");
    server.setFiles("m1", [chatFile("b", PDF)]);
    await open(server);
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "In Dateien ablegen",
        hidden: true,
      }),
    );
    await wait();
    const sheet = within(
      screen.getByRole("dialog", { name: "„Angebot.pdf“ in Dateien ablegen" }),
    );
    const submit = sheet.getByRole<HTMLButtonElement>("button", {
      name: "Ablegen",
    });
    expect(submit.disabled).toBe(true);
    fireEvent.click(
      sheet.getByRole("menuitemradio", { name: /Website/, hidden: true }),
    );
    await wait();
    server.fail("storeFile", 507);
    fireEvent.submit(submit.form!);
    await wait();
    expect(sheet.getByRole("alert").textContent).toContain("Speichergrenze");
    server.fail("storeFile", null);
    fireEvent.submit(submit.form!);
    await wait();
    expect(server.api.storeFile).toHaveBeenLastCalledWith(
      CHANNEL,
      "b",
      { id: "p", kind: "project", name: "Website" },
      null,
    );
    expect(screen.queryByRole("dialog", { name: /ablegen$/ })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Datei öffnen" }).getAttribute("href"),
    ).toBe("/workspaces/w/projekte/p/dateien/copy");
  });

  it("lie in the place already in the channel of a project, also once the message is gone", async () => {
    const server = fakeChat();
    server.become({
      kind: "place",
      place: { id: "p", kind: "project", name: "Website" },
      memberCount: null,
    });
    server.write(ME, "");
    server.setFiles("m1", [chatFile("b", PDF)]);
    await open(server);
    expect(
      screen.queryByRole("menuitem", {
        name: "In Dateien ablegen",
        hidden: true,
      }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Datei öffnen/ }));
    expect(
      screen.queryByRole("button", { name: "In Dateien ablegen" }),
    ).toBeNull();
    fireEvent.click(
      within(row("m1")).getAllByRole("menuitem", {
        name: "Löschen",
        hidden: true,
      })[0]!,
    );
    expect(
      screen.getByText(/Dateien bleiben unter „Dateien“ im Ordner „Chat“/),
    ).toBeTruthy();
  });

  it("leave a word where the only one of a message is gone from its place", async () => {
    const server = fakeChat();
    server.write("anna", "");
    await open(server);
    expect(row("m1").textContent).toContain("gibt es hier nicht mehr");
  });

  it("let a message be changed to no text at all", async () => {
    const server = fakeChat();
    server.write(ME, "Alt");
    server.setFiles("m1", [chatFile("a")]);
    await open(server);
    fireEvent.click(
      within(row("m1")).getByRole("menuitem", {
        name: "Bearbeiten",
        hidden: true,
      }),
    );
    const edited = screen.getByRole("textbox", {
      name: "Nachricht bearbeiten",
    });
    // Its files stay as they are.
    expect(screen.getByRole("button", { name: "Verlinken" })).toBeTruthy();
    fireEvent.change(edited, { target: { value: "" } });
    fireEvent.keyDown(edited, { key: "Enter" });
    await wait();
    expect(server.get("m1").body).toBe("");
    expect(within(row("m1")).getByRole("img", { hidden: true })).toBeTruthy();
  });

  it("stand for a message without a text elsewhere", async () => {
    const server = fakeChat();
    server.write(ME, "");
    server.setFiles("m1", [chatFile("a"), chatFile("b")]);
    server.reply("m1", "anna", "Schön");
    await open(server);
    const news = server.write("anna", "");
    say(server, server.setFiles(news.id, [chatFile("c")]));
    expect(screen.getByText("anna: c.png")).toBeTruthy();
    cleanup();
    render(<ThreadsView workspaceId="w" accountId={ME} />);
    await wait();
    expect(screen.getByText("2 Dateien")).toBeTruthy();
  });
});
