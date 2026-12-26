// @vitest-environment happy-dom
/** With the real Excalidraw, only without a canvas that draws. */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { complete } from "@/lib/boards/format/defaults";
import { BoardDocument } from "@/lib/boards/format/document";
import type { BoardElement, Fields, Patch } from "@/lib/boards/format/element";
import { arrow, bindingTo, shape, text } from "@/lib/boards/format/test-board";
import { viewOf } from "@/lib/boards/format/view";
import type { BoardSurfaceProps } from "./board-editor";
import { connectEditor, type Refusal } from "./connect-editor";
import type { ExcalidrawEditor } from "./excalidraw-adapter";
import { fakeCanvas } from "./test-canvas";

let excalidraw: typeof import("@excalidraw/excalidraw");
let adapter: typeof import("./excalidraw-adapter");
beforeAll(async () => {
  fakeCanvas();
  excalidraw = await import("@excalidraw/excalidraw");
  adapter = await import("./excalidraw-adapter");
});

const roots: Root[] = [];
const connections: { stop(): void }[] = [];
afterEach(async () => {
  await act(async () => connections.splice(0).forEach((it) => it.stop()));
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const FILE = "0198c5a2-0000-7000-8000-000000000001";
const OTHER_FILE = "0198c5a2-0000-7000-8000-000000000002";

/** A board as one person has it. What they change waits until it is delivered. */
class Person {
  readonly doc = new Y.Doc();
  readonly board = new BoardDocument(this.doc);
  readonly sent: Uint8Array[] = [];
  constructor(state: Uint8Array) {
    Y.applyUpdate(this.doc, state);
    this.doc.on("update", (update: Uint8Array, _, __, { local }) => {
      if (local) this.sent.push(update);
    });
  }
}

async function open(
  person: Person,
  props: Partial<BoardSurfaceProps> = {},
  isWritable = () => true,
) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  let editor!: ExcalidrawEditor;
  const all: BoardSurfaceProps = {
    onReady: (it) => (editor = it as ExcalidrawEditor),
    isWritable: true,
    colorScheme: "light",
    images: { resolve: async (id) => `/files/${id}` },
    onOpenLink: () => {},
    onNotice: () => {},
    ...props,
  };
  await act(async () =>
    root.render(createElement(adapter.ExcalidrawSurface, all)),
  );
  // The first time it loads its German texts.
  for (let n = 0; n < 3_000 && !editor; n++) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  }
  const refused: Refusal[] = [];
  const edits: Patch[][] = [];
  let connection!: ReturnType<typeof connectEditor>;
  await act(async () => {
    connection = connectEditor({
      editor,
      document: person.board,
      edit: (patches) => {
        edits.push([...patches]);
        person.board.edit(patches);
      },
      isWritable,
      onRefused: (reasons) => refused.push(...reasons),
      onCount: () => {},
    });
    connections.push(connection);
  });
  const { api } = editor;
  const scene = () => api.getSceneElementsIncludingDeleted();
  const settle = () =>
    act(async () => {
      // Longer than input is collected.
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
  return {
    api,
    host,
    editor,
    refused,
    edits,
    settle,
    collect: () => act(async () => connection.collect()),
    element: (id: string) =>
      scene().find((it) => it.id === id && !it.isDeleted) as unknown as
        BoardElement | undefined,
    set: (appState: Fields) =>
      act(async () => api.updateScene({ appState: appState as never })),
    /** One step of whoever sits here, as a tool of Excalidraw makes it. */
    async step(id: string, set: Fields) {
      await act(async () => {
        api.updateScene({
          elements: scene().map((element) =>
            element.id === id
              ? excalidraw.newElementWith(element, set as never)
              : element,
          ),
          captureUpdate: excalidraw.CaptureUpdateAction.IMMEDIATELY,
        });
      });
      await act(async () => connection.collect());
    },
    /** As the key for it does, but without a selection. */
    async moveToFront(id: string) {
      const element = scene().find((it) => it.id === id)!;
      const rest = scene().filter((it) => it.id !== id);
      const moved = excalidraw.newElementWith(element, {
        index: "az",
      } as never);
      await act(async () => {
        api.updateScene({
          elements: [...rest, moved],
          captureUpdate: excalidraw.CaptureUpdateAction.IMMEDIATELY,
        });
      });
      await act(async () => connection.collect());
    },
    /** Something new, as Excalidraw puts it into its scene. */
    async draw(...elements: BoardElement[]) {
      await act(async () => {
        api.updateScene({
          elements: [
            ...scene(),
            ...excalidraw.restoreElements(elements as never, null),
          ],
          captureUpdate: excalidraw.CaptureUpdateAction.IMMEDIATELY,
        });
      });
      await act(async () => connection.collect());
    },
    async press(key: string, more: KeyboardEventInit = { ctrlKey: true }) {
      const target = host.querySelector(".excalidraw")!;
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...more,
      });
      await act(async () => void target.dispatchEvent(event));
      await act(async () => connection.collect());
      return event;
    },
  };
}

async function two(elements: BoardElement[]) {
  const state = BoardDocument.create(elements).state();
  const [one, other] = [new Person(state), new Person(state)];
  const [anna, ben] = [await open(one), await open(other)];
  await anna.collect();
  await ben.collect();
  // Opening a board is no change.
  expect(one.sent.length + other.sent.length).toBe(0);
  const deliver = async () => {
    for (let round = 0; one.sent.length + other.sent.length > 0; round++) {
      // An answer to an answer would never end.
      expect(round).toBeLessThan(2);
      await act(async () => {
        one.sent.splice(0).forEach((it) => Y.applyUpdate(other.doc, it));
        other.sent.splice(0).forEach((it) => Y.applyUpdate(one.doc, it));
      });
      await anna.settle();
      await ben.settle();
    }
    const byId = (all: BoardElement[]) =>
      all.sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(one.board.all())).toEqual(byId(other.board.all()));
  };
  return { one: one.board, other: other.board, anna, ben, deliver };
}

const colour = "#ffc9c9";

describe("two people on a board", () => {
  it("undo only their own steps", async () => {
    const { anna, ben, deliver } = await two([
      shape("a", "a0"),
      shape("b", "a1"),
    ]);
    await anna.step("a", { x: 50 });
    await deliver();
    await ben.step("b", { x: 70 });
    await deliver();
    expect(ben.element("a")!.x).toBe(50);
    await ben.press("z");
    await deliver();
    expect(anna.element("b")!.x).toBe(0);
    await ben.press("z");
    await deliver();
    // Nothing of his own is left.
    expect(anna.element("a")!.x).toBe(50);
    await anna.press("z");
    await deliver();
    expect(ben.element("a")!.x).toBe(0);
    await anna.press("z", { ctrlKey: true, shiftKey: true });
    await deliver();
    expect(ben.element("a")!.x).toBe(50);
  });

  it("undo a step after somebody else has changed the same element", async () => {
    const { anna, ben, deliver } = await two([shape("a", "a0")]);
    await anna.step("a", { backgroundColor: colour });
    await deliver();
    await ben.step("a", { opacity: 30, x: 9 });
    await deliver();
    await anna.press("z");
    await deliver();
    expect(ben.element("a")).toMatchObject({
      backgroundColor: "transparent",
      opacity: 30,
      x: 9,
    });
  });

  it("undo what they deleted, but not what somebody else did", async () => {
    const { one, anna, ben, deliver } = await two([
      shape("a", "a0", { future: [1] }),
    ]);
    await anna.step("a", { isDeleted: true });
    await deliver();
    expect(ben.element("a")).toBeUndefined();
    expect(one.size).toBe(0);
    await anna.press("z");
    await deliver();
    expect(ben.element("a")).toMatchObject({ x: 0, future: [1] });

    await anna.step("a", { x: 40 });
    await deliver();
    await ben.step("a", { isDeleted: true });
    await deliver();
    await anna.press("z");
    await deliver();
    expect(one.size).toBe(0);
  });

  it("change different fields of one element at the same time", async () => {
    const { one, anna, ben, deliver } = await two([shape("a", "a0")]);
    await anna.step("a", { x: 30 });
    await ben.step("a", { strokeColor: "#e03131" });
    await deliver();
    for (const { element } of [anna, ben]) {
      expect(element("a")).toMatchObject({ x: 30, strokeColor: "#e03131" });
    }
    // Only what was changed, and nothing that the editor filled in.
    expect(one.get("a")).toEqual(
      shape("a", "a0", { x: 30, strokeColor: "#e03131" }),
    );
  });

  it("see a repaired board, and nobody writes the repair", async () => {
    const { one, anna, ben, deliver } = await two([
      shape("a", "a1"),
      shape("b", "a1"),
      text("t", "a2", { containerId: "gone" }),
      arrow("r", "a3", { startBinding: bindingTo("b") }),
      arrow("s", "?", { startBinding: bindingTo("b") }),
    ]);
    const before = structuredClone(one.all());
    await anna.collect();
    await ben.collect();
    await deliver();
    expect(one.all()).toEqual(before);
    expect(anna.element("b")!.boundElements).toHaveLength(2);
    expect(anna.element("t")!.containerId).toBeNull();
    await anna.step("a", { x: 3 });
    await deliver();
    expect(one.get("t")!.containerId).toBe("gone");
    expect(one.get("b")!.index).toBe("a1");

    // A new order counts on the indexes that are shown, so those are written, too.
    const shown = anna.element("b")!.index;
    await anna.moveToFront("a");
    await deliver();
    expect(one.get("b")!.index).toBe(shown);
    const order = viewOf(one.all()).map(({ id }) => id);
    expect(order).toEqual(["b", "t", "r", "s", "a"]);
  });
});

describe("what one editor does not know", () => {
  it("stays away from it and is never taken for deleted", async () => {
    const hologram = { id: "h", type: "hologram", index: "a1", rays: [1] };
    const html = { generationData: { status: "done", html: "<script>" } };
    const frame = shape("i", "a3", { type: "iframe", customData: html });
    const { one, ben, deliver } = await two([
      shape("a", "a0", { future: { deep: [1] } }),
      hologram,
      arrow("r", "a2", { endBinding: { ...bindingTo("a"), mode: "orbit" } }),
      frame,
    ]);
    expect(ben.element("h")).toBeUndefined();
    expect(ben.element("i")).toBeUndefined();
    expect(ben.host.querySelector("iframe")).toBeNull();
    await ben.step("a", { x: 10 });
    await ben.step("r", { strokeWidth: 4 });
    await deliver();
    expect(one.get("a")).toMatchObject({ x: 10, future: { deep: [1] } });
    expect(one.get("h")).toEqual(hologram);
    expect(one.get("i")).toEqual(frame);
    expect(one.get("r")!.endBinding).toMatchObject({ mode: "orbit" });
  });

  it("is a line that is bound, which does not follow", async () => {
    const line = arrow("l", "a1", {
      type: "line",
      startBinding: bindingTo("a"),
    });
    const { one, anna, deliver } = await two([
      shape("a", "a0"),
      line,
      arrow("r", "a2", { startBinding: bindingTo("a") }),
    ]);
    expect(anna.element("a")!.boundElements).toEqual([
      { type: "arrow", id: "r" },
    ]);
    expect(anna.element("l")!.startBinding).toBeNull();
    await anna.step("a", { x: 200 });
    await anna.step("l", { strokeWidth: 4 });
    await deliver();
    expect(one.get("l")).toEqual({ ...line, strokeWidth: 4 });
  });
});

describe("an element in use", () => {
  it("is only replaced once it is let go", async () => {
    const { one, anna, ben, deliver } = await two([
      shape("a", "a0"),
      shape("b", "a1"),
      arrow("r", "a2", { startBinding: bindingTo("a") }),
      text("t", "a3", { containerId: "r" }),
    ]);
    await anna.set({
      selectedElementIds: { a: true },
      selectedElementsAreBeingDragged: true,
    });
    await ben.step("a", { strokeColor: "#e03131" });
    await ben.step("t", { opacity: 40 });
    await ben.step("b", { x: 5 });
    await deliver();
    expect(anna.element("b")!.x).toBe(5);
    expect(anna.element("a")!.strokeColor).toBe("#1e1e1e");
    // The label of an arrow that follows the shape.
    expect(anna.element("t")!.opacity).toBe(100);

    await anna.step("a", { x: 60 });
    await deliver();
    expect(one.get("a")).toMatchObject({ x: 60, strokeColor: "#e03131" });
    await anna.set({ selectedElementsAreBeingDragged: false });
    expect(anna.element("a")).toMatchObject({ x: 60, strokeColor: "#e03131" });
    expect(anna.element("t")!.opacity).toBe(40);

    // The change of Ben is not part of her step.
    await anna.press("z");
    await deliver();
    expect(one.get("a")).toMatchObject({ x: 0, strokeColor: "#e03131" });
  });

  it("goes away after it is let go when somebody has deleted it", async () => {
    const { one, anna, ben, deliver } = await two([shape("a", "a0")]);
    await anna.set({ editingTextElement: { id: "a" } });
    await ben.step("a", { isDeleted: true });
    await deliver();
    await anna.step("a", { x: 9 });
    await deliver();
    expect(one.size).toBe(0);
    expect(anna.element("a")).toBeDefined();
    await anna.set({ editingTextElement: null });
    expect(anna.element("a")).toBeUndefined();
  });

  it("is sent less often while it is a stroke that grows", async () => {
    const { one, anna } = await two([]);
    const points = (count: number) =>
      Array.from({ length: count }, (_, n) => [n, n]);
    const stroke = complete(
      shape("f", "a0", { type: "freedraw", points: points(100) }),
    );
    await anna.draw(stroke);
    await anna.set({ newElement: anna.element("f") });
    for (let length = 101; length <= 400; length++) {
      await anna.step("f", { points: points(length) });
    }
    expect(anna.edits.length).toBeLessThan(10);
    await anna.set({ newElement: null });
    await anna.collect();
    expect(one.get("f")!.points).toHaveLength(400);
  });
});

describe("the editor", () => {
  const person = (...elements: BoardElement[]) =>
    new Person(BoardDocument.create(elements).state());

  it("shows what is stored when a change is refused", async () => {
    const anna = person(shape("a", "a0", { link: "https://example.org" }));
    const editor = await open(anna);
    await editor.step("a", { link: "javascript:alert(1)", x: 3 });
    expect(editor.refused).toEqual(["link"]);
    expect(editor.element("a")).toMatchObject({ link: null, x: 3 });
    const points = Array.from({ length: 30_000 }, (_, n) => [n / 7, n / 3]);
    await editor.draw(shape("f", "a1", { type: "freedraw", points }));
    expect(editor.refused).toEqual(["link", "element_too_large"]);
    expect(editor.element("f")).toBeUndefined();
    expect(anna.board.size).toBe(1);
  });

  it("changes nothing on a board that is only read", async () => {
    const anna = person(shape("a", "a0"));
    const editor = await open(anna, { isWritable: false }, () => false);
    await editor.step("a", { x: 9 });
    expect(anna.sent).toEqual([]);
    expect(editor.element("a")!.x).toBe(0);
  });

  it("does not change the elements of the board", async () => {
    const anna = person(shape("a", "a0", { groupIds: ["g"] }));
    const editor = await open(anna);
    const element = editor.element("a")!;
    excalidraw.mutateElement(element as never, { x: 99 } as never, false);
    (element.groupIds as string[]).push("h");
    expect(anna.board.get("a")).toEqual(shape("a", "a0", { groupIds: ["g"] }));
  });

  it("follows only links that a board may hold", async () => {
    const opened: string[] = [];
    const anna = person(shape("a", "a0", { link: "/suche" }));
    const editor = await open(anna, { onOpenLink: (url) => opened.push(url) });
    await editor.set({
      selectedElementIds: { a: true },
      showHyperlinkPopup: "info",
    });
    const link = editor.host.querySelector<HTMLAnchorElement>(
      ".excalidraw-hyperlinkContainer-link",
    )!;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => void link.dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(opened).toEqual(["/suche"]);
  });

  it("neither shows nor changes a link that is not for this person", async () => {
    const link = "/workspaces/w/projekte/p";
    const notices: string[] = [];
    const guest = person(
      shape("a", "a0", { link }),
      shape("b", "a1", { link: "https://example.org" }),
    );
    const editor = await open(guest, {
      hidesLink: (it) => it.startsWith("/"),
      canSetLook: false,
      onNotice: (message) => notices.push(message),
    });
    const stored = () => guest.board.get("a")!.link;
    expect(editor.element("a")!.link).toBeNull();
    expect(editor.element("b")!.link).toBe("https://example.org");

    await editor.step("a", { x: 40 });
    expect(guest.board.get("a")).toMatchObject({ x: 40, link });
    await editor.step("a", { link: "https://example.org/x" });
    await editor.settle();
    expect(stored()).toBe(link);
    expect(editor.element("a")!.link).toBeNull();
    expect(notices).toHaveLength(1);
    await editor.step("a", { isDeleted: true });
    expect(guest.board.get("a")).toBeUndefined();
    // It comes back without the link, which the service would refuse. Then the element is like any other.
    await editor.press("z");
    expect(guest.board.get("a")).toMatchObject({ x: 40, link: null });
    await editor.step("a", { link: "https://example.org/x" });
    expect(stored()).toBe("https://example.org/x");
    // Nor can somebody put one there who would not see it.
    await editor.step("b", { link: "/suche" });
    await editor.settle();
    expect(editor.element("b")!.link).toBeNull();
    expect(guest.board.get("b")!.link).toBeNull();

    // The background is for others to change.
    const look = { background: "#ffffff", gridSize: null, gridEnabled: false };
    await act(async () => editor.editor.showLook(look));
    await editor.set({ gridModeEnabled: true });
    expect(editor.api.getAppState().gridModeEnabled).toBe(false);
  });

  it("leaves out help, export, library and files of its own", async () => {
    const editor = await open(person(shape("a", "a0")));
    const dialog = () => editor.api.getAppState().openDialog;
    await editor.press("?", {});
    expect(dialog()).toBeNull();
    await editor.set({ openDialog: { name: "ttd", tab: "mermaid" } });
    expect(dialog()).toBeNull();
    await editor.set({ openSidebar: { name: "default", tab: "library" } });
    expect(editor.api.getAppState().openSidebar).toBeNull();
    expect((await editor.press("s")).defaultPrevented).toBe(true);
    const labels = editor.host.textContent + editor.host.innerHTML;
    expect(labels).toContain("Rechteck");
    expect(labels).not.toMatch(/Discord|GitHub|https?:\/\/(?!www\.w3\.org)/);
  });

  it("does not open a dropped drawing", async () => {
    const notices: string[] = [];
    const editor = await open(person(shape("a", "a0")), {
      images: { resolve: async () => null, store: async () => FILE },
      onNotice: (message) => notices.push(message),
    });
    const target = editor.host.querySelector(".excalidraw")!;
    const event = new Event("drop", { bubbles: true, cancelable: true });
    const files = [new File(["{}"], "x.excalidraw")];
    Object.assign(event, { dataTransfer: { files } });
    await act(async () => void target.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(notices[0]).toContain("nur Bilder");
    expect(editor.element("a")).toBeDefined();
  });

  it("tells and shows the background and the grid", async () => {
    const editor = await open(person());
    const changes: object[] = [];
    editor.editor.onLook((change) => changes.push(change));
    const look = { background: "#fff9db", gridSize: null, gridEnabled: false };
    await act(async () => editor.editor.showLook(look));
    const state = editor.api.getAppState();
    expect(state.viewBackgroundColor).toBe("#fff9db");
    expect(changes).toEqual([]);
    await editor.set({ gridModeEnabled: true });
    await editor.set({ viewBackgroundColor: "#ffffff" });
    await editor.set({ viewBackgroundColor: "url(x)" });
    expect(changes).toEqual([{ gridEnabled: true }, { background: "#ffffff" }]);
  });

  it("shows where others are, an agent at what it has changed", async () => {
    const editor = await open(person(shape("a", "a0", { x: 10, y: 20 })));
    await act(async () =>
      editor.editor.showFigures([
        {
          key: "1",
          kind: "account",
          name: "Ben",
          color: "green",
          pointer: { x: 1, y: 2 },
          selection: [],
        },
        {
          key: "agent",
          kind: "agent",
          name: "Agent",
          color: "blue",
          pointer: null,
          selection: ["a"],
        },
      ]),
    );
    const [ben, agent] = [...editor.api.getAppState().collaborators.values()];
    expect(ben).toMatchObject({ username: "Ben", pointer: { x: 1, y: 2 } });
    expect(agent).toMatchObject({
      pointer: { x: 170, y: 100 },
      selectedElementIds: { a: true },
    });
    const moves: unknown[] = [];
    editor.editor.onMove((...move) => moves.push(move));
    await editor.set({ selectedElementIds: { a: true } });
    expect(moves).toEqual([[null, ["a"]]]);
  });
});

describe("an image", () => {
  const image = (id: string, set: Fields) =>
    shape(id, "a0", { type: "image", scale: [1, 1], crop: null, ...set });

  it("is a file of the storage, without bytes on the board", async () => {
    const anna = new Person(
      BoardDocument.create([
        image("i", { customData: { file: FILE, note: 1 } }),
      ]).state(),
    );
    const editor = await open(anna);
    expect(editor.element("i")!.fileId).toBe(FILE);
    expect(editor.api.getFiles()[FILE]!.dataURL).toBe(`/files/${FILE}`);

    // One that is still being uploaded is not there for others.
    await editor.draw(
      image("n", { fileId: null, status: "pending", index: "a1" }),
    );
    expect(anna.board.size).toBe(1);
    await editor.step("n", { fileId: OTHER_FILE });
    const stored = anna.board.get("n")!;
    expect(stored.customData).toEqual({ file: OTHER_FILE });
    expect(stored).not.toHaveProperty("fileId");
    expect(stored).not.toHaveProperty("status");

    // That it could not be loaded here says nothing about the board.
    const { length } = anna.sent;
    await editor.step("i", { status: "error" });
    expect(anna.sent).toHaveLength(length);
  });

  it("gets a file of this board when it is pasted from another one", async () => {
    const stored: File[] = [];
    const notices: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toMatch(/^(data:image\/png|\/files\/)/);
      return new Response(new Blob(["x"], { type: "image/png" }));
    });
    const editor = await open(new Person(BoardDocument.create().state()), {
      images: {
        resolve: async (id) => `/files/${id}`,
        store: async (file) => {
          stored.push(file);
          return FILE;
        },
      },
      onNotice: (message) => notices.push(message),
    });
    const elements = [
      image("p", { fileId: OTHER_FILE, customData: { file: OTHER_FILE } }),
      image("q", { fileId: "bytes" }),
      image("r", { fileId: "foreign" }),
      shape("s", "a4"),
    ];
    const files = {
      bytes: { id: "bytes", dataURL: "data:image/png;base64,eA==" },
      foreign: { id: "foreign", dataURL: "https://example.org/x.png" },
    };
    const pasted = { elements, files };
    const problem = await adapter.storePasted(pasted as never, {
      images: {
        resolve: async (id) => `/files/${id}`,
        store: async (file) => {
          stored.push(file);
          return FILE;
        },
      },
      editor: editor.editor,
    });
    expect(problem).toContain("nicht einfügen");
    expect(stored).toHaveLength(2);
    expect(pasted.elements.map(({ id, fileId }) => [id, fileId])).toEqual([
      ["p", FILE],
      ["q", FILE],
      ["s", undefined],
    ]);
    expect(Object.keys(pasted.files)).toContain(FILE);
  });
});
