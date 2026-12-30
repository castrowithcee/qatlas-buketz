"use client";

import Link from "next/link";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Icon } from "@/app/_ui/icons";
import { useMedia } from "@/app/_ui/use-media";
import { taskPath } from "@/lib/auth/routes";
import { NewTaskSheet } from "../../../aufgaben/new-my-task";
import {
  NewTaskField,
  useNewTasks,
  type NewTaskTarget,
} from "../aufgaben/new-task";
import { NewTaskRows } from "../aufgaben/new-task-rows";

/** Below this width the calendar is a month with signs and the list of a day; the same as `max-md`. */
export const PHONE = "(width < 48rem)";

/** Adds a task with the deadline of this day, or without one for the key of the undated tasks. */
type Add = (key: string) => void;
/** Null: no task can be added. */
const Context = createContext<Add | null>(null);
export const useAddTask = () => useContext(Context);

/** Within a NewTaskProvider: the name is entered right in the day. */
export function AddInPlace({
  targets,
  children,
}: {
  targets: NewTaskTarget[];
  children: ReactNode;
}) {
  const { open } = useNewTasks();
  return (
    <Context
      value={(key) =>
        open(
          targets.find((one) => one.key === key)!,
          false,
        )
      }
    >
      {children}
    </Context>
  );
}

/** Over several projects: a sheet asks for the project. */
export function AddInSheet({
  workspaceId,
  projects,
  undated,
  children,
}: {
  workspaceId: string;
  /** Those the account may add tasks to. */
  projects: { id: string; name: string }[];
  /** The key of the tasks without a deadline. */
  undated: string;
  children: ReactNode;
}) {
  const [key, setKey] = useState<string | null>(null);
  return (
    <Context value={projects.length > 0 ? setKey : null}>
      {children}
      {key !== null && (
        <NewTaskSheet
          workspaceId={workspaceId}
          projects={projects}
          presets={key === undated ? {} : { "deadline.date": key }}
          onClose={() => setKey(null)}
        />
      )}
    </Context>
  );
}

/** The sign in the corner of a day. The menu of the day offers the same to keyboard and finger. */
export function AddSign({ day, label }: { day: string; label: string }) {
  const add = useAddTask();
  return (
    add && (
      <button
        type="button"
        tabIndex={-1}
        aria-label={label}
        data-tip={label}
        onClick={() => add(day)}
        className="text-muted hover:bg-hover hover:text-fg rounded-control flex size-6 min-h-0 min-w-0 shrink-0 items-center justify-center opacity-0 group-hover/day:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden"
      >
        <Icon name="plus" className="size-3.5" />
      </button>
    )
  );
}

/** The same below a list. */
export function AddRow({ list, label }: { list: string; label: string }) {
  const add = useAddTask();
  return (
    add && (
      <button
        type="button"
        aria-label={label}
        onClick={() => add(list)}
        className="text-faint hover:text-fg hover:bg-raise min-h-target rounded-control flex w-full items-center gap-2.5 px-2 text-left text-sm"
      >
        <Icon name="plus" />
        Aufgabe
      </button>
    )
  );
}

/** The new tasks of a day of the month, or of the tasks without a deadline beside it. */
export function NewInMonth({ list }: { list: string }) {
  const { workspaceId, projectId, inGroup } = useNewTasks();
  if (useMedia(PHONE)) return null;
  const { created, entries } = inGroup(list);
  return (
    <>
      {created.map(({ id, title }) => (
        <Link
          key={id}
          href={taskPath(workspaceId, projectId, id)}
          data-tip={title}
          className="bg-raise hover:bg-hover pointer-coarse:min-h-target flex h-[1.625rem] max-w-full items-center rounded-[0.375rem] px-1.5 text-[0.8125rem]"
        >
          <span className="truncate">{title}</span>
        </Link>
      ))}
      {entries.map((entry) => (
        <NewTaskField key={entry.id} entry={entry} />
      ))}
    </>
  );
}

/** The new tasks of a list below the month, on a phone. */
export function NewInList({ list, shown }: { list: string; shown: string[] }) {
  return useMedia(PHONE) ? <NewTaskRows group={list} shown={shown} /> : null;
}

/** Names that are still being entered for days the calendar does not show now. */
export function NewElsewhere({
  others,
}: {
  /** The keys a phone does not list. */
  others: string[];
}) {
  const { inGroup } = useNewTasks();
  const phone = useMedia(PHONE);
  const entries = [null, ...(phone ? others : [])].flatMap(
    (key) => inGroup(key).entries,
  );
  return (
    entries.length > 0 && (
      <ul className="flex max-w-80 flex-col gap-1.5">
        {entries.map((entry) => (
          <li key={entry.id} className="flex">
            <NewTaskField entry={entry} />
          </li>
        ))}
      </ul>
    )
  );
}
