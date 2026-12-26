import { useLayoutEffect, useRef, useState } from "react";
import type { ScheduleDates } from "@/lib/tasks/schedule";
import type { Schedule, ScheduleTask, Seen } from "./schedule-context";
import { createMoves, type Moves } from "./schedule-moves";

export const isSame = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

type Tasks = Record<string, ScheduleTask>;

/** Holds bars where they were moved to until the page shows them there. */
export function useBars(tasks: Tasks) {
  const [moves] = useState(createMoves);
  const latest = useRef(tasks);
  useLayoutEffect(() => {
    latest.current = tasks;
    moves.arrived(tasks);
  }, [tasks, moves]);
  return { moves, latest };
}

/** Looking at bars and moving them, for a Schedule. `send` answers with the new version, or null when it was refused. */
export function moving(
  tasks: Tasks,
  moves: Moves,
  /** The tasks the page shows by the time of an answer. */
  latest: { readonly current: Tasks },
  send: (
    task: ScheduleTask,
    version: number,
    dates: ScheduleDates,
  ) => Promise<number | null>,
): Pick<Schedule, "look"> & {
  /** False when the bar stands there already. */
  move: (...change: Parameters<Schedule["move"]>) => boolean;
} {
  async function follow({ task, version }: Seen, dates: ScheduleDates) {
    const base = await version;
    // What this one builds on was refused, and that was said.
    return base === null ? null : send(task, base, dates);
  }
  return {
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
      if (isSame({ planned, deadline }, dates)) return false;
      void moves.hold(id, dates, follow(seen, dates), () => latest.current);
      return true;
    },
  };
}
