import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/page";
import { SIGN_IN_PATH, TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { listMembers } from "@/lib/workspaces/members";
import { AppPage } from "@/app/_ui/app-page";
import {
  AddMemberForm,
  ChangeRoleForm,
  RemoveMemberForm,
} from "./member-forms";

export const metadata: Metadata = { title: "Mitglieder – Buketz" };

const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "short",
});

export default async function MembersPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await requireSession();
  const result = await listMembers(await headers(), id);
  if (result.status === "unauthenticated") redirect(SIGN_IN_PATH);
  if (result.status === "totp_required") redirect(TOTP_SETUP_PATH);
  // Without the permission the page does not exist for this account.
  if (result.status !== "ok") notFound();

  const { workspaceName, members, roles, invitations } = result;
  return (
    <AppPage title={`Mitglieder: ${workspaceName}`}>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Mitglieder</h2>
        <p className="text-muted text-sm">
          Ein Owner verwaltet jedes Projekt und jeden Teamspace, auch ohne
          Mitglied darin zu sein. Nur ein Owner ernennt oder entfernt Owner.
        </p>
        <ul className="divide-line border-line rounded-box divide-y border">
          {members.map((member) => (
            <li key={member.userId} className="flex flex-col gap-2 p-3 text-sm">
              <span className="break-all">
                {member.name} &lt;{member.email}&gt;
                {member.userId === session.user.id ? " (du)" : ""}
                {member.isOwner && <strong> Owner</strong>}
              </span>
              {member.canChange ? (
                <>
                  <ChangeRoleForm
                    workspaceId={id}
                    userId={member.userId}
                    roleId={member.roleId}
                    roles={roles}
                  />
                  <RemoveMemberForm workspaceId={id} userId={member.userId} />
                </>
              ) : (
                <span className="text-muted">
                  Nur ein Owner kann das ändern.
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-base font-semibold">Hinzufügen</h2>
        <p className="text-muted text-sm">
          Ein bestehendes Konto wird sofort Mitglied. Eine unbekannte Adresse
          erhält eine Einladung, die Mitgliedschaft entsteht bei der Annahme.
        </p>
        <AddMemberForm workspaceId={id} roles={roles} />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Offene Einladungen</h2>
        {invitations.length === 0 ? (
          <p className="text-muted text-sm">Keine.</p>
        ) : (
          <ul className="divide-line border-line rounded-box divide-y border">
            {invitations.map((invitation) => (
              <li key={invitation.id} className="flex flex-col p-3 text-sm">
                <span className="break-all">
                  {invitation.email} ({invitation.roleName})
                </span>
                <span className="text-muted">
                  {invitation.expired
                    ? "abgelaufen"
                    : `gültig bis ${date.format(invitation.expiresAt)}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AppPage>
  );
}
