import { describe, expect, it } from "vitest";
import { mergeWrite } from "./collab/merge";
import { prepareRestore } from "./collab/restore";
import type { Source } from "./collab/source";
import { after, merged, nodesIn, pageOf, store } from "./collab/test-page";
import { putAtEnd, takeOut } from "./embed-blocks";
import { EMBEDDABLE, type EmbedKind } from "./embeddable";
import type { Page, UnknownNode } from "./format/types";
import { checkPage } from "./format/validate";

const BOARD = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000002";
const target = { kind: "board" as const, id: BOARD };

const id = (name: string) => name.padEnd(12, "0");
const p = (name: string, text?: string): UnknownNode => ({
  type: "paragraph",
  attrs: { id: id(name) },
  ...(text !== undefined && { content: [{ type: "text", text }] }),
});
const pageWith = (...content: UnknownNode[]) => pageOf(store(content));
const taken = (...args: Parameters<typeof takeOut>) => {
  const page = takeOut(...args);
  if (typeof page === "string") throw new Error(page);
  return page;
};
const typesOf = (page: Page) => (page.content ?? []).map(({ type }) => type);
const embed = (page: Page) =>
  putAtEnd(page, EMBEDDABLE.board.block({ id: BOARD }));

/** The change from one page to the next, for a base that others may have left behind. */
function change(base: Source, next: Page) {
  const result = prepareRestore({
    base,
    version: { json: JSON.stringify(next) },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result;
}

describe("a block at the end of a page", () => {
  it("leaves a place to write on behind it, as in the editor", () => {
    const { page, blocks } = embed(pageWith(p("text", "Davor")));
    expect(typesOf(page)).toEqual(["paragraph", "board", "paragraph"]);
    expect(page.content!.slice(1).map((it) => it.attrs!.id)).toEqual(blocks);
    expect(page.content![1]!.attrs).toEqual({ id: blocks[0], board: BOARD });

    const again = embed(pageWith(p("text", "Davor"), p("end")));
    expect(typesOf(again.page)).toEqual(["paragraph", "board", "paragraph"]);
    expect(again.page.content![2]!.attrs!.id).toBe(id("end"));
    expect(again.blocks).toHaveLength(1);
    expect(typesOf(embed(pageWith()).page)).toEqual(["board", "paragraph"]);
  });

  it("is a valid one for everything that can be embedded", () => {
    for (const kind of Object.keys(EMBEDDABLE) as EmbedKind[]) {
      const { page } = putAtEnd(
        pageWith(),
        EMBEDDABLE[kind].block({ id: OTHER }),
      );
      expect(checkPage(page), kind).toMatchObject({ ok: true });
    }
    const block = (contentType: string) =>
      EMBEDDABLE.file.block({ id: OTHER, contentType }).type;
    expect(block("image/png")).toBe("image");
    expect(block("image/svg+xml")).toBe("file");
  });

  it("joins what others write at the same time", () => {
    const base = store([p("text", "Davor")]);
    const { page, blocks } = embed(pageOf(base));
    const { plan } = change(base, page);
    const theirs = change(base, pageWith(p("text", "Anders"), p("more", "x")));
    const current = after(base, theirs.change.update);
    const { change: joined } = merged(
      mergeWrite({ current, plan, changedBlocks: theirs.change.blocks }),
    );
    const result = JSON.parse(joined.after) as Page;
    const ids = nodesIn(result).flatMap(({ attrs }) => attrs?.id ?? []);
    expect(ids).toEqual(
      expect.arrayContaining([id("text"), id("more"), ...blocks]),
    );
    expect(JSON.stringify(result)).toContain("Anders");
  });
});

describe("taking it off again", () => {
  it("gives the page back as it was", () => {
    for (const before of [
      pageWith(),
      pageWith(p("text", "Davor")),
      pageWith(p("text", "Davor"), p("end")),
    ]) {
      const { page, blocks } = embed(before);
      expect(takeOut(page, blocks, target)).toEqual(before);
    }
  });

  it("keeps everything that others have written, also behind it", () => {
    const { page, blocks } = embed(pageWith(p("text", "Davor")));
    const [text, board, end] = page.content as UnknownNode[];
    const written = {
      ...page,
      content: [
        text,
        board,
        { ...end, content: [{ type: "text", text: "Weiter" }] },
      ],
    } as Page;
    expect(taken(written, blocks, target).content).toEqual([
      text,
      written.content![2],
    ]);
    const more = { ...page, content: [text, board, end, p("more")] } as Page;
    expect(taken(more, blocks, target).content).toEqual([text, end, p("more")]);
  });

  it("finds it where others have moved it, and leaves nothing invalid", () => {
    const { page, blocks } = embed(pageWith(p("text", "Davor")));
    const [text, board, end] = page.content as UnknownNode[];
    const note = {
      type: "callout",
      attrs: { id: id("note"), kind: "note" },
      content: [board],
    };
    const moved = { ...page, content: [note, text, end] } as Page;
    const result = taken(moved, blocks, target);
    expect(checkPage(result)).toMatchObject({ ok: true });
    expect(JSON.stringify(result)).not.toContain(BOARD);
    expect(result.content![0]).toMatchObject({
      type: "callout",
      content: [{ type: "paragraph" }],
    });
  });

  it("takes nothing when it is gone or its ID stands for something else", () => {
    const { page, blocks } = embed(pageWith(p("text", "Davor")));
    expect(takeOut(page, [id("text")], target)).toBe("gone");
    expect(takeOut(page, blocks, { ...target, id: OTHER })).toBe("gone");
    expect(takeOut(pageWith(p("text")), blocks, target)).toBe("gone");
    // Around another one like it.
    const twice = embed(page);
    expect(takeOut(twice.page, twice.blocks, target)).toEqual(page);
  });

  it("keeps the line of a reference once something stands beside it", () => {
    const { page, blocks } = putAtEnd(
      pageWith(p("text", "Davor")),
      EMBEDDABLE.page.block({ id: OTHER }),
    );
    const other = { kind: "page" as const, id: OTHER };
    expect(taken(page, blocks, other)).toEqual(pageWith(p("text", "Davor")));
    const [text, line, end] = page.content as UnknownNode[];
    const content = [...line!.content!, { type: "text", text: " ansehen" }];
    const written = { ...page, content: [text, { ...line, content }, end] };
    expect(takeOut(written as Page, blocks, other)).toBe("kept");
    const without = { ...line, content: content.slice(1) };
    const alone = { ...page, content: [text, without, end] };
    expect(takeOut(alone as Page, blocks, other)).toBe("gone");
  });
});
