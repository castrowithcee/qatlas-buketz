"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { ACCOUNT_NAME_MAX_LENGTH, renameAccount } from "@/lib/accounts/profile";
import { endOtherSessions } from "@/lib/accounts/sessions";
import { setTimeZone } from "@/lib/accounts/time-zone";
import { getSessionActor, getSessionFor } from "@/lib/auth/access";

export type AccountState = { tone: "info" | "error"; message: string } | null;
export type NameState = (AccountState & { entered?: string }) | null;

const SIGNED_OUT = {
  tone: "error",
  message: "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.",
} as const;

export async function renameAccountAction(
  _state: NameState,
  form: FormData,
): Promise<NameState> {
  const entered = String(form.get("name") ?? "");
  const actor = await getSessionActor(await headers());
  if (!actor) return { ...SIGNED_OUT, entered };
  if (!(await renameAccount(actor, entered))) {
    return {
      tone: "error",
      message: `Der Name ist leer, länger als ${ACCOUNT_NAME_MAX_LENGTH} Zeichen oder enthält Steuerzeichen.`,
      entered,
    };
  }
  refresh();
  return { tone: "info", message: "Name gespeichert." };
}

/** Ends the session with the id, all others without one. */
export async function endSessionsAction(
  sessionId?: string,
): Promise<NonNullable<AccountState>> {
  const session = await getSessionFor(await headers());
  if (!session) return SIGNED_OUT;
  await endOtherSessions(session, sessionId);
  refresh();
  return {
    tone: "info",
    message:
      sessionId === undefined
        ? "Alle anderen Sitzungen sind beendet."
        : "Die Sitzung ist beendet.",
  };
}

export async function saveTimeZoneAction(
  _state: AccountState,
  form: FormData,
): Promise<AccountState> {
  const actor = await getSessionActor(await headers());
  if (!actor) return SIGNED_OUT;
  if (!(await setTimeZone(actor, String(form.get("timeZone")), true))) {
    return { tone: "error", message: "Diese Zeitzone ist nicht bekannt." };
  }
  refresh();
  return { tone: "info", message: "Zeitzone gespeichert." };
}
