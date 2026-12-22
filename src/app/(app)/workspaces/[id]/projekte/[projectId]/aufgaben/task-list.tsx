import Link from "next/link";
import { newTaskPath, projectPath, taskPath } from "@/lib/auth/routes";
import { buttonClass } from "@/app/_ui/button";
import { FilterLinks } from "@/app/_ui/filter";
import { Status } from "@/app/_ui/status";
import type { ListGroup, ListTask } from "./list-data";
import { TaskCheck } from "./task-check";
import {
  activeFilters,
  resetQuery,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "./view-options";
import { ViewButton } from "./view-sheet";

/** Address parameter that names a group once per further page of it. */
export const MORE_PARAM = "mehr";

/** The tasks of the project page in the display the address asks for. */
export function TaskList({
  workspaceId,
  projectId,
  groups,
  source,
  options,
  more,
  canEdit,
}: {
  workspaceId: string;
  projectId: string;
  groups: ListGroup[];
  source: ViewSource;
  options: ViewOptions;
  /** Group keys whose further pages are shown. */
  more: string[];
  canEdit: boolean;
}) {
  const path = projectPath(workspaceId, projectId);
  const moreHref = (key: string) =>
    path +
    viewQuery(
      options,
      new URLSearchParams([...more, key].map((one) => [MORE_PARAM, one])),
    );
  const rows = (tasks: ListTask[]) => (
    <Rows
      workspaceId={workspaceId}
      projectId={projectId}
      tasks={tasks}
      statuses={source.statuses}
      canEdit={canEdit}
    />
  );
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Aufgaben</h2>
      <div className="flex flex-wrap items-center gap-2">
        <ViewButton path={path} source={source} options={options} />
        {viewQuery(options) !== "" && (
          <Link
            href={path + resetQuery()}
            scroll={false}
            className={buttonClass("quiet")}
          >
            Zurücksetzen
          </Link>
        )}
      </div>
      <FilterLinks
        items={activeFilters(options, source).map(
          ({ key, value, name, query }) => ({
            key: `${key}:${value}`,
            name,
            href: path + query,
          }),
        )}
      />
      {groups.every(({ count }) => count === 0) && (
        <p className="text-muted text-sm">
          {Object.keys(options.filters).length > 0
            ? "Keine passenden Aufgaben."
            : "Keine Aufgaben."}
        </p>
      )}
      {groups.map((group) => (
        <div key={group.key} className="flex flex-col gap-2">
          {options.group !== "keine" && (
            <h3 className="font-semibold break-words">
              {`${group.name} (${group.count})`}
            </h3>
          )}
          {group.tasks.length > 0 && rows(group.tasks)}
          {group.more && (
            <Link
              href={moreHref(group.key)}
              scroll={false}
              aria-label={`Weitere Aufgaben laden: ${group.name}`}
              className={`${buttonClass()} self-start`}
            >
              Weitere laden
            </Link>
          )}
        </div>
      ))}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Link
            href={newTaskPath(workspaceId, projectId)}
            className={buttonClass()}
          >
            Neue Aufgabe
          </Link>
        </div>
      )}
    </section>
  );
}

function Rows({
  workspaceId,
  projectId,
  tasks,
  statuses,
  canEdit,
}: {
  workspaceId: string;
  projectId: string;
  tasks: ListTask[];
  statuses: ViewSource["statuses"];
  canEdit: boolean;
}) {
  const doneStatus = statuses.find(({ isDefaultDone }) => isDefaultDone);
  const openStatus = statuses.find(
    ({ active, category }) => active && category === "open",
  );
  return (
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
                    statuses.find(({ id }) => id === task.status)?.name ?? ""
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
  );
}
