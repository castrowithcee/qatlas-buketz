import type { AppOrigin } from "@/lib/apps";
import {
  inReadingOrder,
  type AppBlock,
  type AppGap,
  type AppViews,
} from "@/lib/apps/format";

/** What of an app nobody who uses it learns: where something is missing, in words for whoever manages its base. */

export type GapNote = {
  /** Null for the sign-in. */
  page: string | null;
  /** Null when it is about the page itself. */
  block: string | null;
  reason: string;
};

export function gapBlockName(block: AppBlock, views: AppViews): string {
  switch (block.type) {
    case "view": {
      const view = views[block.viewId];
      return view ? `Ansicht „${view.name}“` : "Ansicht";
    }
    case "form":
      return block.title ? `Formular „${block.title}“` : "Formular";
    case "button":
      return `Knopf „${block.label}“`;
    case "field":
      return "Feld";
    case "linked":
      return "Verknüpfte Einträge";
    case "text":
      return "Text";
  }
}

/** Of a part that is missing, and of one that is there and does not fit any more. */
const REASONS: Record<AppGap["part"], { missing: string; unfit: string }> = {
  table: {
    missing: "Die Tabelle gibt es nicht mehr.",
    unfit: "Die Tabelle passt nicht.",
  },
  field: {
    missing: "Ein Feld gibt es nicht mehr.",
    unfit: "Der Typ eines Felds passt hier nicht mehr.",
  },
  editable: {
    missing: "Ein Feld zum Ändern gibt es nicht mehr.",
    unfit: "Ein Feld lässt sich nicht mehr ändern und ist nur lesbar.",
  },
  preset: {
    missing: "Das Feld einer festen Vorgabe gibt es nicht mehr.",
    unfit: "Eine feste Vorgabe passt nicht mehr zu ihrem Feld.",
  },
  required: {
    missing:
      "Dem Formular fehlt ein Pflichtfeld der Tabelle. Es lässt sich nicht absenden.",
    unfit: "Ein Pflichtfeld der Tabelle passt nicht in das Formular.",
  },
  own: {
    missing:
      "Das Feld, das die eigenen Einträge bestimmt, gibt es nicht mehr. Ohne es wird nichts gezeigt.",
    unfit:
      "Das Feld, das die eigenen Einträge bestimmt, führt zu keiner Person mehr. Ohne es wird nichts gezeigt.",
  },
  view: {
    missing: "Die Ansicht gibt es nicht mehr.",
    unfit: "Die Ansicht passt nicht.",
  },
  filter: {
    missing:
      "Ein Feld oder Wert, nach dem gefiltert wird, gibt es nicht mehr. Ohne ihn wird nichts gezeigt.",
    unfit:
      "Ein Filter passt nicht mehr zu seinem Feld. Ohne ihn wird nichts gezeigt.",
  },
  rule: {
    missing: "Die Regel gibt es nicht mehr.",
    unfit: "Die Regel gehört zu einer anderen Tabelle.",
  },
  entry: {
    missing:
      "Der Eintrag, auf den der Knopf wirkt, fehlt oder liegt im Papierkorb. Ohne ihn erscheint der Knopf nicht.",
    unfit:
      "Der Eintrag, auf den der Knopf wirkt, gehört nicht zur Tabelle der Regel. So erscheint der Knopf nicht.",
  },
  grant: {
    missing: "Ein Zugang, für den das sichtbar ist, gibt es nicht mehr.",
    unfit: "Ein Zugang, für den das sichtbar ist, passt nicht.",
  },
  picture: {
    missing:
      "Das Bild fehlt in den Dateien der Base oder passt nicht mehr. An seiner Stelle steht die Farbe der App.",
    unfit: "Die Datei lässt sich nicht als Bild verwenden.",
  },
};

/** Each reason once. */
export const gapReasons = (gaps: readonly AppGap[]) => [
  ...new Set(gaps.map(({ part, reason }) => REASONS[part][reason])),
];

/** In the order of the pages and of what is read on them. */
export function gapNotes({
  app,
  views,
  gaps,
}: NonNullable<AppOrigin["published"]>): GapNote[] {
  const byPlace = Map.groupBy(gaps, ({ pageId, blockId }) => blockId ?? pageId);
  const signIn = gapReasons(byPlace.get(null) ?? []).map((reason) => ({
    ...{ page: null, block: null, reason },
  }));
  const pages = app.pages.flatMap((page) =>
    [null, ...inReadingOrder(page.blocks)].flatMap((block, at) => {
      const found = byPlace.get(block?.id ?? page.id) ?? [];
      return gapReasons(found).map((reason) => ({
        page: page.name,
        block: block && `Baustein ${at}, ${gapBlockName(block, views)}`,
        reason,
      }));
    }),
  );
  return [...pages, ...signIn];
}
