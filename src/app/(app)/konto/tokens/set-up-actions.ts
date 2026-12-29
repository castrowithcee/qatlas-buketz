"use server";

import { headers } from "next/headers";
import { baseRulesPath, placeSettingsPath } from "@/lib/auth/routes";
import { listSetUpByToken, type SetUpByToken } from "@/lib/tokens/set-up";
import * as baseRules from "../../workspaces/[id]/bases/[baseId]/regeln/labels";
import * as projectRules from "../../workspaces/[id]/projekte/[projectId]/einstellungen/regeln/labels";

export type SetUpEntry = {
  id: string;
  title: string;
  place: string;
  /** Null while the place is in the trash, where its settings cannot be opened. */
  href: string | null;
  active: boolean;
};

function entryOf(item: SetUpByToken): SetUpEntry {
  const { place } = item;
  const labels = place.kind === "base" ? baseRules : projectRules;
  const label = (of: Record<string, string>, key: string) => of[key] ?? key;
  const title =
    item.kind === "webhook"
      ? `Webhook an ${item.url}`
      : `Regel: ${label(labels.TRIGGER_LABELS, item.trigger!)}, dann ${label(labels.ACTION_LABELS, item.action!)}`;
  const href =
    item.kind === "automation" && place.kind === "base"
      ? baseRulesPath(place.workspaceId, place.id)
      : placeSettingsPath(
          place.workspaceId,
          place,
          item.kind === "webhook" ? "/webhooks" : "/regeln",
        );
  return {
    id: item.id,
    title,
    place: `${place.kind === "base" ? "Base" : "Projekt"} ${place.name}${place.inTrash ? " (im Papierkorb)" : ""}`,
    href: place.inTrash ? null : href,
    active: item.active,
  };
}

/** What these tokens of the signed-in account have set up. Null if that cannot be told. */
export async function loadSetUpAction(
  tokenIds: string[],
): Promise<SetUpEntry[] | null> {
  const requestHeaders = await headers();
  const entries: SetUpEntry[] = [];
  for (const tokenId of new Set(tokenIds)) {
    const result = await listSetUpByToken(requestHeaders, String(tokenId));
    if (result.status !== "ok") return null;
    entries.push(...result.items.map(entryOf));
  }
  return entries;
}
