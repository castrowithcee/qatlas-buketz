import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import seconds from "./integration-seconds.json" with { type: "json" };
import { split } from "./integration-split";

const folder = join(import.meta.dirname, "integration");
const files = readdirSync(folder)
  .filter((name) => name.endsWith(".test.ts"))
  .map((name) => ({ name, bytes: statSync(join(folder, name)).size }));

describe("the split of the integration tests", () => {
  it("runs every file in exactly one part", () => {
    const parts = split(files, 7);
    expect(parts).toHaveLength(7);
    expect(parts.flat().toSorted()).toEqual(
      files.map(({ name }) => name).toSorted(),
    );
    // Whatever order the files come in, each job has to find the same.
    expect(split(files.toReversed(), 7)).toEqual(parts);
  });

  it("gives each part about the same time", () => {
    const known: Record<string, number> = seconds;
    const measured = files.filter(({ name }) => name in known);
    const times = split(measured, 7).map((names) =>
      names.reduce((sum, name) => sum + known[name]!, 0),
    );
    expect(Math.max(...times) / Math.min(...times)).toBeLessThan(1.1);
  });

  it("counts a file without a measurement by its size", () => {
    const parts = split(
      [
        { name: "a", bytes: 10 },
        { name: "new", bytes: 100 },
        { name: "b", bytes: 10 },
        { name: "c", bytes: 10 },
      ],
      2,
      { a: 5, b: 5, c: 5 },
    );
    expect(parts).toEqual([["new"], ["a", "b", "c"]]);
  });
});
