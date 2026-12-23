import type { ReactNode } from "react";
import type { Actor } from "@/lib/auth/actor";
import { placeSettingsPath } from "@/lib/auth/routes";
import type { PagePlace } from "@/lib/pages";
import { hasPlacePermission } from "@/lib/permissions";
import { TabNav } from "./tab-nav";

type PlaceSetting = {
  title: string;
  /** What follows the address of the settings. The first one is that address itself. */
  page: string;
  /** Missing: every kind of place has it. */
  only?: PagePlace["kind"];
  /** Missing: whoever sees the place sees it, and its page shows what may be changed. */
  needs?: "edit" | "manage";
};

/** Every page of the settings of a project or teamspace. Each page checks the right itself, too. */
const PLACE_SETTINGS: readonly PlaceSetting[] = [
  { title: "Allgemein", page: "" },
  { title: "Personen und Gruppen", page: "/personen" },
  { title: "Felder", page: "/felder", only: "project" },
  { title: "Webhooks", page: "/webhooks", only: "project", needs: "manage" },
  { title: "Export", page: "/export" },
  {
    title: "Aufgaben importieren",
    page: "/import",
    only: "project",
    needs: "edit",
  },
  { title: "Seiten importieren", page: "/seiten-import", needs: "edit" },
  { title: "Papierkorb", page: "/papierkorb", only: "project", needs: "edit" },
];

/** The tabs of the settings of a place around one of their pages. Not an access barrier. */
export async function PlaceSettings({
  actor,
  workspaceId,
  place,
  children,
}: {
  actor: Actor;
  workspaceId: string;
  place: PagePlace;
  children: ReactNode;
}) {
  const [edit, manage] = await Promise.all([
    hasPlacePermission(place.kind, actor, place.id, "project.edit"),
    hasPlacePermission(place.kind, actor, place.id, "project.manage"),
  ]);
  const may = { edit, manage };
  return (
    <div data-flush className="flex min-w-0 flex-col">
      <TabNav
        label="Einstellungen"
        isBelow
        className="px-4 md:px-6"
        items={PLACE_SETTINGS.filter(
          ({ only, needs }) =>
            (!only || only === place.kind) && (!needs || may[needs]),
        ).map(({ title, page }) => ({
          title,
          href: placeSettingsPath(workspaceId, place, page),
        }))}
      />
      <div className="flex w-full max-w-3xl min-w-0 flex-col gap-7 p-4 md:px-6">
        {children}
      </div>
    </div>
  );
}
