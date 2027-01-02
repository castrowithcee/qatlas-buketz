import type { ReactNode } from "react";
import type { Actor } from "@/lib/auth/actor";
import { placeSettingsPath } from "@/lib/auth/routes";
import { hasPlacePermission, type TeamPlaceKind } from "@/lib/permissions";
import { PLACE_SETTINGS_CONTENT } from "./page-loading/bones";
import { LoadingSpot } from "./page-loading/spot";
import { TabNav } from "./tab-nav";

type PlaceSetting = {
  title: string;
  /** What follows the address of the settings. The first one is that address itself. */
  page: string;
  /** Missing: every kind of place has it. */
  only?: readonly TeamPlaceKind[];
  /** Missing: whoever sees the place sees it, and its page shows what may be changed. */
  needs?: "edit" | "manage";
};

/** Every page of the settings of a place. Each page checks the right itself, too. */
const PLACE_SETTINGS: readonly PlaceSetting[] = [
  { title: "Allgemein", page: "" },
  { title: "Personen und Gruppen", page: "/personen" },
  { title: "Agents", page: "/agents", only: ["project"], needs: "manage" },
  { title: "Felder", page: "/felder", only: ["project"] },
  { title: "Anweisungen", page: "/anweisungen", only: ["project"] },
  { title: "Regeln", page: "/regeln", only: ["project"], needs: "manage" },
  {
    title: "Webhooks",
    page: "/webhooks",
    only: ["project", "base"],
    needs: "manage",
  },
  { title: "Export", page: "/export" },
  {
    title: "Aufgaben importieren",
    page: "/import",
    only: ["project"],
    needs: "edit",
  },
  { title: "Importieren", page: "/import", only: ["base"], needs: "edit" },
  {
    title: "Seiten importieren",
    page: "/seiten-import",
    only: ["project", "teamspace"],
    needs: "edit",
  },
  {
    title: "Papierkorb",
    page: "/papierkorb",
    only: ["project"],
    needs: "edit",
  },
];

/** The tabs of the settings of a place around one of their pages. Not an access barrier. */
export async function PlaceSettings({
  actor,
  workspaceId,
  place,
  peopleOnly = false,
  children,
}: {
  actor: Actor;
  workspaceId: string;
  place: { kind: TeamPlaceKind; id: string };
  /** A project or base in a personal area has no groups. */
  peopleOnly?: boolean;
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
          ({ only, needs, page }) =>
            (!only || only.includes(place.kind)) &&
            (!needs || may[needs]) &&
            // No agent of the workspace reaches a personal area.
            !(peopleOnly && page === "/agents"),
        ).map(({ title, page }) => ({
          title: peopleOnly && page === "/personen" ? "Personen" : title,
          href: placeSettingsPath(workspaceId, place, page),
        }))}
      />
      <LoadingSpot
        level="part"
        path={placeSettingsPath(workspaceId, place)}
        isBelow
      />
      <div className={PLACE_SETTINGS_CONTENT}>{children}</div>
    </div>
  );
}
