/**
 * The links of a Markdown file of a collection, and the same text with them as references, images
 * and files of Qatlas One. Only the parser says what is text: nothing in code or HTML is a link.
 * Without database access.
 */

import type { Definition, Image, ImageReference, Nodes } from "mdast";
import type { Link, LinkReference } from "mdast";
import {
  isMarkdownTooLarge,
  MAX_MARKDOWN_BYTES,
} from "@/lib/pages/format/limits";
import { parseMarkdown } from "@/lib/pages/format/parser";
import { LimitError, type ReadLimit } from "@/lib/pages/format/parser-limits";
import { asCode, idDirectives, neutralizeDirectives, walk } from "./directives";
import { findTarget, type TargetIndex } from "./targets";

export interface Finding {
  /** Line in the Markdown, from 1. */
  line: number;
  /** As written. */
  text: string;
  kind: "page" | "file" | "image" | "issue";
  /** Origin of a page, path of a file, key of an issue as `github:owner/repository#12`. */
  target?: string;
  /** The heading it names. A reference cannot point at one, so it stays as text. */
  anchor?: string;
  reason?: "dead" | "ambiguous";
}

export interface TargetIds {
  pages: ReadonlyMap<string, string>;
  files: ReadonlyMap<string, string>;
  issues: ReadonlyMap<string, string>;
}

type ReadError = { code: ReadLimit; line?: number; limit?: number };

export type LinksResult =
  { ok: true; findings: Finding[] } | { ok: false; error: ReadError };

export type RewriteResult =
  | {
      ok: true;
      markdown: string;
      findings: Finding[];
      /** The text could not be made safe and stands as one code block. */
      asCode: boolean;
    }
  | { ok: false; error: ReadError };

type LinkNode = Link | Image | LinkReference | ImageReference;

interface Range {
  from: number;
  to: number;
}

interface Found extends Range {
  finding: Finding;
  isEmbed: boolean;
  /** Text the author gave, as Markdown, or the plain alias of a wiki link. */
  label: string;
  isWiki: boolean;
  /** The destination as written, which as a label says nothing. */
  written: string;
  title?: string;
  /** Where a link of the Markdown kind stands, for the text inside it. */
  inner?: Range;
  /** The paragraph it stands right in. */
  paragraph?: number;
  definition?: string;
}

const IMAGE = /\.(?:png|jpe?g|gif|webp)$/i;
const ISSUE =
  /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)\/?(?:[#?].*)?$/i;
const SCHEME = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;
const WIKI = /!?\[\[([^[\]\n]{1,500})\]\]/g;

const decode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** For ranges sorted by their start: whether one begins before `from` and ends at `to` or later. */
function surrounds(ranges: Range[]) {
  const starts = ranges.map(({ from }) => from);
  const ends: number[] = [];
  for (const { to } of ranges) ends.push(Math.max(to, ends.at(-1) ?? 0));
  return (from: number, to: number) => {
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (starts[middle]! < from) low = middle + 1;
      else high = middle;
    }
    return low > 0 && ends[low - 1]! >= to;
  };
}

const byStart = (a: Range, b: Range) => a.from - b.from;

interface Analysis {
  found: Found[];
  definitions: Map<string, Definition>;
  /** Uses of a definition that stay as they are. */
  kept: Set<string>;
  isFormatted: (from: number, to: number) => boolean;
}

/** `path` is the file the text comes from. Throws `LimitError`. */
function analyze(source: string, index: TargetIndex, path: string): Analysis {
  const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
  const breaks = Array.from(source.matchAll(/\n/g), (match) => match.index);
  const lineAt = (offset: number) => {
    let low = 0;
    let high = breaks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (breaks[middle]! < offset) low = middle + 1;
      else high = middle;
    }
    return low + 1;
  };
  const rangeOf = (node: Nodes): Range => ({
    from: node.position!.start.offset!,
    to: node.position!.end.offset!,
  });

  const texts: Range[] = [];
  const paragraphStarts = new Set<number>();
  /** What no wiki link reaches into; `isLiteral` ones it may not contain either. */
  const masks: (Range & { isLiteral: boolean })[] = [];
  const formats: Range[] = [];
  const links: { node: LinkNode; parent: Nodes }[] = [];
  const definitions = new Map<string, Definition>();
  walk(parseMarkdown(source), (node, parent) => {
    switch (node.type) {
      case "paragraph":
        // Not the title of a directive, where no block can stand.
        if (!node.data) paragraphStarts.add(rangeOf(node).from);
        texts.push(rangeOf(node));
        break;
      case "heading":
      case "tableCell":
        texts.push(rangeOf(node));
        break;
      case "inlineCode":
      case "html":
        masks.push({ ...rangeOf(node), isLiteral: true });
        break;
      case "emphasis":
      case "strong":
      case "delete":
        formats.push(rangeOf(node));
        break;
      case "textDirective":
        masks.push({ ...rangeOf(node), isLiteral: false });
        break;
      case "link":
      case "image":
      case "linkReference":
      case "imageReference":
        masks.push({ ...rangeOf(node), isLiteral: false });
        links.push({ node, parent: parent! });
        break;
      case "definition":
        if (!definitions.has(node.identifier)) {
          definitions.set(node.identifier, node);
        }
        break;
    }
  });
  texts.sort(byStart);
  masks.sort(byStart);
  formats.sort(byStart);
  const isMasked = surrounds(masks);

  const found: Found[] = [];
  const resolve = (
    link: string,
    isRelative: boolean,
    isEmbed: boolean,
  ): Pick<Finding, "kind" | "target" | "reason"> => {
    const target = findTarget(index, link, folder, isRelative);
    if (typeof target === "string") {
      const kind =
        isEmbed && IMAGE.test(link)
          ? "image"
          : /\.[a-z\d]{1,8}$/i.test(link) && !/\.(?:md|markdown)$/i.test(link)
            ? "file"
            : "page";
      return { kind, reason: target };
    }
    const kind =
      target.kind === "page"
        ? "page"
        : isEmbed && IMAGE.test(target.path)
          ? "image"
          : "file";
    return { kind, target: target.path };
  };
  /** The page of the file itself, for a link to a heading of it. */
  const self = () => findTarget(index, `/${path}`, "", false);

  let mask = 0;
  for (const text of texts) {
    for (const match of source.slice(text.from, text.to).matchAll(WIKI)) {
      let from = text.from + match.index;
      const to = from + match[0].length;
      let backslashes = 0;
      while (source[from - 1 - backslashes] === "\\") backslashes++;
      let isEmbed = match[0].startsWith("!");
      if (backslashes % 2 === 1) {
        if (!isEmbed) continue;
        isEmbed = false;
        from++;
      }
      while (mask < masks.length && masks[mask]!.from < from) mask++;
      let isHidden = isMasked(from, from + 1);
      for (let at = mask; at < masks.length && masks[at]!.from < to; at++) {
        isHidden ||= masks[at]!.isLiteral || masks[at]!.to > to;
      }
      if (isHidden) continue;
      // A table needs `\|` for the bar.
      const inside = match[1]!.replaceAll("\\|", "|");
      const bar = inside.indexOf("|");
      const address = (bar < 0 ? inside : inside.slice(0, bar)).trim();
      const alias = bar < 0 ? "" : inside.slice(bar + 1).trim();
      const hash = address.indexOf("#");
      const link = (hash < 0 ? address : address.slice(0, hash)).trim();
      const anchor = hash < 0 ? "" : address.slice(hash + 1).trim();
      if (!link && !anchor) continue;
      const own = link ? null : self();
      const target =
        own === null
          ? resolve(link, false, isEmbed)
          : typeof own === "string"
            ? { kind: "page" as const, reason: own }
            : { kind: "page" as const, target: own.path };
      found.push({
        from,
        to,
        isEmbed,
        isWiki: true,
        // A number is the width in pixels, which a page does not have.
        label: isEmbed && /^\d+(?:x\d+)?$/.test(alias) ? "" : alias,
        written: link,
        paragraph: paragraphStarts.has(text.from) ? text.from : undefined,
        finding: {
          line: lineAt(from),
          text: source.slice(from, to),
          ...target,
          ...(anchor && { anchor }),
        },
      });
    }
  }

  const isWiki = surrounds(
    found.map(({ from, to }) => ({ from, to })).sort(byStart),
  );
  const kept = new Set<string>();
  for (const { node, parent } of links) {
    const { from, to } = rangeOf(node);
    if (isWiki(from + 1, to)) continue;
    const definition =
      "identifier" in node ? definitions.get(node.identifier) : undefined;
    const target = "url" in node ? node : definition;
    if (!target) continue;
    const isEmbed = node.type === "image" || node.type === "imageReference";
    const keep = () => {
      if (definition) kept.add(definition.identifier);
    };
    const { url } = target;
    const issue = ISSUE.exec(url);
    let result: Pick<Finding, "kind" | "target" | "reason" | "anchor">;
    let written = url;
    if (issue && !isEmbed) {
      const [, owner, repository, number] = issue;
      const key = `github:${owner}/${repository}#${number}`.toLowerCase();
      result = { kind: "issue", target: key };
    } else if (SCHEME.test(url) || url === "") {
      keep();
      continue;
    } else {
      const hash = url.indexOf("#");
      written = decode(hash < 0 ? url : url.slice(0, hash));
      const anchor = hash < 0 ? "" : decode(url.slice(hash + 1));
      const own = written ? null : self();
      result = {
        ...(own === null
          ? resolve(written, true, isEmbed)
          : typeof own === "string"
            ? { kind: "page", reason: own }
            : { kind: "page", target: own.path }),
        ...(anchor && { anchor }),
      };
    }
    const children = "children" in node ? node.children : [];
    const inner =
      children.length > 0
        ? {
            from: rangeOf(children[0]!).from,
            to: rangeOf(children.at(-1)!).to,
          }
        : undefined;
    found.push({
      from,
      to,
      isEmbed,
      isWiki: false,
      label: isEmbed
        ? ((node as Image).alt ?? "")
        : inner
          ? source.slice(inner.from, inner.to)
          : "",
      written,
      title: target.title ?? undefined,
      inner,
      paragraph:
        parent.type === "paragraph" && !parent.data
          ? rangeOf(parent).from
          : undefined,
      definition: definition?.identifier,
      finding: {
        line: lineAt(from),
        text: source.slice(from, to),
        ...result,
      },
    });
  }
  found.sort(byStart);
  return {
    found,
    definitions,
    kept,
    isFormatted: surrounds(formats),
  };
}

function prepare(markdown: string): string {
  return markdown
    .toWellFormed()
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
}

function guarded<T>(
  markdown: string,
  read: (source: string) => T,
): T | { ok: false; error: ReadError } {
  if (isMarkdownTooLarge(markdown)) {
    const code = "markdown_too_large";
    return { ok: false, error: { code, limit: MAX_MARKDOWN_BYTES } };
  }
  try {
    return read(prepare(markdown));
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    const { code, line, limit } = error;
    return { ok: false, error: { code, line, ...(limit && { limit }) } };
  }
}

export function findLinks(
  markdown: string,
  index: TargetIndex,
  path: string,
): LinksResult {
  return guarded(markdown, (source) => ({
    ok: true as const,
    findings: analyze(neutralizeDirectives(source), index, path).found.map(
      ({ finding }) => finding,
    ),
  }));
}

const escapeLabel = (text: string) =>
  text.replace(/[\\`*_[\]<>&:~!@.|]/g, "\\$&");
const attribute = (value: string) =>
  `"${value.replaceAll("&", "&amp;").replaceAll('"', "&#x22;").replace(/\s+/g, " ")}"`;

/** Whether a label only repeats where the link goes. */
function saysNothing({ label, written, finding }: Found): boolean {
  const names = [written, finding.target ?? ""].flatMap((path) => {
    const name = baseName(path);
    return [path, name, name.replace(/\.[a-z\d]{1,8}$/i, "")];
  });
  if (finding.kind === "issue") {
    names.push(`#${finding.target!.slice(finding.target!.indexOf("#") + 1)}`);
  }
  const plain = label.replace(/\\(?=[\p{P}\p{S}])/gu, "").toLowerCase();
  return names.some((name) => name.toLowerCase() === plain);
}

interface Edit extends Range {
  text: string;
}

/** The edits inside a range: the last ones made, as the links are done from the end of the text. */
function editsIn(edits: Edit[], { from, to }: Range): Edit[] {
  let first = edits.length;
  while (first > 0 && edits[first - 1]!.from < to) first--;
  return edits
    .slice(first)
    .filter((edit) => edit.from >= from)
    .sort(byStart);
}

function splice(source: string, range: Range, edits: Edit[]): string {
  let result = "";
  let done = range.from;
  for (const edit of edits) {
    if (edit.from < done || edit.to > range.to) continue;
    result += source.slice(done, edit.from) + edit.text;
    done = edit.to;
  }
  return result + source.slice(done, range.to);
}

/** The line a block directive may take the place of, null where it would break the text around. */
function blockRange(
  source: string,
  { from, to, paragraph }: Found,
  isFormatted: Analysis["isFormatted"],
): Edit | null {
  if (paragraph === undefined || isFormatted(from, to)) return null;
  const lineStart = source.lastIndexOf("\n", from - 1) + 1;
  const end = source.indexOf("\n", to);
  if (source.slice(to, end < 0 ? source.length : end).trim() !== "") {
    return null;
  }
  const before = source.slice(lineStart, from);
  // Not behind the box of a task, which would be lost.
  if (!/^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?$/.test(before)) return null;
  const first = source.slice(
    source.lastIndexOf("\n", paragraph - 1) + 1,
    paragraph,
  );
  if (!/^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?$/.test(first)) return null;
  if (from === paragraph) return { from, to, text: "" };
  const prefix = first.replace(/[^>\t]/g, " ");
  const quotes = (text: string) => text.replace(/[^>]/g, "");
  if (quotes(before) !== quotes(prefix)) return null;
  return { from: lineStart, to, text: prefix };
}

/**
 * Where a target has an ID, the link becomes a reference, image or file of it, else it stays as
 * the text it is. Directives of the source that name objects become text first.
 */
export function rewriteLinks(
  markdown: string,
  index: TargetIndex,
  path: string,
  ids: TargetIds,
): RewriteResult {
  return guarded(markdown, (original) => {
    const source = neutralizeDirectives(original);
    const { found, definitions, kept, isFormatted } = analyze(
      source,
      index,
      path,
    );
    const used = new Set<string>();
    const edits: Edit[] = [];
    const add = (edit: Edit) => edits.push(edit);
    /** Definitions whose uses were all replaced. */
    const replaced = new Set<string>();

    // Backwards, so that what stands inside a link is done before the link.
    for (const item of found.toReversed()) {
      const { finding, from, to, definition } = item;
      const { kind, target, anchor, reason } = finding;
      const isSelf =
        kind === "page" && item.written === "" && anchor !== undefined;
      const known =
        kind === "issue" ? ids.issues : kind === "page" ? ids.pages : ids.files;
      const id = reason ? undefined : known.get(target!);
      const hasId = id !== undefined && /^[A-Za-z0-9_-]{1,64}$/.test(id);

      if (isSelf && !reason) {
        add({ from, to, text: item.label || escapeLabel(`#${anchor}`) });
      } else if (!hasId) {
        // A wiki link is text already, an address of an issue stays a link.
        if (item.isWiki || kind === "issue") {
          if (definition) kept.add(definition);
          continue;
        }
        const open = source.indexOf("[", from);
        if (definition) {
          const label = item.inner
            ? source.slice(item.inner.from, item.inner.to)
            : escapeLabel(item.label);
          const url = definitions.get(definition)!.url.replace(/\s/g, "%20");
          const mark = item.isEmbed ? "!" : "";
          add({ from, to, text: `${mark}\\[${label}](${url})` });
          replaced.add(definition);
        } else add({ from: open, to: open, text: "\\" });
        continue;
      } else {
        const type =
          kind === "issue" ? "task" : kind === "page" ? "page" : "file";
        used.add(id);
        const ref = `:ref{${type}="${id}"}`;
        // A block has no place for a text of its own, except the alternative text of an image.
        const block =
          type === "file" &&
          (kind === "image" || item.label === "" || saysNothing(item))
            ? blockRange(source, item, isFormatted)
            : null;
        let text: string;
        if (block) {
          const alt =
            kind === "image" && item.label ? escapeLabel(item.label) : "";
          const caption = item.title ? ` caption=${attribute(item.title)}` : "";
          text =
            kind === "image"
              ? `${block.text}::image[${alt}]{file="${id}"${caption}}`
              : `${block.text}::file{file="${id}"}`;
          add({ from: block.from, to: block.to, text });
        } else {
          let label = "";
          if (item.label && !saysNothing(item)) {
            label =
              item.isWiki || item.isEmbed
                ? escapeLabel(item.label)
                : splice(source, item.inner!, editsIn(edits, item.inner!));
          }
          const heading = anchor ? escapeLabel(`#${anchor}`) : "";
          text = label
            ? `${label} (${ref}${heading && `, ${heading}`})`
            : `${ref}${heading && ` (${heading})`}`;
          // Behind a colon it would not be read as a directive.
          if (text.startsWith(":") && source[from - 1] === ":") {
            text = ` ${text}`;
          }
          add({ from, to, text });
        }
      }
      if (definition) replaced.add(definition);
    }

    for (const identifier of replaced) {
      if (kept.has(identifier)) continue;
      const { start, end } = definitions.get(identifier)!.position!;
      add({ from: start.offset!, to: end.offset!, text: "" });
    }
    edits.sort((a, b) => a.from - b.from || b.to - a.to);
    let result = splice(source, { from: 0, to: source.length }, edits);
    // The last guard: every directive with an ID is one written here.
    const isSafe = idDirectives(result).every(({ values }) =>
      values.some((value) => used.has(value)),
    );
    if (!isSafe) result = asCode(source);
    return {
      ok: true as const,
      markdown: result,
      findings: found.map(({ finding }) => finding),
      asCode: !isSafe,
    };
  });
}
