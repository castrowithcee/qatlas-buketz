/**
 * Markdown of a source must not name objects of Qatlas One: an ID its author wrote into a directive
 * would refer to, mention or show something foreign. Such directives become the text they are.
 */

import type { Nodes, Root } from "mdast";
import { parseMarkdown } from "@/lib/pages/format/parser";
import { REFERENCE_KINDS } from "@/lib/pages/format/types";

const WITH_IDS = new Set([
  "ref",
  "mention",
  "image",
  "file",
  "base",
  "app",
  "board",
  "form",
  "button",
  "unsupported",
]);
/** Each pass only finds what stood inside the attributes of one before. */
const MAX_PASSES = 4;

/** Every node, without recursion because marks may be nested thousands of times. */
export function walk(
  tree: Root,
  visit: (node: Nodes, parent: Nodes | null) => void,
) {
  const stack: [Nodes, Nodes | null][] = [[tree, null]];
  while (stack.length > 0) {
    const [node, parent] = stack.pop()!;
    visit(node, parent);
    if ("children" in node) {
      for (let index = node.children.length - 1; index >= 0; index--) {
        stack.push([node.children[index]!, node]);
      }
    }
  }
}

/** Directives of the source that could carry an ID. */
export function idDirectives(source: string, tree = parseMarkdown(source)) {
  const found: { start: number; values: string[] }[] = [];
  walk(tree, (node) => {
    if (
      node.type !== "textDirective" &&
      node.type !== "leafDirective" &&
      node.type !== "containerDirective"
    ) {
      return;
    }
    // A container of these names is read as text, only its content counts.
    if (node.type === "containerDirective") return;
    const attributes = node.attributes ?? {};
    const isBookmark =
      node.name === "bookmark" &&
      REFERENCE_KINDS.some((kind) => Object.hasOwn(attributes, kind));
    if (!WITH_IDS.has(node.name) && !isBookmark) return;
    const { start, end } = node.position!;
    // Without brackets and braces it is plain text such as `a:file`.
    if (end.offset! - start.offset! === node.name.length + 1) return;
    found.push({
      start: start.offset!,
      values: Object.values(attributes).map((value) => value ?? ""),
    });
  });
  return found;
}

/** The whole text as a code block, where nothing is read at all. */
export function asCode(source: string): string {
  let length = 2;
  for (const [run] of source.matchAll(/`+/g)) {
    length = Math.max(length, run.length);
  }
  const fence = "`".repeat(length + 1);
  return `${fence}markdown\n${source}\n${fence}\n`;
}

/** Takes text with line feeds only. Throws `LimitError`. */
export function neutralizeDirectives(source: string): string {
  let text = source;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const found = idDirectives(text).sort((a, b) => a.start - b.start);
    if (found.length === 0) return text;
    let result = "";
    let done = 0;
    for (const { start } of found) {
      for (let at = start; text[at] === ":"; at++) {
        result += text.slice(done, at) + "\\";
        done = at;
      }
    }
    text = result + text.slice(done);
  }
  return asCode(source);
}
