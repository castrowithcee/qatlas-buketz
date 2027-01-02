import { z } from "zod";
import { SCHEDULE_RULES } from "@/lib/tasks/schedule";

/**
 * What a saved view may look like. The meaning of the options is that of the display options of the
 * tasks (aufgaben/view-options.ts), here only their shape and size. Without database access.
 */

export const PRESENTATIONS = [
  "list",
  "board",
  "table",
  "calendar",
  "gantt",
] as const;
export type Presentation = (typeof PRESENTATIONS)[number];

export const VIEW_NAME_MAX_LENGTH = 100;
/** Of a column of the table, in CSS pixels at the default text size. */
export const COLUMN_WIDTH = { min: 64, max: 1200 } as const;
/** Of the options as JSON. */
export const OPTIONS_MAX_LENGTH = 16_000;

// PostgreSQL stores neither of them.
const storable = (text: string) => !text.includes("\0") && text.isWellFormed();
const text = (max: number) => z.string().max(max).refine(storable);

/** Trimmed text in one line; null when empty, too long or not storable. */
export function normalizeViewName(input: string): string | null {
  const name = input.trim().replace(/\s+/g, " ");
  return name !== "" && name.length <= VIEW_NAME_MAX_LENGTH && storable(name)
    ? name
    : null;
}

/** What moving a task in time does, for the views of tasks. Without them nothing moves along. */
const scheduleShape = {
  rule: z.enum(SCHEDULE_RULES).optional(),
  skipWeekends: z.boolean().optional(),
};

const optionsSchema = <
  C extends string,
  More extends z.ZodRawShape = Record<never, never>,
>(
  columns: [C, ...C[]],
  defaults: { group: string; sort: string; columns?: C },
  more?: More,
) =>
  z
    .strictObject({
      group: text(60).default(defaults.group),
      sort: text(60).default(defaults.sort),
      descending: z.boolean().default(false),
      columns: z.enum(columns).default((defaults.columns ?? "status") as never),
      filters: z
        .record(text(60), z.array(text(500)).min(1).max(200))
        .refine((filters) => Object.keys(filters).length <= 100)
        .default({}),
      fields: z.array(text(60)).max(200).nullable().default(null),
      widths: z
        .record(text(60), z.int().min(COLUMN_WIDTH.min).max(COLUMN_WIDTH.max))
        .optional(),
      ...(more as More),
    })
    .refine((options) => JSON.stringify(options).length <= OPTIONS_MAX_LENGTH, {
      message: `At most ${OPTIONS_MAX_LENGTH} characters as JSON.`,
    });

export const viewOptionsSchema = optionsSchema(
  ["status", "abschnitt"],
  { group: "abschnitt", sort: "reihenfolge" },
  scheduleShape,
);
/** Of "Meine Aufgaben", which spans projects: their sections and order mean nothing there. */
export const myViewOptionsSchema = optionsSchema(
  ["kategorie", "status", "projekt"],
  { group: "kategorie", sort: "deadline", columns: "kategorie" },
  scheduleShape,
);
/** Of the project overview. */
export const projectViewOptionsSchema = optionsSchema(
  ["status"],
  {
    group: "keine",
    sort: "name",
  },
  { skipWeekends: scheduleShape.skipWeekends },
);
export type StoredViewOptions =
  z.output<typeof viewOptionsSchema> | z.output<typeof myViewOptionsSchema>;
export type StoredProjectViewOptions = z.output<
  typeof projectViewOptionsSchema
>;

export const PROJECT_VIEW_PRESENTATIONS = ["table", "board", "gantt"] as const;
export type ProjectViewPresentation =
  (typeof PROJECT_VIEW_PRESENTATIONS)[number];
