import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { PAGE_TREE_CLOSED_COOKIE } from "@/app/_ui/device-prefs";
import { PageTreePanel } from "@/app/_ui/page-tree-panel";
import { pageCreation, topPages } from "@/app/_ui/place-pages";
import { requirePersonal } from "../personal";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function PersonalPagesLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; personalId: string }>;
}) {
  const { id, personalId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  const [creation, first, jar] = await Promise.all([
    pageCreation(actor, "personal", personalId),
    topPages(actor, "personal", personalId),
    cookies(),
  ]);
  if (!creation || !first) notFound();
  return (
    <PageTreePanel
      workspaceId={id}
      place={{ kind: "personal", id: personalId, name: personal.name }}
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
