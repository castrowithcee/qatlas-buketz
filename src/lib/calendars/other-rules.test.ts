import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  hashCalendarAddress,
  normalizeCalendarAddress,
  sealCalendarAddress,
  unsealCalendarAddress,
} from "./other-address";
import { roundsAfterFailures, syncRound, usualMonths } from "./other-rules";

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET =
    "a secret of the tests with enough characters";
});

describe("the address of a calendar", () => {
  it("is one address however it is written", () => {
    for (const written of [
      "https://example.org/a.ics?key=1",
      " webcal://example.org/a.ics?key=1 ",
      "WEBCALS://EXAMPLE.org:443/a.ics?key=1#top",
    ]) {
      expect(normalizeCalendarAddress(written)).toBe(
        "https://example.org/a.ics?key=1",
      );
    }
  });

  it.each([
    "http://example.org/a.ics",
    "https://user:word@example.org/a.ics",
    "https://example.org:8443/a.ics",
    "ftp://example.org/a.ics",
    "example.org/a.ics",
    `https://example.org/${"a".repeat(2048)}`,
    "",
  ])("is refused when it is %s", (address) => {
    expect(normalizeCalendarAddress(address)).toBeNull();
  });

  it("is found by a hash that nobody can work out without the secret", () => {
    const address = "https://example.org/feiertage.ics";
    const hash = hashCalendarAddress(address);
    expect(hash).toBe(hashCalendarAddress(address));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(createHash("sha256").update(address).digest("hex"));
    const sealed = sealCalendarAddress(address, hash);
    expect(sealed.includes("example")).toBe(false);
    expect(unsealCalendarAddress(sealed, hash)).toBe(address);
    expect(unsealCalendarAddress(sealed, "0".repeat(64))).toBeNull();
  });
});

describe("the rounds", () => {
  const MINUTE = 60_000;
  const now = Date.parse("2027-01-10T12:00:00Z");
  const hash = "deadbeef".repeat(8);

  it("come at the same times for all who have the calendar", () => {
    const next = syncRound(hash, now, 1).getTime();
    expect(next).toBeGreaterThan(now);
    expect(next - now).toBeLessThanOrEqual(30 * MINUTE);
    expect(syncRound(hash, next - 1, 1).getTime()).toBe(next);
    expect(syncRound(hash, next, 1).getTime()).toBe(next + 30 * MINUTE);
  });

  it("grow apart with every failure, up to a day", () => {
    const first = syncRound(hash, now, 1).getTime();
    expect(
      roundsAfterFailures(hash, now).map(
        (at) => (at.getTime() - first) / MINUTE + 30,
      ),
    ).toEqual([30, 60, 120, 240, 480, 960, 1440]);
  });
});

it("works out the months around the present one", () => {
  const months = usualMonths(new Date("2027-01-31T23:59:00Z"));
  expect(months).toHaveLength(12);
  expect([months[0], months.at(-1)]).toEqual(["2026-11", "2027-10"]);
});
