import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { createRandom, randomPage } from "./random-page";
import { roundTrip } from "./round-trip";
import { checkPage } from "./validate";
import type { Titles } from "./write-inline";

const TITLES = [
  "Plan",
  "a]b",
  "[x](y)",
  "**",
  "`",
  "|",
  "\n# x",
  " ",
  "\\",
  "]{#id}",
  "a:br[]",
  "<b>",
  "&amp;",
  "[[[[",
];

/** The number is the seed, so a failure names a page that `randomPage(createRandom(seed))` gives again. */
function failures(from: number, to: number, schema: "page" | "text") {
  const failed: number[] = [];
  for (let seed = from; seed < to; seed++) {
    const page = randomPage(createRandom(seed), schema);
    const titles: Titles = (_, id) =>
      TITLES[(id.length + seed) % TITLES.length];
    const { actual, expected, notes, check } = roundTrip(page, {
      schema,
      titles,
    });
    if (
      !checkPage(page, schema).ok ||
      !check.ok ||
      notes.length > 0 ||
      !isDeepStrictEqual(actual, expected)
    ) {
      failed.push(seed);
    }
  }
  return failed;
}

describe("random pages come back from Markdown without a difference", () => {
  it.each([0, 200, 400, 600])(
    "page, from seed %i",
    (seed) => {
      expect(failures(seed, seed + 200, "page")).toEqual([]);
    },
    30_000,
  );

  it("text, from seed 800", () => {
    expect(failures(800, 1_000, "text")).toEqual([]);
  }, 30_000);
});
