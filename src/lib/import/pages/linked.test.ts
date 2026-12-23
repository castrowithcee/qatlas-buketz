import { describe, expect, it } from "vitest";
import { linkDocuments } from "./linked";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const pages = [
  { origin: "a", source: "a/README.md", name: "a" },
  { origin: "a/b.md", source: "a/b.md", name: "b.md" },
];
const files = [{ path: "a/x.png" }];
const link = (text: string, ids: [string, string][] = []) =>
  linkDocuments({
    pages,
    files,
    documents: [{ origin: "a", text }],
    ids: new Map(ids),
  })[0];

describe("the content of a page once its targets have ids", () => {
  it("points at pages, files and tasks by their id, without the title", () => {
    expect(
      link(
        "# A\n\n[[b]] und [12](https://github.com/Acme/App/issues/12)\n\n![](x.png)\n",
        [
          ["page:a/b.md", id(1)],
          ["file:a/x.png", id(2)],
          ["issue:github:acme/app#12", id(3)],
        ],
      ),
    ).toEqual({
      ok: true,
      asCode: false,
      markdown: expect.stringContaining(
        `:ref{page="${id(1)}"} und :ref{task="${id(3)}"}\n\n::image[]{file="${id(2)}"}`,
      ),
    });
  });

  it("leaves a link whose target has none", () => {
    const text = "[[b]] und [12](https://github.com/acme/app/issues/12)";
    expect(link(text)).toMatchObject({ markdown: text });
  });

  it("has no content where the text is blank, and tells what it cannot read", () => {
    expect(link("# A\n\n")).toEqual({ ok: true, markdown: "", asCode: false });
    expect(link("x".repeat(1_000_001))).toEqual({ ok: false });
  });
});
