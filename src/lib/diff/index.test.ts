import { describe, expect, it } from "vitest";
import {
  MAX_DIFFERING_LINES,
  compareDocuments,
  type Comparison,
} from "./index";

const labels = { before: "version 1", after: "version 2" };
const compare = (
  before: [title: string, body: string],
  after: [title: string, body: string],
) =>
  compareDocuments(
    { title: before[0], body: before[1] },
    { title: after[0], body: after[1] },
    labels,
  );

/** Applies the blocks to one side, which has to give the other one. */
function apply(before: string[], { blocks }: Comparison): string[] {
  const result: string[] = [];
  let at = 0;
  for (const block of blocks) {
    result.push(...before.slice(at, block.oldStart - 1));
    at = block.oldStart - 1;
    for (const { type, text } of block.lines) {
      if (type !== "added") expect(before[at++]).toBe(text);
      if (type !== "removed") result.push(text);
    }
    expect(at).toBe(block.oldStart - 1 + block.oldLines);
  }
  return [...result, ...before.slice(at)];
}

const numbered = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`);

describe("compareDocuments", () => {
  it("gives unified diff and blocks, the title included", () => {
    expect(compare(["Alt", "eins\nzwei"], ["Neu", "eins\ndrei"])).toEqual({
      unified:
        "--- version 1\n+++ version 2\n@@ -1,4 +1,4 @@\n-Alt\n+Neu\n \n eins\n-zwei\n+drei\n",
      blocks: [
        {
          oldStart: 1,
          oldLines: 4,
          newStart: 1,
          newLines: 4,
          lines: [
            { type: "removed", text: "Alt" },
            { type: "added", text: "Neu" },
            { type: "context", text: "" },
            { type: "context", text: "eins" },
            { type: "removed", text: "zwei" },
            { type: "added", text: "drei" },
          ],
        },
      ],
    });
  });

  it("finds nothing between equal texts, whatever the line endings", () => {
    expect(compare(["T", "a\r\nb"], ["T", "a\nb\n"])).toEqual({
      unified: "",
      blocks: [],
    });
  });

  it("keeps the lines around an added body intact", () => {
    const result = compare(["T", ""], ["T", "a"]);
    expect(apply(["T"], result)).toEqual(["T", "", "a"]);
  });

  it("splits far apart changes into blocks", () => {
    const old = numbered("z", 40);
    const changed = old.map((line, i) => (i === 2 || i === 30 ? "neu" : line));
    const result = compare(["T", old.join("\n")], ["T", changed.join("\n")]);
    expect(result.blocks).toHaveLength(2);
    expect(apply(["T", "", ...old], result)).toEqual(["T", "", ...changed]);
  });

  it("replaces the middle as a whole when too much differs", () => {
    const old = ["kopf", ...numbered("a", MAX_DIFFERING_LINES), "ende"];
    const changed = ["kopf", ...numbered("b", MAX_DIFFERING_LINES), "ende"];
    const result = compare(["T", old.join("\n")], ["T", changed.join("\n")]);
    expect(result.blocks).toHaveLength(1);
    expect(apply(["T", "", ...old], result)).toEqual(["T", "", ...changed]);
  });

  it.each([
    ["only line breaks", "\n".repeat(100_000), "a\n".repeat(50_000)],
    [
      "one short line after another",
      "a\n".repeat(50_000),
      "b\n".repeat(50_000),
    ],
    [
      "one repeated line with scattered changes",
      "a\n".repeat(50_000),
      `${"a\n".repeat(99)}b\n`.repeat(500),
    ],
    ["a single long line", "x".repeat(100_000), "y".repeat(100_000)],
  ])("stays fast for 100000 characters: %s", (_, before, after) => {
    const started = performance.now();
    compare(["T", before], ["T", after]);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
