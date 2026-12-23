import type { ReactNode } from "react";
import { Actor, actorLabel, Avatar } from "@/app/_ui/actor";
import { Chip } from "@/app/_ui/chip";
import { Icon, type IconName } from "@/app/_ui/icons";
import { statusMark } from "@/app/_ui/status";
import type { ListTask } from "./list-data";
import { subtaskProgress } from "./subtask-info";
import { StatusMenu, type StatusChoice } from "./status-menu";
import { deadlineText, PRIORITY_LABELS, shortDate } from "./values";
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

/** A short sign; its full meaning is read aloud and shown on hover. */
function Sign({
  full,
  icon,
  className = "",
  children,
}: {
  full: string;
  icon?: IconName;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={full}
      className={`inline-flex max-w-full min-w-0 items-center gap-1 ${className}`}
    >
      {icon && <Icon name={icon} className="size-3.5" />}
      <span aria-hidden="true" className="min-w-0 break-words">
        {children}
      </span>
      <span className="sr-only">{full}</span>
    </span>
  );
}

const PRIORITY_TONE = { urgent: "negative", high: "notice" } as const;

/**
 * The short form of what a task has, for the row of the list and the card of the board. A card
 * leaves the parent to its link and counts the subtasks here; a row folds them out below.
 */
export function TaskFacts({
  task,
  source,
  card = false,
}: Props & { card?: boolean }) {
  const deadline =
    task.deadline && deadlineText(task.deadline, task.statusCategory);
  const overdue = deadline && deadline.overdue ? ", überfällig" : "";
  const labels = task.labels.flatMap(
    (id) => source.labels.find((label) => label.id === id) ?? [],
  );
  // Over several projects every task is the own one.
  const assignee =
    !source.acrossProjects &&
    task.assignee &&
    (source.people.find(({ id }) => id === task.assignee)?.name ?? "Unbekannt");
  const progress = card ? subtaskProgress(task) : null;
  const claimant = task.claim?.claimant;
  return (
    <>
      {claimant?.type === "agent" && (
        <span
          title={`${actorLabel(claimant)} arbeitet daran`}
          className={`bg-accent-soft text-accent inline-flex max-w-full items-center gap-1.5 rounded-[0.375rem] px-2 py-1 text-xs ${card ? "order-first basis-full" : ""}`}
        >
          <Icon name="agent" className="size-3.5" />
          <span aria-hidden="true" className="min-w-0 break-words">
            {claimant.tokenName === null
              ? actorLabel(claimant)
              : `Agent „${claimant.tokenName}“`}{" "}
            arbeitet daran
          </span>
          <span className="sr-only">
            {`${actorLabel(claimant)} arbeitet daran`}
          </span>
        </span>
      )}
      {task.deadline && deadline && (
        <Sign
          icon="calendar"
          full={`Deadline: ${deadline.text}${overdue}`}
          className={overdue ? "text-negative font-medium" : ""}
        >
          {shortDate(task.deadline)}
          {overdue}
        </Sign>
      )}
      {task.projects && (
        <Sign
          full={`Projekt: ${task.projects.map(({ name }) => name).join(", ")}`}
        >
          {task.projects.map(({ name }) => name).join(", ")}
        </Sign>
      )}
      {task.priority !== "none" && (
        <Sign full={`Priorität: ${PRIORITY_LABELS[task.priority]}`}>
          <Chip
            tone={
              PRIORITY_TONE[task.priority as keyof typeof PRIORITY_TONE] ??
              "neutral"
            }
          >
            {PRIORITY_LABELS[task.priority]}
          </Chip>
        </Sign>
      )}
      {labels.map((label) => (
        <span
          key={label.id}
          title={`Etikett: ${label.name}`}
          className="max-w-full break-words"
        >
          <span className="sr-only">Etikett: </span>
          {label.name}
        </span>
      ))}
      {progress && (
        <Sign icon="tasks" full={`Unteraufgaben: ${progress} abgeschlossen`}>
          {progress.replace(" von ", "/")}
        </Sign>
      )}
      {task.blocked && (
        <Sign
          icon="warning"
          full="Blockiert: wartet auf eine andere Aufgabe"
          className="font-medium"
        >
          Blockiert
        </Sign>
      )}
      {/* A parent the account does not see comes without its title. */}
      {!card && (task.parent || task.hiddenParent) && (
        <Sign
          icon="up"
          full={
            task.parent
              ? `Hauptaufgabe: ${task.parent.title}`
              : "Hauptaufgabe ohne Zugriff"
          }
        >
          <span className="inline-block max-w-40 truncate align-bottom">
            {task.parent?.title ?? "ohne Zugriff"}
          </span>
        </Sign>
      )}
      {claimant && claimant.type !== "agent" && (
        <Actor actor={claimant} prefix="Übernommen von " />
      )}
      {assignee && (
        <span
          title={`Zuständig: ${assignee}`}
          className="ml-auto inline-flex shrink-0"
        >
          <Avatar name={assignee} id={task.assignee!} />
          <span className="sr-only">{`Zuständig: ${assignee}`}</span>
        </span>
      )}
    </>
  );
}
