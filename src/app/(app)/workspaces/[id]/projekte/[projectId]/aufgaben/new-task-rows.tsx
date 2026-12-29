"use client";

import Link from "next/link";
import { StatusSign } from "@/app/_ui/status";
import { taskPath } from "@/lib/auth/routes";
import { NewTaskField, useNewTasks } from "./new-task";

const ROW =
  "border-rule flex min-h-[2.625rem] items-center gap-2.5 border-t py-1 pl-2 text-sm max-md:min-h-[3.25rem] max-md:pl-0";

/**
 * The new tasks of a group as rows of the list: those the view does not show by itself, and the
 * names being entered.
 */
export function NewTaskRows({
  group,
  atStart,
  shown = [],
}: {
  /** Its key. Null: whatever belongs to no group of the list. */
  group: string | null;
  atStart?: boolean;
  /** Ids of tasks that stand beside these rows, where the provider does not know them. */
  shown?: string[];
}) {
  const { workspaceId, projectId, inGroup, colorOf } = useNewTasks();
  const { created, entries } = inGroup(group, atStart);
  return (
    <>
      {created
        .filter(({ id }) => !shown.includes(id))
        .map(({ id, title, color }) => (
          <li key={id} className={`${ROW} hover:bg-raise`}>
            <Link
              href={taskPath(workspaceId, projectId, id)}
              className="flex min-h-full min-w-0 flex-1 items-center gap-2.5 self-stretch"
            >
              <StatusSign
                mark="open"
                color={color}
                className="size-[1.125rem]"
              />
              <span className="min-w-0 wrap-anywhere">{title}</span>
            </Link>
          </li>
        ))}
      {entries.map((entry) => (
        <li key={entry.id} className={ROW}>
          <StatusSign
            mark="open"
            color={colorOf(entry.target)}
            className="size-[1.125rem]"
          />
          <NewTaskField entry={entry} />
        </li>
      ))}
    </>
  );
}
