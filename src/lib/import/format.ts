import { z } from "zod";
import {
  COMMENT_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  PRIORITIES,
  TITLE_MAX_LENGTH,
  isComment,
  isDescription,
  normalizeTaskDate,
  normalizeTitle,
  type TaskDate,
} from "@/lib/tasks/rules";

/**
 * The open import format for tasks. Values stay as the source calls them: what they are in Qatlas One
 * is decided by the mapping, not here. Without database access.
 *
 * Messages and paths of a failure must not repeat what was sent, because refusals are stored.
 */

export const IMPORT_FORMAT_VERSION = 1;
/** Below the 10 MB after which Next.js cuts off a body that passes src/proxy.ts. */
export const IMPORT_MAX_BYTES = 8 * 1024 * 1024;
export const IMPORT_MAX_TASKS = 5_000;
export const IMPORT_MAX_COMMENTS = 20_000;
const NAME_MAX_LENGTH = 200;
const MAX_ENTRIES = 100;

// PostgreSQL stores neither of them.
export const storable = (text: string) =>
  !text.includes("\0") && text.isWellFormed();

/** Text that normalize accepts, as it returns it; null refuses it. */
export const checked = (
  normalize: (text: string) => string | null,
  message: string,
) =>
  z
    .string()
    .refine((text) => normalize(text) !== null, { error: message, abort: true })
    // Not a transform, which no response of the API can be described with.
    .overwrite((text) => normalize(text) ?? text);

export const nameField = (description: string) =>
  checked((text) => {
    const name = text.trim();
    return name !== "" && name.length <= NAME_MAX_LENGTH && storable(name)
      ? name
      : null;
  }, `Expected 1 to ${NAME_MAX_LENGTH} characters after trimming, without NUL.`).meta(
    {
      description: `${description} 1 to ${NAME_MAX_LENGTH} characters after trimming.`,
    },
  );

export const refused = (
  ctx: z.RefinementCtx,
  issue: Parameters<z.RefinementCtx["addIssue"]>[0],
) => {
  ctx.addIssue(issue);
  return z.NEVER;
};

/** A list that is counted before zod looks at its entries and reports each wrong one. */
export const listOf = <T extends z.ZodType>(entry: T, max: number) =>
  z.preprocess(
    (value, ctx) =>
      Array.isArray(value) && value.length > max
        ? refused(ctx, { code: "custom", message: `At most ${max} entries.` })
        : value,
    z.array(entry).max(max),
  );

const isoInstant = z.iso.datetime({ offset: true });

/** An instant in UTC, null when it is none or outside the years 1 to 9999. */
export function normalizeInstant(at: string): string | null {
  if (!isoInstant.safeParse(at).success) return null;
  const iso = new Date(at).toISOString();
  return /^(?!0000)\d{4}-/.test(iso) ? iso : null;
}

// Checking a time zone is slow, and an import names a few of them many times.
const knownTimeZones = new Set<string>();

function normalizeDate(input: TaskDate): TaskDate | null {
  if ("date" in input) return normalizeTaskDate(input);
  const at = normalizeInstant(input.at);
  if (!at) return null;
  const date = { at, timeZone: input.timeZone };
  if (!knownTimeZones.has(date.timeZone)) {
    if (!normalizeTaskDate(date)) return null;
    if (knownTimeZones.size < 1000) knownTimeZones.add(date.timeZone);
  }
  return date;
}

const dateField = (description: string) =>
  z
    .union([
      z
        .strictObject({ date: z.string().meta({ description: "YYYY-MM-DD" }) })
        .meta({ description: "All day, a calendar date without a time zone." }),
      z
        .strictObject({
          at: z.string().meta({ description: "ISO 8601 with Z or an offset." }),
          timeZone: z
            .string()
            .meta({ description: "IANA name, for example Europe/Berlin." }),
        })
        .meta({ description: "A point in time." }),
    ])
    .transform((input, ctx): TaskDate => {
      const date = normalizeDate(input);
      if (date) return date;
      ctx.addIssue({ code: "custom", message: "Not a valid date." });
      return z.NEVER;
    })
    .nullable()
    .optional()
    .meta({ description });

const commentSchema = z.strictObject({
  id: nameField("Id in the source, unique among all comments of the import."),
  author: nameField("Name of who wrote it, as shown in the source."),
  createdAt: checked(
    normalizeInstant,
    "Expected ISO 8601 with Z or an offset.",
  ).meta({
    description: "ISO 8601 with Z or an offset.",
  }),
  body: z
    .string()
    .refine(
      isComment,
      `Expected 1 to ${COMMENT_MAX_LENGTH} characters, without NUL.`,
    )
    .meta({
      description: `Markdown, 1 to ${COMMENT_MAX_LENGTH} characters.`,
    }),
});

const textValue = z
  .string()
  .refine(storable, "The text holds characters that cannot be stored.");
const customFieldSchema = z.strictObject({
  name: nameField("Name of the field in the source."),
  value: z
    .union([textValue, z.number(), z.boolean(), listOf(textValue, MAX_ENTRIES)])
    .nullable()
    .meta({
      description:
        "Text, number, true or false, a date as YYYY-MM-DD, options and persons by their name in the source, several options as a list. null for an empty field, which differs from 0 and false.",
    }),
});

export const taskSchema = z.strictObject({
  id: nameField(
    "Id in the source, unique among all tasks of the import. Together with source it finds the task again at the next import into the same project.",
  ),
  title: checked(
    normalizeTitle,
    `Expected 1 to ${TITLE_MAX_LENGTH} characters, without NUL.`,
  ).meta({
    description: `1 to ${TITLE_MAX_LENGTH} characters after trimming, in one line.`,
  }),
  description: z
    .string()
    .refine(
      isDescription,
      `At most ${DESCRIPTION_MAX_LENGTH} characters, without NUL.`,
    )
    .optional()
    .meta({
      description: `Markdown, at most ${DESCRIPTION_MAX_LENGTH} characters.`,
    }),
  status: nameField("Status in the source.").optional(),
  type: nameField("Type of the task in the source.").nullable().optional(),
  priority: z.enum(PRIORITIES).optional().meta({
    description:
      "The priority in Qatlas One. Whoever reads the source translates it.",
  }),
  labels: listOf(nameField("Label in the source."), MAX_ENTRIES)
    .optional()
    .meta({ description: `At most ${MAX_ENTRIES}.` }),
  assignee: nameField(
    "The person in the source, always by the same name or account name.",
  )
    .nullable()
    .optional(),
  planned: dateField("When the work is planned, null for none."),
  deadline: dateField("When it has to be done, null for none."),
  milestone: z.boolean().optional(),
  parent: nameField(
    "Id in the source of the task this one is a subtask of, null for none.",
  )
    .nullable()
    .optional(),
  blockedBy: listOf(nameField("Id of a task in the source."), MAX_ENTRIES)
    .optional()
    .meta({
      description: `The tasks this one waits for, at most ${MAX_ENTRIES}.`,
    }),
  customFields: listOf(customFieldSchema, MAX_ENTRIES)
    .optional()
    .meta({ description: `Each field once, at most ${MAX_ENTRIES}.` }),
  comments: listOf(commentSchema, IMPORT_MAX_COMMENTS)
    .optional()
    .meta({
      description: `At most ${IMPORT_MAX_COMMENTS} in all tasks together.`,
    }),
});

export type ImportedTask = z.output<typeof taskSchema>;

/**
 * Ends at the first wrong task. Collecting what is wrong in all of them takes seconds and more than a
 * gigabyte for a body that is made for it.
 */
const tasksSchema = z.preprocess((value, ctx) => {
  if (!Array.isArray(value)) return value;
  if (value.length > IMPORT_MAX_TASKS) {
    return refused(ctx, {
      code: "custom",
      message: `At most ${IMPORT_MAX_TASKS} tasks. Split them into several imports.`,
    });
  }
  for (const [index, task] of value.entries()) {
    const issue = taskSchema.safeParse(task).error?.issues[0];
    if (issue) {
      return refused(ctx, { ...issue, path: [index, ...issue.path] });
    }
  }
  return value;
}, z.array(taskSchema).max(IMPORT_MAX_TASKS));

/** Reports every id that an earlier entry has already. */
function refuseRepeated(
  entries: { id: string; path: (string | number)[] }[],
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const { id, path } of entries) {
    if (seen.has(id)) {
      ctx.addIssue({ code: "custom", path, message: "It is there twice." });
    }
    seen.add(id);
  }
}

export const importFormatSchema = z
  .strictObject({
    formatVersion: z.literal(IMPORT_FORMAT_VERSION),
    source: nameField(
      "Where the tasks come from, for example github:owner/repository. The same at every import from there, because the ids of the tasks only count within it.",
    ),
    tasks: tasksSchema.meta({
      description: `At most ${IMPORT_MAX_TASKS}, in the order in which they are created. A property that is missing says nothing about the task, while null or an empty list says that it is empty in the source.`,
    }),
  })
  .superRefine(({ tasks }, ctx) => {
    refuseRepeated(
      tasks.map(({ id }, i) => ({ id, path: ["tasks", i, "id"] })),
      ctx,
    );
    const comments = tasks.flatMap((task, i) =>
      (task.comments ?? []).map(({ id }, j) => ({
        id,
        path: ["tasks", i, "comments", j, "id"],
      })),
    );
    if (comments.length > IMPORT_MAX_COMMENTS) {
      ctx.addIssue({
        code: "custom",
        path: ["tasks"],
        message: `At most ${IMPORT_MAX_COMMENTS} comments. Split the tasks into several imports.`,
      });
      return;
    }
    refuseRepeated(comments, ctx);
    tasks.forEach((task, i) =>
      refuseRepeated(
        (task.customFields ?? []).map(({ name }, j) => ({
          id: name,
          path: ["tasks", i, "customFields", j, "name"],
        })),
        ctx,
      ),
    );
  });

export type TaskImportFile = z.output<typeof importFormatSchema>;
