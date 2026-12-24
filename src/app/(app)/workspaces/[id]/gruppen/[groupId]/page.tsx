import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { placeSettingsPath, workspaceGroupsPath } from "@/lib/auth/routes";
import { getGroup, listGroupMembers, listGroupOverview } from "@/lib/groups";
import { listMembers } from "@/lib/workspaces/members";
import {
  AddGroupMemberButton,
  GroupMemberTable,
  GroupMenu,
  GroupPlaceTable,
} from "../group-tables";
import { requireGroups } from "../load";

export const metadata: Metadata = { title: "Gruppe – Buketz" };

const KINDS = { project: "Projekt", teamspace: "Teamspace", base: "Base" };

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
  const places =
    (await listGroupOverview(actor, id)).get(groupId)?.places ?? [];
  const workspace = canManage ? await listMembers(await headers(), id) : null;
  const inGroup = new Set(members.items.map((member) => member.userId));
  const ref = { workspaceId: id, groupId };
  const candidates =
    workspace?.status === "ok"
      ? workspace.members
          .filter((member) => !inGroup.has(member.userId))
          .map((member) => ({
            id: member.userId,
            name: `${member.name} <${member.email}>`,
          }))
      : null;
  const edit = {
    ...ref,
    version: group.version,
    name: group.name,
    description: group.description,
  };
  const list = { href: workspaceGroupsPath(id), label: "Gruppen" };

  return (
    <AppPage
      title={group.name}
      crumb={list}
      back={list}
      menu={canManage && <GroupMenu {...edit} />}
      action={
        candidates && <AddGroupMemberButton {...ref} candidates={candidates} />
      }
    >
      {group.description && (
        <p className="text-sm wrap-anywhere whitespace-pre-line">
          {group.description}
        </p>
      )}
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Mitglieder</h2>
        <p className="text-muted text-sm">
          Wer die Gruppe leitet, verwaltet alle Orte, für die die Gruppe
          verantwortlich ist.
        </p>
        {members.items.length === 0 ? (
          <p className="text-muted text-sm">Noch keine Mitglieder.</p>
        ) : (
          <GroupMemberTable
            {...ref}
            accountId={session.user.id}
            canManage={canManage}
            members={members.items.map(({ userId, ...member }) => ({
              id: userId,
              ...member,
            }))}
          />
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Rollen an Orten</h2>
        <p className="text-muted text-sm">
          Eine Rolle gibst, änderst und entziehst du am Ort unter „Personen und
          Gruppen“.
        </p>
        {places.length === 0 ? (
          <p className="text-muted text-sm">Keine.</p>
        ) : (
          <GroupPlaceTable
            places={places.map((place) => ({
              id: place.id,
              name: place.name,
              kind: KINDS[place.kind],
              role: place.responsible
                ? `${place.roleName}, verantwortlich`
                : place.roleName,
              href:
                place.kind === "base"
                  ? null
                  : placeSettingsPath(
                      id,
                      { kind: place.kind, id: place.id },
                      "/personen",
                    ),
            }))}
          />
        )}
      </section>
    </AppPage>
  );
}
