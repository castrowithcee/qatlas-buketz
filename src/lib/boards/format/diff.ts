/** What differs between two states of a board, element by element and field by field. */

import { complete } from "./defaults";
import {
  changedFields,
  isSame,
  withoutEditorFields,
  type BoardElement,
  type Patch,
} from "./element";
import { repairOrder } from "./order";

type Elements = Pick<ReadonlyMap<string, BoardElement>, "get">;

export const byId = (elements: Iterable<BoardElement>) =>
  new Map([...elements].map((element) => [element.id, element]));

/** What leads from some elements to others. */
export function patchesBetween(
  from: Iterable<BoardElement>,
  to: Iterable<BoardElement>,
): Patch[] {
  const gone = byId(from);
  const patches: Patch[] = [];
  for (const element of to) {
    const { id } = element;
    const before = gone.get(id);
    gone.delete(id);
    if (!before) {
      patches.push({ id, set: element, whole: element });
      continue;
    }
    const set = withoutEditorFields(changedFields(before, element));
    if (Object.keys(set).length > 0) patches.push({ id, set });
  }
  return [...patches, ...[...gone.keys()].map((id) => ({ id, set: null }))];
}

/**
 * What the author of a file has changed in the board it was written from, which comes as it is shown.
 * A default counts the same whether it is written or not. The elements lie in the order of the file.
 */
export function patchesOfFile(
  shown: Iterable<BoardElement>,
  file: readonly BoardElement[],
): Patch[] {
  const order = repairOrder(file);
  return patchesBetween(
    [...shown].map(complete),
    file.map((element) => {
      const index = order.get(element.id);
      return complete(index ? { ...element, index } : element);
    }),
  );
}

export interface ElementConflict {
  id: string;
  /** Null when the element itself is gone. */
  field: string | null;
}

/** Where others have changed since `base` what the patches change too. Who comes last must have seen it. */
export function conflictsOf(
  patches: readonly Patch[],
  base: Elements,
  current: Elements,
): ElementConflict[] {
  return patches.flatMap(({ id, set }): ElementConflict[] => {
    const before = base.get(id);
    if (!before) return [];
    const now = current.get(id);
    if (!now) return set ? [{ id, field: null }] : [];
    return Object.keys(changedFields(before, now))
      .filter((name) => !set || (name in set && !isSame(set[name], now[name])))
      .map((field) => ({ id, field }));
  });
}

export interface BoardComparison {
  added: { id: string; type: string }[];
  removed: { id: string; type: string }[];
  changed: { id: string; type: string; fields: string[] }[];
}

export function compareElements(
  from: Iterable<BoardElement>,
  to: Iterable<BoardElement>,
): BoardComparison {
  const [before, after] = [byId(from), byId(to)];
  const result: BoardComparison = { added: [], removed: [], changed: [] };
  for (const { id, set, whole } of patchesBetween(
    before.values(),
    after.values(),
  )) {
    const { type } = (after.get(id) ?? before.get(id))!;
    if (whole) result.added.push({ id, type });
    else if (!set) result.removed.push({ id, type });
    else result.changed.push({ id, type, fields: Object.keys(set) });
  }
  return result;
}
