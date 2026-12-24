import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/app/_ui/button";
import type { ListGroup } from "./list-data";
import type { MoveChoice } from "./move-target";
import type { TaskPlace } from "./place";
import { QuickAdd } from "./quick-add";
import { SectionFold } from "./section-controls";
import { TaskRow } from "./task-row";
import type { QuickAddOptions } from "./values";
import type { ViewSource } from "./view-options";

/** One group of the list: its heading, its tasks and what can be done with the group. */
export function TaskGroup({
  place,
  group,
  source,
  quickAdd,
  heading,
  project,
  section,
  menu,
  movesOf,
  moreHref,
}: {
  place: TaskPlace;
  group: ListGroup;
  source: ViewSource;
  quickAdd: QuickAddOptions | null;
  heading: boolean;
  /** The project the group stands for. */
  project?: string;
  /** The section the group stands for, null for none; undefined when it is no section. */
  section?: string | null;
  /** What can be done with the section itself. */
  menu?: ReactNode;
  /** Present while the tasks can be moved. */
  movesOf?: (taskId: string) => MoveChoice[];
  moreHref: string;
}) {
  const title = `${group.name} (${group.count})`;
  const content = (
    <>
      {(group.tasks.length > 0 || movesOf) && (
        // An empty section stays a place to drop on.
        <ul
          data-drag-list={movesOf && group.key}
          data-drag-more={(movesOf && group.more) || undefined}
          className="divide-line border-line rounded-box empty:min-h-target divide-y border empty:border-dashed"
        >
          {group.tasks.map((task) => (
            <TaskRow
              key={task.id}
              place={place}
              task={task}
              source={source}
              project={project}
              moves={movesOf?.(task.id)}
            />
          ))}
        </ul>
      )}
      {group.more && (
        <Link
          href={moreHref}
          scroll={false}
          aria-label={`Weitere Aufgaben laden: ${group.name}`}
          className={`${buttonClass()} self-start`}
        >
          Weitere laden
        </Link>
      )}
      {quickAdd && section !== undefined && (
        <details>
          <summary
            aria-label={`Aufgabe hinzufügen: ${group.name}`}
            className="min-h-target flex cursor-pointer items-center text-sm underline"
          >
            Aufgabe hinzufügen
          </summary>
          <QuickAdd
            workspaceId={place.workspaceId}
            projectId={place.projectId!}
            options={quickAdd}
            section={section}
          />
        </details>
      )}
    </>
  );
  if (section !== undefined) {
    return (
      <SectionFold name={group.name} heading={title} menu={menu}>
        {content}
      </SectionFold>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {heading && <h3 className="font-semibold break-words">{title}</h3>}
      {content}
    </div>
  );
}
