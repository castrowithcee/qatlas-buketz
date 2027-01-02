import { z } from "zod";
import { STATUS_CATEGORIES } from "@/lib/catalogs/rules";
import { FIELD_TYPES } from "@/lib/fields/value";
import {
  COMMENT_MAX_LENGTH,
  DEADLINE_PERIODS,
  DESCRIPTION_MAX_LENGTH,
  PRIORITIES,
  SECTION_NAME_MAX_LENGTH,
  SUBTREE_MAX_TASKS,
  SUBTREE_SCOPES,
  TASK_GROUPS,
  TASK_SORTS,
  TITLE_MAX_LENGTH,
  WORKSPACE_TASK_GROUPS,
  type TaskGrouping,
  type TaskOrder,
} from "@/lib/tasks/rules";
import { MAX_MENTIONS, MENTION_PREFIX } from "@/lib/notifications/rules";
import { versionField, type Endpoint } from "../contract";
import { customFieldsChangeSchema, customFieldsSchema } from "../custom-fields";
import {
  anyOf,
  customFieldsParam,
  dateParam,
  fieldName,
  fieldOr,
  orderParam,
  orNone,
} from "../params";
import { fieldsParam, listQuery } from "../query";
import { deletedTaskId, taskId, taskList } from "../task-ids";
import { mentionFormat } from "./mention-format";
import { linksFieldSchema } from "./verweise";
import { projectParamsSchema, workspaceParamsSchema } from "./zugriff";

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
const DESCRIPTION_MENTIONS = `${mentionFormat("/api/v1/tasks/{taskId}/mentionable")} Any other mention stays text and is no error.`;
export const plannedField = dateSchema.meta({
  description: "When the work is planned, null for none.",
});
export const deadlineField = dateSchema.meta({
  description: "When it has to be done, null for none.",
});

const historyOnly =
  "null unless the account may see the history in a project of the task, because only then it may see who worked when.";
/** How people and agents name a task. */
export const shortIdField = z.string().meta({
  description:
    "The short id of the task, such as WEB-12: the code of a project and the number of the task there. The project is the one it was created in, or another one of the task where the account does not see that. It changes with the code. Former ones and those of other projects lead to the task as well, and every endpoint takes one wherever it takes the id of a task.",
});
const dependentTask = z.object({
  id: z.uuid(),
  shortId: shortIdField,
  title: z.string(),
  statusCategory: z.enum(STATUS_CATEGORIES),
});
const dependentTasks = z.array(dependentTask);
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
const hierarchyShape = {
  parent: dependentTask.nullable().meta({
    description:
      "The task this one is a subtask of. null for none, and for one the account does not see.",
  }),
  hiddenParent: z.boolean().meta({
    description: "Whether there is a parent that the account does not see.",
  }),
  subtasks: dependentTasks.meta({
    description:
      "The tasks directly below this one, as far as the account sees them.",
  }),
  hiddenSubtasks: z.int().meta({
    description:
      "Number of further tasks directly below that the account does not see.",
  }),
  openSubtasks: z.int().meta({
    description:
      "How many tasks directly below have a status of the category open, including those the account does not see. They stay open when this task gets done.",
  }),
};
/** Answers of the operations that take everything below the task along. */
const subtreeShape = {
  subtree: z.object({
    affected: dependentTasks.meta({
      description: "The tasks below, at any depth, that changed along.",
    }),
    hidden: z.int().meta({
      description:
        "Number of further tasks below that the account does not see. They did not change.",
    }),
  }),
};
const scopeField = z.enum(SUBTREE_SCOPES).optional().meta({
  description:
    "subtree, the default: this task and everything below it, at any depth. task: this one alone, subtree in the answer is empty then.",
});
const subtasksField = z.int().meta({
  description: "Number of tasks below, at any depth, that would change along.",
});
export const actorSchema = z
  .object({
    type: z.enum(["agent", "account"]),
    tokenName: z
      .string()
      .nullable()
      .meta({ description: "Present name of the agent." }),
    account: z
      .object({
        id: z.uuid(),
        name: z.string(),
        workspaceAgent: z.literal(true).optional().meta({
          description:
            "It is an agent of the workspace, which belongs to no person. tokenName is its name then.",
        }),
      })
      .nullable()
      .meta({ description: "A deleted account is called 'Gelöschtes Konto'." }),
  })
  .meta({
    description:
      "Who acted. With type agent it was an agent with a token of the account, not the person. Show tokenName first then.",
  });
export const claimSchema = z.object({
  claimant: actorSchema,
  expiresAt: z.string().meta({ description: "ISO 8601 in UTC." }),
});
export const scanStatusSchema = z
  .enum(["pending", "clean", "unscanned", "blocked"])
  .meta({
    description:
      "State of the virus scan of this version. pending: not scanned yet, only the account that uploaded it sees it. clean: scanned without a finding. unscanned: usable, but not known to be clean, because it is encrypted, beyond the limits of the scanner or was never scanned. blocked: malware was found, nobody can download it and only the account that uploaded it still sees it.",
  });
export const findingSchema = z
  .object({
    version: z.int().meta({ description: "The blocked version." }),
    name: z.string().meta({ description: "Its name. Untrusted." }),
    threat: z.string().meta({ description: "What the scanner found." }),
  })
  .nullable()
  .meta({
    description:
      "The version this account uploaded last and that the virus scan blocked, until there is a newer one. The other fields show the version before, if there is one. Null for every other account.",
  });
export const attachmentShape = {
  id: z.uuid(),
  project: z.uuid().meta({
    description:
      "The project of the task that the file lies in. Only who sees it learns of the attachment.",
  }),
  file: z.uuid().meta({
    description: "Id of the file, whose content /api/v1/files/{fileId} has.",
  }),
  name: z.string().meta({
    description:
      "Name of the file. Untrusted, never use it as a path unchecked.",
  }),
  contentType: z.string().meta({
    description:
      "Determined by the server from the content, application/octet-stream when it is not clearly a known type.",
  }),
  size: z.int().meta({ description: "In bytes." }),
  fileVersion: z
    .int()
    .meta({ description: "The current version of the file." }),
  scanStatus: scanStatusSchema,
  finding: findingSchema,
  attachedBy: actorSchema,
  attachedOn: z.string().meta({ description: "Date in UTC, YYYY-MM-DD." }),
  attachedAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC, null unless the account may see the history in the project of the file. Also null for what stays with the history of another place that the file was in.",
  }),
};
const projectsShape = {
  projects: z.array(z.object({ id: z.uuid(), name: z.string() })).meta({
    description: "The projects of the task that the account sees.",
  }),
  hiddenProjects: z.int().meta({
    description: "How many other projects the task is in.",
  }),
};
const requirementShape = {
  incomplete: z.boolean().meta({
    description:
      "Whether a required custom field is empty. The task cannot get a status of the category done then. Independent of the current status: a task that was done before stays done.",
  }),
  missingFields: z
    .array(
      z.object({
        id: z.uuid().meta({ description: "The key in customFields." }),
        name: z.string(),
        type: z.enum(FIELD_TYPES),
        options: z
          .array(
            z.object({ id: z.uuid(), name: z.string(), active: z.boolean() }),
          )
          .nullable()
          .meta({
            description:
              "Only active ones can be chosen. null for a type without options.",
          }),
        projects: z.array(z.object({ id: z.uuid(), name: z.string() })).meta({
          description:
            "The projects of the task that require the field, as far as the account sees them.",
        }),
        hiddenProject: z.boolean().meta({
          description:
            "Whether a further project requires it that the account does not see.",
        }),
      }),
    )
    .meta({
      description:
        "The required fields that are empty. Whoever may edit the task can set them with customFields, also when only a project it does not see requires them.",
    }),
};
const taskShape = {
  id: z.uuid(),
  shortId: shortIdField,
  title: z.string(),
  description: z.string().meta({
    description:
      "Markdown with the current assignment. Untrusted content, sanitize it before rendering. A single task always holds the current text, a list may show it as it was up to a minute ago.",
  }),
  descriptionRevision: z.int().meta({
    description:
      "The revision of the description next to it. Send it back with a changed description, see PATCH /api/v1/tasks/{taskId}.",
  }),
  status: z
    .uuid()
    .meta({ description: "Entry of the catalog statuses of the workspace." }),
  statusCategory: z.enum(STATUS_CATEGORIES),
  type: z.uuid().nullable().meta({
    description: "Entry of the catalog task-types of the workspace.",
  }),
  priority: z.enum(PRIORITIES),
  milestone: z.boolean().meta({ description: "Marked as a milestone." }),
  labels: z.array(z.uuid()).meta({
    description: "Entries of the catalog labels of the workspace.",
  }),
  assignee: z.uuid().nullable().meta({ description: "Account id." }),
  agent: z
    .object({
      id: z.uuid(),
      name: z.string(),
      account: z
        .object({ id: z.uuid(), name: z.string() })
        .meta({ description: "Whose agent it is." }),
      workspace: z.literal(true).optional().meta({
        description:
          "An agent of the workspace, which belongs to no person: account is the virtual one that it acts as.",
      }),
    })
    .nullable()
    .meta({
      description:
        "The agent that is to do the task, null for none. Says nothing about who is working on it, that is claim. It is null again once the agent or its account may no longer edit the task.",
    }),
  planned: plannedField,
  deadline: deadlineField,
  customFields: customFieldsSchema,
  ...dependencyShape,
  ...hierarchyShape,
  ...projectsShape,
  ...requirementShape,
  claim: claimSchema.nullable().meta({
    description:
      "Who is working on the task and until when, null while nobody has claimed it.",
  }),
  attachments: z.array(z.object(attachmentShape)).meta({
    description:
      "The attached files in the order they were attached, as far as the account sees their project. Of others nothing tells. Attaching and detaching do not change the version of the task.",
  }),
  version: z.int().meta({
    description:
      "Needed to change the task, except for a description that is sent with its descriptionRevision.",
  }),
  updatedOn: z
    .string()
    .meta({ description: "Date of the last change in UTC, YYYY-MM-DD." }),
  createdOn: z
    .string()
    .meta({ description: "Date of the creation in UTC, YYYY-MM-DD." }),
  createdBy: z
    .uuid()
    .nullable()
    .meta({ description: `Account id, ${historyOnly}` }),
  createdByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token the task was created with, if any. ${historyOnly}`,
    }),
  createdAt: z
    .string()
    .nullable()
    .meta({ description: `ISO 8601 in UTC, ${historyOnly}` }),
  updatedAt: z
    .string()
    .nullable()
    .meta({ description: `ISO 8601 in UTC, ${historyOnly}` }),
};
export const taskSchema = z.object(taskShape);
export const TASK_FIELD_NAMES = Object.keys(taskShape);
const placementShape = {
  section: z.uuid().nullable().meta({
    description: "Section of the task in the project, null for none.",
  }),
  position: z.string().meta({
    description:
      "Place of the task in the project, across all sections. A decimal number that only serves to compare.",
  }),
};
const listedShape = {
  ...taskShape,
  ...placementShape,
  placementVersion: z.int().meta({
    description: "Needed to move the task within the project.",
  }),
};
export const TASK_CORE_FIELDS = [
  "id",
  "shortId",
  "title",
  "status",
  "version",
] as const;

const sortParam = z
  .union([z.enum(TASK_SORTS), fieldName])
  .default("createdAt")
  .meta({
    description:
      "Default createdAt. position is the order of the project, which is also the order within each section. deadline counts an all-day deadline to the end of its day in UTC and puts tasks without one last in both directions. updatedAt has only the precision of a day for accounts that may not see the history in the project. customFields.<fieldId> sorts by a custom field, empty ones last in both directions: options by their order, accounts by name, texts by their first 100 characters.",
  });

/** What a checked sort parameter names. */
export function taskOrder(sort: string): TaskOrder {
  return fieldOr<TaskOrder>(sort);
}

const UNTIL =
  "none: tasks without a deadline. YYYY-MM-DD: deadline up to and including this day in UTC. An all-day deadline counts to the end of its day in UTC.";
const OVERDUE =
  "overdue: the status has the category open and the deadline has passed.";
const deadlineFilter = dateParam(
  ["overdue", "none"],
  "Expected overdue, none or a date YYYY-MM-DD.",
).meta({ description: `${OVERDUE} ${UNTIL}` });

/** The filters of the list and of the counts. */
const taskFilterShape = {
  status: anyOf(z.uuid(), "Only tasks with this status."),
  statusCategory: anyOf(
    z.enum(STATUS_CATEGORIES),
    `Only tasks whose status has this category: ${STATUS_CATEGORIES.join(", ")}.`,
  ),
  type: anyOf(orNone, "Only tasks of this type, none for those without one."),
  label: anyOf(
    orNone,
    "Only tasks with this label, none for those without any.",
  ),
  assignee: anyOf(
    orNone,
    "Only tasks assigned to this account, none for those assigned to nobody.",
  ),
  agent: anyOf(
    z.union([z.literal("me"), orNone]),
    "Only tasks for this agent: me for that of the token, none for those without one. A session has no agent, so me finds nothing.",
  ),
  priority: anyOf(
    z.enum(PRIORITIES),
    `Only tasks with this priority: ${PRIORITIES.join(", ")}.`,
  ),
  deadline: deadlineFilter,
  customFields: customFieldsParam("tasks"),
  blocked: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional()
    .meta({
      description: "Only tasks that are blocked, or only those that are not.",
    }),
  claimed: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional()
    .meta({
      description: "Only tasks with an active claim, or only those without.",
    }),
  milestone: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional()
    .meta({
      description: "Only milestones, or only tasks that are none.",
    }),
  incomplete: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional()
    .meta({
      description:
        "Only tasks with an empty required field, or only those without. Combine it with statusCategory to leave out those that are done already.",
    }),
  section: anyOf(
    orNone,
    "Only tasks in this section of the project, none for those without one.",
  ),
  parent: taskList(
    "Only tasks directly below this one, none for those without a parent. A task whose parent the account does not see has one. The id of a hidden task finds nothing, like an unknown one.",
  ),
};

export const taskListQuerySchema = listQuery(
  Object.keys(listedShape),
  TASK_CORE_FIELDS,
).extend({
  ...taskFilterShape,
  assignee: anyOf(
    z.union([z.literal("me"), orNone]),
    "Only tasks assigned to this account: me for the own one, none for those assigned to nobody.",
  ),
  sort: sortParam,
  order: orderParam,
});

export const taskCountQuerySchema = z.strictObject({
  ...taskFilterShape,
  groupBy: z.union([z.enum(TASK_GROUPS), fieldName]).meta({
    description:
      "What to count by. customFields.<fieldId> takes a single_select, person or checkbox field of the tasks in the project.",
  }),
});

/** What a checked groupBy parameter names. */
export function taskGrouping<G = TaskGrouping>(groupBy: string): G {
  return fieldOr<G>(groupBy);
}

const PERIODS =
  "past: passed, but the status is no longer open. today, thisWeek, nextWeek, later: not passed yet, on this day, later in this week, in the next one or after it. A deadline lies in exactly one of these periods. Days and weeks, Monday to Sunday, are those of UTC.";
const workspaceFilterShape = {
  ...taskFilterShape,
  project: anyOf(
    z.uuid(),
    "Only tasks in this project, also when it is archived. Without it the tasks of all projects of the workspace that are not archived. The id of a project the account does not see finds nothing, like an unknown one.",
  ),
  assignee: anyOf(
    z.union([z.literal("me"), orNone]),
    "Only tasks assigned to this account: me for the own one, none for those assigned to nobody.",
  ),
  deadline: dateParam(
    [...DEADLINE_PERIODS, "none"],
    `Expected ${DEADLINE_PERIODS.join(", ")}, none or a date YYYY-MM-DD.`,
  ).meta({ description: `${OVERDUE} ${PERIODS} ${UNTIL}` }),
  section: anyOf(
    orNone,
    "Only tasks in this section of one of the projects, none for those that are in one of them without a section.",
  ),
};
export const WORKSPACE_TASK_CORE_FIELDS = [
  ...TASK_CORE_FIELDS,
  "projects",
] as const;
export const workspaceTaskListQuerySchema = listQuery(
  TASK_FIELD_NAMES,
  WORKSPACE_TASK_CORE_FIELDS,
).extend({
  ...workspaceFilterShape,
  sort: sortParam.meta({
    description:
      "Default createdAt. position is the order within a project, of several projects the first place counts. deadline counts an all-day deadline to the end of its day in UTC and puts tasks without one last in both directions. updatedAt has only the precision of a day unless the account may edit in every project it asks for. customFields.<fieldId> sorts by a custom field of any project the account sees, empty ones last in both directions: options by their order, accounts by name, texts by their first 100 characters.",
  }),
  order: orderParam,
});
export const workspaceTaskCountQuerySchema = z.strictObject({
  ...workspaceFilterShape,
  groupBy: z.union([z.enum(WORKSPACE_TASK_GROUPS), fieldName]).meta({
    description:
      "What to count by. A task counts in each of its projects or sections, as far as the filters let them through. statusCategory counts by the category of the status: open, done or discarded, whatever the statuses are called. customFields.<fieldId> takes a single_select, person or checkbox field of the tasks in any project the account sees.",
  }),
});

/** The query parameters of the list and of the counts that a saved view keeps. */
export const workspaceViewOptionsSchema = z.strictObject({
  ...workspaceFilterShape,
  sort: sortParam,
  order: orderParam,
  groupBy: workspaceTaskCountQuerySchema.shape.groupBy.optional(),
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
      description: `Markdown, at most ${DESCRIPTION_MAX_LENGTH} characters. ${DESCRIPTION_MENTIONS}`,
    }),
  type: z.uuid().nullable().optional().meta({
    description: "An active task type of the workspace, null for none.",
  }),
  priority: z.enum(PRIORITIES).optional(),
  milestone: z.boolean().optional().meta({
    description:
      "Marks the task as a milestone, false removes the mark. Default false.",
  }),
  labels: z.array(z.uuid()).max(100).optional().meta({
    description:
      "All labels of the task, replacing the previous ones. Added ones must be active.",
  }),
  assignee: z.uuid().nullable().optional().meta({
    description:
      "Account of a member who may edit tasks in a project of the task, null for nobody.",
  }),
  agent: z
    .union([z.literal("me"), z.uuid()])
    .nullable()
    .optional()
    .meta({
      description:
        "The agent that is to do the task, null for none. Only an own one that may edit in a project of the task with one of its tokens, or that has no valid token yet. An agent enters itself alone, as me or with its id, where there is none, and removes only itself. Only a person in a session replaces or removes another one.",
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

export const taskParamsSchema = z.object({ taskId: taskId() });
const deletedTaskParamsSchema = z.object({ taskId: deletedTaskId() });
export const parentChangeSchema = z.strictObject({
  version: versionField,
  parent: taskId(
    "A task of the same workspace. null: the task no longer is a subtask.",
  ).nullable(),
});
export const dependencyParamsSchema = taskParamsSchema.extend({
  blockerId: taskId(),
});
export const taskQuerySchema = z.strictObject({
  fields: fieldsParam(TASK_FIELD_NAMES, TASK_FIELD_NAMES),
});
/** Beside the fields of a task, only when they are asked for. */
export const taskContextShape = {
  workspaceId: z.uuid().meta({ description: "Only with fields." }),
  names: z
    .object({
      status: z.string(),
      type: z.string().nullable(),
      labels: z.array(z.string()),
      assignee: z.string().nullable().meta({
        description:
          "Null for nobody, and for whoever the list of people of the workspace would not have for this caller.",
      }),
    })
    .nullable()
    .meta({
      description:
        "Only with fields: what status, type, labels and assignee are called. Null when the caller does not see the catalogs of the workspace.",
    }),
};
/** Of one task, which can also tell its links. */
export const taskReadQuerySchema = z.strictObject({
  fields: fieldsParam(
    [...TASK_FIELD_NAMES, "workspaceId", "names", "links"],
    TASK_FIELD_NAMES,
  ),
});
export const taskChangeSchema = z
  .strictObject({
    version: versionField.meta({
      description:
        "The version this change is based on. Required here or in If-Match, but not for a description with its descriptionRevision and nothing else.",
    }),
    title: titleField.optional(),
    status: z
      .uuid()
      .optional()
      .meta({ description: "An active status of the workspace." }),
    ...contentShape,
    description: contentShape.description.meta({
      description: `The whole text as Markdown, at most ${DESCRIPTION_MAX_LENGTH} characters. Send it with descriptionRevision. ${DESCRIPTION_MENTIONS}`,
    }),
    descriptionRevision: z.int().min(0).max(999_999_999).optional().meta({
      description:
        "The revision of the description that the new one was made from. What others wrote since is kept and joined with it.",
    }),
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) =>
          key !== "version" &&
          key !== "descriptionRevision" &&
          value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  )
  .refine(
    ({ description, descriptionRevision }) =>
      descriptionRevision === undefined || description !== undefined,
    {
      path: ["descriptionRevision"],
      message: "It belongs to a description.",
    },
  );

export const entryOrder = z
  .enum(["asc", "desc"])
  .default("asc")
  .meta({ description: "By time. Default asc, desc starts with the newest." });
const nextCursorSchema = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});
const timeOrNull = z.string().nullable();

export const authorSchema = z.union([
  actorSchema,
  z
    .object({
      type: z.literal("import"),
      name: z.string().meta({
        description:
          "As the source calls the author. Untrusted content, not an account.",
      }),
      importedBy: actorSchema,
    })
    .meta({
      description:
        "Somebody else wrote it in the source of an import. Show name and that it is imported, not importedBy as its author. The time is that in the source. Nobody can change its text, and deleting it needs the permission to manage a project of the task.",
    }),
]);

/** What the comments of a task and of an entry of a base share. mentionable as in commentBody. */
export const commentParts = (mentionable: string) => ({
  id: z.uuid(),
  body: z
    .string()
    .nullable()
    .meta({
      description: `Markdown, null for a deleted comment. Untrusted content, sanitize it before rendering. A link to qatlas-one:account/<account id> mentions that account, its text is not checked: take the name from GET ${mentionable}.`,
    }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  editedAt: timeOrNull.meta({ description: "Time of the last edit." }),
  deletedAt: timeOrNull.meta({ description: "Set for a deleted comment." }),
  version: z
    .int()
    .meta({ description: "Needed to change or delete the comment." }),
});
const TASK_MENTIONABLE = "/api/v1/tasks/{taskId}/mentionable";
const commentShape = {
  ...commentParts(TASK_MENTIONABLE),
  task: z.uuid().meta({ description: "Id of the task." }),
  author: authorSchema,
};
export const commentSchema = z.object(commentShape);
export const COMMENT_CORE_FIELDS = [
  "id",
  "author",
  "body",
  "createdAt",
  "version",
] as const;
export const commentListQuerySchema = listQuery(
  Object.keys(commentShape),
  COMMENT_CORE_FIELDS,
).extend({ order: entryOrder });

const historyShape = {
  id: z.uuid(),
  field: z.string().meta({
    description:
      "created (newValue is the title), deleted, restored, a field of the task, or customFields.<fieldId>. blockedBy and blocks name one dependency that was added or removed, parent and subtasks one task above or below, projects one project. attachments names one file that was attached or detached as { file, name }, an entry that exists only for those who may see the history in the project of the file. section and position tell a move as { project, section } or { project, position }. claim tells with { expiresAt } that the task was claimed, the claim extended or, with null, released.",
  }),
  oldValue: z.unknown().meta({
    description:
      "In the form the task carries the field, null for nothing. Of a description only { length }.",
  }),
  newValue: z.unknown().meta({ description: "Like oldValue." }),
  hidden: z.boolean().meta({
    description:
      "Whether the entry names a task or a project the account does not see. Both values are null then.",
  }),
  actor: actorSchema,
  createdAt: z.string().meta({
    description: "ISO 8601 in UTC. Entries of one change share it.",
  }),
  automation: z
    .object({ id: z.uuid().nullable(), projectId: z.uuid().nullable() })
    .nullable()
    .meta({
      description:
        "Not null when a rule of a project made the change for the account in actor. Both ids are null unless the account may manage the project of the rule, and once the rule is deleted.",
    }),
};
export const historyEntrySchema = z.object(historyShape);
export const HISTORY_CORE_FIELDS = [
  "id",
  "field",
  "oldValue",
  "newValue",
  "actor",
  "createdAt",
  "automation",
] as const;
export const historyListQuerySchema = listQuery(
  Object.keys(historyShape),
  HISTORY_CORE_FIELDS,
).extend({ order: entryOrder });

/** Cursor of comments and history: the last entry, in the order it was made in. */
export function entryCursorSchema(order: string) {
  return z.object({ order: z.literal(order), id: z.uuid() });
}

export const versionNumber = z.coerce.number().int().min(1).max(999_999_999);
const versionShape = {
  number: z.int().meta({
    description:
      "Counts the versions of the text from 1. Not the version of the task.",
  }),
  title: z.string(),
  description: z.string().meta({
    description: "Markdown. Untrusted content, sanitize it before rendering.",
  }),
  author: actorSchema.nullable().meta({
    description:
      "Who wrote this text, the last one of several. Null when it dates from before that was recorded.",
  }),
  actors: z.array(actorSchema).meta({
    description:
      "Everybody who changed something since the version before, in the order they began. Empty when that was not recorded.",
  }),
  createdAt: timeOrNull.meta({
    description: "ISO 8601 in UTC, null together with author.",
  }),
};
export const versionSchema = z.object(versionShape);
export const VERSION_CORE_FIELDS = [
  "number",
  "title",
  "author",
  "actors",
  "createdAt",
] as const;
export const versionListQuerySchema = listQuery(
  Object.keys(versionShape),
  VERSION_CORE_FIELDS,
).extend({ order: entryOrder });
export function versionCursorSchema(order: string) {
  return z.object({ order: z.literal(order), number: z.int().min(1) });
}
export const versionParamsSchema = taskParamsSchema.extend({
  number: versionNumber,
});
export const versionCompareQuerySchema = z.strictObject({
  from: versionNumber.meta({ description: "Number of the old side." }),
  to: versionNumber.meta({ description: "Number of the new side." }),
});
export const comparisonSchema = z.object({
  from: z.int(),
  to: z.int(),
  unified: z.string().meta({
    description:
      "Unified diff of title, an empty line and description, so line 1 is the title. Empty when nothing differs.",
  }),
  blocks: z
    .array(
      z.object({
        oldStart: z.int(),
        oldLines: z.int(),
        newStart: z.int(),
        newLines: z.int(),
        lines: z.array(
          z.object({
            type: z.enum(["context", "removed", "added"]),
            text: z.string(),
          }),
        ),
      }),
    )
    .meta({
      description:
        "The same changes as data, line numbers from 1. Untrusted content.",
    }),
});
export const versionRestorationSchema = z.strictObject({
  version: versionField,
});

/** mentionable: the path that lists whom a comment there can mention. */
const commentBody = (mentionable: string) =>
  z.string().meta({
    description: `Markdown, not empty, at most ${COMMENT_MAX_LENGTH} characters. Mention a person with an inline link [@Name](${MENTION_PREFIX}<account id>), outside of code. Only the id counts. The form of a description counts as well. It notifies whoever GET ${mentionable} lists, at most ${MAX_MENTIONS} accounts per comment and each of them once. Any other mention stays text and is no error. A change notifies only accounts that were not mentioned before.`,
  });
export const newCommentSchema = (mentionable: string) =>
  z.strictObject({ body: commentBody(mentionable) });
export const changedCommentSchema = (mentionable: string) =>
  z.strictObject({
    version: versionField,
    body: commentBody(mentionable),
  });
export const commentParamsSchema = z.object({ commentId: z.uuid() });
export const commentCreationSchema = newCommentSchema(TASK_MENTIONABLE);
export const commentChangeSchema = changedCommentSchema(TASK_MENTIONABLE);

const trashedShape = {
  id: z.uuid(),
  shortId: shortIdField,
  title: z.string(),
  deletedAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC. null unless the account may see the history in a project of the task.",
  }),
  deletedOn: z
    .string()
    .meta({ description: "Date of the deletion in UTC, YYYY-MM-DD." }),
  deletedBy: actorSchema.nullable().meta({
    description: "null like deletedAt.",
  }),
  restorableUntil: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC. After that the task is deleted for good. Where deletedAt is null, only the day, at 00:00 UTC. null when the workspace keeps its trash without an end.",
  }),
  deletedWith: z.uuid().nullable().meta({
    description:
      "The task whose deletion took this one along. Restoring that one brings back both. null when this one was deleted itself, and when the account may not restore the other one.",
  }),
  version: z.int().meta({ description: "Needed to restore the task." }),
};
export const trashedTaskSchema = z.object(trashedShape);
export const TRASH_FIELDS = Object.keys(trashedShape);
export const trashListQuerySchema = listQuery(TRASH_FIELDS, TRASH_FIELDS);
export const trashCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});
const restorationTarget = z.uuid().meta({
  description:
    "A project of the same workspace. The tasks are in this one alone afterwards.",
});
export const taskRestorationSchema = z.strictObject({
  version: versionField,
  projectId: restorationTarget.optional(),
});
export const taskRestorationPreviewQuerySchema = z.strictObject({
  projectId: restorationTarget,
});

export const sectionSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z
    .int()
    .meta({ description: "Needed to change or remove the section." }),
});
export const SECTION_CORE_FIELDS = ["id", "name", "version"] as const;
export const sectionListQuerySchema = listQuery(
  SECTION_CORE_FIELDS,
  SECTION_CORE_FIELDS,
);
const sectionName = z.string().meta({
  description: `1 to ${SECTION_NAME_MAX_LENGTH} characters after trimming, in one line.`,
});
export const sectionParamsSchema = projectParamsSchema.extend({
  sectionId: z.uuid(),
});
export const sectionCreationSchema = z.strictObject({ name: sectionName });
export const sectionChangeSchema = z
  .strictObject({
    version: versionField,
    name: sectionName.optional(),
    after: z.uuid().nullable().optional().meta({
      description:
        "Moves the section directly behind this one, null moves it to the front.",
    }),
  })
  .refine(
    ({ name, after }) => name !== undefined || after !== undefined,
    "Send at least one change besides 'version'.",
  );

export const placementParamsSchema = projectParamsSchema.extend({
  taskId: taskId(),
});
export const taskSharingSchema = z.strictObject({
  version: versionField,
  scope: scopeField,
});
export const taskRemovalQuerySchema = z.strictObject({ scope: scopeField });
export const sharingPreviewQuerySchema = z.strictObject({
  scope: scopeField,
  change: z.enum(["add", "remove"]).optional().meta({
    description:
      "What to look at. Default: remove for a project the task is in, otherwise add. add for a project it is in tells about the tasks below that are not.",
  }),
});
const newReadersField = z
  .array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      role: z.string().meta({ description: "Role in the project." }),
      external: z.boolean().meta({ description: "A guest of the workspace." }),
    }),
  )
  .meta({
    description:
      "Who does not see the task or one of those below yet and would see all of it: members of the project that it comes into, or of one in a personal area that has it when it leaves the last project of the team.",
  });
const personalAndTeamField = z.boolean().meta({
  description:
    "Whether both a project of the team and one in a personal area that the account sees have the task or one of those below, now or afterwards. As long as a project of the team has it, only who has access to one of those sees and edits it, in the personal project too, and fields that only personal projects use are hidden.",
});
export const sharingPreviewSchema = z.object({
  change: z.enum(["add", "remove"]),
  newReaders: newReadersField,
  releasesAssignee: z.boolean().meta({
    description:
      "Whether the assignee of the task or of one of those below may no longer edit it then. It then belongs to nobody.",
  }),
  personalAndTeam: personalAndTeamField,
  subtasks: subtasksField,
});
const moveRevert = z.strictObject({
  tasks: z.array(taskId()).meta({ description: "The only tasks that move." }),
  stayed: z.array(taskId()).meta({
    description: "Those of them that stay in the project they leave as well.",
  }),
});
export const projectMoveSchema = z.strictObject({
  version: versionField,
  to: z.uuid().meta({ description: "The project the task moves into." }),
  scope: scopeField,
  customFields: customFieldsChangeSchema,
  revert: moveRevert.optional().meta({
    description:
      "To move back: send undo of the answer of the move. Required fields are not checked then.",
  }),
});
export const projectMovePreviewQuerySchema = z.strictObject({
  to: z.uuid(),
  scope: scopeField,
});
export const projectMovePreviewSchema = z.object({
  newReaders: newReadersField,
  losesAccess: z.boolean().meta({
    description:
      "Whether a member of the project it leaves would no longer see one of the tasks.",
  }),
  releasesAssignee: z.boolean().meta({
    description:
      "Whether an assignee may no longer edit one of the tasks. It then belongs to nobody.",
  }),
  personalAndTeam: personalAndTeamField,
  subtasks: subtasksField,
});
const movedSchema = z.object({
  released: z.array(z.object({ taskId: z.uuid(), assignee: z.uuid() })).meta({
    description: "The assignments that ended with the move.",
  }),
  placement: z
    .object({ section: z.uuid().nullable(), after: z.uuid().nullable() })
    .meta({
      description:
        "Where the task stood in the project it left, as moving it within a project takes it.",
    }),
  undo: z
    .object({
      from: z.uuid(),
      to: z.uuid(),
      scope: z.enum(SUBTREE_SCOPES),
      version: z.int(),
      revert: moveRevert,
    })
    .meta({
      description:
        "Moves back what was moved: the same request on the project from, with the other values as its body.",
    }),
});
export const placementSchema = z.object({
  task: z.uuid(),
  project: z.uuid(),
  ...placementShape,
  version: z.int().meta({
    description:
      "Version of the placement, not of the task. Lists carry it as placementVersion.",
  }),
});
export const placementChangeSchema = z
  .strictObject({
    version: versionField,
    section: z.uuid().nullable().optional().meta({
      description:
        "Section of the project, null for none. Without it the task stays in its section.",
    }),
    after: taskId(
      "Puts the task directly behind this one, which has to be in the same section, null puts it first. Without it a task goes to the end of a new section.",
    )
      .nullable()
      .optional(),
  })
  .refine(
    ({ section, after }) => section !== undefined || after !== undefined,
    "Send 'section' or 'after' besides 'version'.",
  );

const TASKS = "/api/v1/projects/{projectId}/tasks";
const WORKSPACE_TASKS = "/api/v1/workspaces/{workspaceId}/tasks";
const TASK = "/api/v1/tasks/{taskId}";
const DEPENDENCY = `${TASK}/blocked-by/{blockerId}`;
const VERSIONS = `${TASK}/versions`;
const VERSION_RIGHTS =
  "Needs the permission to see the history in a project of the task, which editors and managers have.";
const SAVED_TOGETHER =
  "What people write in a description is saved together: five minutes after their last change, 30 minutes after the first one at the latest, and before the title changes. What an agent writes is saved at once, after what others had written before.";
const PLACEMENT = `${TASKS}/{taskId}`;
const TASK_PROJECT = `${TASK}/projects/{projectId}`;
const SHARING_RIGHTS =
  "Adding needs the permission to edit in this project and in one the task is in, removing only in this one and at the task, from a project in a personal area only seeing the task. A project whose sharing is managers needs the permission to manage it instead.";
const TEAM_DECIDES =
  "As long as a project of the team has the task, only who has access to one of those sees and edits it, a project in a personal area gives no right to it. Fields that only projects in personal areas use do not count meanwhile: their values are kept, but neither shown nor changed.";
const ALL_OR_NOTHING = `When the account may not do it with one of these tasks, nothing changes: the message names those it sees and the number of the others. At most ${SUBTREE_MAX_TASKS} tasks below at once, otherwise 409.`;
const RESTORE_ELSEWHERE =
  "The tasks are in this project alone afterwards, also where they were in several. That needs the permission to edit in every project they leave and in this one, or to manage it where its sharing is managers. When it is missing for one, nothing changes: the message names the projects that the account sees and the number of the others. Field values stay, sections and files of the projects they leave do not come along, and an assignee who may not edit in this project is removed. 409 for an archived project.";
const SECTIONS = "/api/v1/projects/{projectId}/sections";
const SECTION = `${SECTIONS}/{sectionId}`;
const COMMENTS = `${TASK}/comments`;
const COMMENT = "/api/v1/comments/{commentId}";
const DEPENDENCY_RIGHTS =
  "Needs the permission to edit the task and access to the blocking one. Returns the dependencies of the task. Both tasks keep their version, the changes of the workspace name them both.";

const DONE_RULE =
  "409 required_fields_missing when a status of the category done is set while a field that a project of the task requires is empty after the change. Other categories are not affected.";

const DESCRIPTION_RULE =
  "Change the description by sending the whole new text with the descriptionRevision it was made from. That needs no version and leaves the version of the task, so it neither causes a version_conflict for others nor suffers one. What others wrote since is joined with it, and the answer holds the result with its new descriptionRevision. 409 block_conflict changes nothing, because the change would remove or rebuild a part that others changed, and 409 revision_expired because the revision was replaced more than 24 hours ago: both carry the description as it is now in current. A description with version but without descriptionRevision still works and counts for the version. What others wrote with a revision meanwhile is kept there as well, otherwise the answer is version_conflict with current.";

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
        data: z.array(z.object(listedShape).partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "GET",
    path: "/api/v1/projects/{projectId}/task-counts",
    summary: "Count the tasks of a project by group",
    description:
      "For every member of the project. Counts exactly what the list of its tasks returns with the same filters, per value of groupBy and in no meaningful order. Groups without tasks are left out.",
    params: projectParamsSchema,
    query: taskCountQuerySchema,
    responses: {
      200: z.object({
        data: z.array(
          z.object({
            value: z.union([z.string(), z.boolean()]).nullable().meta({
              description:
                "Id of the section, status, account, task type or option, the priority, or the state of a checkbox. null: tasks without a value.",
            }),
            count: z.int(),
          }),
        ),
      }),
    },
  },
  {
    method: "GET",
    path: WORKSPACE_TASKS,
    summary: "The tasks of all projects in a workspace",
    description:
      "For every member of the workspace: the tasks of all projects it sees, filtered and sorted, paged with limit and cursor. A task in several projects is listed once and names those the account sees, archived ones too. Several filters all have to match. Keep sort, order and filters while following a cursor.",
    params: workspaceParamsSchema,
    query: workspaceTaskListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(taskShape).partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/task-counts",
    summary: "Count the tasks of all projects in a workspace by group",
    description:
      "For every member of the workspace. Counts exactly what the list of its tasks returns with the same filters, per value of groupBy and in no meaningful order. By project and by section a task counts in each group it belongs to, so their sum can exceed the number of tasks. Groups without tasks are left out.",
    params: workspaceParamsSchema,
    query: workspaceTaskCountQuerySchema,
    responses: {
      200: z.object({
        data: z.array(
          z.object({
            value: z.union([z.string(), z.boolean()]).nullable().meta({
              description:
                "Id of the project, section, status, account, task type or option, the priority, the period of the deadline as the filter names it, the category of the status, or the state of a checkbox. null: tasks without a value.",
            }),
            count: z.int(),
          }),
        ),
      }),
    },
  },
  {
    method: "POST",
    path: TASKS,
    summary: "Create a task in a project",
    description: `Needs the permission to edit in the project. ${DONE_RULE}`,
    params: projectParamsSchema,
    body: taskCreationSchema,
    responses: { 201: taskSchema },
    errors: [409],
    batch: async () =>
      (await import("@/app/api/v1/projects/[projectId]/tasks/route")).POST,
  },
  {
    method: "GET",
    path: TASK,
    summary: "One task",
    description:
      "For every member of a project of the task. Without fields it carries all of them. To change the description, keep its descriptionRevision and send both with PATCH.",
    params: taskParamsSchema,
    query: taskReadQuerySchema,
    responses: {
      200: taskSchema
        .extend({ ...taskContextShape, links: linksFieldSchema })
        .partial(),
    },
  },
  {
    method: "PATCH",
    path: TASK,
    summary: "Change a task",
    description: `Needs the permission to edit in a project of the task. What is not sent stays. ${DESCRIPTION_RULE} A status, type or label that became inactive can stay, but not be chosen anew. Returns the task with its new version, which stays the same when nothing changed. ${DONE_RULE} A task with open subtasks can be done: openSubtasks in the answer tells how many there are, and they keep their status.`,
    params: taskParamsSchema,
    body: taskChangeSchema,
    responses: { 200: taskSchema },
    versioned: true,
    errors: [503],
    batch: async () =>
      (await import("@/app/api/v1/tasks/[taskId]/route")).PATCH,
  },
  {
    method: "DELETE",
    path: TASK,
    right: "delete",
    summary: "Move a task to the trash",
    description: `Deletes the task and everything below it in all of their projects and needs the permission to edit in each of them. ${ALL_OR_NOTHING} To keep the tasks below, move them out first. Needs the version in If-Match. Until restorableUntil they can be restored, meanwhile only the trash of their projects shows them.`,
    params: taskParamsSchema,
    responses: { 200: trashedTaskSchema.extend(subtreeShape) },
    versioned: true,
  },
  {
    method: "GET",
    path: `${TASK}/deletion-preview`,
    summary: "What deleting a task would take along",
    description:
      "Needs the same permissions as deleting the task and is refused like that.",
    params: taskParamsSchema,
    responses: { 200: z.object({ subtasks: subtasksField }) },
    errors: [409],
  },
  {
    method: "POST",
    path: `${TASK}/restore`,
    summary: "Restore a task from the trash",
    description: `Brings the task back to all of its projects with its comments, history, values and dependencies, and with it the tasks below that were deleted together with it. What had been deleted before stays in the trash. Needs the permission to edit in a project of each of them, otherwise nothing changes. A task that another one took along can come back alone, without a parent until that one is restored too. 404 for a task that is not in the trash. With projectId: ${RESTORE_ELSEWHERE}`,
    params: deletedTaskParamsSchema,
    body: taskRestorationSchema,
    responses: { 200: taskSchema.extend(subtreeShape) },
    versioned: true,
  },
  {
    method: "GET",
    path: `${TASK}/restore/preview`,
    summary: "What restoring a task in a project would do",
    description: `Who would see the tasks then, and how many come back along. Refused like the restoration with projectId. ${RESTORE_ELSEWHERE}`,
    params: deletedTaskParamsSchema,
    query: taskRestorationPreviewQuerySchema,
    responses: {
      200: z.object({
        subtasks: subtasksField,
        newReaders: newReadersField,
        releasesAssignee: z.boolean().meta({
          description:
            "Whether the assignee of the task or of one of those below may not edit in the project. It then belongs to nobody.",
        }),
      }),
    },
    errors: [409],
  },
  {
    method: "GET",
    path: "/api/v1/projects/{projectId}/trash/tasks",
    summary: "The deleted tasks of a project",
    description:
      "Needs the permission to edit in the project. The last deleted task comes first. The workspace sets how long a task stays, 30 days unless changed.",
    params: projectParamsSchema,
    query: trashListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(trashedTaskSchema.partial()),
        nextCursor: nextCursorSchema,
      }),
    },
  },
  {
    method: "POST",
    path: `${TASK}/subtasks`,
    summary: "Create a task below another one",
    description: `Needs the permission to edit the task {taskId}. The new task comes into those of its projects in which the account may edit. A field starts empty when they have different default values for it. The version of {taskId} stays. ${DONE_RULE}`,
    params: taskParamsSchema,
    body: taskCreationSchema,
    responses: { 201: taskSchema },
    errors: [409],
    batch: async () =>
      (await import("@/app/api/v1/tasks/[taskId]/subtasks/route")).POST,
  },
  {
    method: "PUT",
    path: `${TASK}/parent`,
    summary: "Move a task below another one, or take it out",
    description:
      "Needs the permission to edit the task and its new parent, not the former one. Everything below the task moves along, no task changes its projects. 409 when the task would be below itself, also through other tasks. Returns the task with its new version, which stays the same when nothing changed.",
    params: taskParamsSchema,
    body: parentChangeSchema,
    responses: { 200: taskSchema },
    versioned: true,
    batch: async () =>
      (await import("@/app/api/v1/tasks/[taskId]/parent/route")).PUT,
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
  {
    method: "GET",
    path: `${TASK_PROJECT}/preview`,
    summary: "What sharing a task would do",
    description: `For a project the task is not in: who would see it then. For one it is in: what removing it does. ${TEAM_DECIDES} Counts the tasks below that would change along, and is refused like the change itself. ${SHARING_RIGHTS} 409 for an archived project and for the last one of a task.`,
    params: placementParamsSchema,
    query: sharingPreviewQuerySchema,
    responses: { 200: sharingPreviewSchema },
    errors: [409],
  },
  {
    method: "PUT",
    path: TASK_PROJECT,
    summary: "Add a task to a further project",
    description: `The project must belong to the same workspace and not be archived. Its members then see the whole task with its comments. ${TEAM_DECIDES} When it comes from a personal area into the team, an assignee who may not edit it there is removed. ${SHARING_RIGHTS} Takes everything below the task along unless scope is task. ${ALL_OR_NOTHING} Returns the task with its new version. What is in the project already stays as it is. Coming into a project of a personal area or leaving one keeps the version, because nobody else is told of it.`,
    params: placementParamsSchema,
    body: taskSharingSchema,
    responses: { 200: taskSchema.extend(subtreeShape) },
    versioned: true,
    batch: async () =>
      (await import("@/app/api/v1/tasks/[taskId]/projects/[projectId]/route"))
        .PUT,
  },
  {
    method: "DELETE",
    path: TASK_PROJECT,
    summary: "Remove a task from a project",
    description: `${SHARING_RIGHTS} Needs the version in If-Match. Takes the tasks below out as well unless scope is task; those that are not in the project stay as they are. At most ${SUBTREE_MAX_TASKS} tasks below at once. 409, and nothing changes, when it is the last project of one of them. An assignee who may edit a task only through this project is removed.`,
    params: placementParamsSchema,
    query: taskRemovalQuerySchema,
    responses: { 200: z.object(subtreeShape) },
    versioned: true,
  },
  {
    method: "GET",
    path: `${TASK_PROJECT}/move/preview`,
    summary: "What moving a task to another project would do",
    description: `{projectId} is the project the task leaves. Is refused like the move itself, except for required fields. ${TEAM_DECIDES} ${SHARING_RIGHTS}`,
    params: placementParamsSchema,
    query: projectMovePreviewQuerySchema,
    responses: { 200: projectMovePreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${TASK_PROJECT}/move`,
    summary: "Move a task to another project",
    description: `The task leaves {projectId} and is in the project to afterwards, at its end; its other projects stay. Where it is in to already it only leaves. Needs the rights of adding to to and of removing from {projectId}. Takes the tasks below along that are in {projectId}, unless scope is task. ${ALL_OR_NOTHING} 409 required_fields_missing when to requires a field that is empty on a task that joins it; customFields fills those of the task itself in the same request. An assignee who may not edit the task then is removed.`,
    params: placementParamsSchema,
    body: projectMoveSchema,
    responses: {
      200: taskSchema.extend(subtreeShape).extend(movedSchema.shape),
    },
    versioned: true,
    batch: async () =>
      (
        await import("@/app/api/v1/tasks/[taskId]/projects/[projectId]/move/route")
      ).POST,
  },
  {
    method: "GET",
    path: COMMENTS,
    summary: "The comments of a task",
    description:
      "For every member of a project of the task. Deleted comments stay in the list without their text.",
    params: taskParamsSchema,
    query: commentListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(commentSchema.partial()),
        nextCursor: nextCursorSchema,
      }),
    },
  },
  {
    method: "POST",
    path: COMMENTS,
    summary: "Comment on a task",
    description: "Needs the permission to comment in a project of the task.",
    params: taskParamsSchema,
    body: commentCreationSchema,
    responses: { 201: commentSchema },
  },
  {
    method: "GET",
    path: COMMENT,
    summary: "One comment",
    description: "For every member of a project of the task.",
    params: commentParamsSchema,
    responses: { 200: commentSchema },
  },
  {
    method: "PATCH",
    path: COMMENT,
    summary: "Change an own comment",
    description:
      "Only for whoever wrote it: a token changes what was written with it, the account in person what it wrote itself. Needs the permission to comment. 409 also for a deleted comment.",
    params: commentParamsSchema,
    body: commentChangeSchema,
    responses: { 200: commentSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: COMMENT,
    right: "delete",
    summary: "Delete a comment",
    description:
      "Removes the text for good, an entry without it stays. Own comments need the permission to comment, all others the one to manage a project of the task. Needs the version in If-Match. 409 also for a comment that is already deleted.",
    params: commentParamsSchema,
    responses: { 200: commentSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${TASK}/history`,
    summary: "The history of a task",
    description: `Every change with who made it, from what and to what. ${SAVED_TOGETHER} That makes one entry, of who wrote last. Needs the permission to see the history in a project of the task, which editors and managers have.`,
    params: taskParamsSchema,
    query: historyListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(historyShape).partial()),
        nextCursor: nextCursorSchema,
      }),
    },
  },
  {
    method: "GET",
    path: VERSIONS,
    summary: "The versions of title and description of a task",
    description: `Earlier texts of the task, with who wrote them. A new title makes a version at once. ${SAVED_TOGETHER} Each time that makes a version, unless the text is the one of the version before. ${VERSION_RIGHTS}`,
    params: taskParamsSchema,
    query: versionListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(versionSchema.partial()),
        nextCursor: nextCursorSchema,
      }),
    },
  },
  {
    method: "GET",
    path: `${VERSIONS}/compare`,
    summary: "Compare two versions of a task",
    description: `Line by line, title included. When too many lines differ, everything between the common start and end appears as replaced. ${VERSION_RIGHTS}`,
    params: taskParamsSchema,
    query: versionCompareQuerySchema,
    responses: { 200: comparisonSchema },
  },
  {
    method: "GET",
    path: `${VERSIONS}/{number}`,
    summary: "One version of a task",
    description: VERSION_RIGHTS,
    params: versionParamsSchema,
    responses: { 200: versionSchema },
  },
  {
    method: "POST",
    path: `${VERSIONS}/{number}/restore`,
    summary: "Restore an earlier title and description",
    description: `${VERSION_RIGHTS} Also needs the permission to edit. Changes title and description only, as a new version; none is deleted. version is that of the task. Replaces the whole description, whatever its descriptionRevision. Returns the task, unchanged when it has this text already.`,
    params: versionParamsSchema,
    body: versionRestorationSchema,
    responses: { 200: taskSchema },
    versioned: true,
    errors: [503],
  },
  {
    method: "GET",
    path: PLACEMENT,
    summary: "The place of a task in a project",
    description: "For every member of the project.",
    params: placementParamsSchema,
    responses: { 200: placementSchema },
  },
  {
    method: "PATCH",
    path: PLACEMENT,
    summary: "Move a task within a project",
    description:
      "Needs the permission to edit in this project. Changes nothing about other tasks, other projects or the version of the task, but the changes of the workspace name the task.",
    params: placementParamsSchema,
    body: placementChangeSchema,
    responses: { 200: placementSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: SECTIONS,
    summary: "The sections of a project",
    description: "For every member of the project, in their order.",
    params: projectParamsSchema,
    query: sectionListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(sectionSchema.partial()),
        nextCursor: nextCursorSchema,
      }),
    },
  },
  {
    method: "POST",
    path: SECTIONS,
    summary: "Add a section to a project",
    description:
      "Needs the permission to edit in the project. The section comes last.",
    params: projectParamsSchema,
    body: sectionCreationSchema,
    responses: { 201: sectionSchema },
  },
  {
    method: "PATCH",
    path: SECTION,
    summary: "Rename or move a section",
    description: "Needs the permission to edit in the project.",
    params: sectionParamsSchema,
    body: sectionChangeSchema,
    responses: { 200: sectionSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: SECTION,
    right: "delete",
    summary: "Remove a section",
    description:
      "Needs the permission to edit in the project and the version in If-Match. The tasks of the section stay in the project without one.",
    params: sectionParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
];
