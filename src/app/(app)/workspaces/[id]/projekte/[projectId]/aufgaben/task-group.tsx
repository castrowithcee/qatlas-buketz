import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/app/_ui/button";
import { GroupTitle } from "@/app/_ui/group-title";
import type { ListGroup } from "./list-data";
import type { MoveChoice } from "./move-target";
import { NewTaskLink, type NewTaskTarget } from "./new-task";
import { NewTaskRows } from "./new-task-rows";
import type { TaskPlace } from "./place";
import { SectionFold } from "./section-controls";
import { saysStatus } from "./task-lists";
import { TaskRow } from "./task-row";
import type { ViewSource } from "./view-options";

/** One group of the list: its heading, its tasks and what can be done with the group. */
export function TaskGroup({
  place,
  group,
  source,
  target,
  heading,
  sign,
  label,
  project,
  byStatus,
  isSection = false,
  menu,
  movesOf,
  moreHref,
}: {
  place: TaskPlace;
  group: ListGroup;
  source: ViewSource;
  /** Present while a task can be added to the group. */
  target?: NewTaskTarget;
  heading: boolean;
  /** Before the name in the heading. */
  sign?: ReactNode;
  /** In place of the name in the heading. */
  label?: ReactNode;
  /** The project the group stands for. */
  project?: string;
  byStatus: boolean;
  isSection?: boolean;
  /** What can be done with the section itself. */
  menu?: ReactNode;
  /** Present while the tasks can be moved. */
  movesOf?: (taskId: string) => MoveChoice[];
  moreHref: string;
}) {
  const title = (
    <h3 className="flex min-h-9 min-w-0 items-center gap-2 font-semibold">
      <GroupTitle
        sign={sign}
        name={group.name}
        label={label}
        count={group.count}
      />
    </h3>
  );
  const content = (
    <>
      <ul
        // An empty section stays a place to drop on. The list reaches as far as the handles.
        data-drag-list={movesOf && group.key}
        data-drag-more={(movesOf && group.more) || undefined}
        className={`peer -ml-4 pl-4 md:-ml-6 md:pl-6 ${movesOf ? "empty:min-h-target" : ""}`}
      >
        {target && <NewTaskRows group={group.key} atStart />}
        {group.tasks.map((task) => (
          <TaskRow
            key={task.id}
            place={place}
            task={task}
            source={source}
            project={project}
            showsStatus={
              byStatus
                ? !saysStatus(source.statuses, group.key, task.status)
                : undefined
            }
            moves={movesOf?.(task.id)}
          />
        ))}
        {target && <NewTaskRows group={group.key} atStart={false} />}
      </ul>
      {group.more && (
        <Link
          href={moreHref}
          scroll={false}
          aria-label={`Weitere Aufgaben laden: ${group.name}`}
          className={`${buttonClass()} mt-2`}
        >
          Weitere laden
        </Link>
      )}
      {target && (
        // Over the place an empty section keeps for a drop.
        <div className={movesOf && "peer-empty:-mt-target"}>
          <NewTaskLink target={target} />
        </div>
      )}
    </>
  );
  return (
    <div className="mt-2.5 first:mt-0">
      {isSection ? (
        <SectionFold
          name={group.name}
          groupKey={group.key}
          heading={title}
          menu={menu}
        >
          {content}
        </SectionFold>
      ) : (
        <>
          {heading && title}
          {content}
        </>
      )}
    </div>
  );
}
