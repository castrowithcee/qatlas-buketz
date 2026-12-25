import { describe, expect, it } from "vitest";
import { logPath, readLogQuery } from "./query";

const paramsOf = (path: string) =>
  Object.fromEntries(new URL(path, "http://x").searchParams);

describe("the address of the account log", () => {
  it("keeps valid values", () => {
    const query = readLogQuery({
      art: "locked",
      von: "2027-01-01",
      bis: "2027-02-28",
      vor: "42",
    });
    expect(query).toEqual({
      action: "locked",
      from: "2027-01-01",
      to: "2027-02-28",
      before: "42",
    });
    expect(readLogQuery(paramsOf(logPath(query)))).toEqual(query);
  });

  it("ignores invalid values", () => {
    for (const params of [
      { art: "toString", von: "2027-02-29", bis: "morgen", vor: "0" },
      { art: ["locked", "deleted"], von: "0000-01-01", bis: "2027-13-01" },
      { von: "2027-1-1", vor: "9999999999999999999999" },
    ]) {
      expect(readLogQuery(params)).toEqual({
        action: null,
        from: null,
        to: null,
        before: null,
      });
    }
  });
});
