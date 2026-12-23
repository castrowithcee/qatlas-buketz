import { describe, expect, it } from "vitest";
import { signatureAge } from "./signature-age";

describe("signatureAge", () => {
  it("counts full days", () => {
    const now = new Date("2027-01-10T12:00:00Z");
    expect(
      [
        "2027-01-10T13:00:00Z",
        "2027-01-09T13:00:00Z",
        "2027-01-09T12:00:00Z",
        "2027-01-03T12:00:00Z",
      ].map((made) => signatureAge(new Date(made), now)),
    ).toEqual([
      "weniger als einen Tag alt",
      "weniger als einen Tag alt",
      "1 Tag alt",
      "7 Tage alt",
    ]);
  });
});
