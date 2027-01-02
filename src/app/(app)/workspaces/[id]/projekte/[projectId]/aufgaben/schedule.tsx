"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Notice } from "@/app/_ui/form";
import type { ScheduleOptions } from "@/lib/tasks/schedule";
import { DatesSheet } from "./dates-sheet";
import { isSame, moving, useBars } from "./schedule-bars";
import {
  ScheduleContext,
  type Schedule,
  type ScheduleTask,
} from "./schedule-context";
import { changeDates, changeLink } from "./schedule-request";

const TURNED =
  "Diese Aufgabe beginnt nach ihrer Deadline oder läge außerhalb des Kalenders. Ändere ihre Termine im Menü unter „Termin ändern“.";

/**
 * Around a Gantt chart: moves and connects its tasks by the rule of the view. Sheet and messages live
 * here and not in the rows, which go with the tasks.
 */
export function ScheduleProvider({
  workspaceId,
  tasks,
  rule,
  skipWeekends,
  timeZone,
  children,
}: ScheduleOptions & {
  workspaceId: string;
  /** By id. */
  tasks: Record<string, ScheduleTask>;
  children: ReactNode;
}) {
  const { moves, latest } = useBars(tasks);
  const [said, setSaid] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  const [asked, setAsked] = useState<string | null>(null);

  const value = useMemo((): Schedule => {
    const options = { rule, skipWeekends, timeZone };
    const addressOf = (id: string, projectId: string) => ({
      workspaceId,
      projectId,
      taskId: id,
    });
    const refuse = (text: string) => setSaid({ tone: "error", text });

    const { look, move } = moving(
      tasks,
      moves,
      latest,
      async (task, version, dates) => {
        const answer = await changeDates(addressOf(task.id, task.projectId), {
          version,
          rule,
          skipWeekends,
          ...(!isSame(task.planned, dates.planned) && {
            planned: dates.planned,
          }),
          ...(!isSame(task.deadline, dates.deadline) && {
            deadline: dates.deadline,
          }),
        });
        if (answer.status === "refused") {
          refuse(answer.message);
          return null;
        }
        if (!answer.undo) setSaid({ tone: "info", text: answer.message });
        return answer.version;
      },
    );

    return {
      tasks,
      options,
      moves,
      look,
      move(seen, dates) {
        if (move(seen, dates)) setSaid(null);
      },
      async link(taskId, blockerId, isAdded) {
        setSaid(null);
        const { projectId } = tasks[taskId]!;
        const answer = await changeLink(
          addressOf(taskId, projectId),
          blockerId,
          isAdded,
        );
        if (answer.status === "refused") refuse(answer.message);
      },
      ask(id) {
        setSaid(null);
        setAsked(id);
      },
      turned: TURNED,
      refuse,
    };
  }, [workspaceId, tasks, rule, skipWeekends, timeZone, moves, latest]);

  const task = asked === null ? undefined : tasks[asked];
  return (
    <>
      {said && (
        <div className="bg-bg rounded-box sticky top-(--top-bar) z-10">
          <Notice tone={said.tone}>{said.text}</Notice>
        </div>
      )}
      <ScheduleContext value={value}>{children}</ScheduleContext>
      {task && (
        <DatesSheet
          key={task.id}
          task={task}
          options={value.options}
          onSave={(change) =>
            changeDates(
              { workspaceId, projectId: task.projectId, taskId: task.id },
              { rule, skipWeekends, ...change },
            )
          }
          onClose={() => setAsked(null)}
        />
      )}
    </>
  );
}
