import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import type {
  BaseEntry,
  BaseEntryValues,
  BasePerson,
  NumberFormat,
} from "@/lib/bases";
import { isComputed, type BaseFieldType } from "@/lib/fields/value";
import type { EntryField, ShownAs } from "./types";

/** What the inputs of fields hold, by field id. An empty input has no text. */
export type Texts = Record<string, string[]>;

export const textsOf = (value: BaseEntryValues[string] | undefined) =>
  [value ?? []]
    .flat()
    .map((one) => String(one).replace(/\r\n?/g, "\n"))
    .filter((text) => text !== "");

/** Several options have no order. */
export const sameTexts = (a: string[], b: string[]) =>
  a.length === b.length && a.every((text) => b.includes(text));

/** What the browser sent as Texts, nothing where it is something else. */
export function readTexts(form: FormData, name: string): Texts {
  try {
    const sent: unknown = JSON.parse(String(form.get(name)));
    if (sent === null || typeof sent !== "object") return {};
    return Object.fromEntries(
      Object.entries(sent).flatMap(([id, texts]) =>
        Array.isArray(texts) && texts.every((text) => typeof text === "string")
          ? [[id.toLowerCase(), textsOf(texts)]]
          : [],
      ),
    );
  } catch {
    return {};
  }
}

/** Links are edited elsewhere, the rest fills itself. */
export const isEditable = ({ type }: Pick<EntryField, "type">) =>
  !isComputed(type) && type !== "link";

const moment = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});
const plain = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 10 });
const amounts = new Map<string, Intl.NumberFormat>();

function numberText(value: number, format: NumberFormat | null): string {
  if (format?.kind === "percent") return `${plain.format(value)}\u00a0%`;
  if (format?.kind !== "currency") return plain.format(value);
  const { currency } = format;
  const amount =
    amounts.get(currency) ??
    new Intl.NumberFormat("de-DE", { style: "currency", currency });
  amounts.set(currency, amount);
  return amount.format(value);
}

const NAMED: readonly BaseFieldType[] = ["person", "created_by", "updated_by"];

function oneText(
  { type, format, options }: ShownAs,
  value: string | number | boolean,
  people: BasePerson[],
): string {
  const text = String(value);
  if (type === "number") return numberText(Number(value), format);
  if (type === "date") return text.split("-").reverse().join(".");
  if (type === "checkbox") return value === true ? "Ja" : "Nein";
  if (type === "created_at" || type === "updated_at") {
    return moment.format(new Date(text));
  }
  const choices = NAMED.includes(type)
    ? people
    : type === "single_select" || type === "multi_select"
      ? options
      : null;
  if (!choices) return text;
  return choices.find(({ id }) => id === value)?.name ?? "Unbekannt";
}

/** The parts of a value as German text, none when it is empty. */
export const valueTexts = (
  as: ShownAs,
  value: unknown,
  people: BasePerson[],
): string[] =>
  [(value ?? []) as BaseEntryValues[string]]
    .flat()
    .filter((one) => one !== null)
    .map((one) => oneText(as, one, people));

/** What an entry is called by its first field. */
export const entryName = (
  entry: Pick<BaseEntry, "values">,
  [first]: EntryField[],
  people: BasePerson[],
) =>
  valueTexts(first!, entry.values[first!.id], people).join(", ") ||
  "Ohne Namen";

const PREVIEWED = 4;
const PREVIEW_LENGTH = 80;

/** The first values beside the name, for one line on a phone. */
export function entryPreview(
  { values, links = {} }: BaseEntry,
  [, ...fields]: EntryField[],
  people: BasePerson[],
): string {
  const texts: string[] = [];
  for (const field of fields) {
    // Neither reads well without the name of its field or in one line.
    if (field.type === "checkbox" || field.type === "long_text") continue;
    const text =
      field.type === "link"
        ? (links[field.id]?.targets ?? [])
            .map(({ name }) => name ?? "Ohne Namen")
            .join(", ")
        : field.type === "lookup"
          ? field.reads &&
            valueTexts(field.reads, values[field.id], people).join(", ")
          : valueTexts(field, values[field.id], people).join(", ");
    if (text) texts.push(text.slice(0, PREVIEW_LENGTH));
    if (texts.length === PREVIEWED) break;
  }
  return texts.join(", ");
}
