import { PageTreePanel } from "@/app/_ui/page-tree-panel";
import { pageCreation } from "@/app/_ui/place-pages";
import { requireTeamspace } from "../teamspace";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function TeamspacePagesLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  const creation = await pageCreation(actor, "teamspace", teamspaceId);
  return (
    <PageTreePanel
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId, name: teamspace.name }}
      canEdit={teamspace.canEdit}
      canShare={creation?.canShare ?? false}
      // On wide screens the sidebar has it.
      column={null}
    >
      {children}
    </PageTreePanel>
  );
}
