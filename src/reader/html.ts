import { parse, type DefaultTreeAdapterTypes } from "parse5";
import type { TextSink } from "./text";

const INVISIBLE = new Set([
  "head",
  "script",
  "style",
  "template",
  "noscript",
  "iframe",
  "noembed",
  "noframes",
]);
const BLOCK = new Set(
  "address article aside blockquote br caption dd details div dl dt figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol option p pre section summary table tr ul".split(
    " ",
  ),
);

export function readHtml(html: string, sink: TextSink): void {
  // An own stack: recursion would overflow on deeply nested input.
  const stack: (DefaultTreeAdapterTypes.ChildNode | string)[] = [
    ...parse(html).childNodes,
  ].reverse();
  while (stack.length > 0 && !sink.truncated) {
    const node = stack.pop()!;
    if (typeof node === "string") {
      sink.add(node);
    } else if (node.nodeName === "#text") {
      sink.add((node as DefaultTreeAdapterTypes.TextNode).value);
    } else if ("tagName" in node) {
      if (INVISIBLE.has(node.tagName)) continue;
      if (node.attrs.some((attr) => attr.name === "hidden")) continue;
      const block = BLOCK.has(node.tagName);
      if (block) sink.add("\n");
      const cell = node.tagName === "td" || node.tagName === "th";
      if (block || cell) stack.push(block ? "\n" : "\t");
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        stack.push(node.childNodes[i]!);
      }
    }
  }
}
