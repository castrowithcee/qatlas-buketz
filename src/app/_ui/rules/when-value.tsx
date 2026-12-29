"use client";

import { Check, Select } from "../choice";
import { DateField } from "../date-field";
import { Field } from "../form";
import type { BaseFieldType } from "@/lib/fields/value";
import type { PeopleScope } from "@/lib/people/rules";
import { valueOptions } from "../value-options";
import type { Named } from "./types";

/** As the value of a trigger: only a change that empties the field. */
export const EMPTIED = "__emptied__";

/** The value a change has to bring, if it is not to count every one. */
export function WhenValue({
  type,
  options,
  people,
  canEmpty,
  value,
  onChange,
  label = "Wert",
  any = "Jeder Wert",
}: {
  /** Null: a rule can only tell that the field changed, not to what. */
  type: BaseFieldType | null;
  options: Named[];
  /** From whom a person is chosen. The options are then only those whose names are known. */
  people?: PeopleScope;
  canEmpty: boolean;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  any?: string;
}) {
  const emptied = canEmpty ? [{ id: EMPTIED, name: "Geleert" }] : [];
  if (type === "text" || type === "number" || type === "date") {
    const input = {
      label: "Wert (freiwillig)",
      value: value === EMPTIED ? "" : value,
      disabled: value === EMPTIED,
      onChange: ({ target }: { target: { value: string } }) =>
        onChange(target.value),
    };
    return (
      <div className="flex flex-col">
        {type === "date" ? (
          <DateField {...input} />
        ) : (
          <Field
            {...input}
            type={type}
            step={type === "number" ? "any" : undefined}
            autoComplete="off"
          />
        )}
        <Check
          checked={value === EMPTIED}
          onChange={({ target }) => onChange(target.checked ? EMPTIED : "")}
        >
          Nur wenn das Feld geleert wird
        </Check>
      </div>
    );
  }
  const values =
    type === null
      ? []
      : type === "checkbox"
        ? [
            { id: "true", name: "Ja" },
            { id: "false", name: "Nein" },
          ]
        : options.filter(
            (option) => option.active !== false || option.id === value,
          );
  if (!people && values.length === 0 && emptied.length === 0) return null;
  return (
    <Select
      label={label}
      empty={any}
      people={people && { scope: people, known: options }}
      options={[...emptied, ...(people ? [] : valueOptions(values, options))]}
      value={value}
      onChange={({ target }) => onChange(target.value)}
    />
  );
}
