import { describe, expect, it } from "vitest";
import {
  fillPage,
  MAX_BLOCKS,
  MAX_PAGES,
  type AppBlock,
  type AppPage,
} from "@/lib/apps/format";
import { MAKER, NAME, ORDERS, PRICE } from "../apps/test-app";
import { addBlock } from "./document";
import {
  addPage,
  changeTable,
  movePage,
  ownFields,
  ownPaths,
  refillPage,
  removePage,
  switchView,
  tableLosses,
} from "./pages";
import {
  documentOf,
  frame,
  free,
  LOW,
  note,
  options,
  TODAY,
  WINE,
  WINES,
} from "./test-draft";

const [wines] = options.tables;
const list: AppPage = {
  ...{ id: WINE, name: "Weine", kind: "list", tableId: WINES },
  ...{ subtitleFieldId: MAKER, own: [PRICE] },
  blocks: [
    { ...frame("name", 0, 0, 4, 2), type: "field", fieldId: NAME },
    { ...frame("linked", 0, 2, 4, 2), type: "linked", fieldId: ORDERS },
    note("note", 4),
  ],
};

it("keeps the id of a new block, also when the place is a whole block", () => {
  const block = note("fresh", 0);
  const next = addBlock(documentOf(free()), TODAY, block, note("chip", 3));
  expect(next.pages[0]!.blocks).toEqual([{ ...block, y: 3 }]);
});

it("adds, orders and removes pages, and no more than there may be", () => {
  const { page } = fillPage("details", "Weine", wines!);
  const one = addPage(documentOf(free()), page);
  const [first, second] = one.pages;
  expect(second).toMatchObject({ kind: "list", tableId: WINES });
  expect(movePage(one, second!.id, 0).pages).toEqual([second, first]);
  expect(movePage(one, first!.id, -1)).toBe(one);
  expect(removePage(one, first!.id).pages).toEqual([second]);
  const full = documentOf(...Array.from({ length: MAX_PAGES }, () => free()));
  expect(addPage(full, free())).toBe(full);
});

it("fills a page with fields of its new table above what stays", () => {
  const other = { ...wines!, id: LOW };
  const page = refillPage(list, other)!;
  expect(page).toMatchObject({
    ...{ id: WINE, name: "Weine", tableId: LOW, subtitleFieldId: MAKER },
  });
  expect(page).not.toHaveProperty("own");
  const [last, ...filled] = page.blocks.toReversed();
  expect(filled.length).toBeGreaterThan(2);
  const end = Math.max(...filled.map(({ y, h }) => y + h));
  expect(last).toEqual({ ...list.blocks[2], y: end });
  const full = Array.from({ length: MAX_BLOCKS }, (_, y) => note(`n${y}`, y));
  expect(refillPage({ ...list, blocks: full }, other)).toBeNull();
});

it("drops what is bound to the former table of a page", () => {
  const losses = tableLosses(list);
  expect(losses.blocks).toHaveLength(2);
  expect(losses).toMatchObject({ own: true, subtitle: true });
  const next = changeTable(list, "other");
  expect(next.blocks).toEqual([note("note", 4)]);
  expect(next).not.toHaveProperty("own");
  expect(next).not.toHaveProperty("subtitleFieldId");
  expect(changeTable(list, WINES)).toBe(list);
});

describe("another view", () => {
  const block: Extract<AppBlock, { type: "view" }> = {
    ...{ ...frame("view", 0, 0, 12, 6), type: "view", viewId: LOW },
    filter: {
      match: "all",
      conditions: [{ fieldId: PRICE, comparison: "gt", values: [1] }],
    },
    own: [PRICE],
    editable: [NAME, PRICE],
  };
  const view = wines!.views[0]!;

  it("of the same table keeps what it shows", () => {
    const next = switchView(block, view, wines!, options.tables);
    expect(next.block).toMatchObject({ own: [PRICE], editable: [NAME] });
    expect(next.block.filter).toEqual(block.filter);
    expect(next.dropped).toEqual(["„In der App bearbeitbar“ für Preis"]);
  });

  it("of another table drops what does not hold there, and says so", () => {
    const other = { ...wines!, id: "other", fields: [] };
    const next = switchView(block, view, other, [wines!, other]);
    expect(next.block).toEqual({
      ...frame("view", 0, 0, 12, 6),
      ...{ type: "view", viewId: LOW },
    });
    expect(next.dropped).toEqual([
      "der Filter",
      "„Nur eigene Einträge“",
      "„In der App bearbeitbar“ für Name, Preis",
    ]);
  });
});

it("knows the fields on the way to the own entries, and names the ways", () => {
  expect([...ownFields(documentOf(list))]).toEqual([PRICE]);
  const table = {
    ...wines!,
    fields: [
      { ...wines!.fields[0]!, id: "who", name: "Kunde", type: "person" },
      {
        ...wines!.fields[3]!,
        link: { tableId: "t2", sameBase: true },
      },
    ],
  } as NonNullable<typeof wines>;
  const linked = {
    ...{ ...wines!, id: "t2" },
    fields: [
      { ...wines!.fields[0]!, id: "contact", name: "Kontakt", type: "person" },
    ],
  } as NonNullable<typeof wines>;
  expect(ownPaths(table, [table, linked])).toEqual([
    {
      path: ["who"],
      label: "Nur eigene: „Kunde“ ist die angemeldete Person",
    },
    {
      path: [ORDERS, "contact"],
      label:
        "Nur eigene: über „Bestellungen“, dort ist „Kontakt“ die angemeldete Person",
    },
  ]);
});
