import { expect, it } from "vitest";
import { GUEST_NAME_MAX_LENGTH, normalizeGuestName } from "./guest-rules";

it("keeps what a guest is called, in one line", () => {
  for (const name of ["Anna", "Jean-Luc O’Neill", "李 小龙", "Zoë 🎨", "7"]) {
    expect(normalizeGuestName(name)).toBe(name);
  }
  expect(normalizeGuestName("  Anna \n\t Berg ")).toBe("Anna Berg");
  expect(normalizeGuestName("A\u0308nna")).toBe("Änna");
  // Letters that only look different.
  expect(normalizeGuestName("Ａｎｎａ")).toBe("Anna");
});

it("leaves out what nobody sees or what turns the text around", () => {
  for (const hidden of [
    "\0",
    "\u001b",
    "\u00ad",
    "\u034f",
    "\u200b",
    "\u200d",
    "\u202e",
    "\u2066",
    "\u2800",
    "\u3164",
    "\ufe0f",
    "\u{e0041}",
    "\ud800",
  ]) {
    expect(normalizeGuestName(`An${hidden}na`), escape(hidden)).toMatch(
      /^An\ufffd?na$/,
    );
    expect(normalizeGuestName(hidden) ?? "\ufffd").toBe("\ufffd");
  }
  expect(normalizeGuestName(`a${"\u0336".repeat(50)}`)).toHaveLength(3);
});

it("refuses what is no name", () => {
  for (const none of ["", " ", "\u200b \u200b", "\u0301"]) {
    expect(normalizeGuestName(none)).toBeNull();
  }
  const longest = "ü".repeat(GUEST_NAME_MAX_LENGTH);
  expect(normalizeGuestName(longest)).toBe(longest);
  expect(normalizeGuestName(`${longest}x`)).toBeNull();
  expect(normalizeGuestName("🎨".repeat(GUEST_NAME_MAX_LENGTH))).not.toBeNull();
  // It becomes longer.
  expect(normalizeGuestName("ﷺ".repeat(10))).toBeNull();
  expect(normalizeGuestName("x".repeat(1_000_000))).toBeNull();
});
