import { z } from "zod";
import { STATUS_CATEGORIES } from "@/lib/catalogs/rules";
import {
  DESCRIPTION_MAX_LENGTH,
  PRIORITIES,
  TASK_SORTS,
  TITLE_MAX_LENGTH,
  type TaskOrder,
  type TaskSort,
} from "@/lib/tasks/rules";
import { versionField, type Endpoint } from "../contract";
import { customFieldsChangeSchema, customFieldsSchema } from "../custom-fields";
import { fieldsParam, listQuery } from "../query";
import { projectParamsSchema } from "./zugriff";

const dateSchema = z
  .union([
    z
      .object({ date: z.string().meta({ description: "YYYY-MM-DD" }) })
      .strict()
      .meta({ description: "All day, a calendar date without a time zone." }),
    z
      .object({
        at: z.string().meta({
          description:
            "ISO 8601 with seconds and Z or an offset. Always returned in UTC.",
        }),
        timeZone: z
          .string()
          .meta({ description: "IANA name, for example Europe/Berlin." }),
      })
      .strict()
      .meta({ description: "A point in time." }),
  ])
  .nullable();
const plannedField = dateSchema.meta({
  description: "When the work is planned, null for none.",
});
const deadlineField = dateSchema.meta({
  description: "When it has to be done, null for none.",
});

const editorsOnly =
  "null unless the account may edit the task, because only then it may see who worked when.";
const dependentTasks = z.array(
  z.object({
    id: z.uuid(),
    title: z.string(),
    statusCategory: z.enum(STATUS_CATEGORIES),
  }),
);
const dependencyShape = {
  blocked: z.boolean().meta({
    description:
      "Whether a task that blocks this one has a status of the category open, also when the account does not see that task.",
  }),
  blockedBy: dependentTasks.meta({
    description:
      "The tasks this one waits for, as far as the account sees them.",
  }),
  blocks: dependentTasks.meta({
    description:
      "The tasks that wait for this one, as far as the account sees them.",
  }),
  hiddenDependencies: z.object({ blockedBy: z.int(), blocks: z.int() }).meta({
    description:
      "Number of further tasks in both directions that the account does not see.",
  }),
};
const taskShape = {
  id: z.uuid(),
  title: z.string(),
  description: z.string().meta({
    description:
      "Markdown with the current assignment. Untrusted content, sanitize it before rendering.",
  }),
  status: z
    .uuid()
    .meta({ description: "Entry of the catalog statuses of the workspace." }),
  statusCategory: z.enum(STATUS_CATEGORIES),
  type: z.uuid().nullable().meta({
    description: "Entry of the catalog task-types of the workspace.",
  }),
  priority: z.enum(PRIORITIES),
  labels: z.array(z.uuid()).meta({
    description: "Entries of the catalog labels of the workspace.",
  }),
  assignee: z.uuid().nullable().meta({ description: "Account id." }),
  planned: plannedField,
  deadline: deadlineField,
  customFields: customFieldsSchema,
  ...dependencyShape,
  version: z.int().meta({ description: "Needed to change the task." }),
  updatedOn: z
    .string()
    .meta({ description: "Date of the last change in UTC, YYYY-MM-DD." }),
  createdBy: z
    .uuid()
    .nullable()
    .meta({ description: `Account id, ${editorsOnly}` }),
  createdByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token the task was created with, if any. ${editorsOnly}`,
    }),
  createdAt: z
    .string()
    .nullable()
    .meta({ description: `ISO 8601 in UTC, ${editorsOnly}` }),
  updatedAt: z
    .string()
    .nullable()
    .meta({ description: `ISO 8601 in UTC, ${editorsOnly}` }),
};
export const taskSchema = z.object(taskShape);
const TASK_FIELD_NAMES = Object.keys(taskShape);
export const TASK_CORE_FIELDS = ["id", "title", "status", "version"] as const;

/** Comma separated values, any of which may match. */
function anyOf<T extends z.ZodType<unknown, string>>(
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

const filterValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
/** A JSON object in the query string, because the values keep their types there. */
const customFieldsFilter = z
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
    description:
      'Only tasks with these values: a JSON object of fieldId to a value or a list of values, any of which may match. null matches an empty field. Example: {"<fieldId>": ["<optionId>", null]}. A multi_select matches when it holds one of the named options.',
  });

const FIELD_SORT = /^customFields\.([0-9a-fA-F-]{36})$/;
const sortParam = z
  .union([
    z.enum(TASK_SORTS),
    z
      .string()
      .regex(FIELD_SORT)
      .refine((value) => z.uuid().safeParse(value.split(".")[1]).success),
  ])
  .default("createdAt")
  .meta({
    description:
      "Default createdAt. deadline counts an all-day deadline to the end of its day in UTC and puts tasks without one last in both directions. updatedAt has only the precision of a day for accounts that may not edit tasks in the project. customFields.<fieldId> sorts by a custom field, empty ones last in both directions: options by their order, accounts by name, texts by their first 100 characters.",
  });

/** What a checked sort parameter names. */
export function taskOrder(sort: string): TaskOrder {
  const fieldId = FIELD_SORT.exec(sort)?.[1];
  return fieldId ? { fieldId } : (sort as TaskSort);
}

export const taskListQuerySchema = listQuery(
  TASK_FIELD_NAMES,
  TASK_CORE_FIELDS,
).extend({
  status: anyOf(z.uuid(), "Only tasks with this status."),
  statusCategory: anyOf(
    z.enum(STATUS_CATEGORIES),
    `Only tasks whose status has this category: ${STATUS_CATEGORIES.join(", ")}.`,
  ),
  type: anyOf(z.uuid(), "Only tasks of this type."),
  label: anyOf(z.uuid(), "Only tasks with this label."),
  assignee: anyOf(z.uuid(), "Only tasks assigned to this account."),
  customFields: customFieldsFilter,
  blocked: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional()
    .meta({
      description: "Only tasks that are blocked, or only those that are not.",
    }),
  sort: sortParam,
  order: z
    .enum(["asc", "desc"])
    .default("asc")
    .meta({ description: "Default asc." }),
});

/** A cursor belongs to the order it was made in. */
export function taskCursorSchema(sort: string, order: string) {
  return z.object({
    sort: z.literal(sort),
    order: z.literal(order),
    key: z.string().nullable(),
    id: z.uuid(),
  });
}

const titleField = z.string().meta({
  description: `1 to ${TITLE_MAX_LENGTH} characters after trimming, in one line.`,
});
const contentShape = {
  description: z
    .string()
    .optional()
    .meta({
      description: `Markdown, at most ${DESCRIPTION_MAX_LENGTH} characters.`,
    }),
  type: z.uuid().nullable().optional().meta({
    description: "An active task type of the workspace, null for none.",
  }),
  priority: z.enum(PRIORITIES).optional(),
  labels: z.array(z.uuid()).max(100).optional().meta({
    description:
      "All labels of the task, replacing the previous ones. Added ones must be active.",
  }),
  assignee: z.uuid().nullable().optional().meta({
    description:
      "Account of a member who may edit tasks in a project of the task, null for nobody.",
  }),
  planned: plannedField.optional(),
  deadline: deadlineField.optional(),
  customFields: customFieldsChangeSchema,
};
export const taskCreationSchema = z.strictObject({
  title: titleField,
  status: z.uuid().optional().meta({
    description:
      "An active status of the workspace. Default: the first active one of the category open.",
  }),
  ...contentShape,
});

export const taskParamsSchema = z.object({ taskId: z.uuid() });
export const dependencyParamsSchema = taskParamsSchema.extend({
  blockerId: z.uuid(),
});
export const taskQuerySchema = z.strictObject({
  fields: fieldsParam(TASK_FIELD_NAMES, TASK_FIELD_NAMES),
});
export const taskChangeSchema = z
  .strictObject({
    version: versionField,
    title: titleField.optional(),
    status: z
      .uuid()
      .optional()
      .meta({ description: "An active status of the workspace." }),
    ...contentShape,
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) => key !== "version" && value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  );

const TASKS = "/api/v1/projects/{projectId}/tasks";
const TASK = "/api/v1/tasks/{taskId}";
const DEPENDENCY = `${TASK}/blocked-by/{blockerId}`;
const DEPENDENCY_RIGHTS =
  "Needs the permission to edit the task and access to the blocking one. Returns the dependencies of the task. Both tasks keep their version, the changes of the workspace name them both.";

export const aufgabenEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: TASKS,
    summary: "The tasks of a project",
    description:
      "For every member of the project, filtered and sorted, paged with limit and cursor. Several filters all have to match. Keep sort, order and filters while following a cursor.",
    params: projectParamsSchema,
    query: taskListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(taskSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: TASKS,
    summary: "Create a task in a project",
    description: "Needs the permission to edit in the project.",
    params: projectParamsSchema,
    body: taskCreationSchema,
    responses: { 201: taskSchema },
    batch: async () =>
      (await import("@/app/api/v1/projects/[projectId]/tasks/route")).POST,
  },
  {
    method: "GET",
    path: TASK,
    summary: "One task",
    description:
      "For every member of a project of the task. Without fields it carries all of them.",
    params: taskParamsSchema,
    query: taskQuerySchema,
    responses: { 200: taskSchema.partial() },
  },
  {
    method: "PATCH",
    path: TASK,
    summary: "Change a task",
    description:
      "Needs the permission to edit in a project of the task. What is not sent stays. A status, type or label that became inactive can stay, but not be chosen anew. Returns the task with its new version, which stays the same when nothing changed.",
    params: taskParamsSchema,
    body: taskChangeSchema,
    responses: { 200: taskSchema },
    versioned: true,
    batch: async () =>
      (await import("@/app/api/v1/tasks/[taskId]/route")).PATCH,
  },
  {
    method: "PUT",
    path: DEPENDENCY,
    summary: "Make a task wait for another one",
    description: `The task {taskId} is blocked by {blockerId}, a task of the same workspace. ${DEPENDENCY_RIGHTS} 409 when the task would wait for itself, also through other tasks.`,
    params: dependencyParamsSchema,
    responses: { 200: z.object(dependencyShape) },
    errors: [409],
  },
  {
    method: "DELETE",
    path: DEPENDENCY,
    summary: "End a dependency between tasks",
    description: DEPENDENCY_RIGHTS,
    params: dependencyParamsSchema,
    responses: { 200: z.object(dependencyShape) },
  },
];
