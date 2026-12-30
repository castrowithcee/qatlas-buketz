import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");

/** Counted like `wc -w`, code blocks included. */
function tooLong(name: string, text: string, limit: number) {
  const words = text.split(/\s+/).filter(Boolean).length;
  return words > limit ? [`${name}: ${words} words, at most ${limit}`] : [];
}

const check = (name: string, limit: number) =>
  tooLong(name, readFileSync(join(root, name), "utf8"), limit);

describe("length of the public documentation", () => {
  it("keeps every file in docs/ at 2000 words or fewer", () => {
    const files = readdirSync(join(root, "docs"), {
      recursive: true,
      encoding: "utf8",
    }).filter((file) => file.endsWith(".md"));
    expect(files.length).toBeGreaterThan(0);
    expect(files.flatMap((file) => check(join("docs", file), 2000))).toEqual(
      [],
    );
  });

  it("keeps the README at 300 words or fewer", () => {
    expect(check("README.md", 300)).toEqual([]);
  });

  it("rejects a file that is too long, with its name and word count", () => {
    expect(tooLong("docs/long.md", "word\n".repeat(2001), 2000)).toEqual([
      "docs/long.md: 2001 words, at most 2000",
    ]);
  });
});
