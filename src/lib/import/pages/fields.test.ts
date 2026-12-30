import { describe, expect, it } from "vitest";
import type { SelectableField } from "@/lib/fields/page-values";
import {
  differingFields,
  mapFields,
  wantedFields,
  type SourceField,
} from "./fields";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const field = (
  n: number,
  name: string,
  type: SelectableField["type"],
  options: SelectableField["options"] = [],
): SelectableField => ({ id: id(n), name, type, options });
const options = [
  { id: id(8), name: "Hoch" },
  { id: id(9), name: "Tief" },
];
const FIELDS = [
  field(1, "Gültig ab", "date"),
  field(2, "Stufe", "single_select", options),
  field(3, "Orte", "multi_select", options),
  field(4, "Freigegeben von", "person"),
  field(5, "Doppelt", "text"),
  field(6, "doppelt", "text"),
  field(7, "Stufe", "text"),
];
const source = (
  name: string,
  type: string,
  value: SourceField["value"],
): SourceField => ({ name, type, value });

describe("the values of an archive of pages", () => {
  it("go to the field of the same name and type, options by their name", () => {
    const { values, dropped } = mapFields(
      [
        source(" gültig  AB ", "date", "2026-03-17"),
        source("Stufe", "single_select", "hoch"),
        source("Orte", "multi_select", ["Tief", "Hoch", "Tief"]),
        source("Doppelt", "text", "x"),
        source("Stufe", "text", "y"),
      ],
      FIELDS,
    );
    expect(values).toEqual({
      [id(1)]: "2026-03-17",
      [id(2)]: id(8),
      [id(3)]: [id(9), id(8)],
      [id(5)]: "x",
      [id(7)]: "y",
    });
    expect(dropped).toEqual([]);
  });

  it("are left out and named without a counterpart", () => {
    const { values, dropped } = mapFields(
      [
        source("Gültig ab", "text", "2026-03-17"),
        source("DOPPELT", "text", "mehrdeutig"),
        source("Neu", "later", 1),
        source("Stufe", "single_select", "Mittel"),
        source("Orte", "multi_select", ["Hoch", "Fern", "Nah"]),
        source("Freigegeben von", "person", null),
        source("Gültig ab", "date", "morgen"),
        source("Gültig ab", "date", "2026-03-17"),
      ],
      FIELDS,
    );
    expect(values).toEqual({ [id(3)]: [id(8)] });
    expect(dropped).toEqual([
      { name: "Gültig ab", reason: "no_field", options: [] },
      { name: "DOPPELT", reason: "no_field", options: [] },
      { name: "Neu", reason: "no_field", options: [] },
      { name: "Stufe", reason: "no_option", options: ["Mittel"] },
      { name: "Orte", reason: "no_option", options: ["Fern", "Nah"] },
      { name: "Freigegeben von", reason: "person", options: [] },
      { name: "Gültig ab", reason: "invalid", options: [] },
      { name: "Gültig ab", reason: "no_field", options: [] },
    ]);
  });

  it("empty what the source does not name, and keep what it cannot tell", () => {
    const mapped = mapFields(
      [
        source("Gültig ab", "date", "2026-03-17"),
        source("Stufe", "single_select", "Mittel"),
        source("Freigegeben von", "person", null),
      ],
      FIELDS,
    );
    const now = {
      [id(1)]: "2025-01-01",
      [id(2)]: id(8),
      [id(4)]: "account",
      [id(5)]: "weg",
      "of a project it has left": "bleibt",
    };
    const wanted = wantedFields(mapped, now, FIELDS);
    expect(wanted).toEqual({ [id(1)]: "2026-03-17", [id(5)]: null });
    expect(differingFields(wanted, now)).toEqual([id(1), id(5)]);
    expect(differingFields(wanted, { [id(1)]: "2026-03-17" })).toEqual([]);
  });
});
