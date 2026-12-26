import type { NumberFormat } from "@/lib/bases/fields";
import {
  calculateFormula,
  formatFormulaValue,
  type FieldUse,
  type Formula,
  type FormulaContext,
  type FormulaError,
  type FormulaScalarType,
  type FormulaType,
} from "@/lib/formulas";

/** What a formula results in for an entry, and the values that takes. */

/**
 * Loads what `uses` lists for an entry. It gives a field in percent as its share, so 0.05 for 5 %, and UNAVAILABLE for
 * what may not be seen.
 */
export type ReadValues = (
  entryId: string,
  uses: FieldUse[],
) => Promise<FormulaContext>;

const keysOf = (uses: FieldUse[]) =>
  uses.map(({ fieldId, via }) => [...via, fieldId].join());

type Known = {
  /** Everything that was asked for, so that an answer covers those before it. */
  uses: Map<string, FieldUse>;
  asked: number;
  answered: number;
  covers: Set<string>;
  context: FormulaContext | null;
  hasFailed: boolean;
};

/** The values that are known by now, for each entry. */
export class EntryValues {
  private readonly entries = new Map<string, Known>();
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Null as long as they are not there. */
  get(entryId: string, uses: FieldUse[]): FormulaContext | "failed" | null {
    const known = this.entries.get(entryId);
    if (!known) return null;
    const { context, covers, hasFailed } = known;
    if (context && keysOf(uses).every((key) => covers.has(key))) return context;
    return hasFailed ? "failed" : null;
  }

  /** Loads what is missing. What has failed is only asked for again when that is wanted, or together with more. */
  ask(entryId: string, uses: FieldUse[], read: ReadValues, isAgain = false) {
    let known = this.entries.get(entryId);
    if (!known) {
      known = {
        uses: new Map(),
        asked: 0,
        answered: 0,
        covers: new Set(),
        context: null,
        hasFailed: false,
      };
      this.entries.set(entryId, known);
    }
    const entry = known;
    const isNew = keysOf(uses).some((key) => !entry.uses.has(key));
    if (entry.asked > 0 && !isNew && !(isAgain && entry.hasFailed)) return;
    for (const use of uses) entry.uses.set(keysOf([use])[0]!, use);
    const covers = new Set(entry.uses.keys());
    const number = ++entry.asked;
    entry.hasFailed = false;
    this.tell();
    read(entryId, [...entry.uses.values()]).then(
      (context) => {
        if (number < entry.answered) return;
        Object.assign(entry, { answered: number, covers, context });
        this.tell();
      },
      () => {
        // A later one covers it.
        if (number < entry.asked) return;
        entry.hasFailed = true;
        this.tell();
      },
    );
  }

  private tell() {
    for (const listener of this.listeners) listener();
  }
}

export type Outcome =
  /** There is no formula to calculate. */
  | { status: "none" }
  | { status: "no-entry" }
  | { status: "loading" }
  | { status: "failed" }
  /** It depends on something that may not be seen. */
  | { status: "hidden" }
  | { status: "error"; error: FormulaError }
  /** The text is empty when the value is. */
  | { status: "value"; text: string };

export function outcomeOf(
  formula: Formula | null,
  hasEntry: boolean,
  context: FormulaContext | "failed" | null,
  format: NumberFormat | null = null,
): Outcome {
  if (!formula) return { status: "none" };
  if (!hasEntry) return { status: "no-entry" };
  if (context === null) return { status: "loading" };
  if (context === "failed") return { status: "failed" };
  const result = calculateFormula(formula, context);
  if (result.status === "unavailable") return { status: "hidden" };
  if (result.status === "error") return result;
  const type = formattedAs(formula.type, format);
  const text = formatFormulaValue(result.value, type, context.timeZone);
  return { status: "value", text };
}

const itemOf = (type: FormulaType | null): FormulaScalarType | null =>
  type?.kind === "list" ? type.of : type;

/** How the numbers of a type are shown, null for everything else. */
export function numberFormatOf(type: FormulaType | null): NumberFormat | null {
  const item = itemOf(type);
  return item?.kind === "number" ? item.format : null;
}

function formattedAs(type: FormulaType | null, format: NumberFormat | null) {
  if (!type || !format || !numberFormatOf(type)) return type;
  const number = { kind: "number", format } as const;
  return type.kind === "list"
    ? ({ kind: "list", of: number } as const)
    : number;
}

/** What was chosen: the one from before, or null when it says the same as the calculated one. */
export function chooseFormat(
  kind: NumberFormat["kind"],
  calculated: NumberFormat | null,
  before: NumberFormat | null,
): NumberFormat | null {
  if (kind === before?.kind) return before;
  if (kind === calculated?.kind) return null;
  return kind === "currency" ? { kind, currency: "EUR" } : { kind };
}

const TYPE_LABELS = {
  text: "Text",
  number: "Zahl",
  boolean: "Ja/Nein",
} as const;

export function typeLabel(type: FormulaType): string {
  if (type.kind === "list") return `Liste: ${typeLabel(type.of)}`;
  if (type.kind === "date") return type.time ? "Datum mit Uhrzeit" : "Datum";
  return TYPE_LABELS[type.kind];
}
