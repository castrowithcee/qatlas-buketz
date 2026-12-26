// @vitest-environment happy-dom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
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
import type { CommentItem } from "@/app/_ui/comments/comment-data";
import type { Change } from "@/app/_ui/follow-changes";
import { dropUnsent } from "@/app/_ui/use-save";
import type { BaseEntryFile } from "@/lib/bases/entry";
import { goTo, resetAddress } from "./test-address";
import { answerFetch, entryOf, held, resetHeld, table } from "./test-table";
import type { EntryParts } from "./use-entry-parts";

const server = vi.hoisted(() => ({
  add: vi.fn(),
  remove: vi.fn(),
  older: vi.fn(),
  attach: vi.fn(),
  detach: vi.fn(),
  duplicate: vi.fn(),
  read: vi.fn(),
  markRead: vi.fn(),
  watch: vi.fn(),
}));
vi.mock("../../../entry-actions", () => ({
  saveEntryValueAction: vi.fn(),
  createEntryAction: vi.fn(),
  duplicateEntryAction: server.duplicate,
}));
vi.mock("../../../description-actions", () => ({
  saveEntryDescriptionAction: vi.fn(),
  readEntryDescriptionAction: server.read,
}));
vi.mock("../../../comment-actions", () => ({
  addEntryCommentAction: server.add,
  changeEntryCommentAction: vi.fn(),
  deleteEntryCommentAction: server.remove,
  olderEntryCommentsAction: server.older,
}));
vi.mock("../../../entry-file-actions", () => ({
  attachEntryFileAction: server.attach,
  detachEntryFileAction: server.detach,
}));
vi.mock("@/app/_ui/watch-actions", () => ({
  getWatchAction: async () => "none",
  setWatchAction: server.watch,
}));
vi.mock("@/app/(app)/hinweise/actions", () => ({
  markReadAction: server.markRead,
}));
// The text fields stay what they are without the editor. Mocked here and not where it is imported on demand,
// which a slow machine has answered with the real one.
vi.mock("@/app/_ui/use-lazy-component", () => ({
  useLazyComponent: () => ({ Component: undefined, hasFailed: true }),
}));
vi.mock("next/navigation", () => import("./test-address"));
type Follower = { refresh: () => void; concerns: (change: Change) => boolean };
const followers = vi.hoisted(() => new Set<Follower>());
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges: (follower: Follower) => {
    followers.add(follower);
    return { refreshed() {}, stop: () => void followers.delete(follower) };
  },
}));

vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 20_000 });

beforeAll(() => {
  // happy-dom has neither.
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  resetHeld();
  resetAddress();
  goTo("/tabelle");
  vi.stubGlobal("fetch", answerFetch);
  server.markRead.mockResolvedValue(true);
  server.read.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  dropUnsent();
  for (const mock of Object.values(server)) mock.mockReset();
  vi.unstubAllGlobals();
});

/** Something changes, as the stream tells it. Says how many parts of the page asked anew. */
async function tell(change: Partial<Change>) {
  const told = {
    type: "base_entry",
    baseId: "b",
    projectId: null,
    id: "x",
    kind: "upsert",
    ...change,
  };
  const concerned = [...followers].filter(({ concerns }) => concerns(told));
  await act(async () => {
    for (const { refresh } of concerned) refresh();
    await new Promise((resolve) => setTimeout(resolve));
  });
  return concerned.length;
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve)));

const comment = (id: string, more: Partial<CommentItem> = {}): CommentItem => ({
  id,
  author: {
    type: "account",
    tokenName: null,
    account: { id: "x", name: "Ada" },
  },
  body: `Text ${id}`,
  mentions: {},
  time: "1.1.27",
  createdAt: "2027-01-01T00:00:00.000Z",
  edited: false,
  version: 1,
  editable: false,
  deletable: false,
  ...more,
});
const file = (id: string): BaseEntryFile => ({
  id,
  name: `${id}.pdf`,
  contentType: "application/pdf",
  size: 2048,
  version: 1,
  scanStatus: "clean",
});
const parts = (
  comments: CommentItem[],
  files: Partial<EntryParts["files"]> = {},
): EntryParts => ({
  files: { files: [], hidden: 0, unavailable: 0, ...files },
  comments: { items: comments, next: null },
});
const two = [entryOf("e0"), entryOf("e1")];
const open = (id: string) =>
  fireEvent.click(document.querySelector(`[data-cell="${id}:name"]`)!);
const dialog = (name = "Titel e0") => screen.getByRole("dialog", { name });
const own = () =>
  screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Neuer Kommentar",
  });
const choose = (item: string, menu = "Aktionen") => {
  fireEvent.click(screen.getByRole("button", { name: menu }));
  fireEvent.click(
    within(screen.getByRole("menu", { name: menu })).getByRole("menuitem", {
      name: item,
    }),
  );
};

describe("the files and comments of an entry", () => {
  it("come behind it, always those of the entry that is shown", async () => {
    held.parts = {
      e0: parts([comment("a")], { files: [file("rechnung")], hidden: 2 }),
      e1: parts([]),
    };
    let answer = () => {};
    vi.stubGlobal("fetch", async (address: string) => {
      // That of the first one comes when the next one is open already.
      if (address.includes("/eintraege/e0")) {
        await new Promise<void>((resolve) => (answer = resolve));
      }
      return answerFetch(address);
    });
    render(table([], two));
    open("e0");
    expect(
      await screen.findByText("Die Kommentare werden geladen"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Nächster Eintrag" }));
    await screen.findByText("Noch keine Kommentare.");
    answer();
    await settle();
    expect(within(dialog("Titel e1")).queryByText("Text a")).toBeNull();
    expect(screen.queryByText("rechnung.pdf")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Vorheriger Eintrag" }));
    await screen.findByRole("dialog", { name: "Titel e0" });
    expect(screen.queryByText("Noch keine Kommentare.")).toBeNull();
    await settle();
    answer();
    expect(await screen.findByText("Text a")).toBeTruthy();
    expect(screen.getByRole("link", { name: "rechnung.pdf" })).toBeTruthy();
    expect(
      screen.getByText("Weitere Dateien: Keine Berechtigung"),
    ).toBeTruthy();
  });

  it("wait for the description above them, and stay when that is loaded anew", async () => {
    let answer: (read: object) => void = () => {};
    server.read.mockReturnValueOnce(
      new Promise((resolve) => (answer = resolve)),
    );
    held.parts = { e0: parts([comment("a")]) };
    render(table([], two, { canEdit: false }));
    open("e0");
    await settle();
    await settle();
    expect(screen.queryByText("Text a")).toBeNull();
    await act(async () => answer({ revision: 0, content: <p>Gelesen</p> }));
    expect(await screen.findByText("Text a")).toBeTruthy();
  });

  it("follow what others do to them, and to nothing else", async () => {
    held.parts = { e0: parts([comment("a")], { files: [file("f")] }) };
    render(table([], two));
    open("e0");
    await screen.findByText("Text a");
    held.parts.e0 = parts([comment("b"), comment("a")], { files: [file("f")] });
    expect(await tell({ type: "base_comment", id: "b" })).toBe(1);
    expect(screen.getByText("Text b")).toBeTruthy();
    for (const [change, count] of [
      [{ type: "base_entry_files", id: "e1" }, 0],
      [{ type: "base_entry_files", id: "e0" }, 1],
      [{ type: "base_comment", baseId: "other" }, 0],
      // A file lies elsewhere.
      [{ type: "file", baseId: undefined, projectId: "p", id: "f" }, 1],
      [{ type: "file", baseId: undefined, projectId: "p", id: "g" }, 0],
      [{ type: "base_member" }, 1],
      [{ type: "project", baseId: undefined, kind: "access_lost" }, 1],
    ] as const) {
      expect(await tell(change), JSON.stringify(change)).toBe(count);
    }
  });

  it("say when they could not be loaded, and are loaded again", async () => {
    vi.stubGlobal("fetch", async (address: string) => {
      if (address.includes("/eintraege/")) throw new Error("offline");
      return answerFetch(address);
    });
    render(table([], two));
    open("e0");
    const again = await screen.findByRole("button", {
      name: "Erneut versuchen",
    });
    held.parts = { e0: parts([comment("a")]) };
    vi.stubGlobal("fetch", answerFetch);
    fireEvent.click(again);
    expect(await screen.findByText("Text a")).toBeTruthy();
    expect(screen.queryByText(/wurden nicht geladen/)).toBeNull();
  });
});

describe("a comment on an entry", () => {
  it("is kept until it is sent, and then stands in the list", async () => {
    render(table([], two));
    open("e0");
    fireEvent.change(await own(), { target: { value: "Entwurf" } });
    expect(Object.keys(sessionStorage)).toEqual([
      "buketz.unsent:me:project:b:table:t:entry:e0:comment-new",
    ]);
    // It belongs to its entry alone, and the table says nothing of it.
    fireEvent.click(screen.getByRole("button", { name: "Nächster Eintrag" }));
    await screen.findByRole("dialog", { name: "Titel e1" });
    expect((await own()).value).toBe("");
    fireEvent.click(
      within(dialog("Titel e1")).getByRole("button", { name: "Schließen" }),
    );
    expect(screen.queryByText(/noch nicht gespeichert/)).toBeNull();
    open("e0");
    expect((await own()).value).toBe("Entwurf");

    server.add.mockImplementationOnce(async () => {
      held.parts = { e0: parts([comment("neu", { body: "Entwurf" })]) };
      return {
        status: "saved",
        value: { body: "", draft: "" },
        version: 1,
      };
    });
    fireEvent.click(screen.getByRole("button", { name: "Senden" }));
    expect(
      await within(dialog()).findByText("Entwurf", { selector: "p" }),
    ).toBeTruthy();
    await waitFor(async () => expect((await own()).value).toBe(""));
    expect(Object.fromEntries(server.add.mock.lastCall![1])).toMatchObject({
      workspaceId: "w",
      baseId: "b",
      tableId: "t",
      entryId: "e0",
      body: "Entwurf",
    });
    expect(sessionStorage.length).toBe(0);
  });

  it("cannot be written without the right to, and the own text can be copied", async () => {
    held.parts = { e0: parts([comment("a")]) };
    const page = render(table([], two));
    open("e0");
    fireEvent.change(await own(), { target: { value: "Entwurf" } });
    await screen.findByText("Text a");
    page.rerender(table([], two, { canEdit: true, canComment: false }));
    expect(await screen.findByText(/nicht mehr kommentieren/)).toBeTruthy();
    expect(
      screen.queryByRole("textbox", { name: "Neuer Kommentar" }),
    ).toBeNull();
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Kommentar" })
        .value,
    ).toBe("Entwurf");
  });

  it("is shown for the notification that led to it, not at the next entry", async () => {
    held.parts = {
      e0: parts([comment("c2"), comment("c1")]),
      e1: parts([comment("d")]),
    };
    goTo("/tabelle?eintrag=e0&kommentar=c1&hinweis=n");
    render(table([], two, { entry: two[0] }));
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain("Text c1"),
    );
    expect(held.asked.some((one) => one.endsWith("/e0?kommentar=c1"))).toBe(
      true,
    );
    // The sheet around the comment has the focus first, and its text as well.
    await waitFor(() =>
      expect(server.markRead).toHaveBeenCalledExactlyOnceWith("n"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Nächster Eintrag" }));
    await screen.findByText("Text d");
    expect(window.location.search).toBe("?eintrag=e1");
    expect(document.activeElement?.textContent).not.toBe("Text d");
    expect(server.markRead).toHaveBeenCalledTimes(1);
  });

  it("is the last one for a notification about several", async () => {
    held.parts = { e0: parts([comment("c2"), comment("c1")]) };
    goTo("/tabelle?eintrag=e0&kommentar=letzter");
    render(table([], two, { entry: two[0] }));
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain("Text c2"),
    );
  });
});

describe("the files of an entry", () => {
  it("are detached, only by who may edit", async () => {
    held.parts = { e0: parts([], { files: [file("f")], unavailable: 1 }) };
    const page = render(table([], two));
    open("e0");
    const button = await screen.findByRole("button", {
      name: "Lösen: „f.pdf“",
    });
    server.detach.mockImplementationOnce(async () => {
      held.parts = { e0: parts([], { unavailable: 1 }) };
      return { status: "done" };
    });
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByText("f.pdf")).toBeNull());
    expect(Object.fromEntries(server.detach.mock.lastCall![1])).toMatchObject({
      entryId: "e0",
      attachmentId: "f",
    });
    expect(screen.getByText("Nicht verfügbar: 1 Datei")).toBeTruthy();
    page.rerender(table([], two, { canEdit: false }));
    expect(
      screen.queryByRole("button", { name: "Datei hochladen" }),
    ).toBeNull();
  });

  it("are chosen from the whole workspace, or it says why not", async () => {
    vi.stubGlobal("fetch", async (address: string) =>
      address.startsWith("/api/v1/search")
        ? Response.json({
            data: [{ id: "f", title: "plan.pdf" }],
            nextCursor: null,
          })
        : answerFetch(address),
    );
    render(table([], two));
    open("e0");
    fireEvent.click(
      await screen.findByRole("button", { name: "Vorhandene Datei anhängen" }),
    );
    server.attach.mockResolvedValueOnce({
      status: "refused",
      message: "Voll.",
    });
    fireEvent.click(await screen.findByRole("button", { name: "plan.pdf" }));
    expect(await screen.findByText("Voll.")).toBeTruthy();
    server.attach.mockImplementationOnce(async () => {
      held.parts = { e0: parts([], { files: [file("plan")] }) };
      return { status: "done" };
    });
    fireEvent.click(screen.getByRole("button", { name: "plan.pdf" }));
    expect(await screen.findByRole("link", { name: "plan.pdf" })).toBeTruthy();
    expect(server.attach).toHaveBeenLastCalledWith(
      { workspaceId: "w", baseId: "b", tableId: "t", entryId: "e0" },
      "f",
    );
    expect(
      screen.queryByRole("dialog", { name: "Vorhandene Datei anhängen" }),
    ).toBeNull();
  });
});

describe("an entry that goes while its files and comments are shown", () => {
  /** An own comment also stands in its input. */
  const READ = { selector: "p" };
  const mine = comment("a", { editable: true, deletable: true });

  it("keeps them to be read, without anything to do, until it is back", async () => {
    held.parts = { e0: parts([mine], { files: [file("f")] }) };
    render(table([], two));
    open("e0");
    await screen.findByText("Text a", READ);
    fireEvent.change(await own(), { target: { value: "Entwurf" } });
    held.entries = [two[1]!];
    held.trash = { e0: 2 };
    await tell({});
    expect(screen.getByText("Dieser Eintrag wurde gelöscht.")).toBeTruthy();
    expect(screen.getByText("Text a", READ)).toBeTruthy();
    expect(screen.getByText("f.pdf")).toBeTruthy();
    for (const name of ["Datei hochladen", "Lösen: „f.pdf“"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    for (const name of ["Senden", "Kommentar bearbeiten"]) {
      expect(
        screen.getByRole("button", { name }).closest("fieldset")?.disabled,
      ).toBe(true);
    }
    const text = await own();
    expect([text.value, text.disabled]).toEqual(["Entwurf", true]);
    // Nothing asks for them meanwhile.
    expect(await tell({ type: "base_comment" })).toBe(0);

    held.entries = two;
    held.parts.e0 = parts([comment("b"), mine]);
    await tell({});
    expect(await screen.findByText("Text b")).toBeTruthy();
    expect((await own()).disabled).toBe(false);
  });

  it("leaves nothing of them otherwise, but offers the own comment once", async () => {
    held.parts = { e0: parts([mine], { files: [file("geheim")] }) };
    render(table([], two));
    open("e0");
    await screen.findByText("Text a", READ);
    fireEvent.change(await own(), { target: { value: "Entwurf" } });
    held.entries = [two[1]!];
    // The files and comments are the first to be asked for.
    await tell({ type: "base_comment" });
    await screen.findByRole("dialog", { name: "Nicht mehr verfügbar" });
    expect(document.body.innerHTML).not.toMatch(/Text a|geheim|Titel e0/);
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Kommentar" })
        .value,
    ).toBe("Entwurf");
    expect(sessionStorage.length).toBe(0);
  });
});

describe("the menu of an entry", () => {
  const target = { workspaceId: "w", baseId: "b", tableId: "t", entryId: "e0" };

  it("adds a copy and opens it, from its row and from itself", async () => {
    render(table([], two));
    const copied = (id: string) => async () => {
      const entry = entryOf(id);
      held.entries = [two[0]!, entry, two[1]!];
      return { status: "created", entry };
    };
    server.duplicate.mockImplementationOnce(copied("k1"));
    choose("Eintrag duplizieren", "Aktionen für Titel e0");
    await screen.findByRole("dialog", { name: "Titel k1" });
    expect(server.duplicate).toHaveBeenLastCalledWith(target);
    server.duplicate.mockImplementationOnce(copied("k2"));
    choose("Eintrag duplizieren");
    await screen.findByRole("dialog", { name: "Titel k2" });
    // It stands behind its original.
    fireEvent.click(screen.getByRole("button", { name: "Vorheriger Eintrag" }));
    await screen.findByRole("dialog", { name: "Titel e0" });
  });

  it("says why there is no copy", async () => {
    render(table([], two));
    open("e0");
    server.duplicate.mockResolvedValueOnce({
      status: "refused",
      message: "Die Base ist archiviert.",
    });
    choose("Eintrag duplizieren");
    expect(await screen.findByText("Die Base ist archiviert.")).toBeTruthy();
    dialog();
  });

  it("copies the address in every row, and lets a reader watch", async () => {
    const write = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText: write } });
    render(table([], two, { canEdit: false }));
    choose("Link kopieren", "Aktionen für Titel e1");
    await settle();
    expect(write.mock.lastCall![0]).toMatch(
      /\/workspaces\/w\/bases\/b\/tabellen\/t\?eintrag=e1$/,
    );
    open("e0");
    expect(
      screen.queryByRole("menuitem", {
        name: "Eintrag duplizieren",
        hidden: true,
      }),
    ).toBeNull();
    server.watch.mockResolvedValueOnce("watching");
    choose("Beobachten");
    expect(
      await screen.findByText("Du bekommst Hinweise zu Änderungen"),
    ).toBeTruthy();
    expect(server.watch).toHaveBeenCalledWith("base_entry", "e0", "watching");
  });
});
