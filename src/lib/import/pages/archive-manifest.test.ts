import { setFlagsFromString } from "node:v8";
import { describe, expect, it, vi } from "vitest";
import type { PageArchiveManifest } from "@/lib/export/page-format";
import { checkEntries, objectsOf, readManifest } from "./archive-manifest";

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const page = (n: number, parent: string | null = null) => ({
  id: `page-${n}`,
  origin: uuid(n),
  parent,
  title: `Seite ${n}`,
  type: "Seite",
  content: `pages/page-${n}/content.json`,
  markdown: `pages/page-${n}/page.md`,
  html: `pages/page-${n}/page.html`,
});
const file = (n: number) => ({
  id: `file-${n}`,
  origin: uuid(n),
  name: `Plan ${n}.txt`,
  contentType: "text/plain",
  size: 1,
  sha256: "0".repeat(64),
  path: `files/file-${n}/Plan ${n}.txt` as string | null,
  missing: null as string | null,
});
const manifest = (change: object = {}) => ({
  format: "qatlas-one-page",
  formatVersion: 1,
  exportedAt: "2026-01-01T00:00:00.000Z",
  source: { kind: "tree", title: "Seite 1" },
  pages: [page(1), page(2, "page-1")],
  files: [file(1)],
  outside: [],
  hiddenReferences: 0,
  ...change,
});
const read = (value: unknown) =>
  readManifest(new TextEncoder().encode(JSON.stringify(value)));

const symbol = (n: number) => ({
  icon: "wine",
  color: "#8c2f3f",
  showsImage: true,
  image: `pages/page-${n}/symbol.png`,
});

describe("the manifest of an archive of pages", () => {
  it("is taken as the export writes it", () => {
    expect(read(manifest())).toMatchObject({ status: "ok" });
    const pages = [
      { ...page(1), symbol: symbol(1) },
      { ...page(2), symbol: { ...symbol(2), color: null, image: null } },
      { ...page(3), symbol: null },
      { ...page(4), review: { days: 30, dueOn: "2027-01-05" } },
      // A period of a later version.
      { ...page(5), review: { days: 365, dueOn: "2027-01-05" } },
      { ...page(6), review: null },
    ];
    expect(read(manifest({ pages }))).toMatchObject({
      status: "ok",
      manifest: { pages },
    });
  });

  it("takes values of fields, also of a type it does not know", () => {
    const withFields = (fields: unknown) =>
      read(manifest({ pages: [{ ...page(1), fields }] }));
    const fields = [
      { name: "Gültig ab", type: "date", value: "2026-01-01" },
      { name: "Wahl", type: "multi_select", value: ["a"] },
      { name: "Von", type: "person", value: null },
      { name: "Neu", type: "later", value: 1 },
    ];
    expect(withFields(fields)).toMatchObject({
      status: "ok",
      manifest: { pages: [{ fields }] },
    });
    for (const value of ["a\0", "\ud800", {}, [1]]) {
      expect(withFields([{ name: "A", type: "text", value }])).toEqual({
        status: "refused",
        error: "archive_invalid",
      });
    }
  });

  it.each([
    ["nothing readable", readManifest(Uint8Array.of(0xff, 0x7b))],
    ["another file of this name", read({ name: "App", icons: [] })],
    [
      "the export of a workspace",
      read(manifest({ format: "qatlas-one-export" })),
    ],
  ])("is left to the other formats when it is %s", (_, result) => {
    expect(result).toEqual({ status: "foreign" });
  });

  it("is refused with a very long path also in a process that has compiled many patterns", async () => {
    // V8 does the same by itself after about a megabyte of compiled patterns.
    setFlagsFromString("--no-regexp-optimization");
    try {
      vi.resetModules();
      const { readManifest } = await import("./archive-manifest");
      const path = `files/file-1/${"a".repeat(8_000_000)}`;
      const bytes = JSON.stringify(manifest({ files: [{ ...file(1), path }] }));
      expect(readManifest(new TextEncoder().encode(bytes))).toEqual({
        status: "refused",
        error: "archive_invalid",
      });
    } finally {
      setFlagsFromString("--regexp-optimization");
    }
  });

  it("gives a title of millions of spaces also in a process that has compiled many patterns", async () => {
    setFlagsFromString("--no-regexp-optimization");
    try {
      vi.resetModules();
      const { objectsOf } = await import("./archive-manifest");
      const gap = " ".repeat(8_000_000);
      const titles = [`${gap}a${gap}b${gap}`, gap, "a".repeat(8_000_000)];
      const pages = titles.map((title, n) => ({ ...page(n + 1), title }));
      expect(
        [...objectsOf(manifest({ pages }) as PageArchiveManifest).values()].map(
          ({ title }) => title,
        ),
      ).toEqual(["a b", null, "a".repeat(200), "Plan 1.txt"]);
    } finally {
      setFlagsFromString("--regexp-optimization");
    }
  });

  it.each([
    ["\u0000 Weine\t\r\n 2024\u0085", "Weine 2024"],
    ["\n\u0007 ", null],
    [`${"a".repeat(199)}  b`, `${"a".repeat(199)} `],
    [`${"a".repeat(250)} b`, "a".repeat(200)],
    [`${"😀".repeat(150)} b`, "😀".repeat(100)],
    [`a${"😀".repeat(150)}`, `a${"😀".repeat(99)}\ufffd`],
  ])("gives a title for one line of %j", (title, line) => {
    const objects = objectsOf(
      manifest({ pages: [{ ...page(1), title }] }) as PageArchiveManifest,
    );
    expect(objects.get("page-1")!.title).toBe(line);
  });

  it("says that it is newer, whatever else it holds", () => {
    expect(
      read({ format: "qatlas-one-page", formatVersion: 2, pages: "neu" }),
    ).toEqual({ status: "refused", error: "archive_newer" });
  });

  it.each<[string, object]>([
    ["no version", { formatVersion: "1" }],
    ["a parent below itself", { pages: [page(1, "page-1")] }],
    ["a cycle", { pages: [page(1, "page-2"), page(2, "page-1")] }],
    ["an unknown parent", { pages: [page(1, "page-9")] }],
    ["a page twice", { pages: [page(1), page(1)] }],
    [
      "an origin twice",
      { pages: [page(1), { ...page(2), origin: page(1).origin }] },
    ],
    ["a file twice", { files: [file(1), file(1)] }],
    [
      "the content of another page",
      { pages: [page(1), { ...page(2), content: page(1).content }] },
    ],
    [
      "the content of another file",
      { files: [file(1), { ...file(2), path: file(1).path }] },
    ],
    ["a page without a title", { pages: [{ ...page(1), title: " " }] }],
    [
      "the image of another page",
      { pages: [page(1), { ...page(2), symbol: symbol(1) }] },
    ],
    [
      "an image that is none",
      {
        pages: [
          {
            ...page(1),
            symbol: { ...symbol(1), image: "pages/page-1/symbol.svg" },
          },
        ],
      },
    ],
    [
      "a color that is none",
      { pages: [{ ...page(1), symbol: { ...symbol(1), color: "red" } }] },
    ],
    [
      "a day that is none",
      {
        pages: [{ ...page(1), review: { days: null, dueOn: "2027-02-30" } }],
      },
    ],
    ["a name with a path", { files: [{ ...file(1), name: "../a" }] }],
    [
      "a missing file with a path",
      { files: [{ ...file(1), missing: "blocked" }] },
    ],
    [
      "a file without content or reason",
      { files: [{ ...file(1), path: null }] },
    ],
    [
      "an object outside twice",
      {
        outside: [1, 2].map(() => ({
          id: "outside-1",
          kind: "page",
          title: null,
        })),
      },
    ],
  ])("is refused with %s", (_, change) => {
    expect(read(manifest(change))).toEqual({
      status: "refused",
      error: "archive_invalid",
    });
  });
});

describe("the entries of an archive of pages", () => {
  const paths = [
    "pages/page-1/content.json",
    "pages/page-1/page.md",
    "pages/page-1/page.html",
    "pages/page-2/content.json",
    "pages/page-2/page.md",
    "pages/page-2/page.html",
    "files/file-1/Plan 1.txt",
    "manifest.json",
  ];
  const check = (entries: string[], change: object = {}) =>
    checkEntries(
      manifest(change) as PageArchiveManifest,
      entries.map((path) => ({
        path,
        size: 1,
        directory: path.endsWith("/"),
      })),
    );

  it("are exactly those of the manifest", () => {
    expect(check(paths)).toBeNull();
    expect(check(["files/", ...paths])).toBeNull();
    expect(check(paths.slice(1))).toBe("archive_entries");
    expect(check([...paths, "a.md"])).toBe("archive_entries");
    expect(check([...paths, "manifest.json"])).toBe("archive_entries");
    expect(check([...paths.slice(1), "./manifest.json"])).toBe(
      "archive_entries",
    );
    const pages = [{ ...page(1), symbol: symbol(1) }, page(2, "page-1")];
    const image = "pages/page-1/symbol.png";
    expect(check([...paths, image], { pages })).toBeNull();
    expect(check(paths, { pages })).toBe("archive_entries");
    expect(check([...paths, image])).toBe("archive_entries");
  });

  it.each(["../a", "/a", "a\\b", "C:/a", "files/file-1/../../../a"])(
    "do not lead anywhere else: %s",
    (path) => {
      expect(check([...paths, path])).toBe("unsafe_path");
    },
  );
});
