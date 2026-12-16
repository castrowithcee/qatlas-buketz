"use client";

import { useState, type FormEvent } from "react";
import { ActorMark, actorLabel } from "../_ui/actor";
import { Button } from "../_ui/button";
import { Segmented } from "../_ui/choice";
import {
  FilterButton,
  FilterChips,
  type FilterGroup,
  type FilterValue,
} from "../_ui/filter";
import { Sheet } from "../_ui/sheet";
import { Status } from "../_ui/status";
import { PEOPLE, SECTIONS, STATUSES, type Task } from "./data";
import { usePrototype } from "./store";
import { TaskBoard } from "./task-board";
import { TaskList } from "./task-list";
import { TaskTable } from "./task-table";

const GROUPS: FilterGroup[] = [
  {
    id: "status",
    name: "Status",
    options: STATUSES.map((s) => ({ ...s, label: <Status status={s} /> })),
  },
  {
    id: "assignee",
    name: "Zuständig",
    options: PEOPLE.map((name) => ({ id: name, name })),
  },
  {
    id: "section",
    name: "Abschnitt",
    options: SECTIONS.map((name) => ({ id: name, name })),
  },
  {
    id: "claim",
    name: "Gerade übernommen",
    options: [
      { id: "agent", name: "Von einem Agenten" },
      { id: "person", name: "Von einem Menschen" },
    ],
  },
];

function matches(task: Task, filter: FilterValue): boolean {
  const has = (group: string, value: string | undefined) =>
    !filter[group]?.length || (!!value && filter[group].includes(value));
  return (
    has("status", task.status) &&
    has("assignee", task.assignee) &&
    has("section", task.section) &&
    has("claim", task.claim?.actor.kind)
  );
}

/** Who is working right now, and how long the claim still holds. */
function AtWork({ tasks }: { tasks: Task[] }) {
  const { go } = usePrototype();
  const claimed = tasks.filter((task) => task.claim);
  if (claimed.length === 0) return null;
  return (
    <section aria-labelledby="at-work" className="@container">
      <h2 id="at-work" className="text-muted mb-2 text-sm">
        Gerade in Arbeit
      </h2>
      <ul className="border-line bg-surface divide-line divide-y rounded-lg border @4xl:flex @4xl:divide-x @4xl:divide-y-0">
        {claimed.map(({ id, title, claim }) => (
          <li key={id} className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => go({ aufgabe: id })}
              className="hover:bg-active flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm"
            >
              <ActorMark actor={claim!.actor} />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">
                  {actorLabel(claim!.actor)}
                </span>
                <span className="text-muted flex justify-between gap-3">
                  <span className="truncate">{title}</span>
                  <span className="shrink-0 tabular-nums">
                    noch {claim!.left} Min.
                  </span>
                </span>
                <span className="bg-active mt-1.5 block h-1 overflow-hidden rounded-full">
                  <span
                    className="bg-accent block h-full"
                    style={{
                      width: `${(claim!.left / claim!.minutes) * 100}%`,
                    }}
                  />
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function NewTask({ onClose }: { onClose: () => void }) {
  const { addTask, go, drafts, setDraft } = usePrototype();
  const [section, setSection] = useState("Umsetzung");
  const title = drafts["new-task"] ?? "";
  function submit(event: FormEvent) {
    event.preventDefault();
    const id = addTask(title.trim(), section);
    setDraft("new-task", undefined);
    onClose();
    go({ aufgabe: id });
  }
  return (
    <Sheet
      title="Neue Aufgabe"
      onClose={onClose}
      footer={
        <Button
          look="primary"
          type="submit"
          form="new-task"
          disabled={!title.trim()}
        >
          Anlegen
        </Button>
      }
    >
      <form id="new-task" onSubmit={submit} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1 text-sm">
          Titel
          <input
            data-autofocus
            className="border-control bg-surface rounded-md border px-3 text-base"
            value={title}
            onChange={(event) => setDraft("new-task", event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Abschnitt
          <select
            className="border-control bg-surface rounded-md border px-3 text-base"
            value={section}
            onChange={(event) => setSection(event.target.value)}
          >
            {SECTIONS.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      </form>
    </Sheet>
  );
}

export function TaskArea({
  view,
  filter,
  setFilter,
}: {
  view: "liste" | "tabelle" | "board";
  filter: FilterValue;
  setFilter: (value: FilterValue) => void;
}) {
  const { tasks, go, canEdit } = usePrototype();
  const [creating, setCreating] = useState(false);
  const shown = tasks.filter((task) => matches(task, filter));
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="text-2xl font-semibold">
          Aufgaben{" "}
          <span className="text-muted text-sm font-normal tabular-nums">
            {shown.length === tasks.length
              ? tasks.length
              : `${shown.length} von ${tasks.length}`}
          </span>
        </h1>
        <div className="flex flex-wrap items-center gap-2 max-sm:contents">
          <div className="max-sm:order-1 max-sm:flex-1">
            <Segmented
              label="Ansicht"
              value={view}
              options={[
                { id: "liste", label: "Liste" },
                { id: "tabelle", label: "Tabelle" },
                { id: "board", label: "Board" },
              ]}
              onChange={(id) =>
                go({ ansicht: id === "liste" ? undefined : id })
              }
            />
          </div>
          <div className="max-sm:order-1">
            <FilterButton groups={GROUPS} value={filter} onChange={setFilter} />
          </div>
          {canEdit && (
            <Button
              look="primary"
              icon="plus"
              onClick={() => setCreating(true)}
            >
              Aufgabe
            </Button>
          )}
        </div>
      </div>
      <FilterChips groups={GROUPS} value={filter} onChange={setFilter} />
      {view === "liste" && <AtWork tasks={shown} />}
      {shown.length === 0 ? (
        <p className="border-control rounded-lg border border-dashed p-4 text-sm">
          Keine Aufgabe passt zu diesen Filtern.{" "}
          <button
            type="button"
            className="font-medium underline"
            onClick={() => setFilter({})}
          >
            Filter zurücksetzen
          </button>
        </p>
      ) : view === "liste" ? (
        <TaskList tasks={shown} />
      ) : view === "tabelle" ? (
        <TaskTable tasks={shown} />
      ) : (
        <TaskBoard tasks={shown} />
      )}
      {creating && <NewTask onClose={() => setCreating(false)} />}
    </>
  );
}
