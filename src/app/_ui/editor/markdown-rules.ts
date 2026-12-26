/** Markdown as it is typed becomes what it stands for, in the notation in which pages are written as Markdown. */

import { InputRule } from "@tiptap/pm/inputrules";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { CALLOUT_KINDS } from "@/lib/pages/format/types";
import { isAllowedUrl } from "@/lib/pages/format/url";
import { isItem, isList, isPlain } from "./block-range";
import { asStep, type Change } from "./change";
import { convertBlocks, type Target } from "./convert";
import { convertItem, insertBlock } from "./insert";
import { setMarkBetween } from "./marks";

const rule = (pattern: RegExp, change: (match: RegExpMatchArray) => Change) =>
  new InputRule(
    pattern,
    ({ tr }, match, start, end) => {
      tr.delete(start, end);
      return change(match)(tr) ? asStep(tr) : null;
    },
    { inCodeMark: false },
  );

/** Whether the text stands right behind the bullet, where nothing but a paragraph can be. */
const beginsItem = ({ selection: { $from } }: Transaction) =>
  $from.depth > 1 && isItem($from.node(-1)) && $from.index(-1) === 0;

/** Goes on with the list right before, if there is one of the same kind. */
function joinLists(tr: Transaction) {
  const { $from } = tr.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if (!isList($from.node(depth))) continue;
    const at = $from.before(depth);
    if (tr.doc.resolve(at).nodeBefore?.type === $from.node(depth).type) {
      tr.join(at);
    }
    return;
  }
}

/** Only for a paragraph, or the item it stands for: elsewhere the characters mean themselves. */
const listRule = (pattern: RegExp, target: (match: string[]) => Target) =>
  rule(pattern, (match) => (tr) => {
    if (tr.selection.$from.parent.type.name !== "paragraph") return false;
    const { type, attrs } = target(match);
    // A bullet in a bullet list stays text, a checkbox makes the item a task.
    if (beginsItem(tr) && type !== "taskList") return false;
    const isDone = beginsItem(tr)
      ? convertItem(type)(tr)
      : convertBlocks({ type, attrs })(tr);
    if (!isDone) return false;
    if (/x/i.test(match[1] ?? "")) {
      const { $from } = tr.selection;
      tr.setNodeAttribute($from.before(-1), "checked", true);
    }
    joinLists(tr);
    return true;
  });

/** Between two delimiters, neither beginning nor ending with a space. */
const INSIDE = (not: string) => `([^${not}\\s](?:[^${not}]*[^${not}\\s])?)`;
const between = (delimiter: string, not: string, before = "") =>
  new RegExp(
    `(?<![${before}\\\\${not}])${delimiter}${INSIDE(not)}${delimiter}$`,
    "u",
  );

const markRule = (
  pattern: RegExp,
  mark: string,
  /** Length of what stands before the text. */
  opening: number,
  attrs: (
    match: RegExpMatchArray,
  ) => Record<string, unknown> | null = () => ({}),
) =>
  new InputRule(
    pattern,
    ({ tr, storedMarks }, match, start, end) => {
      const given = attrs(match);
      const { parent, parentOffset } = tr.doc.resolve(start);
      if (!given || !parent.inlineContent) return null;
      // Behind an open backtick it is code that is not finished yet.
      const before = parent.textBetween(0, parentOffset, null, "\ufffc");
      if (mark !== "code" && before.split("`").length % 2 === 0) return null;
      const inside = match[1]!;
      const from = start + opening;
      const to = from + inside.length;
      // The last character is not in the document yet.
      tr.delete(to, Math.max(to, end));
      tr.delete(start, from);
      setMarkBetween(tr, start, start + inside.length, mark, given);
      tr.setSelection(TextSelection.create(tr.doc, start + inside.length));
      // What follows is written like the text before it.
      tr.setStoredMarks(
        (storedMarks ?? tr.doc.resolve(start).marks()).filter(
          ({ type }) => type.name !== mark,
        ),
      );
      return asStep(tr);
    },
    { inCodeMark: false },
  );

export const markdownRules = (): InputRule[] => [
  rule(/^(#{1,6})\s$/, ([, marks]) => (tr) => {
    if (!isPlain(tr.selection.$from.parent) || beginsItem(tr)) return false;
    const attrs = { level: marks!.length };
    return convertBlocks({ type: "heading", attrs })(tr);
  }),
  listRule(/^[-*+]\s$/, () => ({ type: "bulletList" })),
  listRule(/^(\d{1,9})[.)]\s$/, ([, start]) => ({
    type: "orderedList",
    attrs: { start: Number(start) === 1 ? null : Number(start) },
  })),
  listRule(/^\[([ xX]?)\]\s$/, () => ({ type: "taskList" })),
  rule(
    /^>\s$/,
    () => (tr) =>
      isPlain(tr.selection.$from.parent) &&
      !beginsItem(tr) &&
      convertBlocks({ type: "blockquote" })(tr),
  ),
  rule(/^(?:---|(?:___|\*\*\*)\s)$/, () => (tr) => {
    const { parent } = tr.selection.$from;
    return (
      parent.type.name === "paragraph" &&
      parent.childCount === 0 &&
      insertBlock({ type: "horizontalRule" })(tr)
    );
  }),

  markRule(between("\\*\\*", "*"), "bold", 2),
  markRule(between("__", "_", "\\p{L}\\p{N}"), "bold", 2),
  markRule(between("\\*", "*", "\\p{L}\\p{N}"), "italic", 1),
  markRule(between("_", "_", "\\p{L}\\p{N}"), "italic", 1),
  markRule(between("~~", "~"), "strike", 2),
  markRule(/(?<![`\\])`([^`]+)`$/, "code", 1),
  markRule(/:u\[([^[\]]+)\]$/, "underline", 3),
  markRule(/(?<![!\\])\[([^[\]]+)\]\(([^\s()]+)\)$/, "link", 1, ([, , href]) =>
    isAllowedUrl(href) ? { href } : null,
  ),
];

const cellsOf = (line: string): string[] =>
  line
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

/** A line that begins a block, once it is ended with Enter. */
export const enterMarkdown: Change = (tr) => {
  const { $from, empty } = tr.selection;
  const { parent } = $from;
  if (!empty || parent.type.name !== "paragraph") return false;
  if ($from.parentOffset !== parent.content.size) return false;
  const text = parent.textBetween(0, parent.content.size, null, "\ufffc");
  const begin = (target: Target): boolean => {
    tr.delete($from.start(), $from.end());
    return insertBlock(target)(tr);
  };
  const fence = /^(?:```|~~~)([^\s`]{0,64})$/.exec(text);
  if (fence) {
    return begin({
      type: "codeBlock",
      attrs: { language: fence[1] || null },
    });
  }
  const [, type, rest = ""] =
    /^:::(callout|details|columns)(?:[\s{[]+(.*?)[\]}]?)?$/.exec(text) ?? [];
  if (type === "callout") {
    const kind = CALLOUT_KINDS.find((it) => rest.includes(it)) ?? "note";
    return begin({ type, attrs: { kind } });
  }
  if (type) {
    if (!begin({ type })) return false;
    if (type === "details" && rest) tr.insertText(rest);
    return true;
  }
  if (/^\|.+\|$/.test(text) && parent.children.every((it) => it.isText)) {
    return tableFrom(tr, cellsOf(text));
  }
  return false;
};

/** The line is the header of the table, the cursor goes on below it. */
function tableFrom(tr: Transaction, titles: string[]): boolean {
  const { $from } = tr.selection;
  const { schema } = tr.doc.type;
  const { table, tableRow, tableHeader, tableCell, paragraph } = schema.nodes;
  const index = $from.index(-1);
  const around = $from.node(-1);
  if (titles.length < 2) return false;
  const node = table!.create(null, [
    tableRow!.create(
      null,
      titles.map((it) =>
        tableHeader!.create(null, it ? schema.text(it) : null),
      ),
    ),
    tableRow!.create(
      null,
      titles.map(() => tableCell!.create()),
    ),
  ]);
  if (!around.canReplaceWith(index, index + 1, table!)) return false;
  const at = $from.before();
  tr.replaceWith(at, $from.after(), node);
  const end = at + node.nodeSize;
  if (!tr.doc.resolve(end).nodeAfter) tr.insert(end, paragraph!.create());
  const second = at + 1 + node.firstChild!.nodeSize + 2;
  tr.setSelection(TextSelection.create(tr.doc, second));
  return true;
}
