// @vitest-environment happy-dom
import {
  act,
  cleanup,
  createEvent,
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
import { dropZone } from "../drag";
import { offerUndo, UndoHost } from "../undo";
import type { FileAnswer, FileRequest } from "./actions";
import { FileCommands, FileMessages } from "./commands";
import { FileArea } from "./file-area";
import { FileHead } from "./head";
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
const embedding = vi.hoisted(() => ({
  embedAction: vi.fn(),
  takeBackAction: vi.fn(),
}));
vi.mock("../embed/actions", () => embedding);
const startUpload = vi.hoisted(() => vi.fn());
vi.mock("../uploads/uploads", async (load) => ({
  ...(await load<object>()),
  startUpload,
}));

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
  folderId: "o",
  version: 2,
  entries: null,
  size: 2048,
  contentType: "application/pdf",
  scanStatus: "clean",
  finding: null,
  addedOn: "2026-12-20",
  addedBy: null,
  addedByToken: null,
  addedByGuest: null,
  addedAt: null,
  ...more,
});
const folder = (id: string, name: string, more: Partial<FileEntry> = {}) =>
  entry({ kind: "folder", id, name, entries: 0, scanStatus: null, ...more });

// happy-dom knows no popovers.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});

let asked: FileRequest[] = [];
let answer: (request: FileRequest) => FileAnswer;

beforeEach(() => {
  asked = [];
  answer = () => ({ status: "done", moved: [] });
  fileAction.mockImplementation(async (request: FileRequest) => {
    asked.push(request);
    return answer(request);
  });
});
afterEach(() => {
  cleanup();
  offerUndo(null);
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
const open = folder("o", "Offen", { folderId: "x" });
const rows = [folder("d", "Verträge"), entry({})];

function show(
  entries: FileEntry[] = rows,
  {
    shown = site as FilePlace | null,
    home = { place: site, folderId: "o", folderName: "Offen" } as Spot | null,
    places = [site, team],
  } = {},
) {
  render(
    <>
      <ul data-testid="sidebar">
        {[site, team].map((place) => (
          <li key={place.id} data-testid={place.id} {...dropZone(place)}>
            <div data-drag-row>{place.name}</div>
            <span data-testid={`page in ${place.id}`}>Seite</span>
            <div {...dropZone({ kind: "page", id: "s", name: "Urlaub" })}>
              <span data-testid={`open page in ${place.id}`}>Urlaub</span>
            </div>
          </li>
        ))}
        <li data-testid="base">Kunden</li>
      </ul>
      <FileCommands
        accountId="k"
        workspaceId="w"
        shown={shown}
        home={home}
        current={home?.folderId ? open : null}
        places={places}
        maxBytes={10}
      >
        <FileMessages />
        {home?.folderId && (
          <FileHead subject={open} folders={[{ id: "x", name: "Oben" }]} />
        )}
        <FileArea
          entries={entries}
          canAdd={
            home
              ? places.some(({ id }) => id === home.place.id)
              : places.length > 0
          }
        >
          {entries.length > 0 ? (
            <FileTable entries={entries} more={null} next={null} start={null} />
          ) : (
            <p>Leer</p>
          )}
        </FileArea>
      </FileCommands>
      <UndoHost />
    </>,
  );
  // The rows of the table stand below each other, 40 pixels each.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const all = [...document.querySelectorAll("tbody tr")];
      const at = all.indexOf(this.closest("tbody tr")!);
      return at < 0
        ? new DOMRect(0, 0, 400, all.length * 40)
        : new DOMRect(0, at * 40, 400, 40);
    },
  );
}
const row = (name: string) =>
  screen.getByRole("link", { name: RegExp(name) }).closest("tr")!;
const label = () => document.querySelector("[data-drag-label]")?.textContent;

/** Takes the row and holds it over the element, y is its position in the table. */
function drag(name: string, over: Element, y = 500) {
  vi.spyOn(document, "elementFromPoint").mockReturnValue(over);
  const pointer = { pointerId: 1, button: 0, clientX: 10 };
  const link = within(row(name)).getByRole("link");
  fireEvent.pointerDown(link, { ...pointer, clientY: -90 });
  fireEvent.pointerMove(window, { ...pointer, clientY: y });
  return async () => {
    fireEvent.pointerUp(window, { ...pointer, clientY: y });
    await settle();
  };
}

describe("dragging files and folders", () => {
  it("drops into a folder of the list at once, and offers the way back", async () => {
    show();
    const drop = drag("Plan", row("Verträge"), 5);
    expect(label()).toBe("In „Verträge“ ablegen");
    await drop();
    expect(asked).toEqual([
      {
        intent: "move",
        items: [{ kind: "file", id: "f" }],
        target: { kind: "project", id: "p", folderId: "d" },
      },
    ]);
    expect(
      screen.getByText("„Plan.pdf“ nach „Verträge“ verschoben."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rückgängig" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("goes up the path, to its first step for the top of the place", async () => {
    show();
    const path = within(screen.getByRole("navigation", { name: "Pfad" }));
    const above = path.getByRole("link", { name: "Oben" });
    const drop = drag("Plan", above);
    expect(label()).toBe("In „Oben“ ablegen");
    await drop();
    await drag("Plan", path.getByRole("link", { name: "Dateien" }))();
    expect(asked.map((one) => "target" in one && one.target.folderId)).toEqual([
      "x",
      null,
    ]);
  });

  it("offers nothing on a file, on itself, on a page, on a base and where it may not", async () => {
    show(rows, { places: [site] });
    for (const [name, over, y] of [
      ["Plan", row("Plan"), 45],
      ["Verträge", row("Verträge"), 5],
      ["Verträge", row("Plan"), 45],
      ["Plan", screen.getByTestId("page in p")],
      ["Plan", screen.getByTestId("t")],
      ["Plan", screen.getByTestId("base")],
    ] as [string, Element, number?][]) {
      // What is below a row of the sidebar belongs to a list of its own.
      if (over.textContent === "Seite") {
        over.setAttribute("data-drag-list", "seite");
      }
      const drop = drag(name, over, y);
      expect(label()).toBeUndefined();
      await drop();
    }
    expect(asked).toEqual([]);
  });

  it("asks before somebody else sees it, and sends only what was shown", async () => {
    show();
    answer = (request) =>
      "seen" in request
        ? { status: "done", moved: [] }
        : {
            status: "preview",
            seen: "s",
            files: 1,
            folders: 0,
            newReaders: [],
            losesAccess: true,
            usages: { items: [], total: 0, hidden: 0 },
            message: "",
          };
    const drop = drag("Plan", screen.getByTestId("t"));
    expect(label()).toBe("Nach „Handbuch“ verschieben");
    await drop();
    const sheet = screen.getByRole("dialog", {
      name: "„Plan.pdf“ verschieben",
    });
    expect(sheet.textContent).toContain("1 Datei kommt nach „Handbuch“.");
    fireEvent.submit(sheet.querySelector("form")!);
    await settle();
    expect(asked[1]).toMatchObject({
      seen: "s",
      target: { kind: "teamspace", id: "t", folderId: null },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByText("„Plan.pdf“ nach „Handbuch“ verschoben."),
    ).toBeTruthy();
  });

  it("offers a copy where it may not be moved", async () => {
    show();
    answer = ({ intent }) =>
      intent === "copy"
        ? { status: "done", skipped: 0 }
        : { status: "copy", newReaders: [] };
    await drag("Plan", screen.getByTestId("t"))();
    const sheet = screen.getByRole("dialog", { name: "„Plan.pdf“ kopieren" });
    expect(sheet.textContent).toContain(COPY_ONLY);
    fireEvent.submit(sheet.querySelector("form")!);
    await settle();
    expect(asked.map(({ intent }) => intent)).toEqual(["move", "copy"]);
    expect(asked[1]).toMatchObject({
      items: [{ kind: "file", id: "f" }],
      target: { kind: "teamspace", id: "t", folderId: null },
    });
    screen.getByText("„Plan.pdf“ nach „Handbuch“ kopiert.");
  });

  it("says why it stays", async () => {
    show();
    answer = () => ({ status: "refused", message: "Hängt an „Umzug“." });
    await drag("Plan", screen.getByTestId("t"))();
    expect(screen.getByRole("alert").textContent).toBe("Hängt an „Umzug“.");
  });

  it("shows a file on a page, says who does not see it, and takes it back", async () => {
    show();
    embedding.embedAction.mockResolvedValue({
      status: "embedded",
      name: "Plan.pdf",
      page: "Urlaub",
      blocks: ["b", "e"],
      reach: "some",
    });
    embedding.takeBackAction.mockResolvedValue({ status: "taken" });
    const page = screen.getByTestId("open page in t");
    // A folder is nothing that a page shows.
    await drag("Verträge", page)();
    expect(embedding.embedAction).not.toHaveBeenCalled();
    offerUndo(null);
    const drop = drag("Plan", page);
    expect(label()).toBe("In „Urlaub“ einbetten");
    asked = [];
    await drop();
    const file = { kind: "file", id: "f" };
    expect(embedding.embedAction).toHaveBeenCalledExactlyOnceWith("s", file);
    expect(asked).toEqual([]);
    expect(
      screen.getByText(
        "„Plan.pdf“ in „Urlaub“ eingebettet. Nicht alle, die diese Seite sehen, sehen auch die Datei.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await settle();
    expect(embedding.takeBackAction).toHaveBeenCalledExactlyOnceWith(
      "s",
      file,
      ["b", "e"],
    );
    expect(
      screen.getByText("„Plan.pdf“ ist nicht mehr in „Urlaub“ eingebettet."),
    ).toBeTruthy();
  });

  it("says why a page does not take it", async () => {
    show();
    embedding.embedAction.mockResolvedValue({
      status: "refused",
      message: "Diese Seite darfst du nicht bearbeiten.",
    });
    await drag("Plan", screen.getByTestId("open page in p"))();
    screen.getByText("Diese Seite darfst du nicht bearbeiten.");
    expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
  });

  it("lets a reader take only a file, and only to a page", async () => {
    show(rows, { places: [team] });
    expect(
      [...document.querySelectorAll("[data-drag-item]")].map((one) =>
        one.getAttribute("data-drag-item"),
      ),
    ).toEqual(["f"]);
    const toPlace = drag("Plan", screen.getByTestId("t"));
    expect(label()).toBeUndefined();
    await toPlace();
    expect(asked).toEqual([]);
    embedding.embedAction.mockResolvedValue({
      status: "refused",
      message: "",
    });
    const toPage = drag("Plan", screen.getByTestId("open page in t"));
    expect(label()).toBe("In „Urlaub“ einbetten");
    await toPage();
    expect(embedding.embedAction).toHaveBeenCalledOnce();
  });
});

describe("files from the device", () => {
  const files = [new File(["x"], "a.txt"), new File(["y"], "b.txt")];
  function device(
    kind: "dragOver" | "drop",
    over: Element,
    given: File[] = files,
    items: object[] = [],
  ) {
    const event = createEvent[kind](over, {
      dataTransfer: { types: ["Files"], files: given, items },
    });
    fireEvent(over, event);
    return event as DragEvent;
  }
  const sent = () =>
    startUpload.mock.calls.map(([, url, file]) => [url, (file as File).name]);

  it("go into the open folder, or into the one below the pointer", () => {
    show();
    expect(device("dragOver", row("Plan")).defaultPrevented).toBe(true);
    expect(label()).toBe("Hochladen in „Offen“");
    device("drop", row("Plan"));
    expect(label()).toBeUndefined();
    device("dragOver", row("Verträge"));
    expect(label()).toBe("Hochladen in „Verträge“");
    device("drop", row("Verträge"), [files[0]!]);
    expect(sent()).toEqual([
      ["/api/v1/projects/p/files?folder=o", "a.txt"],
      ["/api/v1/projects/p/files?folder=o", "b.txt"],
      ["/api/v1/projects/p/files?folder=d", "a.txt"],
    ]);
  });

  it("go to a place of the sidebar", () => {
    show();
    device("drop", screen.getByText("Handbuch"), [files[0]!]);
    expect(sent()).toEqual([["/api/v1/teamspaces/t/files", "a.txt"]]);
  });

  it("never leave the page beside a target or for a reader", () => {
    show(rows, { places: [] });
    for (const over of [
      row("Plan"),
      row("Verträge"),
      screen.getByTestId("t"),
      document.body,
    ]) {
      const event = device("dragOver", over);
      expect(event.defaultPrevented).toBe(true);
      expect(event.dataTransfer!.dropEffect).toBe("none");
      expect(label()).toBeUndefined();
      expect(device("drop", over).defaultPrevented).toBe(true);
    }
    expect(startUpload).not.toHaveBeenCalled();
  });

  it("ask for the place where the list has none", async () => {
    show([], { shown: null, home: null });
    device("dragOver", screen.getByText("Leer"));
    expect(label()).toBe("Hochladen und Ort wählen");
    device("drop", screen.getByText("Leer"));
    await settle();
    expect(startUpload).not.toHaveBeenCalled();
    const sheet = screen.getByRole("dialog", { name: "2 Dateien hochladen" });
    fireEvent.submit(sheet.querySelector("form")!);
    await settle();
    expect(within(sheet).getByRole("alert").textContent).toBe(
      "Wähle zuerst einen Ort.",
    );
    expect(startUpload).not.toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole("button", { name: /^Ort:/ }));
    fireEvent.click(
      within(sheet).getByRole("menuitemradio", { name: "Handbuch" }),
    );
    fireEvent.submit(sheet.querySelector("form")!);
    await settle();
    expect(sent().map(([url]) => url)).toEqual([
      "/api/v1/teamspaces/t/files",
      "/api/v1/teamspaces/t/files",
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("leave out folders of the device, and say so", async () => {
    show();
    device("drop", row("Plan"), files, [
      { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) },
      { kind: "file", webkitGetAsEntry: () => ({ isDirectory: false }) },
    ]);
    await settle();
    expect(sent().map(([, name]) => name)).toEqual(["b.txt"]);
    expect(screen.getByRole("alert").textContent).toContain(
      "Ordner vom Rechner",
    );
  });
});
