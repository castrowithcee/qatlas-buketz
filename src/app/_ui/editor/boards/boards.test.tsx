// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { TargetHit } from "@/lib/links/targets";
import { createTypes, FRAGMENT, readState } from "@/lib/pages/collab/state";
import { NODES } from "@/lib/pages/format/schema";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { RESTRICTED_NOTE } from "../../link-targets";
import { createPageEditor } from "../create-editor";
import { block, closeEditors, openEditor, p } from "../test-editor";
import { PageTitles, type LoadTitles } from "../titles";
import { openBoardPicker } from "./open";
import { BoardSheet, type BoardSource } from "./sheet";
import { ShownBoards } from "./shown";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  closeEditors();
  vi.useRealTimers();
});

const wait = () => act(() => vi.advanceTimersByTimeAsync(500));
const board = (id: string) => block("board", "a", { board: id });

describe("a board on a page", () => {
  type Answer = Awaited<ReturnType<LoadTitles>>[number];
  const seen = (state: string): Answer => ({
    kind: "board",
    id: "b1",
    title: "Ablauf",
    place: "Relaunch",
    href: "/boards/b1",
    picture: `/api/v1/boards/b1/svg?v=${state}`,
  });

  it("shows its picture and follows it, but loads it only when it is another one", async () => {
    let answer: Answer[] = [seen("1-1")];
    const load = vi.fn(async () => answer);
    const shownBoards = new ShownBoards();
    const { view } = openEditor(
      [board("b1"), p()],
      load,
      undefined,
      undefined,
      undefined,
      { shownBoards },
    );
    await wait();
    const image = () => view.dom.querySelector("img[data-part=preview]");
    const first = image()!;
    expect(first.getAttribute("src")).toBe(answer[0]!.picture);
    expect(first.getAttribute("loading")).toBe("lazy");
    expect(shownBoards.has("B1")).toBe(true);
    expect(shownBoards.has("b2")).toBe(false);

    shownBoards.changed();
    // What is there stays until the answer comes.
    expect(image()).toBe(first);
    await wait();
    expect(load).toHaveBeenCalledTimes(2);
    expect(image()).toBe(first);

    const link = view.dom.querySelector<HTMLElement>("a[data-part=open]")!;
    link.focus();
    answer = [{ ...seen("2-1"), title: "Ablauf 2" }];
    shownBoards.changed();
    await wait();
    expect(image()).toBe(first);
    expect(first.getAttribute("src")).toBe(answer[0]!.picture);
    expect(document.activeElement).toBe(link);
    expect(link.getAttribute("aria-label")).toBe("Öffnen: Ablauf 2");
    expect(link.parentElement!.textContent).toContain("Ablauf 2");

    // The right to see it is gone, or it lies in the trash.
    answer = [];
    shownBoards.changed();
    await wait();
    const card = view.dom.querySelector("[data-block=board]")!;
    expect(card.textContent).toBe("Board: Keine Berechtigung");
    expect(card.querySelector("a, img")).toBeNull();
  });

  it("lets the keys of its link alone", async () => {
    const { view, page } = openEditor([board("b1"), p()], async () => [
      seen("1-1"),
    ]);
    await wait();
    const link = view.dom.querySelector("a[data-part=open]")!;
    const before = page();
    const isFree = fireEvent.keyDown(link, { key: "Enter" });
    expect(isFree).toBe(true);
    expect(page()).toEqual(before);
  });

  it("stays as it is in an editor that does not know it", () => {
    const spec = NODES.get("board")!;
    NODES.delete("board");
    try {
      const doc = new Y.Doc();
      const content = [p("Davor"), board("b1"), p("Danach")];
      doc.getXmlFragment(FRAGMENT).insert(0, createTypes(content));
      const onUnknown = vi.fn();
      const element = document.body.appendChild(document.createElement("div"));
      const editor = createPageEditor({
        element,
        document: doc,
        titles: new PageTitles(async () => []),
        onRefused: vi.fn(),
        onUnknown,
        onChange: () => {},
      });
      editor.view.dispatch(editor.state.tr.insertText("Neu: ", 1));
      const { page } = readState(doc, FORMAT_VERSION);
      expect(page.content![0]).toMatchObject({
        content: [{ type: "text", text: "Neu: Davor" }],
      });
      expect(page.content!.slice(1)).toEqual(content.slice(1));
      expect(onUnknown).not.toHaveBeenCalled();
      editor.destroy();
    } finally {
      NODES.set("board", spec);
    }
  });
});

describe("BoardSheet", () => {
  const hit = (title: string, restricted = false): TargetHit => ({
    kind: "board",
    id: `id-${title}`,
    title,
    shortId: null,
    symbol: null,
    place: "Relaunch",
    restricted,
  });

  function open(source: Partial<BoardSource>, content = [p()], cursor = 1) {
    HTMLDialogElement.prototype.showModal ??= function (
      this: HTMLDialogElement,
    ) {
      this.open = true;
    };
    const all: BoardSource = {
      find: async () => [],
      create: async () => ({ status: "created", id: "new" }),
      ...source,
    };
    const opened = openEditor(content);
    opened.editor.commands.setTextSelection(cursor);
    render(<BoardSheet editor={opened.editor} source={all} />);
    act(() => void opened.apply(openBoardPicker));
    return opened;
  }

  it("offers what is there and puts the chosen one into the page", async () => {
    const find = vi.fn(async (text: string) =>
      text ? [hit("Plan", true)] : [hit("Ablauf"), hit("Plan", true)],
    );
    const editor = open({ find });
    await wait();
    expect(find).toHaveBeenCalledWith("");
    expect(screen.getByRole("button", { name: /Ablauf/ })).toBeTruthy();
    expect(screen.getByText(RESTRICTED_NOTE)).toBeTruthy();

    const field = screen.getByRole("searchbox", { name: "Board suchen" });
    fireEvent.change(field, { target: { value: "pla" } });
    // Not one of those that were found for another text.
    fireEvent.keyDown(field, { key: "Enter" });
    expect(editor.outline()).toBe("p()");
    await wait();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(editor.outline()).toBe("board[board=id-Plan]() p()");
    // Writing goes on behind it.
    editor.type("x");
    expect(editor.outline()).toBe('board[board=id-Plan]() p("x")');
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("goes on writing behind the board, also in the middle of a page", async () => {
    const editor = open(
      { find: async () => [hit("Ablauf")] },
      [p("Davor"), p(), p("Danach")],
      8,
    );
    await wait();
    fireEvent.click(screen.getByRole("button", { name: /Ablauf/ }));
    editor.type("x");
    expect(editor.outline()).toBe(
      'p("Davor") board[board=id-Ablauf]() p("xDanach")',
    );
  });

  it("makes a new one with the name that was typed", async () => {
    const create = vi
      .fn<BoardSource["create"]>()
      .mockResolvedValueOnce({ status: "refused", message: "Geht nicht." })
      .mockResolvedValue({ status: "created", id: "new" });
    const editor = open({ create });
    await wait();
    expect(screen.getByRole("status").textContent).toBe("Noch keine Boards.");
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: " Skizze " },
    });
    await wait();
    const button = screen.getByRole("button", {
      name: "Neues Board „Skizze“ anlegen",
    });
    fireEvent.click(button);
    await wait();
    expect(screen.getByText("Geht nicht.")).toBeTruthy();
    expect(editor.outline()).toBe("p()");
    fireEvent.click(button);
    await wait();
    expect(create).toHaveBeenLastCalledWith("Skizze");
    expect(editor.outline()).toBe("board[board=new]() p()");
  });

  it("says that the boards could not be loaded", async () => {
    open({ find: async () => null });
    await wait();
    expect(screen.getByRole("status").textContent).toContain(
      "konnten nicht geladen werden",
    );
  });
});
