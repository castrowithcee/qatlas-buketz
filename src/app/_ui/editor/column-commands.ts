/** Two to four columns side by side. */

import { Fragment, type Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { Place } from "./block-range";
import type { Change } from "./change";
import { emptyParagraph } from "./convert";

const MAX_COLUMNS = 4;

type ColumnPlace = { columns: Node; pos: number; index: number };

/** The innermost column around the cursor. */
export function columnAt({ selection: { $from } }: Place): ColumnPlace | null {
  for (let depth = $from.depth; depth > 1; depth--) {
    if ($from.node(depth).type.name !== "column") continue;
    const columns = $from.node(depth - 1);
    return {
      columns,
      pos: $from.before(depth - 1),
      index: $from.index(depth - 1),
    };
  }
  return null;
}

const isBlank = ({ childCount, firstChild }: Node) =>
  childCount === 1 &&
  firstChild!.type.name === "paragraph" &&
  firstChild!.childCount === 0;

/** Changes the list of columns. The cursor goes to the beginning of one of them. */
const changeColumns =
  (change: (columns: Node[], index: number) => number | null): Change =>
  (tr) => {
    const place = columnAt(tr);
    if (!place) return false;
    const { columns, pos, index } = place;
    const children = [...columns.children];
    const cursor = change(children, index);
    if (cursor === null) return false;
    const now = columns.type.create(columns.attrs, children);
    tr.replaceWith(pos, pos + columns.nodeSize, now);
    const before = children.slice(0, cursor);
    const at = pos + 2 + Fragment.from(before).size;
    tr.setSelection(TextSelection.near(tr.doc.resolve(at)));
    return true;
  };

export const addPageColumn: Change = changeColumns((columns, index) => {
  if (columns.length >= MAX_COLUMNS) return null;
  const { type } = columns[index]!;
  columns.splice(index + 1, 0, type.create(null, emptyParagraph(type.schema)));
  return index + 1;
});

export const movePageColumn = (by: -1 | 1): Change =>
  changeColumns((columns, index) => {
    if (!columns[index + by]) return null;
    columns.splice(index + by, 0, ...columns.splice(index, 1));
    return index + by;
  });

/**
 * Takes a column away, but not what stands in it: that goes to the column beside it. Of two columns nothing but their
 * content is left.
 */
export const removePageColumn: Change = (tr) => {
  const place = columnAt(tr);
  if (!place) return false;
  const { columns, pos, index } = place;
  if (columns.children.some(({ type }) => type.name !== "column")) return false;
  if (columns.childCount > 2) {
    return changeColumns((children) => {
      const beside = index > 0 ? index - 1 : 1;
      const parts = [children[beside]!, children[index]!];
      if (index === 0) parts.reverse();
      const filled = parts.filter((it) => !isBlank(it));
      const content = (filled.length > 0 ? filled : [parts[0]!]).flatMap(
        (it) => it.children,
      );
      const { type, attrs } = children[beside]!;
      children[beside] = type.create(attrs, content);
      children.splice(index, 1);
      return Math.max(0, index - 1);
    })(tr);
  }
  const parts = columns.children.filter((it) => !isBlank(it));
  const content = (parts.length > 0 ? parts : [columns.firstChild!]).flatMap(
    (it) => it.children,
  );
  tr.replaceWith(pos, pos + columns.nodeSize, content);
  tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)));
  return true;
};

/** In percent of the page. Without one a column takes what is left. */
export const setPageColumnWidth =
  (width: number | null): Change =>
  (tr) => {
    const place = columnAt(tr);
    if (!place) return false;
    const { columns, pos, index } = place;
    const before = Fragment.from(columns.children.slice(0, index)).size;
    tr.setNodeAttribute(pos + 1 + before, "width", width);
    return true;
  };
