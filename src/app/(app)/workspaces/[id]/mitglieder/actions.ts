"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { INVITATION_DAYS } from "@/lib/invitations";
import { tooManyInvitations } from "@/lib/rate-limit/wait";
import {
  addMember,
  changeMemberRole,
  removeMember,
  type AddMemberResult,
  type ChangeMemberResult,
} from "@/lib/workspaces/members";

export type MemberState = {
  tone: "info" | "error";
  message: string;
  /** What was entered, kept in the form after a refusal. */
  entered?: { email: string; name: string; roleId: string };
  enteredRole?: string;
} | null;

const DENIED = {
  unauthenticated: "Deine Sitzung ist abgelaufen. Bitte melde dich neu an.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required:
    "Für die Mitgliederverwaltung ist die Zwei-Faktor-Anmeldung Pflicht.",
} as const;

const ADD_MESSAGES: Record<
  Exclude<AddMemberResult["status"], "added" | "invited" | "limited">,
  string
> = {
  ...DENIED,
  invalid_email: "Die E-Mail-Adresse ist ungültig.",
  invalid_role: "Diese Rolle gibt es in diesem Workspace nicht.",
  role_not_assignable:
    "Diese Rolle umfasst Rechte, die du selbst nicht hast. Du kannst sie nicht vergeben.",
  owner_only:
    "Diese Adresse ist als Owner eingeladen. Das ändert nur ein Owner.",
  already_member: "Die Person ist schon Mitglied.",
  account_exists:
    "Zu dieser Adresse gibt es bereits ein Konto. Versuche es erneut.",
  mail_failed:
    "Die Einladung konnte nicht verschickt werden. Prüfe die SMTP-Einstellungen und versuche es erneut.",
};

const CHANGE_MESSAGES: Record<
  Exclude<ChangeMemberResult["status"], "changed" | "removed">,
  string
> = {
  ...DENIED,
  invalid_role: "Diese Rolle gibt es in diesem Workspace nicht.",
  role_not_assignable:
    "Diese Rolle umfasst Rechte, die du selbst nicht hast. Du kannst sie nicht vergeben.",
  owner_only: "Einen Owner ändert oder entfernt nur ein Owner.",
  unknown_member: "Die Person ist kein Mitglied.",
  last_owner:
    "Der letzte aktive Owner bleibt Mitglied und behält seine Rolle. Ernenne zuerst einen weiteren Owner.",
  last_admin:
    "Die letzte Person mit dem Recht, Mitglieder zu verwalten, bleibt Mitglied und behält ihre Rolle.",
  last_project_manager:
    "Die Person ist in mindestens einem Projekt, einem Teamspace oder einer Base die letzte mit Verwaltungsrecht und bleibt Mitglied, bis dort eine andere Person die Verwaltung übernimmt.",
};

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

// The operations check the caller before they read anything else of the input.

export async function addMemberAction(
  _previous: MemberState,
  form: FormData,
): Promise<MemberState> {
  const entered = {
    email: field(form, "email"),
    roleId: field(form, "roleId"),
    name: field(form, "name"),
  };
  const result = await addMember(
    await headers(),
    field(form, "workspaceId"),
    entered,
  );
  if (result.status === "added") {
    refresh();
    return {
      tone: "info",
      message:
        `${result.email} ist jetzt Mitglied.` +
        (result.mailed
          ? " Eine Mail ist unterwegs."
          : " Die Mail konnte nicht verschickt werden."),
    };
  }
  if (result.status === "invited") {
    refresh();
    return {
      tone: "info",
      message:
        `Einladung an ${result.email} verschickt. Der Link gilt ${INVITATION_DAYS} Tage.` +
        (result.replaced
          ? " Eine frühere Einladung in diesen Workspace ist damit ungültig."
          : ""),
    };
  }
  const message =
    result.status === "limited"
      ? tooManyInvitations(result.retryAfter)
      : ADD_MESSAGES[result.status];
  return { tone: "error", message, entered };
}

export async function changeRoleAction(
  _previous: MemberState,
  form: FormData,
): Promise<MemberState> {
  const roleId = field(form, "roleId");
  const result = await changeMemberRole(
    await headers(),
    field(form, "workspaceId"),
    field(form, "userId"),
    roleId,
  );
  if (result.status === "changed") {
    refresh();
    return { tone: "info", message: "Rolle geändert." };
  }
  if (result.status === "removed") return null;
  return {
    tone: "error",
    message: CHANGE_MESSAGES[result.status],
    enteredRole: roleId,
  };
}

export async function removeMemberAction(
  _previous: MemberState,
  form: FormData,
): Promise<MemberState> {
  const result = await removeMember(
    await headers(),
    field(form, "workspaceId"),
    field(form, "userId"),
  );
  if (result.status === "removed") {
    refresh();
    return { tone: "info", message: "Mitglied entfernt." };
  }
  if (result.status === "changed") return null;
  return { tone: "error", message: CHANGE_MESSAGES[result.status] };
}
