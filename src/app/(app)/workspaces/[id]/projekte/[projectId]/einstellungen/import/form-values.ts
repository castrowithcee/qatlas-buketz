import type { MappingDecision, MappingEntry } from "@/lib/import/mapping";
import { PRIORITIES } from "@/lib/tasks/rules";

/** What the forms of the import send, read back. Without database access. */

const text = (form: FormData, name: string) => String(form.get(name) ?? "");

/** Comma separated values of one input. */
const list = (value: string) =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

/** The settings of a CSV import as csvImportSchema takes them, without the file. */
export function csvOptionsOf(form: FormData) {
  const columns = [...form.keys()].flatMap((key) => {
    const column = Number(/^to\.(\d+)$/.exec(key)?.[1]);
    const to = text(form, key);
    if (!column || to === "") return [];
    return to === "customField"
      ? [
          {
            column,
            to,
            name: text(form, `name.${column}`).trim() || undefined,
            type: text(form, `type.${column}`) || undefined,
          },
        ]
      : [{ column, to }];
  });
  return {
    source: text(form, "source"),
    delimiter: text(form, "delimiter") || undefined,
    columns,
    dateFormat: text(form, "dateFormat") || undefined,
    timeZone: text(form, "timeZone").trim() || undefined,
    listSeparator: text(form, "listSeparator") || undefined,
    decimalSeparator: text(form, "decimalSeparator") || undefined,
    priorityValues: PRIORITIES.flatMap((priority) =>
      list(text(form, `priority.${priority}`)).map((source) => ({
        source,
        priority,
      })),
    ),
    booleanValues: [true, false].flatMap((value) =>
      list(text(form, `boolean.${value}`)).map((source) => ({ source, value })),
    ),
  };
}

/** The choice of a value: "" still open, LEFT_OUT, else the id of a target. */
export const LEFT_OUT = "-";

export const choiceOf = ({ target, decided }: MappingEntry) =>
  target ?? (decided ? LEFT_OUT : "");

/** The value of the source an input belongs to. JSON keeps its line breaks through the form. */
export const keyField = ({ kind, field, source }: MappingDecision) =>
  JSON.stringify([kind, field, source]);

/** The decisions of the choices that differ from what the form was filled with. */
export function changedDecisions(form: FormData): MappingDecision[] {
  return [...form.keys()].flatMap((name) => {
    const n = /^key\.(\d+)$/.exec(name)?.[1];
    if (n === undefined) return [];
    const choice = text(form, `target.${n}`);
    if (choice === "" || choice === text(form, `initial.${n}`)) return [];
    const [kind, field, source] = JSON.parse(text(form, name)) as [
      MappingDecision["kind"],
      string | null,
      string,
    ];
    return [
      { kind, field, source, target: choice === LEFT_OUT ? null : choice },
    ];
  });
}
