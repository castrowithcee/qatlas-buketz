/** Check of a page from untrusted input. Unknown blocks, inline objects and marks are no error. */

import { idProblem, isBlockId } from "./ids";
import { hasUnknownInline } from "./canonical";
import { MAX_BLOCKS, MAX_DEPTH, MAX_PARAGRAPH_SYNTAX } from "./limits";
import {
  childPlace,
  isBlockAt,
  isObject,
  MARKS,
  NODES,
  type NodeSpec,
  type Place,
} from "./schema";
import { FORMAT_VERSION, type Inline, type Page } from "./types";
import { countSyntax } from "./write-inline";

/** `page` is the full schema, `text` the smaller one of descriptions and comments. */
export type SchemaName = "page" | "text";

export type IssueCode =
  | "invalid_page"
  | "invalid_format_version"
  | "invalid_node"
  | "invalid_mark"
  | "child_not_allowed"
  | "children_missing"
  | "too_many_children"
  | "table_not_rectangular"
  | "unknown_property"
  | "unknown_attribute"
  | "invalid_attribute"
  | "missing_attribute"
  | "invalid_text"
  | "duplicate_mark"
  | "id_missing"
  | "id_invalid"
  | "id_duplicate"
  | "too_many_blocks"
  | "too_deep"
  /** More marks and objects in one text than Markdown could be read back with. */
  | "paragraph_too_complex"
  | "data_too_deep"
  | "not_storable";

export interface Issue {
  code: IssueCode;
  path: (string | number)[];
  /** The closest block around the place that has a valid ID. */
  blockId?: string;
  /** The violated limit. */
  limit?: number;
}

export type CheckResult =
  { ok: true; page: Page } | { ok: false; issues: Issue[] };

const MAX_ISSUES = 100;
/** Nesting of the JSON itself, also inside preserved data, which later serialising recurses into. */
const MAX_DATA_DEPTH = 100;

/** A path as a linked list, built into an array only for an issue. */
type Trail = { up: Trail; key: string | number } | null;

function toPath(trail: Trail): (string | number)[] {
  const path: (string | number)[] = [];
  for (let t = trail; t; t = t.up) path.push(t.key);
  return path.reverse();
}

interface Entry {
  node: unknown;
  trail: Trail;
  place: Place;
  /** Level of the closest block around the node. */
  depth: number;
  blockId?: string;
  parent: string;
  index: number;
}

type Report = (
  code: IssueCode,
  trail: Trail,
  blockId?: string,
  limit?: number,
) => void;

export function checkPage(
  input: unknown,
  schema: SchemaName = "page",
): CheckResult {
  const issues: Issue[] = [];
  const report: Report = (code, trail, blockId, limit) => {
    if (issues.length >= MAX_ISSUES && limit === undefined) return;
    issues.push({ code, path: toPath(trail), blockId, limit });
  };
  const failed = (): CheckResult => ({ ok: false, issues });

  if (
    !isObject(input) ||
    input.type !== "doc" ||
    (input.content !== undefined && !Array.isArray(input.content))
  ) {
    report("invalid_page", null);
    return failed();
  }
  const version = input.formatVersion;
  if (!Number.isInteger(version) || (version as number) < 1) {
    report("invalid_format_version", { up: null, key: "formatVersion" });
    return failed();
  }
  // A newer format may add attributes to known types; they are kept.
  const strict = (version as number) <= FORMAT_VERSION;
  if (strict) {
    checkKeys(input, ["formatVersion", "type", "content"], null, report);
  }

  const seen = new Set<string>();
  let blocks = 0;
  const texts: Pick<Entry, "node" | "trail" | "blockId">[] = [];
  const stack: Entry[] = [];
  const pushChildren = (
    content: unknown[],
    from: Omit<Entry, "node" | "index" | "trail">,
    trail: Trail,
  ) => {
    const up = { up: trail, key: "content" };
    // Reversed, so that the stack yields document order.
    for (let index = content.length - 1; index >= 0; index--) {
      stack.push({
        ...from,
        node: content[index],
        index,
        trail: { up, key: index },
      });
    }
  };
  pushChildren(
    (input.content as unknown[] | undefined) ?? [],
    { place: "block", depth: 0, parent: "doc" },
    null,
  );

  while (stack.length > 0) {
    const { node, trail, place, parent, index, ...entry } = stack.pop()!;
    let { depth, blockId } = entry;
    if (!isObject(node) || typeof node.type !== "string" || node.type === "") {
      // Inside an unknown block anything is kept.
      if (place !== "opaque") report("invalid_node", trail, blockId);
      continue;
    }
    if (isBlockAt(node, place)) {
      if (NODES.get(node.type)?.group !== "part") depth++;
      if (++blocks > MAX_BLOCKS) {
        report("too_many_blocks", trail, blockId, MAX_BLOCKS);
        return failed();
      }
      if (depth > MAX_DEPTH) {
        report("too_deep", trail, blockId, MAX_DEPTH);
        return failed();
      }
    }
    const attrs = isObject(node.attrs) ? node.attrs : undefined;
    if (place !== "inline" && isBlockId(attrs?.id)) blockId = attrs.id;
    const problem = idProblem(node, place, seen);
    if (problem) report(problem, trail, blockId);

    const spec = NODES.get(node.type);
    if (place !== "opaque") {
      const known = spec !== undefined || node.type === "text";
      if (known && !fits(node.type, spec, parent, index)) {
        report("child_not_allowed", trail, blockId);
      }
      if (spec?.pageOnly && schema === "text") {
        report("child_not_allowed", trail, blockId);
      }
      if (node.type === "text") {
        checkText(node, parent, trail, blockId, strict, report);
      } else if (spec) {
        checkNode(node, spec, trail, blockId, strict, report);
      }
    }
    if (
      place === "block" &&
      (spec?.content === "inline" || spec?.content === "text")
    ) {
      texts.push({ node, trail, blockId });
    }
    if (Array.isArray(node.content)) {
      pushChildren(
        node.content,
        {
          place: childPlace(node, place),
          depth,
          blockId,
          parent: node.type,
        },
        trail,
      );
    }
  }

  checkData(input, report);
  // Counting relies on everything above.
  if (issues.length === 0) {
    for (const { node, trail, blockId } of texts) {
      const { type, content } = node as { type: string; content?: unknown[] };
      if (!content || hasUnknownInline(content)) continue;
      const count = countSyntax(content as Inline[], {
        place: type === "paragraph" ? "paragraph" : "line",
        inCell: type === "tableHeader" || type === "tableCell",
      });
      if (count > MAX_PARAGRAPH_SYNTAX) {
        report("paragraph_too_complex", trail, blockId, MAX_PARAGRAPH_SYNTAX);
      }
    }
  }
  return issues.length > 0 ? failed() : { ok: true, page: input as never };
}

/** Whether a known node may stand as this child. Unknown parents take anything. */
function fits(
  type: string,
  spec: NodeSpec | undefined,
  parent: string,
  index: number,
): boolean {
  const content = parent === "doc" ? "blocks" : NODES.get(parent)?.content;
  switch (content) {
    case undefined:
      return true;
    case "blocks":
      return spec?.group === "block";
    case "item":
      return index === 0 ? type === "paragraph" : spec?.group === "block";
    case "inline":
      return type === "text" || spec?.group === "inline";
    case "text":
    case "code":
      return type === "text";
    case "none":
      return false;
    default:
      return "exactly" in content
        ? content.exactly[index] === type
        : content.anyOf.includes(type);
  }
}

function checkKeys(
  value: Record<string, unknown>,
  allowed: string[],
  trail: Trail,
  report: Report,
  blockId?: string,
) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      report("unknown_property", { up: trail, key }, blockId);
    }
  }
}

function checkAttrs(
  node: Record<string, unknown>,
  spec: { attrs?: NodeSpec["attrs"]; required?: string[] },
  hasId: boolean,
  trail: Trail,
  blockId: string | undefined,
  strict: boolean,
  report: Report,
): Record<string, unknown> {
  const up = { up: trail, key: "attrs" };
  if (node.attrs !== undefined && !isObject(node.attrs)) {
    report("invalid_attribute", up, blockId);
  }
  const attrs = isObject(node.attrs) ? node.attrs : {};
  for (const key of Object.keys(attrs)) {
    if (key === "id" && hasId) continue;
    // hasOwn: a key like `constructor` must not reach the prototype.
    if (spec.attrs && Object.hasOwn(spec.attrs, key)) {
      if (!spec.attrs[key]!(attrs[key])) {
        report("invalid_attribute", { up, key }, blockId);
      }
    } else if (strict) {
      report("unknown_attribute", { up, key }, blockId);
    }
  }
  for (const key of spec.required ?? []) {
    if (!Object.hasOwn(attrs, key)) {
      report("missing_attribute", { up, key }, blockId);
    }
  }
  return attrs;
}

function checkNode(
  node: Record<string, unknown>,
  spec: NodeSpec,
  trail: Trail,
  blockId: string | undefined,
  strict: boolean,
  report: Report,
) {
  const inline = spec.group === "inline";
  if (strict) {
    const keys = ["type", "attrs", inline ? "marks" : "content"];
    checkKeys(node, keys, trail, report, blockId);
  }
  const attrs = checkAttrs(
    node,
    spec,
    spec.id === true,
    trail,
    blockId,
    strict,
    report,
  );
  if (inline) checkMarks(node, false, trail, blockId, strict, report);

  if (node.type === "bookmark") {
    const has = (key: string) => Object.hasOwn(attrs, key);
    const internal = has("kind") || has("target");
    const external = has("href") || has("title");
    if (
      internal === external ||
      (internal ? !(has("kind") && has("target")) : !has("href"))
    ) {
      report("invalid_attribute", { up: trail, key: "attrs" }, blockId);
    }
  }

  const { content } = node;
  const up = { up: trail, key: "content" };
  if (content !== undefined && !Array.isArray(content)) {
    report("invalid_node", up, blockId);
    return;
  }
  const length = content?.length ?? 0;
  const rule = spec.content;
  if (rule === "none") {
    if (length > 0) report("child_not_allowed", up, blockId);
    return;
  }
  let min = rule === "blocks" || rule === "item" ? 1 : 0;
  let max = Infinity;
  if (typeof rule === "object") {
    if ("exactly" in rule) min = max = rule.exactly.length;
    else ({ min, max = Infinity } = rule);
  }
  if (length < min) report("children_missing", up, blockId);
  if (length > max) report("too_many_children", up, blockId);

  if (node.type === "table" && content) {
    let width: number | undefined;
    for (const row of content) {
      if (!isObject(row) || row.type !== "tableRow") continue;
      const cells = Array.isArray(row.content) ? row.content.length : 0;
      width ??= cells;
      if (cells !== width) {
        report("table_not_rectangular", up, blockId);
        break;
      }
    }
  }
}

function checkText(
  node: Record<string, unknown>,
  parent: string,
  trail: Trail,
  blockId: string | undefined,
  strict: boolean,
  report: Report,
) {
  if (strict) {
    checkKeys(node, ["type", "text", "marks"], trail, report, blockId);
  }
  const code = parent === "codeBlock";
  // Line break and tab are characters only in a code block.
  const forbidden = code ? /(?![\n\t])\p{Cc}/u : /\p{Cc}/u;
  const { text } = node;
  if (typeof text !== "string" || text === "" || forbidden.test(text)) {
    report("invalid_text", { up: trail, key: "text" }, blockId);
  }
  checkMarks(node, code, trail, blockId, strict, report);
}

function checkMarks(
  node: Record<string, unknown>,
  code: boolean,
  trail: Trail,
  blockId: string | undefined,
  strict: boolean,
  report: Report,
) {
  const { marks } = node;
  if (marks === undefined) return;
  const up = { up: trail, key: "marks" };
  if (!Array.isArray(marks)) {
    report("invalid_mark", up, blockId);
    return;
  }
  const seen = new Set<string>();
  marks.forEach((mark: unknown, index) => {
    const at = { up, key: index };
    if (!isObject(mark) || typeof mark.type !== "string" || mark.type === "") {
      report("invalid_mark", at, blockId);
      return;
    }
    const spec = MARKS.get(mark.type);
    if (!spec) return;
    if (code) report("invalid_mark", at, blockId);
    if (seen.has(mark.type)) report("duplicate_mark", at, blockId);
    seen.add(mark.type);
    if (strict) checkKeys(mark, ["type", "attrs"], at, report, blockId);
    const attrs = checkAttrs(mark, spec, false, at, blockId, strict, report);
    if (
      mark.type === "color" &&
      !Object.hasOwn(attrs, "text") &&
      !Object.hasOwn(attrs, "background")
    ) {
      report("missing_attribute", { up: at, key: "attrs" }, blockId);
    }
  });
}

/** Everything, preserved data included, has to be storable as JSON in PostgreSQL. */
function checkData(input: unknown, report: Report) {
  const storable = (text: string) =>
    !text.includes("\0") && text.isWellFormed();
  const stack: [unknown, Trail, number][] = [[input, null, 0]];
  while (stack.length > 0) {
    const [value, trail, depth] = stack.pop()!;
    if (typeof value === "string") {
      if (!storable(value)) report("not_storable", trail);
    } else if (typeof value === "object" && value !== null) {
      if (depth >= MAX_DATA_DEPTH) {
        report("data_too_deep", trail, undefined, MAX_DATA_DEPTH);
        return;
      }
      for (const [name, child] of Object.entries(value)) {
        const key = Array.isArray(value) ? Number(name) : name;
        if (!storable(name)) report("not_storable", { up: trail, key });
        stack.push([child, { up: trail, key }, depth + 1]);
      }
    }
  }
}
