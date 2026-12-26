import { BASE_PROTECTED } from "@/app/_ui/base-locked";
import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import { getBase } from "@/lib/bases";

/** What the actions of entries have in common. */

export const KEEP = "Kopiere deine Eingabe, wenn du sie noch brauchst.";
export const SIGNED_OUT =
  "Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an und sende deine Eingabe dann erneut.";
/** The same for what does not exist and what the account does not see. */
export const NO_ENTRY = "Diesen Eintrag gibt es hier nicht mehr.";
export const GONE = `${NO_ENTRY} ${KEEP}`;

/** Why something was not done for which nobody had entered anything. */
export function whyNot(status: string): string {
  if (status === "forbidden") return "Dafür fehlt dir die Berechtigung.";
  if (status === "locked" || status === "restricted") {
    return BASE_PROTECTED[status];
  }
  return status === "archived" ? "Die Base ist archiviert." : NO_ENTRY;
}

export const placeSchema = z.object({
  workspaceId: z.string(),
  baseId: z.string(),
  tableId: z.string(),
});
export type Place = z.infer<typeof placeSchema>;
export const entrySchema = placeSchema.extend({ entryId: z.string() });
export type EntryTarget = z.infer<typeof entrySchema>;

/** Whether the table belongs to the base and so on, the operations check. */
export async function targetAt({ workspaceId, baseId, tableId }: Place) {
  const who = await getSessionActor(await headers());
  if (!who) return SIGNED_OUT;
  const base = await getBase(who, baseId);
  if (base?.workspaceId !== workspaceId) return GONE;
  return { who, baseId, tableId };
}
