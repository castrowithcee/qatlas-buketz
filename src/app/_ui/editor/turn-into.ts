/** What the selection menu and the slash menu offer to turn a line or blocks into. */

import type { EditorState } from "@tiptap/pm/state";
import {
  blocksAround,
  isItem,
  isList,
  isPlain,
  nameOfBlocks,
  nodesOf,
  selectedBlocks,
  type FindBlocks,
  type Place,
} from "./block-range";
import { CATALOG } from "./catalog";
import { canChange, type Change } from "./change";
import { convertBlocks, hasBlock, type Target } from "./convert";

const LABELS: Record<string, string> = {
  paragraph: "Text",
  heading1: "Überschrift 1",
  heading2: "Überschrift 2",
  heading3: "Überschrift 3",
  bulletList: "Liste",
  orderedList: "Nummerierung",
  taskList: "Checkliste",
  blockquote: "Zitat",
  "callout-note": "Information",
  "callout-success": "Bestätigung",
  "callout-warning": "Warnung",
  "callout-danger": "Kritisch",
  "callout-tip": "Tipp",
  codeBlock: "Code",
};

const isQuoted = (name: string) => name === "blockquote" || name === "callout";

/** Text in a quote or a note that is to be text or another one of these means the block around it. */
const findFor =
  ({ type }: Target): FindBlocks =>
  (place) => {
    const blocks = selectedBlocks(place);
    const isAround =
      blocks &&
      isQuoted(blocks.parent.type.name) &&
      (type === "paragraph" || isQuoted(type)) &&
      nodesOf(blocks).every(isPlain);
    return isAround ? blocksAround(blocks) : blocks;
  };

export type TurnInto = (typeof CATALOG)[number] & { change: Change };

/** Those that the schema has, in the order of the menu. */
export const turnIntoOf = ({ schema }: EditorState): TurnInto[] =>
  CATALOG.filter((it) => it.id in LABELS && hasBlock(schema, it.target)).map(
    (it) => ({
      ...it,
      label: LABELS[it.id]!,
      change: convertBlocks(it.target, findFor(it.target)),
    }),
  );

/** What the first selected block is: the ID in the menu, if it has one, and its name. */
export function kindOf(state: EditorState): { id: string; label: string } {
  const blocks = selectedBlocks(state);
  if (!blocks) return { id: "", label: "Baustein" };
  const [node] = nodesOf(blocks);
  const { parent } = blocks;
  const { name } = node!.type;
  const type =
    isQuoted(parent.type.name) && name === "paragraph"
      ? parent.type.name
      : name === "heading"
        ? `heading${node!.attrs.level}`
        : isItem(node!) && isList(parent)
          ? parent.type.name
          : name;
  // A callout stands in the menu once for each kind.
  const callout = node!.type.name === "callout" ? node! : parent;
  const id = type === "callout" ? `callout-${callout.attrs.kind}` : type;
  return { id, label: LABELS[id] ?? nameOfBlocks(blocks) };
}

/** Within one table it is its text that is selected, and nobody means to turn the table into something. */
export function isWithinTable({ selection: { $from, to } }: Place): boolean {
  for (let depth = $from.sharedDepth(to); depth > 0; depth--) {
    if ($from.node(depth).type.name === "table") return true;
  }
  return false;
}

/** Why the selection cannot become this. */
export function refusalOf(state: EditorState, { target }: TurnInto): string {
  const blocks = findFor(target)(state);
  const hasTable =
    blocks && nodesOf(blocks).some((it) => it.type.name === "table");
  if (target.type === "heading" && hasTable) {
    return "Eine Tabelle lässt sich nicht in eine Überschrift umwandeln.";
  }
  if (target.type === "codeBlock" && !canChange(state, convertBlocks(target))) {
    return "Code nimmt nur Text auf. Verweise, Erwähnungen und andere Objekte gingen verloren.";
  }
  return "Das geht an dieser Stelle nicht.";
}
