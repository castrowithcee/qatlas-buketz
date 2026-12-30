import { describe, expect, it } from "vitest";
import { sortedJson } from "@/lib/pages/format/canonical";
import { examplePage } from "@/lib/pages/format/example-page";
import { listTargets } from "@/lib/pages/collab/targets";
import { createRandom, randomPage } from "@/lib/pages/format/random-page";
import { pageToHtml } from "@/lib/pages/format/html";
import { HIDDEN_TARGET, type Page } from "@/lib/pages/format/types";
import { checkPage } from "@/lib/pages/format/validate";
import { htmlDocument } from "./page-archive";
import { rewriteTargets } from "./page-format";

const copy = <T>(value: T): T => structuredClone(value);

/** Replaces every target and then puts the old ids back. */
function roundTrip(page: Page) {
  const ids: string[] = [];
  const out = rewriteTargets(copy(page), (_kind, id) => {
    ids.push(id);
    return `outside-${ids.length}`;
  });
  const back = rewriteTargets(
    copy(out.page),
    (_kind, id) => ids[Number(id.slice("outside-".length)) - 1]!,
  );
  return { ids, out: out.page, back: back.page };
}

const blocks: Page = {
  formatVersion: 1,
  type: "doc",
  content: [
    {
      type: "image",
      attrs: { id: "blocka000001", file: "file-a", width: 50, alt: "A" },
    },
    { type: "file", attrs: { id: "blocka000002", file: "file-b" } },
    {
      type: "base",
      attrs: { id: "blocka000003", base: "base-a", view: "view-a" },
    },
    {
      type: "bookmark",
      attrs: { id: "blocka000004", kind: "page", target: "page-a" },
    },
    {
      type: "bookmark",
      attrs: { id: "blocka000005", href: "https://example.org/" },
    },
    {
      type: "paragraph",
      attrs: { id: "blocka000006" },
      content: [
        { type: "reference", attrs: { kind: "page", target: HIDDEN_TARGET } },
        { type: "mention", attrs: { account: "account-a" } },
      ],
    },
  ],
};

describe("the references of a page in the archive", () => {
  it("are replaced in every kind of block and nothing else changes", () => {
    const { out, back } = roundTrip(examplePage());
    expect(listTargets(out.content!).map((it) => it.id)).toEqual(
      listTargets(out.content!).map((_, i) => `outside-${i + 1}`),
    );
    expect(sortedJson(back)).toBe(
      sortedJson(rewriteTargets(examplePage(), (_kind, id) => id).page),
    );
    expect(checkPage(out).ok).toBe(true);
  });

  it("name every object, keep hidden ones and count them", () => {
    const seen: string[] = [];
    const { page, hidden } = rewriteTargets(copy(blocks), (kind, id) => {
      seen.push(`${kind} ${id}`);
      return "outside-1";
    });
    expect(seen).toEqual([
      "file file-a",
      "file file-b",
      "base base-a",
      "page page-a",
      "account account-a",
    ]);
    expect(hidden).toBe(1);
    const json = JSON.stringify(page);
    for (const id of ["file-a", "file-b", "base-a", "view-a", "account-a"]) {
      expect(json).not.toContain(id);
    }
    expect(json).toContain("https://example.org/");
    expect(checkPage(page).ok).toBe(true);
  });

  it("survive the way there and back on random pages", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const page = randomPage(createRandom(seed), "page");
      const same = rewriteTargets(copy(page), (_kind, id) => id).page;
      expect(sortedJson(roundTrip(page).back), `seed ${seed}`).toBe(
        sortedJson(same),
      );
    }
  });
});

describe("the HTML document of the archive", () => {
  it("points to the files in the archive, but leaves texts alone", () => {
    const body =
      '<a href="/qatlas-one-archive/page-2">S</a><img src="/api/v1/files/file-1/content" alt=""><a href="/api/v1/files/file-2/content">b</a><p>a href="/api/v1/files/file-1/content"</p>';
    const file = {
      id: "file-1",
      origin: "",
      name: "a b.png",
      contentType: "image/png",
      size: 1,
      sha256: "",
      path: "files/file-1/a b.png",
      missing: null,
    };
    const html = htmlDocument("<T>", body, [
      file,
      { ...file, id: "file-2", path: null },
    ]).toString();
    expect(html).toContain('<a href="../page-2/page.html">S</a>');
    expect(html).toContain('<img src="../../files/file-1/a%20b.png"');
    expect(html).toContain('<a href="/api/v1/files/file-2/content">');
    expect(html).toContain('<p>a href="/api/v1/files/file-1/content"</p>');
    expect(html).toContain("<title>&#60;T&#62;</title>");
  });

  it("embeds the pictures of boards, and never asks an instance for one", () => {
    const board = (id: string) => ({
      type: "board",
      attrs: { id: `blocka00000${id.at(-1)}`, board: id },
    });
    const body = pageToHtml(
      { type: "doc", content: [board("outside-1"), board("outside-2")] },
      {
        titles: (_, id) => `B ${id}`,
        pictures: (id) =>
          id === "outside-1" ? `/api/v1/boards/${id}/svg` : undefined,
      },
    );
    const picture = Buffer.from("<svg>x</svg>");
    const html = htmlDocument(
      "T",
      body,
      [],
      new Map([["outside-1", picture]]),
    ).toString();
    expect(html).toContain(
      `<img src="data:image/svg+xml;base64,${picture.toString("base64")}"`,
    );
    expect(html).toContain("B outside-2");
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html).not.toContain("/api/");
  });
});
