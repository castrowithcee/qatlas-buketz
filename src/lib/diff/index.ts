import { structuredPatch } from "diff";

/**
 * Line based comparison of two states of a titled text, as unified diff and as blocks of changes.
 * The compared text is the title, an empty line and the body, so line 1 is the title.
 */

export type DiffDocument = { title: string; body: string };

export type DiffLine = {
  type: "context" | "removed" | "added";
  text: string;
};

export type DiffBlock = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
};

export type Comparison = {
  /** Empty when nothing differs. */
  unified: string;
  blocks: DiffBlock[];
};

const CONTEXT = 3;
/**
 * The search costs about the square of the number of differing lines and runs in the app process.
 * Beyond this the middle part is reported as replaced as a whole.
 */
export const MAX_DIFFERING_LINES = 1000;

/** Every line ends with a line break, so that the last one compares like the others. */
function textOf({ title, body }: DiffDocument): string {
  const text = body === "" ? title : `${title}\n\n${body}`;
  const unix = text.replace(/\r\n?/g, "\n");
  return unix.endsWith("\n") ? unix : `${unix}\n`;
}

const TYPES = { " ": "context", "-": "removed", "+": "added" } as const;
const PREFIXES = { context: " ", removed: "-", added: "+" } as const;

/** One block without searching: what both ends share stays, everything between is replaced. */
function replacement(before: string, after: string): DiffBlock {
  const a = before.slice(0, -1).split("\n");
  const b = after.slice(0, -1).split("\n");
  const shortest = Math.min(a.length, b.length);
  let head = 0;
  while (head < shortest && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < shortest - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const from = Math.max(0, head - CONTEXT);
  const kept = Math.min(tail, CONTEXT);
  const line = (type: DiffLine["type"]) => (text: string) => ({ type, text });
  const lines = [
    ...a.slice(from, head).map(line("context")),
    ...a.slice(head, a.length - tail).map(line("removed")),
    ...b.slice(head, b.length - tail).map(line("added")),
    ...a.slice(a.length - tail, a.length - tail + kept).map(line("context")),
  ];
  return {
    oldStart: from + 1,
    oldLines: a.length - tail + kept - from,
    newStart: from + 1,
    newLines: b.length - tail + kept - from,
    lines,
  };
}

/** The labels name the two sides in the header of the unified diff. */
export function compareDocuments(
  before: DiffDocument,
  after: DiffDocument,
  labels: { before: string; after: string },
): Comparison {
  const [a, b] = [textOf(before), textOf(after)];
  if (a === b) return { unified: "", blocks: [] };
  const patch = structuredPatch("a", "b", a, b, "", "", {
    context: CONTEXT,
    maxEditLength: MAX_DIFFERING_LINES,
  });
  const blocks: DiffBlock[] = patch
    ? patch.hunks.map(({ lines, ...range }) => ({
        ...range,
        lines: lines.map((line) => ({
          type: TYPES[line[0] as keyof typeof TYPES],
          text: line.slice(1),
        })),
      }))
    : [replacement(a, b)];
  const unified = [
    `--- ${labels.before}`,
    `+++ ${labels.after}`,
    ...blocks.flatMap((block) => [
      `@@ -${block.oldStart},${block.oldLines} +${block.newStart},${block.newLines} @@`,
      ...block.lines.map(({ type, text }) => PREFIXES[type] + text),
    ]),
    "",
  ].join("\n");
  return { unified, blocks };
}
