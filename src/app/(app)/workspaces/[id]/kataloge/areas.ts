import type { CatalogArea } from "@/lib/auth/routes";
import type { Catalog } from "@/lib/catalogs/rules";

/** What each page of the catalogs shows. */
export const AREAS: Record<
  CatalogArea,
  { title: string; catalogs: Catalog[] }
> = {
  status: {
    title: "Status und Typen",
    catalogs: ["statuses", "task-types", "project-statuses"],
  },
  etiketten: { title: "Etiketten", catalogs: ["labels"] },
  seitentypen: { title: "Seitentypen", catalogs: ["page-types"] },
  synonyme: { title: "Synonyme", catalogs: [] },
};
