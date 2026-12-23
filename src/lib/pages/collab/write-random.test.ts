import { describe, expect, it } from "vitest";
import { canonical } from "../format/canonical";
import { createRandom, randomPage } from "../format/random-page";
import { NODES } from "../format/schema";
import type { Page, UnknownNode } from "../format/types";
import { checkPage } from "../format/validate";
import { pageToMarkdown } from "../format/write";
import { mergeWrite } from "./merge";
import { prepareWrite } from "./prepare";
import type { Source } from "./source";
import { digestOf } from "./state";
import {
  after,
  contentOf,
  nodesIn,
  pageOf,
  store,
  textOf,
  write,
} from "./test-page";

type Random = () => number;
const idOf = (node: UnknownNode) => node.attrs?.id as string;
const isUnknown = (node: UnknownNode) =>
  !NODES.has(node.type) ||
  contentOf(node).some(({ marks }) => marks?.some((it) => it.type === "glow"));

/** Between two characters, not inside of one. */
function cutText(random: Random, text: string): [string, string] {
  const characters = Array.from(text);
  const at = Math.floor(random() * (characters.length + 1));
  return [characters.slice(0, at).join(""), characters.slice(at).join("")];
}

/** Changes the page in a few places and leaves words with this name in it. */
function edit(random: Random, page: Page, name: string): Page {
  const next = structuredClone(page) as unknown as UnknownNode;
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
  const word = (n: number) => ` ${name}${n}w `;
  for (let n = 0; n < 1 + random() * 3; n++) {
    const parents = [next, ...nodesIn(next)].filter(
      ({ type }) =>
        type === "doc" ||
        ["blockquote", "callout", "detailsContent", "column"].includes(type),
    );
    const parent = pick(parents)!;
    const blocks = contentOf(parent);
    const index = Math.floor(random() * blocks.length);
    const text = pick(
      nodesIn(next).filter(
        (node) =>
          ["paragraph", "heading"].includes(node.type) && !isUnknown(node),
      ),
    );
    const step = random();
    if (step < 0.45 && text) {
      const content = contentOf(text);
      const at = Math.floor(random() * content.length);
      const node = content[at];
      const added: UnknownNode[] = [
        { type: "text", text: word(n) },
        ...(random() < 0.3
          ? [{ type: "mention", attrs: { account: `${name}${n}` } }]
          : []),
      ];
      if (node?.type === "text") {
        const [left, right] = cutText(random, node.text!);
        const parts = [left, right].map((it) => ({ ...node, text: it }));
        content.splice(at, 1, parts[0]!, ...added, parts[1]!);
      } else content.splice(at, 0, ...added);
      text.content = content.filter((it) => it.text !== "");
    } else if (step < 0.55 && text) {
      const node = pick(contentOf(text).filter((it) => it.type === "text"));
      const [left, right] = cutText(random, node?.text ?? "");
      if (node && left + right !== left) node.text = left || right;
      if (node && random() < 0.5) node.marks = [{ type: "bold" }];
    } else if (step < 0.75) {
      parent.content = blocks.toSpliced(index, 0, {
        type: random() < 0.5 ? "paragraph" : "heading",
        attrs: { id: `${name}${n}`.padEnd(12, "0"), level: 1 },
        content: [{ type: "text", text: word(n).trim() }],
      });
      const [added] = contentOf(parent).slice(index);
      if (added!.type === "paragraph") delete added!.attrs!.level;
    } else if (step < 0.9 && (blocks.length > 1 || parent === next)) {
      const [gone] = blocks.splice(index, 1);
      if (gone && random() < 0.6) next.content = [...contentOf(next), gone];
    } else if (text) {
      text.type = "heading";
      text.attrs = { ...text.attrs, level: 1 + Math.floor(random() * 6) };
    }
  }
  if (contentOf(next).length === 0) delete next.content;
  return canonical(next) as unknown as Page;
}

/** Text and attributes of a block without the blocks inside. */
const ownOf = (node: UnknownNode) =>
  digestOf({
    ...node,
    content: contentOf(node).filter(
      (child) => !child.attrs?.id && child.type !== "detailsContent",
    ),
  });
const byId = (page: Page) =>
  new Map(
    nodesIn(page)
      .filter((node) => node.attrs?.id)
      .map((node) => [idOf(node), node]),
  );
const wordsOf = (page: Page, name: string) =>
  textOf(page).match(new RegExp(`${name}\\d+w`, "g")) ?? [];

/** `null` if a write is not possible, such as one that nests too deep. */
function prepare(base: Source, page: Page, name: string, random: Random) {
  try {
    return write({ base, markdown: pageToMarkdown(edit(random, page, name)) });
  } catch (error) {
    if (/too_deep|too_complex/.test(String(error))) return null;
    throw error;
  }
}

function race(seed: number): "merged" | "conflict" | "skipped" {
  const random = createRandom(seed);
  let start = randomPage(random);
  while (nodesIn(start).length < 12) {
    start = randomPage(random);
  }
  const base = store(canonical(start).content);
  const page = pageOf(base);
  const a = prepare(base, page, "anna", random);
  const b = prepare(base, page, "bert", random);
  if (!a?.change || !b?.change || !b.plan) return "skipped";

  const current = after(base, a.change.update);
  const [pageA, pageB] = [
    pageOf(current),
    pageOf(after(base, b.change.update)),
  ];
  const result = mergeWrite({
    current,
    plan: b.plan,
    changedBlocks: a.change.blocks,
  });
  if (!result.ok) {
    expect(result.error.code).toMatch(/block_conflict|invalid_result/);
    return "conflict";
  }

  const next = pageOf(after(current, result.change.update));
  expect(pageOf({ format: 1, updates: [result.change.state] })).toEqual(next);
  expect(checkPage(next).ok).toBe(true);
  // Everything that either one has written is there.
  const words = [...wordsOf(pageA, "anna"), ...wordsOf(pageB, "bert")];
  for (const word of words) expect(textOf(next)).toContain(word);
  const [was, isA, isB, is] = [page, pageA, pageB, next].map(byId);
  for (const [id, node] of is!) {
    const [old, own, other] = [was!.get(id), isB!.get(id), isA!.get(id)];
    if (!old) continue;
    // What only one has changed looks as that one left it.
    const isChangedByA = ownOf(old) !== ownOf(other!);
    const isChangedByB = ownOf(old) !== ownOf(own!);
    if (!isChangedByA) expect(ownOf(node)).toBe(ownOf(own!));
    else if (!isChangedByB) expect(ownOf(node)).toBe(ownOf(other!));
    else expect(result.merged).toContain(id);
  }
  // Nothing is gone that nobody has deleted.
  for (const id of was!.keys()) {
    expect(is!.has(id)).toBe(isA!.has(id) && isB!.has(id));
  }
  for (const id of [...isA!.keys(), ...isB!.keys()]) {
    if (!was!.has(id)) expect(is!.has(id)).toBe(true);
  }
  return "merged";
}

/** More of them on demand: `ROUNDS=2000 npx vitest run <file>`. */
const ROUNDS = Number(process.env.ROUNDS ?? 25);

describe("two authors at the same time", () => {
  it(
    "lose nothing, or the later one is told",
    () => {
      const counts = { merged: 0, conflict: 0, skipped: 0 };
      for (let seed = 0; seed < ROUNDS; seed++) {
        try {
          counts[race(seed)]++;
        } catch (error) {
          throw new Error(`seed ${seed}: ${error}`, { cause: error });
        }
      }
      // Otherwise this would prove little.
      expect(counts.merged).toBeGreaterThan(ROUNDS / 3);
      expect(counts.conflict).toBeGreaterThan(0);
    },
    60_000 + 200 * ROUNDS,
  );

  it(
    "get back in one write what the markdown says",
    () => {
      for (let seed = 1_000; seed < 1_000 + ROUNDS / 2; seed++) {
        const random = createRandom(seed);
        const base = store(canonical(randomPage(random)).content);
        const edited = edit(random, pageOf(base), "anna");
        if (!checkPage(edited).ok) continue;
        const markdown = pageToMarkdown(edited);
        const result = prepareWrite({ base, markdown });
        if (!result.ok || !result.change) continue;
        const page = pageOf(after(base, result.change.update));
        expect(pageToMarkdown(page)).toBe(markdown);
      }
    },
    60_000 + 200 * ROUNDS,
  );
});
