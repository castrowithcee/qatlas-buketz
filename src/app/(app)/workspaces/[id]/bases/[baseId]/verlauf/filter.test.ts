import { describe, expect, it } from "vitest";
import { askedFilter, toHistoryFilter } from "./filter";

describe("the filter of the history of a base", () => {
  it("leaves out what cannot be", () => {
    expect(
      askedFilter({
        tabelle: "a",
        person: "",
        agent: ["b", "c"],
        von: "2026-02-30",
        bis: "morgen",
        x: "1",
      }),
    ).toEqual({ tabelle: "a" });
  });

  it("takes the whole last day", () => {
    expect(toHistoryFilter({ von: "2026-07-01", bis: "2026-07-01" })).toEqual({
      tableId: undefined,
      accountId: undefined,
      tokenId: undefined,
      from: "2026-06-30T22:00:00.000Z",
      to: "2026-07-01T22:00:00.000Z",
    });
  });
});
