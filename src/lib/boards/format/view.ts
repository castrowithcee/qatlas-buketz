/**
 * What an editor gets to see of the stored elements.
 *
 * Changes that are fine by themselves can leave links that do not fit together. They are repaired here and nowhere
 * else, as a pure function of what is stored: whoever has the same elements sees the same board, and because no
 * repair is sent, no two clients can keep answering each other.
 */

import {
  bindingOf,
  isSame,
  type BoardElement,
  type Fields,
  type Patch,
} from "./element";
import { compareOrder, repairOrder } from "./order";

export type BoundElement = { id: string; type: "arrow" | "text" };

/** What an element points to, so that the other end changes with it. */
function linksOf(element: BoardElement): string[] {
  const links = [
    element.containerId,
    element.frameId,
    bindingOf(element, "startBinding"),
    bindingOf(element, "endBinding"),
  ];
  return [...new Set(links.filter((id) => typeof id === "string"))];
}

const NONE: readonly string[] = [];

export class BoardView {
  /** From back to front. */
  private ordered: BoardElement[] = [];
  private readonly stored = new Map<string, BoardElement>();
  private readonly shown = new Map<string, BoardElement>();
  private readonly links = new Map<string, readonly string[]>();
  /** The other way round: which elements point to this one. */
  private readonly linked = new Map<string, Set<string>>();
  private repaired = new Map<string, string>();

  constructor(
    private readonly source: { get(id: string): BoardElement | undefined },
    ids: Iterable<string> = [],
  ) {
    this.update(ids);
  }

  get elements(): readonly BoardElement[] {
    return this.ordered;
  }

  get(id: string): BoardElement | undefined {
    return this.shown.get(id);
  }

  /** Reads these elements again. Gives the IDs of all that look different now or are gone. */
  update(ids: Iterable<string>): Set<string> {
    const affected = new Set<string>();
    const changed = new Set<string>();
    let isReordered = false;
    for (const id of ids) {
      const [before, after] = [this.stored.get(id), this.source.get(id)];
      if (!before && !after) continue;
      affected.add(id);
      if (after) this.stored.set(id, after);
      else {
        this.stored.delete(id);
        this.shown.delete(id);
        changed.add(id);
      }
      this.relink(id, after, affected);
      if (!before || !after) {
        this.linked.get(id)?.forEach((other) => affected.add(other));
        isReordered = true;
      } else if (before.index !== after.index) isReordered = true;
    }

    if (isReordered) {
      this.ordered = [...this.stored.values()].sort(compareOrder);
      const before = this.repaired;
      this.repaired = repairOrder(this.ordered);
      for (const id of [...before.keys(), ...this.repaired.keys()]) {
        if (before.get(id) !== this.repaired.get(id)) affected.add(id);
      }
    }
    for (const id of affected) {
      const stored = this.stored.get(id);
      if (!stored) continue;
      const next = this.show(stored);
      if (!isSame(this.shown.get(id), next)) changed.add(id);
      this.shown.set(id, next);
    }
    if (changed.size > 0 || isReordered) {
      this.ordered = this.ordered.map(({ id }) => this.shown.get(id)!);
    }
    return changed;
  }

  /**
   * A change of the order counts on the indexes that are shown. So those that were only repaired in
   * the view are written along with it, and with nothing else.
   */
  withOrder(patches: Patch[]): Patch[] {
    if (this.repaired.size === 0) return patches;
    if (!patches.some(({ set }) => set && "index" in set)) return patches;
    const known = new Set(patches.map(({ id }) => id));
    const repairs = [...this.repaired]
      .filter(([id]) => !known.has(id))
      .map(([id, index]) => ({ id, set: { index } }));
    return [...patches, ...repairs];
  }

  private relink(
    id: string,
    after: BoardElement | undefined,
    affected: Set<string>,
  ) {
    const before = this.links.get(id) ?? NONE;
    const links = after ? linksOf(after) : NONE;
    if (isSame(before, links)) return;
    for (const target of before) this.linked.get(target)?.delete(id);
    for (const target of links) {
      const from = this.linked.get(target) ?? new Set();
      this.linked.set(target, from.add(id));
    }
    if (links.length > 0) this.links.set(id, links);
    else this.links.delete(id);
    for (const target of [...before, ...links]) {
      affected.add(target);
      // Of several texts in a container only one is its label.
      for (const other of this.linked.get(target) ?? []) {
        if (this.stored.get(other)?.type === "text") affected.add(other);
      }
    }
  }

  private labelOf(id: string): string | undefined {
    let label: string | undefined;
    for (const other of this.linked.get(id) ?? []) {
      const from = this.stored.get(other)!;
      if (from.type !== "text" || from.containerId !== id) continue;
      if (label === undefined || other < label) label = other;
    }
    return label;
  }

  private show(stored: BoardElement): BoardElement {
    const { id, containerId, frameId } = stored;
    const isGone = (target: unknown) =>
      typeof target === "string" && !this.stored.has(target);
    const set: Fields = {};
    if (
      typeof containerId === "string" &&
      (isGone(containerId) || this.labelOf(containerId) !== id)
    ) {
      set.containerId = null;
    }
    if (isGone(frameId)) set.frameId = null;
    for (const name of ["startBinding", "endBinding"] as const) {
      if (isGone(bindingOf(stored, name))) set[name] = null;
    }
    const index = this.repaired.get(id);
    if (index) set.index = index;

    const label = this.labelOf(id);
    const bound: BoundElement[] = label ? [{ type: "text", id: label }] : [];
    for (const other of [...(this.linked.get(id) ?? [])].sort()) {
      const from = this.stored.get(other)!;
      if (
        from.type === "arrow" &&
        (bindingOf(from, "startBinding") === id ||
          bindingOf(from, "endBinding") === id)
      ) {
        bound.push({ type: "arrow", id: other });
      }
    }
    set.boundElements = bound.length > 0 ? bound : null;
    return { ...stored, ...set };
  }
}

/** All elements of a board as they are shown, from back to front. */
export function viewOf(
  elements: Iterable<BoardElement>,
): readonly BoardElement[] {
  const stored = new Map<string, BoardElement>();
  for (const element of elements) stored.set(element.id, element);
  return new BoardView(stored, stored.keys()).elements;
}
