import { Actor } from "@/app/_ui/actor";
import { IncompleteMark } from "@/app/_ui/incomplete";
import { MilestoneMark } from "@/app/_ui/milestone";
import { DEFAULT_TIME_ZONE } from "../values";
import type { TaskContext } from "./context";
import { editedTask } from "./edited-task";
import { ParentLine } from "./parent-line";
import { TASK_SECTIONS } from "./sections";
import { StatusCheck } from "./status-check";
import { TaskMenu } from "./task-menu";
import { TitleEditor } from "./title-editor";

const claimEnd = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

/** One task, as a page and beside a view alike. */
export function TaskDetail(context: TaskContext) {
  const { workspaceId, projectId, task, canEdit, controls, statuses } = context;
  const control = (name: string) =>
    canEdit ? controls.find((entry) => entry.name === name) : undefined;
  const status = control("status");
  const title = control("title");
  return (
    // The key resets what is open when another task takes the place of this one.
    <article key={task.id} className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-col gap-2">
        <ParentLine {...context} />
        <div className="flex flex-wrap items-center gap-x-2">
          {status && (
            <StatusCheck
              task={editedTask(context, [status])}
              control={status}
              title={task.title}
              statuses={statuses.map(
                ({ id, active, category, isDefaultDone }) => ({
                  id,
                  active,
                  category,
                  isDefaultDone,
                }),
              )}
            />
          )}
          {task.incomplete && <IncompleteMark />}
          {task.milestone && <MilestoneMark />}
          {title ? (
            <TitleEditor task={editedTask(context, [title])} control={title} />
          ) : (
            <h2 className="min-w-0 flex-1 basis-40 text-xl font-semibold break-words">
              {task.title}
            </h2>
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
      {TASK_SECTIONS.map((Section, index) => (
        <Section key={index} {...context} />
      ))}
    </article>
  );
}
