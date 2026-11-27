import { describe, expect, it } from "vitest";
import { matchingTotpStep } from "./totp-replay";

// RFC 6238 appendix B, SHA-1, 8 digits.
const secret = "12345678901234567890";

describe("matchingTotpStep", () => {
  it("returns the step of a code within one step of now", () => {
    expect(matchingTotpStep(secret, "94287082", 59_000, 30, 8)).toBe(1);
    expect(matchingTotpStep(secret, "94287082", 29_000, 30, 8)).toBe(1);
    expect(matchingTotpStep(secret, "94287082", 89_000, 30, 8)).toBe(1);
  });

  it("ignores codes outside the window and wrong codes", () => {
    expect(matchingTotpStep(secret, "94287082", 119_000, 30, 8)).toBeNull();
    expect(matchingTotpStep(secret, "00000000", 59_000, 30, 8)).toBeNull();
    expect(matchingTotpStep(secret, "9428708", 59_000, 30, 8)).toBeNull();
    expect(matchingTotpStep(secret, "", 59_000, 30, 8)).toBeNull();
  });
});
