import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { PAGE_TREE_CLOSED_COOKIE } from "@/app/_ui/device-prefs";
import { PageTreePanel } from "@/app/_ui/page-tree-panel";
import { pageCreation, topPages } from "@/app/_ui/place-pages";
import { requireProject } from "../project";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function DocumentationLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  const [creation, first, jar] = await Promise.all([
    pageCreation(actor, "project", projectId),
    topPages(actor, "project", projectId),
    cookies(),
  ]);
  if (!creation || !first) notFound();
  return (
    <PageTreePanel
      workspaceId={id}
      place={{ kind: "project", id: projectId, name: project.name }}
      canEdit={creation.canCreate}
      canShare={creation.canShare}
      column={{
        first,
        isOpen: jar.get(PAGE_TREE_CLOSED_COOKIE)?.value !== "1",
      }}
    >
      {children}
    </PageTreePanel>
  );
}
