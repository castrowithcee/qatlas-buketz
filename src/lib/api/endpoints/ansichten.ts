import { z } from "zod";
import {
  myViewOptionsSchema,
  PRESENTATIONS,
  PROJECT_VIEW_PRESENTATIONS,
  projectViewOptionsSchema,
  VIEW_NAME_MAX_LENGTH,
  viewOptionsSchema,
} from "@/lib/views/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { withTaskList } from "../task-ids";
import { projectParamsSchema, workspaceParamsSchema } from "./zugriff";

const presentation = z.enum(PRESENTATIONS).meta({
  description:
    "What the view looks like. More values can be added: take one you do not know as list, and leave it out of a change that is not about it.",
});
const options = viewOptionsSchema.meta({
  description:
    'Display options of the tasks as in the address of the app: group, sort, descending, columns of the board, filters (parameter to values, "ich" means whoever opens the view), the columns of the table (fields) and the widths of its columns in pixels at the default text size (widths, column to number). For a Gantt chart, what moving a task in time there does: rule and skipWeekends as in POST /api/v1/tasks/{taskId}/schedule. Custom fields are named feld.<fieldId>. Left out parts are the default.',
});
const name = z.string().meta({
  description: `1 to ${VIEW_NAME_MAX_LENGTH} characters after trimming, in one line.`,
});

const viewSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string(),
  shared: z.boolean(),
  own: z.boolean().meta({ description: "Created by this account." }),
  canChange: z.boolean(),
  presentation,
  options,
  version: z
    .int()
    .meta({ description: "Needed to change or remove the view." }),
});
const resolvedViewSchema = viewSchema.extend({
  resolved: z.object({
    options,
    query: z.string().meta({
      description: "Query of the address that shows the view in the app.",
    }),
    ignored: z.array(z.object({ key: z.string(), value: z.string() })).meta({
      description:
        "Parts of the view the project no longer offers to this account. They are left out of resolved.",
    }),
  }),
});

export const VIEW_CORE_FIELDS = ["id", "name", "shared", "version"] as const;
const VIEW_FIELDS = [
  ...VIEW_CORE_FIELDS,
  "projectId",
  "own",
  "canChange",
  "presentation",
  "options",
] as const;
export const viewListQuerySchema = listQuery(VIEW_FIELDS, VIEW_CORE_FIELDS);

export const viewParamsSchema = projectParamsSchema.extend({
  viewId: z.uuid(),
});
export const viewCreationSchema = z.strictObject({
  name,
  presentation,
  options,
});
export const viewChangeSchema = z
  .strictObject({
    version: versionField,
    name: name.optional(),
    presentation: presentation.optional(),
    options: options.optional(),
    after: z.uuid().nullable().optional().meta({
      description:
        "Moves the view directly behind this one, null moves it to the front.",
    }),
    shared: z.boolean().optional().meta({
      description:
        "Shares the view with everybody who sees the project, or takes that back.",
    }),
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) => key !== "version" && value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  );

const taskViewOptions = withTaskList(
  "parent",
  z.record(z.string(), z.string()).meta({
    description:
      'Query parameters of GET /api/v1/workspaces/{workspaceId}/tasks to keep: its filters, sort and order, and groupBy of the task counts, each as the string sent there and checked the same way. "me" means whoever opens the view. Left out parts are the default.',
  }),
);
const taskViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  options: taskViewOptions,
  version: z
    .int()
    .meta({ description: "Needed to change or remove the view." }),
});

export const TASK_VIEW_CORE_FIELDS = ["id", "name", "version"] as const;
export const taskViewListQuerySchema = listQuery(
  [...TASK_VIEW_CORE_FIELDS, "options"],
  TASK_VIEW_CORE_FIELDS,
);
export const taskViewParamsSchema = workspaceParamsSchema.extend({
  viewId: z.uuid(),
});
export const taskViewCreationSchema = z.strictObject({
  name,
  options: taskViewOptions,
});
export const taskViewChangeSchema = z
  .strictObject({
    version: versionField,
    name: name.optional(),
    options: taskViewOptions.optional(),
    after: z.uuid().nullable().optional().meta({
      description:
        "Moves the view directly behind this one, null moves it to the front.",
    }),
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) => key !== "version" && value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  );

const projectViewPresentation = z.enum(PROJECT_VIEW_PRESENTATIONS);
const projectViewOptions = projectViewOptionsSchema.meta({
  description:
    'Display options of the project overview as in the address of the app: group, sort, descending, columns of the board, filters (parameter to values, "ich" means whoever opens the view), the columns of the table (fields) and the widths of its columns in pixels at the default text size (widths, column to number). For a Gantt chart, whether Saturday and Sunday are skipped when a project moves (skipWeekends). Custom fields are named feld.<fieldId>. Left out parts are the default.',
});
const projectViewSchema = viewSchema.omit({ projectId: true }).extend({
  workspaceId: z.uuid(),
  presentation: projectViewPresentation,
  options: projectViewOptions,
});
const resolvedProjectViewSchema = projectViewSchema.extend({
  resolved: z.object({
    options: projectViewOptions,
    query: resolvedViewSchema.shape.resolved.shape.query,
    ignored: z.array(z.object({ key: z.string(), value: z.string() })).meta({
      description:
        "Parts of the view the workspace no longer offers to this account. They are left out of resolved.",
    }),
  }),
});
export const projectViewListQuerySchema = listQuery(
  [
    ...VIEW_CORE_FIELDS,
    "workspaceId",
    "own",
    "canChange",
    "presentation",
    "options",
  ],
  VIEW_CORE_FIELDS,
);
export const projectViewCreationSchema = z.strictObject({
  name,
  presentation: projectViewPresentation,
  options: projectViewOptions,
});
export const projectViewChangeSchema = z
  .strictObject({
    ...viewChangeSchema.shape,
    presentation: projectViewPresentation.optional(),
    options: projectViewOptions.optional(),
    shared: z.boolean().optional().meta({
      description:
        "Shares the view with every member of the workspace, or takes that back.",
    }),
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) => key !== "version" && value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  );

const myTaskViewOptions = myViewOptionsSchema.meta({
  description:
    'Display options of "Meine Aufgaben" as in the address of the app, like those of the views of a project, but without sections and assignees. Tasks can also be grouped by "deadline" or "projekt", and the board can have a column per project (columns "projekt"). Left out parts are the default.',
});
const myTaskViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  given: z.boolean().meta({
    description:
      "One of the views every account starts with, not changed yet. It can be changed and removed like any other.",
  }),
  presentation,
  options: myTaskViewOptions,
  version: z
    .int()
    .meta({ description: "Needed to change or remove the view." }),
});
const resolvedMyTaskViewSchema = myTaskViewSchema.extend({
  resolved: z.object({
    options: myTaskViewOptions,
    query: resolvedViewSchema.shape.resolved.shape.query,
    ignored: z.array(z.object({ key: z.string(), value: z.string() })).meta({
      description:
        "Parts of the view the workspace no longer offers to this account. They are left out of resolved.",
    }),
  }),
});
export const MY_TASK_VIEW_CORE_FIELDS = [
  "id",
  "name",
  "given",
  "version",
] as const;
export const myTaskViewListQuerySchema = listQuery(
  [...MY_TASK_VIEW_CORE_FIELDS, "presentation", "options"],
  MY_TASK_VIEW_CORE_FIELDS,
);
export const myTaskViewCreationSchema = z.strictObject({
  name,
  presentation,
  options: myTaskViewOptions,
});
export const myTaskViewChangeSchema = z
  .strictObject({
    ...taskViewChangeSchema.shape,
    presentation: presentation.optional(),
    options: myTaskViewOptions.optional(),
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) => key !== "version" && value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  );

const MY_TASK_VIEWS = "/api/v1/workspaces/{workspaceId}/my-task-views";
const MY_TASK_VIEW = `${MY_TASK_VIEWS}/{viewId}`;

const PROJECT_VIEWS = "/api/v1/workspaces/{workspaceId}/project-views";
const PROJECT_VIEW = `${PROJECT_VIEWS}/{viewId}`;
const PROJECT_VIEW_RIGHTS =
  "A personal view is only its author's, a shared one is changed by its author and by whoever may manage the workspace settings. A token for single projects does not reach it.";

const TASK_VIEWS = "/api/v1/workspaces/{workspaceId}/task-views";
const TASK_VIEW = `${TASK_VIEWS}/{viewId}`;
const TASK_VIEW_RIGHTS =
  "A view is only its account's. A token for single projects does not reach it.";

const VIEWS = "/api/v1/projects/{projectId}/views";
const VIEW = `${VIEWS}/{viewId}`;
const CHANGE_RIGHTS =
  "A personal view is only its author's, a shared one is changed by its author and by whoever may manage the project.";

export const ansichtenEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: VIEWS,
    summary: "The saved views of a project",
    description:
      "The personal views of this account and the shared ones, in their order.",
    params: projectParamsSchema,
    query: viewListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(viewSchema.partial()),
        nextCursor: z.string().nullable(),
      }),
    },
  },
  {
    method: "POST",
    path: VIEWS,
    summary: "Save a view",
    description:
      "For everybody who sees the project. The view is personal and comes last.",
    params: projectParamsSchema,
    body: viewCreationSchema,
    responses: { 201: viewSchema },
  },
  {
    method: "GET",
    path: VIEW,
    summary: "A saved view as it opens for this account",
    description:
      "The stored view and, in resolved, the parts of it that still apply.",
    params: viewParamsSchema,
    responses: { 200: resolvedViewSchema },
  },
  {
    method: "PATCH",
    path: VIEW,
    summary: "Rename, change, move, share or unshare a view",
    description: `${CHANGE_RIGHTS} Sharing also needs the permission to edit in the project. A view that somebody else stops sharing is personal to its author again.`,
    params: viewParamsSchema,
    body: viewChangeSchema,
    responses: { 200: viewSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: VIEW,
    right: "delete",
    summary: "Delete a view",
    description: `${CHANGE_RIGHTS} Needs the version in If-Match.`,
    params: viewParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "GET",
    path: PROJECT_VIEWS,
    summary: "The saved views of the project overview",
    description:
      "The personal views of this account and the shared ones, in their order. A token for single projects does not reach them.",
    params: workspaceParamsSchema,
    query: projectViewListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(projectViewSchema.partial()),
        nextCursor: z.string().nullable(),
      }),
    },
  },
  {
    method: "POST",
    path: PROJECT_VIEWS,
    summary: "Save a view of the project overview",
    description:
      "For every member of the workspace. The view is personal and comes last.",
    params: workspaceParamsSchema,
    body: projectViewCreationSchema,
    responses: { 201: projectViewSchema },
  },
  {
    method: "GET",
    path: PROJECT_VIEW,
    summary:
      "A saved view of the project overview as it opens for this account",
    description:
      "The stored view and, in resolved, the parts of it that still apply.",
    params: taskViewParamsSchema,
    responses: { 200: resolvedProjectViewSchema },
  },
  {
    method: "PATCH",
    path: PROJECT_VIEW,
    summary: "Rename, change, move, share or unshare a view of the overview",
    description: `${PROJECT_VIEW_RIGHTS} Sharing also needs the permission to create projects. A view that somebody else stops sharing is personal to its author again.`,
    params: taskViewParamsSchema,
    body: projectViewChangeSchema,
    responses: { 200: projectViewSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: PROJECT_VIEW,
    right: "delete",
    summary: "Delete a view of the project overview",
    description: `${PROJECT_VIEW_RIGHTS} Needs the version in If-Match.`,
    params: taskViewParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "GET",
    path: TASK_VIEWS,
    summary: "The saved task views over all projects of a workspace",
    description: `The views of this account, in their order. ${TASK_VIEW_RIGHTS}`,
    params: workspaceParamsSchema,
    query: taskViewListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(taskViewSchema.partial()),
        nextCursor: z.string().nullable(),
      }),
    },
  },
  {
    method: "POST",
    path: TASK_VIEWS,
    summary: "Save a task view over all projects",
    description: `For every member of the workspace. The view comes last. ${TASK_VIEW_RIGHTS}`,
    params: workspaceParamsSchema,
    body: taskViewCreationSchema,
    responses: { 201: taskViewSchema },
  },
  {
    method: "GET",
    path: TASK_VIEW,
    summary: "A saved task view over all projects",
    description: TASK_VIEW_RIGHTS,
    params: taskViewParamsSchema,
    responses: { 200: taskViewSchema },
  },
  {
    method: "PATCH",
    path: TASK_VIEW,
    summary: "Rename, change or move a task view over all projects",
    description: TASK_VIEW_RIGHTS,
    params: taskViewParamsSchema,
    body: taskViewChangeSchema,
    responses: { 200: taskViewSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: TASK_VIEW,
    right: "delete",
    summary: "Delete a task view over all projects",
    description: `${TASK_VIEW_RIGHTS} Needs the version in If-Match.`,
    params: taskViewParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "GET",
    path: MY_TASK_VIEWS,
    summary: 'The views of "Meine Aufgaben"',
    description: `The views of the page with the tasks assigned to this account, in their order. An account that never changed them has the given ones. ${TASK_VIEW_RIGHTS}`,
    params: workspaceParamsSchema,
    query: myTaskViewListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(myTaskViewSchema.partial()),
        nextCursor: z.string().nullable(),
      }),
    },
  },
  {
    method: "POST",
    path: MY_TASK_VIEWS,
    summary: 'Save a view of "Meine Aufgaben"',
    description: `For every member of the workspace. The view comes last. ${TASK_VIEW_RIGHTS}`,
    params: workspaceParamsSchema,
    body: myTaskViewCreationSchema,
    responses: { 201: myTaskViewSchema },
  },
  {
    method: "GET",
    path: MY_TASK_VIEW,
    summary: 'A view of "Meine Aufgaben" as it opens for this account',
    description: `The stored view and, in resolved, the parts of it that still apply. ${TASK_VIEW_RIGHTS}`,
    params: taskViewParamsSchema,
    responses: { 200: resolvedMyTaskViewSchema },
  },
  {
    method: "PATCH",
    path: MY_TASK_VIEW,
    summary: 'Rename, change or move a view of "Meine Aufgaben"',
    description: TASK_VIEW_RIGHTS,
    params: taskViewParamsSchema,
    body: myTaskViewChangeSchema,
    responses: { 200: myTaskViewSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: MY_TASK_VIEW,
    right: "delete",
    summary: 'Delete a view of "Meine Aufgaben"',
    description: `${TASK_VIEW_RIGHTS} Needs the version in If-Match. Deleting the last one brings the given views back.`,
    params: taskViewParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
];
