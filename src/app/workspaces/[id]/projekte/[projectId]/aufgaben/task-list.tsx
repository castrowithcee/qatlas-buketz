import Link from "next/link";
import { newTaskPath, projectPath, taskPath } from "@/lib/auth/routes";
import type { CatalogEntry } from "@/lib/catalogs";
import type { Task } from "@/lib/tasks";
import { buttonClass } from "../../../../../_ui/button";
import { Status } from "../../../../../_ui/status";
import { TaskCheck } from "./task-check";

/** The tasks of one page of the list on the project page. */
export function TaskList({
  workspaceId,
  projectId,
  tasks,
  nextCursor,
  statuses,
  canEdit,
}: {
  workspaceId: string;
  projectId: string;
  tasks: Task[];
  nextCursor: string | null;
  statuses: CatalogEntry[];
  canEdit: boolean;
}) {
  const doneStatus = statuses.find(({ isDefaultDone }) => isDefaultDone);
  const openStatus = statuses.find(
    ({ active, category }) => active && category === "open",
  );
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Aufgaben</h2>
      {tasks.length === 0 ? (
        <p className="text-muted text-sm">Keine.</p>
      ) : (
        <ul className="divide-line border-line rounded-box divide-y border">
          {tasks.map((task) => {
            const done = task.statusCategory === "done";
            const next = done ? openStatus : doneStatus;
            return (
              <li
                key={task.id}
                className="flex flex-wrap items-center gap-x-2 px-1 text-sm"
              >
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
                  className="flex flex-1 basis-0 flex-col justify-center px-2 py-1"
                >
                  <span className="break-words">{task.title}</span>
                  <span className="text-muted flex flex-wrap items-center">
                    <Status
                      name={
                        statuses.find(({ id }) => id === task.status)?.name ??
                        ""
                      }
                      category={task.statusCategory}
                    />
                    {task.blocked ? ", blockiert" : ""}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {canEdit && (
          <Link
            href={newTaskPath(workspaceId, projectId)}
            className={buttonClass()}
          >
            Neue Aufgabe
          </Link>
        )}
        {nextCursor && (
          <Link
            href={`${projectPath(workspaceId, projectId)}?aufgaben=${encodeURIComponent(nextCursor)}`}
            className={buttonClass()}
          >
            Weitere Aufgaben
          </Link>
        )}
      </div>
    </section>
  );
}
