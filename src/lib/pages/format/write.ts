/** Blocks to Markdown, profile 1. */

import type { BlockContent, DefinitionContent, ListItem } from "mdast";
import type { ContainerDirective } from "mdast-util-directive";
import remarkStringify, { type Options } from "remark-stringify";
import { unified } from "unified";
import { hasUnknownInline } from "./canonical";
import { isObject, NODES } from "./schema";
import { describeTable } from "./table";
import {
  PLACEHOLDER,
  type Block,
  type Inline,
  type Page,
  type TableCell,
  type UnknownNode,
} from "./types";
import {
  longestMatch,
  writeAid,
  writeAttributes,
  writeInline,
  writeLabel,
  writeTitle,
  type Titles,
} from "./write-inline";

type Flow = BlockContent | DefinitionContent;
type KnownBlock<T extends Block["type"]> = Extract<Block, { type: T }>;

const handlers: Options["handlers"] = {
  code({ value, lang }: { value: string; lang?: string }) {
    const fence = "`".repeat(Math.max(2, longestMatch(value, /`+/g)) + 1);
    const info = (lang ?? "").replace(/\\|&(?=#|\w+;)/g, "\\$&");
    return `${fence}${info}\n${value && `${value}\n`}${fence}`;
  },
  containerDirective(node: ContainerDirective, _parent, state, info) {
    const content = state.containerFlow(node, info);
    // Any line of colons inside would close it, also one inside of a code block.
    const closing = longestMatch(content, /(?<=^[ \t]*):{3,}(?=[ \t]*$)/gm);
    const fence = ":".repeat(Math.max(2, closing) + 1);
    return `${fence}${node.name}\n${content}\n${fence}`;
  },
  listItem(node: ListItem, parent, state, info) {
    const list = parent?.type === "list" ? parent : undefined;
    const number = (list?.start ?? 1) + (list?.children.indexOf(node) ?? 0);
    const marker = list?.ordered
      ? // CommonMark allows nine digits, and only the first number counts.
        `${Math.min(number, 999_999_999)}${state.bulletCurrent} `
      : `${state.bulletCurrent} `;
    return state.indentLines(
      state.containerFlow(node, info),
      (line, index, isBlank) =>
        index === 0
          ? marker + line
          : isBlank
            ? line
            : " ".repeat(marker.length) + line,
    );
  },
};

const processor = unified()
  .use(remarkStringify, { bullet: "-", rule: "-", handlers })
  .freeze();

/**
 * Markdown of a page that passed the check, in either schema. `titles` gives the names of the objects a page points
 * to; one without a name reads as not available.
 */
export function pageToMarkdown(page: Page, titles?: Titles): string {
  return processor.stringify({
    type: "root",
    children: writeBlocks(page.content ?? [], titles),
  });
}

const writeBlocks = (nodes: (Block | UnknownNode)[], titles?: Titles) =>
  nodes.map((node) => writeBlock(node, titles));

/** Finished Markdown, which the library passes on as it is. */
const raw = (value: string) => ({ type: "html" as const, value });
const paragraph = (value: string): Flow => ({
  type: "paragraph",
  children: [raw(value)],
});
const container = (name: string, children: Flow[]): Flow => ({
  type: "containerDirective",
  name,
  children: children as ContainerDirective["children"],
});

function writeBlock(input: Block | UnknownNode, titles?: Titles): Flow {
  if (isPlaceholder(input)) return raw(`::${writePlaceholder(input)}`);
  const node = input as Block;
  switch (node.type) {
    case "paragraph":
    case "heading": {
      const content = (node.content ?? []) as Inline[];
      const text = writeInline(content, {
        titles,
        place: node.type === "heading" ? "line" : "paragraph",
      });
      const block: Flow =
        node.type === "heading"
          ? {
              type: "heading",
              depth: node.attrs.level,
              children: text === "" ? [] : [raw(text)],
            }
          : text === ""
            ? raw("::blank")
            : paragraph(text);
      const style = writeStyle(node.attrs);
      return style ? container(`style${style}`, [block]) : block;
    }
    case "bulletList":
    case "orderedList":
    case "taskList":
      return writeList(node, titles);
    case "blockquote":
      return {
        type: "blockquote",
        children: writeBlocks(node.content ?? [], titles),
      };
    case "codeBlock":
      return {
        type: "code",
        lang: node.attrs.language,
        value: (node.content ?? []).map(({ text }) => text).join(""),
      };
    case "table":
      return writeTable(node, titles);
    case "horizontalRule":
      return { type: "thematicBreak" };
    case "callout": {
      const { id, kind, icon, color } = node.attrs;
      return container(
        `callout${writeAttributes({ id, kind, icon, color })}`,
        writeBlocks(node.content ?? [], titles),
      );
    }
    case "details": {
      const [summary, content] = node.content as [
        UnknownNode | undefined,
        UnknownNode | undefined,
      ];
      const title = writeInline((summary?.content ?? []) as Inline[], {
        titles,
        place: "label",
      });
      return container(
        `details[${title}]${writeAttributes({ id: node.attrs.id })}`,
        writeBlocks((content?.content ?? []) as Block[], titles),
      );
    }
    case "columns":
      return container(
        `columns${writeAttributes({ id: node.attrs.id })}`,
        (node.content ?? []).map((column) => {
          const { width } = (column as { attrs: { width?: number } }).attrs;
          return container(
            `column${writeAttributes({ width })}`,
            writeBlocks((column.content ?? []) as Block[], titles),
          );
        }),
      );
    case "image": {
      const { alt = "", id, file, caption, width, align } = node.attrs;
      const attributes = { id, file, caption, width, align };
      return raw(`::image[${writeLabel(alt)}]${writeAttributes(attributes)}`);
    }
    case "file": {
      const { id, file } = node.attrs;
      const title = writeTitle(titles?.("file", file));
      return raw(`::file[${title}]${writeAttributes({ id, file })}`);
    }
    case "base": {
      const { id, base, view } = node.attrs;
      const title = writeTitle(titles?.("base", base));
      const attributes = writeAttributes({ id, base, view });
      return raw(`::base[${title}]${attributes}`);
    }
    case "app": {
      const { id, app, start } = node.attrs;
      const title = writeTitle(titles?.("app", app));
      return raw(`::app[${title}]${writeAttributes({ id, app, start })}`);
    }
    case "board": {
      const { id, board } = node.attrs;
      const title = writeTitle(titles?.("board", board));
      return raw(`::board[${title}]${writeAttributes({ id, board })}`);
    }
    case "form": {
      const { id, base, form } = node.attrs;
      const title = writeTitle(titles?.("base", base));
      return raw(`::form[${title}]${writeAttributes({ id, base, form })}`);
    }
    case "button": {
      const { id, base, field, entry, label } = node.attrs;
      const attributes = writeAttributes({ id, base, field, entry });
      return raw(`::button[${writeLabel(label)}]${attributes}`);
    }
    case "bookmark": {
      const { attrs } = node;
      if ("href" in attrs) {
        const { id, href, title = "" } = attrs;
        const attributes = writeAttributes({ id, href });
        return raw(`::bookmark[${writeLabel(title)}]${attributes}`);
      }
      const { id, kind, target } = attrs;
      const title = writeTitle(titles?.(kind, target));
      return raw(
        `::bookmark[${title}]${writeAttributes({ id, [kind]: target })}`,
      );
    }
  }
}

function writeStyle({
  color,
  background,
  align,
}: KnownBlock<"paragraph">["attrs"]): string {
  return writeAttributes({ color, background, align });
}

function writeList(
  node: KnownBlock<"bulletList" | "orderedList" | "taskList">,
  titles?: Titles,
): Flow {
  return {
    type: "list",
    ordered: node.type === "orderedList",
    start: "start" in node.attrs ? node.attrs.start : undefined,
    spread: false,
    children: (node.content ?? []).map((item) => {
      const [first, ...rest] = (item.content ?? []) as Block[];
      const isTask = item.type === "taskItem";
      return {
        type: "listItem",
        // Only an item with something else than text and lists needs blank lines.
        spread: rest.some(({ type }) => !type.endsWith("List")),
        children: [
          isTask && first
            ? paragraph(
                `${item.attrs?.checked ? "[x]" : "[ ]"} ${writeTask(first, titles)}`.trimEnd(),
              )
            : writeBlocks(first ? [first] : [], titles),
          writeBlocks(rest, titles),
        ].flat() as ListItem["children"],
      };
    }),
  };
}

/** The first paragraph of a task stands behind the box, where only inline directives are possible. */
function writeTask(node: Block | UnknownNode, titles?: Titles): string {
  if (isPlaceholder(node)) return `:${writePlaceholder(node)}`;
  const { attrs, content = [] } = node as KnownBlock<"paragraph">;
  const style = writeStyle(attrs);
  const text = writeInline(content as Inline[], {
    titles,
    place: style ? "label" : "item",
  });
  return style ? `:style[${text}]${style}` : text;
}

function writeTable(node: KnownBlock<"table">, titles?: Titles): Flow {
  const rows = (node.content ?? []).map(
    (row) => (row.content ?? []) as TableCell[],
  );
  const { aligns, attributes } = describeTable(rows);
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const lines = rows.map((cells) =>
    line(
      cells.map(({ content = [] }) =>
        writeInline(content as Inline[], {
          titles,
          place: "line",
          inCell: true,
        }),
      ),
    ),
  );
  const rules = { left: ":--", center: ":-:", right: "--:" };
  lines.splice(
    1,
    0,
    line(aligns.map((align) => (align ? rules[align] : "---"))),
  );
  const table = raw(lines.join("\n"));
  const extra = writeAttributes({ ...attributes });
  return extra ? container(`table${extra}`, [table]) : table;
}

/**
 * Whether Markdown can only name this block: it is unknown, or something in it is that no directive could stand for
 * at its own place.
 */
export function isPlaceholder(node: Block | UnknownNode): node is UnknownNode {
  const spec = NODES.get(node.type);
  if (!spec) return true;
  const content = ((node as UnknownNode).content ?? []) as UnknownNode[];
  if (typeof spec.content === "object") {
    // Items and columns can hold a placeholder themselves, rows and the title of a details block cannot.
    return content.some(
      (part) =>
        !NODES.has(part.type) ||
        (["tableRow", "tableHeader", "tableCell", "detailsSummary"].includes(
          part.type,
        ) &&
          isPlaceholder(part)),
    );
  }
  return isTextual(spec.content) && hasUnknownInline(content);
}
const isTextual = (content: unknown) =>
  content === "inline" || content === "text" || content === "code";

function writePlaceholder(node: UnknownNode): string {
  const { id, label } = node.attrs ?? {};
  // A placeholder that was read keeps its text, so its Markdown stays the same.
  const text =
    node.type === PLACEHOLDER && typeof label === "string"
      ? label
      : describeUnknown(node);
  return `unsupported[${writeAid(text)}]${writeAttributes({ id: typeof id === "string" ? id : undefined })}`;
}

/** The text of nodes of any shape and depth. */
export function textInside(values: unknown[]): string {
  let text = "";
  const stack = values.toReversed();
  while (stack.length > 0) {
    const next = stack.pop();
    if (typeof next === "string") text += next;
    if (!isObject(next)) continue;
    if (typeof next.text === "string") text += next.text;
    if (Array.isArray(next.content)) {
      stack.push(" ");
      for (const child of next.content.toReversed()) stack.push(child);
    }
  }
  return text;
}

/** Type and text. The inside is not checked and may be nested to any depth. */
export function describeUnknown(node: UnknownNode): string {
  const text = textInside(node.content ?? []).trim();
  return text ? `${node.type}: ${text}` : node.type;
}
