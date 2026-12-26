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
import type { FileEntry } from "@/lib/files/entries";
import { COPY_ONLY } from "../copy-instead";
import { offerUndo, UndoHost } from "../undo";
import type { FileAnswer, FileRequest } from "./actions";
import { FileCommands, FileMessages } from "./commands";
import { FileHead } from "./head";
import { AddMenu } from "./menus";
import { PlaceFilter } from "./place-filter";
import type { FilePlace, Spot } from "./subject";
import { FileTable } from "./table";

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const fileAction = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ fileAction }));

const site: FilePlace = { kind: "project", id: "p", name: "Relaunch" };
const team: FilePlace = { kind: "teamspace", id: "t", name: "Handbuch" };

const entry = (more: Partial<FileEntry>): FileEntry => ({
  kind: "file",
  id: "f",
  name: "Plan.pdf",
  projectId: "p",
  teamspaceId: null,
  personalId: null,
  baseId: null,
  placeName: "Relaunch",
  folderId: null,
  version: 2,
  entries: null,
  size: 2048,
  contentType: "application/pdf",
  scanStatus: "clean",
  finding: null,
  addedOn: "2026-12-20",
  addedBy: { id: "a", name: "Ada" },
  addedByToken: null,
  addedByGuest: null,
  addedAt: "2026-12-20T10:00:00.000Z",
  ...more,
});
const folder = (more: Partial<FileEntry> = {}) =>
  entry({
    kind: "folder",
    id: "d",
    name: "Verträge",
    entries: 3,
    size: null,
    contentType: null,
    scanStatus: null,
    ...more,
  });

let asked: FileRequest[] = [];
let answer: (request: FileRequest) => FileAnswer;
class FakeRequest {
  static sent: FakeRequest[] = [];
  upload = {};
  onloadend?: () => void;
  status = 0;
  responseText = "{}";
  url = "";
  headers: Record<string, string> = {};
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send() {
    FakeRequest.sent.push(this);
  }
  abort() {}
}

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  asked = [];
  answer = () => ({ status: "done" });
  FakeRequest.sent = [];
  vi.stubGlobal("XMLHttpRequest", FakeRequest);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      const inside = new URL(path, "http://test").searchParams.get("folder");
      return Response.json({
        data: inside
          ? []
          : [
              { id: "d", name: "Verträge" },
              { id: "e", name: "Bilder" },
            ],
        nextCursor: null,
      });
    }),
  );
  fileAction.mockImplementation(async (request: FileRequest) => {
    asked.push(request);
    return answer(request);
  });
});
afterEach(() => {
  cleanup();
  offerUndo(null);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
function show(
  entries: FileEntry[],
  {
    shown = site as FilePlace | null,
    home = { place: site, folderId: null } as Spot | null,
    current = null as FileEntry | null,
    places = [site, team],
  } = {},
) {
  return render(
    <>
      <FileCommands
        accountId="k"
        workspaceId="w"
        shown={shown}
        home={home}
        current={current}
        places={places}
        maxBytes={10}
      >
        <FileMessages />
        <AddMenu />
        {current && <FileHead subject={current} folders={[]} />}
        {entries.length > 0 && (
          <FileTable entries={entries} more={null} next={null} start={null} />
        )}
      </FileCommands>
      <UndoHost />
    </>,
  );
}
const menuOf = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  return within(screen.getByRole("menu", { name }));
};
const labels = (name: string) =>
  menuOf(name)
    .queryAllByRole("menuitem")
    .map(({ textContent }) => textContent);
async function choose(name: string, item: string) {
  fireEvent.click(menuOf(name).getByRole("menuitem", { name: item }));
  await settle();
}
async function press(name: string) {
  await act(
    async () => void fireEvent.click(screen.getByRole("button", { name })),
  );
  await settle();
}
async function submit(name: string) {
  const button = within(screen.getByRole("dialog")).getByRole("button", {
    name,
  });
  fireEvent.submit(button.closest("dialog")!.querySelector("form")!);
  await settle();
}
const FILE = "Aktionen für Plan.pdf";
const row = (name: string) => screen.getByRole("row", { name: RegExp(name) });

describe("the table", () => {
  it("shows size, person, day and the place where several are mixed", () => {
    show(
      [
        folder({ entries: 100, addedAt: null, addedBy: null }),
        entry({ addedByToken: "x", scanStatus: "unscanned" }),
      ],
      { shown: null, home: null },
    );
    const cells = (name: string) =>
      within(row(name))
        .getAllByRole("cell")
        .map(({ textContent }) => textContent)
        .slice(0, 4);
    expect(cells("Verträge")).toEqual([
      "Relaunch",
      "100 oder mehr Einträge",
      "",
      "20.12.2026",
    ]);
    expect(cells("Plan.pdf")).toEqual([
      "Relaunch",
      "2 KB",
      expect.stringContaining("Agent für Ada"),
      "20.12.2026",
    ]);
    expect(within(row("Plan.pdf")).getByText("Ungeprüft")).toBeTruthy();
    expect(
      screen
        .getAllByRole("link", { name: /Verträge|Plan/ })
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/workspaces/w/dateien/ordner/d", "/workspaces/w/dateien/f"]);
  });

  it("stays in its place and leaves out what nobody may know", () => {
    show([entry({ addedAt: null, addedBy: null })]);
    expect(
      screen.getAllByRole("columnheader").map((head) => head.textContent),
    ).toEqual(["Name", "Größe", "Hinzugefügt", "Aktionen"]);
    expect(
      screen.getByRole("link", { name: /Plan/ }).getAttribute("href"),
    ).toBe("/workspaces/w/projekte/p/dateien/f");
  });

  it("offers a reader no change, and nobody a blocked file", () => {
    show([entry({}), folder()], { places: [team] });
    expect(labels(FILE)).toEqual([
      "Öffnen",
      "Herunterladen",
      "In Seite einbetten",
    ]);
    expect(labels("Aktionen für Ordner Verträge")).toEqual(["Öffnen"]);
    cleanup();
    show([entry({ scanStatus: "blocked" }), folder()]);
    expect(labels(FILE)).toEqual([
      "Öffnen",
      "Umbenennen",
      "Neue Version hochladen",
      "Verschieben",
      "In Seite einbetten",
      "Löschen",
    ]);
    expect(labels("Aktionen für Ordner Verträge")).toEqual([
      "Öffnen",
      "Umbenennen",
      "Verschieben",
      "Löschen",
    ]);
  });
});

describe("renaming", () => {
  it("is based on the name that was seen, and after a conflict on the new one", async () => {
    show([entry({})]);
    await choose(FILE, "Umbenennen");
    const input = screen.getByRole("textbox", { name: "Name der Datei" });
    fireEvent.change(input, { target: { value: "Neu.pdf" } });
    answer = () => ({
      status: "refused",
      message: "Heißt jetzt X.",
      base: "X",
    });
    fireEvent.keyDown(input, { key: "Enter" });
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Heißt jetzt X.");
    answer = () => ({ status: "done" });
    fireEvent.keyDown(input, { key: "Enter" });
    await settle();
    expect(asked).toEqual(
      ["Plan.pdf", "X"].map((base) => ({
        intent: "rename",
        item: { kind: "file", id: "f" },
        name: "Neu.pdf",
        base,
      })),
    );
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("deleting", () => {
  it("goes at once without a use, and comes back", async () => {
    show([entry({})]);
    await choose(FILE, "Löschen");
    expect(screen.getByText("„Plan.pdf“ gelöscht.")).toBeTruthy();
    await press("Rückgängig");
    expect(asked).toEqual([
      { intent: "remove", item: { kind: "file", id: "f" } },
      { intent: "restore", ids: ["f"] },
    ]);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("names the uses first and confirms exactly those", async () => {
    show([entry({})]);
    answer = (request) =>
      "seen" in request
        ? { status: "done" }
        : {
            status: "usages",
            seen: "s",
            usages: {
              items: [
                { kind: "entry", id: "y", title: "" },
                { kind: "task", id: "x", title: "Umzug" },
              ],
              total: 2,
              hidden: 2,
            },
            until: "20.01.2027",
            message: "",
          };
    await choose(FILE, "Löschen");
    const sheet = screen.getByRole("dialog", { name: "„Plan.pdf“ löschen?" });
    expect(within(sheet).getByText("Aufgabe: Umzug")).toBeTruthy();
    expect(within(sheet).getByText("Eintrag: Ohne Namen")).toBeTruthy();
    expect(within(sheet).getByText("2 Stellen siehst du nicht.")).toBeTruthy();
    await submit("Löschen");
    expect(asked.at(-1)).toMatchObject({ intent: "remove", seen: "s" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("leaves the address of what is gone, and makes a folder anew", async () => {
    const open = folder({ folderId: "o" });
    show([], { current: open });
    answer = ({ intent }) =>
      intent === "remove"
        ? {
            status: "done",
            folder: { place: { kind: "project", id: "p" }, parentId: "o" },
          }
        : { status: "done" };
    await choose("Aktionen für Ordner Verträge", "Löschen");
    expect(asked[0]).toMatchObject({ leaves: true });
    expect(router.replace).toHaveBeenCalledWith(
      "/workspaces/w/projekte/p/dateien/ordner/o",
    );
    await press("Rückgängig");
    expect(asked[1]).toEqual({
      intent: "folder",
      name: "Verträge",
      place: { kind: "project", id: "p" },
      parentId: "o",
    });
  });

  it("says why nothing was deleted", async () => {
    show([folder()]);
    answer = () => ({
      status: "refused",
      message: "Der Ordner ist nicht leer.",
    });
    await choose("Aktionen für Ordner Verträge", "Löschen");
    expect(screen.getByRole("alert").textContent).toBe(
      "Der Ordner ist nicht leer.",
    );
  });
});

describe("moving", () => {
  const preview = (seen: string): FileAnswer => ({
    status: "preview",
    seen,
    files: 1,
    folders: 0,
    newReaders: [
      { id: "b", name: "Bea", roleName: "Lesen", external: true },
    ] as Extract<FileAnswer, { status: "preview" }>["newReaders"],
    losesAccess: true,
    usages: { items: [], total: 0, hidden: 1 },
    message: seen === "neu" ? "Hat sich geändert." : "",
  });
  const target = (id: string, folderId: string | null = null) => ({
    kind: id === "t" ? "teamspace" : "project",
    id,
    folderId,
  });

  it("orders inside of the place at once, and not where it is or into itself", async () => {
    show([folder()]);
    await choose("Aktionen für Ordner Verträge", "Verschieben");
    const sheet = within(screen.getByRole("dialog"));
    expect(
      sheet
        .getAllByRole<HTMLInputElement>("radio")
        .map((radio) => [radio.closest("label")!.textContent, radio.disabled]),
    ).toEqual([
      ["Kein Ordner (liegt jetzt hier)", true],
      ["Bilder", false],
    ]);
    fireEvent.click(sheet.getByRole("radio", { name: "Bilder" }));
    const from = { kind: "project" as const, id: "p", folderId: null };
    answer = () => ({
      status: "done",
      moved: [{ kind: "folder", id: "d", from }],
    });
    await submit("Verschieben");
    expect(asked).toEqual([
      {
        intent: "move",
        items: [{ kind: "folder", id: "d" }],
        target: target("p", "e"),
      },
    ]);
    await press("Rückgängig");
    expect(asked[1]).toEqual({
      intent: "back",
      items: [{ kind: "folder", id: "d", from }],
      target: target("p", "e"),
    });
  });

  it("previews another place and sends only what was shown", async () => {
    show([], { current: entry({}) });
    let sent = 0;
    answer = ({ intent }) => {
      if (intent === "preview") return preview("alt");
      sent += 1;
      return sent === 1 ? preview("neu") : { status: "done", moved: [] };
    };
    await choose(FILE, "Verschieben");
    fireEvent.click(screen.getByRole("button", { name: /^Ort:/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Handbuch" }));
    await settle();
    const sheet = screen.getByRole("dialog");
    expect(sheet.textContent).toContain("1 Datei kommt nach „Handbuch“.");
    expect(sheet.textContent).toContain("Bea (Lesen) Extern");
    expect(sheet.textContent).toContain("verliert den Zugriff");
    expect(sheet.textContent).toContain("1 Stelle siehst du nicht.");
    await submit("Verschieben");
    expect(within(sheet).getByRole("alert").textContent).toBe(
      "Hat sich geändert.",
    );
    await submit("Verschieben");
    expect(
      asked.map((one) => [one.intent, "seen" in one ? one.seen : undefined]),
    ).toEqual([
      ["preview", undefined],
      ["move", "alt"],
      ["move", "neu"],
    ]);
    // It lies elsewhere now, so its address goes along.
    expect(asked.at(-1)).toMatchObject({ leaves: true });
    expect(router.replace).toHaveBeenCalledWith(
      "/workspaces/w/wissen/t/dateien/f",
    );
  });

  it("offers nothing to confirm where the move is refused", async () => {
    show([entry({})]);
    answer = () => ({ status: "refused", message: "Hängt an „Umzug“." });
    await choose(FILE, "Verschieben");
    fireEvent.click(screen.getByRole("button", { name: /^Ort:/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Handbuch" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Hängt an „Umzug“.");
    expect(screen.queryByRole("button", { name: "Verschieben" })).toBeNull();
  });
});

describe("copying instead of moving", () => {
  const offer: FileAnswer = { status: "copy", newReaders: [] };

  it("is offered with its reason, into the chosen folder", async () => {
    show([folder()]);
    answer = ({ intent }) =>
      intent === "copy" ? { status: "done", skipped: 2 } : offer;
    await choose("Aktionen für Ordner Verträge", "Verschieben");
    fireEvent.click(screen.getByRole("button", { name: /^Ort:/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Handbuch" }));
    await settle();
    const sheet = screen.getByRole("dialog", { name: "„Verträge“ kopieren" });
    expect(sheet.textContent).toContain(COPY_ONLY);
    expect(
      within(sheet).queryByRole("button", { name: "Verschieben" }),
    ).toBeNull();
    fireEvent.click(within(sheet).getByRole("radio", { name: "Bilder" }));
    await submit("Kopieren");
    expect(asked.at(-1)).toEqual({
      intent: "copy",
      items: [{ kind: "folder", id: "d" }],
      target: { kind: "teamspace", id: "t", folderId: "e" },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    screen.getByText(/^„Verträge“ nach .* kopiert\. 2 Dateien fehlen darin/);
    expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
  });

  it("takes the place of a move whose right has ended meanwhile", async () => {
    show([entry({})]);
    answer = ({ intent }) =>
      intent === "preview"
        ? {
            status: "preview",
            seen: "s",
            files: 1,
            folders: 0,
            newReaders: [],
            losesAccess: true,
            usages: { items: [], total: 0, hidden: 0 },
            message: "",
          }
        : offer;
    await choose(FILE, "Verschieben");
    fireEvent.click(screen.getByRole("button", { name: /^Ort:/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Handbuch" }));
    await settle();
    await submit("Verschieben");
    expect(screen.getByRole("dialog").textContent).toContain(COPY_ONLY);
    screen.getByRole("button", { name: "Kopieren" });
  });
});

describe("adding", () => {
  const pick = (label: string, ...files: File[]) =>
    fireEvent.change(screen.getByLabelText(label), { target: { files } });
  const items = () =>
    within(screen.getByRole("menu", { name: /Hinzufügen|in$/ }))
      .getAllByRole("menuitem")
      .map(({ textContent }) => textContent);

  it("uploads into the open folder", async () => {
    show([], { home: { place: site, folderId: "d" } });
    await choose("Hinzufügen", "Datei hochladen");
    pick("Dateien zum Hochladen", new File(["x"], "a b.txt"));
    act(() => FakeRequest.sent[0]!.onloadend!());
    expect(screen.getByRole("alert").textContent).toContain("unterbrochen");
    await press("Erneut senden");
    const request = FakeRequest.sent[1];
    expect(request!.url).toBe(
      "/api/v1/projects/p/files?folder=d&name=a%20b.txt",
    );
    await act(async () => {
      request!.status = 201;
      request!.onloadend!();
    });
    expect(screen.getByText("„a b.txt“ hochgeladen.")).toBeTruthy();
    expect(router.refresh).toHaveBeenCalled();
    expect(screen.queryByRole("list", { name: "Uploads" })).toBeNull();
  });

  it("asks where without a place of its own", async () => {
    show([], { shown: null, home: null });
    await choose("Hinzufügen", "Ordner anlegen");
    expect(items()).toEqual(["Relaunch", "Handbuch"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Handbuch" }));
    await settle();
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Bilder" },
    });
    await submit("Anlegen");
    expect(asked).toEqual([
      {
        intent: "folder",
        place: { kind: "teamspace", id: "t" },
        parentId: null,
        name: "Bilder",
      },
    ]);
  });

  it("adds nothing without a place that takes it", () => {
    show([], { places: [] });
    expect(screen.queryByRole("button", { name: "Hinzufügen" })).toBeNull();
  });

  it("bases a new version on the shown one and renames only another kind of file", async () => {
    show([entry({})]);
    for (const name of ["Entwurf.PDF", "Plan.docx"]) {
      await choose(FILE, "Neue Version hochladen");
      pick("Neue Version zum Hochladen", new File(["x"], name));
    }
    expect(
      FakeRequest.sent.map(({ url, headers }) => [url, headers["If-Match"]]),
    ).toEqual([
      ["/api/v1/files/f/versions", "2"],
      ["/api/v1/files/f/versions?name=Plan.docx", "2"],
    ]);
    act(() => {
      const [first] = FakeRequest.sent;
      first!.status = 409;
      first!.responseText = '{"error":{"code":"version_conflict"}}';
      first!.onloadend!();
    });
    expect(screen.getByText(/neuere Version/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Erneut senden" })).toBeNull();
  });
});

it("builds quick choices of the filter on each other", () => {
  render(
    <PlaceFilter
      path="/workspaces/w/dateien"
      places={[site, team]}
      chosen={[]}
    />,
  );
  const menu = () =>
    within(screen.getByRole("menu", { name: "Nach Ort filtern" }));
  for (const name of ["Relaunch", "Handbuch"]) {
    fireEvent.click(menu().getByRole("menuitemcheckbox", { name }));
  }
  expect(router.replace.mock.calls.map(([href]) => href)).toEqual([
    "/workspaces/w/dateien?ort=p",
    "/workspaces/w/dateien?ort=p&ort=t",
  ]);
  fireEvent.click(menu().getByRole("menuitem", { name: "Filter entfernen" }));
  expect(router.replace).toHaveBeenLastCalledWith("/workspaces/w/dateien", {
    scroll: false,
  });
});
