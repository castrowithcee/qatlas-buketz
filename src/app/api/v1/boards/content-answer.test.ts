import { describe, expect, it } from "vitest";
import type { OpenBoard } from "@/lib/boards";
import { BoardStateError, type BoardElement } from "@/lib/boards/format";
import { opening, overviewAnswer, svgAnswer } from "./content-answer";

const elements = ["a", "b", "c", "d"].map((id, n): BoardElement => ({
  id,
  index: `a${n}`,
  type: n % 2 ? "line" : "text",
  text: `<b>${id}</b>`,
}));
const board = (shown = elements): OpenBoard => ({
  look: { background: "#ffc9c9", gridSize: null, gridEnabled: false },
  revision: 7,
  elements: shown,
});
const list = async (query: string, shown?: BoardElement[]) => {
  const request = new Request(`http://localhost/api?${query}`);
  const answer = overviewAnswer(request, board(shown));
  expect(answer.headers.get("etag")).toBe('"7"');
  const { data, nextCursor } = await answer.json();
  return { ids: data.map(({ id }: BoardElement) => id), data, nextCursor };
};

describe("the overview", () => {
  it("is paged in the order of the layers, also when the last one is gone", async () => {
    const first = await list("limit=2");
    expect(first.ids).toEqual(["a", "b"]);
    const next = `limit=2&cursor=${first.nextCursor}`;
    expect(await list(next)).toMatchObject({
      ids: ["c", "d"],
      nextCursor: null,
    });
    const withoutB = elements.filter(({ id }) => id !== "b");
    expect((await list(next, withoutB)).ids).toEqual(["c", "d"]);
    expect((await list(next, elements.slice(0, 1))).ids).toEqual([]);
  });

  it("holds the same fields for every element, of the types that are asked for", async () => {
    const { data } = await list("type=line&fields=id,text,from");
    expect(data).toEqual([
      { id: "b", text: "<b>b</b>", from: null },
      { id: "d", text: "<b>d</b>", from: null },
    ]);
  });
});

it("gives out an image in which nothing runs", async () => {
  const { headers } = svgAnswer(board());
  expect(headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
  expect(headers.get("x-content-type-options")).toBe("nosniff");
  expect(headers.get("content-security-policy")).toMatch(
    /^default-src 'none'; .*sandbox allow-same-origin$/,
  );
  expect(await svgAnswer(board()).text()).not.toContain("<b>");
});

it("tells a board that cannot be read from an empty one", async () => {
  const code = (error: Error) =>
    opening(Promise.reject(error)).catch((it) => it.init?.code ?? it);
  expect(await code(new BoardStateError())).toBe("board_damaged");
  expect(await code(new BoardStateError("newer_format"))).toBe("conflict");
  const other = new Error("other");
  expect(await code(other)).toBe(other);
});
