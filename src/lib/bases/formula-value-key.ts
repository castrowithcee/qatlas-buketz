import type { FormulaInput } from "@/lib/formulas";

/** How the values of a preview travel to the browser. */

/** A value as it can leave the server. What may not be seen is left out. */
export type ShownInput = Exclude<FormulaInput, symbol>;

export const formulaValueKey = (entryId: string, fieldId: string) =>
  `${entryId} ${fieldId}`;
