import { describe, expect, it } from "vitest";
import { EMPTY_STATE, readLogState } from "@/app/_ui/log/address";
import { auditFilter, LOG_FILTERS } from "./query";

const ID = "00000000-0000-4000-8000-000000000001";
const NOW = "2027-03-31T22:45:00Z";

describe("auditFilter", () => {
  it("tells accounts from agents and ignores what is no value", () => {
    const state = readLogState(
      {
        person: [ID, `agent:${ID}`, "agent:x", "x"],
        art: ["deleted", "nonsense"],
        ort: [ID, "1"],
        kanal: ["api", "fax"],
        suche: "a\0b",
      },
      LOG_FILTERS,
    );
    expect(auditFilter(state, NOW, "Europe/Berlin")).toMatchObject({
      search: "ab",
      actions: ["deleted"],
      accountIds: [ID],
      tokenIds: [ID],
      placeIds: [ID],
      channels: ["api"],
    });
  });

  it("takes the days of the time zone, the last one included", () => {
    const days = (from: string, to: string) =>
      auditFilter({ ...EMPTY_STATE, from, to }, NOW, "Europe/Berlin");
    expect(days("2027-03-28", "2027-03-28")).toMatchObject({
      // The night of the change to summer time.
      from: "2027-03-27T23:00:00.000Z",
      to: "2027-03-28T22:00:00.000Z",
    });
    expect(
      auditFilter({ ...EMPTY_STATE, period: "heute" }, NOW, "Europe/Berlin"),
    ).toMatchObject({ from: "2027-03-31T22:00:00.000Z" });
    // Out of what the database knows.
    expect(days("0001-01-01", "0001-01-01").from).toBeUndefined();
  });
});
