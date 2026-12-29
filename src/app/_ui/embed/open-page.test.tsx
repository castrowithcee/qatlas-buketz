// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTypes, FRAGMENT, readState } from "@/lib/pages/collab/state";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { DragArea } from "../drag";
import { createPageEditor } from "../editor/create-editor";
import { pageTools } from "../editor/page-tools";
import { TestService } from "../editor/test-service";
import { PageTitles } from "../editor/titles";
import { EditablePage } from "../editable-page";
import { offerUndo, UndoHost } from "../undo";
import { describeEmbed, embedDropped } from "./embed";
import { saveMark } from "@/app/_ui/test-save-mark";

// Something is dragged from the frame of the app onto a page that is open for writing here, while
// somebody else writes on it, too.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("../editor/actions", () => ({
  loadTitlesAction: async () => [],
  loadLinkPreviewsAction: async () => [],
}));
vi.mock("../editor/files/actions", () => ({
  loadFileStatesAction: async () => [],
}));
vi.mock("../follow-changes", () => ({
  followChanges: () => ({ stop: () => {}, refreshed: () => {} }),
}));
vi.mock("@/lib/auth/client", () => ({
  authClient: {
    getSession: async () => ({ data: { user: { id: "anna" } }, error: null }),
  },
}));
const actions = vi.hoisted(() => ({
  checkEmbeddingAction: vi.fn(),
  embedAction: vi.fn(),
  takeBackAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
vi.setConfig({ testTimeout: 30_000 });
const soon = (check: () => void) => waitFor(check, { timeout: 15_000 });

const EINS = "aaaaaaaaaaaa";
const ZWEI = "bbbbbbbbbbbb";
const line = (id: string, text: string) => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});

let service: TestService;
let other: Editor;
let count = 0;
let pageId = "";

/** The page as it is stored, in short. */
const stored = () =>
  (readState(service.doc, FORMAT_VERSION).page.content ?? []).map((node) => {
    const { content = [] } = node as { content?: { text?: string }[] };
    const [first] = content;
    return first?.text ?? (first ? "Verweis" : node.type);
  });

beforeEach(() => {
  pageId = `offen-${++count}`;
  service = new TestService();
  service.doc
    .getXmlFragment(FRAGMENT)
    .insert(0, createTypes([line(EINS, "Eins"), line(ZWEI, "Zwei")]));
  vi.stubGlobal("WebSocket", service.WebSocket);
  // The other editor works on what the service has, which tells everybody else.
  const titles = new PageTitles(async () => []);
  other = createPageEditor({
    element: document.createElement("div"),
    document: service.doc,
    titles,
    extensions: pageTools({ schema: "page", titles, onNotice() {} }),
    onRefused() {},
    onUnknown() {},
    onChange() {},
  });
  service.doc.on("update", (update: Uint8Array) => {
    for (const socket of service.sockets) {
      socket.answer((it) => it.createSyncMessage().writeUpdate(update));
    }
  });
  actions.checkEmbeddingAction.mockImplementation(async (_, { id, kind }) => ({
    status: "ready",
    id,
    name: kind === "page" ? "Urlaub" : "Ablauf",
    contentType: null,
    page: "Offen",
    reach: "some",
  }));
});
afterEach(() => {
  cleanup();
  other.destroy();
  offerUndo(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const field = () => screen.getByRole("textbox", { name: "Inhalt der Seite" });
const label = () => document.querySelector("[data-drag-label]")?.textContent;
const pointer = { pointerId: 1, button: 0, clientX: 10 };

async function open(canEdit = true) {
  const kinds = { board: "b1", page: "s1", self: pageId, abroad: "b2" };
  const object = (item: string) => ({
    kind: item === "board" || item === "abroad" ? "board" : "page",
    id: kinds[item as keyof typeof kinds],
    workspaceId: item === "abroad" ? "other" : "w",
  });
  const view = render(
    <>
      <DragArea
        label={(drop, point) =>
          describeEmbed(drop, object(drop.item) as never, point)
        }
        onDrop={(drop) => void embedDropped(drop, object(drop.item) as never)}
      >
        {Object.keys(kinds).map((item) => (
          <p key={item} data-drag-item={item} data-drag-card="">
            {item}
          </p>
        ))}
      </DragArea>
      <UndoHost />
      <div data-testid="page">
        <EditablePage
          canEdit={canEdit}
          accountId="anna"
          workspaceId="w"
          place={{ kind: "project", id: "place", maxFileBytes: 10 }}
          pageId={pageId}
        >
          <p>Eins Zwei als HTML</p>
        </EditablePage>
      </div>
    </>,
  );
  if (canEdit) {
    await soon(() => expect(field().textContent).toContain("Zwei"));
    await soon(() => saveMark("confirmed"));
  }
  return view;
}

/** Holds it over the upper half of the second line, away from where the page would scroll. */
function drag(item: string) {
  const target = screen.queryByRole("textbox") ?? screen.getByTestId("page");
  vi.spyOn(document, "elementFromPoint").mockReturnValue(target);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const at = this.textContent === "Eins" ? 0 : 1;
      return new DOMRect(0, 300 + at * 40, 300, 40);
    },
  );
  const { editor } = target as HTMLElement & { editor?: Editor };
  if (editor) {
    vi.spyOn(editor.view, "posAtCoords").mockImplementation(() => {
      const { firstChild, content } = editor.state.doc;
      const pos = Math.min(firstChild!.nodeSize + 1, content.size);
      return { pos, inside: -1, affinity: 1 };
    });
  }
  fireEvent.pointerDown(screen.getByText(item), { ...pointer, clientY: 900 });
  fireEvent.pointerMove(window, { ...pointer, clientY: 345 });
  return () => fireEvent.pointerUp(window, { ...pointer, clientY: 345 });
}
const undo = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
  });

it("puts a board where the line says, although others write there before the drop", async () => {
  await open();
  const drop = drag("board");
  expect(label()).toBe("Hier einbetten");
  // The other one writes in front of the place and takes away the line behind it.
  act(() => {
    const { state, view } = other;
    const second = state.doc.firstChild!.nodeSize;
    const { tr } = state;
    tr.delete(second, state.doc.content.size);
    view.dispatch(tr.insertText("Ganz neu: ", 1));
  });
  await soon(() => expect(field().textContent).toBe("Ganz neu: Eins"));
  drop();
  await soon(() =>
    screen.getByText(
      "„Ablauf“ eingebettet. Nicht alle, die diese Seite sehen, sehen auch das Board.",
    ),
  );
  await soon(() =>
    expect(stored()).toEqual(["Ganz neu: Eins", "board", "paragraph"]),
  );
  expect(actions.checkEmbeddingAction).toHaveBeenCalledWith(pageId, {
    kind: "board",
    id: "b1",
  });

  act(() => {
    const { state, view } = other;
    view.dispatch(state.tr.insertText("Noch ", 1));
  });
  await soon(() => expect(field().textContent).toContain("Noch Ganz"));
  await undo();
  screen.getByText("„Ablauf“ ist nicht mehr eingebettet.");
  await soon(() => expect(stored()).toEqual(["Noch Ganz neu: Eins"]));
  expect(actions.takeBackAction).not.toHaveBeenCalled();
});

it("puts a page as a reference, and keeps the line once somebody writes in it", async () => {
  await open();
  const drop = drag("page");
  expect(label()).toBe("Verweis hier einfügen");
  drop();
  await soon(() => expect(stored()).toEqual(["Eins", "Verweis", "Zwei"]));
  screen.getByText(
    "Verweis auf „Urlaub“ eingefügt. Nicht alle, die diese Seite sehen, sehen auch das Ziel.",
  );
  act(() => {
    const { state, view } = other;
    const line = state.doc.firstChild!.nodeSize;
    view.dispatch(state.tr.insertText("Siehe ", line + 1));
  });
  await soon(() => expect(field().textContent).toContain("Siehe"));
  await undo();
  screen.getByText(/Neben dem Verweis steht inzwischen mehr/);
  expect(stored()).toEqual(["Eins", "Siehe ", "Zwei"]);
});

it("takes nothing onto itself, from another workspace or where one only reads", async () => {
  const view = await open();
  for (const item of ["self", "abroad"]) {
    const drop = drag(item);
    expect(label()).toBeUndefined();
    drop();
  }
  view.unmount();
  await open(false);
  drag("board")();
  expect(label()).toBeUndefined();
  expect(actions.checkEmbeddingAction).not.toHaveBeenCalled();
  expect(stored()).toEqual(["Eins", "Zwei"]);
});

it("says that the page is locked, and puts nothing there", async () => {
  await open();
  act(() => service.lock(true));
  await soon(() =>
    expect(field().getAttribute("contenteditable")).toBe("false"),
  );
  const drop = drag("board");
  expect(label()).toBe("Diese Seite ist gesperrt");
  drop();
  await soon(() => screen.getByText(/Entsperre sie zuerst/));
  expect(actions.checkEmbeddingAction).not.toHaveBeenCalled();
  expect(stored()).toEqual(["Eins", "Zwei"]);
});

it("says so when the place is gone, and when it is refused", async () => {
  await open();
  const drop = drag("board");
  act(() => {
    const { state, view } = other;
    view.dispatch(state.tr.delete(0, state.doc.content.size));
  });
  await soon(() => expect(field().textContent).toBe(""));
  drop();
  await soon(() =>
    screen.getByText(/Diese Stelle gibt es auf der Seite nicht/),
  );
  expect(stored()).toEqual(["paragraph"]);

  actions.checkEmbeddingAction.mockResolvedValue({
    status: "refused",
    message: "Dieses Board gibt es nicht mehr.",
  });
  drag("board")();
  await soon(() => screen.getByText("Dieses Board gibt es nicht mehr."));
  expect(stored()).toEqual(["paragraph"]);
});

it("is taken back at the server once the page is closed, but not before it is stored", async () => {
  service.isStoring = false;
  const view = await open();
  drag("board")();
  await soon(() => screen.getByText(/„Ablauf“ eingebettet/));
  view.rerender(<UndoHost />);
  expect(stored()).toEqual(["Eins", "Zwei"]);
  actions.takeBackAction.mockResolvedValue({ status: "gone" });
  await undo();
  await soon(() => screen.getByText(/noch nicht gespeichert/));

  // The connection goes on until everything is confirmed.
  service.isStoring = true;
  service.close({ code: 1006, reason: "" });
  await soon(() => expect(stored()).toEqual(["Eins", "board", "Zwei"]));
  await new Promise((done) => setTimeout(done, 50));
  actions.takeBackAction.mockResolvedValue({ status: "taken" });
  await undo();
  await soon(() => screen.getByText("„Ablauf“ ist nicht mehr eingebettet."));
  expect(actions.takeBackAction).toHaveBeenLastCalledWith(
    pageId,
    { kind: "board", id: "b1" },
    [expect.any(String)],
  );
});
