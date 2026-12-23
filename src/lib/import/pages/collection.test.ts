import { describe, expect, it } from "vitest";
import { buildCollection, normalizePath, type SourceEntry } from "./collection";

const files = (...paths: string[]): SourceEntry[] =>
  paths.map((path) => ({ path, size: 1, directory: false }));

const build = (
  paths: string[],
  options?: Parameters<typeof buildCollection>[1],
) => {
  const result = buildCollection(files(...paths), options);
  if (!result.ok) throw new Error(result.error.code);
  return result;
};

const tree = (paths: string[]) =>
  build(paths).pages.map(({ origin, parent, source }) => [
    origin,
    parent,
    source,
  ]);

describe("buildCollection", () => {
  it("makes pages of folders, three levels deep, with and without README", () => {
    expect(
      tree(["a/README.md", "a/b/c/note.md", "top.md", "a/b/c/x.png"]),
    ).toEqual([
      ["a", null, "a/README.md"],
      ["a/b", "a", null],
      ["a/b/c", "a/b", null],
      ["a/b/c/note.md", "a/b/c", "a/b/c/note.md"],
      ["top.md", null, "top.md"],
    ]);
  });

  it("keeps the origin of a folder that gets a README", () => {
    const origins = (paths: string[]) =>
      build(paths).pages.map((p) => p.origin);
    expect(origins(["a/x.md", "b.md"])).toEqual(["a", "a/x.md", "b.md"]);
    expect(origins(["a/x.md", "a/Readme.md", "b.md"])).toEqual([
      "a",
      "a/x.md",
      "b.md",
    ]);
  });

  it("prefers README to index, which becomes a page of its own", () => {
    expect(tree(["a/index.md", "a/readme.md", "b.md"])).toEqual([
      ["a", null, "a/readme.md"],
      ["a/index.md", "a", "a/index.md"],
      ["b.md", null, "b.md"],
    ]);
  });

  it("makes no page of a folder without Markdown", () => {
    const result = build(["img/a.png", "x.md"]);
    expect(result.pages.map((p) => p.origin)).toEqual(["x.md"]);
    expect(result.files).toEqual([{ path: "img/a.png", size: 1 }]);
  });

  it("drops the one folder around everything, and repeats that choice", () => {
    expect(build(["v/a.md", "v/s/b.png"]).strippedRoot).toBe("v");
    expect(build(["w/a.md"]).pages[0]!.origin).toBe("a.md");
    expect(build(["v/a.md"], { stripRoot: false }).pages[1]!.origin).toBe(
      "v/a.md",
    );
    expect(build(["v/a.md", "b.md"]).strippedRoot).toBeNull();
  });

  it.each([
    "../a.md",
    "a/../../b.md",
    "/etc/passwd",
    "C:/x.md",
    "a\\..\\b.md",
    "a\0.md",
  ])("refuses the whole upload for %j", (path) => {
    expect(buildCollection(files("ok.md", path))).toEqual({
      ok: false,
      error: { code: "unsafe_path", index: 1 },
    });
  });

  it("names duplicates and counts what it skips", () => {
    const result = build([
      "a.md",
      "./a.md",
      "__MACOSX/a.md",
      ".DS_Store",
      ".obsidian/app.json",
      ".git/config",
      "Thumbs.db",
    ]);
    expect(result.duplicates).toEqual(["a.md"]);
    expect(result.skipped).toEqual({ macos: 1, hidden: 3, system: 1 });
    expect(result.pages).toHaveLength(1);
  });

  it("handles 10,000 entries", () => {
    const paths = Array.from(
      { length: 10_000 },
      (_, i) => `d${i % 100}/e${i % 7}/n${i}.md`,
    );
    expect(build(paths).pages.length).toBeGreaterThan(10_000);
  });
});

describe("normalizePath", () => {
  it("names a path as the collection does, and refuses what leaves it", () => {
    expect(normalizePath("./a//u\u0308.md")).toBe("a/\u00fc.md");
    for (const path of ["", ".", "/a.md", "../a.md", "a\\b.md", "C:/a.md"]) {
      expect(normalizePath(path), path).toBeNull();
    }
    expect(normalizePath("ü".repeat(512))).not.toBeNull();
    expect(normalizePath("ü".repeat(513))).toBeNull();
  });
});
