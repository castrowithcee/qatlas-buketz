"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import {
  createInvitation,
  INVITATION_DAYS,
  type CreateInvitationResult,
} from "@/lib/invitations";

export type InviteState = { tone: "info" | "error"; message: string } | null;

const MESSAGES: Record<
  Exclude<CreateInvitationResult["status"], "sent">,
  string
> = {
  unauthenticated: "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required:
    "Für die Administration ist die Zwei-Faktor-Anmeldung Pflicht.",
  invalid_email: "Die E-Mail-Adresse ist ungültig.",
  account_exists: "Zu dieser Adresse gibt es bereits ein Konto.",
  mail_failed:
    "Die Einladung konnte nicht verschickt werden. Prüfe die SMTP-Einstellungen und versuche es erneut.",
};

export async function inviteAccount(
  _previous: InviteState,
  form: FormData,
): Promise<InviteState> {
  // createInvitation checks the instance admin itself, before reading any input.
  const result = await createInvitation(await headers(), {
    email: String(form.get("email") ?? ""),
    name: String(form.get("name") ?? ""),
  });
  if (result.status !== "sent") {
    return { tone: "error", message: MESSAGES[result.status] };
  }
  refresh();
  return {
    tone: "info",
    message:
      `Einladung an ${result.email} verschickt. Der Link gilt ${INVITATION_DAYS} Tage.` +
      (result.replaced ? " Eine frühere Einladung ist damit ungültig." : ""),
  };
}
