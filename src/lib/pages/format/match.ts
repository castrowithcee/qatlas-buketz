/** Finds for the blocks of a changed Markdown the blocks they were before. */

import { commonSequence, longestIncreasing } from "./match-sequence";
import { familyOf, pairSimilar } from "./match-similar";
import { descendants, shownId, type Item, type Keys } from "./match-tree";
import { readAlone, readsAsStored } from "./read-back";
import { NODES } from "./schema";
import { PLACEHOLDER, type UnknownNode } from "./types";
import type { SchemaName } from "./validate";

export interface MatchInput {
  /** Roots of trees with the same keys. */
  base: Item;
  draft: Item;
  keys: Keys;
  schema: SchemaName;
  /**
   * The blocks of the page that are not part of `base`, by their ID. Those that Markdown only names come with their
   * node, because only they can be copied from a placeholder.
   */
  outside: Map<string, UnknownNode | null>;
}

/** Each equal block inside of a changed container is a vote for so many containers at most. */
const MAX_VOTES = 8;

export class Matcher {
  /** For a block of the draft the one it was before. */
  readonly before = new Map<Item, Item>();
  /** For `::unsupported` with a repeated ID the block to copy. */
  readonly copies = new Map<Item, UnknownNode>();
  /** Blocks of the draft with the same Markdown as before, although it does not read as what is stored. */
  readonly verbatim = new Set<Item>();
  /** `::unsupported` that names no such block. */
  readonly unknown: Item[] = [];

  private readonly after = new Map<Item, Item>();
  /** Copies and what is new in them. They never take an ID away from the original. */
  private readonly fresh = new Set<Item>();
  /** Pairs that are not equal, whose children are compared one after the other. */
  private readonly changed: [Item, Item][] = [];
  private compared = 0;
  /** Whether the converter got a block wrong, see `read-back.ts`. */
  private isDoubtful = false;
  private readonly baseItems: Item[];
  private readonly baseByKey = new Map<number, Item[]>();
  private readonly draftItems: Item[];

  constructor(private readonly input: MatchInput) {
    this.baseItems = descendants(input.base);
    this.draftItems = descendants(input.draft);
    for (const item of this.baseItems) {
      const equal = this.baseByKey.get(item.key);
      if (equal) equal.push(item);
      else this.baseByKey.set(item.key, [item]);
    }
    this.linkChanged(input.base, input.draft);
    this.matchIds();
    this.compareChanged();
    this.matchElsewhere(({ key }) => key);
    this.matchElsewhere(targetOf);
    for (let index = 0; index < this.changed.length; index++) {
      for (const [from, to] of this.gaps(...this.changed[index]!)) {
        const pairs = pairSimilar(from.filter(hasText), to.filter(hasText));
        for (const [b, d] of pairs) this.linkChanged(b, d);
      }
      this.compareChanged();
    }
    this.matchPlaceholders();
  }

  private isLeft(d: Item): boolean {
    return !this.before.has(d) && !this.fresh.has(d);
  }

  private link(b: Item, d: Item) {
    this.before.set(d, b);
    this.after.set(b, d);
  }

  private linkChanged(b: Item, d: Item) {
    this.link(b, d);
    this.changed.push([b, d]);
  }

  /** For blocks with the same key, whose children are the same one by one. */
  private linkEqual(b: Item, d: Item) {
    if (this.after.has(b) || !this.isLeft(d)) return;
    this.link(b, d);
    b.children.forEach((child, index) =>
      this.linkEqual(child, d.children[index]!),
    );
  }

  /** Step 1: the ID in a directive. The first place in the document has it, every other one is a copy. */
  private matchIds() {
    const { outside } = this.input;
    const byId = new Map<string, Item>();
    for (const item of this.baseItems) if (item.id) byId.set(item.id, item);
    for (const d of this.draftItems) {
      const named = byId.get(d.id ?? "");
      // A directive cannot take the ID of a block that shows none, because that block may still be there.
      const b =
        named && (shownId(named, false) || named.type === d.type)
          ? named
          : undefined;
      const isKnown = b !== undefined || outside.has(d.id ?? "");
      if (d.type === PLACEHOLDER && d.id !== undefined) {
        const source =
          b?.type === PLACEHOLDER ? b.node : (outside.get(d.id) ?? undefined);
        if (!source) this.unknown.push(d);
        else if (b && !this.after.has(b)) this.link(b, d);
        else this.copy(source, d);
      } else if (b && !this.after.has(b)) this.linkChanged(b, d);
      else if (isKnown || this.fresh.has(d.parent!)) this.fresh.add(d);
    }
  }

  private copy(source: UnknownNode, d: Item) {
    this.copies.set(d, source);
    this.fresh.add(d);
  }

  /** Step 2: equal content in the same order, from the outside to the inside. */
  private compareChanged() {
    for (; this.compared < this.changed.length; this.compared++) {
      const [b, d] = this.changed[this.compared]!;
      if (this.isDoubtful && this.restore(b, d)) continue;
      const pairs = commonSequence(
        // Pairs that are known already are equal to each other and to nothing else.
        b.children.map((child) =>
          this.after.has(child) ? -1 - child.index : child.key,
        ),
        d.children.map((child) => {
          const known = this.before.get(child);
          if (known?.parent === b) return -1 - known.index;
          return this.isLeft(child) ? child.key : NaN;
        }),
      );
      for (const [from, to] of pairs) {
        this.linkEqual(b.children[from]!, d.children[to]!);
      }
      if (b === this.input.base) this.checkConverter();
      if (this.isDoubtful) this.restoreChildren(b, d);
      for (const [from, to] of this.gaps(b, d)) this.pairContainers(from, to);
    }
  }

  /** Pairs containers that share the most, so that what stayed in them is found there first. */
  private pairContainers(from: Item[], to: Item[]) {
    const containers = from.filter(hasBlocks);
    const drafts = to.filter((d) => hasBlocks(d) && !this.isElsewhere(d));
    if (containers.length === 0 || drafts.length === 0) return;
    const byKey = this.indexInside(containers);
    const places = new Map(containers.map((b, index) => [b, index]));
    const votes = drafts.flatMap((d, index) =>
      [...this.countShared(d, places, byKey)]
        .filter(([b]) => familyOf(b) === familyOf(d))
        .map(([b, share]) => {
          const isSame = b.type === d.type;
          const distance = Math.abs(places.get(b)! - index);
          return { b, d, isSame, share, distance };
        }),
    );
    votes.sort(
      (x, y) =>
        Number(y.isSame) - Number(x.isSame) ||
        y.share - x.share ||
        x.distance - y.distance,
    );
    for (const { b, d } of votes) {
      if (!this.after.has(b) && !this.before.has(d)) this.linkChanged(b, d);
    }
  }

  /** Whether an equal container is waiting at another place, to be found in step 3. */
  private isElsewhere(d: Item): boolean {
    const equal = this.baseByKey.get(d.key) ?? [];
    return equal.some((b) => !this.after.has(b));
  }

  private indexInside(containers: Item[]): Map<number, Item[]> {
    const byKey = new Map<number, Item[]>();
    for (const container of containers) {
      for (const { key } of descendants(container)) {
        const list = byKey.get(key) ?? [];
        if (list.length < MAX_VOTES && list.at(-1) !== container) {
          byKey.set(key, [...list, container]);
        }
      }
    }
    return byKey;
  }

  /**
   * How much of `d` was in each container. Every block directly in `d` counts as much as another, so that a large one
   * that was moved here does not outvote those that were here. An item is known by its first line.
   */
  private countShared(
    d: Item,
    containers: Map<Item, number>,
    byKey: Map<number, Item[]>,
  ): Map<Item, number> {
    const shares = new Map<Item, number>();
    for (const child of d.children) {
      const isLine = familyOf(d) === "item" && child.index === 0;
      const weight = (isLine ? 2 : 1) / child.size;
      const vote = (b: Item) => shares.set(b, (shares.get(b) ?? 0) + weight);
      for (const inner of [child, ...descendants(child)]) {
        const known = this.before.get(inner);
        if (known) {
          let b: Item | undefined = known;
          while (b && !containers.has(b)) b = b.parent;
          if (b) vote(b);
        } else if (this.isLeft(inner)) byKey.get(inner.key)?.forEach(vote);
      }
    }
    return shares;
  }

  /** Step 3: equal content anywhere, the largest blocks first, so that they stay whole. */
  private matchElsewhere(keyOf: (item: Item) => unknown) {
    const byKey = new Map<unknown, Item[]>();
    // Reversed, so that the first one is taken from the end.
    for (const b of this.baseItems.toReversed()) {
      const key = this.after.has(b) ? undefined : keyOf(b);
      if (key === undefined) continue;
      const list = byKey.get(key);
      if (list) list.push(b);
      else byKey.set(key, [b]);
    }
    const left = this.draftItems.filter((d) => this.isLeft(d));
    for (const d of left.toSorted((x, y) => y.size - x.size)) {
      const list = byKey.get(keyOf(d));
      while (list?.length && this.after.has(list.at(-1)!)) list.pop();
      const b = list?.at(-1);
      if (!b || !this.isLeft(d)) continue;
      if (b.key === d.key) this.linkEqual(b, d);
      else this.linkChanged(b, d);
    }
  }

  /** Children without a match, in groups between the same two neighbours. */
  private gaps(b: Item, d: Item): [Item[], Item[]][] {
    const known = d.children.flatMap((child) => {
      const match = this.before.get(child);
      return match?.parent === b ? [[match.index, child.index]] : [];
    });
    const order = longestIncreasing(known.map(([index]) => index!));
    const ends = order.map((index) => known[index]!);
    ends.push([b.children.length, d.children.length]);
    let [fromB, fromD] = [0, 0];
    const result: [Item[], Item[]][] = [];
    for (const [untilB, untilD] of ends) {
      const from = b.children
        .slice(fromB, untilB)
        .filter((child) => !this.after.has(child));
      const to = d.children
        .slice(fromD, untilD)
        .filter((child) => this.isLeft(child));
      if (from.length > 0 && to.length > 0) result.push([from, to]);
      [fromB, fromD] = [untilB! + 1, untilD! + 1];
    }
    return result;
  }

  /** Placeholders without an ID are the same if they show the same. More of them than before are copies. */
  private matchPlaceholders() {
    for (const d of this.draftItems) {
      if (d.type !== PLACEHOLDER || d.id !== undefined) continue;
      if (this.before.has(d)) continue;
      const source = this.baseItems.find(({ own }) => own === d.own);
      if (source) this.copy(source.node, d);
      else this.unknown.push(d);
    }
  }

  /** One look at everything that seems changed. Only if that finds a fault the blocks are read one by one. */
  private checkConverter() {
    const { base, keys, schema } = this.input;
    const suspects = base.children.filter(
      (child) => this.after.get(child)?.key !== child.key,
    );
    this.isDoubtful =
      suspects.length > 0 && !readsAsStored(suspects, keys, schema);
  }

  private restore(b: Item, d: Item): boolean {
    if (!b.parent) return false;
    const { keys, schema } = this.input;
    const read = readAlone(b, keys, schema);
    if (read?.length !== 1 || !isSame(read[0]!, d)) return false;
    this.keep(b, d);
    return true;
  }

  private restoreChildren(b: Item, d: Item) {
    const { keys, schema } = this.input;
    for (const child of b.children) {
      if (this.after.has(child)) continue;
      const read = readAlone(child, keys, schema);
      if (!read?.length) continue;
      const start = d.children.findIndex((_, index) =>
        read.every((item, step) => {
          const other = d.children[index + step];
          return other && this.isLeft(other) && isSame(item, other);
        }),
      );
      if (start === -1) continue;
      const [first, ...rest] = d.children.slice(start, start + read.length);
      d.children.splice(start + 1, rest.length);
      d.children.forEach((item, index) => (item.index = index));
      for (const item of rest) {
        for (const each of [item, ...descendants(item)]) this.fresh.add(each);
      }
      this.link(child, first!);
      this.keep(child, first!);
    }
  }

  private keep(b: Item, d: Item) {
    this.verbatim.add(d);
    for (const inner of descendants(d)) this.fresh.add(inner);
    for (const inner of descendants(b)) this.after.set(inner, d);
  }
}

const isSame = (a: Item, b: Item) =>
  a.key === b.key && shownId(a, true) === shownId(b, true);
const hasBlocks = (item: Item) => item.children.length > 0;
/** The others have nothing that could be similar. */
const hasText = ({ type }: Item) => {
  const content = NODES.get(type)?.content;
  return content !== undefined && content !== "none";
};

/** What a block without text stands for. One that names the same is the same block, whatever else changed. */
function targetOf({ type, node }: Item): string | undefined {
  const { file, base, app, board, kind, target, href } = node.attrs ?? {};
  if (type === "form" || type === "button") {
    const { form, field, entry } = node.attrs ?? {};
    return JSON.stringify([type, base, form, field, entry]);
  }
  if (!["image", "file", "base", "app", "board", "bookmark"].includes(type)) {
    return;
  }
  return JSON.stringify([type, file, base, app, board, kind, target, href]);
}
