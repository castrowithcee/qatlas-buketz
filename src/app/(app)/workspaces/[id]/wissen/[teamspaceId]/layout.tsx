import { PlacePage } from "@/app/_ui/app-page";
import { LivePlace } from "@/app/_ui/live-place";
import { TabNav } from "@/app/_ui/tab-nav";
import {
  filesPath,
  placeBoardsPath,
  placeChatPath,
  placeSettingsPath,
  teamspacePath,
} from "@/lib/auth/routes";
import { getPlaceChat } from "@/lib/chat";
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
  const place = { kind: "teamspace" as const, id: teamspaceId };
  const [members, chat] = await Promise.all([
    listTeamspaceMembers(actor, teamspaceId),
    getPlaceChat(actor, place),
  ]);

  return (
    <LivePlace
      key={teamspaceId}
      accountId={actor.accountId}
      workspaceId={id}
      place={place}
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
        tabs={
          <TabNav
            label="Bereiche des Teamspace"
            className="px-4 md:px-6"
            items={[
              { title: "Seiten", href: teamspacePath(id, teamspaceId) },
              { title: "Boards", href: placeBoardsPath(id, place) },
              { title: "Dateien", href: filesPath(id, place) },
              ...(chat?.channel
                ? [{ title: "Chat", href: placeChatPath(id, place) }]
                : []),
              {
                title: "Einstellungen",
                href: placeSettingsPath(id, place),
                icon: "settings",
              },
            ]}
          />
        }
      >
        {children}
      </PlacePage>
    </LivePlace>
  );
}
