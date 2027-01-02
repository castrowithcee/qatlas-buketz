import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { CATALOG_AREAS, workspaceCatalogsPath } from "@/lib/auth/routes";
import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs, LISTED_CATALOGS } from "@/lib/catalogs";
import { listEntryLists, type EntryList } from "@/lib/catalogs/lists";
import type { ListedCatalog } from "@/lib/catalogs/rules";
import { listProjects } from "@/lib/projects";
import { listSynonymsPage } from "@/lib/search/synonyms";
import { AREAS } from "../areas";
import { CatalogScreen } from "../catalog-screen";

type Props = { params: Promise<{ id: string; bereich: string }> };

const areaOf = (name: string) => CATALOG_AREAS.find((area) => area === name);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const area = areaOf((await params).bereich);
  return { title: `${area ? AREAS[area].title : "Kataloge"} – Qatlas One` };
}

/** All of them, page by page. */
async function allLists(
  actor: Actor,
  workspaceId: string,
  catalog: ListedCatalog,
): Promise<EntryList[]> {
  const lists: EntryList[] = [];
  let after: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof listEntryLists>> =
      await listEntryLists(actor, workspaceId, catalog, { limit: 200, after });
    if (!page) notFound();
    lists.push(...page.items);
    after = page.next;
  } while (after);
  return lists;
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
  const listed = LISTED_CATALOGS.filter((catalog) =>
    AREAS[area].catalogs.includes(catalog),
  );
  const lists = Object.fromEntries(
    await Promise.all(
      listed.map(async (catalog) => [
        catalog,
        await allLists(actor, id, catalog),
      ]),
    ),
  );
  const projects = listed.length > 0 ? await listProjects(actor, id) : [];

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
      lists={lists}
      projects={projects.map((project) => ({
        id: project.id,
        name: project.name,
        archived: project.archived,
        // Only who manages a project is told who may share.
        canManage: project.sharing !== null,
      }))}
    />
  );
}
