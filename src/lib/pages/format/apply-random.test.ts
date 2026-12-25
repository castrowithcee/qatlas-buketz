import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { applyMarkdown } from "./apply";
import { canonical } from "./canonical";
import type { Loss } from "./losses";
import { createRandom, randomPage } from "./random-page";
import type { Page, UnknownNode } from "./types";
import { checkPage } from "./validate";
import { pageToMarkdown } from "./write";

type Random = () => number;
const contentOf = (node: UnknownNode) => (node.content ?? []) as UnknownNode[];
const idOf = (node: UnknownNode) => node.attrs?.id as string | undefined;
const BLOCK_PARENTS = [
  "doc",
  "blockquote",
  "callout",
  "detailsContent",
  "column",
  "listItem",
  "taskItem",
];
/** What a deleted block of these types is reported as. */
const REPORTED = [
  "image",
  "file",
  "base",
  "board",
  "form",
  "button",
  "bookmark",
  "callout",
  "details",
  "columns",
];

interface Place {
  parent: UnknownNode;
  index: number;
}

/** Every place of a block that Markdown shows, those in unknown blocks left out. */
function placesIn(root: UnknownNode): Place[] {
  const places: Place[] = [];
  const visit = (parent: UnknownNode) =>
    contentOf(parent).forEach((node, index) => {
      if (BLOCK_PARENTS.includes(parent.type)) places.push({ parent, index });
      if (!["poll", "table"].includes(node.type)) visit(node);
    });
  visit(root);
  return places;
}

const added = (): UnknownNode => ({
  type: "paragraph",
  attrs: {},
  content: [{ type: "text", text: "Ganz frisch 4711" }],
});

/** Each changes one block of the page and names the IDs that may be different then. */
const CHANGES: Record<
  string,
  (place: Place, pick: () => Place | undefined) => (string | undefined)[] | null
> = {
  delete({ parent, index }) {
    const isFirst = parent.type.endsWith("Item") && index === 0;
    if (isFirst || (parent.type !== "doc" && contentOf(parent).length < 2)) {
      return null;
    }
    const [gone] = contentOf(parent).splice(index, 1);
    return idsIn(gone!);
  },
  add({ parent, index }) {
    contentOf(parent).splice(index + 1, 0, added());
    return [];
  },
  edit({ parent, index }) {
    const node = contentOf(parent)[index]!;
    if (node.type !== "paragraph" && node.type !== "heading") return null;
    if (
      contentOf(node).some(({ marks }) =>
        marks?.some(({ type }) => type === "glow"),
      )
    ) {
      return null;
    }
    node.content = [...contentOf(node), { type: "text", text: " mehr" }];
    return [idOf(node)];
  },
  move({ parent, index }, pick) {
    const isFirst = parent.type.endsWith("Item") && index === 0;
    if (isFirst || (parent.type !== "doc" && contentOf(parent).length < 2)) {
      return null;
    }
    const [node] = contentOf(parent).splice(index, 1);
    const other = pick();
    if (!other) return null;
    contentOf(other.parent).splice(other.index + 1, 0, node!);
    return [];
  },
};

function idsIn(node: UnknownNode): (string | undefined)[] {
  return [idOf(node), ...contentOf(node).flatMap(idsIn)];
}

const describeBlock = (node: UnknownNode): string =>
  JSON.stringify(node, (key, value) => (key === "id" ? undefined : value));

/** Compares both pages place by place. Equal neighbours may have changed their IDs, nothing tells them apart. */
function differences(
  expected: UnknownNode,
  actual: UnknownNode,
  repeated: Set<string>,
): string[] {
  const id = idOf(expected);
  const own = (node: UnknownNode) => ({
    ...node,
    attrs: { ...node.attrs, id: undefined },
    content: undefined,
  });
  const found: string[] = [];
  if (!isDeepStrictEqual(own(expected), own(actual)))
    found.push(`content ${id}`);
  if (id && idOf(actual) !== id && !repeated.has(describeBlock(expected))) {
    found.push(`id ${id} ${idOf(actual)}`);
  }
  const [a, b] = [contentOf(expected), contentOf(actual)];
  if (a.length !== b.length) found.push(`children ${id}`);
  else
    a.forEach((node, i) => found.push(...differences(node, b[i]!, repeated)));
  return found;
}

function repeatedBlocks(page: UnknownNode): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  const visit = (node: UnknownNode) => {
    const text = describeBlock(node);
    if (seen.has(text)) repeated.add(text);
    seen.add(text);
    contentOf(node).forEach(visit);
  };
  visit(page);
  return repeated;
}

function expectedLosses(node: UnknownNode): Loss[] {
  const id = idOf(node) ?? null;
  const { color, background, align } = node.attrs ?? {};
  const isText = node.type === "paragraph" || node.type === "heading";
  const isUnknown =
    node.type === "poll" ||
    node.type.startsWith("x ") ||
    contentOf(node).some(({ marks }) =>
      marks?.some(({ type }) => type === "glow"),
    );
  if (isUnknown) return [{ id, kind: "unsupported" }];
  return [
    ...(REPORTED.includes(node.type) ? [{ id, kind: node.type } as Loss] : []),
    ...(isText && (color || background || align)
      ? [{ id, kind: "style" } as Loss]
      : []),
    ...contentOf(node).flatMap(expectedLosses),
  ];
}

/** `null` if the change does not fit the page. */
function run(kind: string, random: Random): string[] | null {
  const base = canonical(randomPage(random)) as Page;
  const changed = structuredClone(base) as unknown as UnknownNode;
  const pick = (): Place | undefined => {
    const places = placesIn(changed);
    return places[Math.floor(random() * places.length)];
  };
  if (placesIn(changed).length < 2) return null;
  const place = pick()!;
  const block = contentOf(place.parent)[place.index]!;
  const before = describeBlock(block);
  const allowed = CHANGES[kind]!(place, pick);
  if (!allowed) return null;

  const markdown = pageToMarkdown(changed as unknown as Page);
  let result = applyMarkdown({ base, markdown });
  if (!result.ok && result.error.code === "content_would_be_lost") {
    if (kind !== "delete") return [JSON.stringify(result.error)];
    const { losses } = result.error;
    result = applyMarkdown({ base, markdown, allowLoss: losses });
    const missing = expectedLosses(block).filter(
      (loss) => !losses.some((it) => isDeepStrictEqual(it, loss)),
    );
    if (missing.length > 0) return missing.map((it) => JSON.stringify(it));
  }
  if (!result.ok) {
    const { code } = result.error;
    // Moving can nest too deep.
    return ["invalid_result", "too_deep"].includes(code) ? null : [code];
  }
  if (!checkPage(result.page).ok) return ["invalid"];
  const repeated = repeatedBlocks(base as unknown as UnknownNode);
  // One of several equal ones was edited, and nothing tells which.
  if (repeated.has(before)) repeated.add(describeBlock(block));
  const found = differences(
    canonical(changed),
    result.page as unknown as UnknownNode,
    repeated,
  );
  const names = result.changes
    .filter(({ change }) => change !== "added" && change !== "moved")
    .filter(({ id }) => !allowed.includes(id ?? undefined));
  return [
    ...found,
    ...(repeated.size === 0 ? names.map((it) => JSON.stringify(it)) : []),
  ];
}

describe("one random change leaves every other block as it is", () => {
  it.each(Object.keys(CHANGES))("%s", (kind) => {
    let count = 0;
    const failed: Record<number, string[]> = {};
    for (let seed = 10_000; count < 50; seed++) {
      const found = run(kind, createRandom(seed));
      if (found) count++;
      if (found?.length) failed[seed] = found;
    }
    expect(failed).toEqual({});
  });
});
