import type { ReadValues } from "@/app/_ui/formula/result";
import {
  formulaValueKey,
  type ShownInput,
} from "@/lib/bases/formula-value-key";
import { UNAVAILABLE } from "@/lib/formulas";

type Answer = { timeZone: string; values: [string, ShownInput][] } | null;

/** The reader of the editor from what the server answers. What it left out may not be seen. */
export const readerOf =
  (load: (...args: Parameters<ReadValues>) => Promise<Answer>): ReadValues =>
  async (entryId, uses) => {
    const answer = await load(entryId, uses);
    if (!answer) throw new Error("The values of the entry are not there");
    const values = new Map(answer.values);
    return {
      entryId,
      timeZone: answer.timeZone,
      now: new Date(),
      read(entry, fieldId) {
        const value = values.get(formulaValueKey(entry, fieldId));
        return value === undefined ? UNAVAILABLE : value;
      },
    };
  };
