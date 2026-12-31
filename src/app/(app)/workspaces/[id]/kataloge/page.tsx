import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { AppPage } from "@/app/_ui/app-page";
import { CATALOGS_TITLE, CatalogTabs } from "./catalog-tabs";
import { ToArea } from "./to-area";

export const metadata: Metadata = { title: "Kataloge – Qatlas One" };

export default async function CatalogsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  // Without membership in the workspace the page does not exist for this account.
  if (!actor || !(await getWorkspaceCatalogs(actor, id))) notFound();

  return (
    <AppPage title={CATALOGS_TITLE}>
      <CatalogTabs workspaceId={id} />
      <ToArea workspaceId={id} />
    </AppPage>
  );
}
