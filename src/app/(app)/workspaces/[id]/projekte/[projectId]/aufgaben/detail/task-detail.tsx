import { Actor } from "@/app/_ui/actor";
import { AddScope } from "@/app/_ui/add-part";
import { IncompleteMark } from "@/app/_ui/incomplete";
import { MilestoneMark } from "@/app/_ui/milestone";
import { itemTitle, itemTitleLine } from "@/app/_ui/property";
import { ShortId } from "@/app/_ui/short-id";
import { historyPath, taskPath } from "@/lib/auth/routes";
import { DEFAULT_TIME_ZONE } from "../values";
import type { TaskContext } from "./context";
import { DetailsSection } from "./details-section";
import { editedTask } from "./edited-task";
import { seesHistory } from "./history-access";
import { ParentLine } from "./parent-line";
import { TASK_SECTIONS } from "./sections";
import { StatusCheck } from "./status-check";
import { TaskHistoryLink } from "./task-history-link";
import { TaskMenu } from "./task-menu";
import { TitleEditor } from "./title-editor";

const claimEnd = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

/** One task, the same in every shape. */
export function TaskDetail(context: TaskContext) {
  const { workspaceId, projectId, task, canEdit, controls, statuses } = context;
  const control = (name: string) =>
    canEdit ? controls.find((entry) => entry.name === name) : undefined;
  const status = control("status");
  const title = control("title");
  return (
    // The key resets what is open when another task takes the place of this one.
    <AddScope key={task.id}>
      <article className="item-wide:grid item-wide:grid-cols-[minmax(0,1fr)_18.5rem] item-wide:grid-rows-[auto_1fr] item-wide:gap-x-11 flex min-w-0 flex-1 flex-col gap-4">
        <header className="flex min-w-0 flex-col gap-2">
          <ParentLine {...context} />
          <div className="flex flex-wrap items-start gap-x-2">
            {status && (
              <StatusCheck
                task={editedTask(context, [status])}
                control={status}
                title={task.title}
                statuses={statuses}
              />
            )}
            {(task.incomplete || task.milestone) && (
              <span className="min-h-target flex items-center">
                {task.incomplete && <IncompleteMark />}
                {task.milestone && <MilestoneMark />}
              </span>
            )}
            {title ? (
              <TitleEditor
                task={editedTask(context, [title])}
                control={title}
              />
            ) : (
              <h2
                className={`min-w-0 flex-1 basis-40 wrap-anywhere ${itemTitle} ${itemTitleLine}`}
              >
                {task.title}
              </h2>
            )}
            <span className="min-h-target flex items-center">
              <ShortId copy id={task.shortId} />
            </span>
            {seesHistory(task) && (
              <TaskHistoryLink
                href={historyPath(taskPath(workspaceId, projectId, task.id))}
              />
            )}
            <TaskMenu
              workspaceId={workspaceId}
              projectId={projectId}
              taskId={task.id}
              version={task.version}
              title={task.title}
              canEdit={canEdit}
            />
          </div>
          {task.claim && (
            <p className="text-sm font-medium">
              <Actor
                actor={task.claim.claimant}
                prefix="Übernommen von "
                suffix={` bis ${claimEnd.format(new Date(task.claim.expiresAt))}`}
              />
            </p>
          )}
        </header>
        <DetailsSection {...context} />
        {/* A column of its own beside the values, otherwise only their neighbours. */}
        <div className="item-wide:flex item-wide:min-w-0 item-wide:flex-col item-wide:gap-4 contents">
          {TASK_SECTIONS.map((Section, index) => (
            <Section key={index} {...context} />
          ))}
        </div>
      </article>
    </AddScope>
  );
}
