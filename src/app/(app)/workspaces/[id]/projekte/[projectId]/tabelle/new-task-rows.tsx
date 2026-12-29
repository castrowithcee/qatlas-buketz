"use client";

import Link from "next/link";
import {
  NameCell,
  nameLook,
  rowLook,
  RowName,
  valueCell,
  WideRow,
} from "@/app/_ui/data-table";
import { StatusSign } from "@/app/_ui/status";
import { taskPath } from "@/lib/auth/routes";
import { NewTaskField, useNewTasks } from "../aufgaben/new-task";

/**
 * The new tasks of a group as rows of the table: those the view does not show by itself, and the
 * names being entered.
 */
export function NewTaskRows({
  group,
  atStart,
  columns,
}: {
  /** Its key. Null: whatever belongs to no group of the table. */
  group: string | null;
  atStart?: boolean;
  /** All of the table, with the name and the menu. */
  columns: number;
}) {
  const { workspaceId, projectId, inGroup, colorOf } = useNewTasks();
  const { created, entries } = inGroup(group, atStart);
  return (
    <>
      {created.map(({ id, title, color }) => (
        <tr key={id} role="row" className={rowLook}>
          <NameCell gutter>
            <Link
              href={taskPath(workspaceId, projectId, id)}
              scroll={false}
              className={nameLook}
            >
              <RowName sign={<StatusSign mark="open" color={color} />}>
                {title}
              </RowName>
            </Link>
          </NameCell>
          <td role="cell" colSpan={columns - 1} className={valueCell} />
        </tr>
      ))}
      {entries.map((entry) => (
        <WideRow key={entry.id} columns={columns} gutter>
          <div className="flex min-h-8 items-center gap-2.5 md:pl-2">
            <StatusSign mark="open" color={colorOf(entry.target)} />
            <NewTaskField entry={entry} />
          </div>
        </WideRow>
      ))}
    </>
  );
}
