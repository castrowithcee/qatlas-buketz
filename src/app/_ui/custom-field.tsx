"use client";

import { Check } from "./choice";
import { formatDate, formatNumber } from "./format";

export const FIELD_TYPES = {
  text: "Text",
  number: "Zahl",
  date: "Datum",
  checkbox: "Checkbox",
  select: "Einfachauswahl",
  multiselect: "Mehrfachauswahl",
  person: "Person",
} as const;
export type FieldType = keyof typeof FIELD_TYPES;

export interface FieldOption {
  id: string;
  name: string;
  /** A used option is switched off instead of deleted; its values stay. */
  inactive?: boolean;
}

export interface FieldDefinition {
  id: string;
  name: string;
  type: FieldType;
  unit?: string;
  options?: FieldOption[];
}

/** undefined is "no value" and stays distinct from 0 and false. */
export type FieldValue = string | number | boolean | string[] | undefined;

export function isEmptyValue(value: FieldValue): boolean {
  return (
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  );
}

export function formatFieldValue(
  field: FieldDefinition,
  value: FieldValue,
): string {
  if (isEmptyValue(value)) return "–";
  const option = (id: unknown) =>
    field.options?.find((o) => o.id === id)?.name ?? String(id);
  switch (field.type) {
    case "number":
      return (
        formatNumber(value as number) + (field.unit ? ` ${field.unit}` : "")
      );
    case "date":
      return formatDate(value as string);
    case "checkbox":
      return value ? "Ja" : "Nein";
    case "select":
      return option(value);
    case "multiselect":
      return (value as string[]).map(option).join(", ");
    default:
      return String(value);
  }
}

const CONTROL =
  "border-control bg-surface w-full rounded-md border px-3 text-base";

/** Input for one value of any field type. The surrounding element shows the field name. */
export function FieldInput({
  id,
  field,
  value,
  people,
  onChange,
}: {
  id: string;
  field: FieldDefinition;
  value: FieldValue;
  people: string[];
  onChange: (value: FieldValue) => void;
}) {
  const choices = (field.options ?? []).filter(
    (o) =>
      !o.inactive ||
      o.id === value ||
      (Array.isArray(value) && value.includes(o.id)),
  );
  switch (field.type) {
    case "checkbox":
      return (
        <select
          id={id}
          className={CONTROL}
          value={value === undefined ? "" : value ? "yes" : "no"}
          onChange={(event) =>
            onChange(
              event.target.value ? event.target.value === "yes" : undefined,
            )
          }
        >
          <option value="">Kein Wert</option>
          <option value="yes">Ja</option>
          <option value="no">Nein</option>
        </select>
      );
    case "select":
    case "person":
      return (
        <select
          id={id}
          className={CONTROL}
          value={(value as string) ?? ""}
          onChange={(event) => onChange(event.target.value || undefined)}
        >
          <option value="">Kein Wert</option>
          {field.type === "person"
            ? people.map((name) => <option key={name}>{name}</option>)
            : choices.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
        </select>
      );
    case "multiselect": {
      const chosen = (value as string[]) ?? [];
      return (
        <div
          role="group"
          aria-label={field.name}
          id={id}
          className="flex flex-wrap gap-x-5"
        >
          {choices.map((o) => (
            <Check
              key={o.id}
              checked={chosen.includes(o.id)}
              onChange={(on) =>
                onChange(
                  on ? [...chosen, o.id] : chosen.filter((c) => c !== o.id),
                )
              }
            >
              {o.name}
            </Check>
          ))}
        </div>
      );
    }
    case "number":
      return (
        <span className="flex items-center gap-2">
          <input
            id={id}
            type="number"
            inputMode="decimal"
            step="any"
            className={`${CONTROL} tabular-nums`}
            value={(value as number) ?? ""}
            onChange={(event) =>
              onChange(
                event.target.value === ""
                  ? undefined
                  : Number(event.target.value),
              )
            }
          />
          {field.unit && <span className="text-muted">{field.unit}</span>}
        </span>
      );
    default:
      return (
        <input
          id={id}
          type={field.type === "date" ? "date" : "text"}
          className={CONTROL}
          value={(value as string) ?? ""}
          onChange={(event) => onChange(event.target.value || undefined)}
        />
      );
  }
}
