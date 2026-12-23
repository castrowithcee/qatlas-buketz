// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import type { Change } from "./change";
import {
  addPageColumn,
  movePageColumn,
  removePageColumn,
  setPageColumnWidth,
} from "./column-commands";
import {
  addColumn,
  addRow,
  alignColumn,
  deleteColumn,
  deleteRow,
  moveColumn,
  moveRow,
  setColumnWidth,
  toggleHeaderColumn,
  toggleHeaderRow,
} from "./table-commands";
import { block, closeEditors, openEditor, p, table } from "./test-editor";

afterEach(closeEditors);

/** The table after a change with the cursor before `at`: a header cell in capitals, rows apart from each other. */
function after(rows: string[][], at: string, ...changes: Change[]): string {
  const editor = openEditor([table(...rows)]);
  editor.select(at);
  for (const change of changes) {
    if (!editor.apply(change)) return "not possible";
    editor.type("+");
  }
  return editor
    .outline()
    .replace(/^table\((.*)\)$/, "$1")
    .replace(
      /t([hd])(\[[^\]]*\])?\((?:"([^"]*)")?\)/g,
      (_, kind, attrs, it) =>
        `${kind === "h" ? "*" : ""}${it ?? "."}${attrs ?? ""}`,
    )
    .replace(/ ?tr\(([^)]*)\)/g, "$1; ");
}
const ROWS = [
  ["a", "b"],
  ["c", "d"],
];

describe("tables", () => {
  it("get and lose rows and columns, and stay rectangular", () => {
    expect(after(ROWS, "a", addRow(-1))).toBe("*+ *.; a b; c d; ");
    expect(after(ROWS, "a", addRow(1))).toBe("*a *b; + .; c d; ");
    expect(after(ROWS, "d", addColumn(1))).toBe("*a *b *.; c d +; ");
    expect(after(ROWS, "d", addColumn(-1))).toBe("*a *. *b; c + d; ");
    expect(after(ROWS, "c", deleteRow)).toBe("*+a *b; ");
    expect(after(ROWS, "a", deleteRow)).toBe("*+c *d; ");
    expect(after(ROWS, "a", deleteColumn)).toBe("*+b; d; ");
    expect(after(ROWS, "a", deleteColumn, deleteColumn)).toBe("not possible");
    expect(after(ROWS, "a", deleteRow, deleteRow)).toBe("not possible");
  });

  it("move rows and columns, with the header where it was", () => {
    expect(after(ROWS, "a", moveRow(1))).toBe("*c *d; +a b; ");
    expect(after(ROWS, "a", moveRow(-1))).toBe("not possible");
    expect(after(ROWS, "d", moveColumn(-1))).toBe("*b *a; +d c; ");
    expect(after(ROWS, "d", toggleHeaderColumn, moveColumn(-1))).toBe(
      "*b *a; *++d c; ",
    );
  });

  it("have a header row and column that can be taken away", () => {
    expect(after(ROWS, "d", toggleHeaderRow)).toBe("a b; c +d; ");
    expect(after(ROWS, "d", toggleHeaderRow, toggleHeaderRow)).toBe(
      "*a *b; c ++d; ",
    );
    expect(after(ROWS, "d", toggleHeaderColumn)).toBe("*a *b; *c +d; ");
    expect(after(ROWS, "d", toggleHeaderColumn, toggleHeaderRow)).toBe(
      "*a b; *c ++d; ",
    );
  });

  it("align and widen a whole column", () => {
    expect(after(ROWS, "d", alignColumn("right"), setColumnWidth(200))).toBe(
      "*a *b[align=right,colwidth=200]; c ++d[align=right,colwidth=200]; ",
    );
  });

  it("go from cell to cell with Tab and begin a new row behind the last", () => {
    const editor = openEditor([table(...ROWS), p("x")]);
    editor.select("a");
    editor.press("Tab");
    editor.type("B");
    editor.press("Tab");
    editor.press("Tab", { shiftKey: true });
    editor.type("b");
    editor.press("Tab");
    editor.press("Tab");
    editor.press("Tab");
    editor.type("neu");
    expect(editor.outline()).toBe(
      'table(tr(th("a") th("b")) tr(td("c") td("d")) tr(td("neu") td())) p("x")',
    );
    editor.undo();
    editor.undo();
    expect(editor.outline()).toContain('td("d"))) p("x")');
  });

  it("keep their cells when a selection of several is deleted or written over", () => {
    const editor = openEditor([table(["aa", "bb"], ["cc", "dd"])]);
    const select = () =>
      editor.editor.commands.setTextSelection({
        from: editor.placeOf("aa") + 1,
        to: editor.placeOf("cc") + 1,
      });
    select();
    editor.press("Backspace");
    expect(editor.outline()).toBe(
      'table(tr(th("a") th()) tr(td("c") td("dd")))',
    );
    editor.undo();
    select();
    editor.type("x");
    expect(editor.outline()).toBe(
      'table(tr(th("ax") th()) tr(td("c") td("dd")))',
    );
  });
});

describe("columns", () => {
  const open = (...texts: string[]) =>
    openEditor([
      block(
        "columns",
        "cols",
        {},
        ...texts.map((it, index) =>
          block("column", `col${"abcd"[index]}`, {}, p(it)),
        ),
      ),
    ]);

  it("become up to four and can change places", () => {
    const editor = open("a", "b");
    editor.select("a");
    expect(editor.apply(addPageColumn)).toBe(true);
    editor.type("neu");
    expect(editor.apply(movePageColumn(1))).toBe(true);
    expect(editor.apply(movePageColumn(1))).toBe(false);
    expect(editor.apply(setPageColumnWidth(25))).toBe(true);
    expect(editor.outline()).toBe(
      'columns(column(p("a")) column(p("b")) column[width=25](p("neu")))',
    );
    expect(editor.apply(addPageColumn)).toBe(true);
    expect(editor.apply(addPageColumn)).toBe(false);
  });

  it("go without what stands in them", () => {
    const editor = open("a", "b", "");
    editor.select("a");
    editor.apply(removePageColumn);
    expect(editor.outline()).toBe('columns(column(p("a") p("b")) column(p()))');
    editor.apply(removePageColumn);
    expect(editor.outline()).toBe('p("a") p("b")');
    editor.undo();
    editor.undo();
    expect(editor.outline()).toBe(
      'columns(column(p("a")) column(p("b")) column(p()))',
    );
  });
});
