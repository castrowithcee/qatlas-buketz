"use client";

import { useMemo, type CSSProperties, type ReactNode } from "react";
import { Icon } from "@/app/_ui/icons";
import type { TaskDate } from "@/lib/tasks/rules";
import type { ScheduleDates } from "@/lib/tasks/schedule";
import { moving, useBars } from "../[projectId]/aufgaben/schedule-bars";
import {
  ScheduleContext,
  type Schedule,
  type ScheduleTask,
} from "../[projectId]/aufgaben/schedule-context";
import { changePeriod } from "../period-request";
import { useProjects, type ProjectRow } from "../project-actions";

const TURNED =
  "Der Zeitraum läge außerhalb des Kalenders. Ändere ihn im Menü unter „Zeitraum ändern“.";

const dayOf = (value: TaskDate | null) =>
  value && "date" in value ? value.date : null;
const periodOf = ({ planned, deadline }: ScheduleDates) => ({
  startDate: dayOf(planned),
  targetDate: dayOf(deadline),
});

/** Around the chart of the projects: moves their bars. */
export function ProjectSchedule({
  projects,
  skipWeekends,
  timeZone,
  children,
}: {
  /** By id, see scheduleProjects. */
  projects: Record<string, ScheduleTask>;
  skipWeekends: boolean;
  timeZone: string;
  children: ReactNode;
}) {
  const { tell } = useProjects();
  const { moves, latest } = useBars(projects);
  const value = useMemo((): Schedule => {
    const refuse = (text: string) => tell({ tone: "error", text });
    const { look, move } = moving(
      projects,
      moves,
      latest,
      async (project, version, dates) => {
        const before = periodOf(project);
        const { startDate, targetDate } = periodOf(dates);
        const answer = await changePeriod({ id: project.id, version }, before, {
          ...(startDate !== before.startDate && { startDate }),
          ...(targetDate !== before.targetDate && { targetDate }),
        });
        if (answer.status === "changed") return answer.version;
        refuse(answer.message);
        return null;
      },
    );
    return {
      tasks: projects,
      options: { rule: "none", skipWeekends, timeZone },
      moves,
      look,
      move(seen, dates) {
        if (move(seen, dates)) tell(null);
      },
      link: null,
      // The rows open the sheet themselves.
      ask: () => {},
      turned: TURNED,
      refuse,
    };
  }, [projects, skipWeekends, timeZone, moves, latest, tell]);
  return <ScheduleContext value={value}>{children}</ScheduleContext>;
}

export function SetPeriod({
  project,
  ...button
}: {
  project: ProjectRow;
  className: string;
  style: CSSProperties;
}) {
  const { askPeriod } = useProjects();
  return (
    <button
      type="button"
      aria-label={`Termin setzen: ${project.name}`}
      onClick={() => askPeriod(project)}
      {...button}
    >
      <Icon name="plus" className="size-3.5" />
      Termin setzen
    </button>
  );
}
