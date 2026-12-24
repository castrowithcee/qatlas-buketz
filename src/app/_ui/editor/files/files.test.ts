// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createTypes, FRAGMENT } from "@/lib/pages/collab/state";
import { block, closeEditors, openEditor, p } from "../test-editor";
import { droppedFiles, pastedFiles } from "./incoming";
import { blockMenu } from "../block-menu";
import { applyChange } from "../change";
import { asLine, setImage } from "./image";
import { addFiles } from "./plugin";
import { FileStates, type LoadFileStates } from "./states";

class FakeRequest {
  static sent: FakeRequest[] = [];
  upload = {};
  onloadend?: () => void;
  status = 0;
  responseText = "";
  url = "";
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  send() {
    FakeRequest.sent.push(this);
  }
  abort() {}
  answer(id: string, contentType: string) {
    this.status = 201;
    this.responseText = JSON.stringify({
      id,
      name: id,
      contentType,
      scanStatus: "clean",
    });
    this.onloadend!();
  }
}

let round = 0;
beforeEach(() => {
  FakeRequest.sent = [];
  vi.stubGlobal("XMLHttpRequest", FakeRequest);
});
afterEach(() => {
  closeEditors();
  vi.unstubAllGlobals();
});

const open = (...content: object[]) =>
  openEditor(content, undefined, undefined, {
    accountId: "a",
    // Uploads live outside the editor, by page.
    pageId: `page${++round}`,
    place: { kind: "teamspace", id: "t" },
    maxBytes: 10,
  });
const file = (name: string, type = "", size = 1) =>
  new File(["x".repeat(size)], name, { type });
const widgets = (editor: ReturnType<typeof open>) =>
  [...editor.view.dom.querySelectorAll('[role="group"]')].map(
    (it) => it.textContent,
  );

describe("attaching files", () => {
  it("makes blocks by the type the server found, in the order of the choice", () => {
    const editor = open(p("Eins"), p("Zwei"));
    addFiles(
      editor.view,
      [file("a.pdf", "application/pdf"), file("big", "", 11), file("b.png")],
      editor.placeOf("Eins"),
    );
    expect(FakeRequest.sent).toHaveLength(2);
    expect(widgets(editor)).toHaveLength(3);
    expect(widgets(editor)[1]).toContain("Die Datei ist zu groß.");
    expect(editor.outline()).toBe('p("Eins") p("Zwei")');

    // The second choice ends first.
    FakeRequest.sent[1]!.answer("f2", "application/octet-stream");
    FakeRequest.sent[0]!.answer("f1", "image/png");
    expect(editor.outline()).toBe(
      'p("Eins") image[file=f1]() file[file=f2]() p("Zwei")',
    );
    expect(widgets(editor)).toHaveLength(1);
    editor.undo();
    expect(editor.outline()).toBe('p("Eins") file[file=f2]() p("Zwei")');
  });

  it("takes the place of an empty paragraph, but keeps one to write on", () => {
    const editor = open(p());
    addFiles(editor.view, [file("a")], 1);
    FakeRequest.sent[0]!.answer("f1", "image/gif");
    expect(editor.outline()).toBe("image[file=f1]() p()");
  });

  it("leaves nothing after cancelling or losing the connection", () => {
    const editor = open(p("Text"));
    addFiles(editor.view, [file("a"), file("b")], 1);
    const [first, second] = FakeRequest.sent;
    second!.onloadend!();
    expect(widgets(editor)[1]).toContain("Die Verbindung wurde unterbrochen.");
    editor.view.dom
      .querySelector<HTMLButtonElement>('[aria-label="Abbrechen: „a“"]')!
      .click();
    first!.answer("f1", "image/png");
    expect(widgets(editor)).toHaveLength(1);
    expect(editor.outline()).toBe('p("Text")');
  });

  it("moves the place with the changes of others", () => {
    const editor = open(p("Eins"), p("Zwei"));
    addFiles(editor.view, [file("a")], editor.placeOf("Eins"));
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(editor.doc));
    other
      .getXmlFragment(FRAGMENT)
      .insert(0, createTypes([block("paragraph", "neu", {}, "Neu")]));
    Y.applyUpdate(editor.doc, Y.encodeStateAsUpdate(other));
    FakeRequest.sent[0]!.answer("f1", "image/png");
    expect(editor.outline()).toBe(
      'p("Neu") p("Eins") image[file=f1]() p("Zwei")',
    );
  });

  it("takes the gap when others delete the place", () => {
    const editor = open(p("Eins"), p("Zwei"), p("Drei"));
    addFiles(editor.view, [file("a")], editor.placeOf("Zwei"));
    editor.doc.transact(
      () => editor.doc.getXmlFragment(FRAGMENT).delete(1, 1),
      "other",
    );
    FakeRequest.sent[0]!.answer("f1", "image/png");
    expect(editor.outline()).toContain("image[file=f1]()");
    expect(editor.outline()).not.toContain("Zwei");
  });

  it("offers no way in a description", () => {
    const editor = openEditor([p()], undefined, 100);
    expect(addFiles(editor.view, [file("a")], 1)).toBe(false);
    expect(editor.view.state.schema.nodes.file).toBeUndefined();
    expect(editor.paste({ files: [file("a.png")] })).toBe(true);
    expect(FakeRequest.sent).toHaveLength(0);
    expect(editor.outline()).toBe("p()");
  });

  it("pastes files, but the text beside a picture of it", () => {
    const data = (files: File[], values: Record<string, string> = {}) =>
      ({
        files,
        getData: (type: string) => values[type] ?? "",
      }) as unknown as DataTransfer;
    const files = [file("a.png")];
    expect(pastedFiles(data(files))).toEqual(files);
    expect(pastedFiles(data(files, { "text/plain": "a.png" }))).toEqual(files);
    expect(pastedFiles(data(files, { "text/plain": "Wort" }))).toBeNull();
    expect(pastedFiles(data(files, { "text/html": "<p>Wort</p>" }))).toBeNull();
    const image = { "text/html": '<img src="https://a.de/x.png">' };
    expect(pastedFiles(data(files, image))).toEqual(files);
    expect(droppedFiles(data(files, image))).toBeNull();
  });
});

describe("what an image says", () => {
  const file = "0f8b1c2e-5a53-4d0a-9d0e-0d6f0c9b8a11";
  const image = () => block("image", "bild", { file });

  it("is offered in the menu and changed in one step", () => {
    const editor = openEditor([image(), p("Text")]);
    editor.editor.commands.setNodeSelection(0);
    const entries = blockMenu(editor.view.state)!.entries;
    expect(entries.find((it) => it.id === "image")).toMatchObject({
      disabled: false,
    });
    const id = editor.view.state.doc.firstChild!.attrs.id as string;
    applyChange(
      editor.view,
      setImage(id, {
        alt: asLine("Ein\tPlan "),
        caption: asLine(" "),
        width: 50,
        align: "center",
      }),
    );
    expect(editor.view.state.doc.firstChild!.attrs).toMatchObject({
      alt: "Ein Plan",
      caption: null,
      width: 50,
      align: "center",
    });
    editor.undo();
    expect(editor.view.state.doc.firstChild!.attrs).toMatchObject({
      alt: null,
      width: null,
      align: null,
    });
  });

  it("shows the scan state and follows it", async () => {
    vi.useFakeTimers();
    const load = vi
      .fn<LoadFileStates>()
      .mockResolvedValue([{ id: file, state: "pending" }]);
    const states = new FileStates(load);
    let name = "";
    const editor = openEditor(
      [image()],
      async (targets) =>
        name ? targets.map((it) => ({ ...it, title: name })) : [],
      undefined,
      {
        accountId: "a",
        pageId: "scan",
        place: { kind: "teamspace", id: "t" },
        maxBytes: 10,
        states,
      },
    );
    const text = () => editor.view.dom.textContent;
    await vi.advanceTimersByTimeAsync(200);
    // Hidden from this reader: neither the name nor the state is shown.
    expect(text()).toContain("Keine Berechtigung");
    expect(text()).not.toContain("Viren");

    name = "plan.png";
    void states.refresh();
    await vi.advanceTimersByTimeAsync(200);
    expect(text()).toContain("Wird auf Viren geprüft.");
    load.mockResolvedValue([]);
    void states.refresh();
    await vi.advanceTimersByTimeAsync(200);
    expect(text()).not.toContain("Viren");
    expect(editor.view.dom.querySelector("img")).not.toBeNull();
    vi.useRealTimers();
  });
});
