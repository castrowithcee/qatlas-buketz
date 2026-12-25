"use client";

import { createContext, useContext, useSyncExternalStore } from "react";
import type { ScheduleDates, ScheduleOptions } from "@/lib/tasks/schedule";
import type { Moves } from "./schedule-moves";

/** A task of a Gantt chart, or a project of that of the overview, as far as moving and connecting it needs. */
export type ScheduleTask = ScheduleDates & {
  id: string;
  title: string;
  version: number;
  milestone: boolean;
  /** The one it is changed in. */
  projectId: string;
  canEdit: boolean;
  /** Ids of the tasks in the chart that it waits for. */
  waitsFor: string[];
  /** Whether any task waits for it. */
  isAwaited: boolean;
};

/** A task as its bar stands, and the version a change of that builds on. */
export type Seen = {
  task: ScheduleTask;
  version: number | Promise<number | null>;
};

export type Schedule = {
  /** By id, in the order of the chart. */
  tasks: Record<string, ScheduleTask>;
  options: ScheduleOptions;
  moves: Moves;
  look: (id: string) => Seen;
  /** Gives a task other dates than were seen, and shows them right away. */
  move: (seen: Seen, dates: ScheduleDates) => void;
  /** Lets a task wait for another one, or no longer. Null where nothing waits, as between projects. */
  link: ((taskId: string, blockerId: string, isAdded: boolean) => void) | null;
  /** Asks for the dates in a sheet. */
  ask: (id: string) => void;
  /** Said when a bar can lie nowhere else. */
  turned: string;
  /** Says why something is not done. */
  refuse: (text: string) => void;
};
export const ScheduleContext = createContext<Schedule | null>(null);
/** Null in the other presentations. */
export const useSchedule = () => useContext(ScheduleContext);

/** The dates where the bar of a task stands, as long as the page does not show them itself. */
export function useMovedDates(id: string): ScheduleDates | undefined {
  const { moves } = useSchedule()!;
  return useSyncExternalStore(
    moves.subscribe,
    () => moves.shown(id),
    () => undefined,
  );
}
