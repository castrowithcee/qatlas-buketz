import { PlacePage } from "@/app/_ui/app-page";
import { LivePlace } from "@/app/_ui/live-place";
import { TabNav } from "@/app/_ui/tab-nav";
import { filesPath, personalPath } from "@/lib/auth/routes";
import { maxFileBytes } from "@/lib/files/upload";
import { ownProjects } from "../../../../own-workspaces";
import { PersonalHeader } from "./personal-header";
import { requirePersonal } from "./personal";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function PersonalLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; personalId: string }>;
}) {
  const { id, personalId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  const projects = personal.own ? await ownProjects(id) : null;
  const place = { kind: "personal" as const, id: personalId };
  return (
    <LivePlace
      key={personalId}
      accountId={actor.accountId}
      workspaceId={id}
      place={place}
    >
      <PlacePage
        header={
          <PersonalHeader
            workspaceId={id}
            personal={{
              id: personalId,
              name: personal.name,
              canEdit: personal.canEdit,
              canManage: personal.canManage,
              own: personal.own,
            }}
            maxFileBytes={maxFileBytes()}
            canAddProjects={projects?.canCreate ?? false}
          />
        }
        tabs={
          <TabNav
            label="Bereiche des persönlichen Bereichs"
            className="px-4 md:px-6"
            items={[
              { title: "Übersicht", href: personalPath(id, personalId) },
              { title: "Dateien", href: filesPath(id, place) },
            ]}
          />
        }
      >
        {children}
      </PlacePage>
    </LivePlace>
  );
}
