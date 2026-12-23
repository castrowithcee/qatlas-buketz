import { PlacePage } from "@/app/_ui/app-page";
import { LivePlace } from "@/app/_ui/live-place";
import { listTeamspaceMembers } from "@/lib/teamspaces";
import { requireTeamspace } from "./teamspace";
import { TeamspaceHeader } from "./teamspace-header";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function TeamspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  const members = await listTeamspaceMembers(actor, teamspaceId);

  return (
    <LivePlace
      key={teamspaceId}
      accountId={actor.accountId}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId }}
    >
      <PlacePage
        header={
          <TeamspaceHeader
            workspaceId={id}
            teamspace={{
              id: teamspaceId,
              name: teamspace.name,
              version: teamspace.version,
              archived: teamspace.archived,
            }}
            canManage={members.status === "ok" && members.canManage}
            canEdit={teamspace.canEdit}
          />
        }
      >
        {children}
      </PlacePage>
    </LivePlace>
  );
}
