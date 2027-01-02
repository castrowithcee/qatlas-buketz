import Link from "next/link";
import { knownAs } from "@/app/_ui/page-loading/known-task";
import { ShortId } from "@/app/_ui/short-id";
import { taskPath } from "@/lib/auth/routes";
import type { SubtaskNode } from "@/lib/tasks";
import type { ListTask } from "./list-data";
import {
  hiddenSubtasksText,
  subtaskProgress,
  type SubtaskCounts,
} from "./subtask-info";
import { TaskCheck } from "./task-check";
import { checkedStatus, StatusFact, statusOf } from "./task-facts";
import {
  RowFacts,
  RowFold,
  RowFoldArrow,
  RowFoldButton,
  RowFoldContent,
} from "./task-row-parts";
import type { ViewSource } from "./view-options";

/** The line of a task in the list. Left of its sign it keeps the place of the arrow free. */
export const rowClass =
  "group/row hover:bg-raise relative flex min-h-[2.625rem] items-center gap-2.5 py-1 pl-2 max-md:min-h-[3.25rem] max-md:pl-6 pointer-coarse:pl-7";

/** Around the checkbox of a row, whose target is larger than its sign. */
export const checkPlace =
  "relative z-1 mx-[calc((1.125rem-var(--target))/2)] flex shrink-0";

/** Deeper levels are not indented further, so that titles keep their room on a phone. */
const INDENTED_LEVELS = 3;
const indent = (level: number) =>
  level <= INDENTED_LEVELS ? "pl-7 max-md:pl-4 pointer-coarse:pl-4" : "";

type Common = {
  workspaceId: string;
  source: ViewSource;
  /** All that are visible below the tasks of the list. */
  below: SubtaskNode[];
  level: number;
};

function PartRow({ part, ...common }: Common & { part: SubtaskNode }) {
  const { workspaceId, source, below, level } = common;
  const counted = {
    title: part.title,
    subtasks: below.filter(({ parentId }) => parentId === part.id),
    hiddenSubtasks: part.hiddenSubtasks,
    openSubtasks: part.openSubtasks,
  };
  const done = part.statusCategory === "done";
  const status = statusOf(part, source);
  const next = part.canEdit ? checkedStatus(part, source) : undefined;
  const title = (
    <span
      className={`min-w-0 wrap-anywhere ${done ? "text-faint line-through" : ""}`}
    >
      {part.title}
    </span>
  );
  return (
    <li className="border-rule border-t">
      <RowFold>
        <div data-task-row className={rowClass}>
          <SubtaskArrow task={counted} />
          {next && part.projectId && (
            <span className={checkPlace}>
              <TaskCheck
                taskId={part.id}
                version={part.version}
                title={part.title}
                done={done}
                color={status.color}
                nextStatus={next.id}
                projectId={part.projectId}
              />
            </span>
          )}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="flex min-w-0 flex-1 basis-24 flex-wrap items-center gap-x-2">
              <span className="flex max-w-full min-w-0 items-baseline gap-x-1">
                <ShortId copy id={part.shortId} className="-ms-1.5 shrink-0" />
                {part.projectId ? (
                  <Link
                    prefetch={false}
                    href={taskPath(workspaceId, part.projectId, part.id)}
                    {...knownAs({
                      title: part.title,
                      shortId: part.shortId,
                      status,
                      canEdit: part.canEdit,
                    })}
                    draggable={false}
                    className="after:outline-accent flex max-w-full min-w-0 items-center outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2"
                  >
                    {title}
                  </Link>
                ) : (
                  title
                )}
              </span>
              <SubtaskButton task={counted} />
            </span>
            {!(done && next) && status.mark !== "open" && (
              <RowFacts>
                <StatusFact task={part} source={source} />
              </RowFacts>
            )}
          </div>
        </div>
        {subtaskProgress(counted) && (
          <RowFoldContent className={indent(level + 1)}>
            <PartList
              {...common}
              id={part.id}
              title={part.title}
              hidden={part.hiddenSubtasks}
              level={level + 1}
            />
          </RowFoldContent>
        )}
      </RowFold>
    </li>
  );
}

function PartList({
  id,
  title,
  hidden,
  ...common
}: Common & {
  /** Of the task they belong to. */
  id: string;
  title: string;
  hidden: number;
}) {
  return (
    <ul aria-label={`Unteraufgaben von ${title}`}>
      {common.below
        .filter(({ parentId }) => parentId === id)
        .map((part) => (
          <PartRow key={part.id} {...common} part={part} />
        ))}
      {hidden > 0 && (
        <li className="border-rule text-muted flex min-h-[2.625rem] items-center border-t pl-2 max-md:pl-6 pointer-coarse:pl-7">
          {hiddenSubtasksText(hidden)}
        </li>
      )}
    </ul>
  );
}

type Counted = SubtaskCounts & { title: string };

/** The arrow that folds out the parts of a task; nothing without parts. */
export const SubtaskArrow = ({ task }: { task: Counted }) =>
  subtaskProgress(task) && (
    <RowFoldArrow label={`Unteraufgaben von ${task.title} anzeigen`} />
  );

/** The progress of a task of the list, which folds out its parts, too. */
export function SubtaskButton({ task }: { task: Counted }) {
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
  source,
}: {
  workspaceId: string;
  task: ListTask;
  source: ViewSource;
}) {
  if (!subtaskProgress(task)) return null;
  return (
    <RowFoldContent className={indent(1)}>
      <PartList
        workspaceId={workspaceId}
        source={source}
        id={task.id}
        title={task.title}
        hidden={task.hiddenSubtasks}
        below={task.below ?? []}
        level={1}
      />
    </RowFoldContent>
  );
}
