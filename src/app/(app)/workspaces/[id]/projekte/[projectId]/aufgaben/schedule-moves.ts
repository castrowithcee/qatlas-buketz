import type { ScheduleDates } from "@/lib/tasks/schedule";

/**
 * Where bars stand while they are moved and until the page shows it itself. Outside of the state of
 * React, so that only the bar in question renders again on the way.
 */

type Pending = {
  dates: ScheduleDates;
  /** The one the task gets, null when the change was refused. */
  version: Promise<number | null>;
  /** The same once it is known. */
  reached?: number;
};
type Versions = Record<string, { version: number } | undefined>;

export function createMoves() {
  const previews = new Map<string, ScheduleDates>();
  const pending = new Map<string, Pending>();
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of listeners) listener();
  };
  /** Whether the page knows of the change, or of the end of the task. */
  const isShown = (id: string, reached: number, tasks: Versions) =>
    (tasks[id]?.version ?? Infinity) >= reached;

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** By the id of the task; undefined: it stands where its dates say. */
    shown: (id: string): ScheduleDates | undefined =>
      previews.get(id) ?? pending.get(id)?.dates,
    pending: (id: string): Readonly<Pending> | undefined => pending.get(id),

    preview(id: string, dates: ScheduleDates | null) {
      if (dates) previews.set(id, dates);
      else if (!previews.delete(id)) return;
      tell();
    },
    /** Holds the dates that were sent. `tasks` are those the page shows by the time of the answer. */
    async hold(
      id: string,
      dates: ScheduleDates,
      version: Pending["version"],
      tasks: () => Versions,
    ) {
      const own: Pending = { dates, version };
      pending.set(id, own);
      tell();
      const reached = await version;
      // The task was moved on in the meantime.
      if (pending.get(id) !== own) return;
      if (reached === null || isShown(id, reached, tasks())) {
        pending.delete(id);
        tell();
      } else own.reached = reached;
    },
    /** The page shows other tasks. */
    arrived(tasks: Versions) {
      for (const [id, { reached }] of pending) {
        if (reached !== undefined && isShown(id, reached, tasks)) {
          pending.delete(id);
        }
      }
      tell();
    },
  };
}
export type Moves = ReturnType<typeof createMoves>;
