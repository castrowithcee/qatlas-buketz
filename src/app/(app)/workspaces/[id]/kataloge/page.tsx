import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { CATALOG_AREAS, workspaceCatalogsPath } from "@/lib/auth/routes";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { AppPage } from "@/app/_ui/app-page";
import { AREAS } from "./areas";
import { ToArea } from "./to-area";

export const metadata: Metadata = { title: "Kataloge – Buketz" };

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
    <AppPage title="Kataloge">
      <ToArea workspaceId={id} />
      <noscript>
        <ul>
          {CATALOG_AREAS.map((area) => (
            <li key={area}>
              <Link
                href={workspaceCatalogsPath(id, area)}
                className="min-h-target flex items-center underline"
              >
                {AREAS[area].title}
              </Link>
            </li>
          ))}
        </ul>
      </noscript>
    </AppPage>
  );
}
