"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import {
  createInvitation,
  INVITATION_DAYS,
  type CreateInvitationResult,
} from "@/lib/invitations";
import { tooManyInvitations } from "@/lib/rate-limit/wait";
import { readWorkspaceSet, SET_WORDS } from "@/app/_ui/workspace-set-choice";
import {
  createWorkspace,
  type CreateWorkspaceResult,
  type WorkspaceSet,
} from "@/lib/workspaces";

export type InviteState = { tone: "info" | "error"; message: string } | null;

const MESSAGES: Record<
  Exclude<CreateInvitationResult["status"], "sent" | "limited">,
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
  if (result.status === "limited") {
    return { tone: "error", message: tooManyInvitations(result.retryAfter) };
  }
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

/** set: the choice of a refused form. */
export type WorkspaceState =
  (NonNullable<InviteState> & { set?: WorkspaceSet | null }) | null;

const WORKSPACE_MESSAGES: Record<
  Exclude<CreateWorkspaceResult["status"], "created">,
  string
> = {
  unauthenticated: MESSAGES.unauthenticated,
  forbidden: MESSAGES.forbidden,
  totp_required: MESSAGES.totp_required,
  invalid_name: "Der Name ist leer oder länger als 100 Zeichen.",
  invalid_email: MESSAGES.invalid_email,
  unknown_account:
    "Zu dieser Adresse gibt es kein Konto. Lade die Person zuerst ein.",
  account_locked:
    "Dieses Konto ist gesperrt. Entsperre es zuerst oder wähle ein anderes.",
};

export async function createWorkspaceAction(
  _previous: WorkspaceState,
  form: FormData,
): Promise<WorkspaceState> {
  const set = readWorkspaceSet(form);
  // createWorkspace checks the instance admin itself, before reading any input.
  const result = await createWorkspace(await headers(), {
    name: String(form.get("workspaceName") ?? ""),
    ownerEmail: String(form.get("ownerEmail") ?? ""),
    set,
  });
  if (result.status !== "created") {
    return { tone: "error", message: WORKSPACE_MESSAGES[result.status], set };
  }
  refresh();
  return {
    tone: "info",
    message:
      `Workspace ${result.name} angelegt, Owner ist ${result.ownerEmail}.` +
      (set ? ` Der Workspace beginnt mit „${SET_WORDS[set].label}“.` : ""),
  };
}
