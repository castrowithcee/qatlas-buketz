/** Text of the syntax tree to text with marks and objects. */

import type { PhrasingContent } from "mdast";
import type { TextDirective } from "mdast-util-directive";
import { canonicalInline, sortMarks } from "./canonical";
import { MAX_MARKDOWN_BYTES } from "./limits";
import { LimitError } from "./parser-limits";
import {
  addNote,
  isBare,
  plainText,
  readAttributes,
  readTarget,
  sourceOf,
  toLine,
  type Context,
} from "./read-context";
import { MARKS, NODES } from "./schema";
import { REFERENCE_KINDS, type Inline, type Mark } from "./types";
import { isAllowedUrl } from "./url";

type Entry = { node: PhrasingContent; marks: Mark[] };
type LinkMark = Extract<Mark, { type: "link" }>;
type ColorMark = Extract<Mark, { type: "color" }>;

export function readInline(
  context: Context,
  nodes: PhrasingContent[],
): Inline[] {
  const result: Inline[] = [];
  // A stack instead of recursion, because marks may be nested thousands of times.
  const stack: Entry[] = [];
  const open = (children: PhrasingContent[], marks: Mark[]) => {
    for (const node of children.toReversed()) stack.push({ node, marks });
  };
  const addText = (text: string, { node, marks }: Entry) => {
    const line = toLine(context, text, node);
    if (line !== "") result.push({ type: "text", text: line, marks });
  };
  open(nodes, []);

  while (stack.length > 0) {
    const entry = stack.pop()!;
    const { node, marks } = entry;
    switch (node.type) {
      case "text":
        addText(node.value, entry);
        break;
      case "strong":
        open(node.children, withMark(marks, { type: "bold" }));
        break;
      case "emphasis":
        open(node.children, withMark(marks, { type: "italic" }));
        break;
      case "delete":
        open(node.children, withMark(marks, { type: "strike" }));
        break;
      case "inlineCode":
        addText(node.value, {
          node,
          marks: withMark(marks, { type: "code" }),
        });
        break;
      case "break":
        result.push({ type: "hardBreak", marks });
        break;
      case "html":
        addNote(context, "html_as_text", node, node.value);
        addText(node.value, entry);
        break;
      case "footnoteReference":
        addNote(context, "footnote_as_text", node, node.identifier);
        addText(sourceOf(context, node), entry);
        break;
      case "link":
      case "linkReference":
      case "image":
      case "imageReference": {
        const isImage = node.type === "image" || node.type === "imageReference";
        const target = "url" in node ? node : resolve(context, node.identifier);
        if (!target) {
          addText(sourceOf(context, node), entry);
          break;
        }
        const { url } = target;
        const isEmpty = isImage ? !node.alt : node.children.length === 0;
        const text: PhrasingContent = {
          type: "text",
          value: isImage && node.alt ? node.alt : url,
          position: node.position,
        };
        const children = isImage || isEmpty ? [text] : node.children;
        const isInLink = marks.some(({ type }) => type === "link");
        if (isInLink || !isAllowedUrl(url)) {
          // A bare address loses nothing, and a link has no link inside: the outer one stays.
          if (isImage || !url.endsWith(plainText(context, children))) {
            addNote(context, "address_removed", node, url);
          }
          open(children, marks);
          break;
        }
        if (isImage) addNote(context, "image_as_link", node, url);
        const link: LinkMark = { type: "link", attrs: { href: url } };
        const title = toLine(context, target.title ?? "", node);
        if (title) link.attrs.title = title;
        open(children, withMark(marks, link));
        break;
      }
      case "textDirective":
        readDirective(context, entry as Entry & { node: TextDirective }, {
          result,
          open,
          addText,
        });
        break;
    }
  }
  return canonicalInline(result);
}

function resolve(context: Context, identifier: string) {
  const definition = context.definitions.get(identifier);
  if (!definition) return undefined;
  definition.used = true;
  const { url, title } = definition.node;
  context.expanded += url.length + (title?.length ?? 0);
  if (context.expanded > MAX_MARKDOWN_BYTES) {
    throw new LimitError("too_complex", context.line);
  }
  return definition.node;
}

function withMark(marks: Mark[], mark: Mark): Mark[] {
  return sortMarks([...marks.filter(({ type }) => type !== mark.type), mark]);
}

function readDirective(
  context: Context,
  entry: Entry & { node: TextDirective },
  {
    result,
    open,
    addText,
  }: {
    result: Inline[];
    open: (children: PhrasingContent[], marks: Mark[]) => void;
    addText: (text: string, entry: Entry) => void;
  },
) {
  const { node, marks } = entry;
  const asText = (code?: "unknown_directive" | "invalid_directive") => {
    if (code) addNote(context, code, node, node.name);
    // A directive over several lines takes the marks of the quotes around it along.
    addText(sourceOf(context, node).replace(/\n[\s>]*/g, " "), entry);
  };
  if (isBare(context, node)) return asText();

  switch (node.name) {
    case "br":
      readAttributes(context, node, null);
      result.push({ type: "hardBreak", marks });
      return;
    case "u":
    case "code": {
      readAttributes(context, node, null);
      const type = node.name === "u" ? "underline" : "code";
      open(node.children, withMark(marks, { type }));
      return;
    }
    case "color": {
      const checks = MARKS.get("color")!.attrs!;
      const attributes = readAttributes(
        context,
        node,
        null,
        Object.keys(checks),
      );
      const outer = marks.find((mark) => mark.type === "color") as
        ColorMark | undefined;
      const attrs: Record<string, unknown> = { ...outer?.attrs };
      for (const [name, value] of Object.entries(attributes)) {
        if (checks[name]!(value)) attrs[name] = value;
        else addNote(context, "attribute_ignored", node, name);
      }
      const color = { type: "color", attrs } as ColorMark;
      open(
        node.children,
        Object.keys(attrs).length > 0 ? withMark(marks, color) : marks,
      );
      return;
    }
    case "ref": {
      const attributes = readAttributes(context, node, null, [
        ...REFERENCE_KINDS,
      ]);
      const target = readTarget(attributes);
      if (!target) return asText("invalid_directive");
      result.push({ type: "reference", attrs: target, marks });
      return;
    }
    case "mention": {
      const { account } = readAttributes(context, node, "mention");
      if (!account) return asText("invalid_directive");
      const attrs = { account: String(account) };
      result.push({ type: "mention", attrs, marks });
      return;
    }
    case "web": {
      const { href } = readAttributes(context, node, null, ["href"]);
      if (!href) return asText("invalid_directive");
      const title = toLine(context, plainText(context, node.children), node);
      if (!isAllowedUrl(href)) {
        addNote(context, "address_removed", node, String(href));
        return addText(title || String(href), entry);
      }
      const attrs = { href, ...(title && { title }) };
      result.push({ type: "weblink", attrs, marks });
      return;
    }
    default:
      asText(
        ["style", "unsupported"].includes(node.name) || NODES.has(node.name)
          ? "invalid_directive"
          : "unknown_directive",
      );
  }
}
