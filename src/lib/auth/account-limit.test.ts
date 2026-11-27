import { describe, expect, it } from "vitest";
import { ACCOUNT_SIGN_IN_RULE, accountLimitKey } from "./account-limit";

describe("accountLimitKey", () => {
  it("is the same for every spelling of an address and hides it", () => {
    const key = accountLimitKey("Alice@Example.test");
    expect(accountLimitKey(" alice@example.test ")).toBe(key);
    expect(key).not.toContain("alice");
    expect(key).toMatch(/^[0-9a-f]{64}\|\/konto-anmeldung$/);
    expect(accountLimitKey("bob@example.test")).not.toBe(key);
  });

  it("keeps the window within what Better Auth keeps counters for", () => {
    expect(ACCOUNT_SIGN_IN_RULE.window).toBeLessThanOrEqual(900);
  });
});
