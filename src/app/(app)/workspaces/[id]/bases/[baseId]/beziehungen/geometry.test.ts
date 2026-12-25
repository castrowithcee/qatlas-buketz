import { describe, expect, it } from "vitest";
import type { DiagramTable } from "@/lib/bases/diagram";
import {
  CARD_WIDTH,
  cardHeight,
  edgePath,
  endLabel,
  HEAD,
  nodeName,
  placeCards,
  relationKind,
  ROW,
  shownFields,
  startLabel,
  TOGGLE,
} from "./geometry";

const table = (id: string, fields: number, links: number[] = []) =>
  ({
    id,
    baseId: "b",
    baseName: null,
    name: id,
    fields: Array.from({ length: fields }, (_, n) => ({
      id: `${id}${n}`,
      name: `F${n}`,
      type: links.includes(n) ? "link" : "text",
    })),
  }) satisfies DiagramTable;

function overlaps(
  cards: { node: string; height: number }[],
  places: Map<string, { x: number; y: number }>,
) {
  return cards.some((a, i) =>
    cards.slice(i + 1).some((b) => {
      const p = places.get(a.node)!;
      const q = places.get(b.node)!;
      return (
        Math.abs(p.x - q.x) < CARD_WIDTH &&
        p.y < q.y + b.height &&
        q.y < p.y + a.height
      );
    }),
  );
}

describe("placing cards", () => {
  const cards = Array.from({ length: 30 }, (_, n) => ({
    node: `t${n}`,
    height: 100 + (n % 5) * 120,
  }));

  it("never lets a card without a place cover another", () => {
    expect(overlaps(cards, placeCards(cards, []))).toBe(false);
  });

  it("keeps stored places and goes around them", () => {
    const stored = [{ node: "t29", x: 0, y: 16 }];
    const places = placeCards(cards, stored);
    expect(places.get("t29")).toEqual({ x: 0, y: 16 });
    expect(overlaps(cards, places)).toBe(false);
  });
});

describe("a card", () => {
  it("folds the fields without a line only when it is large", () => {
    const small = table("s", 12, [3]);
    expect(shownFields(small, false).fields).toHaveLength(12);
    expect(cardHeight(small, false)).toBe(HEAD + 12 * ROW);
    const large = table("l", 20, [3, 7]);
    expect(shownFields(large, false).fields.map(({ id }) => id)).toEqual([
      "l0",
      "l3",
      "l7",
    ]);
    expect(cardHeight(large, false)).toBe(HEAD + 3 * ROW + TOGGLE);
    expect(shownFields(large, true).fields).toHaveLength(20);
    expect(cardHeight(null, false)).toBe(HEAD);
  });
});

describe("a line", () => {
  it("leaves towards the other card, to the right where they overlap", () => {
    const at = (x: number) => ({ x, y: 0 });
    expect(edgePath(at(0), 10, at(300), 20).to.x).toBe(300 - 13);
    expect(edgePath(at(300), 10, at(0), 20).from.x).toBe(300 - 13);
    const self = edgePath(at(0), 10, at(0), 40);
    expect([self.from.x, self.to.x]).toEqual([
      CARD_WIDTH + 13,
      CARD_WIDTH + 13,
    ]);
  });

  it("says how many stand at each end", () => {
    const relation = {
      tableId: "a",
      fieldId: "f",
      to: "b",
      toFieldId: null,
      many: false,
      shared: true,
    };
    expect([startLabel(relation), endLabel(relation)]).toEqual(["n", "1"]);
    expect(relationKind(relation)).toBe("viele zu einem");
    expect(relationKind({ ...relation, many: true })).toBe("viele zu vielen");
    expect(relationKind({ ...relation, many: true, shared: false })).toBe(
      "einer zu vielen",
    );
  });

  it("names its ends, a table of another base with that base", () => {
    const other = { ...table("o", 1), baseName: "Lager" };
    expect(nodeName("o", [other])).toBe("Lager / o");
    expect(nodeName("hidden", [other])).toBe("Keine Berechtigung");
    expect(nodeName("task", [])).toBe("Aufgaben");
  });
});
