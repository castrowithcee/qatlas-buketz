import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { CATALOG_AREAS, workspaceCatalogsPath } from "@/lib/auth/routes";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { listSynonymsPage } from "@/lib/search/synonyms";
import { AREAS } from "../areas";
import { CatalogScreen } from "../catalog-screen";

type Props = { params: Promise<{ id: string; bereich: string }> };

const areaOf = (name: string) => CATALOG_AREAS.find((area) => area === name);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const area = areaOf((await params).bereich);
  return { title: `${area ? AREAS[area].title : "Kataloge"} – Qatlas One` };
}

export default async function CatalogAreaPage({ params }: Props) {
  const { id, bereich } = await params;
  await requireSession();
  // Page types became labels.
  if (bereich === "seitentypen") {
    redirect(workspaceCatalogsPath(id, "etiketten"));
  }
  const area = areaOf(bereich);
  const actor = await getSessionActor(await headers());
  // Without membership in the workspace the page does not exist for this account.
  const data = area && actor && (await getWorkspaceCatalogs(actor, id));
  if (!data) notFound();
  const synonyms =
    area === "synonyme"
      ? await listSynonymsPage(actor, id, { limit: null, after: null })
      : { items: [] };
  if (!synonyms) notFound();

  return (
    <CatalogScreen
      area={area}
      workspaceId={id}
      denied={data.denied}
      catalogs={Object.fromEntries(
        AREAS[area].catalogs.map((catalog) => [
          catalog,
          data.catalogs[catalog],
        ]),
      )}
      synonyms={synonyms.items}
    />
  );
}
