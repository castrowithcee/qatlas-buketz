import { describe, expect, it } from "vitest";
import { boardsQuery, MAX_PARTS, readBoards } from "./address";

const read = (query: string) => readBoards(new URLSearchParams(query));

describe("the address of the boards of a workspace", () => {
  it("shows tiles of all places, the last changed first, without a query", () => {
    expect(read("")).toEqual({
      view: "tiles",
      sort: "changed",
      placeIds: [],
      parts: 1,
      start: 0,
    });
    expect(boardsQuery(read(""))).toBe("");
  });

  it("keeps view, order, places and parts", () => {
    const query =
      "?darstellung=tabelle&sortierung=name&ort=a&ort=b&ab=600&seiten=2";
    expect(boardsQuery(read(query))).toBe(query);
  });

  it("leaves out what is invalid", () => {
    expect(read("darstellung=x&sortierung=y&seiten=z&ab=-1")).toEqual(read(""));
    expect(read("seiten=999").parts).toBe(MAX_PARTS);
    expect(read("ort=a&ort=a").placeIds).toEqual(["a"]);
  });
});
