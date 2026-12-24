"use client";

import { useState } from "react";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import type { FieldOption } from "@/lib/fields";
import { Button } from "./button";
import { COLOR_OPTIONS, ColorDot, ColorSelect } from "./color";
import { EntryTable, NewEntryRow, type Outcome } from "./entry-table";

/**
 * The options of a choice field as a table. Values may name an option, so there is no deleting,
 * only deactivating. Without the callbacks it only shows.
 */
export function FieldOptionTable({
  fieldName,
  options,
  create,
  change,
}: {
  fieldName: string;
  options: FieldOption[];
  /** Gets `name` and `color`. */
  create?: (form: FormData) => Outcome;
  /** Gets `optionId`, `version` and what changes: name, color, after or active. */
  change?: (form: FormData) => Outcome;
}) {
  const [adding, setAdding] = useState(false);
  const send = (
    option: FieldOption,
    values: Record<string, string>,
    version = option.version,
  ) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(values)) form.set(name, value);
    form.set("optionId", option.id);
    form.set("version", String(version));
    return change!(form);
  };
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Optionen</h3>
      <EntryTable<FieldOption>
        label={`Optionen: ${fieldName}`}
        nameTitle="Option"
        rows={options}
        maxLength={ENTRY_NAME_MAX_LENGTH}
        icon={(option) => <ColorDot color={option.color} />}
        {...(change && {
          rename: (option, name, version) => send(option, { name }, version),
          move: (option, after) => send(option, { after: after ?? "" }),
          setActive: (option, active) =>
            send(option, { active: String(active) }),
          actions: (option) =>
            COLOR_OPTIONS.map(({ id, name }) => ({
              id: `color:${id}`,
              group: "Farbe",
              checked: option.color === id,
              label: (
                <span className="flex items-center gap-2">
                  <ColorDot color={id} />
                  {name}
                </span>
              ),
              run: () => send(option, { color: id }),
            })),
        })}
        footer={
          create &&
          adding && (
            <NewEntryRow
              maxLength={ENTRY_NAME_MAX_LENGTH}
              taken={options.map(({ name }) => name)}
              add={create}
              onClose={() => setAdding(false)}
            >
              <ColorSelect />
            </NewEntryRow>
          )
        }
      />
      {create && !adding && (
        <Button
          look="quiet"
          icon="plus"
          onClick={() => setAdding(true)}
          className="self-start text-sm"
        >
          Option hinzufügen
        </Button>
      )}
    </section>
  );
}
