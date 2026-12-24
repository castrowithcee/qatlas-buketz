import { Fragment, Slice, type Node, type Schema } from "@tiptap/pm/model";
import { tokenize } from "@/lib/formulas/lexer";

/** Between the text of a formula and the document it is edited in: lines of text and fields. */

/** The ids of the fields that lead to one, itself the last one. */
export type FieldPath = readonly string[];

export const pathOf = (node: Node): FieldPath | null =>
  node.type.name === "field" ? (node.attrs.path as string[]) : null;

export const storedPath = (path: FieldPath) =>
  path.map((id) => `{#${id}}`).join(".");

function linesOf(schema: Schema, parts: (string | FieldPath)[]): Node[] {
  const { line, field } = schema.nodes;
  const lines: Node[][] = [[]];
  for (const part of parts) {
    if (typeof part !== "string") {
      lines.at(-1)!.push(field!.create({ path: part }));
      continue;
    }
    for (const [index, text] of part.split("\n").entries()) {
      if (index > 0) lines.push([]);
      if (text) lines.at(-1)!.push(schema.text(text));
    }
  }
  return lines.map((content) => line!.create(null, content));
}

/** A stored formula with every field that is named by its id. */
export function readStored(schema: Schema, stored: string): Node {
  const parts: (string | FieldPath)[] = [];
  const tokens = tokenize(stored);
  let at = 0;
  for (let index = 0; index < tokens.length; index++) {
    const first = tokens[index]!;
    const path = idsIn(first);
    if (!path) continue;
    let { end } = first;
    // Fields that follow each other without a gap make up one path.
    while (tokens[index + 1]?.kind === "dot") {
      const next = tokens[index + 2];
      const ids = next && idsIn(next);
      if (!ids) break;
      path.push(...ids);
      end = next.end;
      index += 2;
    }
    parts.push(stored.slice(at, first.start), path);
    at = end;
  }
  parts.push(stored.slice(at));
  return schema.topNodeType.create(null, linesOf(schema, parts));
}

/** Null when it is something else than a field, or one with a name. */
export function idsIn(token: ReturnType<typeof tokenize>[number]) {
  if (token.kind !== "field") return null;
  const ids = token.parts.flatMap((part) => ("id" in part ? [part.id] : []));
  return ids.length === token.parts.length ? ids : null;
}

/** Text to be inserted, which goes on in the line of the cursor. */
export const textSlice = (schema: Schema, text: string) =>
  new Slice(
    Fragment.from(linesOf(schema, [text.replace(/\r\n?/g, "\n")])),
    1,
    1,
  );

/** A stretch of the text without a line break, or a field, with its place in the document. */
export type Span = {
  start: number;
  end: number;
  pos: number;
  path: FieldPath | null;
};
export type Written = { text: string; spans: Span[] };

/** What stands in the document as text. `isStep`: the field stands behind a dot. */
export function writeText(
  doc: Node,
  writeField: (path: FieldPath, isStep: boolean) => string,
): Written {
  let text = "";
  const spans: Span[] = [];
  doc.forEach((line, offset) => {
    if (offset > 0) text += "\n";
    const pos = offset + 1;
    if (line.childCount === 0) {
      spans.push({ start: text.length, end: text.length, pos, path: null });
    }
    line.forEach((node, inside) => {
      const path = pathOf(node);
      const start = text.length;
      text += path
        ? writeField(path, text.trimEnd().endsWith("."))
        : node.text!;
      spans.push({ start, end: text.length, pos: pos + inside, path });
    });
  });
  return { text, spans };
}

/** The last one that starts there or before. */
function spanAt(spans: Span[], key: "start" | "pos", at: number): Span {
  let low = 0;
  let high = spans.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (spans[middle]![key] <= at) low = middle;
    else high = middle - 1;
  }
  return spans[low]!;
}

export const spanAtText = ({ spans }: Written, at: number) =>
  spanAt(spans, "start", at);

/** Where a stretch of the text is in the document. A field is only found as a whole. */
export function toDocument(
  written: Written,
  { start, end }: { start: number; end: number },
): { from: number; to: number } {
  const place = (at: number, isEnd: boolean) => {
    const span = spanAtText(written, at);
    if (!span.path) return span.pos + Math.min(at, span.end) - span.start;
    const isBehind = at >= span.end || (isEnd && at > span.start);
    return span.pos + (isBehind ? 1 : 0);
  };
  const from = place(start, false);
  return { from, to: Math.max(from, place(end, true)) };
}

/** Where a position of the document is in the text. */
export function toText({ spans }: Written, pos: number): number {
  const span = spanAt(spans, "pos", pos);
  if (pos <= span.pos) return span.start;
  return span.path ? span.end : Math.min(span.end, span.start + pos - span.pos);
}
