import {
  CATALOG_AREAS,
  workspaceCatalogsPath,
  workspaceFieldsPath,
} from "@/lib/auth/routes";
import { TabNav } from "@/app/_ui/tab-nav";
import { AREAS } from "./areas";

export const CATALOGS_TITLE = "Felder und Kataloge";

/** Between the fields and the catalogs, which are one area with a page each. */
export const CatalogTabs = ({ workspaceId }: { workspaceId: string }) => (
  <TabNav
    label={CATALOGS_TITLE}
    items={[
      { title: "Felder", href: workspaceFieldsPath(workspaceId) },
      ...CATALOG_AREAS.map((area) => ({
        title: AREAS[area].title,
        href: workspaceCatalogsPath(workspaceId, area),
      })),
    ]}
  />
);
