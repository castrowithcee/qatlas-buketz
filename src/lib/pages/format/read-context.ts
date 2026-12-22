/** What reading Markdown shares between blocks and text. */

import type { Definition, Node, PhrasingContent } from "mdast";
import type {
  ContainerDirective,
  LeafDirective,
  TextDirective,
} from "mdast-util-directive";
import { isBlockId } from "./ids";
import { NODES } from "./schema";
import { REFERENCE_KINDS, type ReferenceKind } from "./types";
import type { SchemaName } from "./validate";

export type NoteCode =
  /** Shown as text: HTML, footnotes, directives this schema does not know, and directives that lack something. */
  | "html_as_text"
  | "footnote_as_text"
  | "unknown_directive"
  | "invalid_directive"
  /** Left out: an attribute of a directive, or what stands behind the language of a code block. */
  | "attribute_ignored"
  | "code_info_ignored"
  /** An image from elsewhere became a link. */
  | "image_as_link"
  /** An address that is not allowed: its text stays. */
  | "address_removed"
  /** A link definition that nothing uses. */
  | "definition_ignored"
  /** A task in a numbered list lost its number. */
  | "number_ignored"
  /** Control characters were left out. */
  | "characters_removed";

export interface Note {
  code: NoteCode;
  /** Line in the Markdown, from 1. */
  line: number;
  /** What it is about, such as the address, shortened. */
  value?: string;
}

export const lineOf = (node: Node) => node.position?.start.line ?? 1;

const MAX_NOTES = 100;
const MAX_VALUE = 100;

export interface Context {
  source: string;
  schema: SchemaName;
  definitions: Map<string, { node: Definition; used: boolean }>;
  /** Characters taken from definitions, which can be used any number of times. */
  expanded: number;
  blocks: number;
  /** Of the block that is read, for errors. */
  line: number;
  notes: Note[];
  omittedNotes: number;
}

export function addNote(
  context: Context,
  code: NoteCode,
  node: Node,
  value?: string,
) {
  if (context.notes.length >= MAX_NOTES) {
    context.omittedNotes++;
    return;
  }
  context.notes.push({
    code,
    line: lineOf(node),
    ...(value !== undefined && {
      value: value.slice(0, MAX_VALUE).toWellFormed(),
    }),
  });
}

export function sourceOf(context: Context, node: Node): string {
  const { start, end } = node.position!;
  return context.source.slice(start.offset, end.offset);
}

/** Whether a directive has neither brackets nor braces. It is text such as `10:30`. */
export function isBare(context: Context, node: TextDirective): boolean {
  return sourceOf(context, node).length === node.name.length + 1;
}

/** Text outside of a code block has no line breaks, tabs or other control characters. */
export function toLine(context: Context, text: string, node: Node): string {
  const line = text.replace(/[\n\t]/g, " ");
  return removeControls(context, line, node);
}

export function removeControls(
  context: Context,
  text: string,
  node: Node,
): string {
  const kept = text.replace(/(?![\n\t])\p{Cc}/gu, "");
  if (kept !== text) addNote(context, "characters_removed", node);
  return kept;
}

/** The text of a label, for places without marks and objects. */
export function plainText(context: Context, nodes: PhrasingContent[]): string {
  let text = "";
  const stack: PhrasingContent[] = nodes.toReversed();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "break") text += " ";
    else if ("value" in node) text += node.value;
    else if (node.type === "textDirective" && isBare(context, node)) {
      text += sourceOf(context, node);
    } else if ("alt" in node) text += node.alt ?? "";
    else if ("children" in node) {
      for (const child of node.children.toReversed()) stack.push(child);
    }
  }
  return text;
}

type Directive = ContainerDirective | LeafDirective | TextDirective;

/**
 * The attributes of a directive that the schema allows under their names, numbers as numbers. Everything else is
 * noted and left out. `extra` names those the caller checks itself. A `paragraph` stands for a style, which shows no
 * ID.
 */
export function readAttributes(
  context: Context,
  directive: Directive,
  type: string | null,
  extra: string[] = [],
): Record<string, string | number> {
  const spec = type === null ? undefined : NODES.get(type);
  const hasId = spec?.id && type !== "paragraph";
  const result: Record<string, string | number> = {};
  for (const [name, text] of Object.entries(directive.attributes ?? {})) {
    const value = text ?? "";
    const number = /^\d{1,9}$/.test(value) ? Number(value) : undefined;
    const check =
      spec?.attrs && Object.hasOwn(spec.attrs, name)
        ? spec.attrs[name]
        : undefined;
    if (extra.includes(name)) result[name] = value;
    else if (name === "id" && hasId && isBlockId(value)) result.id = value;
    else if (check?.(value)) result[name] = value;
    else if (number !== undefined && check?.(number)) result[name] = number;
    else addNote(context, "attribute_ignored", directive, name);
  }
  return result;
}

/** The one attribute that names the kind of a target, such as `page="…"`. */
export function readTarget(
  attributes: Record<string, string | number>,
): { kind: ReferenceKind; target: string } | null {
  const kinds = REFERENCE_KINDS.filter((kind) =>
    Object.hasOwn(attributes, kind),
  );
  const [kind] = kinds;
  if (!kind || kinds.length > 1) return null;
  const target = attributes[kind];
  return NODES.get("reference")!.attrs!.target!(target)
    ? { kind, target: String(target) }
    : null;
}
