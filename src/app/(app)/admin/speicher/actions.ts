"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { fileSize } from "@/app/_ui/files/size";
import { listStorageLimits, setStorageLimit } from "@/lib/workspaces";

export type LimitState = { tone: "info" | "error"; message: string };

const GB = 1024 ** 3;
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";

const refused = (message: string): LimitState => ({ tone: "error", message });

/** `gb` as entered, with comma or point; "" ends the limit. */
export async function setStorageLimitAction(
  workspaceId: string,
  gb: string,
  version: number,
): Promise<LimitState> {
  const entered = String(gb).trim();
  const maxBytes =
    entered === ""
      ? null
      : /^\d+([.,]\d+)?$/.test(entered)
        ? Math.round(Number(entered.replace(",", ".")) * GB)
        : NaN;
  const request = await headers();
  // setStorageLimit checks the instance admin itself.
  const result = await setStorageLimit(request, workspaceId, {
    maxBytes,
    version,
  });
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "invalid":
      return refused("Gib eine Zahl über 0 an, zum Beispiel 25 oder 12,5.");
    case "not_found":
      // No refresh: the row would lose its choice and this message with it.
      return refused(
        "Diesen Workspace gibt es nicht mehr. Nichts wurde geändert. Lade die Seite neu.",
      );
    case "conflict": {
      const list = await listStorageLimits(request);
      if (list.status !== "ok") return refused(FORBIDDEN);
      const current = list.limits.find(
        (limit) => limit.workspaceId === workspaceId,
      );
      refresh();
      const stored = current?.maxBytes;
      return refused(
        `Die Grenze wurde inzwischen geändert. Gespeichert ist: ${stored ? fileSize(stored) : "ohne Grenze"}. Erneutes Wählen ersetzt das.`,
      );
    }
    case "unauthenticated":
      return refused("Deine Sitzung ist abgelaufen. Bitte melde dich neu an.");
    case "totp_required":
      return refused(
        "Für die Administration ist die Zwei-Faktor-Anmeldung Pflicht.",
      );
    default:
      return refused(FORBIDDEN);
  }
}
