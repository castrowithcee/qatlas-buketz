import Link from "next/link";
import { AppPage } from "@/app/_ui/app-page";
import { LivePlace } from "@/app/_ui/live-place";
import { TabNav } from "@/app/_ui/tab-nav";
import { teamspacePath, workspaceTeamspacesPath } from "@/lib/auth/routes";
import { requireTeamspace } from "./teamspace";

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
  const path = teamspacePath(id, teamspaceId);

  return (
    <LivePlace
      key={teamspaceId}
      accountId={actor.accountId}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId }}
    >
      <AppPage title={teamspace.name}>
        <Link
          href={workspaceTeamspacesPath(id)}
          className="min-h-target inline-flex items-center self-start text-sm underline"
        >
          Alle Teamspaces
        </Link>
        {(teamspace.roleName || teamspace.archived) && (
          <p className="text-muted text-sm">
            {[
              teamspace.roleName && `Deine Rolle: ${teamspace.roleName}`,
              teamspace.archived && "Der Teamspace ist archiviert",
            ]
              .filter(Boolean)
              .join(". ")}
          </p>
        )}
        <TabNav
          label="Bereiche des Teamspace"
          items={[
            { title: "Übersicht", href: path },
            { title: "Mitglieder", href: `${path}/mitglieder` },
            { title: "Einstellungen", href: `${path}/einstellungen` },
          ]}
        />
        {children}
      </AppPage>
    </LivePlace>
  );
}
