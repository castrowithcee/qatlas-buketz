import type { EmbeddingReach, ShownKind } from "@/lib/pages/embeddable";
import type { Drop, DropZone } from "../drag";
import type { MenuItem } from "../menu";

// What the interface says where a board or a file is put on a page.

const WORDS: Record<ShownKind, { subject: string; object: string }> = {
  board: { subject: "das Board", object: "es" },
  file: { subject: "die Datei", object: "sie" },
};

/** The entry in the menu of what can be embedded. */
export const EMBED: MenuItem = {
  id: "embed",
  label: "In Seite einbetten",
  icon: "page",
};

/** A page that takes what can be shown on it. */
export const embedZone = ({
  id,
  title,
}: {
  id: string;
  title: string;
}): DropZone => ({ kind: "page", id, name: title });

/** What dropping a board or a file there does. Null where there is no page. */
export const describeEmbed = ({ zone }: Pick<Drop, "zone">) =>
  zone?.kind === "page" ? `In „${zone.name}“ einbetten` : null;

/** Who does not see it there. */
export function reachNote(kind: ShownKind, reach: EmbeddingReach | null) {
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
