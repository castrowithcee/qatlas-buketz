/** From the simple input of an agent to complete elements. The result are patches for the document. */

import { Draft, isLinear, Refused, type DrawError } from "./draft";
import { drawSchema } from "./draw-input";
import { isSame, parseElement, type Patch } from "./element";
import { MAX_ELEMENTS, MAX_ELEMENTS_PER_WRITE } from "./limits";
import { keysBetween } from "./order";
import type { BoardView } from "./view";

export { drawSchema, type DrawInput } from "./draw-input";

export type DrawResult =
  | {
      ok: true;
      patches: Patch[];
      /** The ID of each new element that has a name of its own in the call. */
      refs: Record<string, string>;
    }
  | {
      ok: false;
      error: DrawError;
      /** The field, ID or name that is wrong. */
      at?: string;
    };

/** Takes the board as it is shown. The patches go to the document as they are. */
export function draw(
  view: BoardView,
  input: unknown,
  newId: () => string = () => crypto.randomUUID(),
): DrawResult {
  const parsed = drawSchema.safeParse(input);
  if (!parsed.success) {
    const at = parsed.error.issues[0]?.path.join(".");
    return { ok: false, error: "invalid_input", at };
  }
  const { add = [], change = [], remove = [] } = parsed.data;
  if (add.length + change.length + remove.length > MAX_ELEMENTS_PER_WRITE) {
    return { ok: false, error: "too_many_elements" };
  }

  const draft = new Draft(view.elements, newId);
  const before = new Map(draft.elements);
  try {
    remove.forEach((name) => draft.remove(name));
    const named = add.map((values) => {
      const id = newId();
      if (values.ref !== undefined) {
        if (draft.refs.has(values.ref)) {
          throw new Refused("duplicate_ref", values.ref);
        }
        draft.refs.set(values.ref, id);
      }
      return { values, id };
    });
    // Arrows last: they need the shapes they point to, wherever these stand in the call.
    for (const linear of [false, true]) {
      for (const { values, id } of named) {
        if (isLinear(values) === linear) draft.add(values, id);
      }
    }
    change.forEach((values) => draft.change(values));

    if (
      draft.elements.size > MAX_ELEMENTS &&
      draft.elements.size > before.size
    ) {
      return { ok: false, error: "board_too_large" };
    }

    // New elements go on top, in the order of the call with each label above its shape.
    const order = named.flatMap(({ id }) => {
      const label = draft.labelOf(id);
      return label ? [id, label.id] : [id];
    });
    const top = view.elements.at(-1)?.index as string | undefined;
    const rest = draft.added.filter((id) => !order.includes(id));
    const all = [...order, ...rest].filter((id) => draft.elements.has(id));
    keysBetween(top ?? null, null, all.length).forEach((index, n) =>
      draft.set(all[n]!, { index }),
    );

    const patches: Patch[] = [];
    for (const id of before.keys()) {
      if (!draft.elements.has(id)) patches.push({ id, set: null });
    }
    for (const [id, element] of draft.elements) {
      const old = before.get(id);
      if (old === element) continue;
      const checked = parseElement(element);
      if (!checked.ok) throw new Refused("invalid_element", checked.reason);
      const next = checked.element;
      if (!old) {
        patches.push({ id, set: next, whole: next });
        continue;
      }
      const names = new Set([...Object.keys(old), ...Object.keys(next)]);
      const set = Object.fromEntries(
        [...names]
          .filter((name) => !isSame(old[name], next[name]))
          .map((name) => [name, next[name]]),
      );
      if (Object.keys(set).length > 0) patches.push({ id, set });
    }
    return {
      ok: true,
      patches: view.withOrder(patches),
      refs: Object.fromEntries(draft.refs),
    };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { ok: false, error: error.error, at: error.at };
  }
}
