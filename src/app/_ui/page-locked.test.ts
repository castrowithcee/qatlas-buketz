import { expect, it } from "vitest";
import { lockOf } from "./page-locked";

it.each([
  ["none", true, false, null],
  ["locked", true, false, "locked"],
  ["restricted", true, true, "restricted"],
  ["none", false, true, "restricted"],
  // Below a page that restricts it, or restricted itself: whoever is among those only has to unlock it.
  ["locked", true, true, "locked"],
  ["locked", false, true, "restricted"],
] as const)(
  "tells of a page that is %s, changed by the reader: %s, restricted: %s, that it is %s",
  (protection, mayChange, isRestricted, lock) => {
    expect(lockOf({ protection, mayChange }, isRestricted)).toBe(lock);
  },
);
