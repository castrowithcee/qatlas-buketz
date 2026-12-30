"use client";

import type { FieldValue } from "@/lib/fields";
import type { BaseFieldType } from "@/lib/fields/value";
import { Check, controlClass, Select } from "./choice";
import type { PeopleScope } from "@/lib/people/rules";
import { DateField } from "./date-field";
import { useFieldError } from "./field-error";
import { personOptions, valueOptions, type ValueChoice } from "./value-options";

export type FieldChoice = ValueChoice;

const EMPTY = "Kein Wert";

/**
 * Native input for one field value, filled with `value` (null or missing: empty). An empty input
 * submits "" (several options: nothing), so it stays apart from 0 and "false".
 */
export function FieldInput({
  type,
  name,
  label,
  hideLabel,
  value = null,
  options = [],
  people = [],
  scope,
  required,
  errorId,
  empty = EMPTY,
  rows = 2,
  maxLength,
  textLook = {},
  onChange,
}: {
  /** One that can be written: not computed and no link. */
  type: BaseFieldType;
  name: string;
  label: string;
  /** For an input whose name already stands beside it. */
  hideLabel?: boolean;
  value?: FieldValue;
  /** Single and multiple choice. Inactive ones are only offered while chosen. */
  options?: FieldChoice[];
  /** Person: all to choose from, or with `scope` those whose names are known, at least the chosen one. */
  people?: { id: string; name: string }[];
  /** From whom somebody chooses, searched on the server. */
  scope?: PeopleScope;
  required?: boolean;
  /** Of the element that says why the value is not taken. */
  errorId?: string;
  /** Label of the option that stands for no value. */
  empty?: string;
  /** Text. */
  rows?: number;
  maxLength?: number;
  /** Of a text, where it does not look like the other inputs. */
  textLook?: { className?: string; placeholder?: string };
  /** The texts the input would submit, none when it is empty. With it, `value` is controlled. */
  onChange?: (texts: string[]) => void;
}) {
  const chosen = Array.isArray(value) ? value : [value];
  const offered = options.filter(
    (option) => option.active !== false || chosen.includes(option.id),
  );
  const text = value === null ? "" : String(value);
  const bound = onChange
    ? {
        value: text,
        onChange: ({ target }: { target: { value: string } }) =>
          onChange(target.value === "" ? [] : [target.value]),
      }
    : { defaultValue: text };

  const invalid = errorId
    ? { "aria-invalid": true, "aria-describedby": errorId }
    : {};
  const field = useFieldError(invalid);

  if (type === "multi_select") {
    return (
      <fieldset className="flex min-w-0 flex-col text-sm" {...invalid}>
        <legend className={hideLabel ? "sr-only" : "max-w-full wrap-anywhere"}>
          {label}
        </legend>
        {offered.length === 0 && <span className="text-muted">Keine.</span>}
        {offered.map((option) => (
          <Check
            key={option.id}
            name={name}
            value={option.id}
            {...(onChange
              ? {
                  checked: chosen.includes(option.id),
                  onChange: ({ target }: { target: { checked: boolean } }) =>
                    onChange(
                      offered
                        .map(({ id }) => id)
                        .filter((id) =>
                          id === option.id
                            ? target.checked
                            : chosen.includes(id),
                        ),
                    ),
                }
              : { defaultChecked: chosen.includes(option.id) })}
          >
            {option.name}
          </Check>
        ))}
      </fieldset>
    );
  }
  if (type === "checkbox" || type === "single_select" || type === "person") {
    return (
      <Select
        label={label}
        hideLabel={hideLabel}
        name={name}
        required={required}
        {...invalid}
        {...bound}
        empty={empty}
        people={
          type === "person" && scope ? { scope, known: people } : undefined
        }
        options={
          type === "person"
            ? scope
              ? []
              : personOptions(people)
            : type === "single_select"
              ? valueOptions(offered, options)
              : [
                  { id: "true", name: "Ja" },
                  { id: "false", name: "Nein" },
                ]
        }
      />
    );
  }
  if (type === "date") {
    return (
      <DateField
        label={label}
        hideLabel={hideLabel}
        name={name}
        required={required}
        {...invalid}
        {...bound}
      />
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <label className="flex min-w-0 flex-col gap-1">
        <span className={hideLabel ? "sr-only" : "break-words"}>{label}</span>
        {type === "text" || type === "long_text" ? (
          <textarea
            name={name}
            required={required}
            {...field.control}
            rows={rows}
            maxLength={maxLength}
            {...bound}
            className={controlClass}
            {...textLook}
          />
        ) : (
          <input
            name={name}
            required={required}
            {...field.control}
            type={type}
            step={type === "number" ? "any" : undefined}
            {...bound}
            autoComplete="off"
            className={controlClass}
          />
        )}
      </label>
      {field.error}
    </div>
  );
}
