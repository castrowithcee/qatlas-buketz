/** A page for whoever sees it through a share alone, and nothing of what lies around it. */

import { WITHHELD } from "../format/html";
import { isObject, MARKS, NODES } from "../format/schema";
import type { Page } from "../format/types";
import { NO_TITLE } from "../format/write-inline";
import { hideIn } from "./hide-targets";
import type { Target } from "./targets";

type Node = Record<string, unknown>;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** What names an object of an instance, also of one with another host or inside of another address. */
const NAMES_OBJECT = new RegExp(
  `/(workspaces|api/v1/[a-z-]+)/${UUID}|[?&](ort|workspace)=${UUID}`,
  "i",
);

/**
 * Whether an address leads into this instance. `instance` is its public address. Doubtful ones do:
 * such an address holds the ID of a place, and its title is that of what it leads to.
 */
export function leadsInside(href: unknown, instance: string): boolean {
  if (typeof href !== "string" || href.startsWith("/")) return true;
  let plain = href;
  try {
    plain = decodeURIComponent(href);
  } catch {
    // Not encoded throughout.
  }
  if (NAMES_OBJECT.test(href) || NAMES_OBJECT.test(plain)) return true;
  const hostOf = (url: string) =>
    URL.parse(url)?.hostname.replace(/\.$/, "") || null;
  const host = hostOf(href);
  return host !== null && host === hostOf(instance);
}

const only = (attrs: Node, known: object | undefined) =>
  Object.fromEntries(
    Object.entries(attrs).filter(
      ([name]) => name === "id" || Object.hasOwn(known ?? {}, name),
    ),
  );

/**
 * The page without the IDs of the objects that are not in `visible`, with the note in
 * the place of every link into this instance, its words included, and of unknown nodes and
 * attributes only the type and the ID of the block.
 */
export function closePage(
  page: Page,
  visible: Target[],
  instance: string,
  note: Node = { type: "text", text: NO_TITLE },
): Page {
  const inside = (attrs: unknown) =>
    leadsInside(isObject(attrs) ? attrs.href : undefined, instance);

  /** Its address, if the text links into this instance. */
  function linkOf(node: unknown): unknown {
    if (!isObject(node) || !Array.isArray(node.marks)) return undefined;
    const link = node.marks.find((it) => isObject(it) && it.type === "link");
    return link && inside(link.attrs) ? (link.attrs?.href ?? "") : undefined;
  }

  function children(content: unknown[]): Node[] {
    return content.flatMap((node, index) => {
      if (!isObject(node)) return [];
      const link = linkOf(node);
      if (link === undefined) return [close(node)];
      // One link can run through several texts.
      return index > 0 && linkOf(content[index - 1]) === link
        ? []
        : [{ ...note }];
    });
  }

  function close(node: Node): Node {
    const { type, attrs, content, marks, text } = node;
    const spec = NODES.get(type as string);
    const own = isObject(attrs) ? attrs : {};
    if (type !== "text" && !spec) {
      return { type, ...(own.id !== undefined && { attrs: { id: own.id } }) };
    }
    if (type === "weblink" && inside(own)) {
      return { ...note };
    }
    if (
      type === "bookmark" &&
      (own.href !== undefined || own.title !== undefined) &&
      inside(own)
    ) {
      return {
        type: "paragraph",
        attrs: { id: own.id },
        content: [{ ...note }],
      };
    }
    return {
      type,
      ...(isObject(attrs) && { attrs: only(attrs, spec?.attrs) }),
      ...(Array.isArray(content) && { content: children(content) }),
      ...(type === "text" && { text }),
      ...(Array.isArray(marks) && {
        marks: marks.flatMap((mark) => {
          const known =
            isObject(mark) &&
            (mark.type === WITHHELD ? {} : MARKS.get(mark.type as string));
          if (!known) return [];
          return [
            {
              type: mark.type,
              ...(isObject(mark.attrs) && {
                attrs: only(mark.attrs, known.attrs),
              }),
            },
          ];
        }),
      }),
    };
  }

  const closed = {
    formatVersion: page.formatVersion,
    type: "doc",
    content: children(page.content ?? []),
  } as unknown as Page;
  hideIn(closed, visible);
  return closed;
}
