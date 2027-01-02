import Link from "next/link";
import { Icon } from "@/app/_ui/icons";
import { ShortId } from "@/app/_ui/short-id";
import { taskPath } from "@/lib/auth/routes";
import type { SubtaskNode } from "@/lib/tasks";
import type { ListTask } from "./list-data";
import { hiddenSubtasksText, subtaskProgress } from "./subtask-info";
import { RowFoldButton, RowFoldContent } from "./task-row-parts";

/** Deeper levels are not indented further, so that titles keep their room on a phone. */
const INDENTED_LEVELS = 3;

type Parts = {
  workspaceId: string;
  /** Of the task they belong to. */
  id: string;
  title: string;
  hidden: number;
  below: SubtaskNode[];
  level: number;
};

function Fold({ progress, ...parts }: Parts & { progress: string }) {
  return (
    // The native element is operable by keyboard and announces whether it is open.
    <details className="min-w-0">
      <summary className="min-h-target text-muted flex cursor-pointer items-center gap-2 px-2">
        <Icon
          name="chevron"
          className="size-3 shrink-0 -rotate-90 [[open]>summary>&]:rotate-0"
        />
        <span className="min-w-0 wrap-anywhere">
          Unteraufgaben: {progress} abgeschlossen
          <span className="sr-only">{` (${parts.title})`}</span>
        </span>
      </summary>
      <PartList {...parts} />
    </details>
  );
}

function PartList({ workspaceId, id, title, hidden, below, level }: Parts) {
  return (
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
                  prefetch={false}
                  href={taskPath(workspaceId, part.projectId, part.id)}
                  className="min-h-target flex items-center px-2 break-words underline"
                >
                  <span className="min-w-0 break-words">
                    <ShortId id={part.shortId} />
                    {name}
                  </span>
                </Link>
              ) : (
                <span className="min-h-target flex items-center px-2 break-words">
                  <ShortId id={part.shortId} />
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
  );
}

/** The progress of a task of the list, which folds out its parts; nothing without parts. */
export function SubtaskButton({ task }: { task: ListTask }) {
  const progress = subtaskProgress(task);
  if (!progress) return null;
  return (
    <RowFoldButton
      label={`Unteraufgaben: ${progress} abgeschlossen (${task.title})`}
    >
      {progress}
    </RowFoldButton>
  );
}

export function SubtaskTree({
  workspaceId,
  task,
}: {
  workspaceId: string;
  task: ListTask;
}) {
  if (!subtaskProgress(task)) return null;
  return (
    <RowFoldContent>
      <PartList
        workspaceId={workspaceId}
        id={task.id}
        title={task.title}
        hidden={task.hiddenSubtasks}
        below={task.below ?? []}
        level={1}
      />
    </RowFoldContent>
  );
}
