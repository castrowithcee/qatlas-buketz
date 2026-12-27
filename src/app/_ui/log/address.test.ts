import { describe, expect, it } from "vitest";
import { EMPTY_STATE, logDays, logQuery, readLogState } from "./address";

const FILTERS = { kind: (value: string) => value !== "bad" };

describe("the address of a log", () => {
  it("keeps what is looked for", () => {
    const state = {
      text: "netz",
      filters: { kind: ["a", "b"] },
      period: "7",
      from: null,
      to: null,
    };
    expect(logQuery(state)).toBe("?suche=netz&kind=a&kind=b&zeit=7");
    expect(
      readLogState(
        { suche: "netz", kind: ["a", "b", "a"], zeit: "7" },
        FILTERS,
      ),
    ).toEqual(state);
    expect(logQuery(EMPTY_STATE)).toBe("");
  });

  it("ignores what cannot be", () => {
    for (const params of [
      { von: "2027-02-29", bis: "morgen", zeit: "8", kind: "bad" },
      { von: "0000-01-01", bis: "2027-13-01", other: "a", suche: "  " },
    ]) {
      expect(readLogState(params, FILTERS)).toEqual(EMPTY_STATE);
    }
    // Days that are set win over a period.
    expect(
      readLogState({ zeit: "7", von: "2027-01-01" }, FILTERS),
    ).toMatchObject({ period: "", from: "2027-01-01" });
  });

  it("counts days in the time zone of who looks", () => {
    // Already the next day in Berlin, still the day before in New York.
    const now = "2027-03-31T22:30:00Z";
    const days = (period: string, zone: string) =>
      logDays({ ...EMPTY_STATE, period }, now, zone);
    expect(days("heute", "Europe/Berlin")).toEqual({
      from: "2027-04-01",
      to: "2027-04-01",
    });
    expect(days("heute", "America/New_York")).toEqual({
      from: "2027-03-31",
      to: "2027-03-31",
    });
    expect(days("7", "Europe/Berlin")).toEqual({
      from: "2027-03-26",
      to: "2027-04-01",
    });
    expect(days("30", "UTC")).toEqual({
      from: "2027-03-02",
      to: "2027-03-31",
    });
    expect(days("", "UTC")).toEqual({ from: null, to: null });
  });
});
