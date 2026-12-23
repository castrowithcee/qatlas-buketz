import * as Y from "yjs";
import { FRAGMENT } from "@/lib/pages/collab/shape";

/** What these changes added to the text of the page and is still there, a line for each block. */
export function unsavedText(doc: Y.Doc, changes: Uint8Array[]): string {
  if (changes.length === 0) return "";
  const added = new Map<number, [from: number, to: number][]>();
  for (const struct of Y.decodeUpdate(Y.mergeUpdates(changes)).structs) {
    if (!(struct instanceof Y.Item)) continue;
    const { client, clock } = struct.id;
    const ranges = added.get(client) ?? [];
    ranges.push([clock, clock + struct.length]);
    added.set(client, ranges);
  }

  function textOf(text: Y.XmlText): string {
    let result = "";
    for (let item = text._start; item; item = item.right) {
      if (item.deleted || !(item.content instanceof Y.ContentString)) continue;
      const { client, clock } = item.id;
      const { str } = item.content;
      for (const [from, to] of added.get(client) ?? []) {
        result += str.slice(Math.max(from - clock, 0), Math.max(to - clock, 0));
      }
    }
    return result;
  }

  const lines: string[] = [];
  function visit(parent: Y.XmlFragment) {
    let line = "";
    for (const child of parent.toArray() as unknown[]) {
      if (child instanceof Y.XmlText) line += textOf(child);
      else if (child instanceof Y.XmlElement) visit(child);
    }
    if (line.trim()) lines.push(line);
  }
  visit(doc.getXmlFragment(FRAGMENT));
  return lines.join("\n");
}
