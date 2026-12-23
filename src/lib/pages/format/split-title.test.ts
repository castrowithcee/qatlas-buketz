import { describe, expect, it } from "vitest";
import { splitTitle } from "./split-title";

const split = (markdown: string) => {
  const result = splitTitle(markdown);
  if (!result.ok) throw new Error(result.error.code);
  return { title: result.title, markdown: result.markdown };
};

describe("splitTitle", () => {
  it("takes the title from the front matter and drops the same heading", () => {
    expect(
      split(
        '---\ntitle: "Ein \\"Plan\\""\ntags:\n- a\n---\n# Ein "Plan"\nText',
      ),
    ).toEqual({
      title: 'Ein "Plan"',
      markdown: "\n\n\n\n\n\nText",
    });
  });

  it("keeps a heading that is not the title", () => {
    expect(split("---\ntitle: 'It''s' # c\n---\n## Teil\n")).toEqual({
      title: "It's",
      markdown: "\n\n\n## Teil\n",
    });
  });

  it("takes the first heading, also a setext one, but none in code", () => {
    expect(split("```\n# Code\n```\n\nEin *Titel*\n===\nText\n# Zwei")).toEqual(
      {
        title: "Ein Titel",
        markdown: "```\n# Code\n```\n\n\n\nText\n# Zwei",
      },
    );
  });

  it("gives no title without a heading, or with one too long to be a title", () => {
    expect(split("Nur Text").title).toBeNull();
    const long = `# ${"a".repeat(300)}`;
    expect(split(long)).toEqual({ title: null, markdown: long });
  });

  it("does not take a thematic break for front matter", () => {
    const text = "---\n\nAbsatz\n\n---\n";
    expect(split(text)).toEqual({ title: null, markdown: text });
  });
});
