import type { AppEditor, AppEditorDraft, OpenAppBlock } from "@/lib/apps";
import type { AppDocument, AppPage } from "@/lib/apps/format";
import { MAKER, NAME, ORDERS, PRICE } from "../apps/test-app";

/** For tests alone: the store of wine as its editor opens it. */

export const ME = "10000000-0000-4000-8000-000000000001";
export const MIA = "10000000-0000-4000-8000-000000000002";
export const WINES = "20000000-0000-4000-8000-000000000001";
export const LOW = "30000000-0000-4000-8000-000000000001";
export const COUNT = "30000000-0000-4000-8000-000000000002";
export const TODAY = "tttttttttttt";
export const WINE = "wwwwwwwwwwww";

export const frame = (id: string, x: number, y: number, w: number, h: number) =>
  ({ id: id.padEnd(12, "0"), x, y, w, h }) as const;
export const free = (...blocks: AppPage["blocks"]): AppPage => ({
  ...{ id: TODAY, name: "Heute", kind: "free", blocks },
});
export const documentOf = (...pages: AppPage[]): AppDocument => ({
  ...{ version: 1, pages },
});
export const note = (id: string, y: number, text = id) =>
  ({ ...frame(id, 0, y, 12, 1), type: "text", text }) as const;

/** As the server tells it: every block that shows something, but for those with a gap. */
export function draftOf(
  document: AppDocument,
  version = 1,
  more: Partial<AppEditorDraft> = {},
): AppEditorDraft {
  const gaps = more.gaps ?? [];
  const isGap = (id: string) => gaps.some(({ blockId }) => blockId === id);
  return {
    ...{ version, timeZone: "Europe/Berlin", document, gaps },
    changedBy: {
      ...{ type: "account", tokenName: null },
      account: { id: MIA, name: "Mia Vogt" },
    },
    pages: document.pages.map(({ id, name, kind, blocks }) => ({
      ...{ id, name, kind },
      blocks: blocks.flatMap((block): OpenAppBlock[] => {
        if (isGap(block.id)) return [];
        const { id, x, y, w, h } = block;
        const place = { id, x, y, w, h };
        if (block.type === "text") return [block];
        if (block.type === "field" || block.type === "linked") {
          return [{ ...place, type: block.type, fieldId: block.fieldId }];
        }
        if (block.type === "button") {
          return [{ ...place, type: "button", label: block.label }];
        }
        if (block.type === "form") {
          const fields = block.fields.map(({ fieldId }) => ({
            ...{ fieldId, name: "Weingut", type: "text" as const },
          }));
          return [{ ...place, type: "form", title: block.title, fields }];
        }
        return [
          {
            ...place,
            type: "view" as const,
            name: "Knappe Weine",
            presentation: "table" as const,
            options: { fields: [NAME], sort: [], widths: {}, summaries: {} },
          },
        ];
      }),
    })),
    places: [],
    fields: {
      [NAME]: { name: "Name", type: "text" },
      [MAKER]: { name: "Weingut", type: "text" },
    },
    ...more,
  };
}

const field = (
  id: string,
  name: string,
  type: AppEditor["options"]["tables"][number]["fields"][number]["type"],
) => ({
  ...{ id, name, type, editable: type !== "link", link: null },
  ...{ asked: type !== "link", preset: type !== "person", demanded: false },
  ...{ lookup: null, result: null, reads: null, options: [] },
});
export const options: AppEditor["options"] = {
  baseId: "40000000-0000-4000-8000-000000000001",
  tables: [
    {
      id: WINES,
      name: "Weine",
      fields: [
        field(NAME, "Name", "text"),
        field(MAKER, "Weingut", "text"),
        field(PRICE, "Preis", "number"),
        field(ORDERS, "Bestellungen", "link"),
      ],
      views: [
        {
          ...{ id: LOW, name: "Knappe Weine" },
          ...{ presentation: "table", isNumber: false, shows: [NAME, MAKER] },
        },
        {
          ...{ id: COUNT, name: "Wert im Lager" },
          ...{ presentation: "chart", isNumber: true, shows: [] },
        },
      ],
    },
  ],
  rules: [],
  entries: [],
  people: [{ id: ME, name: "Jana", member: true }],
  grants: [],
};
export const editorOf = (
  draft: AppEditorDraft,
  more: Partial<AppEditor> = {},
): AppEditor => ({
  draft,
  options,
  app: {
    name: "Lager",
    icon: null,
    color: null,
    isPublished: true,
    publication: "unchanged",
    signIn: "shown",
  },
  isArchived: false,
  ...more,
});
