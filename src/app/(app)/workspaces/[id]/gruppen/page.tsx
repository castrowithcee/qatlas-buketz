import type { Metadata } from "next";
import { AppPage } from "@/app/_ui/app-page";
import { workspaceGroupsPath } from "@/lib/auth/routes";
import { listGroupOverview } from "@/lib/groups";
import { GroupList, NewGroupButton } from "./group-tables";
import { requireGroups } from "./load";

export const metadata: Metadata = { title: "Gruppen – Qatlas One" };

export default async function GroupsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { page, actor, canManage } = await requireGroups(id);
  const overview = await listGroupOverview(actor, id);

  return (
    <AppPage
      title="Gruppen"
      action={canManage && <NewGroupButton workspaceId={id} />}
    >
      <p className="text-muted text-sm">
        Eine Gruppe bekommt an einem Projekt oder Teamspace eine Rolle, und ihre
        Mitglieder haben sie, solange sie dazugehören.
      </p>
      {page.items.length === 0 ? (
        <p className="text-muted text-sm">Noch keine Gruppen.</p>
      ) : (
        <GroupList
          workspaceId={id}
          canManage={canManage}
          groups={page.items.map((group) => ({
            id: group.id,
            name: group.name,
            description: group.description,
            version: group.version,
            members: group.memberCount,
            leads: overview.get(group.id)?.leads ?? [],
            places: overview.get(group.id)?.places.length ?? 0,
            href: `${workspaceGroupsPath(id)}/${group.id}`,
          }))}
        />
      )}
    </AppPage>
  );
}
