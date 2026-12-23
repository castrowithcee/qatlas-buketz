/** Pasting and dropping. What comes in fits the format, and nothing of it is left out without a word. */

import { Fragment, Slice, type Node, type Schema } from "@tiptap/pm/model";
import { Plugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { keyOf, listTargets, type Target } from "@/lib/pages/collab/targets";
import type { TitleKind } from "@/lib/pages/format/write-inline";
import { withNewIds } from "./block-ids";
import { isCell, isItem, isPlain, selectedBlocks } from "./block-range";
import { asStep } from "./change";
import { cleanHtml, type PasteNote } from "./clipboard-html";
import { areValid, blocksIn, emptyParagraph } from "./convert";
import { jsonNode, nodeJson } from "./node-json";
import { clearCells } from "./table-commands";
import type { PageTitles } from "./titles";

const NOTES: Record<PasteNote, string> = {
  images:
    "Bilder lassen sich noch nicht einfügen. An ihrer Stelle steht ein Link oder eine Beschreibung.",
  unknown:
    "Ein Baustein von einer anderen Seite ist hier nicht bekannt. Nur sein Text wurde eingefügt.",
  hidden:
    "Einen Teil davon kannst du auf dieser Seite nicht sehen. An seiner Stelle steht „nicht verfügbar“.",
};
const NO_FILES =
  "Dateien und Bilder lassen sich hier noch nicht einfügen. Es wurde nichts eingefügt.";
const NO_PLACE =
  "Das passt an dieser Stelle nicht. Es wurde nichts eingefügt. Versuche es in einem leeren Absatz.";
const ONLY_TEXT =
  "Hier geht nur Text. Es wurde nichts eingefügt. Versuche es in einem leeren Absatz.";

/** Whether somebody meant the signs in a text as Markdown. */
const looksLikeMarkdown = (text: string) =>
  /^ {0,3}(#{1,6} \S|[-*+] \S|\d{1,9}[.)] \S|> ?\S|```|~~~|:::\w|\|.+\|[ \t]*$|([-*_]) ?\2 ?\2[-*_ ]*$)/m.test(
    text,
  ) ||
  /\*\*\S[^*\n]*\*\*|__\S[^_\n]*__|~~\S[^~\n]*~~|`[^`\n]+`|\[[^\]\n]+\]\(\S+\)/.test(
    text,
  );

/** How much there is to lose: every character and everything that is no text. */
function weightOf(content: Fragment): number {
  let weight = 0;
  content.descendants((node) => {
    if (node.isText) weight += node.text!.length;
    else if (node.isLeaf && node.type.name !== "hardBreak") weight++;
  });
  return weight;
}

/** The blocks as lines of text. Null when something among them is no text. */
function linesIn(node: Node): Node[][] | null {
  if (node.isAtom && !node.isInline) return null;
  if (node.isTextblock) {
    const text = node.type.spec.code ? blocksIn(node)[0]! : node;
    return [[...text.children]];
  }
  const { schema } = node.type;
  if (node.type.name === "tableRow") {
    return linesIn(schema.nodes.table!.create(null, node));
  }
  const inside =
    node.type.name === "table" ? blocksIn(node) : [...node.children];
  const lines = inside.map(linesIn);
  return lines.includes(null) ? null : lines.flatMap((it) => it!);
}

/** Text for a cell or a title, where no blocks can stand. */
function asInline(content: Fragment, parent: Node): Fragment | null {
  const { schema } = parent.type;
  const lines: (Node[][] | null)[] = content.firstChild?.isInline
    ? [[[...content.content]]]
    : content.content.map(linesIn);
  if (lines.includes(null)) return null;
  const isTitle = parent.type.name === "detailsSummary";
  const separator = () =>
    isTitle ? schema.text(" ") : schema.nodes.hardBreak!.create();
  const result = Fragment.fromArray(
    lines
      .flatMap((it) => it!)
      .flatMap((line, index) => [
        ...(index > 0 ? [separator()] : []),
        ...line.map((it) =>
          isTitle && it.type.name === "hardBreak" ? separator() : it,
        ),
      ]),
  );
  return parent.type.validContent(result) ? result : null;
}

/** Whole blocks for a slice that may begin and end in the middle of something. */
function asBlocks(content: Fragment, schema: Schema): Node[] {
  const { nodes } = schema;
  const result: Node[] = [];
  let run: Node[] = [];
  let wrapper = "";
  const finish = () => {
    if (run.length > 0) result.push(nodes[wrapper]!.create(null, run));
    run = [];
  };
  for (const node of content.content) {
    const { name } = node.type;
    const into = node.isInline
      ? "paragraph"
      : isItem(node)
        ? name === "taskItem"
          ? "taskList"
          : "bulletList"
        : name === "tableRow"
          ? "table"
          : isCell(node)
            ? "tableRow"
            : "";
    if (into !== wrapper) finish();
    wrapper = into;
    if (into) run.push(node);
    else if (name === "column" || name === "detailsContent") {
      result.push(...node.children);
    } else if (name === "detailsSummary") {
      result.push(nodes.paragraph!.create(null, node.content));
    } else result.push(node);
  }
  finish();
  return result.map((it) =>
    it.type.name === "tableRow" ? nodes.table!.create(null, it) : it,
  );
}

/** Puts the content at the selection. False when a part of it would be missing there. */
function insertAt(tr: Transaction, slice: Slice): boolean {
  const { selection } = tr;
  const single =
    slice.openStart === 0 &&
    slice.openEnd === 0 &&
    slice.content.childCount === 1 &&
    slice.content.firstChild!;
  const expected =
    weightOf(tr.doc.content) -
    weightOf(selection.content().content) +
    weightOf(slice.content);
  if (single) tr.replaceSelectionWith(single, false);
  else tr.replaceSelection(slice);
  return weightOf(tr.doc.content) === expected && areValid(tr.doc.children);
}

/** The content as blocks of their own, behind the one the cursor is in or in its place when that is empty. */
function insertBehind(tr: Transaction, slice: Slice): boolean {
  const blocks = asBlocks(slice.content, tr.doc.type.schema);
  const range = selectedBlocks(tr);
  if (!range || !areValid(blocks)) return false;
  const { parent } = tr.selection.$from;
  const isBlank =
    isPlain(parent) &&
    parent.childCount === 0 &&
    range.endIndex - range.startIndex === 1 &&
    range.parent.child(range.startIndex) === parent;
  const index = isBlank ? range.startIndex : range.endIndex;
  const content = Fragment.from(blocks);
  if (!range.parent.canReplace(index, range.endIndex, content)) return false;
  tr.replaceWith(isBlank ? range.start : range.end, range.end, content);
  const end = (isBlank ? range.start : range.end) + content.size;
  tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1));
  return true;
}

type Options = {
  titles: PageTitles;
  /** Tells the author something about what was pasted. */
  onNotice: (message: string) => void;
};

/** Puts something else in the place of what the author does not see: the service would refuse all of the change. */
function withoutHidden(
  content: Fragment,
  hidden: Set<string>,
  schema: Schema,
): Fragment {
  return Fragment.fromArray(
    content.content.map((node) => {
      if (node.isText) return node;
      const own = nodeJson(node.copy(Fragment.empty));
      if (!listTargets([own]).some((it) => hidden.has(keyOf(it)))) {
        return node.isAtom
          ? node
          : node.copy(withoutHidden(node.content, hidden, schema));
      }
      const text = schema.text("nicht verfügbar");
      return node.isInline ? text : schema.nodes.paragraph!.create(null, text);
    }),
  );
}

async function findHidden(
  view: EditorView,
  content: Fragment,
  titles: PageTitles,
): Promise<Set<string>> {
  const jsonOf = (it: Fragment) => it.content.map(nodeJson);
  const targets = listTargets(jsonOf(content));
  if (targets.length === 0) return new Set();
  const present = new Set(
    listTargets(jsonOf(view.state.doc.content)).map(keyOf),
  );
  const added = targets.filter((it: Target) => !present.has(keyOf(it)));
  await titles.find(added);
  return new Set(
    added
      .filter(
        ({ kind, id }) => titles.title(kind as TitleKind, id) === undefined,
      )
      .map(keyOf),
  );
}

async function insert(
  view: EditorView,
  given: Slice,
  notes: PasteNote[],
  { titles, onNotice }: Options,
) {
  let slice = given;
  const { schema } = view.state;
  const hasTargets =
    listTargets(slice.content.content.map(nodeJson)).length > 0;
  if (hasTargets) {
    const hidden = await findHidden(view, slice.content, titles);
    if (view.isDestroyed || !view.editable) return;
    if (hidden.size > 0) {
      const content = withoutHidden(slice.content, hidden, schema);
      slice = new Slice(content, slice.openStart, slice.openEnd);
      notes = [...notes, "hidden"];
    }
  }

  const { state } = view;
  let tr = state.tr;
  clearCells(tr);
  const { parent } = tr.selection.$from;
  if (isCell(parent) || parent.type.name === "detailsSummary") {
    const content = asInline(slice.content, parent);
    if (!content) return onNotice(ONLY_TEXT);
    tr.replaceSelection(new Slice(content, 0, 0));
  } else if (!insertAt(tr, slice)) {
    tr = state.tr;
    if (!insertBehind(tr, slice)) return onNotice(NO_PLACE);
  }
  if (!tr.docChanged) return;
  view.dispatch(
    asStep(tr)
      .scrollIntoView()
      .setMeta("paste", true)
      .setMeta("uiEvent", "paste"),
  );
  // Refused by a limit, which says so itself.
  if (view.state.doc === state.doc) return;
  if (notes.length > 0) onNotice(notes.map((it) => NOTES[it]).join(" "));
}

/** Text with Markdown in it as the blocks it stands for. The reader for it is loaded when it is needed. */
async function insertMarkdown(
  view: EditorView,
  text: string,
  options: Options,
) {
  const { schema } = view.state;
  const notes: PasteNote[] = [];
  let blocks: Node[] | null = null;
  try {
    const { markdownToPage } = await import("@/lib/pages/format/read");
    const result = markdownToPage(text);
    // A placeholder names a block whose content is not in the text.
    if (result.ok && result.placeholders.length === 0) {
      blocks = (result.page.content ?? []).map((it) => jsonNode(schema, it));
      if (result.notes.some(({ code }) => code === "image_as_link")) {
        notes.push("images");
      }
    }
  } catch {
    // Without a connection, or too much of it: it stays the text it is.
  }
  if (view.isDestroyed || !view.editable) return;
  const [first] = blocks ?? [];
  // One line among others is no list and no heading, only because it begins like one.
  const isText =
    blocks?.length === 1 &&
    (first!.type.name === "paragraph" ||
      (first!.type.name === "heading" &&
        view.state.selection.$from.parent.childCount === 0));
  if (!blocks || (!isText && !text.trim().includes("\n"))) {
    blocks = plainBlocks(schema, text);
  }
  const content = withNewIds(Fragment.from(blocks));
  const isOpen = (node?: Node | null) =>
    node?.type.name === "paragraph" ? 1 : 0;
  await insert(
    view,
    new Slice(content, isOpen(content.firstChild), isOpen(content.lastChild)),
    notes,
    options,
  );
}

const plainBlocks = (schema: Schema, text: string): Node[] =>
  text
    .toWellFormed()
    .split(/(?:\r\n?|\n)+/)
    .map((line) => line.replace(/\p{Cc}/gu, " "))
    .map((line) =>
      line
        ? schema.nodes.paragraph!.create(null, schema.text(line))
        : emptyParagraph(schema),
    );

export function clipboardPlugin(options: Options): Plugin {
  let notes: PasteNote[] = [];
  let isPlainText = false;
  return new Plugin({
    props: {
      handleDOMEvents: {
        keydown(_, { shiftKey }) {
          isPlainText = shiftKey;
          return false;
        },
        keyup(_, { shiftKey }) {
          isPlainText = shiftKey;
          return false;
        },
      },
      transformPastedHTML(html, view) {
        notes = [];
        try {
          const { nodes } = view.state.schema;
          const clean = cleanHtml(
            html,
            (type) => Object.hasOwn(nodes, type) && !/^(doc|text)$/.test(type),
          );
          notes = clean.notes;
          return clean.html;
        } catch {
          return "";
        }
      },
      handlePaste(view, event, slice) {
        const data = event.clipboardData;
        const found = notes;
        notes = [];
        if (slice.size === 0) {
          if (!data?.files.length) return false;
          options.onNotice(NO_FILES);
          return true;
        }
        const { $from, $to } = view.state.selection;
        // In code everything is text.
        if ($from.parent.type.spec.code && $from.sameParent($to)) return false;
        const text = data?.getData("text/plain");
        const isText = text && !data!.getData("text/html");
        if (isText && !isPlainText && looksLikeMarkdown(text)) {
          void insertMarkdown(view, text, options);
        } else void insert(view, slice, found, options);
        return true;
      },
      handleDrop(view, event, slice) {
        const found = notes;
        notes = [];
        // Within the page it is only moved.
        if (view.dragging) return false;
        if (slice.size === 0) {
          if (!event.dataTransfer?.files.length) return false;
          options.onNotice(NO_FILES);
          return true;
        }
        const place = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        if (!place) return true;
        const $at = view.state.doc.resolve(place.pos);
        view.dispatch(view.state.tr.setSelection(TextSelection.near($at)));
        view.focus();
        void insert(view, slice, found, options);
        return true;
      },
    },
  });
}
