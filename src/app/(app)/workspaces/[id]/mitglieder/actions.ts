"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { getSessionActor } from "@/lib/auth/access";
import { INVITATION_DAYS } from "@/lib/invitations";
import { getDeletionAfterRemoval } from "@/lib/personal";
import { tooManyInvitations } from "@/lib/rate-limit/wait";
import {
  addMember,
  changeMemberRole,
  listMembers,
  removeMember,
  resendInvitation,
  revokeInvitation,
  type AddMemberResult,
  type ChangeMemberResult,
} from "@/lib/workspaces/members";

export type MemberState = {
  tone: "info" | "error";
  message: string;
  /** What was entered, kept in the form after a refusal. */
  entered?: { email: string; name: string; roleId: string };
} | null;

export type RoleAnswer =
  /** `version` is when it was saved: the role of a member has no version of its own. */
  | { status: "saved"; value: string; version: number }
  | { status: "refused"; message: string; entered: string; current?: string };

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
    "Für diese Adresse ist eine Rolle mit Verwaltungsrechten offen, die dir fehlen. Die Einladung eines Owners ändert nur ein Owner.",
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
  owner_only:
    "Die Rolle umfasst Verwaltungsrechte, die dir fehlen. Einen Owner ändert oder entfernt nur ein Owner.",
  unknown_member: "Die Person ist kein Mitglied.",
  last_owner:
    "Der letzte aktive Owner bleibt Mitglied und behält seine Rolle. Ernenne zuerst einen weiteren Owner.",
  last_admin:
    "Die letzte Person mit dem Recht, Mitglieder zu verwalten, bleibt Mitglied und behält ihre Rolle.",
  last_project_manager:
    "Die Person ist in mindestens einem Projekt, einem Teamspace oder einer Base die letzte mit Verwaltungsrecht und bleibt Mitglied, bis dort eine andere Person die Verwaltung übernimmt.",
};

const UNKNOWN_INVITATION = "Diese Einladung ist nicht mehr offen.";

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
  return addedState(result, entered);
}

function addedState(
  result: AddMemberResult,
  entered?: NonNullable<MemberState>["entered"],
): NonNullable<MemberState> {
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

export async function resendInvitationAction(
  _previous: MemberState,
  form: FormData,
): Promise<MemberState> {
  const result = await resendInvitation(
    await headers(),
    field(form, "workspaceId"),
    field(form, "invitationId"),
  );
  if (result.status === "unknown_invitation") {
    refresh();
    return { tone: "error", message: UNKNOWN_INVITATION };
  }
  return addedState(result);
}

export async function revokeInvitationAction(
  _previous: MemberState,
  form: FormData,
): Promise<MemberState> {
  const result = await revokeInvitation(
    await headers(),
    field(form, "workspaceId"),
    field(form, "invitationId"),
  );
  if (result.status === "revoked") {
    refresh();
    return { tone: "info", message: "Einladung zurückgezogen." };
  }
  if (result.status === "unknown_invitation") {
    refresh();
    return { tone: "error", message: UNKNOWN_INVITATION };
  }
  return {
    tone: "error",
    message:
      result.status === "owner_only"
        ? "Die Rolle umfasst Verwaltungsrechte, die dir fehlen. Die Einladung eines Owners zieht nur ein Owner zurück."
        : DENIED[result.status],
  };
}

export async function changeRoleAction(
  _previous: RoleAnswer | null,
  form: FormData,
): Promise<RoleAnswer> {
  const who = await headers();
  const workspaceId = field(form, "workspaceId");
  const userId = field(form, "userId");
  const roleId = field(form, "roleId");
  const refused = (message: string, current?: string): RoleAnswer => ({
    status: "refused",
    message,
    entered: roleId,
    current,
  });
  // `base` is the role the person saw.
  if (form.has("base")) {
    const list = await listMembers(who, workspaceId);
    if (list.status !== "ok") return refused(DENIED[list.status]);
    const now = list.members.find((member) => member.userId === userId);
    if (now && now.roleId !== roleId && now.roleId !== field(form, "base")) {
      refresh();
      return refused(
        "Die Rolle wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
        now.roleId,
      );
    }
  }
  const result = await changeMemberRole(who, workspaceId, userId, roleId);
  if (result.status !== "changed" && result.status !== "removed") {
    return refused(CHANGE_MESSAGES[result.status]);
  }
  refresh();
  return { status: "saved", value: roleId, version: Date.now() };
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

/**
 * The day on which the personal area of the member would be deleted if removed now. Null without one.
 */
export async function deletionDayAction(
  workspaceId: string,
  userId: string,
): Promise<{ day: string | null } | { error: string }> {
  const actor = await getSessionActor(await headers());
  if (!actor) return { error: DENIED.unauthenticated };
  const result = await getDeletionAfterRemoval(actor, workspaceId, userId);
  if (result.status !== "ok") {
    return {
      error:
        result.status === "not_found"
          ? "Diesen Workspace gibt es nicht."
          : DENIED[result.status],
    };
  }
  const { deletesAt } = result;
  if (!deletesAt) return { day: null };
  const timeZone = await getTimeZone(actor);
  return {
    day: new Intl.DateTimeFormat("de-DE", {
      dateStyle: "long",
      timeZone,
    }).format(new Date(deletesAt)),
  };
}
