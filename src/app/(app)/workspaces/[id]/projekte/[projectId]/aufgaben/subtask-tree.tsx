import Link from "next/link";
import { Icon } from "@/app/_ui/icons";
import { taskPath } from "@/lib/auth/routes";
import type { SubtaskNode } from "@/lib/tasks";
import type { ListTask } from "./list-data";
import { hiddenSubtasksText, subtaskProgress } from "./subtask-info";

/** Deeper levels are not indented further, so that titles keep their room on a phone. */
const INDENTED_LEVELS = 3;

function Fold({
  workspaceId,
  id,
  title,
  progress,
  hidden,
  below,
  level,
}: {
  workspaceId: string;
  id: string;
  title: string;
  progress: string;
  hidden: number;
  below: SubtaskNode[];
  level: number;
}) {
  return (
    // The native element is operable by keyboard and announces whether it is open.
    <details className="min-w-0 basis-full">
      <summary className="min-h-target text-muted flex cursor-pointer items-center gap-2 px-2">
        <Icon
          name="chevron"
          className="size-3 shrink-0 -rotate-90 [[open]>summary>&]:rotate-0"
        />
        <span className="min-w-0 wrap-anywhere">
          Unteraufgaben: {progress} abgeschlossen
          <span className="sr-only">{` (${title})`}</span>
        </span>
      </summary>
      <ul
        aria-label={`Unteraufgaben von ${title}`}
        className={
          level <= INDENTED_LEVELS ? "border-line ml-2 border-l pl-2" : ""
        }
      >
        {below
          .filter(({ parentId }) => parentId === id)
          .map((part) => {
            const parts = below.filter(({ parentId }) => parentId === part.id);
            const own = subtaskProgress({
              subtasks: parts,
              hiddenSubtasks: part.hiddenSubtasks,
              openSubtasks: part.openSubtasks,
            });
            const name = `${part.title}${part.statusCategory === "open" ? "" : " (abgeschlossen)"}`;
            return (
              <li key={part.id} className="min-w-0">
                {part.projectId ? (
                  <Link
                    href={taskPath(workspaceId, part.projectId, part.id)}
                    className="min-h-target flex items-center px-2 break-words underline"
                  >
                    <span className="min-w-0 break-words">{name}</span>
                  </Link>
                ) : (
                  <span className="min-h-target flex items-center px-2 break-words">
                    {name}
                  </span>
                )}
                {own && (
                  <Fold
                    workspaceId={workspaceId}
                    id={part.id}
                    title={part.title}
                    progress={own}
                    hidden={part.hiddenSubtasks}
                    below={below}
                    level={level + 1}
                  />
                )}
              </li>
            );
          })}
        {hidden > 0 && (
          <li className="min-h-target flex items-center px-2">
            {hiddenSubtasksText(hidden)}
          </li>
        )}
      </ul>
    </details>
  );
}

/** The progress of a task of the list, with its parts to fold out; nothing without parts. */
export function SubtaskTree({
  workspaceId,
  task,
}: {
  workspaceId: string;
  task: ListTask;
}) {
  const progress = subtaskProgress(task);
  if (!progress) return null;
  return (
    <Fold
      workspaceId={workspaceId}
      id={task.id}
      title={task.title}
      progress={progress}
      hidden={task.hiddenSubtasks}
      below={task.below ?? []}
      level={1}
    />
  );
}
