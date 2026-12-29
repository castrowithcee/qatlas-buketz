import { describe, expect, it } from "vitest";
import { markdownToPage } from "@/lib/pages/format/read";
import { readDocument } from "./document";

const read = (name: string, text?: string) => {
  const result = readDocument({ name, source: name }, text);
  if (!result.ok) throw new Error(result.error.code);
  return result;
};

describe("readDocument", () => {
  it("takes the title from front matter and keeps a differing heading", () => {
    const result = read(
      "a.md",
      "---\ntitle: Front\ntyp: Notiz\nunbekannt: [1, 2]\n---\n# Kopf\n\nText\n",
    );
    expect(result.title).toBe("Front");
    expect(result.labels).toEqual(["Notiz"]);
    expect(result.markdown).toBe(
      ":::details[Frontmatter]\n```yaml\ntyp: Notiz\nunbekannt: [1, 2]\n```\n:::\n\n# Kopf\n\nText\n",
    );
    const page = markdownToPage(result.markdown);
    expect(page.ok && page.page.content![0]!.type).toBe("details");
  });

  it("reads labels as a list, which then counts instead of the type", () => {
    const labels = (front: string) =>
      read("a.md", `---\n${front}\n---\nText`).labels;
    expect(labels(`type: Alt\nlabels: ["a, b", c d, 'e''f'] # g`)).toEqual([
      "a, b",
      "c d",
      "e'f",
    ]);
    expect(labels('labels:\n  - a\n- "b"\nmore: x')).toEqual(["a", "b"]);
    expect(labels("labels: a")).toEqual(["a"]);
    expect(labels("type: Alt\nlabels: []")).toEqual([]);
    expect(labels("labels:\ntype: Alt")).toEqual([]);
    expect(labels("labels: [a,\n  b]")).toBeNull();
    expect(labels("kind: x")).toBeNull();
  });

  it("takes the first heading, else the name", () => {
    expect(read("a.md", "# Kopf\n\nText")).toMatchObject({
      title: "Kopf",
      markdown: "Text",
    });
    expect(read("Mein Zettel.md", "Text").title).toBe("Mein Zettel");
    expect(read("ordner").title).toBe("ordner");
  });

  it("leaves broken front matter as text", () => {
    const text = "---\ntitle: [offen\n\nText";
    const result = read("a.md", text);
    expect(result.markdown).toContain("title: [offen");
    expect(result.markdown).not.toContain("details");
  });

  it("keeps the code block closed around backticks and colons", () => {
    const result = read("a.md", "---\nk: |\n  ```\n  :::\n---\nx");
    const page = markdownToPage(result.markdown);
    expect(page.ok && page.page.content).toHaveLength(2);
  });
});
