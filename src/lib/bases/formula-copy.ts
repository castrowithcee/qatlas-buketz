import type { PoolClient } from "pg";
import { copyFormula, loadFormula } from "@/lib/formulas";
import { schemaOf, type FormulaPlan } from "./formula-plan";
import { loadVisible } from "./formula-store";

/**
 * The formulas of a table for a copy of it with the fields named, those of links to the table itself
 * leading to the copy. What the actor may not see, or what depends on a field that is not copied, is
 * left out.
 */
export async function copyFormulas(
  client: PoolClient,
  tableId: string,
  fieldIds: string[],
): Promise<{
  leftOut: ReadonlySet<string>;
  /** copyOf tells the id of a copy. */
  copies: (copyOf: (id: string) => string) => FormulaPlan["writes"];
}> {
  const visible = await loadVisible(client, tableId);
  const byId = new Map(visible.map((field) => [field.id, field]));
  const place = { schema: schemaOf(visible), tableId };
  const isOwn = (id: string) => byId.get(id)?.tableId === tableId;
  const isOwnLink = (id: string) =>
    isOwn(id) && byId.get(id)!.link?.target?.tableId === tableId;
  /** Whether it is a field of the copy: over any other link a path leads to the table itself. */
  const isCopied = (id: string, via: string[]) =>
    isOwn(id) && via.every(isOwnLink);

  const kept = new Set(fieldIds);
  const own = visible.filter(
    ({ id, type }) => kept.has(id) && type === "formula",
  );
  const formulas = own.flatMap(({ id, formula }) => {
    const loaded = formula && loadFormula(formula.source, place);
    if (!formula || !loaded?.ok) return [];
    const copied = (copyOf: (id: string) => string) =>
      copyFormula(formula.source, place, (field, paths) => {
        const ways = new Set(paths.map((via) => isCopied(field, via)));
        // Both at once would need two fields in one place.
        if (ways.size !== 1) return null;
        return ways.has(true) ? copyOf(field) : field;
      });
    return copied((same) => same) === null
      ? []
      : [{ id, formula, uses: loaded.formula.uses, copied }];
  });
  const fitting = new Map(formulas.map((one) => [one.id, one]));
  for (const { id } of own) if (!fitting.has(id)) kept.delete(id);
  for (let before = -1; before !== kept.size;) {
    before = kept.size;
    for (const { id, uses } of fitting.values()) {
      const lacks = uses.some(
        ({ fieldId, via }) => isCopied(fieldId, via) && !kept.has(fieldId),
      );
      if (lacks) kept.delete(id);
    }
  }
  return {
    leftOut: new Set(fieldIds.filter((id) => !kept.has(id))),
    copies: (copyOf) =>
      formulas
        .filter(({ id }) => kept.has(id))
        .map(({ id, formula, uses, copied }) => ({
          ...formula,
          id: copyOf(id),
          // Of a field that is there already, so it gets no new one.
          version: 0,
          source: copied(copyOf)!,
          uses: [
            ...new Set(
              uses.map(({ fieldId, via }) =>
                isCopied(fieldId, via) ? copyOf(fieldId) : fieldId,
              ),
            ),
          ],
        })),
  };
}
