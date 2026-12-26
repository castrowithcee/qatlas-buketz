import type { LinkKind } from "@/lib/links/address";

// What the choice of a target says, wherever something is linked or named.

export const RESTRICTED_NOTE =
  "Nicht alle, die das hier sehen, sehen auch dieses Ziel. Ein Verweis gewährt keinen Zugriff.";

/** Whether the links of such an object show the boards themselves and not only their names. */
export const showsBoards = (from: LinkKind) => from === "task";

export const KIND_NAMES: Record<LinkKind, string> = {
  task: "Aufgabe",
  page: "Seite",
  project: "Projekt",
  board: "Board",
  teamspace: "Teamspace",
  base_entry: "Eintrag",
};
