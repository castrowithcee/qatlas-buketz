import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { COLLAB_MESSAGE_MAX_BYTES } from "@/lib/pages/collab-protocol";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import {
  checkPage,
  type IssueCode,
  type SchemaName,
} from "@/lib/pages/format/validate";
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
function problemsOf(blocks: Node[], schema: SchemaName): Set<IssueCode> {
  const content = blocks.map(nodeJson);
  const check = checkPage(
    { formatVersion: FORMAT_VERSION, type: "doc", content },
    schema,
  );
  const codes = check.ok ? [] : check.issues.map(({ code }) => code);
  return new Set(codes.filter((code) => !code.startsWith("id_")));
}

/** Of one change, with room for what is written at the same time and sent along with it. */
const MAX_CHANGE_BYTES = 0.8 * COLLAB_MESSAGE_MAX_BYTES;
/** Below that nothing has to be measured. */
const SMALL = 50_000;

const isTooLarge = ({ steps }: Transaction) =>
  steps.some(
    (step) =>
      step instanceof ReplaceStep &&
      step.slice.size > SMALL &&
      new TextEncoder().encode(JSON.stringify(step.slice.toJSON())).length >
        MAX_CHANGE_BYTES,
  );

export type Refusal = IssueCode | "change_too_large" | "text_too_long";

/**
 * Refuses what the service would: it would end the connection, and everything not stored by then would be lost.
 * What others made of the page together stays editable.
 */
export const pageLimits = (
  onRefused: (code: Refusal) => void,
  schema: SchemaName,
) =>
  Extension.create({
    name: "pageLimits",
    addProseMirrorPlugins: () => [
      new Plugin({
        filterTransaction(tr) {
          if (!tr.docChanged || tr.getMeta(ySyncPluginKey)) return true;
          if (isTooLarge(tr)) {
            onRefused("change_too_large");
            return false;
          }
          const { before, doc } = tr;
          const blocks = countBlocks(doc);
          if (blocks > MAX_BLOCKS && blocks > countBlocks(before)) {
            onRefused("too_many_blocks");
            return false;
          }
          const old = new Set(before.children);
          const now = new Set(doc.children);
          const problems = problemsOf(
            [...now].filter((it) => !old.has(it)),
            schema,
          );
          if (problems.size === 0) return true;
          const known = problemsOf(
            [...old].filter((it) => !now.has(it)),
            schema,
          );
          const added = [...problems].find((code) => !known.has(code));
          if (added) onRefused(added);
          return !added;
        },
      }),
    ],
  });
