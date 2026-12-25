import { expect, it } from "vitest";
import { importedName, resolveFile, type KnownFile } from "./files";

const known = (more: Partial<KnownFile> = {}): KnownFile => ({
  ...{ fileId: "f", version: 1, sha256: "a", size: 1, storageKey: "k" },
  ...more,
});
const unseen = known({
  ...{ fileId: null, version: null, sha256: null, size: null },
  storageKey: null,
});

it.each([
  ["new", {}, true, undefined],
  ["missing_file", {}, false, undefined],
  ["damaged_file", { gap: "damaged_file" }, true, undefined],
  ["same", { sha256: "a" }, true, known()],
  // Whatever the source lacks, the file is there already.
  ["same", { sha256: "a", gap: "missing_file" }, true, known()],
  ["same", {}, false, known()],
  ["different", { sha256: "b" }, true, known()],
  ["missing_file", { sha256: "b" }, false, known()],
  ["large_file", { sha256: "b", gap: "large_file" }, true, known()],
  // Not even that it would be the same.
  ["unavailable_file", { sha256: "a" }, true, unseen],
] as const)("is %s for %j with contents: %s", (state, file, withFiles, at) => {
  expect(resolveFile({ id: "1", name: "A", ...file }, withFiles, at)).toEqual({
    ...{ state, name: "A" },
    fileId: at?.fileId ?? null,
  });
});

it("gives a name that files take here", () => {
  expect(importedName(" Plan.pdf ")).toBe("Plan.pdf");
  expect(importedName("a/b.pdf")).not.toMatch(/[/\\]/);
  expect(importedName("")).not.toBe("");
});
