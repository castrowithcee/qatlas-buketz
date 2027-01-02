import { encode } from "@toon-format/toon";
import { z } from "zod";
import type { ApiErrorBody } from "@/lib/api/errors";
import { STATUS_CATEGORIES } from "@/lib/catalogs/rules";
import { PRIORITIES, TASK_SORTS } from "@/lib/tasks/rules";
import { taskPath } from "@/lib/auth/routes";
import { trimEnds } from "@/lib/pages/format/trim-ends";
import { addressOf } from "./address";
import { ApiRefusal, type Api, type List } from "./api";
import { catalogsOf } from "./catalogs";
import { cursor, fitting, limit } from "./list";
import {
  columns,
  nameOf,
  task,
  type Author,
  type Named,
  type Row,
} from "./params";
import { defineTool } from "./tool";

/** The tasks of a project or a workspace as a table, with names where the API tells ids. */

/** What can be asked for on top, with the fields of the API it needs. */
const EXTRA = {
  description: ["description"],
  labels: ["labels"],
  agent: ["agent"],
  statusCategory: ["statusCategory"],
  planned: ["planned"],
  milestone: ["milestone"],
  projects: ["projects", "hiddenProjects"],
  customFields: ["customFields"],
  blocked: ["blocked"],
  blockedBy: ["blockedBy", "hiddenDependencies"],
  blocks: ["blocks", "hiddenDependencies"],
  parent: ["parent", "hiddenParent"],
  subtasks: ["subtasks", "hiddenSubtasks"],
  claim: ["claim"],
  createdOn: ["createdOn"],
  updatedOn: ["updatedOn"],
};
type Extra = keyof typeof EXTRA;
const ALWAYS = [
  "shortId",
  "title",
  "status",
  "type",
  "priority",
  "assignee",
  "deadline",
  "version",
];

type TaskDate = { date?: string; at?: string } | null;
type Linked = { shortId: string };
type Listed = {
  id: string;
  shortId: string;
  title: string;
  status: string;
  type: string | null;
  priority: string;
  assignee: string | null;
  deadline: TaskDate;
  version: number;
  description?: string;
  labels?: string[];
  agent?: {
    name: string;
    account: Named;
    workspace?: true;
  } | null;
  statusCategory?: string;
  planned?: TaskDate;
  milestone?: boolean;
  projects?: Named[];
  hiddenProjects?: number;
  customFields?: Record<string, unknown>;
  blocked?: boolean;
  blockedBy?: Linked[];
  blocks?: Linked[];
  hiddenDependencies?: { blockedBy: number; blocks: number };
  parent?: Linked | null;
  hiddenParent?: boolean;
  subtasks?: Linked[];
  hiddenSubtasks?: number;
  claim?: { claimant: Author; expiresAt: string } | null;
  createdOn?: string;
  updatedOn?: string;
};
type Field = Named & { type: string };

const dateOf = (date: TaskDate | undefined) => date?.date ?? date?.at ?? null;
const joined = (values: string[], hidden = 0) =>
  [...values, ...(hidden > 0 ? [`+${hidden} not visible`] : [])].join(", ") ||
  null;

/** What a person or a selection in a custom field is called. Read only when a task has such a value. */
function namesOf(api: Api, workspaceId: () => Promise<string>) {
  let people: Promise<Map<string, string>> | undefined;
  let fields: Promise<Map<string, Field>> | undefined;
  const options = new Map<string, Promise<Map<string, string>>>();
  const byId = (data: Named[]) =>
    new Map(data.map(({ id, name }) => [id, name]));
  return {
    /** Whom the API does not tell the caller stays an id. */
    people: () =>
      (people ??= (async () =>
        byId(
          (
            await api.readAll<Named>("listPeople", {
              params: { workspaceId: await workspaceId() },
              query: { fields: "id,name" },
            })
          ).data,
        ))()),
    fields: () =>
      (fields ??= (async () => {
        const { data } = await api.readAll<Field>("listTaskFields", {
          params: { workspaceId: await workspaceId() },
          query: { fields: "id,name,type" },
        });
        return new Map(data.map((field) => [field.id, field]));
      })()),
    options: (fieldId: string) => {
      let found = options.get(fieldId);
      if (!found) {
        found = (async () =>
          byId(
            (
              await api.readAll<Named>("listTaskFieldOptions", {
                params: { workspaceId: await workspaceId(), fieldId },
                query: { fields: "id,name" },
              })
            ).data,
          ))();
        options.set(fieldId, found);
      }
      return found;
    },
  };
}

async function customValues(
  names: ReturnType<typeof namesOf>,
  values: Record<string, unknown>,
): Promise<string | null> {
  const parts: string[] = [];
  for (const [fieldId, value] of Object.entries(values)) {
    if (value === null || (Array.isArray(value) && value.length === 0))
      continue;
    const field = (await names.fields()).get(fieldId);
    let known: Map<string, string> | undefined;
    if (field?.type.endsWith("_select")) known = await names.options(fieldId);
    else if (field?.type === "person") known = await names.people();
    const shown = [value]
      .flat()
      .map((one) => known?.get(String(one)) ?? String(one));
    parts.push(`${field?.name ?? fieldId}=${shown.join(", ")}`);
  }
  return parts.join("; ") || null;
}

const names = (description: string) =>
  z.array(z.string().min(1).max(100)).min(1).max(50).optional().meta({
    description,
  });

export const listTasks = defineTool({
  name: "list_tasks",
  title: "List tasks",
  effect: "read",
  needs: { projects: "read" },
  description: `Lists the tasks of one project or of a whole workspace as a table, filtered and sorted, with names instead of ids. Give project or workspace. Each row has shortId, title, status, type, priority, assignee, deadline and version, more only with fields. Columns that are empty, false or priority none in all rows are left out. With ids and project, taskUrl is the address of each task with its id. Names of statuses, types and labels work as filters, no need to call describe_workspace first. Open bugs of a project: project, statusCategories ["open"], types ["Bug"]. Use get_task for one task with its comments.`,
  input: z.strictObject({
    project: z.uuid().optional().meta({
      description: "Id of the project. Either this or workspace.",
    }),
    workspace: z.uuid().optional().meta({
      description:
        "Id of the workspace, for the tasks of all its projects that are not archived.",
    }),
    statuses: names("Only tasks with one of these statuses: names or ids."),
    statusCategories: z
      .array(z.enum(STATUS_CATEGORIES))
      .min(1)
      .optional()
      .meta({
        description: "Only tasks whose status is in one of these categories.",
      }),
    types: names(
      "Only tasks of these types: names or ids, none for those without one.",
    ),
    labels: names(
      "Only tasks with one of these labels: names or ids, none for those without any.",
    ),
    priorities: z
      .array(z.enum(PRIORITIES))
      .min(1)
      .optional()
      .meta({ description: "Only tasks with one of these priorities." }),
    assignees: z
      .array(z.union([z.enum(["me", "none"]), z.uuid()]))
      .min(1)
      .max(50)
      .optional()
      .meta({
        description:
          "Only tasks assigned to these accounts: me for that of your user, none for nobody, or an account id.",
      }),
    agents: z
      .array(z.union([z.enum(["me", "none"]), z.uuid()]))
      .min(1)
      .max(50)
      .optional()
      .meta({
        description:
          "Only tasks for these agents: me for yourself, none for those without one, or an agent id.",
      }),
    deadline: z.string().max(20).optional().meta({
      description:
        "overdue, none, or YYYY-MM-DD for a deadline up to this day. With workspace also past, today, thisWeek, nextWeek or later.",
    }),
    parent: z
      .union([z.literal("none"), task])
      .optional()
      .meta({
        description:
          "Only subtasks of this task, none for tasks without a parent.",
      }),
    blocked: z
      .boolean()
      .optional()
      .meta({ description: "Only blocked tasks, or only those that are not." }),
    customFields: z.record(z.uuid(), z.unknown()).optional().meta({
      description:
        'By field id: {"<fieldId>": "value"}, a list of values of which one may match, or null for empty. Selections and persons by id, see describe_workspace.',
    }),
    sort: z
      .union([
        z.enum(TASK_SORTS),
        z.string().regex(/^customFields\.[0-9a-fA-F-]{36}$/),
      ])
      .optional()
      .meta({
        description: `${TASK_SORTS.join(", ")} or customFields.<fieldId>. Default createdAt.`,
      }),
    order: z
      .enum(["asc", "desc"])
      .optional()
      .meta({ description: "Default asc." }),
    fields: z
      .array(z.enum(Object.keys(EXTRA) as [Extra, ...Extra[]]))
      .min(1)
      .optional()
      .meta({ description: "Further columns. description is the whole text." }),
    ids: z.boolean().optional().meta({
      description:
        "true: also the ids behind the names, and the id of each task.",
    }),
    limit,
    cursor,
  }),
  run: async (api, input) => {
    const { project, workspace, fields = [], ids = false } = input;
    if ((project === undefined) === (workspace === undefined)) {
      throw new ApiRefusal(400, {
        code: "invalid_request",
        message: "Give either project or workspace.",
        next: "Give either project or workspace.",
      } as ApiErrorBody["error"]);
    }
    let found: Promise<string> | undefined;
    const workspaceId = () =>
      (found ??= workspace
        ? Promise.resolve(workspace)
        : api
            .read<{ workspaceId: string }>("readProject", {
              params: { projectId: project! },
              query: { fields: "workspaceId" },
            })
            .then((read) => read.workspaceId));
    const catalogs = catalogsOf(api, workspaceId);
    const values = namesOf(api, workspaceId);
    const query = {
      status: await catalogs.ids("statuses", "statuses", input.statuses),
      statusCategory: input.statusCategories,
      type: await catalogs.ids("task-types", "types", input.types, {
        keep: ["none"],
      }),
      label: await catalogs.ids("labels", "labels", input.labels, {
        keep: ["none"],
      }),
      priority: input.priorities,
      assignee: input.assignees,
      agent: input.agents,
      deadline: input.deadline,
      parent: input.parent,
      blocked: input.blocked,
      customFields: input.customFields && JSON.stringify(input.customFields),
      sort: input.sort,
      order: input.order,
      fields: [
        ...new Set([
          ...ALWAYS,
          ...(ids ? ["id"] : []),
          ...fields.flatMap((field) => EXTRA[field]),
        ]),
      ],
    };

    const row = async (item: Listed): Promise<Row> => {
      const assignee =
        item.assignee &&
        ((await values.people()).get(item.assignee) ?? item.assignee);
      const labels = item.labels?.length
        ? await catalogs.names("labels")
        : undefined;
      const has = (field: Extra) => fields.includes(field);
      return {
        shortId: item.shortId,
        title: item.title,
        status:
          (await catalogs.names("statuses")).get(item.status) ?? item.status,
        type:
          item.type &&
          ((await catalogs.names("task-types")).get(item.type) ?? item.type),
        priority: item.priority,
        assignee,
        deadline: dateOf(item.deadline),
        version: item.version,
        ...(has("statusCategory") && { statusCategory: item.statusCategory }),
        ...(has("labels") && {
          labels: joined(item.labels!.map((id) => labels?.get(id) ?? id)),
        }),
        ...(has("agent") && {
          agent:
            item.agent &&
            `${item.agent.name} (agent of ${item.agent.workspace ? "the workspace" : item.agent.account.name})`,
        }),
        ...(has("planned") && { planned: dateOf(item.planned) }),
        ...(has("milestone") && { milestone: item.milestone }),
        ...(has("projects") && {
          projects: joined(
            item.projects!.map(({ name }) => name),
            item.hiddenProjects,
          ),
        }),
        ...(has("customFields") && {
          customFields: await customValues(values, item.customFields!),
        }),
        ...(has("blocked") && { blocked: item.blocked }),
        ...(has("blockedBy") && {
          blockedBy: joined(
            item.blockedBy!.map(({ shortId }) => shortId),
            item.hiddenDependencies!.blockedBy,
          ),
        }),
        ...(has("blocks") && {
          blocks: joined(
            item.blocks!.map(({ shortId }) => shortId),
            item.hiddenDependencies!.blocks,
          ),
        }),
        ...(has("parent") && {
          parent:
            item.parent?.shortId ?? (item.hiddenParent ? "not visible" : null),
        }),
        ...(has("subtasks") && {
          subtasks: joined(
            item.subtasks!.map(({ shortId }) => shortId),
            item.hiddenSubtasks,
          ),
        }),
        ...(has("claim") && {
          claim:
            item.claim &&
            `${nameOf(item.claim.claimant)} until ${item.claim.expiresAt}`,
        }),
        ...(has("createdOn") && { createdOn: item.createdOn }),
        ...(has("updatedOn") && { updatedOn: item.updatedOn }),
        ...(has("description") && {
          description: item.description ? trimEnds(item.description) : null,
        }),
        ...(ids && {
          id: item.id,
          statusId: item.status,
          typeId: item.type,
          assigneeId: item.assignee,
          ...(has("labels") && { labelIds: joined(item.labels!) }),
          ...(has("agent") && {
            agentId: (item.agent as { id?: string } | null)?.id ?? null,
          }),
          ...(has("customFields") && {
            customFieldValues: Object.keys(item.customFields!).length
              ? JSON.stringify(item.customFields)
              : null,
          }),
        }),
      };
    };

    // One pattern for all rows, and only where the ids are asked for.
    const taskUrl =
      ids && project !== undefined
        ? addressOf(taskPath(await workspaceId(), project, "TASK"))
        : undefined;
    return fitting<Row>(
      input.limit,
      async (limit): Promise<List<Row>> => {
        const { data, nextCursor } = await api.read<List<Listed>>(
          project ? "listProjectTasks" : "listWorkspaceTasks",
          {
            params: project
              ? { projectId: project }
              : { workspaceId: workspace! },
            query: { ...query, limit, cursor: input.cursor },
          },
        );
        const rows: Row[] = [];
        // One after the other, so that each catalog is read once.
        for (const item of data) rows.push(await row(item));
        return { data: rows, nextCursor };
      },
      ({ data }) =>
        data.length === 0
          ? "There are no tasks that fit."
          : encode({
              ...(taskUrl && { taskUrl: taskUrl.replace(/TASK$/, "<id>") }),
              tasks: columns(data),
            }),
    );
  },
});
