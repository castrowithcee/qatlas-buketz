import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PlaceGroups } from "@/app/_ui/place-groups";
import { PlaceMemberList } from "@/app/_ui/place-member-list";
import { listTeamspaceMembers } from "@/lib/teamspaces";
import { AddMemberForms, ChangeRoleForm, RemoveMemberForm } from "../../forms";
import { requireTeamspace } from "../teamspace";

export const metadata: Metadata = { title: "Mitglieder – Buketz" };

export default async function TeamspaceMembersPage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { session, actor } = await requireTeamspace(id, teamspaceId);
  const result = await listTeamspaceMembers(actor, teamspaceId);
  if (result.status !== "ok") notFound();
  const { members, roles, canManage } = result;

  return (
    <>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Mitglieder</h2>
        <PlaceMemberList
          members={members}
          roles={roles}
          selfId={session.user.id}
          controls={
            canManage
              ? (member, ownRoleId) => (
                  <>
                    <ChangeRoleForm
                      teamspaceId={teamspaceId}
                      userId={member.userId}
                      roleId={ownRoleId}
                      roles={roles}
                    />
                    <RemoveMemberForm
                      teamspaceId={teamspaceId}
                      userId={member.userId}
                    />
                  </>
                )
              : undefined
          }
        />
      </section>
      {canManage && (
        <section className="flex flex-col gap-4">
          <h2 className="text-base font-semibold">Mitglied hinzufügen</h2>
          <p className="text-muted text-sm">
            Nur Mitglieder des Workspace lassen sich hinzufügen. Vor der
            Bestätigung steht, wer Zugriff erhält.
          </p>
          <AddMemberForms teamspaceId={teamspaceId} />
        </section>
      )}
      <PlaceGroups kind="teamspace" actor={actor} placeId={teamspaceId} />
    </>
  );
}
