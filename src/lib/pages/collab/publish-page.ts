/** A page for everybody on the internet, and nothing of what is not public with it. */

import type { PublicBaseContent } from "@/lib/bases/public-format";
import { publicBudget } from "@/lib/bases/public-budget";
import { WITHHELD, type PublicBase } from "../format/html";
import { childPlace, isObject, NODES } from "../format/schema";
import type { Page } from "../format/types";
import { closePage, leadsInside } from "./close-page";
import {
  baseBlockKey,
  baseBlockOf,
  type BaseBlock,
  type Target,
} from "./targets";

/** In the place of everything that is not public, whatever it is. */
export const NOT_PUBLIC = "Nicht öffentlich";
/** In the place of a file that the virus scan has not released. */
export const NOT_RELEASED = "Diese Datei ist gerade nicht verfügbar";

export interface Publication {
  /** The public address of this instance. */
  instance: string;
  /** Files of the page that are public as soon as the virus scan releases them. */
  notReleased: string[];
  /** What blocks with exactly this base and view show. Every other base is hidden. */
  bases?: (BaseBlock & {
    name: string;
    table: string;
    content: PublicBaseContent;
  })[];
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
function targetOf(node: Node): string | null {
  const { type, attrs } = node;
  const { account, file, kind, target } = isObject(attrs) ? attrs : {};
  switch (type) {
    case "mention":
      return `account ${account}`;
    case "image":
    case "file":
      return `file ${file}`;
    case "base": {
      const block = baseBlockOf(node);
      return `shown base ${block && baseBlockKey(block)}`;
    }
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
  { instance, notReleased, bases = [] }: Publication,
): Page {
  const shown = new Set([
    ...visible.map(({ kind, id }) => `${kind} ${id}`),
    ...bases.map((base) => `shown base ${baseBlockKey(base)}`),
  ]);
  const waiting = new Set(notReleased.map((id) => `file ${id}`));
  /** As the blocks that stay name them. */
  const shownBases: Target[] = [];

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
      if (node.type === "base") {
        const { base } = node.attrs as { base: string };
        shownBases.push({ kind: "base", id: base });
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
  return closePage(
    published,
    [...visible, ...shownBases],
    instance,
    marked(NOT_PUBLIC),
  );
}

/**
 * What a block shows of its base, without the addresses that lead into this instance. To be asked for each block
 * of the page in its order, because all of them share what a page may show.
 */
export function publicBaseIn({
  instance,
  bases = [],
}: Publication): (block: Node) => PublicBase | undefined {
  const known = new Map(bases.map((base) => [baseBlockKey(base), base]));
  const fitting = publicBudget();
  const isInside = (one: object | null) =>
    one !== null &&
    "href" in one &&
    typeof one.href === "string" &&
    leadsInside(one.href, instance);
  const hidden = { withheld: NOT_PUBLIC };
  return (node) => {
    const block = baseBlockOf(node);
    const base = block && known.get(baseBlockKey(block));
    if (!base) return undefined;
    const content = fitting(base.content);
    return {
      name: base.name,
      table: base.table,
      content: {
        ...content,
        groups: content.groups.map((group) => ({
          name: isInside(group) ? hidden : group.name,
          rows: group.rows.map((row) =>
            row.map((cell) => (isInside(cell) ? hidden : cell)),
          ),
        })),
      },
    };
  };
}
