import { expect, it } from "vitest";
import { reachNote } from "./words";

it("tells who does not see it, but nothing where everybody does", () => {
  expect(reachNote("file", "all")).toBe("");
  expect(reachNote("file", null)).toBe("");
  expect(reachNote("file", "some")).toBe(
    " Nicht alle, die diese Seite sehen, sehen auch die Datei.",
  );
  expect(reachNote("board", "personal")).toBe(
    " Das Board ist persönlich. Andere, die diese Seite sehen, sehen es nicht.",
  );
});
