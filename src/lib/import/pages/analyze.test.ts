import { describe, expect, it } from "vitest";
import { analyzeDocuments } from "./analyze";
import { buildCollection } from "./collection";

/** Reads a whole collection; files that are no Markdown have no content here. */
function analyze(contents: Record<string, string>) {
  const collection = buildCollection(
    Object.entries(contents).map(([path, text]) => ({
      path,
      size: text.length,
      directory: false,
    })),
    { stripRoot: false },
  );
  if (!collection.ok) throw new Error(collection.error.code);
  const { pages, files } = collection;
  const documents = pages.flatMap(({ source }, page) =>
    source === null ? [] : { page, text: contents[source]! },
  );
  const read = analyzeDocuments({ pages, files, documents });
  return new Map(
    documents.map(({ page }, i) => [pages[page]!.origin, read[i]!]),
  );
}

describe("a collection before its pages exist", () => {
  it("tells title and type, and where the links go", () => {
    const read = analyze({
      "a/README.md":
        "---\ntype: Konzept\n---\n# Start\n\n[[b]] und [B](b.md), [[weg]]\n\n![Bild](img/x.png)\n",
      "a/b.md":
        "Text zu https://github.com/Acme/App/issues/12 und [12](https://github.com/acme/app/issues/12).",
      "a/img/x.png": "",
      "c/doppelt.md": "",
      "d/doppelt.md": "[[doppelt]]",
    });
    expect(read.get("a")).toMatchObject({
      title: "Start",
      labels: ["Konzept"],
      error: null,
      links: {
        targets: [
          { key: "page:a/b.md", line: 6, text: "[[b]]", count: 2 },
          { key: "file:a/img/x.png", line: 8, count: 1 },
        ],
        open: [{ line: 6, text: "[[weg]]", kind: "page", reason: "dead" }],
        openCount: 1,
      },
      notes: { items: [], omitted: 0 },
    });
    expect(read.get("a/b.md")!.links!.targets).toMatchObject([
      { key: "issue:github:acme/app#12", line: 1, count: 2 },
    ]);
    expect(read.get("c/doppelt.md")).toMatchObject({
      title: "doppelt",
      labels: null,
      notes: null,
    });
    expect(read.get("d/doppelt.md")!.links!.open).toMatchObject([
      { reason: "ambiguous" },
    ]);
  });

  it("names the lines of the file for what the page will not hold", () => {
    const read = analyze({
      "a.md":
        "---\ntitle: A\ntags: x\n---\n\n# A\n\nText\n\n<center>HTML</center>\n",
    });
    expect(read.get("a.md")!.notes!.items).toMatchObject([
      { code: "html_as_text", line: 10 },
    ]);
  });

  it("keeps what exceeds a limit apart from the rest", () => {
    const read = analyze({
      "zu-viel.md": `# Titel\n\n${"- a\n".repeat(6_000)}`,
      "gut.md": "# Gut",
    });
    expect(read.get("zu-viel.md")).toMatchObject({
      error: { code: "too_many_blocks" },
      notes: null,
    });
    expect(read.get("gut.md")).toMatchObject({ title: "Gut", error: null });
  });

  it("takes no type that is no name, and no id of the source", () => {
    const read = analyze({
      "a.md": `---\ntype: "a\\u0000b"\n---\n:ref{page="3f0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10"}`,
      "b.md": `---\ntype: ${"x".repeat(300)}\n---\n`,
    });
    expect(read.get("a.md")).toMatchObject({ labels: null, error: null });
    expect(read.get("a.md")!.links!.targets).toEqual([]);
    expect(read.get("b.md")!.labels).toBeNull();
  });
});
