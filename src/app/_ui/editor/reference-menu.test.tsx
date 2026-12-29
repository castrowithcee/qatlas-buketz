// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { EditorView } from "@tiptap/pm/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TargetHit } from "@/lib/links/targets";
import { RESTRICTED_NOTE } from "../link-targets";
import { startReference, type FindTargets } from "./reference";
import { ReferenceMenu } from "./reference-menu";
import { block, closeEditors, openEditor, p, text } from "./test-editor";
import type { LoadTitles } from "./titles";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(EditorView.prototype, "coordsAtPos").mockReturnValue({
    left: 0,
    right: 0,
    top: 0,
    bottom: 20,
  });
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  closeEditors();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const hit = (title: string, more: Partial<TargetHit> = {}): TargetHit => ({
  kind: "task",
  id: `id-${title}`,
  title,
  shortId: "WEB-1",
  symbol: null,
  place: "Offen",
  restricted: false,
  ...more,
});

function open(
  find: FindTargets,
  content: object[] = [p()],
  loadTitles?: LoadTitles,
) {
  const opened = openEditor(content, loadTitles);
  opened.view.focus();
  render(<ReferenceMenu editor={opened.editor} find={find} />);
  return opened;
}
const wait = () => act(() => vi.advanceTimersByTimeAsync(500));
const key = (editor: ReturnType<typeof open>, name: string) =>
  act(() => void fireEvent.keyDown(editor.view.dom, { key: name }));

describe("ReferenceMenu", () => {
  it("finds what is typed behind [[ and inserts the chosen one", async () => {
    const find = vi.fn(async () => [
      hit("Eins"),
      hit("Zwei", { kind: "page", restricted: true }),
    ]);
    const editor = open(find);
    act(() => editor.type("[[ei"));
    await wait();
    expect(find).toHaveBeenCalledWith("ei");
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[1]!.textContent).toContain(RESTRICTED_NOTE);
    expect(editor.view.dom.getAttribute("aria-activedescendant")).toBe(
      options[0]!.id,
    );
    key(editor, "ArrowDown");
    key(editor, "Enter");
    expect(editor.outline()).toBe("p(reference[kind=page,target=id-Zwei]())");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("keeps the typed text on Escape", async () => {
    const editor = open(async () => [hit("Eins")]);
    act(() => editor.type("[[ei"));
    await wait();
    key(editor, "Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(editor.outline()).toBe('p("[[ei")');
  });

  it("does nothing in code", async () => {
    const find = vi.fn(async () => []);
    const inline = open(find, [
      { ...p(), content: [text("x", "code")] },
      block("codeBlock", "c", {}, "y"),
    ]);
    act(() => {
      inline.editor.commands.setTextSelection(2);
      inline.type("[[a");
      inline.editor.commands.setTextSelection(inline.placeOf("y"));
      inline.type("[[a");
    });
    await wait();
    expect(find).not.toHaveBeenCalled();
    expect(inline.apply(startReference)).toBe(false);
  });

  it("drops the answer to an earlier text", async () => {
    let first!: (hits: TargetHit[]) => void;
    const find = vi.fn((query: string) =>
      query === "a"
        ? new Promise<TargetHit[]>((resolve) => (first = resolve))
        : Promise.resolve([hit("Neu")]),
    );
    const editor = open(find);
    act(() => editor.type("[[a"));
    await wait();
    act(() => editor.type("b"));
    await wait();
    await act(async () => first([hit("Alt")]));
    expect(screen.getByRole("option").textContent).toContain("Neu");
  });

  it("says that the search failed", async () => {
    const editor = open(async () => {
      throw new Error("offline");
    });
    act(() => editor.type("[[a"));
    await wait();
    expect(screen.getByRole("status").textContent).toContain("fehlgeschlagen");
  });
});

it("shows on a chip the title and status, or why there is none", async () => {
  const at = (target: string) => ({
    type: "reference",
    attrs: { kind: "task", target },
  });
  const editor = openEditor(
    [{ ...p(), content: [at("seen"), at("gone"), at("hidden")] }],
    async () => [
      { kind: "task", id: "seen", title: "Bauen", status: "Offen" },
      { kind: "task", id: "gone", title: null },
    ],
  );
  await wait();
  const chips = [...editor.element.querySelectorAll("[data-kind=task]")];
  expect(chips.map((it) => it.textContent)).toEqual([
    "Bauen Offen",
    "Gelöscht",
    "Keine Berechtigung",
  ]);
});
