import type { Base } from "@/lib/bases";
import type { Lock } from "./lock-people";

/** What a protected base answers to a change. Never names who may change it. */
export const BASE_PROTECTED = {
  locked: "Die Base ist gesperrt. Nichts wurde geändert. Entsperre sie zuerst.",
  restricted:
    "Die Base dürfen nur bestimmte Personen bearbeiten. Nichts wurde geändert. Frag einen Verwalter der Base.",
} as const;

/** Why a form or a button of a base does nothing for whoever may otherwise edit it. */
export const BASE_AT_REST = {
  locked: "Die Base ist gesperrt.",
  restricted: "Die Base dürfen nur bestimmte Personen bearbeiten.",
} as const;

/** What to say of a base in front of whoever sees it. */
export const baseLockOf = ({
  protection,
}: Pick<Base, "protection">): Lock | null =>
  protection === "none" ? null : protection;
