import { replaceByText, toJson } from "@/lib/import/pages/archive-targets";
import type { Target } from "@/lib/pages/collab";
import { isObject } from "@/lib/pages/format/schema";
import type { Page, UnknownNode } from "@/lib/pages/format/types";
import { visitTargets } from "@/lib/pages/format/visit-targets";

export type Relinking = {
  /** The id that stands for the object from now on, null when it is to become a text or an image without a file. */
  target: (target: Target) => string | null;
  /** The address to stand there from now on. */
  address: (href: string) => string;
};

/** Without the people that a text mentions: they belong to the original. */
function rewrite(
  nodes: unknown[],
  address: Relinking["address"],
): UnknownNode[] {
  const withAddress = <T extends Record<string, unknown>>(it: T): T =>
    isObject(it.attrs) && typeof it.attrs.href === "string"
      ? { ...it, attrs: { ...it.attrs, href: address(it.attrs.href) } }
      : it;
  return (
    nodes.filter(isObject) as (UnknownNode & Record<string, unknown>)[]
  ).flatMap((node) => {
    if (node.type === "mention") return [];
    const { content, marks } = node;
    return [
      {
        ...withAddress(node),
        ...(Array.isArray(marks) && {
          marks: marks.map((mark) => withAddress({ ...mark })),
        }),
        ...(Array.isArray(content) && { content: rewrite(content, address) }),
      },
    ];
  });
}

export function relinkPage(
  { content = [], ...rest }: Page,
  { target, address }: Relinking,
): Page {
  const page: Page = { ...rest, content: rewrite(content, address) };
  visitTargets(page.content!, (place) => {
    const { node, attribute, kind, id } = place;
    const next = target({ kind, id });
    if (next === null) return replaceByText(place, null);
    node.attrs = { ...node.attrs, [attribute]: next };
  });
  return JSON.parse(toJson(page)) as Page;
}
