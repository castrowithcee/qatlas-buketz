import { agentLabel } from "@/lib/tasks/agent";
import type { ReactNode } from "react";
import { Actor, actorLabel, Avatar } from "@/app/_ui/actor";
import { Chip } from "@/app/_ui/chip";
import { Icon, type IconName } from "@/app/_ui/icons";
import { knownAs, type KnownTask } from "@/app/_ui/page-loading/known-task";
import { Status, statusMark, StatusSign } from "@/app/_ui/status";
import { Sign as SymbolSign } from "@/app/_ui/symbol";
import type { ListTask } from "./list-data";
import { projectOf, type TaskPlace } from "./place";
import { subtaskProgress } from "./subtask-info";
import type { StatusChoice } from "./status-menu";
import { checkedStatusOf } from "./task-lists";
import { deadlineText, PRIORITY_LABELS, shortDate } from "./values";
import type { ViewSource } from "./view-options";

/** What every view shows of a task beside its title. */

type Props = { task: ListTask; source: ViewSource };
type WithStatus = Pick<ListTask, "status" | "statusCategory">;

export const statusOf = (
  task: WithStatus,
  { statuses }: ViewSource,
): StatusChoice => ({
  id: task.status,
  name: statuses.find(({ id }) => id === task.status)?.name ?? "",
  category: task.statusCategory,
  mark: statusMark(statuses, task.status, task.statusCategory),
  color: statuses.find(({ id }) => id === task.status)?.color,
});

/** The statuses of every list. Inactive ones only tell which list a task is in. */
export const statusChoices = ({ statuses }: ViewSource): StatusChoice[] =>
  statuses.flatMap(({ id, name, active, category, color, listId }) =>
    category
      ? [
          {
            id,
            name,
            active,
            category,
            color,
            listId,
            mark: statusMark(statuses, id, category),
          },
        ]
      : [],
  );

/** The status that checking a task off sets, or that opens it again. */
export const checkedStatus = (task: WithStatus, { statuses }: ViewSource) =>
  checkedStatusOf(statuses, task);

/** For the link to a task of a view. `more`: what only this view says of it. */
export function knownTask(
  place: TaskPlace,
  task: ListTask,
  source: ViewSource,
  more?: Pick<KnownTask, "priority" | "parent" | "hiddenParent">,
) {
  const { name, category, mark, color } = statusOf(task, source);
  const assignee = source.people.find(({ id }) => id === task.assignee);
  const due =
    task.deadline &&
    deadlineText(
      task.deadline,
      task.statusCategory,
      new Date(),
      source.timeZone,
    );
  return knownAs({
    title: task.title,
    shortId: task.shortId,
    status: { name, category, mark, color },
    canEdit: projectOf(place, task).canEdit,
    ...(assignee && { assignee: { id: assignee.id, name: assignee.name } }),
    ...(due && { deadline: due.text, isOverdue: due.overdue }),
    ...more,
  });
}

/** Of a list or a board, which say more than the other views. */
export const knownListTask = (
  place: TaskPlace,
  task: ListTask,
  source: ViewSource,
) => {
  const { priority, parent, hiddenParent } = task;
  return knownTask(place, task, source, { priority, parent, hiddenParent });
};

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
      data-tip={full}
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

/** Those a task is in, each with its symbol. */
export function ProjectNames({
  projects,
}: {
  projects: { id: string; name: string }[];
}) {
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2">
      {projects.map(({ id, name }) => (
        <span key={id} className="inline-flex min-w-0 items-center gap-1">
          <SymbolSign kind="project" id={id} className="size-3.5" />
          <span className="min-w-0 break-words">{name}</span>
        </span>
      ))}
    </span>
  );
}

/** Left out by a row on a phone, where the title needs the room; the task itself shows it. */
const WIDE = "max-md:hidden";

/** The status of a task in a row, where neither its group nor its checkbox say it. */
export function StatusFact({
  task,
  source,
}: {
  task: WithStatus;
  source: ViewSource;
}) {
  const status = statusOf(task, source);
  return (
    <Sign full={`Status: ${status.name}`}>
      <span className={WIDE}>
        <Status {...status} />
      </span>
      <span className="md:hidden">
        <StatusSign
          mark={status.mark}
          color={status.color}
          className="size-3.5"
        />
      </span>
    </Sign>
  );
}

const PRIORITY_TONE = { urgent: "negative", high: "notice" } as const;

/**
 * The short form of what a task has, for the row of the list and the card of the board. A card
 * leaves the parent to its link and counts the subtasks here; a row folds them out below, and on a
 * phone it leaves out what a glance does not need.
 */
export function TaskFacts({
  task,
  source,
  card = false,
}: Props & { card?: boolean }) {
  const wide = card ? "" : WIDE;
  const now = new Date();
  const due =
    task.deadline &&
    deadlineText(task.deadline, task.statusCategory, now, source.timeZone);
  const overdue = due?.overdue ? ", überfällig" : "";
  const agent = task.claim?.claimant.type === "agent" && task.claim.claimant;
  const person = !agent && task.claim?.claimant;
  const names = task.projects?.map(({ name }) => name).join(", ");
  const priority = PRIORITY_LABELS[task.priority];
  // Over several projects every task is the own one.
  const assignee =
    !source.acrossProjects &&
    task.assignee &&
    (source.people.find(({ id }) => id === task.assignee)?.name ?? "Unbekannt");
  const progress = card ? subtaskProgress(task) : null;

  // While an agent works on it, that says it already.
  const entered = !agent && task.agent;
  const enteredText = entered && `Agent: ${agentLabel(entered)}`;
  const enteredFact = entered && (
    <span
      data-tip={enteredText as string}
      className={
        card
          ? "bg-accent-soft text-accent order-first inline-flex max-w-full basis-full items-center gap-1.5 rounded-[0.375rem] px-2 py-1 text-xs"
          : "inline-flex"
      }
    >
      {card ? (
        <>
          <Icon name="agent" className="size-3.5" />
          <span aria-hidden="true" className="min-w-0 break-words">
            {entered.name}
          </span>
        </>
      ) : (
        <Avatar name="" agent />
      )}
      <span className="sr-only">{enteredText}</span>
    </span>
  );

  const works = agent && `${actorLabel(agent)} arbeitet daran`;
  const agentFact = agent && (
    <span
      data-tip={works as string}
      className={
        card
          ? "bg-accent-soft text-accent order-first inline-flex max-w-full basis-full items-center gap-1.5 rounded-[0.375rem] px-2 py-1 text-xs"
          : "inline-flex"
      }
    >
      {card ? (
        <>
          <Icon name="agent" className="size-3.5" />
          <span aria-hidden="true" className="min-w-0 break-words">
            {agent.tokenName === null
              ? actorLabel(agent)
              : `Agent „${agent.tokenName}“`}{" "}
            arbeitet daran
          </span>
        </>
      ) : (
        <Avatar name="" agent />
      )}
      <span className="sr-only">{works}</span>
    </span>
  );
  const deadlineFact = task.deadline && due && (
    <Sign
      icon={card ? "calendar" : overdue ? "clock" : undefined}
      full={`Deadline: ${due.text}${overdue}`}
      className={`${overdue ? "text-negative" : ""} ${card ? (overdue ? "font-medium" : "") : "tabular-nums md:min-w-[3.375rem] md:justify-end"}`}
    >
      {shortDate(task.deadline, now, source.timeZone)}
      {card && overdue}
    </Sign>
  );
  const projectFact = names && (
    <Sign full={`Projekt: ${names}`} className={wide}>
      <ProjectNames projects={task.projects!} />
    </Sign>
  );
  const priorityFact = task.priority !== "none" && (
    <Sign full={`Priorität: ${priority}`} className={wide}>
      {card ? (
        <Chip
          tone={
            PRIORITY_TONE[task.priority as keyof typeof PRIORITY_TONE] ??
            "neutral"
          }
        >
          {priority}
        </Chip>
      ) : (
        priority
      )}
    </Sign>
  );
  const labelFacts = task.labels.flatMap((id) => {
    const label = source.labels.find((one) => one.id === id);
    return label
      ? [
          <span
            key={id}
            data-tip={`Etikett: ${label.name}`}
            className={`max-w-full break-words ${wide}`}
          >
            <span className="sr-only">Etikett: </span>
            {label.name}
          </span>,
        ]
      : [];
  });
  const blockedFact = task.blocked && (
    <Sign
      icon="warning"
      full="Blockiert: wartet auf eine andere Aufgabe"
      className="font-medium"
    >
      <span className={wide}>Blockiert</span>
    </Sign>
  );
  const personFact = person && (
    <Actor actor={person} prefix="Übernommen von " />
  );
  const assigneeFact = assignee && (
    <span
      data-tip={`Zuständig: ${assignee}`}
      className="ml-auto inline-flex shrink-0"
    >
      <Avatar name={assignee} id={task.assignee!} />
      <span className="sr-only">{`Zuständig: ${assignee}`}</span>
    </span>
  );

  if (card) {
    return (
      <>
        {agentFact}
        {enteredFact}
        {deadlineFact}
        {projectFact}
        {priorityFact}
        {labelFacts}
        {progress && (
          <Sign icon="tasks" full={`Unteraufgaben: ${progress} abgeschlossen`}>
            {progress.replace(" von ", "/")}
          </Sign>
        )}
        {blockedFact}
        {personFact}
        {assigneeFact}
      </>
    );
  }
  return (
    <>
      {agentFact}
      {enteredFact}
      {personFact}
      {blockedFact}
      {/* A parent the account does not see comes without its title. */}
      {(task.parent || task.hiddenParent) && (
        <Sign
          icon="up"
          full={
            task.parent
              ? `Hauptaufgabe: ${task.parent.title}`
              : "Hauptaufgabe ohne Zugriff"
          }
        >
          <span className="inline-block max-w-40 truncate align-bottom max-md:hidden">
            {task.parent?.title ?? "ohne Zugriff"}
          </span>
        </Sign>
      )}
      {projectFact}
      {priorityFact}
      {deadlineFact}
      {labelFacts}
      {assigneeFact}
    </>
  );
}
