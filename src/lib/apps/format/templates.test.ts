import { expect, it } from "vitest";
import { resolveBaseViewOptions } from "@/lib/bases/view-options";
import type { BaseFieldType } from "@/lib/fields/value";
import { isSymbolName } from "@/lib/symbols/library";
import {
  APP_TEMPLATES,
  appSchema,
  fillPage,
  findGaps,
  isChangeable,
  lacksOf,
  withViews,
  type AppPage,
  type FilledPage,
  type TemplateTable,
} from ".";

const uuid = (n: number) =>
  `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const table = (...fields: [string, BaseFieldType][]): TemplateTable => ({
  id: uuid(999),
  fields: fields.map(([name, type], n) => ({
    ...{ id: uuid(n), name, type },
    asked: isChangeable({ type }) || type === "link",
    demanded: name === "Pflicht",
  })),
});
const WINES = table(
  ["Name", "text"],
  ["Angelegt", "created_at"],
  ["Notiz", "long_text"],
  ["Weingut", "text"],
  ["Bestellungen", "link"],
  ["Nachzählen", "button"],
  ["Bestand", "number"],
  ["Zuständig", "person"],
  ["Rebsorte", "single_select"],
  ["Etikett", "file"],
);
const LARGE = table(
  ...Array.from({ length: 60 }, (_, n): [string, BaseFieldType] => [
    `Feld ${n} ${"lang ".repeat(30)}`,
    (["text", "number", "single_select", "link", "file", "long_text"] as const)[
      n % 6
    ]!,
  ]),
);

/** Everything the page is bound to is there and fits, and it can be stored. */
function check({ page, views }: FilledPage, of: TemplateTable) {
  expect(appSchema.safeParse({ version: 1, pages: [page] }).error).toBe(
    undefined,
  );
  const source = { fields: of.fields, optionIds: new Map(), gone: new Set("") };
  expect(
    findGaps(
      { version: 1, pages: [page] },
      {
        tables: new Map([
          [of.id, { ...source, choosable: new Map(), demanded: new Set() }],
        ]),
        links: new Map(
          of.fields.flatMap(({ id, type }) =>
            type === "link" ? [[id, of.id]] : [],
          ),
        ),
        rules: new Map(),
        pictures: new Map(),
        entries: new Map(),
        grants: new Set(),
        views: new Map(
          views.map(({ id, ...view }) => [id, { ...view, tableId: of.id }]),
        ),
      },
    ),
  ).toEqual([]);
  for (const { name, options, presentation } of views) {
    expect(name.length).toBeLessThanOrEqual(100);
    expect(
      resolveBaseViewOptions(options, source, presentation).ignored,
    ).toEqual([]);
  }
}
const shown = (page: AppPage, { fields }: TemplateTable) =>
  page.blocks.map((block) => [
    "fieldId" in block && fields.find(({ id }) => id === block.fieldId)?.name,
    ...[block.x, block.y, block.w, block.h],
  ]);

it("begins the details with the image and the name, and shows what says something", () => {
  const { page, views } = fillPage("details", "Weine", WINES);
  expect(views).toEqual([]);
  expect(page).toMatchObject({
    ...{ name: "Weine", kind: "list", tableId: WINES.id },
    subtitleFieldId: uuid(3),
  });
  expect(shown(page, WINES)).toEqual([
    ["Etikett", 0, 0, 4, 6],
    ["Name", 4, 0, 8, 2],
    ["Weingut", 4, 2, 4, 2],
    ["Bestand", 8, 2, 4, 2],
    ["Zuständig", 4, 4, 4, 2],
    ["Rebsorte", 8, 4, 4, 2],
    ["Notiz", 0, 6, 12, 3],
    ["Bestellungen", 0, 9, 12, 4],
  ]);
  expect(page.blocks[1]).toMatchObject({ large: true });
  expect(JSON.stringify(page)).not.toContain("editable");
});

it("makes figures of the numbers, and a board of the choice rather than the person", () => {
  const { page, views } = fillPage("dashboard", "Heute", WINES);
  expect(views.map(({ name }) => name)).toEqual([
    ...["Anzahl", "Summe Bestand", "Einträge nach Rebsorte", "Alle Einträge"],
  ]);
  expect(page.blocks.map(({ x, y, w }) => [x, y, w])).toEqual([
    ...[
      [0, 0, 4],
      [4, 0, 4],
      [0, 2, 12],
      [0, 9, 12],
    ],
  ]);
  const share = table(["Name", "text"], ["Anteil", "number"], ["Am", "date"]);
  share.fields[1]!.isPercent = true;
  const [, average, byMonth] = fillPage("dashboard", "Heute", share).views;
  expect(average).toMatchObject({
    name: "Durchschnitt Anteil",
    options: { chart: { value: { summary: "average" } } },
  });
  expect(byMonth!.options.group).toEqual({
    ...{ fieldId: uuid(2), interval: "month" },
  });

  expect(fillPage("board", "Offen", WINES).views).toMatchObject([
    {
      ...{ name: "Nach Rebsorte", presentation: "board" },
      options: { group: { fieldId: uuid(8) }, fields: [uuid(3), uuid(6)] },
    },
  ]);
  expect(fillPage("gallery", "Bilder", WINES).views).toMatchObject([
    { presentation: "gallery", options: { imageField: uuid(9) } },
  ]);
});

it("asks in a form for the first fields and for all that the table demands", () => {
  const people = table(
    ...["Name", "A", "B", "C", "D", "E", "F"].map(
      (name): [string, BaseFieldType] => [name, "text"],
    ),
    ["Pflicht", "date"],
    ["Bild", "file"],
  );
  expect(fillPage("form", "Anmeldung", people).page.blocks).toMatchObject([
    {
      ...{ type: "form", tableId: people.id, title: "Neuer Eintrag" },
      fields: [0, 1, 2, 3, 4, 5, 7].map((n) => ({ fieldId: uuid(n) })),
    },
  ]);
});

it("says what a table lacks, not counting the field that names the entries", () => {
  expect(lacksOf(WINES.fields)).toEqual({});
  const nameless: { type: BaseFieldType }[] = [{ type: "single_select" }];
  expect(lacksOf(nameless)).toEqual({ gallery: "image", board: "lanes" });
});

it("fills every template so that it can be stored, whatever the table has", () => {
  for (const of of [WINES, LARGE, table(["Name", "text"])]) {
    const lacks = lacksOf(of.fields);
    for (const template of APP_TEMPLATES) {
      if (lacks[template]) continue;
      const filled = fillPage(template, "Seite", of);
      check(filled, of);
      expect(filled.page.blocks.length).toBeLessThanOrEqual(11);
      expect(isSymbolName(filled.page.symbol!)).toBe(true);
    }
  }
});

it("names the views by the ids that the base has for them", () => {
  const { page, views } = fillPage("board", "Offen", WINES);
  const known = new Map([[views[0]!.id, uuid(77)]]);
  expect(withViews(page, known).blocks).toMatchObject([{ viewId: uuid(77) }]);
});
