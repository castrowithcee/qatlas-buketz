import { expect, it } from "vitest";
import { tooManyAttempts, waitText } from "./wait";

it("tells the wait in whole minutes, and something without a number", () => {
  expect(waitText(1)).toBe("eine Minute");
  expect(waitText(60)).toBe("eine Minute");
  expect(waitText(61)).toBe("2 Minuten");
  for (const none of [undefined, null, 0, -1, NaN, "90"]) {
    expect(waitText(none)).toBe("einige Minuten");
  }
  expect(tooManyAttempts({ status: 429, retryAfter: 90 })).toContain(
    "2 Minuten",
  );
});
