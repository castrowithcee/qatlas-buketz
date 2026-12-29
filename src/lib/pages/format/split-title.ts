/** A Markdown document that becomes a page: its title apart from its content. */

import type { Nodes, RootContent } from "mdast";
import { isMarkdownTooLarge, MAX_MARKDOWN_BYTES } from "./limits";
import { parseMarkdown } from "./parser";
import { LimitError, type ReadLimit } from "./parser-limits";
import { normalizePageTitle } from "../rules";

export type SplitResult =
  | {
      ok: true;
      /** From the front matter, else from the first heading; null when neither gives a title. */
      title: string | null;
      /** Without front matter and the heading taken as title, lines keep their numbers. */
      markdown: string;
    }
  | {
      ok: false;
      error: { code: ReadLimit; line?: number; limit?: number };
    };

// Only a block whose lines look like YAML, so that a page starting with a thematic break loses nothing.
export const FRONT_MATTER =
  /^---[ \t]*\n(?=(?:#.*\n)*\w[\w-]*[ \t]*:)((?:(?:\w[\w-]*[ \t]*:.*|[ \t]+.*|-[ \t].*|#.*|)\n)*?)(?:---|\.\.\.)[ \t]*(?:\n|$)/;

/** A top level key of the front matter as far as it is a scalar in one line. */
export function frontMatterValue(block: string, key: string): string | null {
  const line = new RegExp(`^${key}[ \\t]*:[ \\t]+(.*?)[ \\t]*$`, "m");
  const value = line.exec(block)?.[1];
  if (!value) return null;
  const double = /^("(?:\\.|[^"\\])*")(?:[ \t]+#.*)?$/.exec(value);
  if (double) {
    try {
      return JSON.parse(double[1]!) as string;
    } catch {
      return null;
    }
  }
  const single = /^'((?:''|[^'])*)'(?:[ \t]+#.*)?$/.exec(value);
  if (single) return single[1]!.replaceAll("''", "'");
  if (/^["'[\]{}&*!|>%@`#]/.test(value)) return null;
  const plain = value.replace(/[ \t]+#.*$/, "");
  return /^(?:~|null)$/i.test(plain) ? null : plain;
}

/** A list of the front matter, which may also be a single value. Null without the key. */
export function frontMatterList(block: string, key: string): string[] | null {
  const found = new RegExp(
    `^${key}[ \\t]*:(.*)$((?:\\n[ \\t]*-[ \\t].*)*)`,
    "m",
  ).exec(block);
  if (!found) return null;
  const inline = found[1]!.trim();
  const flow = /^\[(.*)\](?:[ \t]+#.*)?$/.exec(inline);
  // shortcut: no list in brackets over several lines, it counts as not said.
  if (!flow && inline.startsWith("[")) return null;
  const tokens = flow
    ? (flow[1]!.match(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^,\s"'][^,]*/g) ?? [])
    : inline && !inline.startsWith("#")
      ? [inline]
      : found[2]!
          .split("\n")
          .slice(1)
          .map((line) => line.replace(/^[ \t]*-/, ""));
  return tokens.flatMap(
    (token) => frontMatterValue(`x: ${token.trim()}`, "x") ?? [],
  );
}

function textOf(node: Nodes): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (node.type === "image") return node.alt ?? "";
  if (node.type === "break") return " ";
  return "children" in node ? node.children.map(textOf).join("") : "";
}

const newlines = (text: string) => "\n".repeat(text.split("\n").length - 1);

export function splitTitle(input: string): SplitResult {
  if (isMarkdownTooLarge(input)) {
    const code = "markdown_too_large";
    return { ok: false, error: { code, limit: MAX_MARKDOWN_BYTES } };
  }
  let source = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const front = FRONT_MATTER.exec(source);
  if (front) source = newlines(front[0]) + source.slice(front[0].length);
  let heading: RootContent | undefined;
  try {
    heading = parseMarkdown(source).children.find(
      ({ type }) => type === "heading",
    );
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    const { code, line, limit } = error;
    return { ok: false, error: { code, line, ...(limit && { limit }) } };
  }
  const named = front && frontMatterValue(front[1]!, "title");
  const fromFront = named ? normalizePageTitle(named) : null;
  const fromHeading = heading ? normalizePageTitle(textOf(heading)) : null;
  const title = fromFront ?? fromHeading;
  // A heading that is not the title stays.
  if (heading && title !== null && fromHeading === title) {
    const { start, end } = heading.position!;
    source =
      source.slice(0, start.offset) +
      newlines(source.slice(start.offset, end.offset)) +
      source.slice(end.offset);
  }
  return { ok: true, title, markdown: source };
}
