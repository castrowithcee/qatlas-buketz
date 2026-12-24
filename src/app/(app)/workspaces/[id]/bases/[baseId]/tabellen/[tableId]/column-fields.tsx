"use client";

import { DeleteBaseSheet } from "@/app/_ui/delete-base";
import { useDisplay } from "@/app/_ui/display-context";
import { shownColumns } from "@/app/_ui/display-options";
import { CreateFieldSheet, EditFieldSheet } from "./felder/field-sheets";
import type { People, Place, ShownField } from "./felder/types";

export type ManagedFields = {
  place: Place;
  fields: ShownField[];
  people: People;
};
/** What was chosen in the menu of a column. */
export type ColumnTask =
  | { kind: "insert"; column: string; side: "left" | "right" }
  | { kind: "edit"; column: string; part?: "description" }
  | { kind: "delete"; column: string };

/** The forms behind the menus of the columns, as they are on the page of the fields. */
export function ColumnFields({
  managed: { place, fields, people },
  task,
  onTask,
}: {
  managed: ManagedFields;
  task: ColumnTask;
  onTask: (next: ColumnTask | null) => void;
}) {
  const { choices, options, onChange } = useDisplay()!;
  const close = () => onTask(null);
  const { column } = task;
  const at = fields.findIndex(({ id }) => id === column);
  if (task.kind === "delete") {
    const field = fields[at];
    return (
      field && (
        <DeleteBaseSheet
          key={column}
          target={{
            kind: "field",
            baseId: place.baseId,
            tableId: place.tableId,
            fieldId: field.id,
            version: field.version,
          }}
          name={field.name}
          onClose={close}
        />
      )
    );
  }
  if (task.kind === "edit") {
    // A new one comes with the next state of the page.
    const field = fields[at];
    return (
      field && (
        <EditFieldSheet
          key={column}
          place={place}
          field={field}
          part={task.part}
          people={people}
          onClose={close}
        />
      )
    );
  }
  const isLeft = task.side === "left";
  return (
    <CreateFieldSheet
      place={place}
      after={fields[isLeft ? at - 1 : at]?.id}
      people={people}
      onClose={close}
      onCreated={(fieldId, hasOptions) => {
        // Without a choice of its own the view shows all in the order of the fields.
        if (options.fields) {
          const shown = shownColumns(choices, options);
          const next = shown.indexOf(column) + (isLeft ? 0 : 1);
          onChange({
            ...options,
            fields: [...shown.slice(0, next), fieldId, ...shown.slice(next)],
          });
        }
        onTask(hasOptions ? { kind: "edit", column: fieldId } : null);
      }}
    />
  );
}
