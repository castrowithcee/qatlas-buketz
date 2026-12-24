"use client";

import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Notice } from "@/app/_ui/form";
import type { ScheduleDates, ScheduleOptions } from "@/lib/tasks/schedule";
import { DatesSheet } from "./dates-sheet";
import {
  ScheduleContext,
  type Schedule,
  type ScheduleTask,
  type Seen,
} from "./schedule-context";
import { createMoves } from "./schedule-moves";
import { changeDates, changeLink } from "./schedule-request";

const isSame = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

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
  const [moves] = useState(createMoves);
  const [said, setSaid] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const latest = useRef(tasks);
  useLayoutEffect(() => {
    latest.current = tasks;
    moves.arrived(tasks);
  }, [tasks, moves]);

  const value = useMemo((): Schedule => {
    const options = { rule, skipWeekends, timeZone };
    const addressOf = (id: string, projectId: string) => ({
      workspaceId,
      projectId,
      taskId: id,
    });
    const refuse = (text: string) => setSaid({ tone: "error", text });

    async function send({ task, version }: Seen, dates: ScheduleDates) {
      const base = await version;
      // What this one builds on was refused, and that was said.
      if (base === null) return null;
      const answer = await changeDates(addressOf(task.id, task.projectId), {
        version: base,
        rule,
        skipWeekends,
        ...(!isSame(task.planned, dates.planned) && { planned: dates.planned }),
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
    }

    return {
      tasks,
      options,
      moves,
      look(id) {
        const task = tasks[id]!;
        const held = moves.pending(id);
        return held
          ? {
              task: { ...task, ...held.dates },
              version: held.reached ?? held.version,
            }
          : { task, version: task.version };
      },
      move(seen, dates) {
        const { id, planned, deadline } = seen.task;
        if (isSame({ planned, deadline }, dates)) return;
        setSaid(null);
        void moves.hold(id, dates, send(seen, dates), () => latest.current);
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
      refuse,
    };
  }, [workspaceId, tasks, rule, skipWeekends, timeZone, moves]);

  const task = asked === null ? undefined : tasks[asked];
  return (
    <>
      {said && (
        <div className="bg-bg rounded-box sticky top-0 z-10">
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
