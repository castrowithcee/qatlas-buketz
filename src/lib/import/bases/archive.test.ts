import { describe, expect, it } from "vitest";
import { MAX_ENTRY_FILES } from "@/lib/fields/value";
import type { ArchiveEntry } from "../archive";
import { placeFiles, sortEntries } from "./archive";
import {
  archivedEntrySchema,
  archivedStructureSchema,
  type SourceFile,
} from "./format";
import { MAX_BASE_FILE_BYTES } from "./rules";
import { outermostFirst } from "./take-files";

const entry = (
  path: string,
  more: Partial<ArchiveEntry> = {},
): ArchiveEntry => ({
  index: 0,
  path,
  size: 1,
  directory: false,
  encrypted: false,
  ...more,
});
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as { code: string }).code;
  }
};
const sort = (...more: ArchiveEntry[]) =>
  sortEntries([entry("base.json"), ...more]);

describe("the entries of an archive", () => {
  it("are the document, the files and what nobody knows", () => {
    const { document, files, ignored } = sort(
      entry("files/", { directory: true }),
      entry("files/a/A.txt"),
      entry("missing.json"),
      entry("tables/T.csv"),
      entry("other/B.txt"),
    );
    expect(document.path).toBe("base.json");
    expect([...files.keys()]).toEqual(["files/a/A.txt"]);
    expect(ignored).toEqual(["other/B.txt"]);
  });

  it.each([
    "../base.json",
    "files/../../a",
    "/etc/passwd",
    "C:\\a",
    "files/a\u0007",
    "files/a\u0000",
    `files/${"x".repeat(5000)}`,
  ])("refuse all of it for the path %j", (path) => {
    expect(codeOf(() => sort(entry(path)))).toBe("unsafe_path");
    expect(
      codeOf(() => sort(entry(path, { directory: true }))),
      "as a folder",
    ).toBe("unsafe_path");
  });

  it("refuse all of it for a link, a double and a document that is not there or too large", () => {
    expect(codeOf(() => sort(entry("files/a", { link: true })))).toBe(
      "unsafe_path",
    );
    expect(codeOf(() => sort(entry("files/a"), entry("files/a")))).toBe(
      "archive_entries",
    );
    expect(codeOf(() => sort(entry("./base.json")))).toBe("archive_entries");
    expect(codeOf(() => sortEntries([entry("files/a")]))).toBe(
      "invalid_format",
    );
    expect(
      codeOf(() =>
        sortEntries([entry("base.json", { size: MAX_BASE_FILE_BYTES + 1 })]),
      ),
    ).toBe("too_large");
  });
});

describe("the files of an archive", () => {
  const place = (files: Partial<SourceFile>[], ...entries: ArchiveEntry[]) =>
    placeFiles(
      files.map((file, i) => ({ id: `f${i}`, name: "A", ...file })),
      new Map(entries.map((one) => [one.path, one])),
      10,
    ).map(({ gap, entry: found }) => gap ?? found?.path);

  it("only lack what is missing, too large or of another size", () => {
    expect(
      place(
        [
          { path: "files/a", size: 1 },
          { path: "files/b" },
          { path: null },
          {},
          { path: "files/gone" },
          { path: "files/c", size: 2 },
          { path: "files/d", size: 11 },
        ],
        entry("files/a"),
        entry("files/b"),
        entry("files/c"),
        entry("files/d", { size: 11 }),
      ),
    ).toEqual([
      "files/a",
      "files/b",
      "missing_file",
      "missing_file",
      "missing_file",
      "damaged_file",
      "large_file",
    ]);
  });

  it("refuse it when the document names one twice, none or a way out", () => {
    const both = [{ path: "files/a" }, { path: "files/a" }];
    expect(codeOf(() => place(both, entry("files/a")))).toBe("archive_entries");
    expect(codeOf(() => place([], entry("files/a")))).toBe("archive_entries");
    expect(codeOf(() => place([{ path: "../a" }]))).toBe("unsafe_path");
  });
});

it("puts every folder behind the one above it, and those of a circle at the top", () => {
  const folder = (id: string, parentId: string | null) => ({
    ...{ id, name: id },
    parentId,
  });
  expect(
    outermostFirst([
      folder("c", "b"),
      folder("b", "a"),
      folder("a", null),
      folder("lost", "gone"),
      folder("x", "y"),
      folder("y", "x"),
    ]).map(({ id, parentId }) => [id, parentId]),
  ).toEqual([
    ["a", null],
    ["b", "a"],
    ["c", "b"],
    ["lost", null],
    ["y", null],
    ["x", "y"],
  ]);
});

describe("what an archive tells of its files", () => {
  const document = {
    ...{ format: "qatlas-one-base", formatVersion: 1, source: "s" },
    ...{ base: { name: "B" }, tables: [], files: [], folders: [] },
  };
  const folder = { id: "a", name: "A", parentId: null };

  it("names every folder once, and all of them so that they can be stored", () => {
    const parse = (folders: object[]) =>
      archivedStructureSchema.safeParse({ ...document, folders }).success;
    expect(parse([folder, { ...folder, id: "b", parentId: "a" }])).toBe(true);
    expect(parse([folder, folder])).toBe(false);
    expect(parse([{ ...folder, parentId: "\0" }])).toBe(false);
  });

  it("attaches no more files to an entry than one takes", () => {
    const parse = (files: string[]) =>
      archivedEntrySchema.safeParse({
        ...{ id: "e", values: {} },
        attachments: { files, hidden: 0, unavailable: 0 },
      }).success;
    const many = Array.from({ length: MAX_ENTRY_FILES + 1 }, (_, n) => `${n}`);
    expect(parse(many.slice(1))).toBe(true);
    expect(parse(many)).toBe(false);
    expect(parse(["\0"])).toBe(false);
  });
});
