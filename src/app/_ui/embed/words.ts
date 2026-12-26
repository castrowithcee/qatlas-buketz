import type {
  EmbeddingReach,
  EmbedKind,
  EmbedObject,
} from "@/lib/pages/embeddable";
import type { DropZone } from "../drag";
import type { MenuItem } from "../menu";

// What the interface says where something is put on a page.

const WORDS: Record<EmbedKind, { subject: string; object: string }> = {
  board: { subject: "das Board", object: "es" },
  base: { subject: "die Base", object: "sie" },
  file: { subject: "die Datei", object: "sie" },
  page: { subject: "das Ziel", object: "es" },
};

/** What is dragged, by who knows in which workspace it lies. */
export type DraggedObject = EmbedObject & { workspaceId: string };

/** The entry in the menu of what can be embedded. */
export const EMBED: MenuItem = {
  id: "embed",
  label: "In Seite einbetten",
  icon: "page",
};

const ROW = "page";
/** The row of a page, which takes what can be shown on it. */
export const embedZone = ({
  id,
  title,
}: {
  id: string;
  title: string;
}): DropZone => ({ kind: ROW, id, name: title });
export const isPageRow = (zone: DropZone | undefined) => zone?.kind === ROW;

/** Who does not see it there. */
export function reachNote(kind: EmbedKind, reach: EmbeddingReach | null) {
  const { subject, object } = WORDS[kind];
  switch (reach) {
    case "some":
      return ` Nicht alle, die diese Seite sehen, sehen auch ${subject}.`;
    case "personal":
      return ` ${subject[0]!.toUpperCase()}${subject.slice(1)} ist persönlich. Andere, die diese Seite sehen, sehen ${object} nicht.`;
    default:
      return "";
  }
}

/** What a message says of it once it is in an open page or no longer there. */
export const said = (kind: EmbedKind, name: string) =>
  kind === "page"
    ? {
        added: `Verweis auf „${name}“ eingefügt.`,
        taken: `Der Verweis auf „${name}“ ist entfernt.`,
        gone: `Der Verweis auf „${name}“ stand schon nicht mehr auf der Seite.`,
      }
    : {
        added: `„${name}“ eingebettet.`,
        taken: `„${name}“ ist nicht mehr eingebettet.`,
        gone: `„${name}“ stand schon nicht mehr auf der Seite.`,
      };
