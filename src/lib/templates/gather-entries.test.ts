import { describe, expect, it } from "vitest";
import type { BaseFieldType } from "@/lib/fields/value";
import { takenFields } from "./gather-entries";
import type { PartBaseField } from "./parts";

const field = (
  id: string,
  type: BaseFieldType,
  link?: { multiple: boolean; otherId: string | null },
): PartBaseField => ({
  ...{ id, name: id, description: "", type, required: false },
  defaultValue: null,
  ...(link && { link: { kind: "entry", tableId: "t", ...link } }),
});
const link = (id: string, multiple: boolean, otherId: string | null = null) =>
  field(id, "link", { multiple, otherId });
const taken = (fields: PartBaseField[], ...gone: string[]) => [
  ...takenFields([{ id: "t", fields }], new Set(gone)),
];

describe("takenFields", () => {
  it("leaves out people, days, what is calculated and what came as a text", () => {
    expect(
      taken(
        [
          ...[field("name", "text"), field("who", "person")],
          ...[field("day", "date"), field("made", "created_at")],
          ...[field("sum", "lookup"), field("twice", "formula")],
          ...[field("press", "button"), field("lost", "text")],
          ...[field("kind", "multi_select"), field("plan", "file")],
        ],
        "lost",
      ),
    ).toEqual(["name", "kind", "plan"]);
  });

  it("takes a link from one of its ends, the one with several if there is one", () => {
    expect(taken([link("a", true, "b"), link("b", false, "a")])).toEqual(["a"]);
    expect(taken([link("a", false, "b"), link("b", true, "a")])).toEqual(["b"]);
    expect(taken([link("a", true, "b"), link("b", true, "a")])).toEqual(["a"]);
    expect(taken([link("a", false, "b"), link("b", false, "a")])).toEqual([
      "a",
    ]);
    expect(taken([link("a", false)])).toEqual(["a"]);
  });
});
