import { Actor } from "@/app/_ui/actor";
import { TaskCheck } from "../task-check";
import { DEFAULT_TIME_ZONE } from "../values";
import type { TaskContext } from "./context";
import { TASK_SECTIONS } from "./sections";
import { TaskMenu } from "./task-menu";

const claimEnd = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

/** One task, as a page and beside a view alike. */
export function TaskDetail(context: TaskContext) {
  const { workspaceId, projectId, task, canEdit, statuses } = context;
  const done = task.statusCategory === "done";
  const next = statuses.find((status) =>
    done ? status.active && status.category === "open" : status.isDefaultDone,
  );
  return (
    <article className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-2">
          {canEdit && next && (
            <TaskCheck
              taskId={task.id}
              version={task.version}
              title={task.title}
              done={done}
              nextStatus={next.id}
            />
          )}
          <h2 className="min-w-0 flex-1 basis-40 text-xl font-semibold break-words">
            {task.title}
          </h2>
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
