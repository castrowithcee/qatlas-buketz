"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import {
  deleteAccount,
  lockAccount,
  resetAccountPassword,
  resetSecondFactor,
  unlockAccount,
  type Denied,
} from "@/lib/accounts/administration";
import { describeLastHolder } from "@/lib/accounts/refusal";

export type AccountState = {
  tone: "info" | "error";
  messages: string[];
  accountId: string;
} | null;

const REFUSALS: Record<
  | Denied
  | "own_account"
  | "not_found"
  | "already_locked"
  | "not_locked"
  | "account_locked",
  string
> = {
  unauthenticated: "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
  token_not_allowed: "Das geht nur mit einer Sitzung, nicht mit einem Token.",
  own_account: "Das eigene Konto lässt sich weder sperren noch löschen.",
  not_found: "Dieses Konto gibt es nicht mehr. Lade die Seite neu.",
  already_locked: "Das Konto ist schon gesperrt. Lade die Seite neu.",
  not_locked: "Das Konto ist nicht gesperrt. Lade die Seite neu.",
  account_locked:
    "Das Konto ist gesperrt. Entsperre es zuerst, dann setze das Passwort zurück.",
};

type Outcome = { tone: "info" | "error"; messages: string[] };
const done = (message: string): Outcome => ({
  tone: "info",
  messages: [message],
});
const refused = (status: keyof typeof REFUSALS): Outcome => ({
  tone: "error",
  messages: [REFUSALS[status]],
});

// The operations check the caller before they read anything else of the input.
async function run(intent: string, id: string, form: FormData) {
  const request = await headers();
  switch (intent) {
    case "lock": {
      const result = await lockAccount(request, id);
      if (result.status === "locked") return done("Das Konto ist gesperrt.");
      return result.status === "last_holder"
        ? { tone: "error" as const, messages: describeLastHolder(result) }
        : refused(result.status);
    }
    case "unlock": {
      const result = await unlockAccount(request, id);
      return result.status === "unlocked"
        ? done("Das Konto ist entsperrt. Tokens kommen nicht zurück.")
        : refused(result.status);
    }
    case "password": {
      const result = await resetAccountPassword(request, id);
      if (result.status !== "reset") return refused(result.status);
      return result.mailed
        ? done(
            "Das Passwort ist zurückgesetzt. Die Mail mit dem Link ist unterwegs.",
          )
        : {
            tone: "error" as const,
            messages: [
              "Das bisherige Passwort ist schon ungültig und alle Sitzungen sind beendet, aber die Mail ging nicht hinaus.",
              "Prüfe die SMTP-Einstellungen und setze das Passwort erneut zurück.",
            ],
          };
    }
    case "secondFactor": {
      const result = await resetSecondFactor(request, id);
      if (result.status === "reset") {
        return done("Der zweite Faktor ist zurückgesetzt.");
      }
      return result.status === "no_second_factor"
        ? {
            tone: "error" as const,
            messages: ["Das Konto hat keinen zweiten Faktor."],
          }
        : refused(result.status);
    }
    case "delete": {
      if (form.get("irreversible") !== "on") {
        return {
          tone: "error" as const,
          messages: ["Bestätige, dass sich das Löschen nicht umkehren lässt."],
        };
      }
      const result = await deleteAccount(request, id);
      if (result.status === "deleted") return done("Das Konto ist gelöscht.");
      return result.status === "last_holder"
        ? { tone: "error" as const, messages: describeLastHolder(result) }
        : refused(result.status);
    }
    default:
      return {
        tone: "error" as const,
        messages: ["Diese Aktion gibt es nicht."],
      };
  }
}

export async function accountAction(
  _previous: AccountState,
  form: FormData,
): Promise<AccountState> {
  const accountId = String(form.get("accountId") ?? "");
  const outcome = await run(String(form.get("intent") ?? ""), accountId, form);
  // Also after a refusal that says the list is out of date.
  refresh();
  return { ...outcome, accountId };
}
