/** Rows or columns that a drag would add. They are only shown: the page gets them once it is dropped. */

import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Part } from "./table-commands";

type Growth = {
  /** Of the table. */
  pos: number;
  part: Part;
  count: number;
} | null;

const growthKey = new PluginKey<Growth>("tableGrowth");

export function showGrowth(view: EditorView, growth: Growth) {
  const now = growthKey.getState(view.state) ?? null;
  if (now?.count === growth?.count) return;
  view.dispatch(view.state.tr.setMeta(growthKey, { growth }));
}

function emptyCells(count: number) {
  return Array.from({ length: count }, () => {
    const cell = document.createElement("td");
    cell.append(document.createElement("br"));
    return cell;
  });
}

function shownGrowth({ doc }: EditorState, growth: Growth) {
  const table = growth && doc.nodeAt(growth.pos);
  if (table?.type.name !== "table") return null;
  const { pos, part, count } = growth!;
  const lines = Array.from({ length: count }, (_, index) => index);
  if (part === "row") {
    const width = table.firstChild!.childCount;
    return DecorationSet.create(
      doc,
      lines.map((index) =>
        Decoration.widget(
          pos + table.nodeSize - 1,
          () => {
            const row = document.createElement("tr");
            row.dataset.growth = "";
            row.append(...emptyCells(width));
            return row;
          },
          { side: 1, key: `row-${width}-${index}` },
        ),
      ),
    );
  }
  const ends: number[] = [];
  let end = pos + 1;
  for (const row of table.children) {
    end += row.nodeSize;
    ends.push(end - 1);
  }
  return DecorationSet.create(
    doc,
    ends.flatMap((at) =>
      lines.map((index) =>
        Decoration.widget(
          at,
          () => {
            const [cell] = emptyCells(1);
            cell!.dataset.growth = "";
            return cell!;
          },
          { side: 1, key: `column-${index}` },
        ),
      ),
    ),
  );
}

export const growthPlugin = () =>
  new Plugin<Growth>({
    key: growthKey,
    state: {
      init: () => null,
      apply(tr, growth) {
        const meta = tr.getMeta(growthKey) as { growth: Growth } | undefined;
        if (meta) return meta.growth;
        return growth && { ...growth, pos: tr.mapping.map(growth.pos) };
      },
    },
    props: {
      decorations: (state) =>
        shownGrowth(state, growthKey.getState(state) ?? null),
    },
  });
