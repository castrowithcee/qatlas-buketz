// @vitest-environment happy-dom
import { NodeSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { examplePage } from "@/lib/pages/format/example-page";
import { canonical } from "@/lib/pages/format/canonical";
import type { UnknownNode } from "@/lib/pages/format/types";
import {
  addParagraph,
  deleteBlock,
  duplicateBlock,
  leaveBlock,
  moveBlock,
  styleBlock,
} from "./block-commands";
import { blocksAt, nodesOf } from "./block-range";
import { CATALOG } from "./catalog";
import { convertBlocks } from "./convert";
import {
  block,
  closeEditors,
  item,
  list,
  openEditor,
  p,
  table,
  text,
} from "./test-editor";

afterEach(closeEditors);

const callout = (...content: object[]) =>
  block("callout", "callout", { kind: "tip" }, ...content);

describe("moving blocks", () => {
  it("goes through the page as it is read, also into and out of other blocks", () => {
    const editor = openEditor([
      p("x", "x"),
      callout(p("a")),
      block(
        "columns",
        "cols",
        {},
        block("column", "one", {}, p("b")),
        block("column", "two", {}, p("c")),
      ),
      p("d"),
    ]);
    editor.select("x");
    const seen = [editor.outline()];
    while (editor.apply(moveBlock(1))) seen.push(editor.outline());
    expect(seen).toHaveLength(10);
    expect(seen[1]).toContain('callout[kind=tip](p("x") p("a"))');
    expect(seen[4]).toContain('column(p("x") p("b")) column(p("c"))');
    expect(seen[7]).toContain('column(p("c") p("x"))) p("d")');
    expect(seen.at(-1)).toMatch(/p\("d"\) p\("x"\)$/);
    expect(editor.page().at(-1)!.attrs!.id).toBe("x".padEnd(12, "0"));
    // The same way back.
    for (const before of seen.toReversed().slice(1)) {
      editor.apply(moveBlock(-1));
      expect(editor.outline()).toBe(before);
    }
    expect(editor.apply(moveBlock(-1))).toBe(false);
  });

  it("keeps the cursor in the text that moves", () => {
    const editor = openEditor([p("eins"), p("zwei")]);
    editor.editor.commands.setTextSelection(editor.placeOf("zwei") + 2);
    editor.press("ArrowUp", { altKey: true, shiftKey: true });
    editor.type("!");
    expect(editor.outline()).toBe('p("zw!ei") p("eins")');
  });

  it("moves items inside of their list, out of it and into the next one", () => {
    const editor = openEditor([
      list("bulletList", item("a", list("bulletList", item("b")))),
      p("x"),
      list("taskList", block("taskItem", "task", {}, p("c"))),
    ]);
    editor.select("b");
    // The only item goes with its list.
    editor.apply(moveBlock(1));
    expect(editor.outline()).toBe(
      'ul(li(p("a"))) ul(li(p("b"))) p("x") tasks(task(p("c")))',
    );
    const two = openEditor([
      list("bulletList", item("a"), item("b")),
      p("x"),
      list("taskList", block("taskItem", "task", {}, p("c"))),
    ]);
    two.select("b");
    two.apply(moveBlock(1));
    expect(two.outline()).toBe(
      'ul(li(p("a"))) p("x") ul(li(p("b"))) tasks(task(p("c")))',
    );
    two.apply(moveBlock(1, blocksAt(0)));
    expect(two.outline()).not.toMatch(/ul\(\)/);
  });

  it("leaves an empty paragraph where a block has nothing else", () => {
    const editor = openEditor([callout(p("a")), p("b")]);
    editor.select("a");
    editor.apply(moveBlock(-1));
    expect(editor.outline()).toBe('p("a") callout[kind=tip](p()) p("b")');
  });

  it("is one step for undo, apart from what is written around it", () => {
    const editor = openEditor([p("a"), p("b")]);
    editor.editor.commands.setTextSelection(editor.placeOf("b") + 1);
    editor.type("1");
    editor.apply(moveBlock(-1));
    editor.type("2");
    editor.undo();
    expect(editor.outline()).toBe('p("b1") p("a")');
    editor.undo();
    expect(editor.outline()).toBe('p("a") p("b1")');
    editor.undo();
    expect(editor.outline()).toBe('p("a") p("b")');
  });
});

describe("other actions on blocks", () => {
  it("duplicates with other IDs, also what this version does not know", () => {
    const poll = block("poll", "poll", { options: [1, 2] }, p("Ja", "inner"));
    const editor = openEditor([poll, p("a", "a")]);
    editor.view.dispatch(
      editor.view.state.tr.setSelection(
        NodeSelection.create(editor.view.state.doc, 0),
      ),
    );
    editor.apply(duplicateBlock());
    const [first, second] = editor.page();
    expect(first).toEqual(poll);
    expect(second!.attrs).toMatchObject({ options: [1, 2] });
    expect(second!.attrs!.id).not.toBe(first!.attrs!.id);
    const inner = (it: UnknownNode) =>
      (it.content![0] as UnknownNode).attrs!.id;
    expect(inner(second!)).not.toBe(inner(first!));
    editor.undo();
    expect(editor.page()).toHaveLength(2);
    editor.apply(moveBlock(1));
    expect(editor.page()[1]).toEqual(poll);
  });

  it("deletes a block, and an item with its list when it is the last one", () => {
    const editor = openEditor([
      list("bulletList", item("a"), item("b")),
      p("c"),
    ]);
    editor.select("a");
    editor.apply(deleteBlock());
    expect(editor.outline()).toBe('ul(li(p("b"))) p("c")');
    editor.apply(deleteBlock());
    expect(editor.outline()).toBe('p("c")');
    editor.apply(deleteBlock());
    expect(editor.outline()).toBe("p()");
    editor.undo();
    expect(editor.outline()).toBe('p("c")');
  });

  it("finds the blocks around with a level", () => {
    const editor = openEditor([
      callout(list("bulletList", item("a"), item("b"))),
    ]);
    editor.select("a");
    const names = [0, 1, 2, 3].map((level) => {
      const blocks = blocksAt(level)(editor.view.state);
      return blocks && nodesOf(blocks)[0]!.type.name;
    });
    expect(names).toEqual(["listItem", "bulletList", "callout", null]);
  });

  it("writes on before, behind and outside of a block", () => {
    const editor = openEditor([table(["a"], ["b"])]);
    editor.select("b");
    editor.apply(addParagraph(-1));
    editor.type("davor");
    editor.select("b");
    editor.press("Enter", { ctrlKey: true });
    editor.type("dahinter");
    expect(editor.outline()).toMatch(/^p\("davor"\) table.* p\("dahinter"\)$/);
    editor.select("b");
    editor.apply(leaveBlock);
    expect(editor.page()).toHaveLength(4);
  });

  it("colours all text of a block, but nothing in an unknown one", () => {
    const editor = openEditor([
      list("bulletList", item("a"), item("b")),
      block("poll", "poll", {}, p("Ja", "inner")),
    ]);
    editor.editor.commands.selectAll();
    editor.apply(styleBlock("background", "yellow"));
    expect(editor.outline()).toBe(
      'ul(li(p[background=yellow]("a")) li(p[background=yellow]("b"))) poll(p("Ja"))',
    );
    editor.editor.commands.setTextSelection(editor.placeOf("a"));
    editor.apply(styleBlock("background", null, blocksAt(0)));
    expect(editor.outline()).toContain('li(p("a"))');
  });
});

describe("turning blocks into others", () => {
  /** Everything a reader finds in a page: text, objects and addresses. */
  const holds = (content: unknown[]) => {
    const found: string[] = [];
    const visit = (node: UnknownNode) => {
      if (node.type === "text") found.push(...node.text!.split(/[\s|]+/));
      else if (!node.content && node.type !== "hardBreak") {
        const attrs = { ...node.attrs };
        delete attrs.id;
        if (!/^(paragraph|heading|table|codeBlock|detailsS)/.test(node.type)) {
          found.push(`${node.type} ${JSON.stringify(attrs)}`);
        }
      }
      for (const mark of node.marks ?? []) {
        if (mark.type === "link") found.push(String(mark.attrs!.href));
      }
      (node.content as UnknownNode[] | undefined)?.forEach(visit);
    };
    (content as UnknownNode[]).forEach(visit);
    return found.flatMap((it) => it.match(/[^()\s]+/g) ?? []).toSorted();
  };

  it("loses nothing, whatever becomes whatever", () => {
    const content = canonical(examplePage()).content!;
    let count = 0;
    for (const one of content) {
      const editor = openEditor([one]);
      const before = editor.page();
      for (const { convert } of CATALOG) {
        const { tr, doc } = editor.view.state;
        editor.view.dispatch(tr.setSelection(NodeSelection.create(doc, 0)));
        if (!convert || !editor.apply(convert())) continue;
        count++;
        expect(editor.onRefused).not.toHaveBeenCalled();
        expect(holds(editor.page())).toEqual(holds(before));
        editor.undo();
        expect(editor.page()).toEqual(before);
      }
      closeEditors();
    }
    expect(count).toBeGreaterThan(100);
  });

  it("keeps the ID and the cursor", () => {
    const editor = openEditor([p("Titel", "a")]);
    editor.editor.commands.setTextSelection(3);
    editor.apply(convertBlocks({ type: "heading", attrs: { level: 2 } }));
    editor.type("-");
    expect(editor.page()).toEqual([
      block("heading", "a", { level: 2 }, "Ti-tel"),
    ]);
    editor.apply(convertBlocks({ type: "bulletList" }));
    editor.type("-");
    expect(editor.outline()).toBe('ul(li(p("Ti--tel")))');
    editor.apply(convertBlocks({ type: "taskList" }));
    editor.type("-");
    expect(editor.outline()).toBe('tasks(task(p("Ti---tel")))');
    expect(JSON.stringify(editor.page())).toContain('"a00000000000"');
  });

  it("divides a list around the items that become something else", () => {
    const editor = openEditor([
      list("orderedList", item("a"), item("b"), item("c"), item("d")),
    ]);
    editor.select("b");
    editor.apply(convertBlocks({ type: "heading", attrs: { level: 3 } }));
    expect(editor.outline()).toBe(
      'ol(li(p("a"))) h3("b") ol[start=3](li(p("c")) li(p("d")))',
    );
    editor.undo();
    editor.select("b", "c");
    editor.apply(convertBlocks({ type: "blockquote" }));
    expect(editor.outline()).toBe(
      'ol(li(p("a"))) quote(ol(li(p("b")) li(p("c")))) ol[start=4](li(p("d")))',
    );
  });

  it("makes one block of several paragraphs", () => {
    const editor = openEditor([p("a"), p("b")]);
    const results: Record<string, string> = {};
    for (const type of ["bulletList", "codeBlock", "table", "details"]) {
      editor.select("a", "b");
      editor.apply(convertBlocks({ type }));
      results[type] = editor.outline();
      editor.undo();
    }
    expect(results).toEqual({
      bulletList: 'ul(li(p("a")) li(p("b")))',
      codeBlock: 'code("a\\nb")',
      table: 'table(tr(th("a") th()) tr(td("b") td()))',
      details: 'details(title("a") content(p("b")))',
    });
  });

  it("refuses code for what is no text", () => {
    const editor = openEditor([
      block("paragraph", "a", {}, "Siehe ", {
        type: "reference",
        attrs: { kind: "page", target: "page-1" },
      }),
      block(
        "paragraph",
        "b",
        {},
        text("hier", {
          type: "link",
          attrs: { href: "https://example.org" },
        }),
      ),
    ]);
    editor.select("Siehe");
    expect(editor.apply(convertBlocks({ type: "codeBlock" }))).toBe(false);
    editor.select("hier");
    editor.apply(convertBlocks({ type: "codeBlock" }));
    expect(editor.outline()).toContain('code("hier (https://example.org)")');
  });
});
