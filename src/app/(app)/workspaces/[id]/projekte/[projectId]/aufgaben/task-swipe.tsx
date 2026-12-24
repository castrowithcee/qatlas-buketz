"use client";

import type { ReactNode } from "react";
import { RowSwipe } from "@/app/_ui/swipe-row";
import { useSetStatus } from "./status-change";
import type { MenuTask } from "./task-item-menu";

/** Around the menu of a task in its row: a finger checks it off by swiping. */
export function TaskSwipe({
  task,
  next,
  done,
  children,
}: {
  task: MenuTask;
  /** See checkedStatus. */
  next: string | undefined;
  done: boolean;
  children: ReactNode;
}) {
  const setStatus = useSetStatus();
  return (
    <RowSwipe
      right={
        next === undefined
          ? undefined
          : {
              icon: done ? "restore" : "check",
              label: done ? "Wieder offen" : "Erledigt",
              run: () =>
                setStatus(task.id, task.version, next, {
                  text: done
                    ? `„${task.title}“ ist wieder offen.`
                    : `„${task.title}“ ist erledigt.`,
                  title: task.title,
                  before: task.status,
                }),
            }
      }
    >
      {children}
    </RowSwipe>
  );
}
