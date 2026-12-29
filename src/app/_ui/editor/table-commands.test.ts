// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { FRAGMENT, readState } from "@/lib/pages/collab/state";
import { roundTrip } from "@/lib/pages/format/round-trip";
import { FORMAT_VERSION, type UnknownNode } from "@/lib/pages/format/types";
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
  appendLines,
  deleteColumn,
  deleteRow,
  moveColumn,
  moveLineTo,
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
    expect(after(ROWS, "c", addRow(-1))).toBe("*a *b; + .; c d; ");
    expect(after(ROWS, "a", addRow(1))).toBe("*a *b; + .; c d; ");
    expect(after(ROWS, "d", addColumn(1))).toBe("*a *b *.; c d +; ");
    expect(after(ROWS, "d", addColumn(-1))).toBe("*a *. *b; c + d; ");
    expect(after(ROWS, "c", deleteRow)).toBe("*+a *b; ");
    expect(after(ROWS, "a", deleteRow)).toBe("+c d; ");
    expect(after(ROWS, "a", deleteColumn)).toBe("*+b; d; ");
    expect(after(ROWS, "a", deleteColumn, deleteColumn)).toBe("not possible");
    expect(after(ROWS, "a", deleteRow, deleteRow)).toBe("not possible");
  });

  it("move rows and columns, but never past the ends", () => {
    const rows = [...ROWS, ["e", "f"]];
    expect(after(rows, "c", moveRow(1))).toBe("*a *b; e f; +c d; ");
    expect(after(rows, "f", moveRow(-1))).toBe("*a *b; e +f; c d; ");
    expect(after(rows, "f", moveRow(1))).toBe("not possible");
    expect(after(ROWS, "d", moveColumn(-1))).toBe("*b *a; +d c; ");
    expect(after(ROWS, "d", moveColumn(1))).toBe("not possible");
    expect(after(ROWS, "c", moveColumn(-1))).toBe("not possible");
    const wide = [["a", "b", "c", "d"]];
    expect(after(wide, "a", moveLineTo("column", 3))).toBe("*b *c *d *+a; ");
    expect(after(wide, "d", moveLineTo("column", 1))).toBe("*a *+d *b *c; ");
    expect(after(wide, "a", moveLineTo("column", 4))).toBe("not possible");
  });

  it("keep a header where it is", () => {
    expect(after(ROWS, "a", addRow(-1))).toBe("not possible");
    expect(after(ROWS, "a", moveRow(1))).toBe("not possible");
    expect(after(ROWS, "c", moveRow(-1))).toBe("not possible");
    const column = (at: string, change: Change) =>
      after(ROWS, at, toggleHeaderColumn, change);
    expect(column("d", moveColumn(-1))).toBe("not possible");
    expect(column("c", moveColumn(1))).toBe("not possible");
    expect(column("c", addColumn(-1))).toBe("not possible");
    expect(column("d", addRow(1))).toBe("*a *b; *c +d; *. +; ");
    // Without one everything can change places.
    const none = (at: string, change: Change) =>
      after(ROWS, at, toggleHeaderRow, change);
    expect(none("a", moveRow(1))).toBe("c d; ++a b; ");
    expect(none("a", addRow(-1))).toBe("+ .; +a b; c d; ");
  });

  it("grow by several rows or columns in one step", () => {
    const editor = openEditor([table(...ROWS), p("x")]);
    const before = editor.page();
    editor.select("b");
    editor.type("!");
    editor.apply(appendLines("row", 4));
    editor.type("neu");
    expect(editor.outline()).toBe(
      'table(tr(th("a") th("!b")) tr(td("c") td("d")) tr(td("neu") td()) tr(td() td()) tr(td() td()) tr(td() td())) p("x")',
    );
    editor.undo();
    editor.undo();
    expect(editor.outline()).toBe(
      'table(tr(th("a") th("!b")) tr(td("c") td("d"))) p("x")',
    );
    editor.undo();
    expect(editor.page()).toEqual(before);

    editor.select("d");
    editor.apply(appendLines("column", 2));
    expect(editor.outline()).toBe(
      'table(tr(th("a") th("b") th() th()) tr(td("c") td("d") td() td())) p("x")',
    );
    editor.undo();
    expect(editor.page()).toEqual(before);
  });

  it("do all of that with a single row or cell", () => {
    expect(after([["a"]], "a", appendLines("row", 2))).toBe("*a; +; .; ");
    expect(after([["a"]], "a", appendLines("column", 2))).toBe("*a *+ *.; ");
    expect(after([["a", "b"]], "b", moveColumn(-1))).toBe("*+b *a; ");
    expect(after([["a"]], "a", moveRow(1))).toBe("not possible");
    expect(after([["a"]], "a", deleteColumn)).toBe("not possible");
  });

  it("are Markdown that says the same after every change", () => {
    const changes = [
      addRow(1),
      addColumn(1),
      moveRow(-1),
      moveColumn(-1),
      appendLines("row", 3),
      appendLines("column", 2),
      deleteRow,
      deleteColumn,
      toggleHeaderColumn,
      alignColumn("right"),
      setColumnWidth(200),
    ];
    for (const last of changes) {
      for (const at of "adi") {
        const editor = openEditor([
          table(["a", "b", "c"], ["d", "e", "f"], ["g", "h", "i"]),
        ]);
        editor.select(at);
        editor.apply(toggleHeaderColumn);
        editor.apply(last);
        const { page } = readState(editor.doc, FORMAT_VERSION);
        const { actual, expected, check } = roundTrip(page);
        expect(check.ok).toBe(true);
        expect(actual).toEqual(expected);
      }
    }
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

describe("two people in a table at the same time", () => {
  /** The text behind the cell with this one. */
  function writeIn(doc: Y.Doc, text: string) {
    for (const it of doc
      .getXmlFragment(FRAGMENT)
      .createTreeWalker(() => true)) {
      if (it instanceof Y.XmlText && it.toString() === text) {
        return it.insert(text.length, "+");
      }
    }
    throw new Error(`no ${text}`);
  }

  /** The table after a change, while somebody else writes a plus behind the text of a cell. */
  function merged(
    content: object[],
    at: string,
    change: Change,
    other: string,
  ) {
    const editor = openEditor(content);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(editor.doc));
    editor.select(at);
    expect(editor.apply(change)).toBe(true);
    writeIn(copy, other);
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(editor.doc));
    Y.applyUpdate(editor.doc, Y.encodeStateAsUpdate(copy));
    expect(readState(copy, FORMAT_VERSION).page).toEqual(
      readState(editor.doc, FORMAT_VERSION).page,
    );
    return editor.outline();
  }

  const withoutHeader = (rows: string[][]) =>
    JSON.parse(
      JSON.stringify(table(...rows)).replaceAll("tableHeader", "tableCell"),
    ) as object;
  const grid = (height: number, width: number) =>
    Array.from({ length: height }, (_, row) =>
      Array.from({ length: width }, (_, column) => `${"abcd"[row]}${column}`),
    );
  const idOf = (row: unknown) => (row as UnknownNode).attrs!.id;
  const CHANGES: [string, Change, own: (at: string) => boolean][] = [
    ["adds a row", addRow(1), () => false],
    ["adds rows", appendLines("row", 3), () => false],
    ["deletes a row", deleteRow, (it) => it[0] === "b"],
    ["moves a row up", moveRow(-1), (it) => it[0] === "b"],
    ["moves a row down", moveRow(1), (it) => it[0] === "b"],
    ["adds a column before", addColumn(-1), () => false],
    ["adds a column behind", addColumn(1), () => false],
    ["adds columns", appendLines("column", 3), () => false],
    ["deletes a column", deleteColumn, (it) => it[1] === "1"],
    ["moves a column left", moveColumn(-1), (it) => it[1] === "1"],
    ["moves a column right", moveColumn(1), (it) => it[1] === "1"],
  ];

  it.each(CHANGES)(
    "one %s, and no word of the other is lost",
    (_, change, own) => {
      let count = 0;
      for (const [height, width] of [
        [4, 4],
        [3, 3],
        [3, 2],
        [2, 2],
        [2, 3],
      ]) {
        const rows = grid(height!, width!);
        for (const content of [[table(...rows)], [withoutHeader(rows)]]) {
          const editor = openEditor(content);
          const before = editor.page();
          editor.select("b1");
          if (!editor.apply(change)) continue;
          const alone = editor.outline();
          // A row that moves keeps its ID.
          const kept = before[0]!.content!.length;
          const now = editor.page()[0]!.content!.map(idOf);
          expect(
            before[0]!.content!.filter((it) => now.includes(idOf(it))),
          ).toHaveLength(change === deleteRow ? kept - 1 : kept);
          editor.undo();
          expect(editor.page()).toEqual(before);
          for (const cell of rows.flat().filter((it) => !own(it))) {
            expect(merged(content, "b1", change, cell)).toBe(
              alone.replace(`"${cell}"`, `"${cell}+"`),
            );
            count++;
          }
        }
      }
      expect(count).toBeGreaterThan(10);
    },
  );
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
