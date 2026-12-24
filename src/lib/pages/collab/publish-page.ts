/** A page for everybody on the internet, and nothing of what is not public with it. */

import { WITHHELD } from "../format/html";
import { childPlace, isObject, NODES } from "../format/schema";
import type { Page } from "../format/types";
import { closePage } from "./close-page";
import type { Target } from "./targets";

/** In the place of everything that is not public, whatever it is. */
export const NOT_PUBLIC = "Nicht öffentlich";
/** In the place of a file that the virus scan has not released. */
export const NOT_RELEASED = "Diese Datei ist gerade nicht verfügbar";

export interface Publication {
  /** The public address of this instance. */
  instance: string;
  /** Files of the page that are public as soon as the virus scan releases them. */
  notReleased: string[];
}

type Node = Record<string, unknown>;

const marked = (text: string): Node => ({
  type: "text",
  text,
  marks: [{ type: WITHHELD }],
});

/**
 * The nodes that hold content of their own and stand for nothing else. Named one by one, so that a
 * new kind of node is hidden until somebody has thought about what it tells.
 */
const OWN = new Set([
  "blockquote",
  "bulletList",
  "callout",
  "codeBlock",
  "column",
  "columns",
  "details",
  "detailsContent",
  "detailsSummary",
  "hardBreak",
  "heading",
  "horizontalRule",
  "listItem",
  "orderedList",
  "paragraph",
  "table",
  "tableCell",
  "tableHeader",
  "tableRow",
  "taskItem",
  "taskList",
  // Checked by its address.
  "weblink",
]);

/** The kind and ID of what a node stands for, null for one that holds content of its own. */
function targetOf({ type, attrs }: Node): string | null {
  const { account, file, base, kind, target } = isObject(attrs) ? attrs : {};
  switch (type) {
    case "mention":
      return `account ${account}`;
    case "image":
    case "file":
      return `file ${file}`;
    case "base":
      return `base ${base}`;
    case "reference":
      return `${kind} ${target}`;
    case "bookmark":
      return kind === undefined && target === undefined
        ? null
        : `${kind} ${target}`;
    default:
      return OWN.has(type as string) ? null : "unknown";
  }
}

/**
 * Like `closePage`, but whatever is not in `visible` is gone as a whole, with its kind and the texts
 * stored beside it, and so is every node that this version does not know.
 */
export function publishPage(
  page: Page,
  visible: Target[],
  { instance, notReleased }: Publication,
): Page {
  const shown = new Set(visible.map(({ kind, id }) => `${kind} ${id}`));
  const waiting = new Set(notReleased.map((id) => `file ${id}`));

  function noteOf(node: Node): string | null {
    if (node.type === "text") return null;
    if (!NODES.has(node.type as string)) return NOT_PUBLIC;
    const target = targetOf(node);
    if (target === null || shown.has(target)) return null;
    return waiting.has(target) ? NOT_RELEASED : NOT_PUBLIC;
  }

  /** A stored note would pass for one of these: only publishPage sets them. */
  const unmarked = (node: Node): Node =>
    Array.isArray(node.marks)
      ? {
          ...node,
          marks: node.marks.filter(
            (mark) => !(isObject(mark) && mark.type === WITHHELD),
          ),
        }
      : node;

  const publish = (content: unknown[], isInline: boolean): Node[] =>
    content.filter(isObject).map((stored) => {
      const node = unmarked(stored);
      const note = noteOf(node);
      if (note !== null) {
        const text = marked(note);
        return isInline ? text : { type: "paragraph", content: [text] };
      }
      return Array.isArray(node.content)
        ? {
            ...node,
            content: publish(
              node.content,
              childPlace(node, "block") === "inline",
            ),
          }
        : node;
    });

  const published = {
    ...page,
    content: publish(page.content ?? [], false),
  } as unknown as Page;
  return closePage(published, visible, instance, marked(NOT_PUBLIC));
}
