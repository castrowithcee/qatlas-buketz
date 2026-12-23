import { z } from "zod";
import { normalizeTaskDate } from "@/lib/tasks/rules";

/** Query parameters that several filtered lists share. */

export function anyOf<T extends z.ZodType<unknown, string>>(
  value: T,
  description: string,
) {
  return z
    .string()
    .transform((list) => list.split(","))
    .pipe(z.array(value).max(50))
    .optional()
    .meta({ description: `${description} Comma separated: any of them.` });
}

export const orNone = z.union([
  z.literal("none").transform(() => null),
  z.uuid(),
]);

/** One of the words, or a date up to which the date lies. */
export function dateParam<T extends string>(
  words: readonly T[],
  message: string,
) {
  const isWord = (value: string): value is T =>
    (words as readonly string[]).includes(value);
  return z
    .string()
    .refine(
      (value) => isWord(value) || normalizeTaskDate({ date: value }) !== null,
      message,
    )
    .transform((value) => (isWord(value) ? value : { until: value }))
    .optional();
}

const filterValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
/** A JSON object in the query string, because the values keep their types there. */
export const customFieldsParam = (entries: string) =>
  z
    .string()
    .transform((text, ctx) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "Expected a JSON object." });
        return z.NEVER;
      }
    })
    .pipe(
      z.record(
        z.uuid(),
        z.union([
          filterValue.transform((value) => [value]),
          z.array(filterValue).min(1).max(50),
        ]),
      ),
    )
    .optional()
    .meta({
      description: `Only ${entries} with these values: a JSON object of fieldId to a value or a list of values, any of which may match. null matches an empty field. Example: {"<fieldId>": ["<optionId>", null]}. A multi_select matches when it holds one of the named options.`,
    });

const FIELD_NAME = /^customFields\.([0-9a-fA-F-]{36})$/;
export const fieldName = z
  .string()
  .regex(FIELD_NAME)
  .refine((value) => z.uuid().safeParse(value.split(".")[1]).success);
/** The field a checked customFields.<fieldId> names, or the name as it is. */
export function fieldOr<T>(name: string): T {
  const fieldId = FIELD_NAME.exec(name)?.[1];
  return (fieldId ? { fieldId } : name) as T;
}

export const orderParam = z
  .enum(["asc", "desc"])
  .default("asc")
  .meta({ description: "Default asc." });
