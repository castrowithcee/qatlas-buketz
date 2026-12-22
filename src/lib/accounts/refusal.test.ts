import { expect, it } from "vitest";
import { describeLastHolder } from "./refusal";

it("names every reason with its next step", () => {
  const texts = describeLastHolder({
    instanceAdmin: true,
    workspaces: [{ id: "1", name: "Nord" }],
    places: [
      { id: "1", name: "Nord", places: 1 },
      { id: "2", name: "Süd", places: 3 },
    ],
  });
  expect(texts).toHaveLength(4);
  expect(texts[0]).toContain("letzte aktive Instanz-Admin");
  expect(texts[1]).toContain("„Nord“ verwaltet sonst kein aktives Konto");
  expect(texts[2]).toContain("von einem Projekt oder Teamspace.");
  expect(texts[3]).toContain("„Süd“ ist das Konto der letzte");
  expect(texts[3]).toContain("von 3 Projekten oder Teamspaces.");
});

it("says nothing without a reason", () => {
  expect(
    describeLastHolder({ instanceAdmin: false, workspaces: [], places: [] }),
  ).toEqual([]);
});
