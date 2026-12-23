/**
 * Mends what two changes broke only together: one takes the first item out of a list and one the last, or one adds a
 * row to a table and one a column. Nothing with content is ever removed.
 */

import * as Y from "yjs";
import { MAX_BLOCKS } from "../format/limits";
import { NODES } from "../format/schema";
import { createTypes } from "./state";

const EMPTY = { type: "paragraph" };

const childrenOf = (parent: Y.XmlFragment | Y.XmlElement) =>
  (parent.toArray() as unknown[]).filter(
    (child) => child instanceof Y.XmlElement,
  );

/** Blocks it adds have no ID yet. */
export function repairStructure(parent: Y.XmlFragment | Y.XmlElement): void {
  for (const element of childrenOf(parent)) {
    const content = NODES.get(element.nodeName)?.content;
    if (content === "item" || content === "blocks") {
      repairStructure(element);
      const [first] = childrenOf(element);
      if (!first || (content === "item" && first.nodeName !== EMPTY.type)) {
        element.insert(0, createTypes([EMPTY]));
      }
    } else if (typeof content === "object") {
      repairStructure(element);
      if (!("anyOf" in content)) continue;
      if (element.length === 0) {
        parent.delete((parent.toArray() as unknown[]).indexOf(element), 1);
        continue;
      }
      // Only columns need more than one.
      const missing = Math.max(content.min - element.length, 0);
      const added = { type: content.anyOf[0], content: [EMPTY] };
      element.push(createTypes(Array.from({ length: missing }, () => added)));
      if (element.nodeName === "table") fillRows(element);
    }
  }
}

function fillRows(table: Y.XmlElement) {
  const rows = childrenOf(table);
  const width = Math.max(...rows.map((row) => row.length));
  if (rows.length * width > MAX_BLOCKS) return;
  for (const row of rows) {
    const type = childrenOf(row).at(-1)?.nodeName ?? "tableCell";
    const missing = Array.from({ length: width - row.length }, () => ({
      type,
    }));
    row.push(createTypes(missing));
  }
}
