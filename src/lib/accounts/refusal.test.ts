import { expect, it } from "vitest";
import { describeLastHolder } from "./refusal";

it("names every reason with its next step", () => {
  const texts = describeLastHolder({
    instanceAdmin: true,
    workspaces: [
      { id: "1", name: "Nord", lastOwner: false },
      { id: "2", name: "Süd", lastOwner: true },
    ],
    places: [
      { id: "1", name: "Nord", places: 1 },
      { id: "2", name: "Süd", places: 3 },
    ],
  });
  expect(texts).toHaveLength(5);
  expect(texts[0]).toContain("letzte aktive Instanz-Admin");
  expect(texts[1]).toContain("„Nord“ verwaltet sonst kein aktives Konto");
  expect(texts[2]).toContain("„Süd“ ist das Konto der letzte aktive Owner");
  expect(texts[3]).toContain(
    "von einem Projekt, einem Teamspace oder einer Base.",
  );
  expect(texts[4]).toContain("„Süd“ ist das Konto der letzte");
  expect(texts[4]).toContain("von 3 Projekten, Teamspaces oder Bases.");
});

it("says nothing without a reason", () => {
  expect(
    describeLastHolder({ instanceAdmin: false, workspaces: [], places: [] }),
  ).toEqual([]);
});
