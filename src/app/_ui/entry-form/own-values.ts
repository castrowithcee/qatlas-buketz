import type { FormField } from "@/lib/apps";
import type { FieldType } from "@/lib/fields/value";
import { formatFieldValue } from "../field-value";
import type { OwnEntry } from "./answers";
import type { Texts } from "./form-parts";

/** What an entry has that somebody without an account has sent, as a form takes it. */

type Told = OwnEntry["values"];
type Named = { id: string; name: string | null };

/** Of a value that is chosen, in a select or a link. */
const namedIn = (told: Told[string] | undefined): Named[] =>
  [told ?? []].flat().filter((one) => typeof one === "object");

export const textsOf = (values: Told): Texts =>
  Object.fromEntries(
    Object.entries(values).map(([id, told]) => [
      id,
      [told].flat().map((one) => (typeof one === "object" ? one.id : `${one}`)),
    ]),
  );
export const namesOf = (values: Told): Record<string, string> =>
  Object.fromEntries(
    Object.values(values)
      .flatMap(namedIn)
      .map(({ id, name }) => [id, name ?? "Ohne Namen"]),
  );

/** With what is chosen already, also where nobody else can choose it any more. */
export const withChosen = (fields: FormField[], values: Told): FormField[] =>
  fields.map((field) => {
    const { options, fieldId } = field;
    if (!options) return field;
    const others = namedIn(values[fieldId]).filter(
      ({ id }) => !options.some((option) => option.id === id),
    );
    return { ...field, options: [...options, ...others] as typeof options };
  });

/** The value as text. */
export function valueText(field: FormField, values: Told): string {
  const told = values[field.fieldId];
  if (told === undefined) return "leer";
  const named = namedIn(told);
  if (named.length > 0) {
    return named.map(({ name }) => name ?? "Ohne Namen").join(", ");
  }
  const { type } = field;
  const known: FieldType =
    type === "number" || type === "date" || type === "checkbox" ? type : "text";
  return formatFieldValue(known, told as string, []) ?? "leer";
}

const isSame = (a: string[] = [], b: string[] = []) =>
  a.join("\0") === b.join("\0");

/**
 * What is entered once the entry is another one than that which it was based on: where nothing was entered what it has
 * now. against are the fields that both have changed.
 */
export function rebase(entered: Texts, before: Told, now: Told) {
  const former = textsOf(before);
  const current = textsOf(now);
  const texts = { ...current };
  const against: string[] = [];
  for (const id of new Set([...Object.keys(entered), ...Object.keys(former)])) {
    if (isSame(entered[id], former[id])) continue;
    texts[id] = entered[id] ?? [];
    if (!isSame(entered[id], current[id]) && !isSame(former[id], current[id])) {
      against.push(id);
    }
  }
  return { texts, against };
}
