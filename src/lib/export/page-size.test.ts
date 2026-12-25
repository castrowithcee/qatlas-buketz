import { expect, it } from "vitest";
import { nextEntryPage } from "./page-size";

it("aims at a size of the next page, within its bounds", () => {
  // 40,000 characters each.
  expect(nextEntryPage(4_000_000, 100)).toBe(100);
  expect(nextEntryPage(400_000, 10)).toBe(100);
  expect(nextEntryPage(50_000, 100)).toBe(500);
  expect(nextEntryPage(100_000_000, 100)).toBe(10);
});
