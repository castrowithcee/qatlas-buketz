"use client";

import { ActorMark, actorLabel } from "../_ui/actor";
import { Check } from "../_ui/choice";
import { formatDate } from "../_ui/format";
import { Icon } from "../_ui/icons";
import { SaveMark } from "../_ui/save-state";
import { Status } from "../_ui/status";
import { SECTIONS, statusOf, TODAY, type Task } from "./data";
import { usePrototype } from "./store";

/** Deadline in words that stand without colour. */
export function Deadline({ task }: { task: Task }) {
  if (!task.deadline) return null;
  const late =
    task.deadline < TODAY && statusOf(task.status).category === "open";
  return (
    <span className={late ? "text-negative" : ""}>
      {late ? "überfällig seit" : "bis"} {formatDate(task.deadline)}
    </span>
  );
}

/** Facts that need attention before the task can move on. */
export function TaskNotes({ task }: { task: Task }) {
  const { openDependencies, missingFields, saveStateOf } = usePrototype();
  const open = statusOf(task.status).category === "open";
  const blockers = open ? openDependencies(task) : [];
  const missing = open ? missingFields(task) : [];
  const save = saveStateOf(`task:${task.id}`);
  return (
    <>
      {blockers.length > 0 && (
        <span className="inline-flex items-center gap-1">
          <Icon name="lock" className="size-3.5" />
          wartet auf {blockers.map((t) => t.id).join(", ")}
        </span>
      )}
      {missing.length > 0 && (
        <span className="text-notice inline-flex items-center gap-1">
          <Icon name="warning" className="size-3.5" />
          {missing.map((f) => f.name).join(", ")} fehlt
        </span>
      )}
      {save && save !== "confirmed" && <SaveMark state={save} />}
    </>
  );
}

function Row({ task, child }: { task: Task; child: boolean }) {
  const { go, place, canEdit, toggleDone } = usePrototype();
  const status = statusOf(task.status);
  return (
    <li
      className={`flex items-start gap-1 pr-3 ${child ? "pl-6" : "pl-1"} ${place.aufgabe === task.id ? "bg-active" : ""}`}
    >
      {canEdit ? (
        <Check
          hideLabel
          checked={status.category === "done"}
          onChange={() => toggleDone(task)}
        >
          {task.title} erledigt
        </Check>
      ) : (
        <span className="w-3" />
      )}
      <button
        type="button"
        id={`open-${task.id}`}
        onClick={() => go({ aufgabe: task.id })}
        className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left"
      >
        <span className="min-w-0 flex-1">
          <span
            className={`block text-base leading-6 lg:text-sm ${status.category === "open" ? "font-medium" : "text-muted"}`}
          >
            {task.milestone && (
              <Icon
                name="milestone"
                className="mr-1 inline size-4 align-[-0.15em]"
              />
            )}
            {task.title}
            {task.milestone && <span className="sr-only"> (Meilenstein)</span>}
          </span>
          <span className="text-muted mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[0.8125rem]">
            <Status status={status} />
            <Deadline task={task} />
            <TaskNotes task={task} />
          </span>
        </span>
        {task.claim ? (
          <>
            <ActorMark actor={task.claim.actor} />
            <span className="sr-only">
              übernommen von {actorLabel(task.claim.actor)}
            </span>
          </>
        ) : (
          task.assignee && (
            <span className="text-muted shrink-0 text-[0.8125rem]">
              <span className="sr-only">zuständig </span>
              {task.assignee.split(" ")[0]}
            </span>
          )
        )}
      </button>
    </li>
  );
}

export function TaskList({ tasks }: { tasks: Task[] }) {
  return SECTIONS.map((section) => {
    const inSection = tasks.filter((task) => task.section === section);
    if (inSection.length === 0) return null;
    const ids = new Set(inSection.map((task) => task.id));
    const roots = inSection.filter((t) => !t.parent || !ids.has(t.parent));
    return (
      <section key={section} aria-label={section}>
        <h2 className="mb-2 text-sm font-semibold">
          {section}{" "}
          <span className="text-muted font-normal tabular-nums">
            {inSection.length}
          </span>
        </h2>
        <ul className="border-line bg-surface divide-line divide-y overflow-hidden rounded-lg border">
          {roots.flatMap((task) => [
            <Row key={task.id} task={task} child={false} />,
            ...inSection
              .filter((t) => t.parent === task.id)
              .map((t) => <Row key={t.id} task={t} child />),
          ])}
        </ul>
      </section>
    );
  });
}
