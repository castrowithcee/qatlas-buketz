import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { workspaceGroupsPath } from "@/lib/auth/routes";
import { getGroup, listGroupMembers } from "@/lib/groups";
import { listMembers } from "@/lib/workspaces/members";
import {
  AddGroupMemberForm,
  ChangeGroupForm,
  DeleteGroupButton,
  GroupLeadForm,
  RemoveGroupMemberForm,
} from "../group-forms";
import { memberCount, requireGroups } from "../load";

export const metadata: Metadata = { title: "Gruppe – Buketz" };

export default async function GroupPage({
  params,
}: {
  params: Promise<{ id: string; groupId: string }>;
}) {
  const { id, groupId } = await params;
  const { session, actor, canManage } = await requireGroups(id, 1);
  const group = await getGroup(actor, id, groupId);
  const members = group && (await listGroupMembers(actor, id, groupId));
  if (!group || !members) notFound();
  const workspace = canManage ? await listMembers(await headers(), id) : null;
  const inGroup = new Set(members.items.map((member) => member.userId));
  const ref = { workspaceId: id, groupId };

  return (
    <AppPage title={group.name}>
      <Link
        href={workspaceGroupsPath(id)}
        className="min-h-target inline-flex items-center self-start text-sm underline"
      >
        Alle Gruppen
      </Link>
      {group.description && (
        <p className="text-sm wrap-anywhere whitespace-pre-line">
          {group.description}
        </p>
      )}
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Mitglieder</h2>
        <p className="text-muted text-sm">
          {memberCount(members.items.length)}
        </p>
        <p className="text-muted text-sm">
          Wer die Gruppe leitet, verwaltet alle Orte, für die die Gruppe
          verantwortlich ist.
        </p>
        {members.items.length > 0 && (
          <ul className="divide-line border-line rounded-box divide-y border">
            {members.items.map((member) => (
              <li
                key={member.userId}
                className="flex flex-col gap-2 p-3 text-sm"
              >
                <span className="wrap-anywhere">
                  {member.name}
                  {member.email ? ` <${member.email}>` : ""}
                  {member.userId === session.user.id ? " (du)" : ""}
                  {member.external ? " (extern, Gast)" : ""}
                </span>
                {member.lead && (
                  <span className="font-semibold">Leitung der Gruppe</span>
                )}
                {canManage && (
                  <>
                    <GroupLeadForm
                      {...ref}
                      userId={member.userId}
                      name={member.name}
                      lead={member.lead}
                    />
                    <RemoveGroupMemberForm
                      {...ref}
                      userId={member.userId}
                      name={member.name}
                    />
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {canManage && (
        <>
          {workspace?.status === "ok" && (
            <section className="flex flex-col gap-4">
              <h2 className="text-base font-semibold">Mitglied aufnehmen</h2>
              <AddGroupMemberForm
                {...ref}
                candidates={workspace.members
                  .filter((member) => !inGroup.has(member.userId))
                  .map((member) => ({
                    id: member.userId,
                    name: `${member.name} <${member.email}>`,
                  }))}
              />
            </section>
          )}
          <section className="flex flex-col gap-4">
            <h2 className="text-base font-semibold">Gruppe verwalten</h2>
            <ChangeGroupForm
              {...ref}
              version={group.version}
              name={group.name}
              description={group.description}
            />
            <DeleteGroupButton
              {...ref}
              version={group.version}
              name={group.name}
            />
          </section>
        </>
      )}
    </AppPage>
  );
}
