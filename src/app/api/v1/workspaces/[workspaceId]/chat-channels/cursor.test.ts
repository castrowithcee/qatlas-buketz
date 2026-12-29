import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { chatCursor, readChatCursor } from "./cursor";

beforeAll(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
});
afterAll(() => {
  vi.unstubAllEnvs();
});

it("opens a cursor only for its channel and its use", () => {
  const channel = randomUUID();
  const older = chatCursor("older", channel, 7);
  expect(readChatCursor("older", channel, older)).toBe(7);
  expect(readChatCursor("older", channel.toUpperCase(), older)).toBe(7);
  expect(readChatCursor("changes", channel, older)).toBeNull();
  expect(readChatCursor("older", randomUUID(), older)).toBeNull();
  for (const made of ["", "7", `A${older.slice(1)}A`, "x".repeat(200)]) {
    expect(readChatCursor("older", channel, made), made).toBeNull();
  }
  expect(chatCursor("older", channel, 7)).not.toBe(older);
  // Its length does not tell the number.
  expect(chatCursor("older", channel, 1_000_000)).toHaveLength(older.length);
});
