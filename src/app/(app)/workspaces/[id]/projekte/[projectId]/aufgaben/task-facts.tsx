import { Actor } from "@/app/_ui/actor";
import { statusMark } from "@/app/_ui/status";
import type { ListTask } from "./list-data";
import { StatusMenu, type StatusChoice } from "./status-menu";
import { deadlineText, PRIORITY_LABELS } from "./values";
import type { ViewSource } from "./view-options";

/** What every view shows of a task beside its title. */

type Props = { task: ListTask; source: ViewSource };

export const statusOf = (
  task: ListTask,
  { statuses }: ViewSource,
): StatusChoice => ({
  id: task.status,
  name: statuses.find(({ id }) => id === task.status)?.name ?? "",
  category: task.statusCategory,
  mark: statusMark(statuses, task.status, task.statusCategory),
});

/** The statuses a task can get. */
export const statusChoices = ({ statuses }: ViewSource): StatusChoice[] =>
  statuses.flatMap(({ id, name, active, category }) =>
    active && category
      ? [{ id, name, category, mark: statusMark(statuses, id, category) }]
      : [],
  );

export function TaskStatusMenu({ task, source }: Props) {
  return (
    <StatusMenu
      taskId={task.id}
      version={task.version}
      title={task.title}
      current={statusOf(task, source)}
      choices={statusChoices(source)}
    />
  );
}

/** Only what the task has is shown. */
export function TaskFacts({ task, source }: Props) {
  const deadline =
    task.deadline && deadlineText(task.deadline, task.statusCategory);
  const labels = task.labels.flatMap(
    (id) => source.labels.find((label) => label.id === id) ?? [],
  );
  return (
    <>
      {deadline && (
        <span
          className={deadline.overdue ? "text-negative font-medium" : undefined}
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
    </>
  );
}
