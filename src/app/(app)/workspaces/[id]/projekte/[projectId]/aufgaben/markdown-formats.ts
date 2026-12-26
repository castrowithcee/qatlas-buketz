import type { Nodes, Parents, PhrasingContent, Root, RootContent } from "mdast";
import type { ContainerDirective, TextDirective } from "mdast-util-directive";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import { LimitError } from "@/lib/pages/format/parser-limits";
import { MARKS, NODES } from "@/lib/pages/format/schema";
import { isAllowedUrl } from "@/lib/pages/format/url";
import { DELETED_TITLE, NO_TITLE } from "@/lib/pages/format/write-inline";
import type { TargetTitle } from "@/lib/pages/content-titles";
import type { LinkPreviewCard } from "@/lib/link-previews";
import { signColor } from "@/lib/symbols/color";
import { symbolImagePath, type PageSymbol } from "@/lib/symbols/rules";
import { symbolHref } from "@/lib/symbols/sprite";

type Checks = Record<string, (value: unknown) => boolean>;
type Attributes = TextDirective["attributes"];

/** Only the named attributes whose value the format allows, as `data-` attributes for the style sheet. */
const lookOf = (
  checks: Checks,
  attributes: Attributes,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(attributes ?? {}).flatMap(([name, value]) =>
      Object.hasOwn(checks, name) && value && checks[name]!(value)
        ? [[`data-${name === "text" ? "color" : name}`, value]]
        : [],
    ),
  );

const element = (
  node: TextDirective,
  hName: string,
  hProperties: Record<string, string | string[]> = {},
) => ({ ...node, data: { hName, hProperties } });

/** An element without text. */
const mark = (
  hName: string,
  hProperties: Record<string, string>,
  children: PhrasingContent[] = [],
): PhrasingContent => ({
  type: "emphasis",
  data: { hName, hProperties },
  children,
});

/** The symbol of what is referred to, in place of the sign of its kind. */
function symbolOf({ imageId, icon, color }: PageSymbol): PhrasingContent[] {
  if (imageId) {
    const src = symbolImagePath(imageId);
    return [mark("img", { src, alt: "", "data-part": "symbol" })];
  }
  if (!icon) return [];
  const properties = {
    viewBox: "0 0 24 24",
    "data-part": "symbol",
    "aria-hidden": "true",
    ...(color && { style: `color: ${signColor(color)}` }),
  };
  return [mark("svg", properties, [mark("use", { href: symbolHref(icon) })])];
}

/** A reference as the reader may see it, whatever its source calls it. */
function reference(node: TextDirective, titles: TargetTitle[]): Nodes {
  const [kind, id] = Object.entries(node.attributes ?? {})[0] ?? [];
  const found = titles.find((it) => it.kind === kind && it.id === id);
  const title = found?.title;
  const named: PhrasingContent = {
    type: "text",
    value: title?.trim() ? title : title === null ? DELETED_TITLE : NO_TITLE,
  };
  // Without a title there is nothing to open.
  const href =
    title?.trim() && found
      ? (found.href ??
        (found.kind === "file"
          ? `/api/v1/files/${found.id}/content`
          : undefined))
      : undefined;
  const symbol = title?.trim() && found?.symbol ? symbolOf(found.symbol) : [];
  const shown: PhrasingContent[] = [
    ...symbol,
    href
      ? {
          type: "link",
          url: href,
          data: { hProperties: { "data-own": "" } },
          children: [named],
        }
      : named,
  ];
  if (found?.status) {
    shown.push(
      { type: "text", value: " " },
      {
        type: "emphasis",
        data: { hName: "span", hProperties: { "data-status": "" } },
        children: [{ type: "text", value: found.status }],
      },
    );
  }
  return {
    ...element(node, "span", {
      "data-kind": String(kind),
      ...(symbol.length > 0 && { "data-symbol": "" }),
    }),
    children: shown,
  };
}

/**
 * Shows what the editor writes beyond usual Markdown. Only the names and values of this file get a look, everything
 * else stays readable as its source, and no HTML or style of the author is passed on.
 */
export function showFormats(
  tree: Root,
  source: string,
  mentions: Record<string, string>,
  titles?: TargetTitle[],
  previews: LinkPreviewCard[] = [],
) {
  let cells = 0;
  const sourceOf = ({ position }: Nodes) =>
    source.slice(position!.start.offset, position!.end.offset);
  const inline = (node: Nodes): PhrasingContent => ({
    type: "text",
    value: sourceOf(node).replace(/\n[\s>]*/g, " "),
  });
  const block = (node: Nodes): RootContent => ({
    type: "paragraph",
    data: { hProperties: { className: ["whitespace-pre-wrap"] } },
    children: [{ type: "text", value: sourceOf(node) }],
  });

  const directive = (node: TextDirective): Nodes | Nodes[] => {
    const { name, attributes, children } = node;
    // Without brackets and braces it is text such as `10:30`.
    if (sourceOf(node).length === name.length + 1) return inline(node);
    switch (name) {
      case "u":
      case "code":
        return element(node, name);
      case "br":
        return { type: "break" };
      case "color":
        return element(
          node,
          "span",
          lookOf(MARKS.get("color")!.attrs!, attributes),
        );
      case "style": {
        const look = lookOf(NODES.get("paragraph")!.attrs!, attributes);
        return element(node, "span", {
          ...look,
          ...("data-align" in look && { className: ["inline-block", "w-4/5"] }),
        });
      }
      case "ref":
        return titles ? reference(node, titles) : children;
      case "web": {
        const href = attributes?.href ?? "";
        const preview = previews.find((it) => it.href === href);
        const label: PhrasingContent[] =
          children.length > 0
            ? children
            : [{ type: "text", value: preview?.title || href }];
        if (!isAllowedUrl(href)) return label;
        const icon: PhrasingContent[] = preview?.icon
          ? [mark("img", { src: preview.icon, alt: "", "data-part": "icon" })]
          : [];
        // The host stays visible as a hint, because a title can deceive.
        const host = /^(https?|mailto|tel):/i.test(href)
          ? new URL(href).hostname
          : "";
        return {
          type: "link",
          url: href,
          title: host || undefined,
          data: { hProperties: { "data-kind": "web" } },
          children: [...icon, ...label],
        };
      }
      case "mention": {
        const account = attributes?.account?.toLowerCase();
        const name =
          account && Object.hasOwn(mentions, account)
            ? mentions[account]
            : titles?.find(
                ({ kind, id }) =>
                  kind === "account" && id.toLowerCase() === account,
              )?.title;
        return name
          ? {
              ...element(node, "span", {
                className: [
                  "bg-active",
                  "rounded-control",
                  "px-1",
                  "font-semibold",
                ],
              }),
              children: [{ type: "text", value: `@${name}` }],
            }
          : children;
      }
      default:
        return inline(node);
    }
  };

  const container = (node: ContainerDirective): Nodes | Nodes[] => {
    if (node.name === "table") return node.children;
    if (node.name !== "style") return block(node);
    const hProperties = lookOf(NODES.get("paragraph")!.attrs!, node.attributes);
    return node.children.map((child) =>
      child.type === "paragraph" || child.type === "heading"
        ? { ...child, data: { hProperties } }
        : child,
    );
  };

  const replace = (node: Nodes): Nodes | Nodes[] => {
    switch (node.type) {
      case "textDirective":
        return directive(node);
      case "leafDirective":
        return node.name === "blank"
          ? { type: "paragraph", children: [{ type: "break" }] }
          : block(node);
      case "containerDirective":
        return container(node);
      case "footnoteReference":
        return inline(node);
      case "footnoteDefinition":
        return block(node);
      case "table": {
        const width = node.children.reduce(
          (longest, row) => Math.max(longest, row.children.length),
          node.align?.length ?? 1,
        );
        // Every row is filled up to the width, which may be far more than the text has.
        cells += node.children.length * width;
        if (cells > MAX_BLOCKS) {
          throw new LimitError("too_many_blocks", 1, MAX_BLOCKS);
        }
        return node;
      }
      case "listItem": {
        // GFM wants text behind the box, the editor writes a task without any.
        const [first, ...rest] = node.children;
        const [text, ...more] =
          first?.type === "paragraph" ? first.children : [];
        const box =
          more.length === 0 && text?.type === "text"
            ? /^\[([ x])\]$/.exec(text.value)
            : null;
        return box && node.checked == null
          ? { ...node, checked: box[1] === "x", children: rest }
          : node;
      }
      default:
        return node;
    }
  };

  // A stack instead of recursion, because marks may be nested thousands of times.
  const parents: Parents[] = [tree];
  while (parents.length > 0) {
    const parent = parents.pop()!;
    const waiting: Nodes[] = parent.children.toReversed();
    const children: Nodes[] = [];
    while (waiting.length > 0) {
      const next = replace(waiting.pop()!);
      // Unwrapped ones are looked at in turn.
      if (Array.isArray(next)) waiting.push(...next.toReversed());
      else {
        children.push(next);
        if ("children" in next) parents.push(next);
      }
    }
    parent.children = children as never;
  }
}
