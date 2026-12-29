// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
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
import { fileSize } from "@/app/_ui/files/size";
import type { AttachmentItem } from "@/app/_ui/files/attachments";
import { AttachmentList } from "./attachment-list";
import { fileUsagesAction } from "../attachment-actions";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../attachment-actions", () => ({
  attachFileAction: vi.fn(),
  createPageFromFileAction: vi.fn(),
  detachAttachmentAction: vi.fn(),
  fileUsagesAction: vi.fn(),
  projectFilesAction: vi.fn(),
}));

class FakeRequest {
  static sent: FakeRequest[] = [];
  upload: { onprogress?: (event: object) => void } = {};
  onloadend?: () => void;
  status = 0;
  responseText = "";
  url = "";
  key = "";
  aborted = false;
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(_name: string, value: string) {
    this.key = value;
  }
  send() {
    FakeRequest.sent.push(this);
  }
  abort() {
    this.aborted = true;
    this.onloadend?.();
  }
  answer(status: number, body = "{}") {
    this.status = status;
    this.responseText = body;
    this.onloadend?.();
  }
}

beforeAll(() => {
  // happy-dom has neither.
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
beforeEach(() => {
  FakeRequest.sent = [];
  refresh.mockClear();
  vi.stubGlobal("XMLHttpRequest", FakeRequest);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const item = (more: Partial<AttachmentItem>): AttachmentItem => ({
  id: "a1",
  file: "f1",
  name: "bild.png",
  contentType: "image/png",
  size: 2048,
  attachedBy: {
    type: "agent",
    tokenName: "Bot",
    account: { id: "a", name: "Ada" },
  },
  attachedOn: "2027-01-02",
  detachable: true,
  fileVersion: 1,
  scanStatus: "clean",
  finding: null,
  ...more,
});
let task = 0;
const show = (items: AttachmentItem[], canAttach = true) =>
  render(
    <article>
      <AttachmentList
        accountId="a"
        target={{ workspaceId: "w", projectId: "p", taskId: `t${++task}` }}
        title="Umzug"
        items={items}
        canAttach={canAttach}
        maxBytes={10}
      />
    </article>,
  );
const file = (name: string, content = "x") => new File([content], name);
const choose = (...files: File[]) =>
  fireEvent.change(screen.getByLabelText("Dateien zum Hochladen"), {
    target: { files },
  });
const paste = (at: Element, files: File[], types: string[] = ["Files"]) => {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.assign(event, { clipboardData: { files, types } });
  act(() => void at.dispatchEvent(event));
  return event;
};

describe("AttachmentList", () => {
  it("previews images and PDF only, names an agent and offers a reader no change", () => {
    const { container } = show(
      [
        item({ detachable: false }),
        item({ id: "a2", name: "x.svg", contentType: "image/svg+xml" }),
        item({ id: "a3", name: "y.pdf", contentType: "application/pdf" }),
      ].map((entry) => ({ ...entry, detachable: false })),
      false,
    );
    expect(screen.getAllByText("von Agent ‚Bot‘ für Ada")).toHaveLength(3);
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Vorschau/ })).toHaveLength(
      2,
    );
    expect(
      screen.getAllByRole("link", { name: /^Herunterladen/ }),
    ).toHaveLength(3);
    expect(
      screen.queryByRole("button", { name: /Lösen|hochladen/ }),
    ).toBeNull();
    expect(paste(document.body, [file("p.png")]).defaultPrevented).toBe(false);
    expect(FakeRequest.sent).toHaveLength(0);
  });

  it("opens an HTML file as a page with one click, once it is released", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ text: "<p>a</p>", isCut: false })),
    );
    const html = { contentType: "application/octet-stream" };
    show([
      item({ ...html, name: "entwurf.html", fileVersion: 2 }),
      item({ ...html, id: "a2", name: "neu.html", scanStatus: "pending" }),
      item({ ...html, id: "a3", name: "notiz.txt" }),
    ]);
    expect(screen.getAllByRole("button", { name: /^Vorschau/ })).toHaveLength(
      1,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Vorschau: „entwurf.html“" }),
    );
    expect(screen.getByRole("dialog", { name: "entwurf.html" })).toBeTruthy();
    expect(await screen.findByRole("tab", { name: "Quelltext" })).toBeTruthy();
  });

  it("says in words what the virus scan says", () => {
    const finding = { version: 2, name: "neu.png", threat: "Test.Virus" };
    show([
      item({ id: "a1", name: "wartet.png", scanStatus: "pending" }),
      item({ id: "a2", scanStatus: "pending", fileVersion: 2 }),
      item({ id: "a3", scanStatus: "unscanned" }),
      item({ id: "a4", finding }),
    ]);
    expect(screen.getByText(/diese Datei noch nicht/)).toBeTruthy();
    expect(screen.getByText(/diese Version noch nicht/)).toBeTruthy();
    expect(screen.getByText(/^Ungeprüft\./)).toBeTruthy();
    expect(
      screen.getByText(/„neu\.png“ enthält.*Test\.Virus.*gilt weiter/),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("link", { name: /^Herunterladen/ }),
    ).toHaveLength(4);
  });

  it("offers neither preview nor download of a blocked file", () => {
    const { container } = show([
      item({
        scanStatus: "blocked",
        finding: { version: 1, name: "bild.png", threat: "Test.Virus" },
      }),
    ]);
    expect(screen.getByText(/^Gesperrt:.*Test\.Virus/)).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link", { name: /^Herunterladen/ })).toBeNull();
    for (const name of [/^Vorschau/, /^Herunterladen/]) {
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name }).disabled,
      ).toBe(true);
    }
  });

  it("uploads with progress, repeats with the same key and cancels", () => {
    show([]);
    choose(file("a b.txt"));
    const [first] = FakeRequest.sent;
    expect(first!.url).toContain("/projects/p/attachments?name=a%20b.txt");
    act(() =>
      first!.upload.onprogress!({
        lengthComputable: true,
        loaded: 1,
        total: 2,
      }),
    );
    expect(screen.getByText("50 %")).toBeTruthy();
    act(() => first!.answer(0));
    expect(screen.getByRole("alert").textContent).toContain("unterbrochen");
    fireEvent.click(screen.getByRole("button", { name: "Erneut senden" }));
    const second = FakeRequest.sent[1]!;
    expect(second.key).toBe(first!.key);
    fireEvent.click(screen.getByRole("button", { name: /^Abbrechen/ }));
    expect(second.aborted).toBe(true);
    expect(screen.queryByText("a b.txt")).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it("explains a refusal and does not send what is too large", () => {
    show([]);
    choose(file("klein.txt"), file("groß.bin", "x".repeat(11)));
    expect(FakeRequest.sent).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain("zu groß");
    act(() => FakeRequest.sent[0]!.answer(403));
    expect(screen.getByText("Dafür fehlt dir die Berechtigung.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Erneut senden" })).toBeNull();
    for (const button of screen.getAllByRole("button", {
      name: /^Verwerfen/,
    })) {
      fireEvent.click(button);
    }
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("takes pasted files, but leaves text in an input and other dialogs alone", () => {
    show([]);
    const elsewhere = document.body.appendChild(
      document.createElement("input"),
    );
    paste(elsewhere, [file("a.png")]);
    const inside = screen
      .getByRole("region", { name: "Anhänge" })
      .appendChild(document.createElement("textarea"));
    paste(inside, [file("a.png")], ["text/plain", "Files"]);
    paste(inside, [], ["text/plain"]);
    expect(FakeRequest.sent).toHaveLength(0);
    expect(paste(document.body, [file("a.png")]).defaultPrevented).toBe(true);
    expect(FakeRequest.sent).toHaveLength(1);
    elsewhere.remove();
  });

  const label = () => document.querySelector("[data-drag-label]")?.textContent;
  /** Whether the page took it, so that the browser does not open the file. */
  const drag = (kind: "dragOver" | "drop", at: Element, types = ["Files"]) =>
    !fireEvent[kind](at, {
      dataTransfer: { types, files: [file("z.txt")] },
    });

  it("uploads what is dropped anywhere on the task", () => {
    show([]);
    const task = screen.getByRole("article");
    expect(drag("dragOver", task)).toBe(true);
    expect(label()).toBe("An „Umzug“ anhängen");
    expect(drag("dragOver", document.body)).toBe(true);
    expect(label()).toBeUndefined();
    expect(drag("drop", document.body)).toBe(true);
    expect(drag("drop", task, ["text/plain"])).toBe(false);
    expect(FakeRequest.sent).toHaveLength(0);
    drag("dragOver", task);
    expect(drag("drop", task)).toBe(true);
    expect(label()).toBeUndefined();
    expect(FakeRequest.sent).toHaveLength(1);
  });

  it("leaves files to a dialog above it, a field and an editor", () => {
    show([]);
    const task = screen.getByRole("article");
    const editor = task.appendChild(document.createElement("div"));
    editor.addEventListener("dragover", (event) => event.preventDefault());
    editor.addEventListener("drop", (event) => event.preventDefault());
    for (const at of [
      task.appendChild(document.createElement("dialog")),
      task.appendChild(document.createElement("textarea")),
      editor,
    ]) {
      expect(drag("dragOver", at)).toBe(true);
      expect(label()).toBeUndefined();
      expect(drag("drop", at)).toBe(true);
    }
    expect(FakeRequest.sent).toHaveLength(0);
  });

  it("takes no file from a reader, and keeps the browser from opening it", () => {
    show([], false);
    const task = screen.getByRole("article");
    expect(drag("dragOver", task)).toBe(true);
    expect(label()).toBeUndefined();
    expect(drag("drop", task)).toBe(true);
    expect(FakeRequest.sent).toHaveLength(0);
  });

  it("loads where a file is used only when asked", async () => {
    vi.mocked(fileUsagesAction)
      .mockResolvedValueOnce({
        items: [
          {
            kind: "page",
            id: "s",
            title: "Plan",
            symbol: null,
            placeName: "Büro",
            href: "/workspaces/w/wissen/t/seiten/s",
          },
        ],
        hidden: 1,
        next: { kind: "page", id: "s" },
      })
      .mockResolvedValueOnce({
        items: [
          {
            kind: "task",
            id: "a",
            title: "Bau",
            symbol: null,
            placeName: "Büro",
            href: "/workspaces/w/projekte/p/aufgaben/a",
          },
        ],
        next: null,
      });
    show([item({})]);
    expect(fileUsagesAction).not.toHaveBeenCalled();
    const button = screen.getByRole("menuitemcheckbox", {
      hidden: true,
      name: "Verwendet in",
    });
    await act(async () => fireEvent.click(button));
    expect(screen.getByRole("link", { name: "Plan" })).toBeTruthy();
    expect(screen.getByText(/1 weitere Stelle/)).toBeTruthy();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: /^Weitere Verw/ })),
    );
    expect(screen.getByText(/1 weitere Stelle/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Weitere Verw/ })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Bau" }),
    );
    fireEvent.click(button);
    expect(screen.queryByRole("link", { name: "Plan" })).toBeNull();
  });

  it("writes sizes in German", () => {
    expect([0, 1536, 5 * 1024 * 1024].map(fileSize)).toEqual([
      "0 B",
      "1,5 KB",
      "5 MB",
    ]);
  });
});

describe("a Markdown attachment", () => {
  const markdown = {
    name: "Plan.md",
    contentType: "application/octet-stream",
  };
  const action = () =>
    screen.queryByRole("menuitem", {
      hidden: true,
      name: "Als Seite übernehmen",
    });

  it("offers to become a page only to who may edit", () => {
    show([item(markdown)]);
    expect(action()).not.toBeNull();
    cleanup();
    show([item({ ...markdown, detachable: false })], false);
    expect(action()).toBeNull();
  });

  it.each([
    { name: "Plan.pdf", contentType: "application/pdf" },
    { name: "bild.md", contentType: "image/png" },
    { ...markdown, size: 1_000_001 },
    { ...markdown, scanStatus: "blocked" as const },
  ])("does not offer it for %o", (more) => {
    show([item(more)]);
    expect(action()).toBeNull();
  });
});
