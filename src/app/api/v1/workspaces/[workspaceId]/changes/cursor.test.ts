import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { encodeCursor } from "@/lib/api/query";
import { changeCursor, readChangeCursor } from "./cursor";

const own = "6f0f6d0e-0b0f-4a52-9d9e-0d4f3f1f2a01";
const other = "6f0f6d0e-0b0f-4a52-9d9e-0d4f3f1f2a02";
const read = (cursor: string, workspace = own) =>
  readChangeCursor(cursor, workspace, "after");

beforeEach(() => vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32)));
afterEach(() => vi.unstubAllEnvs());

it("gives the position back and does not show it", () => {
  const cursor = changeCursor(own, 42);
  expect(read(cursor)).toBe(42);
  // The same position twice, so that nobody can compare two of them.
  expect(changeCursor(own, 42)).not.toBe(cursor);
  expect(Buffer.from(cursor, "base64url").toString()).not.toContain(own);
});

it("is of the same length for every position", () => {
  const seqs = [0, 9, 10, 123_456, Number.MAX_SAFE_INTEGER];
  const cursors = seqs.map((seq) => changeCursor(own, seq));
  expect(new Set(cursors.map(({ length }) => length)).size).toBe(1);
  expect(cursors.map((cursor) => read(cursor))).toEqual(seqs);
});

it("starts over after a change of the secret", async () => {
  const cursor = changeCursor(own, 42);
  vi.stubEnv("BETTER_AUTH_SECRET", "y".repeat(32));
  vi.resetModules();
  const later = await import("./cursor");
  expect(later.readChangeCursor(cursor, own, "after")).toBe(
    Number.MAX_SAFE_INTEGER,
  );
});

it("refuses one of another workspace and what is none", () => {
  expect(() => read(changeCursor(own, 1), other)).toThrow("another workspace");
  for (const cursor of ["x", "A".repeat(80), `${changeCursor(own, 1)}A`]) {
    expect(() => read(cursor)).toThrow();
  }
});

it("lets nobody make up a position", () => {
  // Beyond the end, so the answer is always the same: start over.
  expect(read(encodeCursor({ workspaceId: own, seq: 1 }))).toBe(
    Number.MAX_SAFE_INTEGER,
  );
  const changed = Buffer.from(changeCursor(own, 1), "base64url");
  changed[20]! ^= 1;
  expect(read(changed.toString("base64url"))).toBe(Number.MAX_SAFE_INTEGER);
});
