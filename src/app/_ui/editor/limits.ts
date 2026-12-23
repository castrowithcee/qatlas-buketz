import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { checkPage, type IssueCode } from "@/lib/pages/format/validate";
import { nodeJson } from "./node-json";

const counts = new WeakMap<Node, number>();
/** Nodes never change, so each is counted once. */
function countIn(block: Node): number {
  let count = counts.get(block);
  if (count === undefined) {
    count = 1;
    block.descendants((node) => {
      if (!node.isInline) count!++;
      return !node.isInline;
    });
    counts.set(block, count);
  }
  return count;
}

export const countBlocks = (doc: Node): number =>
  doc.children.reduce((sum, block) => sum + countIn(block), 0);

/** What the service would refuse in these blocks. IDs are only set afterwards. */
function problemsOf(blocks: Node[]): Set<IssueCode> {
  const check = checkPage({
    formatVersion: FORMAT_VERSION,
    type: "doc",
    content: blocks.map(nodeJson),
  });
  const codes = check.ok ? [] : check.issues.map(({ code }) => code);
  return new Set(codes.filter((code) => !code.startsWith("id_")));
}

/**
 * Refuses what the service would: it would end the connection, and everything not stored by then would be lost.
 * What others made of the page together stays editable.
 */
export const pageLimits = (onRefused: (code: IssueCode) => void) =>
  Extension.create({
    name: "pageLimits",
    addProseMirrorPlugins: () => [
      new Plugin({
        filterTransaction(tr) {
          if (!tr.docChanged || tr.getMeta(ySyncPluginKey)) return true;
          const { before, doc } = tr;
          const blocks = countBlocks(doc);
          if (blocks > MAX_BLOCKS && blocks > countBlocks(before)) {
            onRefused("too_many_blocks");
            return false;
          }
          const old = new Set(before.children);
          const now = new Set(doc.children);
          const problems = problemsOf([...now].filter((it) => !old.has(it)));
          if (problems.size === 0) return true;
          const known = problemsOf([...old].filter((it) => !now.has(it)));
          const added = [...problems].find((code) => !known.has(code));
          if (added) onRefused(added);
          return !added;
        },
      }),
    ],
  });
