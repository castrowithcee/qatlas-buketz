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

it("refuses one of another workspace and what is none", () => {
  expect(() => read(changeCursor(own, 1), other)).toThrow("another workspace");
  for (const cursor of ["x", "A".repeat(80)]) {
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
  expect(() => read(changed.toString("base64url"))).toThrow();
});
