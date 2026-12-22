import Link from "next/link";
import { Actor } from "@/app/_ui/actor";
import { DragHandle } from "@/app/_ui/drag";
import { Status } from "@/app/_ui/status";
import { taskPath } from "@/lib/auth/routes";
import { MoveMenu } from "./arrange";
import type { ListTask } from "./list-data";
import type { MoveChoice } from "./move-target";
import { StatusMenu, type StatusChoice } from "./status-menu";
import { TaskCheck } from "./task-check";
import { deadlineText, PRIORITY_LABELS } from "./values";
import type { ViewSource } from "./view-options";

/** One task of the list: only what it has is shown. */
export function TaskRow({
  workspaceId,
  projectId,
  task,
  source,
  canEdit,
  moves,
}: {
  workspaceId: string;
  projectId: string;
  task: ListTask;
  source: ViewSource;
  canEdit: boolean;
  /** Where the task can go; present while it can be moved. */
  moves?: MoveChoice[];
}) {
  const { statuses } = source;
  const done = task.statusCategory === "done";
  const next = statuses.find((status) =>
    done ? status.active && status.category === "open" : status.isDefaultDone,
  );
  const current: StatusChoice = {
    id: task.status,
    name: statuses.find(({ id }) => id === task.status)?.name ?? "",
    category: task.statusCategory,
  };
  const deadline =
    task.deadline && deadlineText(task.deadline, task.statusCategory);
  const labels = task.labels.flatMap(
    (id) => source.labels.find((label) => label.id === id) ?? [],
  );
  return (
    <li
      data-drag-item={moves && task.id}
      className="flex flex-wrap items-center gap-x-2 px-1 text-sm"
    >
      {moves && <DragHandle />}
      {canEdit && next && (
        <TaskCheck
          taskId={task.id}
          version={task.version}
          title={task.title}
          done={done}
          nextStatus={next.id}
        />
      )}
      <Link
        href={taskPath(workspaceId, projectId, task.id)}
        className="flex min-w-0 flex-1 basis-40 flex-col justify-center gap-1 px-2 py-1"
      >
        <span className="break-words">{task.title}</span>
        <span className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1">
          {!canEdit && <Status {...current} />}
          {deadline && (
            <span
              className={
                deadline.overdue ? "text-negative font-medium" : undefined
              }
            >
              {`Deadline: ${deadline.text}${deadline.overdue ? ", überfällig" : ""}`}
            </span>
          )}
          {task.priority !== "none" && (
            <span>{`Priorität: ${PRIORITY_LABELS[task.priority]}`}</span>
          )}
          {labels.map((label) => (
            <span
              key={label.id}
              className="border-line rounded-control max-w-full border px-2 break-words"
            >
              {label.name}
            </span>
          ))}
          {task.assignee && (
            <span className="break-words">
              {`Zuständig: ${source.people.find(({ id }) => id === task.assignee)?.name ?? "Unbekannt"}`}
            </span>
          )}
          {task.blocked && <span className="font-medium">Blockiert</span>}
          {task.claim && (
            <Actor actor={task.claim.claimant} prefix="Übernommen von " />
          )}
        </span>
      </Link>
      {canEdit && (
        <StatusMenu
          taskId={task.id}
          version={task.version}
          title={task.title}
          current={current}
          choices={statuses.flatMap(({ id, name, active, category }) =>
            active && category ? [{ id, name, category }] : [],
          )}
        />
      )}
      {moves && (
        <MoveMenu taskId={task.id} title={task.title} choices={moves} />
      )}
    </li>
  );
}
