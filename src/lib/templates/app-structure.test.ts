import { describe, expect, it } from "vitest";
import { appSchema, type AppDocument, type AppSource } from "@/lib/apps/format";
import type { ComparedAs } from "@/lib/bases/entry";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import type { BaseFieldType } from "@/lib/fields/value";
import { appWithoutFixed, appWithoutGaps } from "./app-structure";

const id = (n: number) =>
  `2f0c9a52-6f0e-4f0a-8f5b-${String(n).padStart(12, "0")}`;
const [TABLE, NAME, PERSON, DAY, LINK, NOTE] = [1, 2, 3, 4, 5, 6].map(id) as [
  ...[string, string, string, string, string, string],
];
const [VIEW, RULE, ENTRY, OTHER, SOMEBODY, GRANT, FILE] = [
  10, 11, 12, 13, 14, 15, 16,
].map(id) as [string, string, string, string, string, string, string];
const TYPES: [string, BaseFieldType][] = [
  [NAME, "text"],
  [PERSON, "person"],
  [DAY, "date"],
  [LINK, "link"],
  [NOTE, "text"],
];
const FIELDS = new Map(
  TYPES.map(([id, type]): [string, ComparedAs] => [
    id,
    { type, list: false, fieldId: id },
  ]),
);
const source: AppSource = {
  tables: new Map([
    [
      TABLE,
      {
        fields: TYPES.map(([id, type]) => ({ id, type })),
        ...{ optionIds: new Map(), choosable: new Map() },
        ...{ demanded: new Set<string>(), gone: new Set<string>() },
      },
    ],
  ]),
  links: new Map([[LINK, TABLE]]),
  views: new Map([
    [
      VIEW,
      {
        ...{ tableId: TABLE, name: "Alle", presentation: "table" as const },
        options: baseViewOptionsSchema.parse({}),
      },
    ],
  ]),
  rules: new Map([[RULE, TABLE]]),
  entries: new Map([[ENTRY, TABLE]]),
  ...{ grants: new Set(), pictures: new Map([[FILE, 1]]) },
};

const block = (n: number, more: object) => ({
  ...{ id: `block000000${n}`, x: 0, y: n, w: 12, h: 1, ...more },
});
const page = (n: number, name: string, more: object) => ({
  ...{ id: `seite000000${n}`, name, kind: "free", blocks: [], ...more },
});
const app = (...pages: object[]): AppDocument =>
  appSchema.parse({ version: 1, pages });
const view = (comparison: string, fieldId: string, ...values: unknown[]) => ({
  ...{ type: "view", viewId: VIEW },
  filter: { conditions: [{ fieldId, comparison, values }] },
});
const form = (presets: object[], ...fields: string[]) => ({
  ...{ type: "form", tableId: TABLE, presets },
  fields: fields.map((fieldId) => ({ fieldId })),
});
/** Both steps of saving. */
const saved = (
  document: AppDocument,
  { taken = [] as string[], gone = [] as string[], from = source } = {},
) => {
  const { app, gaps } = appWithoutFixed(
    ...([document, FIELDS, new Set([LINK]), new Set(taken)] as const),
  );
  const named = { name: "Büro", app };
  return appWithoutGaps(named, from, new Set(gone), gaps);
};
const blocksOf = (app: AppDocument | null) =>
  app!.pages.flatMap(({ blocks }) => blocks.map(({ id }) => id));

describe("an app that is saved", () => {
  it("stays as it is without anything fixed", () => {
    const whole = app(
      page(1, "Heute", {
        blocks: [
          block(1, view("eq", PERSON, "ich")),
          block(2, form([{ fieldId: DAY, computed: "today" }], NAME, LINK)),
          block(3, {
            type: "button",
            ruleId: RULE,
            entryId: ENTRY,
            label: "Los",
          }),
        ],
      }),
      page(2, "Liste", {
        ...{ kind: "list", tableId: TABLE, own: [LINK, PERSON] },
        blocks: [block(4, { type: "linked", fieldId: LINK })],
      }),
    );
    expect(saved(whole)).toEqual({ app: whole, omitted: [] });
  });

  it("names no person, no day and no entry that stays behind", () => {
    const { app: left, omitted } = saved(
      app(
        page(1, "Heute", {
          blocks: [
            block(1, view("eq", PERSON, SOMEBODY)),
            block(2, view("gte", DAY, "2031-07-19")),
            block(3, view("eq", LINK, ENTRY)),
            block(4, form([{ fieldId: DAY, value: "2031-07-19" }], NAME)),
            block(5, view("eq", PERSON, "ich", SOMEBODY)),
            block(6, view("ne", PERSON, "ich", SOMEBODY)),
          ],
        }),
      ),
    );
    expect(blocksOf(left)).toEqual(["block0000005"]);
    expect(JSON.stringify(left)).not.toMatch(
      new RegExp(`${SOMEBODY}|2031|${ENTRY}`),
    );
    expect(omitted.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
      "app_block Büro: Heute: view",
      "app_block Büro: Heute: view",
      "app_block Büro: Heute: view",
      "app_block Büro: Heute: form",
      "app_block Büro: Heute: view",
    ]);
    const withEntry = app(
      page(1, "Heute", { blocks: [block(3, view("eq", LINK, ENTRY))] }),
    );
    expect(saved(withEntry, { taken: [ENTRY] }).omitted).toEqual([]);
  });

  it("hides from everybody what only some of those with access saw", () => {
    const { app: left } = saved(
      app(
        page(1, "Heute", {
          visibleTo: [GRANT],
          blocks: [block(1, { type: "text", text: "x", visibleTo: [GRANT] })],
        }),
        page(2, "Alle", {}),
      ),
    );
    expect(left!.pages[0]).toMatchObject({
      ...{ visibleTo: [], blocks: [{ visibleTo: [] }] },
    });
    expect(left!.pages[1]).not.toHaveProperty("visibleTo");
  });
});

describe("an app without something that it needs", () => {
  it("loses the blocks and pages that need it, as a published one does", () => {
    const { app: left, omitted } = saved(
      app(
        page(1, "Heute", {
          blocks: [
            block(1, { type: "view", viewId: OTHER }),
            block(2, {
              type: "button",
              ruleId: OTHER,
              entryId: ENTRY,
              label: "A",
            }),
            block(3, {
              type: "button",
              ruleId: RULE,
              entryId: OTHER,
              label: "B",
            }),
            block(4, form([], NAME, LINK)),
            block(5, form([], LINK)),
            block(6, {
              ...{ type: "view", viewId: VIEW, editable: [NAME, LINK] },
            }),
          ],
        }),
        page(2, "Eigene", {
          ...{ kind: "list", tableId: TABLE, own: [LINK, PERSON] },
        }),
        page(3, "Liste", {
          ...{ kind: "list", tableId: TABLE, subtitleFieldId: LINK },
          blocks: [
            block(7, { type: "field", fieldId: LINK, editable: true }),
            block(8, { type: "field", fieldId: NOTE, editable: true }),
          ],
        }),
      ),
      { gone: [LINK] },
    );
    expect(blocksOf(left)).toEqual([
      ...["block0000004", "block0000006", "block0000008"],
    ]);
    expect(JSON.stringify(left)).not.toContain(LINK);
    expect(omitted.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
      "app_block Büro: Heute: view",
      "app_block Büro: Heute: button",
      "app_block Büro: Heute: button",
      "app_block Büro: Heute: form",
      "app_page Büro: Eigene",
      "app_block Büro: Liste: field",
    ]);
    expect(appSchema.safeParse(left).success).toBe(true);
  });

  it("is gone with its last page, but an empty one stays", () => {
    const own = { kind: "list", tableId: TABLE, own: [PERSON] };
    expect(saved(app(page(1, "Eigene", own)), { gone: [PERSON] })).toEqual({
      ...{ app: null, omitted: [{ kind: "app", name: "Büro" }] },
    });
    expect(saved(app())).toEqual({ app: app(), omitted: [] });
  });

  it("shows its color in the place of a picture that is gone", () => {
    const background = { kind: "file" as const, fileId: FILE };
    const signIn = { layout: "left" as const, background, showsSymbol: true };
    const document: AppDocument = { ...app(), signIn };
    expect(saved(document).app).toEqual(document);
    const from = { ...source, pictures: new Map<string, number>() };
    expect(saved(document, { from }).app!.signIn).toEqual({
      ...{ ...signIn, background: { kind: "color" } },
    });
  });
});
