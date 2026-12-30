import { z } from "zod";
import {
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  COPY_MAX_PAGES,
} from "@/lib/pages/rules";
import {
  OMITTED_KINDS,
  PLACE_TEMPLATE_KINDS,
  TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEMPLATE_KINDS,
  TEMPLATE_MAX_BOARDS,
  TEMPLATE_MAX_TASKS,
  TEMPLATE_NAME_MAX_LENGTH,
  TEMPLATE_PARTS,
  TEMPLATE_USE_FAILURES,
} from "@/lib/templates/rules";
import { versionField, type Endpoint } from "../contract";
import { fieldsParam, listQuery } from "../query";
import {
  countTargets,
  nextCursor,
  ONE_TARGET,
  pageVersionContentQuerySchema,
  targetShape,
} from "./projektwissen";
import { workspaceParamsSchema } from "./zugriff";

const templateShape = {
  id: z.uuid(),
  workspaceId: z.uuid(),
  kind: z.enum(TEMPLATE_KINDS).meta({
    description:
      "page: a page, on demand with all pages below it. board: one board. project and teamspace: a whole one, with what leavesOut does not name.",
  }),
  name: z.string(),
  description: z.string(),
  builtIn: z.boolean().meta({
    description:
      "Whether it comes with the app. Then it is used like any other, but nobody can change, replace or delete it, and its id is another one in each workspace.",
  }),
  parts: z.int().meta({ description: "How many pages and boards it holds." }),
  tasks: z.int().meta({ description: "How many tasks it holds." }),
  files: z
    .int()
    .meta({ description: "How many files it holds, copies of their own." }),
  withSubpages: z.boolean().meta({
    description:
      "Whether it was saved with the pages below, which counts for saving it anew.",
  }),
  leavesOut: z.array(z.enum(TEMPLATE_PARTS)).meta({
    description:
      "What of a project or teamspace was not to be saved, which counts for saving it anew.",
  }),
  createdBy: z
    .object({
      id: z.uuid(),
      name: z.string(),
      workspaceAgent: z.literal(true).optional().meta({
        description: "An agent of the workspace, who is no person.",
      }),
    })
    .nullable()
    .meta({
      description: "null when the account is gone, and when builtIn is true.",
    }),
  createdByAgent: z
    .boolean()
    .meta({ description: "Whether an API token saved it for the account." }),
  createdAt: z.string().nullable().meta({
    description: "ISO 8601 in UTC, null when builtIn is true.",
  }),
  savedAt: z.string().nullable().meta({
    description:
      "When its content was taken from the original, ISO 8601 in UTC, null when builtIn is true.",
  }),
  version: z.int().meta({
    description:
      "Needed to change it. Raised by every change, also of the content.",
  }),
  mayChange: z.boolean().meta({
    description: "Whether the account may rename and delete it.",
  }),
  mayReplace: z.boolean().meta({
    description:
      "Whether it may also save it anew. false as well when the original is gone or lies where the account does not manage.",
  }),
};
export const templateSchema = z.object(templateShape);
export const TEMPLATE_FIELDS = Object.keys(templateShape);
export const TEMPLATE_CORE_FIELDS = [
  "id",
  "kind",
  "name",
  "description",
  "builtIn",
  "version",
] as const;
const partSchema = z.object({
  id: z.uuid().meta({
    description:
      "Only of this template. References in its pages name each other by it.",
  }),
  kind: z.enum(["page", "board"]),
  parentId: z
    .uuid()
    .nullable()
    .meta({ description: "The page above it, null for the topmost one." }),
  title: z.string(),
});
const templateDetailsSchema = templateSchema.extend({
  outline: z.array(partSchema).meta({
    description:
      "Its pages and boards, each page behind the one above it. The tasks are at /tasks.",
  }),
});

export const templateListQuerySchema = listQuery(
  TEMPLATE_FIELDS,
  TEMPLATE_CORE_FIELDS,
).extend({
  kind: z.enum(TEMPLATE_KINDS).optional(),
  search: z.string().max(200).optional().meta({
    description: "Text in the name or the description, whatever its case.",
  }),
});
const DETAILS = Object.keys(templateDetailsSchema.shape);
export const templateQuerySchema = z.strictObject({
  fields: fieldsParam(DETAILS, DETAILS),
});
export const templateParamsSchema = z.object({ templateId: z.uuid() });
const templateTaskSchema = z.object({
  id: z.uuid().meta({ description: "Only of this template." }),
  parentId: z.uuid().nullable().meta({ description: "The task above it." }),
  title: z.string(),
});
export const TEMPLATE_TASK_FIELDS = Object.keys(templateTaskSchema.shape);
export const templateTaskQuerySchema = listQuery(
  TEMPLATE_TASK_FIELDS,
  TEMPLATE_TASK_FIELDS,
);
export const templateTaskCursorSchema = z.object({ position: z.int() });
export const templateUseParamsSchema = z.object({ useId: z.uuid() });
export const templatePartParamsSchema = z.object({
  templateId: z.uuid(),
  partId: z.uuid(),
});

const nameField = z.string().meta({
  description: `1 to ${TEMPLATE_NAME_MAX_LENGTH} characters after trimming, in one line. Several templates may have the same name.`,
});
const descriptionField = z.string().meta({
  description: `At most ${TEMPLATE_DESCRIPTION_MAX_LENGTH} characters in one line.`,
});
export const templateCreationSchema = z
  .strictObject({
    pageId: z
      .uuid()
      .optional()
      .meta({ description: "The page to save as a template." }),
    boardId: z
      .uuid()
      .optional()
      .meta({ description: "The board to save as a template." }),
    projectId: z
      .uuid()
      .optional()
      .meta({ description: "The project to save as a template." }),
    teamspaceId: z
      .uuid()
      .optional()
      .meta({ description: "The teamspace to save as a template." }),
    leaveOut: z
      .array(z.enum(TEMPLATE_PARTS))
      .max(TEMPLATE_PARTS.length)
      .optional()
      .meta({
        description:
          "Of a project or teamspace: what not to save. Nothing is left out without it. files are those of the file storage and the attachments of tasks, what a content shows comes along in any case.",
      }),
    withSubpages: z.boolean().optional().meta({
      description: "Of a page: with all pages below it. true without it.",
    }),
    name: nameField,
    description: descriptionField.optional(),
  })
  .refine(
    ({ pageId, boardId, projectId, teamspaceId }) =>
      [pageId, boardId, projectId, teamspaceId].filter((id) => id !== undefined)
        .length === 1,
    "Send one of 'pageId', 'boardId', 'projectId' and 'teamspaceId'.",
  )
  .refine(
    ({ leaveOut, projectId, teamspaceId }) =>
      leaveOut === undefined ||
      projectId !== undefined ||
      teamspaceId !== undefined,
    { message: "Only for a project or teamspace.", path: ["leaveOut"] },
  );
const omittedSchema = z.array(
  z.object({
    kind: z.enum(OMITTED_KINDS),
    name: z.string().meta({
      description:
        "As it was called. Of a rule its trigger and its action, such as task.created, notify.",
    }),
  }),
);
const hiddenCount = z.int().min(0);
/** Saving a template tells what it could not take along, and only whoever saves it. */
export const savedTemplateSchema = templateSchema.extend({
  hidden: z
    .object({
      subtasks: hiddenCount,
      parents: hiddenCount,
      dependencies: hiddenCount,
    })
    .meta({
      description:
        "How much of the tasks of a project the account does not see, so that it is missing in the template. Only told now, the template says nothing of it.",
    }),
  omitted: omittedSchema.meta({
    description:
      "Views and rules that count for certain people or days or call a webhook, and so are missing.",
  }),
});
export const templateChangeSchema = z
  .strictObject({
    version: versionField,
    name: nameField.optional(),
    description: descriptionField.optional(),
  })
  .refine(
    ({ name, description }) => name !== undefined || description !== undefined,
    "Send at least one of name and description.",
  );
export const templateReplacementSchema = z.strictObject({
  version: versionField,
});
export const templateUseSchema = z
  .strictObject({
    ...targetShape,
    parentId: z.uuid().optional().meta({
      description:
        "The page of the target below which the new ones go. At its top without it. Not for a board.",
    }),
    title: z.string().optional().meta({
      description:
        "Of the topmost page or the board, in place of the one of the template.",
    }),
    pageId: z.uuid().optional().meta({
      description:
        "Instead of a target: an existing page without content, which begins with the topmost page of the template.",
    }),
    name: z.string().optional().meta({
      description:
        "Alone, for a template of a project or teamspace: the name of the new one, as when an empty one is created.",
    }),
  })
  .refine(
    ({ pageId, name, parentId, title, ...targets }) =>
      pageId === undefined && name === undefined
        ? countTargets(targets) === 1
        : countTargets(targets) === 0 &&
          parentId === undefined &&
          title === undefined &&
          (pageId === undefined || name === undefined),
    `${ONE_TARGET} Or send pageId or name alone.`,
  );
const createdFromTemplateSchema = z.object({
  kind: z.enum(TEMPLATE_KINDS),
  id: z.uuid().meta({
    description:
      "The topmost page, the board, the project or the teamspace. With pageId that page.",
  }),
  pages: z.int().meta({
    description: "How many pages have the content of the template now.",
  }),
  files: z.int().meta({ description: "How many files were copied." }),
  tasks: z.int().optional().meta({
    description: "How many tasks were created, only of a project or teamspace.",
  }),
  omitted: omittedSchema.optional().meta({
    description:
      "Only of a project or teamspace: what the workspace has no more, by its name, and the views and rules that depend on it.",
  }),
});
export const templateUseStateSchema = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  templateId: z.uuid(),
  kind: z.enum(PLACE_TEMPLATE_KINDS),
  name: z.string().meta({ description: "Of the new project or teamspace." }),
  status: z.enum(["pending", "done", "failed"]),
  reason: z.enum(TEMPLATE_USE_FAILURES).nullable().meta({
    description:
      "Why it failed, null otherwise. not_found: the template is gone. forbidden: the account may not create it any more. unreadable: a newer version of the app has saved the template. too_much_to_copy and storage_limit_reached: because of its files. copy_failed and internal: an error that lasted, try again later.",
  }),
  result: createdFromTemplateSchema
    .omit({ kind: true })
    .required()
    .nullable()
    .meta({ description: "What was made. null until status is done." }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  finishedAt: z.string().nullable(),
});

const READERS =
  "For every member of the workspace who is no guest, for others there is no template. A token needs access to all projects and teamspaces of the workspace, for a template of a project only to all projects, for one of a teamspace only to all teamspaces.";
const CHANGERS =
  "For whoever saved it, and for who may administer the settings of the workspace with two-factor authentication. A token needs the level manage for projects and for knowledge, for a template of a project or teamspace only the one of the two. 403 for one that comes with the app.";
const SAVERS =
  "Needs the permission to manage the place of the original, in a personal area only its owner has it. A token needs the level manage for projects and for knowledge, for a project or teamspace only the one of the two.";
const HOLDS = `It holds title, labels, values of custom fields but people and dates, symbol, content and copies of the files, as far as the account sees them. Mentions, comments, versions, history, shares, protection and checks stay out. References between the pages lead to the new pages later, all others stay as they are and grant nothing, and one to something that the account does not see becomes a text without a name. 409 for more than ${COPY_MAX_PAGES} pages, and for more than ${COPY_MAX_FILES} files or ${COPY_MAX_BYTES} bytes together. Its files count to the storage of the workspace. 503 when there is no time to read the pages, when the storage fails or something changes meanwhile, and then nothing was saved.`;
const HOLDS_PLACE = `A project comes with name, symbol, description, links, color, settings, instructions, sections, fields, their values, shared views, rules, tasks, documentation, boards and files with their folders, a teamspace with name, symbol, description, pages, boards and files. Tasks come from the project alone, in every status, with subtasks, dependencies, labels, type, priority, values of fields and attachments, as far as the account sees them. Never in it: people, members, groups and rights, dates and deadlines, comments, history, claims, webhooks, shares, short ids and the code of the project. 409 for more than ${TEMPLATE_MAX_TASKS} tasks, ${COPY_MAX_PAGES} pages or ${TEMPLATE_MAX_BOARDS} boards.`;
const TEMPLATES = "/api/v1/workspaces/{workspaceId}/templates";
const TEMPLATE = "/api/v1/templates/{templateId}";

export const templatesEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: TEMPLATES,
    summary: "The templates of a workspace",
    description: `By name, those that somebody has saved and those that come with the app, but for the ones that the workspace has switched off. ${READERS} A guest gets an empty list.`,
    params: workspaceParamsSchema,
    query: templateListQuerySchema,
    responses: {
      200: z.object({ data: z.array(templateSchema.partial()), nextCursor }),
    },
  },
  {
    method: "POST",
    path: TEMPLATES,
    summary: "Save a page, a board, a project or a teamspace as a template",
    description: `Every member of the workspace but guests can see and use it from then on. ${SAVERS} ${HOLDS} ${HOLDS_PLACE}`,
    params: workspaceParamsSchema,
    body: templateCreationSchema,
    responses: { 201: savedTemplateSchema },
    errors: [409, 503, 507],
  },
  {
    method: "GET",
    path: TEMPLATE,
    summary: "One template",
    description: `With an outline of what it holds. Without fields all of them. ${READERS}`,
    params: templateParamsSchema,
    query: templateQuerySchema,
    responses: { 200: templateDetailsSchema.partial() },
  },
  {
    method: "PATCH",
    path: TEMPLATE,
    summary: "Rename or describe a template",
    description: `What is not sent stays. ${CHANGERS}`,
    params: templateParamsSchema,
    body: templateChangeSchema,
    responses: { 200: templateSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: TEMPLATE,
    summary: "Delete a template",
    description: `For good, with its files. What was made of it stays. ${CHANGERS}`,
    params: templateParamsSchema,
    responses: { 204: null },
    versioned: true,
    right: "delete",
  },
  {
    method: "POST",
    path: `${TEMPLATE}/replace`,
    summary: "Save a template anew",
    description: `Takes the current content of what it was saved from, with the same choice. Name and description stay, and so does what was made of it. ${CHANGERS} ${SAVERS} 409 when the original is gone. ${HOLDS} ${HOLDS_PLACE}`,
    params: templateParamsSchema,
    body: templateReplacementSchema,
    responses: { 200: savedTemplateSchema },
    versioned: true,
    errors: [503, 507],
  },
  {
    method: "POST",
    path: `${TEMPLATE}/use`,
    summary: "Make new pages, a board, a project or a teamspace of a template",
    description: `With name alone a template of a project or teamspace makes a new one, for whoever may create an empty one, who becomes its manager. All tasks begin in the first open status. Statuses, labels, types, fields and options are found by their id or else by their name. What is missing is created only for whoever administers the catalogs, for everybody else it stays out and omitted names it. Rules come switched off. Nobody is told of anything, and neither rules nor webhooks run. The place appears once it is finished: with 201, or for a large template later, then the answer is 202 with an order whose state GET /api/v1/template-uses/{useId} tells. Of a page or board it creates the pages of the template at the end of the top pages of a project, a teamspace or a personal area, or of those below a page, or the board there. With pageId an existing page without content gets the content of the topmost page and the others below it: it keeps its id and what it has already, gets the title only while it has none, and besides the labels, values of fields and symbol that it lacks. For everybody who sees the template and may edit in the target, which lies in the same workspace and is not archived. Labels that are not in use any more stay out, and so do values that cannot be chosen there. References to something that the account does not see become a text without a name. Nobody is told of it as a mention. 409 when the page has content already. The files are copied, up to ${COPY_MAX_FILES} with ${COPY_MAX_BYTES} bytes together. 503 when there is no time to convert the pages, when the storage fails or something changes meanwhile, and then nothing was created.`,
    params: templateParamsSchema,
    body: templateUseSchema,
    responses: { 201: createdFromTemplateSchema, 202: templateUseStateSchema },
    errors: [409, 503, 507],
  },
  {
    method: "GET",
    path: "/api/v1/template-uses/{useId}",
    summary:
      "The state of a project or teamspace that is being made of a template",
    description:
      "Only for the account that asked for it, with the same token. Kept for a week after its end. Nothing of the place is there until status is done, and nothing at all when it is failed.",
    params: templateUseParamsSchema,
    responses: { 200: templateUseStateSchema },
  },
  {
    method: "GET",
    path: `${TEMPLATE}/tasks`,
    summary: "The tasks of a template",
    description: `In their order in the project, a subtask by the id of the task above it. Empty for a template without tasks. ${READERS}`,
    params: templateParamsSchema,
    query: templateTaskQuerySchema,
    responses: {
      200: z.object({
        data: z.array(templateTaskSchema.partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "GET",
    path: `${TEMPLATE}/parts/{partId}/content`,
    summary: "The content of a page of a template",
    description: `As Markdown unless format says otherwise. What it refers to outside of the template shows its current title, and only if the account may see it. Images and files are read at the address of every file. 404 for a board. ${READERS}`,
    params: templatePartParamsSchema,
    query: pageVersionContentQuerySchema,
    responses: { 200: "page" },
    errors: [409, 503],
  },
  {
    method: "GET",
    path: `${TEMPLATE}/parts/{partId}/svg`,
    summary: "A board of a template as an image",
    description: `Without scripts, its images are loaded with the rights of whoever looks at it. 404 for a page. ${READERS}`,
    params: templatePartParamsSchema,
    responses: { 200: "svg" },
    errors: [409],
  },
];
