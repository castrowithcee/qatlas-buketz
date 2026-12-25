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
