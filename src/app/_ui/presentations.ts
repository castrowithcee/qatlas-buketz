import type { IconName } from "@/app/_ui/icons";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import type { Presentation } from "@/lib/views/rules";

/** Of any page with views, whichever of them it offers. */
export type AnyPresentation = Presentation | BaseViewPresentation;

export const PRESENTATION: Record<
  AnyPresentation,
  { name: string; icon: IconName }
> = {
  list: { name: "Liste", icon: "bullets" },
  board: { name: "Kanban", icon: "columns" },
  table: { name: "Tabelle", icon: "table" },
  calendar: { name: "Kalender", icon: "calendarDays" },
  gantt: { name: "Gantt", icon: "gantt" },
  gallery: { name: "Galerie", icon: "layoutGrid" },
  chart: { name: "Diagramm", icon: "chartColumn" },
};

/** How the address of a page names the open view and its presentation. */
export const VIEW_PARAM = "ansicht";
export const PRESENTATION_PARAM = "darstellung";
export const PRESENTATION_VALUES: Record<AnyPresentation, string> = {
  list: "liste",
  board: "kanban",
  table: "tabelle",
  calendar: "kalender",
  gantt: "gantt",
  gallery: "galerie",
  chart: "diagramm",
};

/** What an address asks for, before anything is known of the page. */
export const askedView = (params: URLSearchParams) => ({
  view: params.get(VIEW_PARAM)?.toLowerCase(),
  presentation: (Object.keys(PRESENTATION_VALUES) as AnyPresentation[]).find(
    (one) => PRESENTATION_VALUES[one] === params.get(PRESENTATION_PARAM),
  ),
});
