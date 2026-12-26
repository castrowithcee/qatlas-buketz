import { describe, expect, it } from "vitest";
import { isTargetOverdue } from "./overview-rules";

describe("a target date", () => {
  const now = new Date("2027-03-15T23:30:00Z");

  it("is overdue from the following day in UTC on", () => {
    expect(isTargetOverdue("2027-03-14", now)).toBe(true);
    expect(isTargetOverdue("2027-03-15", now)).toBe(false);
    expect(isTargetOverdue("2027-03-16", now)).toBe(false);
    expect(isTargetOverdue(null, now)).toBe(false);
  });
});
