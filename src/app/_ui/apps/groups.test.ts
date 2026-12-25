import { describe, expect, it } from "vitest";
import { sectionsOf } from "./groups";
import { FILLED, fields, ORDERS, wine } from "./test-app";

const shown = (sections: ReturnType<typeof sectionsOf>) =>
  sections.map(({ title, count, entries }) => [title, count, entries.length]);

describe("the groups of a view", () => {
  it("are periods of a date, with the numbers that the server tells", () => {
    const entries = [
      wine(1, { [FILLED]: "2026-07-31" }),
      wine(2, { [FILLED]: "2026-08-01" }),
      wine(3, { [FILLED]: "2026-08-14" }),
      wine(4),
    ];
    const group = { fieldId: FILLED, interval: "month" as const };
    expect(
      shown(
        sectionsOf(entries, group, fields, {
          count: 13,
          summary: {},
          groups: [
            { value: "2026-07", count: 1, summary: {} },
            { value: "2026-08", count: 12, summary: {} },
          ],
          moreGroups: false,
        }),
      ),
    ).toEqual([
      ["Juli 2026", 1, 1],
      ["August 2026", 12, 2],
      ["Ohne Wert", null, 1],
    ]);
  });

  it("have no number where an entry is in several of them", () => {
    const entries = [
      wine(1, { [ORDERS]: ["Hotel", "Bar"] }),
      wine(2, { [ORDERS]: ["Hotel"] }),
    ];
    expect(
      shown(
        sectionsOf(entries, { fieldId: ORDERS }, fields, {
          count: 2,
          summary: {},
          groups: [{ value: { name: "Hotel" }, count: 2, summary: {} }],
          moreGroups: false,
        }),
      ),
    ).toEqual([
      ["Hotel, Bar", null, 1],
      ["Hotel", null, 1],
    ]);
  });

  it("are one without a title where the view has none", () => {
    expect(shown(sectionsOf([wine(1)], undefined, fields, null))).toEqual([
      [undefined, null, 1],
    ]);
  });
});
