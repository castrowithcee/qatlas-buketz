import type { IconName } from "@/app/_ui/icons";
import type { Presentation } from "@/lib/views/rules";

export const PRESENTATION: Record<
  Presentation,
  { name: string; icon: IconName }
> = {
  list: { name: "Liste", icon: "bullets" },
  board: { name: "Kanban", icon: "columns" },
  table: { name: "Tabelle", icon: "table" },
  calendar: { name: "Kalender", icon: "calendarDays" },
  gantt: { name: "Gantt", icon: "gantt" },
};
