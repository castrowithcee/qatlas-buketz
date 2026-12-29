"use client";

import { Check, Select } from "../choice";
import { Field } from "../form";
import type { BaseFieldType } from "@/lib/fields/value";
import { valueOptions } from "../value-options";
import type { Named } from "./types";

/** As the value of a trigger: only a change that empties the field. */
export const EMPTIED = "__emptied__";

/** The value a change has to bring, if it is not to count every one. */
export function WhenValue({
  type,
  options,
  canEmpty,
  value,
  onChange,
  label = "Wert",
  any = "Jeder Wert",
}: {
  /** Null: a rule can only tell that the field changed, not to what. */
  type: BaseFieldType | null;
  options: Named[];
  canEmpty: boolean;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  any?: string;
}) {
  const emptied = canEmpty ? [{ id: EMPTIED, name: "Geleert" }] : [];
  if (type === "text" || type === "number" || type === "date") {
    return (
      <div className="flex flex-col">
        <Field
          label="Wert (freiwillig)"
          type={type}
          step={type === "number" ? "any" : undefined}
          value={value === EMPTIED ? "" : value}
          disabled={value === EMPTIED}
          autoComplete="off"
          onChange={({ target }) => onChange(target.value)}
        />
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
  if (values.length === 0 && emptied.length === 0) return null;
  return (
    <Select
      label={label}
      empty={any}
      options={[...emptied, ...valueOptions(values, options)]}
      value={value}
      onChange={({ target }) => onChange(target.value)}
    />
  );
}
