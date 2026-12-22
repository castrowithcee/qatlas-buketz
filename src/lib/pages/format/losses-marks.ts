/** Underline and colors that are missing after a change. */

import { diffArrays } from "diff";
import { textsOf, type Item } from "./match-tree";
import type { Inline } from "./types";

type MarkKind = "underline" | "color";
/** What a text can have. Both colors count on their own. */
const FEATURES = ["underline", "text", "background"] as const;
type Feature = (typeof FEATURES)[number];
const kindOf = (feature: Feature): MarkKind =>
  feature === "underline" ? "underline" : "color";

interface Word {
  text: string;
  features: Feature[];
}
/** Neighbouring words with the same feature. */
interface Run {
  feature: Feature;
  text: string;
  words: number[];
}

/** Beyond this the words of two texts are not compared, and a mark has to stand on the same text as before. */
const MAX_DIFFERENCES = 100;

/** How often the whole page has a marked text, before and after. */
export class MarkedTexts {
  private readonly counts = new Map<string, number>();

  constructor(base: Item[], result: Item[]) {
    this.add(base, -1);
    this.add(result, 1);
  }

  private add(items: Item[], step: number) {
    for (const run of items.filter(isMarked).flatMap(runsIn)) {
      const key = keyOf(run);
      this.counts.set(key, (this.counts.get(key) ?? 0) + step);
    }
  }

  isMissing(run: Run): boolean {
    return (this.counts.get(keyOf(run)) ?? 0) < 0;
  }
}
const isMarked = (item: Item) =>
  textsOf(item).some((nodes) =>
    nodes.some((node) => featuresOf(node).length > 0),
  );
const runsIn = (item: Item) => runsOf(wordsOf(item));
const keyOf = ({ feature, text }: Run) => `${feature} ${text}`;

export function lostMarks(
  b: Item,
  r: Item | undefined,
  marked: MarkedTexts,
): MarkKind[] {
  if (b.own === r?.own || !isMarked(b)) return [];
  const was = wordsOf(b);
  const runs = runsOf(was);
  const is = r ? wordsOf(r) : [];
  const kept = keptWords(was, is);
  const keptAfter = new Set(kept?.values());

  return FEATURES.filter((feature) => {
    const own = runs.filter((run) => run.feature === feature);
    const hasPlainWord = own.some(({ words }) =>
      words.some((word) => {
        const now = is[kept?.get(word) ?? -1];
        return now && !now.features.includes(feature);
      }),
    );
    if (hasPlainWord) return true;
    // A mark whose text is gone was moved, or it now stands on another text of the block.
    const gone = own.filter(
      (run) =>
        !run.words.some((word) => kept?.has(word)) && marked.isMissing(run),
    );
    const others = kept
      ? runsOf(is).filter(
          (run) =>
            run.feature === feature &&
            !run.words.some((word) => keptAfter.has(word)),
        )
      : [];
    return gone.length > others.length;
  }).map(kindOf);
}

function wordsOf(item: Item): Word[] {
  return textsOf(item).flatMap((nodes) => [
    ...nodes.flatMap((node) =>
      textOf(node).map((text) => ({ text, features: featuresOf(node) })),
    ),
    { text: "\n", features: [] },
  ]);
}

const textOf = (node: Inline): string[] =>
  node.type === "text"
    ? (node.text.match(/[\p{L}\p{N}\p{M}]+|\s+|[^\p{L}\p{N}\p{M}\s]/gu) ?? [])
    : [node.type === "hardBreak" ? "\n" : JSON.stringify(node.attrs)];

function featuresOf(node: Inline): Feature[] {
  return (node.marks ?? []).flatMap((mark): Feature[] => {
    if (mark.type === "underline") return ["underline"];
    if (mark.type !== "color") return [];
    return (["text", "background"] as const).filter(
      (name) => mark.attrs && name in mark.attrs,
    );
  });
}

function runsOf(words: Word[]): Run[] {
  const runs: Run[] = [];
  for (const feature of FEATURES) {
    let run: Run | undefined;
    words.forEach(({ text, features }, index) => {
      if (!features.includes(feature)) {
        run = undefined;
        return;
      }
      if (!run) runs.push((run = { feature, text: "", words: [] }));
      run.text += text;
      // Space looks the same with a mark on it as without, apart from a background.
      if (text.trim() !== "") run.words.push(index);
    });
  }
  return runs;
}

/** For each word that is still there its place in the new text, `null` if the texts have too little in common. */
function keptWords(was: Word[], is: Word[]): Map<number, number> | null {
  const patch = diffArrays(
    was.map(({ text }) => text),
    is.map(({ text }) => text),
    { maxEditLength: MAX_DIFFERENCES },
  );
  if (!patch) return null;
  const kept = new Map<number, number>();
  let [left, right] = [0, 0];
  for (const { added, removed, count } of patch) {
    if (!added && !removed) {
      for (let step = 0; step < count; step++) {
        kept.set(left + step, right + step);
      }
    }
    if (!added) left += count;
    if (!removed) right += count;
  }
  return kept;
}
