// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { FormulaSchema, type FormulaField } from "@/lib/formulas";
import { EXAMPLE_FIELDS, EXAMPLE_TABLE } from "@/lib/formulas/example";
import { createFormulaEditor } from "./create-editor";
import { formulaState } from "./state";
import {
  choiceAt,
  choiceGroups,
  insertChoice,
  scopeAt,
  suggestionsAt,
} from "./suggest";

const { tableId } = EXAMPLE_TABLE;
const idOf = (name: string) =>
  EXAMPLE_FIELDS.find((it) => it.name === name)!.id;
const placeWith = (
  change: (field: FormulaField) => FormulaField | FormulaField[],
) => ({ tableId, schema: new FormulaSchema(EXAMPLE_FIELDS.flatMap(change)) });

const open: (() => void)[] = [];
afterEach(() => {
  for (const close of open.splice(0)) close();
});

/** Types a formula. */
function typed(text: string, place = EXAMPLE_TABLE) {
  const editor = createFormulaEditor({
    element: document.createElement("div"),
    stored: "",
    place,
    label: "Formel",
  });
  open.push(() => editor.destroy());
  const { view } = editor;
  for (const sign of text) view.dispatch(view.state.tr.insertText(sign));
  return {
    view,
    text: () => formulaState(view.state).analysis.written.text,
    found: (fieldId: string | null = null) =>
      suggestionsAt(view.state, fieldId)?.choices ?? [],
  };
}
const labels = (text: string, place = EXAMPLE_TABLE, fieldId?: string) =>
  typed(text, place)
    .found(fieldId)
    .map(({ label }) => label);

describe("suggestions", () => {
  it("puts what is written like that first, and fields before functions", () => {
    expect(labels("Lief")).toEqual([
      "Lieferdatum",
      "Lieferant",
      "Lieferant.Name",
      "Lieferant.Region",
      "Lieferant.E-Mail",
    ]);
    expect(labels("1 + su").slice(0, 2)).toEqual(["SUBSTITUTE", "SUM"]);
    expect(labels("sum")[0]).toBe("SUM");
    expect(labels("Reg")).toEqual([
      "REGEX_MATCH",
      "REGEX_EXTRACT",
      "REGEX_REPLACE",
      "Lieferant.Region",
    ]);
  });

  it("finds functions by German words, with and without accents", () => {
    expect(labels("wenn")[0]).toBe("IF");
    expect(labels("summe")).toEqual(["SUM"]);
    expect(labels("Länge")).toEqual(["LEN"]);
    expect(labels("lange")).toEqual(["LEN"]);
    expect(typed("zusammenz").found()[0]!.detail).toBe("zusammenzählen");
  });

  it("offers fields alone behind a brace, also without a letter", () => {
    const all = labels("{");
    expect(all.slice(0, 3)).toEqual(["Name", "Preis", "Bestand"]);
    expect(all).toContain("Bestellungen.Betrag");
    expect(labels("{wenn")).toEqual([]);
    expect(labels("{Angelegt a")).toEqual(["Angelegt am"]);
  });

  it("goes on behind a dot, also further links and behind a chip", () => {
    const behind = ["Lieferant.Name", "Lieferant.Region", "Lieferant.E-Mail"];
    for (const text of ["Lieferant.", "{Lieferant.", "{Lieferant}."]) {
      expect(labels(text)).toEqual(behind);
    }
    expect(labels("{Lieferant}.Re")).toEqual(["Lieferant.Region"]);
    expect(labels("{Preis}.")).toEqual([]);
    const place = placeWith((field) =>
      field.name === "Region"
        ? [
            field,
            {
              ...EXAMPLE_FIELDS.find(({ name }) => name === "Lieferant")!,
              id: "00000000-0000-4000-8000-000000000099",
              tableId: "suppliers",
              name: "Konzern",
            },
          ]
        : field,
    );
    expect(labels("Lieferant.Konzern.Reg", place)[0]).toBe(
      "Lieferant.Konzern.Region",
    );
    const { view, text, found } = typed("{Lieferant.Konzern}.Re", place);
    insertChoice(view, found()[0]!, suggestionsAt(view.state, null)!.replace);
    expect(text()).toBe("{Lieferant.Konzern.Region}");
  });

  it("leaves out the own field and what is hidden or deleted, and keeps those of one name", () => {
    expect(labels("Pre", EXAMPLE_TABLE, idOf("Preis"))).not.toContain("Preis");
    const place = placeWith((field) =>
      field.name === "Preis"
        ? { ...field, state: "deleted" }
        : field.name === "Bestand"
          ? { ...field, state: "hidden" }
          : field.name === "Notiz"
            ? { ...field, name: "Rabatt" }
            : field,
    );
    const all = labels("{", place);
    expect(all).not.toContain("Preis");
    expect(all).not.toContain("Bestand");
    expect(all.filter((label) => label === "Rabatt")).toHaveLength(2);
  });

  it("has nothing within quotes, for a number and for the name of a variable", () => {
    expect(labels('"Pre')).toEqual([]);
    expect(labels("12")).toEqual([]);
    expect(labels("LET(pre")).toEqual([]);
    expect(labels("LET(preis2, 1, pre")).toContain("preis2");
  });

  it("takes the place of what was typed", () => {
    for (const [start, end] of [
      ["1 + Pre", "1 + {Preis}"],
      ["1 + {Pre", "1 + {Preis}"],
      ["1 + Lieferant.Reg", "1 + {Lieferant.Region}"],
      ["1 + runden", "1 + ROUND()"],
      ["LET(netto, 1, net", "LET(netto, 1, netto"],
    ] as const) {
      const { view, text } = typed(start);
      const { choices, replace } = suggestionsAt(view.state, null)!;
      insertChoice(view, choices[0]!, replace);
      expect(text()).toBe(end);
    }
  });
});

describe("variables", () => {
  const at = (text: string) =>
    scopeAt(text.replace("|", ""), text.indexOf("|")).variables;

  it("can be used behind their value, up to the end of their LET", () => {
    expect(at("LET(a, |1, b, 2, a)")).toEqual([]);
    expect(at("LET(a, 1, b, |2, a)")).toEqual(["a"]);
    expect(at("LET(a, 1, b, 2, |a)")).toEqual(["b", "a"]);
    expect(at("LET(a, 1, a) + |")).toEqual([]);
  });

  it("are known in brackets, within each other and in a formula that is not whole", () => {
    expect(at("LET(a, ROUND(1, 2), SUM(1, |")).toEqual(["a"]);
    expect(at("LET(a, 1, LET(b, a, IF(b, |")).toEqual(["b", "a"]);
    expect(at("LET(a, LET(b, 1, b), |")).toEqual(["a"]);
    expect(at('LET(a, "LET(x, 1, ", |')).toEqual(["a"]);
    expect(at("SUM(a, 1, |")).toEqual([]);
  });
});

describe("the list of everything", () => {
  it("has groups for fields, each link and the functions", () => {
    const { fields, functions, best } = choiceGroups(
      EXAMPLE_TABLE,
      null,
      ["netto"],
      "",
    );
    expect(fields.map(({ name }) => name)).toEqual([
      "Felder",
      "Über Lieferant",
      "Über Bestellungen",
    ]);
    expect(fields[1]!.choices.map(({ label }) => label)).toEqual([
      "Name",
      "Region",
      "E-Mail",
    ]);
    expect(functions.at(-1)!.choices.map(({ label }) => label)).toEqual([
      "netto",
      "LET",
    ]);
    expect(best).toBeNull();
  });

  it("is searched in names, words and groups", () => {
    const { fields, functions } = choiceGroups(EXAMPLE_TABLE, null, [], "Reg");
    expect(fields.map(({ name }) => name)).toEqual(["Über Lieferant"]);
    expect(functions.map(({ name }) => name)).toEqual(["Text"]);
    const dates = choiceGroups(EXAMPLE_TABLE, null, [], "Datum");
    expect(
      dates.functions.find(({ name }) => name === "Datum")!.choices.length,
    ).toBeGreaterThan(20);
    expect(choiceGroups(EXAMPLE_TABLE, null, [], "runden").best).toBe("ROUND");
    expect(choiceGroups(EXAMPLE_TABLE, null, [], "xyz").fields).toEqual([]);
  });
});

describe("what stands at the cursor", () => {
  it.each([
    ["ROUND({Preis}", "Preis"],
    ["ROUND({Preis}, ", "ROUND"],
    ["ROUND(SUM(1), 2", "ROUND"],
    ["ROUND(SUM(1)", "SUM"],
    ["ROUND((1 + ", "ROUND"],
    ["LET(a, 1, a", "a"],
    ["1 + ", undefined],
  ])("of %s is %s", (text, label) => {
    expect(choiceAt(typed(text).view.state)?.label).toBe(label);
  });
});
