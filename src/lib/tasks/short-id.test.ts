import { describe, expect, it } from "vitest";
import { parseShortId } from "./short-id";

describe("parseShortId", () => {
  it("reads code and number, however it is written", () => {
    expect(parseShortId("WEB-12")).toEqual({ code: "WEB", number: 12 });
    expect(parseShortId(" web2-1 ")).toEqual({ code: "WEB2", number: 1 });
    expect(parseShortId("12")).toEqual({ code: "", number: 12 });
  });

  it.each([
    "",
    "WEB",
    "WEB-",
    "-12",
    "WEB-0",
    "WEB-012",
    "W-1",
    "WEBSITE-1",
    "WEB-1234567890",
    "WEB-1-2",
    "0190c1de-0000-7000-8000-000000000000",
  ])("refuses %j", (text) => {
    expect(parseShortId(text)).toBeNull();
  });
});
