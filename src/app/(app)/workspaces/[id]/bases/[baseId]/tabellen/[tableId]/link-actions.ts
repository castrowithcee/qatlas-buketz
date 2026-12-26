"use server";

import { BASE_PROTECTED } from "@/app/_ui/base-locked";
import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import {
  changeBaseEntry,
  createLinkTarget,
  findLinkHolder,
  getBase,
  getBaseEntry,
  readLinkedTargets,
  searchLinkChoices,
  type BaseEntry,
  type LinkChoices,
  type LinkedTargets,
} from "@/lib/bases";
import { REFUSALS } from "@/lib/bases/entries";
import { TEXT_VALUE_MAX_LENGTH } from "@/lib/fields/value";
import { sameTexts, textsOf } from "./entry-text";

const SIGNED_OUT =
  "Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an und versuche es dann erneut.";
const GONE = "Das gibt es hier nicht mehr oder du siehst es nicht.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const ARCHIVED = "Die Base ist archiviert.";
const UNKNOWN = "Dieses Ziel gibt es nicht mehr oder du siehst es nicht.";
const ATTEMPTS = 5;

const AT = z.object({
  workspaceId: z.string(),
  baseId: z.string(),
  tableId: z.string(),
  fieldId: z.string(),
});
export type LinkPlace = z.infer<typeof AT>;
const IDS = z.array(z.string().max(64)).max(10_000);

/** Whether the table and the field belong to the base, the operations check. */
async function actorAt(place: LinkPlace) {
  const at = AT.safeParse(place);
  const actor = await getSessionActor(await headers());
  if (!actor) return SIGNED_OUT;
  if (!at.success) return GONE;
  const base = await getBase(actor, at.data.baseId);
  if (base?.workspaceId !== at.data.workspaceId) return GONE;
  return { actor, ...at.data };
}

export type Refusal = { status: "refused"; message: string };
const refused = (message: string): Refusal => ({ status: "refused", message });

export async function loadLinksAction(
  place: LinkPlace,
  entryId: string,
): Promise<({ status: "ok" } & LinkedTargets) | Refusal> {
  const at = await actorAt(place);
  if (typeof at === "string") return refused(at);
  const found = await readLinkedTargets(
    at.actor,
    at.baseId,
    at.tableId,
    String(entryId),
    at.fieldId,
  );
  return found ? { status: "ok", ...found } : refused(GONE);
}

export async function searchLinksAction(
  place: LinkPlace,
  query: string,
): Promise<({ status: "ok" } & LinkChoices) | Refusal> {
  const at = await actorAt(place);
  if (typeof at === "string") return refused(at);
  const found = await searchLinkChoices(
    at.actor,
    at.baseId,
    at.tableId,
    at.fieldId,
    String(query).slice(0, TEXT_VALUE_MAX_LENGTH),
  );
  return found ? { status: "ok", ...found } : refused(GONE);
}

export async function createLinkTargetAction(
  place: LinkPlace,
  name: string,
): Promise<{ status: "created"; id: string; name: string } | Refusal> {
  const at = await actorAt(place);
  if (typeof at === "string") return refused(at);
  const result = await createLinkTarget(
    at.actor,
    at.baseId,
    at.tableId,
    at.fieldId,
    String(name),
  );
  if (!result) return refused(GONE);
  if ("entry" in result) {
    const { id, name } = result.entry;
    return { status: "created", id, name: name ?? "" };
  }
  switch (result.status) {
    case "impossible":
      return refused(result.reason);
    case "forbidden":
      return refused(FORBIDDEN);
    case "archived":
      return refused(ARCHIVED);
    case "locked":
    case "restricted":
      return refused(BASE_PROTECTED[result.status]);
    case "invalid_value":
      return refused(
        "Dieser Name passt nicht zum ersten Feld der Zieltabelle.",
      );
    default:
      return refused(GONE);
  }
}

/**
 * Sets the links of a field, as far as they are still those in `seen`. Those that the account does
 * not see stay. `names` are of the targets, for the message about one that is taken.
 */
export async function saveLinksAction(
  place: LinkPlace,
  entryId: string,
  ids: string[],
  seen: string[],
  names: Record<string, string>,
): Promise<{ status: "saved"; entry: BaseEntry } | Refusal> {
  const at = await actorAt(place);
  if (typeof at === "string") return refused(at);
  const next = IDS.safeParse(ids);
  const before = IDS.safeParse(seen);
  if (!next.success || !before.success) return refused(UNKNOWN);
  const { actor, baseId, tableId, fieldId } = at;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const entry = await getBaseEntry(actor, baseId, tableId, String(entryId));
    if (!entry) return refused(GONE);
    const current = textsOf(entry.values[fieldId]);
    if (!sameTexts(current, before.data) && !sameTexts(current, next.data)) {
      return refused(
        "Die Verknüpfungen wurden inzwischen geändert. Prüfe die Auswahl und versuche es erneut.",
      );
    }
    const result = await changeBaseEntry(actor, baseId, tableId, entry.id, {
      version: entry.version,
      values: { [fieldId]: next.data },
    });
    if ("entry" in result) return { status: "saved", entry: result.entry };
    switch (result.status) {
      case "version_conflict":
        continue;
      case "forbidden":
        return refused(FORBIDDEN);
      case "archived":
        return refused(ARCHIVED);
      case "locked":
      case "restricted":
        return refused(BASE_PROTECTED[result.status]);
      case "invalid_value": {
        if (result.message === REFUSALS.link_archived) {
          return refused(
            "Die verknüpften Einträge liegen in einer archivierten Base.",
          );
        }
        if (result.message === REFUSALS.link_protected) {
          return refused(
            "Die verknüpften Einträge liegen in einer gesperrten Base.",
          );
        }
        if (result.message !== REFUSALS.link_taken) return refused(UNKNOWN);
        const held = await findLinkHolder(
          actor,
          baseId,
          tableId,
          fieldId,
          next.data.filter((id) => !current.includes(id)),
        );
        const what = held && names[held.targetId];
        return refused(
          `${what ? `„${what}“` : "Ein Ziel"} ist schon ${held?.name ? `mit „${held.name}“ ` : ""}verknüpft und nimmt nur eine Verknüpfung. Löse sie dort zuerst.`,
        );
      }
      default:
        return refused(GONE);
    }
  }
  return refused(
    "Der Eintrag wird gerade mehrfach geändert. Versuche es erneut.",
  );
}
