import { describe, expect, it } from "vitest";
import { commonSequence, longestIncreasing } from "./match-sequence";

describe("commonSequence", () => {
  it("finds as many pairs as there are, in order", () => {
    expect(commonSequence([1, 2, 1, 3], [2, 1, 4, 3])).toEqual([
      [1, 0],
      [2, 1],
      [3, 3],
    ]);
    expect(commonSequence([1], [2])).toEqual([]);
  });

  it("splits up what is too different to search", () => {
    // A block of 400 moves to the end, equal values stand between the others.
    const moved = Array.from({ length: 400 }, (_, i) => i + 1);
    const rest = Array.from({ length: 1_000 }, (_, i) =>
      i % 2 === 0 ? 0 : 1_000 + i,
    );
    const pairs = commonSequence([...moved, ...rest], [...rest, ...moved]);
    expect(pairs).toEqual(rest.map((_, index) => [400 + index, index]));
  });
});

it("longestIncreasing", () => {
  expect(longestIncreasing([])).toEqual([]);
  expect(longestIncreasing([3, 0, 1, 5, 4, 2, 6])).toEqual([1, 2, 5, 6]);
});
