"use client";

import { useRef, useState } from "react";
import { ActorMark, actorLabel } from "../_ui/actor";
import { Segmented } from "../_ui/choice";
import { Icon } from "../_ui/icons";
import { Menu } from "../_ui/menu";
import { Status, StatusMark } from "../_ui/status";
import { SECTIONS, STATUSES, statusOf, type Task } from "./data";
import { usePrototype } from "./store";
import { Deadline, TaskNotes } from "./task-list";

export function TaskBoard({ tasks }: { tasks: Task[] }) {
  const { go, canEdit, editTask, setStatus, place } = usePrototype();
  const [by, setBy] = useState<"status" | "section">("status");
  const [over, setOver] = useState<string>();
  const lanes = useRef<HTMLDivElement>(null);

  const columns = (
    by === "status"
      ? STATUSES.map((s) => ({ id: s.id, name: s.name }))
      : SECTIONS.map((name) => ({ id: name, name }))
  ).map((column) => ({
    ...column,
    tasks: tasks.filter((task) => task[by] === column.id),
  }));
  function move(task: Task, to: string) {
    if (task[by] === to) return;
    if (by === "status") setStatus(task, to);
    else editTask(task.id, { section: to }, "section");
  }

  return (
    <>
      <div className="sm:self-start">
        <Segmented
          label="Spalten nach"
          value={by}
          options={[
            { id: "status", label: "Nach Status" },
            { id: "section", label: "Nach Abschnitt" },
          ]}
          onChange={setBy}
        />
      </div>
      {/* Phone: one column per screen, reached by swiping or by these buttons. */}
      <div
        className="-mx-4 flex [scrollbar-width:none] gap-1 overflow-x-auto px-4 lg:hidden"
        role="group"
        aria-label="Zur Spalte springen"
      >
        {columns.map((column, at) => (
          <button
            key={column.id}
            type="button"
            onClick={() =>
              lanes.current?.children[at]?.scrollIntoView({
                inline: "start",
                block: "nearest",
              })
            }
            className="bg-active shrink-0 rounded-md px-3 text-sm whitespace-nowrap"
          >
            {column.name}{" "}
            <span className="text-muted tabular-nums">
              {column.tasks.length}
            </span>
          </button>
        ))}
      </div>
      <div
        ref={lanes}
        className="relative -mx-4 flex snap-x snap-mandatory scroll-px-4 items-start gap-3 overflow-x-auto px-4 pb-2 lg:mx-0 lg:snap-none lg:px-0"
      >
        {columns.map((column) => (
          <section
            key={column.id}
            aria-label={`${column.name}, ${column.tasks.length} Aufgaben`}
            onDragOver={(event) => {
              event.preventDefault();
              setOver(column.id);
            }}
            onDragLeave={() => setOver(undefined)}
            onDrop={(event) => {
              setOver(undefined);
              const id = event.dataTransfer.getData("text/plain");
              const task = tasks.find((t) => t.id === id);
              if (task) move(task, column.id);
            }}
            className={`w-[calc(100vw-4rem)] max-w-80 shrink-0 snap-start rounded-lg p-2 lg:w-64 ${over === column.id ? "bg-active outline-accent outline-2" : "bg-active/60"}`}
          >
            <h2 className="flex items-center gap-1.5 px-1 pt-1 pb-3 text-sm font-semibold">
              {by === "status" && <StatusMark status={statusOf(column.id)} />}
              {column.name}
              <span className="text-muted font-normal tabular-nums">
                {column.tasks.length}
              </span>
            </h2>
            <ul className="flex flex-col gap-2">
              {column.tasks.map((task) => (
                <li
                  key={task.id}
                  draggable={canEdit}
                  onDragStart={(event) =>
                    event.dataTransfer.setData("text/plain", task.id)
                  }
                  className={`bg-surface rounded-md border ${place.aufgabe === task.id ? "border-control" : "border-line"} ${canEdit ? "lg:cursor-grab" : ""}`}
                >
                  <button
                    type="button"
                    id={`open-${task.id}`}
                    onClick={() => go({ aufgabe: task.id })}
                    className="block w-full px-3 pt-3 pb-1 text-left text-sm font-medium"
                  >
                    {task.title}
                  </button>
                  <div className="text-muted flex min-h-11 items-center gap-2 pb-1 pl-3 text-[0.8125rem]">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
                      {by === "section" && (
                        <Status status={statusOf(task.status)} />
                      )}
                      <Deadline task={task} />
                      <TaskNotes task={task} />
                      {!task.claim && task.assignee && (
                        <span>{task.assignee.split(" ")[0]}</span>
                      )}
                    </div>
                    {task.claim && (
                      <>
                        <ActorMark actor={task.claim.actor} />
                        <span className="sr-only">
                          übernommen von {actorLabel(task.claim.actor)}
                        </span>
                      </>
                    )}
                    {canEdit && (
                      <Menu
                        label={`${task.title} verschieben nach`}
                        value={task[by]}
                        items={columns.map((c) => ({
                          id: c.id,
                          label: c.name,
                        }))}
                        onSelect={(to) => move(task, to)}
                        className="text-muted hover:bg-active px-2"
                      >
                        <Icon name="move" />
                        <span className="lg:sr-only">Verschieben</span>
                      </Menu>
                    )}
                  </div>
                </li>
              ))}
              {column.tasks.length === 0 && (
                <li className="border-control text-muted rounded-md border border-dashed p-3 text-sm">
                  Keine Aufgaben
                </li>
              )}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
