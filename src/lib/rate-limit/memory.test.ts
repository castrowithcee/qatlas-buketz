import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memoryLimit } from "./memory";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("fills up steadily and tells how long to wait", () => {
  const refusedFor = memoryLimit(60);
  expect([1, 2, 3].map(() => refusedFor("a", 2))).toEqual([0, 0, 30]);
  expect(refusedFor("b", 2)).toBe(0);
  vi.advanceTimersByTime(15_000);
  expect(refusedFor("a", 2)).toBeCloseTo(15);
  vi.advanceTimersByTime(15_000);
  expect(refusedFor("a", 2)).toBe(0);
  vi.advanceTimersByTime(3_600_000);
  expect([1, 2, 3].map(() => refusedFor("a", 2) > 0)).toEqual([
    false,
    false,
    true,
  ]);
});

it("remembers so many keys only, those asked last", () => {
  const refusedFor = memoryLimit(60, 2);
  refusedFor("a", 1);
  refusedFor("b", 1);
  expect(refusedFor("a", 1)).toBeGreaterThan(0);
  refusedFor("c", 1);
  expect(refusedFor("a", 1)).toBeGreaterThan(0);
  expect(refusedFor("b", 1)).toBe(0);
});
