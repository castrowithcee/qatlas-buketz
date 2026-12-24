import { expect, it } from "vitest";
import { BOARD_NAME_MAX_LENGTH, normalizeBoardName } from "./rules";

it("takes a name in one line and refuses what none is", () => {
  expect(normalizeBoardName("  Ablauf\n der  Bestellung ")).toBe(
    "Ablauf der Bestellung",
  );
  const longest = "a".repeat(BOARD_NAME_MAX_LENGTH);
  expect(normalizeBoardName(longest)).toBe(longest);
  for (const name of ["", " \n", `${longest}a`, "a\0b", "a\ud800"]) {
    expect(normalizeBoardName(name), JSON.stringify(name)).toBeNull();
  }
});
