import { LEVEL_NAMES } from "@/app/_ui/apps/level-names";
import type { IconName } from "@/app/_ui/icons";
import type {
  AccessCounts,
  AccessLink,
  AccessOfPerson,
  AccessPlace,
  AccessWay,
} from "@/lib/access";
import {
  baseAppsPath,
  basePath,
  placeSettingsPath,
  projectPath,
  teamspacePath,
  type AccessView,
} from "@/lib/auth/routes";

export const ACCESS_VIEWS: { id: AccessView; name: string }[] = [
  { id: "personen", name: "Personen" },
  { id: "orte", name: "Orte" },
  { id: "externe", name: "Externe" },
  { id: "links", name: "Öffentliche Links" },
];

export const MAX_SEARCH = 200;

/** What the address asks for; anything unknown is the usual view. */
export function readAccessQuery(
  params: Record<string, string | string[] | undefined>,
) {
  const one = (name: string) => {
    const value = params[name];
    return typeof value === "string" ? value : "";
  };
  return {
    view:
      ACCESS_VIEWS.find(({ id }) => id === one("sicht"))?.id ??
      ("personen" as AccessView),
    search: one("suche").trim().slice(0, MAX_SEARCH),
    person: one("person"),
  };
}

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString("de-DE")} ${n === 1 ? one : many}`;

export const personCount = (n: number) => count(n, "Person", "Personen");
export const agentCount = (n: number) => count(n, "Agent", "Agents");
export const guestCount = (n: number) => count(n, "Gast", "Gäste");

/** Apps count as places, pages that are shared on their own stand beside them. */
export function accessCount({
  placeCount,
  appCount,
  pageCount,
}: AccessCounts): string {
  const places = count(placeCount + appCount, "Ort", "Orte");
  return pageCount > 0
    ? `${places}, ${count(pageCount, "Seite", "Seiten")}`
    : places;
}

/** The same for everybody without anything to show: it says nothing about why. */
export const NO_ACCESS = "Keine Zugänge angezeigt.";

export const HIDES_PLACES =
  "Orte, für die du keine Berechtigung hast, fehlen hier.";

export const hiddenPlacesText = (n: number) =>
  `${count(n, "weiterer Ort", "weitere Orte")}: Keine Berechtigung`;

export const roleText = (kind: AccessOfPerson["kind"], role: string) =>
  kind === "app" && (role === "view" || role === "edit")
    ? LEVEL_NAMES[role]
    : role;

function wayText({ kind, group }: AccessWay): string {
  if (kind === "direct") return "Direkt";
  if (kind === "owner") return "Als Owner";
  const name = `„${group?.name}“`;
  return kind === "lead" ? `Leitung der Gruppe ${name}` : `Gruppe ${name}`;
}

/** Through what the strongest role comes, and what else there is. */
export function waysText(
  kind: AccessOfPerson["kind"],
  { via, besides }: { via: AccessWay[]; besides: AccessWay[] },
) {
  return {
    via: [...new Set(via.map(wayText))]
      .map((text, at) => (at ? text.replace(/^Als /, "als ") : text))
      .join(", "),
    besides: besides.length
      ? `außerdem ${besides
          .map(
            (way) =>
              `${wayText(way).replace(/^Direkt$/, "direkt")}: ${roleText(kind, way.role)}`,
          )
          .join(", ")}`
      : "",
  };
}

export const KIND_ICONS: Record<
  AccessOfPerson["kind"] | AccessLink["kind"],
  IconName
> = {
  project: "projects",
  teamspace: "knowledge",
  base: "database",
  app: "appWindow",
  page: "page",
  board: "layers",
};

const KIND_NAMES = {
  project: "Projekt",
  teamspace: "Teamspace",
  base: "Base",
} as const;

export const placeKindText = ({ kind, base }: AccessPlace) =>
  kind === "app" ? `App in ${base?.name}` : KIND_NAMES[kind];

/** Where the access of a place or app is changed. Only for whoever may, see canManage. */
export function changeAccessPath(
  workspaceId: string,
  { kind, id, base, canManage }: AccessPlace,
): string | undefined {
  if (!canManage) return undefined;
  if (kind !== "app") {
    return placeSettingsPath(workspaceId, { kind, id }, "/personen");
  }
  return base ? baseAppsPath(workspaceId, base.id) : undefined;
}

/** Where an entry of a person leads; a shared page has no link of its own. */
export function entryPath(
  workspaceId: string,
  { kind, id, place }: AccessOfPerson,
): string | undefined {
  if (kind === "page") return undefined;
  if (kind === "app") {
    return place ? baseAppsPath(workspaceId, place.id) : undefined;
  }
  return { project: projectPath, teamspace: teamspacePath, base: basePath }[
    kind
  ](workspaceId, id);
}

export function entryText({ kind, place, subpages }: AccessOfPerson): string {
  if (kind === "app") return `App in ${place?.name}`;
  if (kind !== "page") return KIND_NAMES[kind];
  return `Seite in ${place?.name}${subpages ? ", mit Unterseiten" : ""}`;
}

export function linkText(
  link: AccessLink,
  date: (value: string) => string,
): string {
  const since = `seit ${date(link.createdOn)}`;
  if (link.kind === "board") {
    const what = link.mayDraw ? "Mitzeichnen" : "Nur ansehen";
    return `Board in ${link.place.name}, ${what}${link.expiresAt ? ` bis ${date(link.expiresAt)}` : ""}, ${since}`;
  }
  const what = {
    page: `Seite in ${link.place.name}`,
    teamspace: `Teamspace, ${count(link.pageCount ?? 0, "Seite", "Seiten")}`,
    app: `App in ${link.place.name}`,
  }[link.kind];
  return `${what}, ${since}`;
}
