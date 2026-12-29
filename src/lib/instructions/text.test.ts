import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { checkInstructions, INSTRUCTIONS_MAX_LENGTH } from "./text";

it("keeps lines and tabs, with one kind of line break and nothing blank at the end", () => {
  expect(checkInstructions("  eins\r\n\tzwei\rdrei\n \n")).toEqual({
    status: "ok",
    text: "  eins\n\tzwei\ndrei",
  });
  expect(checkInstructions(" \n ")).toEqual({ status: "ok", text: "" });
});

it("refuses what is too long and control characters", () => {
  const longest = "x".repeat(INSTRUCTIONS_MAX_LENGTH);
  expect(checkInstructions(`${longest}\n`).status).toBe("ok");
  expect(checkInstructions(`${longest}x`)).toEqual({ status: "too_long" });
  for (const character of ["\0", "\b", "\v", "\x1b", "\x7f", "\x9b"]) {
    expect(checkInstructions(`a${character}b`), escape(character)).toEqual({
      status: "invalid_characters",
    });
  }
});

it("has the limit of the database", () => {
  const directory = "db/migrations";
  const migration = readdirSync(directory).find((it) =>
    it.endsWith("__instructions.sql"),
  )!;
  expect(readFileSync(`${directory}/${migration}`, "utf8")).toContain(
    `char_length(text) <= ${INSTRUCTIONS_MAX_LENGTH} `,
  );
});
