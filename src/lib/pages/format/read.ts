/** Markdown, profile 1, to blocks. */

import type {
  Definition,
  List,
  Nodes,
  Paragraph,
  RootContent,
  Table,
} from "mdast";
import type { ContainerDirective, LeafDirective } from "mdast-util-directive";
import { canonicalInline } from "./canonical";
import {
  isMarkdownTooLarge,
  MAX_BLOCKS,
  MAX_DEPTH,
  MAX_MARKDOWN_BYTES,
} from "./limits";
import { parseMarkdown } from "./parser";
import { LimitError, type ReadLimit } from "./parser-limits";
import {
  addNote,
  isBare,
  lineOf,
  plainText,
  readAttributes,
  readTarget,
  removeControls,
  sourceOf,
  toLine,
  type Context,
  type Note,
} from "./read-context";
import { readInline } from "./read-inline";
import { NODES } from "./schema";
import { readTableAttributes } from "./table";
import {
  FORMAT_VERSION,
  PLACEHOLDER,
  REFERENCE_KINDS,
  type Inline,
  type UnknownNode,
} from "./types";
import { isAllowedUrl } from "./url";
import type { SchemaName } from "./validate";

/** A page whose blocks have an ID only where a directive names one, as it stands there, so even twice. */
export interface PageDraft {
  formatVersion: number;
  type: "doc";
  content?: UnknownNode[];
}

export interface PlaceholderPlace {
  /** ID of the block in the version the author read. Missing if that block had none. */
  id?: string;
  path: (string | number)[];
}

/** The source of one block or more, as one list may become several. A definition gives none. */
export interface SourcePlace {
  /** In the text without a byte order mark and with line feeds only. */
  from: number;
  to: number;
  blocks: number;
}

export type ReadResult =
  | {
      ok: true;
      page: PageDraft;
      /**
       * Every `::unsupported` directive. Its content is not in the Markdown: `page` has a node of the type
       * `unsupported` there, with the text of the brackets as `label`. The caller replaces each one with the block of
       * that ID or refuses the change. Storing it would lose the content.
       */
      placeholders: PlaceholderPlace[];
      /** Of the blocks at the top level, in document order. */
      places: SourcePlace[];
      notes: Note[];
      /** Notes beyond the first hundred. */
      omittedNotes: number;
    }
  | {
      ok: false;
      /**
       * `line` is where the limit is exceeded, missing if the text as a whole is too large. `limit` is missing where
       * the parser would need too long for a reason that is no single number.
       */
      error: { code: ReadLimit; line?: number; limit?: number };
    };

/**
 * Reads Markdown for a schema. `assignBlockIds` completes the IDs of the result and replaces repeated ones, `checkPage`
 * accepts it then.
 */
export function markdownToPage(
  markdown: string,
  schema: SchemaName = "page",
): ReadResult {
  if (isMarkdownTooLarge(markdown)) {
    const code = "markdown_too_large";
    return { ok: false, error: { code, limit: MAX_MARKDOWN_BYTES } };
  }
  const source = markdown
    .toWellFormed()
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
  const context: Context = {
    source,
    schema,
    definitions: new Map(),
    expanded: 0,
    blocks: 0,
    line: 1,
    notes: [],
    omittedNotes: 0,
  };
  try {
    const tree = parseMarkdown(source);
    const definitions = collectDefinitions(context, tree);
    const parts = joinLists(context, tree.children).map((node) => ({
      node,
      blocks: readBlock(context, node, 1),
    }));
    const content = parts.flatMap(({ blocks }) => blocks);
    for (const node of definitions) {
      if (!context.definitions.get(node.identifier)!.used) {
        addNote(context, "definition_ignored", node, sourceOf(context, node));
      }
    }
    const { notes, omittedNotes } = context;
    return {
      ok: true,
      page: {
        formatVersion: FORMAT_VERSION,
        type: "doc",
        ...(content.length > 0 && { content }),
      },
      placeholders: findPlaceholders(content),
      places: parts.map(({ node, blocks }) => {
        // A joined list still has the end of its first part.
        const last = node.type === "list" ? node.children.at(-1)! : node;
        return {
          from: node.position!.start.offset!,
          to: last.position!.end.offset!,
          blocks: blocks.length,
        };
      }),
      notes: notes.toSorted((a, b) => a.line - b.line),
      omittedNotes,
    };
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    const { code, line, limit } = error;
    return { ok: false, error: { code, line, ...(limit && { limit }) } };
  }
}

function collectDefinitions(context: Context, tree: Nodes): Definition[] {
  const all: Definition[] = [];
  const stack: Nodes[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "definition") {
      all.push(node);
      if (!context.definitions.has(node.identifier)) {
        context.definitions.set(node.identifier, { node, used: false });
      }
    } else if ("children" in node && node.type !== "paragraph") {
      for (const child of node.children.toReversed()) stack.push(child);
    }
  }
  return all;
}

function findPlaceholders(content: UnknownNode[]): PlaceholderPlace[] {
  const result: PlaceholderPlace[] = [];
  const visit = (nodes: UnknownNode[], path: (string | number)[]) =>
    nodes.forEach((node, index) => {
      const place = [...path, "content", index];
      if (node.type === PLACEHOLDER) {
        const id = node.attrs?.id as string | undefined;
        result.push({ ...(id && { id }), path: place });
      } else if (NODES.get(node.type)?.content !== "inline" && node.content) {
        visit(node.content as UnknownNode[], place);
      }
    });
  visit(content, []);
  return result;
}

type Attrs = Record<string, unknown>;

/** `depth` is the level of a block; parts such as items have none of their own. */
function createBlock(
  context: Context,
  depth: number,
  type: string,
  attrs: Attrs = {},
  content: (UnknownNode | Inline)[] = [],
): UnknownNode {
  if (++context.blocks > MAX_BLOCKS) {
    throw new LimitError("too_many_blocks", context.line, MAX_BLOCKS);
  }
  if (depth > MAX_DEPTH) {
    throw new LimitError("too_deep", context.line, MAX_DEPTH);
  }
  return {
    type,
    ...(Object.keys(attrs).length > 0 && { attrs }),
    ...(content.length > 0 && { content }),
  };
}

function readBlocks(
  context: Context,
  nodes: RootContent[],
  depth: number,
): UnknownNode[] {
  // Every container below has at least a paragraph, so the level is known to be too deep before going down.
  if (depth > MAX_DEPTH + 1) {
    throw new LimitError("too_deep", context.line, MAX_DEPTH);
  }
  return joinLists(context, nodes).flatMap((node) =>
    readBlock(context, node, depth),
  );
}

/** The parser gives each item a list of its own. The same mark makes neighbours one list, as in CommonMark. */
function joinLists(context: Context, nodes: RootContent[]): RootContent[] {
  const markOf = (list: List) =>
    /^\d*(.)/.exec(
      context.source.slice(list.position!.start.offset).slice(0, 10),
    )?.[1];
  const result: RootContent[] = [];
  let mark: string | undefined;
  for (const node of nodes) {
    const last = result.at(-1);
    const own = node.type === "list" ? markOf(node) : undefined;
    if (node.type === "list" && last?.type === "list" && own === mark) {
      for (const item of node.children) last.children.push(item);
    } else {
      result.push(node);
    }
    mark = own;
  }
  return result;
}

/** Blocks for a place that needs at least one. */
function readContent(
  context: Context,
  nodes: RootContent[],
  depth: number,
): UnknownNode[] {
  const blocks = readBlocks(context, nodes, depth);
  return blocks.length > 0
    ? blocks
    : [createBlock(context, depth, "paragraph")];
}

function readBlock(
  context: Context,
  node: RootContent,
  depth: number,
): UnknownNode[] {
  context.line = lineOf(node);
  const create = (
    type: string,
    attrs?: Attrs,
    content?: (UnknownNode | Inline)[],
  ) => [createBlock(context, depth, type, attrs, content)];

  switch (node.type) {
    case "paragraph":
      return create("paragraph", {}, readInline(context, node.children));
    case "heading":
      return create(
        "heading",
        { level: node.depth },
        readInline(context, node.children),
      );
    case "thematicBreak":
      return create("horizontalRule");
    case "blockquote":
      return create(
        "blockquote",
        {},
        readContent(context, node.children, depth + 1),
      );
    case "code": {
      const { lang, meta } = node;
      const isLanguage = lang && NODES.get("codeBlock")!.attrs!.language!(lang);
      const ignored = [isLanguage ? "" : lang, meta].filter(Boolean).join(" ");
      if (ignored) addNote(context, "code_info_ignored", node, ignored);
      const text = removeControls(context, node.value, node);
      return create(
        "codeBlock",
        isLanguage ? { language: lang } : {},
        text ? [{ type: "text", text }] : [],
      );
    }
    case "list":
      return readList(context, node, depth);
    case "table":
      return [readTable(context, node, depth, {})];
    case "html": {
      addNote(context, "html_as_text", node, node.value);
      return create("paragraph", {}, linesOf(context, node, node.value));
    }
    case "footnoteDefinition": {
      addNote(context, "footnote_as_text", node, node.identifier);
      const label: Inline = {
        type: "text",
        text: toLine(context, `[^${node.label ?? node.identifier}]: `, node),
      };
      const [first, ...rest] = node.children;
      const text = first?.type === "paragraph" ? first.children : [];
      const others = first?.type === "paragraph" ? rest : node.children;
      return [
        ...create(
          "paragraph",
          {},
          canonicalInline([label, ...readInline(context, text)]),
        ),
        ...readBlocks(context, others, depth),
      ];
    }
    case "leafDirective":
      return readLeaf(context, node, depth);
    case "containerDirective":
      return readContainer(context, node, depth);
    case "definition":
      return [];
    default:
      // Nothing else stands in the place of a block.
      return create(
        "paragraph",
        {},
        linesOf(context, node, sourceOf(context, node)),
      );
  }
}

/** Text that stays as it was written, line by line. */
function linesOf(context: Context, node: Nodes, text: string): Inline[] {
  return text.split("\n").flatMap((line, index): Inline[] => {
    const value = toLine(context, line, node);
    return [
      ...(index > 0 ? [{ type: "hardBreak" as const }] : []),
      ...(value ? [{ type: "text" as const, text: value }] : []),
    ];
  });
}

function readList(context: Context, list: List, depth: number): UnknownNode[] {
  const runs: { isTask: boolean; start: number; items: UnknownNode[] }[] = [];
  list.children.forEach((item, index) => {
    context.line = lineOf(item);
    const [first] = item.children;
    // GFM wants text behind the box; an empty task is one all the same.
    const box =
      item.checked === null && first?.type === "paragraph"
        ? /^\[([ xX])\]$/.exec(sourceOf(context, first))
        : null;
    const isTask = typeof item.checked === "boolean" || box !== null;
    const checked = item.checked || (box !== null && box[1] !== " ");
    const start = (list.start ?? 1) + index;
    if (runs.at(-1)?.isTask !== isTask) {
      runs.push({ isTask, start, items: [] });
      if (isTask && list.ordered) addNote(context, "number_ignored", item);
    }
    const create = (type: string, attrs?: Attrs, content?: UnknownNode[]) =>
      createBlock(context, depth, type, attrs, content);
    const children: UnknownNode[] =
      isTask && first?.type === "paragraph"
        ? [
            readTask(context, box ? [] : first.children, depth + 1),
            ...readBlocks(context, item.children.slice(1), depth + 1),
          ]
        : readBlocks(context, item.children, depth + 1);
    const head = children[0]?.type;
    if (head !== "paragraph" && head !== PLACEHOLDER) {
      children.unshift(createBlock(context, depth + 1, "paragraph"));
    }
    runs
      .at(-1)!
      .items.push(
        isTask
          ? create("taskItem", checked ? { checked: true } : {}, children)
          : create("listItem", {}, children),
      );
  });
  return runs.map(({ isTask, start, items }) => {
    const type = isTask
      ? "taskList"
      : list.ordered
        ? "orderedList"
        : "bulletList";
    const isDefault = type !== "orderedList" || start === 1;
    return createBlock(context, depth, type, isDefault ? {} : { start }, items);
  });
}

/** The first paragraph of a task, where style and placeholder stand as inline directives. */
function readTask(
  context: Context,
  children: Paragraph["children"],
  depth: number,
): UnknownNode {
  const [first, ...rest] = children;
  if (first?.type === "textDirective" && !isBare(context, first)) {
    if (first.name === "style") {
      const attrs = readAttributes(context, first, "paragraph");
      const text = readInline(context, [...first.children, ...rest]);
      return createBlock(context, depth, "paragraph", attrs, text);
    }
    const isPlaceholder = first.name === PLACEHOLDER && rest.length === 0;
    if (isPlaceholder && context.schema === "page") {
      return readPlaceholder(context, first, depth);
    }
  }
  const text = readInline(context, children);
  return createBlock(context, depth, "paragraph", {}, text);
}

function readPlaceholder(
  context: Context,
  node: Parameters<typeof readAttributes>[1],
  depth: number,
): UnknownNode {
  // Any block may have an ID, so the attributes of one without others fit.
  const { id } = readAttributes(context, node, "blockquote");
  const label = toLine(
    context,
    plainText(context, node.children as Paragraph["children"]),
    node,
  );
  return createBlock(context, depth, PLACEHOLDER, {
    ...(id !== undefined && { id }),
    label,
  });
}

function readTable(
  context: Context,
  table: Table,
  depth: number,
  attributes: Record<string, string>,
  directive?: ContainerDirective,
): UnknownNode {
  const width = table.children.reduce(
    (longest, row) => Math.max(longest, row.children.length),
    1,
  );
  // Rows are filled up to the longest one, which may be far more than the Markdown has.
  if (context.blocks + table.children.length * width > MAX_BLOCKS) {
    throw new LimitError("too_many_blocks", context.line, MAX_BLOCKS);
  }
  const { form, rejected } = readTableAttributes(
    attributes,
    table.align ?? [],
    { rows: table.children.length, columns: width },
  );
  for (const name of rejected) {
    addNote(context, "attribute_ignored", directive ?? table, name);
  }
  const rows = table.children.map((row, rowIndex) => {
    context.line = lineOf(row);
    const cells = Array.from({ length: width }, (_, column) => {
      const { type, attrs } = form(rowIndex, column);
      const text = readInline(context, row.children[column]?.children ?? []);
      return createBlock(context, depth, type, { ...attrs }, text);
    });
    return createBlock(context, depth, "tableRow", {}, cells);
  });
  return createBlock(context, depth, "table", {}, rows);
}

function readLeaf(
  context: Context,
  node: LeafDirective,
  depth: number,
): UnknownNode[] {
  const type = node.name;
  const asText = (code: "unknown_directive" | "invalid_directive") => {
    addNote(context, code, node, node.name);
    return [
      createBlock(
        context,
        depth,
        "paragraph",
        {},
        linesOf(context, node, sourceOf(context, node)),
      ),
    ];
  };
  if (type === "blank") {
    readAttributes(context, node, null);
    return [createBlock(context, depth, "paragraph")];
  }
  if (context.schema === "page") {
    if (type === PLACEHOLDER) return [readPlaceholder(context, node, depth)];
    const label = () =>
      toLine(context, plainText(context, node.children), node);
    if (type === "image") {
      const attrs = readAttributes(context, node, type);
      if (!attrs.file) return asText("invalid_directive");
      const alt = label();
      if (alt) attrs.alt = alt;
      return [createBlock(context, depth, type, attrs)];
    }
    if (
      type === "file" ||
      type === "base" ||
      type === "app" ||
      type === "board"
    ) {
      const attrs = readAttributes(context, node, type);
      if (!attrs[type]) return asText("invalid_directive");
      return [createBlock(context, depth, type, attrs)];
    }
    if (type === "form") {
      const attrs = readAttributes(context, node, type);
      if (!attrs.base || !attrs.form) return asText("invalid_directive");
      return [createBlock(context, depth, type, attrs)];
    }
    if (type === "button") {
      const attrs = readAttributes(context, node, type);
      const text = label();
      if (text) attrs.label = text;
      const { attrs: checks, required } = NODES.get(type)!;
      if (!required!.every((name) => checks![name]!(attrs[name]))) {
        return asText("invalid_directive");
      }
      return [createBlock(context, depth, type, attrs)];
    }
    if (type === "bookmark") {
      const extra = ["href", ...REFERENCE_KINDS];
      const { id, href, ...kinds } = readAttributes(context, node, type, extra);
      const own = id === undefined ? {} : { id };
      const target = readTarget(kinds);
      if (target && href === undefined) {
        return [createBlock(context, depth, type, { ...own, ...target })];
      }
      if (!href || Object.keys(kinds).length > 0) {
        return asText("invalid_directive");
      }
      const title = label();
      if (!isAllowedUrl(href)) {
        addNote(context, "address_removed", node, String(href));
        const text = title || toLine(context, String(href), node);
        return [
          createBlock(context, depth, "paragraph", {}, [
            { type: "text", text },
          ]),
        ];
      }
      const attrs = { ...own, href, ...(title && { title }) };
      return [createBlock(context, depth, type, attrs)];
    }
  }
  return asText(
    context.schema === "page" && isDirectiveName(type)
      ? "invalid_directive"
      : "unknown_directive",
  );
}

/** Names of containers. One used in the wrong form or place is not unknown. */
const CONTAINERS = [
  "style",
  "table",
  "callout",
  "details",
  "columns",
  "column",
];
const isDirectiveName = (name: string) =>
  CONTAINERS.includes(name) || NODES.get(name)?.group === "block";

function readContainer(
  context: Context,
  node: ContainerDirective,
  depth: number,
): UnknownNode[] {
  const [first, ...rest] = node.children;
  const label =
    first?.type === "paragraph" && first.data?.directiveLabel
      ? first
      : undefined;
  const { name } = node;

  if (name === "style") {
    const attrs = readAttributes(context, node, "paragraph");
    const blocks = readContent(context, node.children, depth);
    let isUsed = false;
    for (const block of blocks) {
      if (block.type !== "paragraph" && block.type !== "heading") continue;
      block.attrs = { ...attrs, ...block.attrs };
      if (Object.keys(block.attrs).length === 0) delete block.attrs;
      isUsed = true;
    }
    if (!isUsed) addNote(context, "invalid_directive", node, name);
    return blocks;
  }

  if (name === "table") {
    const names = ["header", "widths", "cells"];
    const attributes = readAttributes(context, node, null, names);
    const table = node.children.find((child) => child.type === "table");
    if (!table) addNote(context, "invalid_directive", node, name);
    return joinLists(context, node.children).flatMap((child) =>
      child === table
        ? readTable(
            context,
            table,
            depth,
            attributes as Record<string, string>,
            node,
          )
        : readBlock(context, child, depth),
    );
  }

  if (context.schema === "page") {
    if (name === "callout") {
      const attrs = readAttributes(context, node, name);
      const content = readContent(context, node.children, depth + 1);
      return [
        createBlock(context, depth, name, { kind: "note", ...attrs }, content),
      ];
    }
    if (name === "details") {
      const attrs = readAttributes(context, node, name);
      const text = readInline(context, label?.children ?? []);
      const summary = text.flatMap((part): Inline[] => {
        if (part.type === "text") return [part];
        // A title has only text, an object would not fit.
        addNote(context, "invalid_directive", node, part.type);
        return part.type === "hardBreak" ? [{ type: "text", text: " " }] : [];
      });
      const content = readContent(
        context,
        label ? rest : node.children,
        depth + 1,
      );
      return [
        createBlock(context, depth, name, attrs, [
          createBlock(
            context,
            depth,
            "detailsSummary",
            {},
            canonicalInline(summary),
          ),
          createBlock(context, depth, "detailsContent", {}, content),
        ]),
      ];
    }
    if (name === "columns") {
      const columns = node.children.filter(
        (child): child is ContainerDirective =>
          child.type === "containerDirective" && child.name === "column",
      );
      const isValid =
        columns.length === node.children.length &&
        columns.length >= 2 &&
        columns.length <= 4;
      if (isValid) {
        const attrs = readAttributes(context, node, name);
        const content = columns.map((column) => {
          const own = readAttributes(context, column, "column");
          const blocks = readContent(context, column.children, depth + 1);
          return createBlock(context, depth, "column", own, blocks);
        });
        return [createBlock(context, depth, name, attrs, content)];
      }
    }
    if (name === "columns" || name === "column") {
      // Without columns around it the content still stands, one block below the other.
      addNote(context, "invalid_directive", node, name);
      return readBlocks(context, node.children, depth);
    }
  }

  const isKnown = context.schema === "page" && isDirectiveName(name);
  addNote(
    context,
    isKnown ? "invalid_directive" : "unknown_directive",
    node,
    name,
  );
  const lines = sourceOf(context, node).split("\n");
  const asText = (text: string) =>
    createBlock(context, depth, "paragraph", {}, linesOf(context, node, text));
  const closing = /:{3,}\s*$/.exec(lines.length > 1 ? lines.at(-1)! : "");
  return [
    asText(lines[0]!.trim()),
    ...readBlocks(context, label ? rest : node.children, depth),
    ...(closing ? [asText(closing[0].trim())] : []),
  ];
}
