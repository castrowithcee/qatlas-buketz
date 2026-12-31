import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { readPeopleList, type SearchParams } from "@/app/_ui/people-list";
import { MorePeople, PeopleListSearch } from "@/app/_ui/people-list-search";
import { placeSettingsPath, workspaceGroupsPath } from "@/lib/auth/routes";
import { getGroup, listGroupMembers, listGroupOverview } from "@/lib/groups";
import { AddGroupPeople } from "../group-forms";
import { GroupMemberList, GroupMenu, GroupPlaceList } from "../group-tables";
import { requireGroups } from "../load";

export const metadata: Metadata = { title: "Gruppe – Qatlas One" };

const KINDS = { project: "Projekt", teamspace: "Teamspace", base: "Base" };

export default async function GroupPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; groupId: string }>;
  searchParams: SearchParams;
}) {
  const { id, groupId } = await params;
  const { session, actor, canManage } = await requireGroups(id, 1);
  const group = await getGroup(actor, id, groupId);
  const { shown, ...query } = {
    ...(await readPeopleList(searchParams)),
    roleId: null,
    groupId: null,
  };
  const members =
    group &&
    (await listGroupMembers(actor, id, groupId, {
      limit: shown,
      after: null,
      search: query.text,
    }));
  if (!group || !members) notFound();
  const places =
    (await listGroupOverview(actor, id)).get(groupId)?.places ?? [];
  const ref = { workspaceId: id, groupId };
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
    >
      {group.description && (
        <p className="text-sm wrap-anywhere whitespace-pre-line">
          {group.description}
        </p>
      )}
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Personen</h2>
        <p className="text-muted text-sm">
          Wer die Gruppe leitet, verwaltet alle Orte, für die die Gruppe
          verantwortlich ist.
        </p>
        {canManage && <AddGroupPeople {...ref} />}
        <PeopleListSearch what="Personen" query={query} total={members.total} />
        {members.items.length === 0 && !query.text ? (
          <p className="text-muted text-sm">Noch keine Personen.</p>
        ) : (
          <GroupMemberList
            {...ref}
            accountId={session.user.id}
            canManage={canManage}
            members={members.items.map(({ userId, ...member }) => ({
              id: userId,
              ...member,
            }))}
          />
        )}
        <MorePeople
          what="Personen"
          query={query}
          count={members.items.length}
          total={members.total}
        />
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Zugriff auf Orte</h2>
        <p className="text-muted text-sm">
          Eine Rolle gibst, änderst und entziehst du am Ort unter „Personen und
          Gruppen“.
        </p>
        {places.length === 0 ? (
          <p className="text-muted text-sm">Noch kein Zugriff.</p>
        ) : (
          <GroupPlaceList
            places={places.map((place) => ({
              id: place.id,
              name: place.name,
              kind: KINDS[place.kind],
              place: place.kind,
              role: place.responsible
                ? `${place.roleName}, verantwortlich`
                : place.roleName,
              href: placeSettingsPath(id, place, "/personen"),
            }))}
          />
        )}
      </section>
    </AppPage>
  );
}
