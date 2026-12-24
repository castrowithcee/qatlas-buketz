import { expect, it } from "vitest";
import { selectTopmost } from "./move-many";

it("leaves out what lies below another chosen page and keeps the order", () => {
  const below = new Map([
    ["leaf", ["leaf"]],
    ["top", ["top", "middle", "leaf"]],
    ["other", ["other"]],
    ["middle", ["middle", "leaf"]],
  ]);
  const chosen = [...below.keys()].map((id) => ({ id }));
  expect(selectTopmost(chosen, below).map(({ id }) => id)).toEqual([
    "top",
    "other",
  ]);
});
