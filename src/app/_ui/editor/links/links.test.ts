// @vitest-environment happy-dom
import { NodeSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import { block, closeEditors, openEditor, p, text } from "../test-editor";
import { linkEntries } from "./actions";
import { linkTargetAt } from "./convert";

afterEach(closeEditors);

const ID = "11111111-1111-4111-8111-111111111111";
const WEB = "https://example.org/a";
const own = () =>
  `${location.origin}/workspaces/${ID}/projekte/${ID}/dokumentation/${ID}`;
const titles = async () => [
  { kind: "page" as const, id: ID, title: "Ziel", href: `/p/${ID}` },
];
type Editor = ReturnType<typeof openEditor>;

/** Chooses an entry of the menu of the link at the selection. */
function choose({ view, apply }: Editor, id: string) {
  const found = linkTargetAt(view.state)!;
  const entry = linkEntries(view.state, found).find((it) => it.id === id);
  return entry !== undefined && apply(entry.change);
}

describe("a pasted address", () => {
  it("becomes a chip, and two undos take it away again", () => {
    const editor = openEditor([p()]);
    editor.paste({ text: WEB });
    expect(editor.outline()).toBe(`p(weblink[href=${WEB}]())`);
    editor.undo();
    expect(editor.outline()).toBe(`p("${WEB}")`);
    editor.undo();
    expect(editor.outline()).toBe("p()");
  });

  it("becomes a reference when it is one of this instance", async () => {
    const editor = openEditor([p()], titles);
    editor.paste({
      html: `<a href="${own()}">${own()}</a>`,
      text: own(),
    });
    await vi.waitFor(() =>
      expect(editor.outline()).toBe(`p(reference[kind=page,target=${ID}]())`),
    );
  });

  it("becomes a plain link when the author does not see the target", async () => {
    const editor = openEditor([p()]);
    editor.paste({ text: own() });
    await vi.waitFor(() => expect(editor.outline()).toBe(`p("${own()}"~link)`));
  });

  it("links selected text", () => {
    const editor = openEditor([p("Wort")]);
    editor.select("Wort", "Wort");
    editor.paste({ text: WEB });
    expect(editor.outline()).toBe('p("Wort"~link)');
  });

  it("stays text in code", () => {
    const editor = openEditor([block("codeBlock", "c", {}, "x")]);
    editor.select("x");
    editor.paste({ text: WEB });
    expect(editor.outline()).not.toContain("weblink");
  });

  it("stays links when there are several", () => {
    const editor = openEditor([p()]);
    editor.paste({
      html: `<a href="${WEB}">${WEB}</a> <a href="${WEB}">b</a>`,
    });
    expect(editor.outline()).not.toContain("weblink");
  });
});

describe("the forms of a link", () => {
  it("change without losing text", () => {
    const editor = openEditor([
      block("paragraph", "a", {}, "vor ", {
        ...text("Name", { type: "link", attrs: { href: WEB } }),
      }),
    ]);
    editor.select("ame");
    expect(choose(editor, "link-chip")).toBe(true);
    expect(editor.outline()).toBe(
      `p("vor " weblink[href=${WEB},title=Name]())`,
    );
    expect(choose(editor, "link-card")).toBe(true);
    expect(editor.outline()).toBe(
      `p("vor ") bookmark[href=${WEB},title=Name]()`,
    );
    expect(choose(editor, "link-link")).toBe(true);
    expect(editor.outline()).toBe('p("vor ") p("Name"~link)');
    expect(choose(editor, "link-card")).toBe(true);
    expect(editor.outline()).toBe(
      `p("vor ") bookmark[href=${WEB},title=Name]()`,
    );
    expect(choose(editor, "link-chip")).toBe(true);
    expect(editor.outline()).toBe(
      `p("vor ") p(weblink[href=${WEB},title=Name]())`,
    );
  });

  it("leave own text over an own target, and write its address, not its title", async () => {
    const editor = openEditor(
      [
        block(
          "paragraph",
          "a",
          {},
          {
            ...text("hier", { type: "link", attrs: { href: own() } }),
          },
        ),
      ],
      titles,
    );
    editor.select("ier");
    expect(choose(editor, "link-chip")).toBe(true);
    expect(editor.outline()).toBe(
      `p("hier " reference[kind=page,target=${ID}]())`,
    );
    await vi.waitFor(() =>
      expect(editor.element.textContent).toContain("Ziel"),
    );
    expect(choose(editor, "link-link")).toBe(true);
    expect(editor.outline()).toBe(
      `p("hier " "${location.origin}/p/${ID}"~link)`,
    );
  });

  it("offer no card in a description", () => {
    const editor = openEditor([p()], undefined, 1000);
    editor.paste({ text: WEB });
    editor.view.dispatch(
      editor.view.state.tr.setSelection(
        NodeSelection.create(editor.view.state.doc, 1),
      ),
    );
    const found = linkTargetAt(editor.view.state)!;
    const ids = linkEntries(editor.view.state, found).map((it) => it.id);
    expect(ids).toEqual(["link-chip", "link-link", "link-open", "link-reload"]);
  });
});

it("explains a link with a title by data-tip, and copies it as title", () => {
  const editor = openEditor([
    block(
      "paragraph",
      "a",
      {},
      text("Wort", { type: "link", attrs: { href: WEB, title: "Name" } }),
    ),
  ]);
  const shown = editor.view.dom.querySelector("a")!;
  expect(shown.dataset.tip).toBe("Name");
  expect(shown.getAttribute("aria-description")).toBe("Name");
  expect(shown.hasAttribute("title")).toBe(false);
  editor.editor.commands.selectAll();
  expect(editor.copy().html).toContain('title="Name"');
  expect(editor.outline()).toBe('p("Wort"~link)');
});
