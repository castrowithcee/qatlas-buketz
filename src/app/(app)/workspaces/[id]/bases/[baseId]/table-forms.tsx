"use client";

import { startTransition, useActionState } from "react";
import { Button } from "@/app/_ui/button";
import { controlClass } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { DragArea, DragHandle } from "@/app/_ui/drag";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { Menu } from "@/app/_ui/menu";
import { flatList } from "@/app/_ui/property";
import { useScript } from "@/app/_ui/sidebar-actions";
import { BASE_NAME_MAX_LENGTH } from "@/lib/bases/rules";
import {
  changeTableAction,
  createTableAction,
  type TableState,
} from "../actions";

type Base = { workspaceId: string; baseId: string };
type Table = { id: string; name: string; version: number };

export function CreateTableForm({ workspaceId, baseId }: Base) {
  const [state, action, pending] = useActionState(createTableAction, null);
  return (
    <form action={action} className="flex w-full flex-col gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="baseId" value={baseId} />
      <Field
        label="Name der neuen Tabelle"
        name="name"
        defaultValue={state?.entered?.name}
        autoComplete="off"
        required
        maxLength={BASE_NAME_MAX_LENGTH}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <span>
        <SubmitButton busy={pending}>Tabelle anlegen</SubmitButton>
      </span>
    </form>
  );
}

/** Renames, copies and orders the tables. */
export function TableList({
  workspaceId,
  baseId,
  tables,
}: Base & { tables: Table[] }) {
  // Above the rows, which move.
  const [state, action, pending] = useActionState(changeTableAction, null);

  function move(item: string, after: string | null) {
    const table = tables.find(({ id }) => id === item);
    if (!table) return;
    const form = new FormData();
    const sent = {
      workspaceId,
      baseId,
      tableId: item,
      version: String(table.version),
      command: "move",
      after: after ?? "",
    };
    for (const [name, value] of Object.entries(sent)) form.set(name, value);
    startTransition(() => action(form));
  }

  return (
    <div className="flex flex-col gap-2">
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <DragArea onDrop={({ item, after }) => move(item, after)}>
        <ul aria-label="Tabellen" data-drag-list="tables" className={flatList}>
          {tables.map((table, index) => (
            <TableRow
              key={table.id}
              workspaceId={workspaceId}
              baseId={baseId}
              table={table}
              isFirst={index === 0}
              isLast={index === tables.length - 1}
              answer={state}
              action={action}
              pending={pending}
            />
          ))}
        </ul>
      </DragArea>
    </div>
  );
}

function TableRow({
  workspaceId,
  baseId,
  table,
  isFirst,
  isLast,
  answer,
  action,
  pending,
}: Base & {
  table: Table;
  isFirst: boolean;
  isLast: boolean;
  answer: TableState;
  action: (form: FormData) => void;
  pending: boolean;
}) {
  const script = useScript();
  const unsaved =
    answer?.entered?.tableId === table.id
      ? { ...table, name: answer.entered.name }
      : null;
  const { shown, form } = useDraft(table, {
    answer,
    unsaved,
    fields: (next) => ({ name: [next.name] }),
  });
  return (
    <li data-drag-item={table.id} className="flex min-h-12 items-center gap-1">
      <DragHandle />
      <form
        {...form}
        action={action}
        className="flex min-w-0 flex-1 flex-wrap items-center gap-2 py-1"
      >
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="baseId" value={baseId} />
        <input type="hidden" name="tableId" value={table.id} />
        <input type="hidden" name="version" value={shown.version} />
        <input type="hidden" name="command" value="rename" />
        <input
          name="name"
          aria-label={`Name der Tabelle ${table.name}`}
          defaultValue={shown.name}
          autoComplete="off"
          required
          maxLength={BASE_NAME_MAX_LENGTH}
          className={`${controlClass} min-w-0 flex-1 basis-40`}
        />
        <Button type="submit" disabled={pending}>
          Umbenennen
        </Button>
      </form>
      <span data-drag-menu className="flex shrink-0">
        {script && (
          <Menu
            label={`Aktionen für Tabelle ${table.name}`}
            look="quiet"
            items={[
              { id: "duplicate", label: "Duplizieren", icon: "copy" },
              { id: "up", label: "Nach oben", icon: "up", disabled: isFirst },
              {
                id: "down",
                label: "Nach unten",
                icon: "down",
                disabled: isLast,
              },
            ]}
            onSelect={(command) => {
              const sent = new FormData(form.ref.current!);
              sent.set("command", command);
              startTransition(() => action(sent));
            }}
          />
        )}
      </span>
    </li>
  );
}
