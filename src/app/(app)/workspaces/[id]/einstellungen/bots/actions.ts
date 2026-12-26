"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  conflictOf,
  refusedKeys,
  REMOVED,
  SAVED,
  wrongKeys,
  type KeysAnswer,
} from "@/app/_ui/bot-protection/keys-text";
import type { EnteredKeys } from "@/app/_ui/bot-protection/turnstile-keys";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { BotProtection } from "@/lib/bot-protection/challenge";
import type { VersionConflict } from "@/lib/db/version";
import type { AdministrationDenied } from "@/lib/permissions";
import {
  chooseWorkspaceBotProtection,
  removeWorkspaceTurnstileKeys,
  saveWorkspaceTurnstileKeys,
} from "@/lib/workspaces/bot-protection";

const DENIED: Record<AdministrationDenied, KeysAnswer> = {
  not_found: refusedKeys("Diesen Workspace gibt es nicht."),
  forbidden: refusedKeys("Dafür fehlt dir die Berechtigung."),
  totp_required: refusedKeys("Richte zuerst die Zwei-Faktor-Anmeldung ein."),
};

async function actorOf(): Promise<Actor> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  return actor;
}
/** What a change is based on is shown anew, whatever became of it. */
function conflict({ currentVersion }: VersionConflict): KeysAnswer {
  refresh();
  return conflictOf(String(currentVersion));
}

export async function chooseProtectionAction(
  workspaceId: string,
  protection: BotProtection,
  version: number,
): Promise<KeysAnswer> {
  const result = await chooseWorkspaceBotProtection(
    await actorOf(),
    workspaceId,
    { protection, version },
  );
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: "Gespeichert." };
    case "version_conflict":
      return conflict(result);
    case "invalid":
      return refusedKeys("Die Anfrage ist unvollständig. Lade die Seite neu.");
    default:
      return DENIED[result.status];
  }
}

export async function saveKeysAction(
  workspaceId: string,
  { siteKey, secret, token }: EnteredKeys,
  version: string | null,
): Promise<KeysAnswer> {
  const result = await saveWorkspaceTurnstileKeys(
    await actorOf(),
    workspaceId,
    { siteKey, secret, token, version: Number(version) },
  );
  switch (result.status) {
    case "saved":
      refresh();
      return SAVED;
    case "version_conflict":
      return conflict(result);
    case "not_found":
    case "forbidden":
    case "totp_required":
      return DENIED[result.status];
    default:
      return wrongKeys(result.status, readAuthEnv().publicUrl.hostname);
  }
}

export async function removeKeysAction(
  workspaceId: string,
  version: string | null,
): Promise<KeysAnswer> {
  const result = await removeWorkspaceTurnstileKeys(
    await actorOf(),
    workspaceId,
    { version: Number(version) },
  );
  switch (result.status) {
    case "changed":
      refresh();
      return REMOVED;
    case "version_conflict":
      return conflict(result);
    default:
      return DENIED[result.status];
  }
}
