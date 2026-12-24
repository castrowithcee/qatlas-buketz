import { MAX_FORMULA_CHAIN } from "./limits";

/** A field that is calculated from others: a formula or a lookup. */
export type CalculatedField = {
  fieldId: string;
  /** Every field that it reads, of its own and of other tables. Any others may be among them. */
  reads: Iterable<string>;
};

export type CalculationOrder =
  | { ok: true; order: string[] }
  | {
      ok: false;
      /** They need each other in a circle, or too many of them in a row. */
      problem: "cycle" | "too_deep";
      /** The ids of the fields, each one reads the next. The last of a circle reads the first. */
      fieldIds: string[];
    };

/**
 * An order in which every field comes after those it reads. A circle between fields counts even
 * when it leads over links, because which entries are linked can change at any time.
 */
export function orderCalculations(
  fields: Iterable<CalculatedField>,
): CalculationOrder {
  const reads = new Map<string, string[]>();
  for (const field of fields) reads.set(field.fieldId, [...field.reads]);
  /** How many fields in a row it stands on, itself included. */
  const heights = new Map<string, number>();
  const order: string[] = [];
  for (const first of reads.keys()) {
    if (heights.has(first)) continue;
    const path = [{ fieldId: first, next: 0, height: 1 }];
    const onPath = new Set([first]);
    while (path.length > 0) {
      const current = path.at(-1)!;
      const needed = reads.get(current.fieldId)![current.next++];
      if (needed === undefined) {
        path.pop();
        onPath.delete(current.fieldId);
        heights.set(current.fieldId, current.height);
        order.push(current.fieldId);
        const above = path.at(-1);
        if (above) above.height = Math.max(above.height, current.height + 1);
        continue;
      }
      if (onPath.has(needed)) {
        const ids = path.map(({ fieldId }) => fieldId);
        return {
          ok: false,
          problem: "cycle",
          fieldIds: ids.slice(ids.indexOf(needed)),
        };
      }
      const height = heights.get(needed);
      if (height !== undefined) {
        current.height = Math.max(current.height, height + 1);
      } else if (reads.has(needed)) {
        path.push({ fieldId: needed, next: 0, height: 1 });
        onPath.add(needed);
      }
    }
  }
  for (const [deepest, height] of heights) {
    if (height <= MAX_FORMULA_CHAIN) continue;
    const fieldIds = [deepest];
    for (let left = height - 1; left > 0; left--) {
      const last = reads.get(fieldIds.at(-1)!)!;
      fieldIds.push(last.find((id) => heights.get(id) === left)!);
    }
    return { ok: false, problem: "too_deep", fieldIds };
  }
  return { ok: true, order };
}
