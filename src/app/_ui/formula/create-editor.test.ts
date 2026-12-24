// @vitest-environment happy-dom
import { redo, undo } from "@tiptap/pm/history";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as formulas from "@/lib/formulas";
import { FormulaSchema, type FormulaField } from "@/lib/formulas";
import { EXAMPLE_FIELDS, EXAMPLE_TABLE } from "@/lib/formulas/example";
import { createFormulaEditor } from "./create-editor";
import { selectedText } from "./clipboard";
import { toDocument, toText } from "./document";
import { cursorIn, insertField, insertFunction, insertText } from "./insert";
import { formulaState, setErrors, setPlace, storedFormula } from "./state";

vi.mock("@/lib/formulas", { spy: true });

const { tableId } = EXAMPLE_TABLE;
const idOf = (name: string, table = tableId) =>
  EXAMPLE_FIELDS.find((it) => it.name === name && it.tableId === table)!.id;
const [PRICE, STOCK, NAME, SUPPLIER] = [
  "Preis",
  "Bestand",
  "Name",
  "Lieferant",
].map((name) => idOf(name)) as [string, string, string, string];
const REGION = idOf("Region", "suppliers");
const placeWith = (
  change: (field: FormulaField) => FormulaField | FormulaField[],
) => ({ tableId, schema: new FormulaSchema(EXAMPLE_FIELDS.flatMap(change)) });
const renamed = (names: Record<string, string>) =>
  placeWith((field) => ({ ...field, name: names[field.id] ?? field.name }));

const open: (() => void)[] = [];
afterEach(() => {
  for (const close of open.splice(0)) close();
});

function edit(stored = "", place = EXAMPLE_TABLE) {
  const onRefused = vi.fn();
  const editor = createFormulaEditor({
    element: document.body.appendChild(document.createElement("div")),
    stored,
    place,
    label: "Formel",
    onRefused,
  });
  open.push(() => {
    editor.destroy();
    document.body.replaceChildren();
  });
  editor.commands.setTextSelection(editor.state.doc.content.size);
  const { view } = editor;
  const written = () => formulaState(view.state).analysis.written;
  const clip = (type: "copy" | "cut" | "paste", data: Record<string, string>) =>
    view.dom.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), {
        clipboardData: {
          files: [],
          clearData: () => Object.keys(data).forEach((it) => delete data[it]),
          setData: (kind: string, value: string) => (data[kind] = value),
          getData: (kind: string) => data[kind] ?? "",
        },
      }),
    );
  return {
    view,
    onRefused,
    text: () => written().text,
    stored: () => storedFormula(view.state),
    chips: () =>
      [...view.dom.querySelectorAll<HTMLElement>(".formula-chip")].map(
        ({ textContent, dataset }) => `${textContent}:${dataset.state}`,
      ),
    marked: (look: string) =>
      [...view.dom.querySelectorAll(`.formula-${look}`)].map(
        (it) => it.textContent,
      ),
    /** From and to in the text of the formula. */
    select(start: number, end = start) {
      editor.commands.setTextSelection(toDocument(written(), { start, end }));
    },
    at: () => toText(written(), view.state.selection.head),
    type(text: string, meta?: string) {
      for (const sign of text) {
        const { tr } = view.state;
        if (meta) tr.setMeta(meta, 1);
        view.dispatch(
          sign === "\n" ? tr.split(tr.selection.from) : tr.insertText(sign),
        );
      }
    },
    undo: () => undo(view.state, view.dispatch),
    redo: () => redo(view.state, view.dispatch),
    paste: (text: string, html = "") =>
      clip("paste", { "text/plain": text, ...(html && { "text/html": html }) }),
    take(type: "copy" | "cut") {
      const data: Record<string, string> = { "text/html": "<b>alt</b>" };
      clip(type, data);
      return data;
    },
  };
}

describe("stored formulas", () => {
  it.each([
    ["", ""],
    [`{#${PRICE}} * {#${STOCK}}`, "{Preis} * {Bestand}"],
    [
      `LET(r, {#${SUPPLIER}}.{#${REGION}},\n\n  UPPER({#${NAME}}) & "{Preis}" & r )\n`,
      `LET(r, {Lieferant.Region},\n\n  UPPER({Name}) & "{Preis}" & r )\n`,
    ],
    [`{#${PRICE}}{#${STOCK}}`, "{Preis}{Bestand}"],
  ])("are shown with names and stay as they are: %j", (stored, text) => {
    const editor = edit(stored);
    expect(editor.text()).toBe(text);
    if (editor.stored() !== null) expect(editor.stored()).toBe(stored);
    editor.select(0);
    editor.type(" ");
    if (editor.stored() !== null) expect(editor.stored()).toBe(` ${stored}`);
  });

  it("keeps each field apart from another one with its name", () => {
    const twin = "00000000-0000-4000-8000-00000000abcd";
    const place = placeWith((field) =>
      field.id === PRICE ? [field, { ...field, id: twin }] : field,
    );
    const stored = `{#${PRICE}} + {#${twin}}`;
    const editor = edit(stored, place);
    expect(editor.chips()).toEqual(["Preis:present", "Preis:present"]);
    editor.type(" ");
    expect(editor.stored()).toBe(`${stored} `);
    editor.type("+ {Preis}");
    expect(editor.chips()).toHaveLength(2);
    expect(formulaState(editor.view.state).errors[0]!.code).toBe(
      "ambiguous_field",
    );
  });

  it("keeps a truth value when a field has got its name since", () => {
    const stored = `IF(ja, {#${STOCK}}, 1)`;
    const editor = edit(stored, renamed({ [idOf("Aktiv")]: "Ja" }));
    expect(editor.text()).toBe("IF(TRUE(), {Bestand}, 1)");
    expect(editor.stored()).toBe(stored);
  });

  it("maps every place of the text to the document and back", () => {
    const editor = edit(`{#${PRICE}}\n\n12{#${STOCK}}{#${STOCK}} "a"\n`);
    const { written } = formulaState(editor.view.state).analysis;
    const { spans, text } = written;
    for (let at = 0; at <= text.length; at++) {
      const span = spans.find((it) => it.path && it.start < at && at < it.end);
      const { from } = toDocument(written, { start: at, end: at });
      expect(toText(written, from)).toBe(span ? span.start : at);
    }
    const inChip = toDocument(written, { start: 2, end: 4 });
    expect(inChip.to - inChip.from).toBe(1);
  });
});

describe("fields as chips", () => {
  it("come from finished names, not from those in quotes or those that are being typed", () => {
    const editor = edit();
    editor.type("{Preis");
    expect(editor.chips()).toEqual([]);
    editor.type("} & {lieferant.region}");
    expect(editor.chips()).toEqual([
      "Preis:present",
      "Lieferant.Region:present",
    ]);
    editor.type(' & "{Name}" & {Gibt es nicht}');
    expect(editor.chips()).toHaveLength(2);
    expect(editor.text()).toBe(
      '{Preis} & {Lieferant.Region} & "{Name}" & {Gibt es nicht}',
    );
  });

  it("wait until the cursor has left the braces", () => {
    const place = renamed({ [STOCK]: "P" });
    const editor = edit("", place);
    editor.type("{}");
    editor.select(1);
    editor.type("P");
    expect(editor.chips()).toEqual([]);
    editor.type("reis");
    editor.select(7);
    expect(editor.chips()).toEqual(["Preis:present"]);
  });

  it("behind a dot belong to the table of what stands there", () => {
    const stored = `MAP({#${idOf("Bestellungen")}}, current.{#${idOf("Betrag", "orders")}})`;
    const editor = edit(stored);
    expect(editor.text()).toBe("MAP({Bestellungen}, current.{Betrag})");
    editor.type(" ");
    expect(editor.stored()).toBe(`${stored} `);
    const typed = edit();
    // Both tables have a field with this name.
    typed.type("MAP(LIST({Lieferant}), current.{Name}");
    expect(typed.chips()).toEqual(["Lieferant:present"]);
    typed.type(")");
    expect(typed.stored()).toBe(
      `MAP(LIST({#${SUPPLIER}}), current.{#${idOf("Name", "suppliers")}})`,
    );
    // Now it would mean the name of an order there, if it was read by its name.
    const other = edit(
      `MAP({#${idOf("Bestellungen")}}, current.{#${idOf("Name", "suppliers")}})`,
      placeWith((field) =>
        field.name === "Nummer" ? { ...field, name: "Name" } : field,
      ),
    );
    expect(other.stored()).toBeNull();
    expect(other.chips()[1]).toBe("Name:wrong");
  });

  it("become text within quotes and fields again without them", () => {
    const editor = edit(`{#${PRICE}} & "x"`);
    editor.select(0);
    editor.type('"');
    expect(editor.chips()).toEqual(["{Preis}:text"]);
    editor.type('a" & ');
    expect(editor.chips()).toEqual(["Preis:present"]);
    expect(editor.stored()).toBe(`"a" & {#${PRICE}} & "x"`);
  });

  it("follow new names, and say when they are deleted or hidden", () => {
    const stored = `{#${PRICE}} & {#${SUPPLIER}}.{#${REGION}} & {#${NAME}}`;
    const editor = edit(stored);
    // The old name now belongs to another field.
    setPlace(editor.view, renamed({ [PRICE]: "Kosten", [STOCK]: "Preis" }));
    expect(editor.text()).toBe("{Kosten} & {Lieferant.Region} & {Name}");
    expect(editor.stored()).toBe(stored);
    setPlace(
      editor.view,
      placeWith((field) =>
        field.id === PRICE
          ? { ...field, state: "deleted" }
          : field.id === REGION
            ? { ...field, name: "", state: "hidden" }
            : field.id === NAME
              ? []
              : field,
      ),
    );
    expect(editor.chips()).toEqual([
      "Preis (gelöscht):deleted",
      "Lieferant.Keine Berechtigung:hidden",
      "Gelöscht:deleted",
    ]);
    expect(editor.stored()).toBeNull();
    setPlace(editor.view, EXAMPLE_TABLE);
    expect(editor.stored()).toBe(stored);
  });

  it("take the place of typed names that would change their field", () => {
    const editor = edit();
    editor.type("Preis * 2 + Bestand");
    setPlace(editor.view, renamed({ [PRICE]: "Kosten", [STOCK]: "Preis" }));
    expect(editor.text()).toBe("{Kosten} * 2 + {Preis}");
    expect(editor.stored()).toBe(`{#${PRICE}} * 2 + {#${STOCK}}`);
  });
});

describe("changes", () => {
  it("undoes and redoes a typed chip, and what is written behind it", () => {
    const editor = edit();
    editor.type("1 + {Preis}");
    editor.type(" * 2");
    editor.undo();
    expect(editor.text()).toBe("1 + {Preis}");
    editor.undo();
    expect(editor.chips()).toEqual([]);
    expect(editor.text()).toBe("1 + {Preis}");
    editor.select(0);
    expect(editor.chips()).toEqual([]);
    editor.undo();
    expect(editor.text()).toBe("");
    editor.redo();
    editor.redo();
    editor.redo();
    expect(editor.chips()).toEqual(["Preis:present"]);
    expect(editor.text()).toBe("1 + {Preis} * 2");
  });

  it("takes in everything as text, as one step", () => {
    const editor = edit();
    editor.type("1 + ");
    editor.paste(
      '{Preis}\r\n  * {Bestand} & "{Name}"',
      "<b>{Preis}</b><i>anders</i>",
    );
    editor.type(" ");
    expect(editor.text()).toBe('1 + {Preis}\n  * {Bestand} & "{Name}" ');
    expect(editor.chips()).toEqual(["Preis:present", "Bestand:present"]);
    editor.undo();
    editor.undo();
    expect(editor.text()).toBe("1 + ");
    editor.redo();
    expect(editor.chips()).toHaveLength(2);
  });

  it("copies and cuts a selection over chips as plain text", () => {
    const stored = `IF({#${PRICE}} > 1,\n  {#${SUPPLIER}}.{#${REGION}}, "")`;
    const editor = edit(stored);
    editor.select(3, editor.text().length - 5);
    const text = "{Preis} > 1,\n  {Lieferant.Region}";
    expect(selectedText(editor.view.state)).toBe(text);
    expect(editor.take("copy")).toEqual({ "text/plain": text });
    expect(editor.take("cut")).toEqual({ "text/plain": text });
    expect(editor.text()).toBe('IF(, "")');
    editor.paste(text);
    expect(editor.text()).toBe(`IF(${text}, "")`);
    expect(editor.stored()).toBe(stored);
  });

  it("brings back fields that only have an id", () => {
    const gone = "00000000-0000-4000-8000-00000000dead";
    const editor = edit(`{#${gone}}`);
    editor.select(0, editor.text().length);
    const { "text/plain": text } = editor.take("cut");
    editor.paste(text!);
    expect(editor.chips()).toEqual(["Gelöscht:deleted"]);
  });

  it("changes nothing while a composition goes on", () => {
    const editor = edit();
    editor.type("{Preis}", "composition");
    expect(editor.chips()).toEqual([]);
    expect(editor.stored()).toBe(`{#${PRICE}}`);
    editor.type(" ");
    expect(editor.chips()).toEqual(["Preis:present"]);
  });

  it("refuses what makes it too long", () => {
    const editor = edit();
    editor.paste("1".repeat(9_999));
    editor.type("1");
    expect(editor.onRefused).not.toHaveBeenCalled();
    editor.type("1");
    expect(editor.onRefused).toHaveBeenCalledOnce();
    expect(editor.text()).toHaveLength(10_000);
  });

  it("is checked once for each character", () => {
    const editor = edit(`{#${PRICE}} * `.repeat(100));
    vi.mocked(formulas.checkFormula).mockClear();
    vi.mocked(formulas.formulaPieces).mockClear();
    editor.type("{Bestand}");
    expect(formulas.checkFormula).toHaveBeenCalledTimes(9);
    expect(formulas.formulaPieces).toHaveBeenCalledTimes(9);
  });
});

describe("what is shown", () => {
  it("tells the parts apart, with brackets by their depth", () => {
    const editor = edit('LET(a, 1.5, IF(a > (2), "x", a & wahr))');
    expect(editor.marked("function")).toEqual(["LET", "IF"]);
    expect(editor.marked("variable")).toEqual(["a", "a", "a"]);
    expect(editor.marked("number")).toEqual(["1.5", "2", "wahr"]);
    expect(editor.marked("string")).toEqual(['"x"']);
    expect(editor.marked("operator")).toEqual([",", ",", ">", ",", ",", "&"]);
    expect(editor.marked("bracket-0")).toEqual(["(", ")"]);
    expect(editor.marked("bracket-2")).toEqual(["(", ")"]);
  });

  it("marks the brackets at the cursor", () => {
    const editor = edit("ROUND((1), 2)");
    editor.select(6);
    expect(editor.marked("match")).toEqual(["(", ")"]);
    editor.select(11);
    expect(editor.marked("match")).toEqual([]);
  });

  it("underlines errors where they are, also at the end and on a chip", () => {
    const editor = edit(`LIST(abc, ROUND({#${NAME}}))`);
    expect(editor.marked("error")).toEqual(["abc", "Name"]);
    expect(editor.chips()).toEqual(["Name:wrong"]);
    expect(editor.view.dom.getAttribute("aria-invalid")).toBe("true");

    const other = edit("1 + 2");
    const error = { code: "field_error", message: "Kreis" } as const;
    setErrors(other.view, [{ ...error, start: 5, end: 5 }]);
    expect(other.marked("error")).toEqual(["\u2002"]);
    setErrors(other.view, [{ ...error, start: 4, end: 5 }]);
    expect(other.marked("error")).toEqual(["2"]);
    other.type("3");
    expect(other.marked("error")).toEqual([]);
  });
});

describe("inserting", () => {
  it("replaces what was typed of a name", () => {
    const editor = edit();
    editor.type("ro");
    expect(cursorIn(editor.view.state)).toEqual({
      at: 2,
      before: "ro",
      isInText: false,
    });
    insertFunction(editor.view, "ROUND", { replace: 2 });
    expect([editor.text(), editor.at()]).toEqual(["ROUND()", 6]);
    editor.type("{Lief}");
    editor.select(11);
    insertField(editor.view, [SUPPLIER, REGION], { replace: 5 });
    expect(editor.text()).toBe("ROUND({Lieferant.Region})");
    expect(editor.at()).toBe(24);
    editor.undo();
    expect(editor.text()).toBe("ROUND({Lief})");
  });

  it("puts a function around what is selected and behind it when it takes nothing", () => {
    const editor = edit(`{#${PRICE}} + 1`);
    editor.select(0, 11);
    insertFunction(editor.view, "ROUND");
    expect([editor.text(), editor.at()]).toEqual(["ROUND({Preis} + 1)", 17]);
    editor.select(18);
    editor.type(" + ");
    insertFunction(editor.view, "TODAY");
    expect(editor.at()).toBe(editor.text().length);
    editor.select(0, 5);
    editor.type("a");
    editor.select(1);
    insertFunction(editor.view, "CEILING", { replace: 1 });
    expect(editor.text()).toBe("CEILING({Preis} + 1) + TODAY()");
    expect(editor.at()).toBe(8);
  });

  it("steps over a bracket that is closed already", () => {
    const type = (editor: ReturnType<typeof edit>) => {
      const { from, to } = editor.view.state.selection;
      return editor.view.someProp("handleTextInput", (handle) =>
        handle(editor.view, from, to, ")", () => editor.view.state.tr),
      );
    };
    const editor = edit("ROUND(SUM(1))");
    editor.select(11);
    expect(type(editor)).toBe(true);
    expect(editor.at()).toBe(12);
    expect(editor.text()).toBe("ROUND(SUM(1))");
    for (const [text, at] of [
      ["ROUND(SUM(1)", 11],
      ['ROUND("a)")', 8],
      ["ROUND(1)", 8],
    ] as const) {
      const other = edit(text);
      other.select(at);
      expect(type(other)).toBeFalsy();
    }
  });

  it("keeps values apart, each as a step of its own", () => {
    const editor = edit();
    insertField(editor.view, [PRICE]);
    insertField(editor.view, [STOCK]);
    insertText(editor.view, "summe");
    expect(editor.text()).toBe("{Preis} {Bestand} summe");
    editor.undo();
    editor.undo();
    expect(editor.text()).toBe("{Preis}");
  });

  it("knows when it stands in a text", () => {
    const editor = edit('"abc" & "de');
    const inText = (at: number) => {
      editor.select(at);
      return cursorIn(editor.view.state)!.isInText;
    };
    expect([0, 2, 5, 11].map(inText)).toEqual([false, true, false, true]);
  });
});
