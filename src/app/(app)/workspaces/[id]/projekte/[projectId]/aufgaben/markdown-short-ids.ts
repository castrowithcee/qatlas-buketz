import type { Nodes, Parents, PhrasingContent, Root } from "mdast";
import type { TargetTitle } from "@/lib/pages/content-titles";
import {
  cutAtShortIds,
  shortIdLink,
  type TextRun,
} from "@/lib/pages/format/short-ids";

/** They are part of a line, what stands in them continues a word. */
const IN_LINE = new Set(["emphasis", "strong", "delete", "textDirective"]);
/** Those that are a link, a name or code already. */
const TAKEN = new Set(["ref", "web", "mention", "code"]);

/**
 * Makes links of the short ids that lead to a task the reader sees. After `showFormats`, which turns the source of
 * what it does not know into text.
 */
export function showShortIds(tree: Root, titles: TargetTitle[]) {
  const links = new Map(
    titles.flatMap((it) =>
      it.kind === "short_id" ? [[it.id, shortIdLink(it)] as const] : [],
    ),
  );
  if (links.size === 0) return;
  const runs: TextRun[] = [];
  /** Where the text of a run stands. */
  const places = new Map<number, { parent: Parents; node: Nodes }>();

  // A stack instead of recursion, because marks may be nested thousands of times.
  const waiting: { node: Nodes; parent: Parents; isPlain: boolean }[] = [
    { node: tree, parent: tree, isPlain: true },
  ];
  while (waiting.length > 0) {
    const { node, parent, isPlain } = waiting.pop()!;
    if (node.type === "text") {
      places.set(runs.length, { parent, node });
      runs.push({ text: node.value, isPlain });
    } else if (node.type === "inlineCode") {
      runs.push({ text: node.value, isPlain: false });
    } else {
      const isLink = node.type === "link" || node.type === "linkReference";
      if (!isLink && !IN_LINE.has(node.type)) {
        runs.push({ text: "\n", isPlain: false });
      }
      if (!("children" in node)) continue;
      const isFree =
        !isLink && !(node.type === "textDirective" && TAKEN.has(node.name));
      for (const child of node.children.toReversed()) {
        waiting.push({
          node: child,
          parent: node,
          isPlain: isPlain && isFree,
        });
      }
    }
  }

  const changed = new Map<Parents, Map<Nodes, PhrasingContent[]>>();
  for (const [run, pieces] of cutAtShortIds(runs, (id) => links.get(id))) {
    const { parent, node } = places.get(run)!;
    const instead = pieces.map(({ text: value, link }): PhrasingContent => {
      const text = { type: "text" as const, value };
      if (!link) return text;
      const { href, title, ...look } = link;
      return {
        type: "link",
        url: href,
        title,
        data: { hProperties: { "data-own": "", ...look } },
        children: [text],
      };
    });
    const known = changed.get(parent) ?? new Map<Nodes, PhrasingContent[]>();
    changed.set(parent, known.set(node, instead));
  }
  for (const [parent, instead] of changed) {
    parent.children = parent.children.flatMap(
      (child) => instead.get(child) ?? [child],
    ) as never;
  }
}
