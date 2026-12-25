import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import type {
  BaseEntry,
  BaseEntryValues,
  BasePerson,
  NumberFormat,
} from "@/lib/bases";
import type { BaseFieldSummary } from "@/lib/bases";
import type { BaseInterval } from "@/lib/bases/rules";
import type { BaseSummary } from "@/lib/bases/view-options";
import { isComputed, type BaseFieldType } from "@/lib/fields/value";
import { shownAs, type EntryField, type ShownAs } from "./types";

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

/** Links and files are edited elsewhere, the rest fills itself. */
export const isEditable = ({ type }: Pick<EntryField, "type">) =>
  !isComputed(type) && type !== "link" && type !== "file" && type !== "button";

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

/** With no more digits than can be read at a glance. */
function shortText(value: number, format: NumberFormat | null): string {
  const size = Math.abs(value);
  const isCurrency = format?.kind === "currency";
  const text = new Intl.NumberFormat("de-DE", {
    ...(isCurrency && {
      style: "currency",
      currency: format.currency,
      minimumFractionDigits: Number.isInteger(value) || size >= 1000 ? 0 : 2,
    }),
    ...(size > 0 && size < 1 && !isCurrency
      ? { maximumSignificantDigits: 3 }
      : { maximumFractionDigits: size >= 1e6 ? 1 : size >= 1000 ? 0 : 2 }),
    ...(size >= 1e6 && { notation: "compact" }),
  }).format(value);
  return format?.kind === "percent" ? `${text}\u00a0%` : text;
}

/** A number that was calculated from many entries, null for how many there are. */
export function amountText(
  value: number,
  field: EntryField | null,
  isShort = false,
): string {
  const format = (field && shownAs(field)?.format) ?? null;
  return isShort ? shortText(value, format) : numberText(value, format);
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

/** The value of any field as text, empty without one. */
export function fieldText(
  { values, links = {}, files = {} }: BaseEntry,
  field: EntryField,
  people: BasePerson[],
): string {
  if (field.type === "link") {
    return (links[field.id]?.targets ?? [])
      .map(({ name }) => name ?? "Ohne Namen")
      .join(", ");
  }
  if (field.type === "file") {
    return (files[field.id]?.files ?? []).map(({ name }) => name).join(", ");
  }
  const as = shownAs(field);
  return as ? valueTexts(as, values[field.id], people).join(", ") : "";
}

const PREVIEWED = 4;
const PREVIEW_LENGTH = 80;

/** The first values beside the name, for one line on a phone. */
export function entryPreview(
  entry: BaseEntry,
  [, ...fields]: EntryField[],
  people: BasePerson[],
): string {
  const texts: string[] = [];
  for (const field of fields) {
    // Neither reads well without the name of its field or in one line.
    const type = shownAs(field)?.type;
    if (type === "checkbox" || type === "long_text") continue;
    const text = fieldText(entry, field, people);
    if (text) texts.push(text.slice(0, PREVIEW_LENGTH));
    if (texts.length === PREVIEWED) break;
  }
  return texts.join(", ");
}

const monthName = new Intl.DateTimeFormat("de-DE", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** What a group of entries is called by its value. */
export function groupText(
  field: EntryField,
  {
    value,
    name,
  }: { value: string | number | boolean | null; name?: string | null },
  interval: BaseInterval,
  people: BasePerson[],
): string {
  if (value === null) return "Ohne Wert";
  const as = shownAs(field);
  if (as?.type === "link") return name ?? "Ohne Namen";
  if (
    typeof value === "string" &&
    as &&
    ["date", "created_at", "updated_at"].includes(as.type)
  ) {
    if (interval === "week") {
      const [year, week] = value.split("-W");
      return `KW ${Number(week)}, ${year}`;
    }
    if (interval === "month") return monthName.format(new Date(`${value}-01`));
    return value.split("-").reverse().join(".");
  }
  return (as && valueTexts(as, value, people).join(", ")) || "Unbekannt";
}

const SHORT: Record<BaseSummary, string> = {
  count: "Anzahl",
  sum: "Summe",
  average: "Ø",
  min: "Min.",
  max: "Max.",
};

/** One value of the last line, such as "Summe 443". */
export function summaryText(
  field: EntryField,
  summary: BaseSummary,
  found: BaseFieldSummary | undefined,
): string {
  if (!found) return `${SHORT[summary]} …`;
  if (summary === "count")
    return `${SHORT.count} ${plain.format(found.filled)}`;
  const value = found[summary] ?? null;
  // An average seldom ends by itself.
  const shown =
    summary === "average" && value !== null
      ? Number(Number(value).toFixed(2))
      : value;
  const as = shownAs(field);
  const text = as && valueTexts(as, shown, []).join("");
  return `${SHORT[summary]} ${text || "–"}`;
}

/** The same for a group, null for a field without one. It says when it lacks something. */
export function groupSummary(
  field: EntryField,
  options: Record<string, BaseSummary>,
  summaries: Record<string, BaseFieldSummary> | undefined,
): string | null {
  const chosen = options[field.id];
  if (!chosen) return null;
  const found = summaries?.[field.id];
  const text = summaryText(field, chosen, found);
  return found?.hidden ? `${text}, ohne Verborgenes` : text;
}

export const countText = (count: number) =>
  `${plain.format(count)} ${count === 1 ? "Eintrag" : "Einträge"}`;
