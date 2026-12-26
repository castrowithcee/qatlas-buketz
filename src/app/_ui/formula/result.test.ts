// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  checkFormula,
  loadFormula,
  UNAVAILABLE,
  type FieldUse,
  type FormulaContext,
} from "@/lib/formulas";
import { EXAMPLE_CONTEXT, EXAMPLE_TABLE } from "@/lib/formulas/example";
import { analyse } from "./analysis";
import { createFormulaEditor } from "./create-editor";
import {
  chooseFormat,
  EntryValues,
  numberFormatOf,
  outcomeOf,
  typeLabel,
} from "./result";
import { fromStored } from "./stored-range";

const formulaOf = (text: string) => {
  const checked = checkFormula(text, EXAMPLE_TABLE);
  if (!checked.ok) throw new Error(checked.errors[0]!.message);
  return checked.formula;
};
const outcome = (
  text: string,
  format?: Parameters<typeof outcomeOf>[3],
  context: FormulaContext = EXAMPLE_CONTEXT,
) => outcomeOf(formulaOf(text), true, context, format);

describe("outcome", () => {
  it("shows a number as calculated or in the chosen format", () => {
    const text = (formula: string, format?: Parameters<typeof outcomeOf>[3]) =>
      outcome(formula, format);
    expect(text("{Preis} * {Bestand}")).toEqual({
      status: "value",
      text: "100,00\u00a0€",
    });
    expect(text("{Preis} * 2", { kind: "plain" })).toMatchObject({
      text: "25",
    });
    // The share, so 0.15 is 15 %.
    expect(text("{Rabatt}")).toMatchObject({ text: "15\u00a0%" });
    expect(text("0.5", { kind: "percent" })).toMatchObject({
      text: "50\u00a0%",
    });
    expect(text("{Bestellungen.Betrag}", { kind: "plain" })).toMatchObject({
      text: "100, 50",
    });
    expect(text("{Name}", { kind: "percent" })).toMatchObject({
      text: "Schraube M8",
    });
  });

  it("tells apart why there is no value", () => {
    const price = formulaOf("{Preis} / 0");
    expect(outcomeOf(null, true, EXAMPLE_CONTEXT).status).toBe("none");
    expect(outcomeOf(price, false, null).status).toBe("no-entry");
    expect(outcomeOf(price, true, null).status).toBe("loading");
    expect(outcomeOf(price, true, "failed").status).toBe("failed");
    expect(outcome("{Notiz}")).toEqual({ status: "value", text: "" });
    expect(
      outcome("{Preis}", null, { ...EXAMPLE_CONTEXT, read: () => UNAVAILABLE })
        .status,
    ).toBe("hidden");
    expect(outcome("{Preis} / 0")).toMatchObject({
      status: "error",
      error: { start: 10, end: 11 },
    });
  });

  it("names types", () => {
    const label = (text: string) => typeLabel(formulaOf(text).type!);
    expect(label("{Bestellungen.Betrag}")).toBe("Liste: Zahl");
    expect(label("NOW()")).toBe("Datum mit Uhrzeit");
    expect(label("{Aktiv}")).toBe("Ja/Nein");
  });

  it("goes back to the calculated format and to the one from before", () => {
    const euro = { kind: "currency", currency: "EUR" } as const;
    const dollar = { kind: "currency", currency: "USD" } as const;
    const plain = { kind: "plain" } as const;
    expect(numberFormatOf(formulaOf("{Bestellungen.Betrag}").type)).toEqual(
      euro,
    );
    expect(numberFormatOf(formulaOf("{Name}").type)).toBeNull();
    expect(chooseFormat("currency", dollar, null)).toBeNull();
    expect(chooseFormat("currency", plain, null)).toEqual(euro);
    expect(chooseFormat("currency", plain, dollar)).toBe(dollar);
    expect(chooseFormat("percent", dollar, null)).toEqual({ kind: "percent" });
  });
});

describe("values of an entry", () => {
  const use = (fieldId: string): FieldUse => ({
    tableId: "articles",
    fieldId,
    via: [],
  });
  const [a, b] = [use("a"), use("b")];
  /** Answers when it is told to. */
  function reader() {
    const asked: {
      uses: string[];
      answer: (name?: string) => Promise<void>;
      fail: () => Promise<void>;
    }[] = [];
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve));
    const read = vi.fn(
      (entryId: string, uses: FieldUse[]) =>
        new Promise<FormulaContext>((resolve, reject) =>
          asked.push({
            uses: uses.map(({ fieldId }) => fieldId),
            answer: (name = "") => {
              resolve({ ...EXAMPLE_CONTEXT, entryId: `${entryId}${name}` });
              return settle();
            },
            fail: () => {
              reject(new Error());
              return settle();
            },
          }),
        ),
    );
    return { read, asked };
  }

  it("asks once, and again only for what is missing", async () => {
    const values = new EntryValues();
    const { read, asked } = reader();
    const changed = vi.fn();
    values.subscribe(changed);
    values.ask("1", [a], read);
    values.ask("1", [a], read);
    expect(asked).toHaveLength(1);
    expect(values.get("1", [a])).toBeNull();
    await asked[0]!.answer();
    expect(values.get("1", [a])).toMatchObject({ entryId: "1" });
    values.ask("1", [], read);
    expect(asked).toHaveLength(1);
    values.ask("1", [b], read);
    expect(asked[1]!.uses).toEqual(["a", "b"]);
    // What is known stays in use.
    expect(values.get("1", [a])).toMatchObject({ entryId: "1" });
    expect(values.get("1", [b])).toBeNull();
    expect(changed).toHaveBeenCalled();
  });

  it("drops an answer that a later one has overtaken", async () => {
    const values = new EntryValues();
    const { read, asked } = reader();
    values.ask("1", [a], read);
    values.ask("1", [b], read);
    await asked[1]!.answer(" new");
    await asked[0]!.answer(" old");
    expect(values.get("1", [a, b])).toMatchObject({ entryId: "1 new" });
    values.ask("2", [a], read);
    expect(values.get("2", [a])).toBeNull();
  });

  it("tells about a failure and tries again when that is wanted", async () => {
    const values = new EntryValues();
    const { read, asked } = reader();
    values.ask("1", [a], read);
    await asked[0]!.fail();
    expect(values.get("1", [a])).toBe("failed");
    values.ask("1", [a], read);
    expect(asked).toHaveLength(1);
    values.ask("1", [a], read, true);
    expect(values.get("1", [a])).toBeNull();
    await asked[1]!.answer();
    expect(values.get("1", [a])).toMatchObject({ entryId: "1" });
  });
});

describe("errors about the stored text", () => {
  it("are found in the one with names", () => {
    const { stored } = formulaOf(
      'LET(x, {Lieferant.Region}, x & "{Preis}" & {Preis} / 0)',
    );
    const editor = createFormulaEditor({
      element: document.createElement("div"),
      stored,
      place: EXAMPLE_TABLE,
      label: "Formel",
    });
    const analysis = analyse(editor.state.doc, EXAMPLE_TABLE);
    editor.destroy();
    const { text } = analysis.written;
    const shown = (start: number, end: number) => {
      const range = fromStored(stored, analysis, { start, end });
      return text.slice(range.start, range.end);
    };
    expect(shown(0, stored.length)).toBe(text);
    expect(shown(stored.length - 2, stored.length - 1)).toBe("0");
    const at = stored.indexOf("{#");
    const end = stored.indexOf(", x &");
    expect(shown(at, end)).toBe("{Lieferant.Region}");
    expect(shown(at + 3, at + 9)).toBe("{Lieferant.Region}");
    expect(loadFormula(stored, EXAMPLE_TABLE).ok).toBe(true);
  });
});
