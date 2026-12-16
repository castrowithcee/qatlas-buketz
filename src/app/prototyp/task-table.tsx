"use client";

import { useState } from "react";
import { Button } from "../_ui/button";
import { Check } from "../_ui/choice";
import {
  FieldInput,
  formatFieldValue,
  type FieldDefinition,
  type FieldValue,
} from "../_ui/custom-field";
import { formatNumber } from "../_ui/format";
import { Icon } from "../_ui/icons";
import { SaveMark } from "../_ui/save-state";
import { Sheet } from "../_ui/sheet";
import { StatusMark } from "../_ui/status";
import { PEOPLE, SECTIONS, STATUSES, statusOf, type Task } from "./data";
import { usePrototype } from "./store";
import { useWide } from "./use-wide";

type Builtin = "status" | "assignee" | "section" | "planned" | "deadline";

const BUILTINS: (FieldDefinition & { id: Builtin })[] = [
  { id: "status", name: "Status", type: "select", options: STATUSES },
  { id: "assignee", name: "Zuständig", type: "person" },
  {
    id: "section",
    name: "Abschnitt",
    type: "select",
    options: SECTIONS.map((name) => ({ id: name, name })),
  },
  { id: "planned", name: "Geplant", type: "date" },
  { id: "deadline", name: "Deadline", type: "date" },
];
const isBuiltin = (id: string): id is Builtin =>
  BUILTINS.some((field) => field.id === id);
const valueOf = (task: Task, id: string): FieldValue =>
  isBuiltin(id) ? task[id] : task.fields[id];

function compare(a: FieldValue, b: FieldValue): number {
  if (a === undefined || b === undefined) {
    return a === b ? 0 : a === undefined ? 1 : -1;
  }
  return typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b), "de");
}

/** What fits without scrolling is chosen per kind of device. */
const DEFAULTS = {
  phone: ["status", "aufwand"],
  wide: ["status", "assignee", "deadline", "aufwand", "seitentyp"],
};

function ColumnPicker({
  available,
  chosen,
  onChange,
  onClose,
}: {
  available: FieldDefinition[];
  chosen: string[];
  onChange: (ids: string[]) => void;
  onClose: () => void;
}) {
  const move = (id: string, by: number) => {
    const next = chosen.filter((c) => c !== id);
    next.splice(chosen.indexOf(id) + by, 0, id);
    onChange(next);
  };
  const ordered = [
    ...chosen.map((id) => available.find((f) => f.id === id)!),
    ...available.filter((f) => !chosen.includes(f.id)),
  ];
  return (
    <Sheet title="Felder in der Tabelle" onClose={onClose}>
      <p className="text-muted text-sm">
        Gilt nur für deine Ansicht auf diesem Gerät. Auf dem Handy passen zwei
        Felder neben den Titel, weitere erreichst du durch Schieben.
      </p>
      <ul className="divide-line divide-y">
        {ordered.map((field) => {
          const at = chosen.indexOf(field.id);
          return (
            <li key={field.id} className="flex items-center">
              <div className="flex-1">
                <Check
                  checked={at >= 0}
                  onChange={(on) =>
                    onChange(
                      on
                        ? [...chosen, field.id]
                        : chosen.filter((id) => id !== field.id),
                    )
                  }
                >
                  {field.name}
                </Check>
              </div>
              {at >= 0 && (
                <>
                  <Button
                    look="quiet"
                    icon="arrowUp"
                    label={`${field.name} nach vorn`}
                    disabled={at === 0}
                    onClick={() => move(field.id, -1)}
                  />
                  <Button
                    look="quiet"
                    icon="arrowDown"
                    label={`${field.name} nach hinten`}
                    disabled={at === chosen.length - 1}
                    onClick={() => move(field.id, 1)}
                  />
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

export function TaskTable({ tasks }: { tasks: Task[] }) {
  const store = usePrototype();
  const { fields, canEdit, go, place } = store;
  const device = useWide() ? "wide" : "phone";
  const [columns, setColumns] = useState(DEFAULTS);
  const [picking, setPicking] = useState(false);
  const [sort, setSort] = useState<{ id: string; down: boolean }>();
  const [cell, setCell] = useState<{ task: string; field: string }>();

  const available = [...BUILTINS, ...fields];
  const chosen = columns[device].filter((id) =>
    available.some((f) => f.id === id),
  );
  const shown = chosen.map((id) => available.find((f) => f.id === id)!);
  const key = (task: Task) =>
    sort?.id === "title" ? task.title : valueOf(task, sort!.id);
  const rows = sort
    ? [...tasks].sort((a, b) => compare(key(a), key(b)) * (sort.down ? -1 : 1))
    : tasks;
  const sums = shown.map((field) =>
    field.type === "number"
      ? tasks.reduce(
          (sum, task) => sum + ((valueOf(task, field.id) as number) ?? 0),
          0,
        )
      : undefined,
  );

  function header(id: string, name: string, className: string) {
    const active = sort?.id === id;
    return (
      <th
        key={id}
        scope="col"
        aria-sort={active ? (sort.down ? "descending" : "ascending") : "none"}
        className={`bg-surface border-line border-b p-0 font-normal ${className}`}
      >
        <button
          type="button"
          onClick={() =>
            setSort(
              !active
                ? { id, down: false }
                : sort.down
                  ? undefined
                  : { id, down: true },
            )
          }
          className="text-muted inline-flex items-center gap-1 px-2 text-xs"
        >
          {name}
          {active && (
            <Icon
              name={sort.down ? "arrowDown" : "arrowUp"}
              className="size-3"
            />
          )}
        </button>
      </th>
    );
  }

  const edited = cell && tasks.find((t) => t.id === cell.task);
  const editedField = cell && available.find((f) => f.id === cell.field);
  function setValue(task: Task, id: string, value: FieldValue) {
    if (id === "status") {
      if (value) store.setStatus(task, value as string);
    } else if (isBuiltin(id)) {
      store.editTask(task.id, { [id]: value }, id);
    } else {
      store.editTask(
        task.id,
        { fields: { ...task.fields, [id]: value } },
        `field:${id}`,
      );
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted text-sm">
          {canEdit ? "Wert antippen, um ihn zu ändern." : "Nur ansehen."}
        </p>
        <Button icon="columns" onClick={() => setPicking(true)}>
          Felder ({chosen.length})
        </Button>
      </div>
      <div
        className="border-line bg-surface relative overflow-x-auto rounded-lg border"
        tabIndex={0}
        role="region"
        aria-label="Tabelle der Aufgaben"
      >
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              {header(
                "title",
                "Aufgabe",
                "sticky left-0 z-[1] text-left min-w-36 pl-1",
              )}
              {shown.map((field) =>
                header(
                  field.id,
                  field.name,
                  field.type === "number" ? "text-right" : "text-left",
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((task) => {
              const tone =
                place.aufgabe === task.id ? "bg-active" : "bg-surface";
              return (
                <tr key={task.id}>
                  <th
                    scope="row"
                    className={`border-line sticky left-0 z-[1] border-b p-0 pl-1 text-left font-medium ${tone}`}
                  >
                    <button
                      type="button"
                      id={`open-${task.id}`}
                      onClick={() => go({ aufgabe: task.id })}
                      className="w-full px-2 py-2 text-left leading-5 hover:underline"
                    >
                      {task.title}
                    </button>
                  </th>
                  {shown.map((field) => {
                    const text = formatFieldValue(
                      field,
                      valueOf(task, field.id),
                    );
                    const part = isBuiltin(field.id)
                      ? field.id
                      : `field:${field.id}`;
                    const content = (
                      <>
                        {field.id === "status" && (
                          <StatusMark status={statusOf(task.status)} />
                        )}
                        <span>{text}</span>
                        <SaveMark
                          compact
                          state={store.saves[`task:${task.id}:${part}`]?.state}
                        />
                      </>
                    );
                    const look = `flex w-full min-h-11 items-center gap-1.5 px-2 ${field.type === "number" ? "justify-end tabular-nums whitespace-nowrap" : "text-left"} ${field.type === "date" ? "whitespace-nowrap tabular-nums" : ""} ${text === "–" ? "text-muted" : ""}`;
                    return (
                      <td
                        key={field.id}
                        className={`border-line border-b p-0 ${tone}`}
                      >
                        {canEdit ? (
                          <button
                            type="button"
                            aria-label={`${field.name} von ${task.title}: ${text === "–" ? "kein Wert" : text}. Ändern`}
                            onClick={() =>
                              setCell({ task: task.id, field: field.id })
                            }
                            className={`${look} hover:bg-active`}
                          >
                            {content}
                          </button>
                        ) : (
                          <span className={look}>{content}</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
          {sums.some((sum) => sum !== undefined) && (
            <tfoot>
              <tr>
                <th
                  scope="row"
                  className="text-muted bg-surface sticky left-0 px-3 py-3 text-left text-xs font-normal"
                >
                  Summe
                </th>
                {shown.map((field, at) => (
                  <td
                    key={field.id}
                    className="px-2 py-3 text-right font-medium whitespace-nowrap tabular-nums"
                  >
                    {sums[at] !== undefined &&
                      `${formatNumber(sums[at])} ${field.unit ?? ""}`}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {picking && (
        <ColumnPicker
          available={available}
          chosen={chosen}
          onChange={(ids) => setColumns({ ...columns, [device]: ids })}
          onClose={() => setPicking(false)}
        />
      )}
      {edited && editedField && (
        <Sheet title={editedField.name} onClose={() => setCell(undefined)}>
          <p className="text-muted text-sm">{edited.title}</p>
          <FieldInput
            id="cell"
            field={editedField}
            value={valueOf(edited, editedField.id)}
            people={PEOPLE}
            onChange={(value) => setValue(edited, editedField.id, value)}
          />
          <SaveMark
            state={
              store.saves[
                `task:${edited.id}:${isBuiltin(editedField.id) ? "" : "field:"}${editedField.id}`
              ]?.state
            }
          />
          {store.message && (
            <p className="text-notice text-sm">{store.message}</p>
          )}
        </Sheet>
      )}
    </>
  );
}
