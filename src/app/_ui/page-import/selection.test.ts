import { describe, expect, it } from "vitest";
import { MAX_IMPORT_FILES } from "@/lib/import/pages/rules";
import { prepareSelection } from "./selection";

const file = (name: string, size = 10, webkitRelativePath = "") => ({
  name,
  size,
  webkitRelativePath,
});
const MB = 1024 * 1024;

describe("the chosen files", () => {
  it("takes one ZIP as an archive and its name as the source", () => {
    expect(prepareSelection([file("Wissen.zip")], 5 * MB)).toMatchObject({
      ok: true,
      archive: true,
      source: "Wissen",
      uploads: [{ path: null }],
    });
  });

  it("refuses a ZIP beside files and one beyond the limit", () => {
    expect(prepareSelection([file("a.zip"), file("b.md")], MB).ok).toBe(false);
    expect(prepareSelection([file("a.zip", 2 * MB)], MB)).toMatchObject({
      ok: false,
      message: expect.stringContaining("1 MB"),
    });
  });

  it("keeps the paths of a folder without the folder and leaves out hidden files", () => {
    const result = prepareSelection(
      [
        file("a.md", 3, "Vault/a.md"),
        file("b.png", 4, "Vault/img/b.png"),
        file("x", 1, "Vault/.obsidian/x"),
        file("Thumbs.db", 1, "Vault/img/Thumbs.db"),
        file("c.zip", 1, "Vault/c.zip"),
      ],
      MB,
    );
    expect(result).toMatchObject({
      ok: true,
      archive: false,
      source: "Vault",
      bytes: 8,
      left: 2,
    });
    expect(result.ok && result.uploads.map(({ path }) => path)).toEqual([
      "a.md",
      "img/b.png",
      "c.zip",
    ]);
  });

  it("leaves the source to the person for single files", () => {
    expect(prepareSelection([file("a.md")], MB)).toMatchObject({
      ok: true,
      source: "",
    });
  });

  it("refuses without Markdown, with too many and with too large files", () => {
    expect(prepareSelection([file("a.png")], MB).ok).toBe(false);
    const many = Array.from({ length: MAX_IMPORT_FILES + 1 }, (_, n) =>
      file(`${n}.md`),
    );
    expect(prepareSelection(many, MB)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ZIP"),
    });
    expect(prepareSelection([file("a.md", 2 * MB)], MB).ok).toBe(false);
    expect(prepareSelection([], MB).ok).toBe(false);
  });
});
