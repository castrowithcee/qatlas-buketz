import type { KeyboardEvent } from "react";
import { FieldInput } from "@/app/_ui/field-input";
import type { BasePerson } from "@/lib/bases";
import type { EntryField } from "./types";

export const INPUT = "input, select, textarea";

/** The input of one field, filled with `texts`. */
export function ValueInput({
  field,
  texts,
  people,
  required = field.required,
  rows,
  onChange,
}: {
  field: EntryField;
  texts: string[];
  people: BasePerson[];
  required?: boolean;
  rows?: number;
  onChange: (texts: string[]) => void;
}) {
  return (
    <FieldInput
      type={field.type}
      name={`field.${field.id}`}
      label={field.name}
      value={field.type === "multi_select" ? texts : (texts[0] ?? null)}
      options={field.options}
      // Somebody who does not see the base stays as long as they are chosen.
      people={people.filter(({ id, member }) => member || texts.includes(id))}
      required={required}
      rows={rows}
      onChange={onChange}
    />
  );
}

/**
 * Sends the form with Enter where the browser would not: from a `Select`, where it would open the list,
 * and from a text of several lines, which begins a new one with Shift. A touch keyboard has no other way to begin one.
 */
export function submitOnEnter(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
  const input = event.target;
  const isLines =
    input instanceof HTMLTextAreaElement &&
    !event.shiftKey &&
    !window.matchMedia("(pointer: coarse)").matches;
  const isSelect =
    input instanceof HTMLButtonElement &&
    input.getAttribute("role") === "combobox";
  if (!isLines && !isSelect) return;
  event.preventDefault();
  input.form!.requestSubmit();
}
