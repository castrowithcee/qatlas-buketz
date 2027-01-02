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
import type { SearchPeople } from "./mention-field";
import { MentionMenu } from "./mention-menu";
import { ReferenceMenu } from "./reference-menu";
import { block, closeEditors, openEditor, p, text } from "./test-editor";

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

const anna = { id: "0b8f4c1e-6d0a-4a55-9b1c-2f6f3f0f8a01", name: "Anna" };
const ben = { id: "0b8f4c1e-6d0a-4a55-9b1c-2f6f3f0f8a02", name: "Ben" };

function open(search: SearchPeople, content: object[] = [p()]) {
  const opened = openEditor(content);
  opened.view.focus();
  render(
    <>
      <ReferenceMenu editor={opened.editor} find={async () => []} />
      <MentionMenu editor={opened.editor} search={search} style="object" />
    </>,
  );
  return opened;
}
const wait = () => act(() => vi.advanceTimersByTimeAsync(500));

describe("MentionMenu", () => {
  it("offers people behind @ and inserts the chosen one with the keyboard", async () => {
    const search = vi.fn(async () => [anna, ben]);
    const editor = open(search);
    act(() => editor.type("Hallo @b"));
    await wait();
    expect(search).toHaveBeenCalledWith("b", []);
    const options = screen.getAllByRole("option");
    expect(options.map((it) => it.textContent)).toEqual(["AAnna", "BBen"]);
    for (const key of ["ArrowDown", "Enter"]) {
      act(() => void fireEvent.keyDown(editor.view.dom, { key }));
    }
    expect(editor.outline()).toBe(
      `p("Hallo " mention[account=${ben.id}]() " ")`,
    );
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  // An input event may come in front of the effects that React puts off.
  it.each(["Tab", "Enter"])(
    "takes %s as soon as somebody is on the screen",
    async (key) => {
      const editor = open(async () => [anna]);
      act(() => editor.type("@a"));
      let pressed: KeyboardEvent | undefined;
      const observer = new MutationObserver(() => {
        if (!screen.queryByRole("option") || pressed) return;
        pressed = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        });
        editor.view.dom.dispatchEvent(pressed);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
      await vi.advanceTimersByTimeAsync(500);
      vi.useRealTimers();
      await vi.waitFor(() => expect(pressed).toBeTruthy());
      vi.unstubAllGlobals();
      observer.disconnect();
      expect(pressed!.defaultPrevented).toBe(true);
      expect(editor.outline()).toBe(`p(mention[account=${anna.id}]() " ")`);
    },
  );

  it("takes a tap, and says when there is nobody", async () => {
    const editor = open(async (name) => (name === "x" ? [] : [anna]));
    act(() => editor.type("@x"));
    await wait();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByText("Niemand gefunden.")).toBeTruthy();
    act(() => editor.type(" @a"));
    await wait();
    act(() => screen.getByRole("option").click());
    expect(editor.outline()).toBe(`p("@x " mention[account=${anna.id}]() " ")`);
  });

  it("stays away in code, in a title without objects and behind [[", async () => {
    const search = vi.fn(async () => [anna]);
    const editor = open(search, [
      { ...p(), content: [text("x", "code")] },
      block("codeBlock", "c", {}, "y"),
      block(
        "details",
        "d",
        {},
        block("detailsSummary", null, {}, "z"),
        block("detailsContent", null, {}, p("w")),
      ),
    ]);
    for (const place of ["x", "y", "z"]) {
      act(() => {
        editor.editor.commands.setTextSelection(editor.placeOf(place) + 1);
        editor.type(" @a");
      });
      await wait();
    }
    act(() => {
      editor.editor.commands.setTextSelection(editor.placeOf("w") + 1);
      editor.type("[[Bau @a");
    });
    await wait();
    expect(search).not.toHaveBeenCalled();
  });
});
