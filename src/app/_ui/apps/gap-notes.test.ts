import { describe, expect, it } from "vitest";
import type { AppDocument, AppGap } from "@/lib/apps/format";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import { gapNotes } from "./gap-notes";

const [view, missing, field] = [1, 2, 3].map(
  (n) => `00000000-0000-4000-8000-00000000000${n}`,
) as [string, string, string];
const frame = (id: string, y: number) => ({ id, x: 0, y, w: 6, h: 1 });
const app: AppDocument = {
  version: 1,
  pages: [
    {
      id: "pageaaaaaaaa",
      name: "Heute",
      kind: "free",
      blocks: [
        { ...frame("blockunten00", 5), type: "view", viewId: missing },
        { ...frame("blockoben000", 0), type: "view", viewId: view },
      ],
    },
    {
      id: "pagebbbbbbbb",
      name: "Weine",
      kind: "list",
      tableId: missing,
      blocks: [{ ...frame("blockfeld000", 0), type: "field", fieldId: field }],
    },
  ],
};
const gap = (
  pageId: string,
  blockId: string | null,
  part: AppGap["part"],
  reason: AppGap["reason"] = "missing",
): AppGap => ({ pageId, blockId, part, id: field, reason });

describe("gapNotes", () => {
  it("tells page, block and reason in the order they are read, each once", () => {
    const notes = gapNotes({
      app,
      views: {
        [view]: {
          tableId: missing,
          name: "Knapp",
          presentation: "table",
          options: baseViewOptionsSchema.parse({}),
        },
      },
      gaps: [
        gap("pagebbbbbbbb", "blockfeld000", "field", "unfit"),
        gap("pagebbbbbbbb", null, "table"),
        gap("pageaaaaaaaa", "blockunten00", "view"),
        gap("pageaaaaaaaa", "blockoben000", "filter"),
        gap("pageaaaaaaaa", "blockoben000", "filter"),
      ],
    });
    expect(notes).toEqual([
      {
        page: "Heute",
        block: "Baustein 1, Ansicht „Knapp“",
        reason:
          "Ein Feld oder Wert, nach dem gefiltert wird, gibt es nicht mehr. Ohne ihn wird nichts gezeigt.",
      },
      {
        page: "Heute",
        block: "Baustein 2, Ansicht",
        reason: "Die Ansicht gibt es nicht mehr.",
      },
      {
        page: "Weine",
        block: null,
        reason: "Die Tabelle gibt es nicht mehr.",
      },
      {
        page: "Weine",
        block: "Baustein 1, Feld",
        reason: "Der Typ eines Felds passt hier nicht mehr.",
      },
    ]);
    expect(gapNotes({ app, views: {}, gaps: [] })).toEqual([]);
  });
});
