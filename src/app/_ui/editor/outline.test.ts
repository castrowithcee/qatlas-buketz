// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { pageToEmbeddedHtml } from "@/lib/pages/format/html";
import { headingsOf, putCursor } from "./outline";
import { block, closeEditors, openEditor, p } from "./test-editor";

afterEach(closeEditors);

const content = [
  block("heading", "a", { level: 3 }, "Gleich"),
  block("heading", "b", { level: 1 }),
  block(
    "details",
    "c",
    {},
    block("detailsSummary", null, {}, "Mehr"),
    block(
      "detailsContent",
      null,
      {},
      block("heading", "d", { level: 4 }, "Gleich"),
      p("Inhalt"),
    ),
  ),
  block("heading", "e", { level: 2 }, "Zu ", {
    type: "reference",
    attrs: { kind: "page", target: "ziel" },
  }),
];

describe("the headings of the text being written", () => {
  it("are those of the HTML, with the same addresses", async () => {
    const { editor } = openEditor(content, async (targets) =>
      targets.map((it) => ({ ...it, title: "Ziel" })),
    );
    expect(headingsOf(editor).isLoading).toBe(true);
    await vi.waitFor(() => expect(headingsOf(editor).isLoading).toBe(false));
    const { headings } = headingsOf(editor);
    expect(headings.map(({ text }) => text)).toEqual([
      "Gleich",
      "Gleich",
      "Zu Ziel",
    ]);
    const html = pageToEmbeddedHtml(
      { type: "doc", content },
      { titles: () => "Ziel" },
    );
    expect(headings).toEqual(html.headings);
    for (const { id } of headings) {
      expect(editor.view.dom.querySelector(`#${id}`)).not.toBeNull();
    }
  });

  it("takes the cursor into a closed section", () => {
    const { editor, element } = openEditor(content);
    const section = element.querySelector('[data-block="details"]')!;
    expect(section.hasAttribute("data-open")).toBe(false);
    expect(putCursor(editor, "block-d00000000000")).toBe(true);
    expect(section.hasAttribute("data-open")).toBe(true);
    expect(editor.state.selection.$from.parent.attrs.id).toBe("d00000000000");
    expect(document.activeElement).toBe(editor.view.dom);
    expect(putCursor(editor, "block-gone")).toBe(false);
  });

  it("does not bring up an on-screen keyboard", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { editor } = openEditor(content);
    expect(putCursor(editor, "block-a00000000000")).toBe(true);
    expect(document.activeElement).not.toBe(editor.view.dom);
    vi.unstubAllGlobals();
  });
});
