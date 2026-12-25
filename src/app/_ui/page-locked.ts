import type { PageView } from "@/lib/pages";
import type { Lock } from "./lock-people";

/**
 * What to say of a page. Whoever is on the list of a page above has only the lock of the page itself before them.
 */
export const lockOf = (
  page: Pick<PageView, "protection" | "mayChange">,
  isRestricted: boolean,
): Lock | null =>
  page.protection === "locked" && page.mayChange
    ? "locked"
    : isRestricted
      ? "restricted"
      : null;

/** What a locked page answers to a change. */
export const PAGE_LOCKED =
  "Diese Seite ist gesperrt. Nichts wurde geändert. Entsperre sie zuerst.";

/** What a page answers that only others may change. Never names them. */
export const PAGE_RESTRICTED =
  "Diese Seite dürfen nur bestimmte Personen bearbeiten. Nichts wurde geändert. Frag einen Verwalter des Orts.";
/** The same where several pages take part. */
export const PAGES_RESTRICTED =
  "Eine der Seiten dürfen nur bestimmte Personen bearbeiten. Nichts wurde geändert. Frag einen Verwalter des Orts.";

/** In place of the form for a new page below one whose restriction covers its subpages. */
export const PAGE_BELOW_RESTRICTED =
  "Hier dürfen nur bestimmte Personen Unterseiten anlegen. Frag einen Verwalter des Orts.";

export const LOCK_NOTE = "Gegen versehentliche Änderungen gesperrt.";
/** Not for who edits through a share: that is not enough for it. */
export const WHO_UNLOCKS = "Jeder mit Bearbeitungsrecht kann entsperren.";
