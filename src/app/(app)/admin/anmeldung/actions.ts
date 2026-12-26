"use server";

import { refresh } from "next/cache";
import {
  conflictOf,
  refusedKeys,
  REMOVED,
  SAVED,
  wrongKeys,
  type KeysAnswer,
} from "@/app/_ui/bot-protection/keys-text";
import type { EnteredKeys } from "@/app/_ui/bot-protection/turnstile-keys";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { requireInstanceAdmin } from "@/lib/auth/page";
import {
  getSignInKeys,
  removeSignInKeys,
  saveSignInKeys,
} from "@/lib/instance-settings/sign-in-keys";

const FORBIDDEN = refusedKeys("Dafür fehlt dir die Berechtigung.");

const actorOf = async () =>
  accountActor((await requireInstanceAdmin()).user.id);
async function conflict(actor: Actor): Promise<KeysAnswer> {
  const now = await getSignInKeys(actor);
  if (now.status !== "ok") return FORBIDDEN;
  refresh();
  return conflictOf(now.version);
}

export async function saveSignInKeysAction(
  { siteKey, secret, token }: EnteredKeys,
  version: string | null,
): Promise<KeysAnswer> {
  const actor = await actorOf();
  const { status } = await saveSignInKeys(
    actor,
    { siteKey, secret, token },
    version,
  );
  switch (status) {
    case "saved":
      refresh();
      return SAVED;
    case "conflict":
      return conflict(actor);
    case "forbidden":
      return FORBIDDEN;
    default:
      return wrongKeys(status, readAuthEnv().publicUrl.hostname);
  }
}

export async function removeSignInKeysAction(
  version: string | null,
): Promise<KeysAnswer> {
  const actor = await actorOf();
  switch ((await removeSignInKeys(actor, version)).status) {
    case "removed":
      refresh();
      return REMOVED;
    case "conflict":
      return conflict(actor);
    case "forbidden":
      return FORBIDDEN;
  }
}
