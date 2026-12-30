import { boardPath, filePath, pagePath } from "@/lib/auth/routes";
import { fileOf, withFile } from "@/lib/boards/format";
import { replaceByText, toJson } from "@/lib/import/pages/archive-targets";
import { parseAnyAddress } from "@/lib/links/address";
import type { Target } from "@/lib/pages/collab";
import { listTargets } from "@/lib/pages/collab/targets";
import { isObject } from "@/lib/pages/format/schema";
import type { Page, UnknownNode } from "@/lib/pages/format/types";
import { visitTargets } from "@/lib/pages/format/visit-targets";
import type { ContentPlaceKind } from "@/lib/permissions";
import type { Part } from "./parts";

/**
 * How the parts of a template name each other and everything else. Saving gives them ids of their own, using the template
 * gives those of the new objects. Without database access.
 */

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

/** Everything that the content of the part shows or refers to, except by an address. */
export function targetsOf(part: Part): Target[] {
  if (part.kind === "page") return listTargets(part.page.content ?? []);
  const files = part.elements.flatMap((element) => fileOf(element) ?? []);
  return [...new Set(files)].map((id) => ({ kind: "file", id }));
}

export function relinkPart<P extends Part>(
  part: P,
  { target, address }: Relinking,
): P {
  if (part.kind === "board") {
    const elements = part.elements.map((element) => {
      const { link } = element;
      const file = fileOf(element);
      return {
        ...(file
          ? withFile(element, target({ kind: "file", id: file }) ?? undefined)
          : element),
        ...(typeof link === "string" && { link: address(link) }),
      };
    });
    return { ...part, elements };
  }
  const page: Page = {
    ...part.page,
    content: rewrite(part.page.content ?? [], address),
  };
  visitTargets(page.content!, (place) => {
    const { node, attribute, kind, id } = place;
    const next = target({ kind, id });
    if (next === null) return replaceByText(place, null);
    node.attrs = { ...node.attrs, [attribute]: next };
  });
  return { ...part, page: JSON.parse(toJson(page)) as Page };
}

type IdOf = (target: Target) => string | undefined;

/**
 * Lets an address of an object that has a new id lead to that. place: where the new pages and boards are. Null for the
 * parts of a template, whose addresses name neither a host nor where the original was.
 */
export const relinkAddress =
  (
    instance: URL,
    workspaceId: string,
    place: { kind: ContentPlaceKind; id: string } | null,
    idOf: IdOf,
  ) =>
  (href: string): string => {
    const found = parseAnyAddress(href, instance);
    const id = found && idOf(found);
    if (!id) return href;
    const { pathname, search, hash } = new URL(href, instance);
    // An address in the template needs some place to be read again.
    const at = place ?? { kind: "teamspace" as const, id };
    const path =
      found.kind === "board"
        ? boardPath(workspaceId, at, id)
        : found.kind === "page"
          ? pagePath(workspaceId, at, id)
          : pathname.startsWith("/api/")
            ? `/api/v1/files/${id}/content`
            : filePath(workspaceId, place, id);
    return `${place ? instance.origin : ""}${path}${search}${hash}`;
  };
