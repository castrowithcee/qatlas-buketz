// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkEntries } from "./links/actions";
import { linkTargetAt } from "./links/convert";
import { block, closeEditors, openEditor, p, text } from "./test-editor";
import type { LoadTitles } from "./titles";

const href = "/workspaces/w/projekte/p/aufgaben/t";
const load = vi.fn<LoadTitles>(async (targets) =>
  targets.flatMap(({ kind, id }) =>
    kind === "short_id" && id === "WEB-12"
      ? [{ kind, id, title: "Bauen", href, statusColor: "blue" }]
      : [],
  ),
);
const settle = () => vi.advanceTimersByTimeAsync(1_000);
const linksOf = ({ view }: ReturnType<typeof openEditor>) =>
  [...view.dom.querySelectorAll('a[data-kind="task"]')].map(
    (it) => it.textContent,
  );

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  closeEditors();
  vi.useRealTimers();
  vi.restoreAllMocks();
  load.mockClear();
});

describe("a short id in the editor", () => {
  it("is shown as a link, and the page keeps its text", async () => {
    const editor = openEditor(
      [
        p("Siehe WEB-12 und WEB-13."),
        block("paragraph", "b", {}, text("WEB-12", "code")),
        block("codeBlock", "c", {}, "WEB-12"),
      ],
      load,
    );
    const before = JSON.stringify(editor.page());
    await settle();
    expect(linksOf(editor)).toEqual(["WEB-12"]);
    const link = editor.view.dom.querySelector("a")!;
    expect(link.getAttribute("href")).toBe(href);
    expect(link.dataset.tip).toBe("Bauen");
    expect(link.getAttribute("data-status")).toBe("blue");
    expect(JSON.stringify(editor.page())).toBe(before);
    // Both at once, and nobody is told which of them does not exist.
    expect(load.mock.calls).toEqual([
      [
        [
          { kind: "short_id", id: "WEB-12" },
          { kind: "short_id", id: "WEB-13" },
        ],
      ],
    ]);
    // What is copied is the text.
    editor.select("Siehe", "WEB-13");
    expect(editor.copy().html).not.toContain("<a");
    editor.undo();
    expect(JSON.stringify(editor.page())).toBe(before);
  });

  it("follows what is written without moving the cursor", async () => {
    const editor = openEditor([p("Zu ")], load);
    await settle();
    expect(load).not.toHaveBeenCalled();
    editor.select("Zu ", "Zu ");
    editor.editor.commands.setTextSelection(editor.placeOf("Zu ") + 3);
    editor.type("WEB-12");
    const { head } = editor.view.state.selection;
    await settle();
    expect(linksOf(editor)).toEqual(["WEB-12"]);
    expect(editor.view.state.selection.head).toBe(head);
    editor.type("3");
    expect(linksOf(editor)).toEqual([]);
    await settle();
    expect(linksOf(editor)).toEqual([]);
    expect(editor.outline()).toBe('p("Zu WEB-123")');
  });

  it("stays as it is while something is composed", async () => {
    const editor = openEditor([p("WEB-12 "), p("Hier")], load);
    await settle();
    const { view } = editor;
    const link = view.dom.querySelector("a");
    const composing = vi.spyOn(view, "composing", "get").mockReturnValue(true);
    view.dispatch(
      view.state.tr.insertText(" WEB-12", editor.placeOf("Hier") + 4),
    );
    await settle();
    expect(linksOf(editor)).toEqual(["WEB-12"]);
    expect(view.dom.querySelector("a")).toBe(link);
    composing.mockReturnValue(false);
    view.dom.dispatchEvent(new Event("compositionend"));
    await settle();
    expect(linksOf(editor)).toEqual(["WEB-12", "WEB-12"]);
  });

  it("opens like a reference: with Strg, or from the menu at the cursor", async () => {
    const editor = openEditor([p("Siehe WEB-12 hier")], load);
    await settle();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const link = editor.view.dom.querySelector("a")!;
    const click = (init: MouseEventInit = {}) => {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      link.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(click()).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(click({ ctrlKey: true })).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      link.href,
      "_blank",
      "noopener,noreferrer",
    );
    editor.editor.setEditable(false);
    expect(click()).toBe(false);
    editor.editor.setEditable(true);

    editor.select("EB-12");
    const found = linkTargetAt(editor.view.state)!;
    expect(found).toMatchObject({ form: "shortId", href });
    const [entry, ...others] = linkEntries(editor.view.state, found);
    expect(entry!.label).toBe("Öffnen");
    expect(others).toEqual([]);
    editor.select("hier");
    expect(linkTargetAt(editor.view.state)).toBeNull();
  });

  it("is text again when it comes from a page that shows it as a link", async () => {
    const editor = openEditor([p("")], load);
    editor.editor.commands.setTextSelection(1);
    editor.paste({
      html: `<p>Zu <a href="${href}" title="Bauen" data-kind="task">WEB-12</a></p>`,
    });
    expect(editor.outline()).toContain('"Zu WEB-12"');
    expect(editor.outline()).not.toContain("~link");
  });
});
