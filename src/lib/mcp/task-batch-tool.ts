import { encode } from "@toon-format/toon";
import { z } from "zod";
import { valueField } from "@/lib/api/custom-fields";
import { deadlineField, plannedField } from "@/lib/api/endpoints/aufgaben";
import type { ApiErrorBody } from "@/lib/api/errors";
import { PRIORITIES } from "@/lib/tasks/rules";
import { ApiRefusal, type Api } from "./api";
import { catalogsOf } from "./catalogs";
import { id, task, type Named } from "./params";
import { defineTool } from "./tool";

/**
 * Many tasks created or changed by one batch of the API, each with a result of its own. A task keeps its place in
 * the batch also when it is refused here, so that a repetition with the same key finds its stored answer again.
 */

const name = z.string().min(1).max(100);
const item = z.strictObject({
  task: task.optional(),
  version: z.int().min(1).optional(),
  title: z.string().min(1).optional(),
  description: z
    .union([
      z.string(),
      z.strictObject({ text: z.string(), revision: z.int().min(0) }),
    ])
    .optional(),
  status: name.optional(),
  type: name.nullable().optional(),
  labels: z.array(name).max(100).optional(),
  priority: z.enum(PRIORITIES).optional(),
  milestone: z.boolean().optional(),
  assignee: z.uuid().nullable().optional(),
  agent: z
    .union([z.literal("me"), z.uuid()])
    .nullable()
    .optional(),
  planned: plannedField.optional(),
  deadline: deadlineField.optional(),
  customFields: z.record(z.uuid(), valueField).optional(),
});
type Item = z.output<typeof item>;

/** An operation that no batch runs. Its refusal takes the place of a task that could not be sent. */
const UNSENT = { method: "PATCH", path: "/api/v1/unsent" };

const refuse = (message: string) =>
  new ApiRefusal(400, {
    code: "invalid_request",
    message,
    next: message,
  } as ApiErrorBody["error"]);

type Applied = { statuses: { listId: string }; taskTypes: { listId: string } };
type Current = {
  status: string;
  type: string | null;
  projects: Named[];
  hiddenProjects: number;
};

/** Reads each once. */
function once<T>(read: (key: string) => Promise<T>) {
  const known = new Map<string, Promise<T>>();
  return (key: string) => {
    let found = known.get(key);
    if (!found) known.set(key, (found = read(key)));
    return found;
  };
}

/** Turns the names of a task into ids. Reads as little as it can, and each thing once. */
function resolver(api: Api) {
  const catalogs = new Map<string, ReturnType<typeof catalogsOf>>();
  let own: Promise<Named[]> | undefined;

  const ofProject = once(async (projectId) => {
    const read = await api.read<{ workspaceId: string }>("readProject", {
      params: { projectId },
      query: { fields: "workspaceId" },
    });
    return read.workspaceId;
  });
  const appliedIn = once((projectId) =>
    api.read<Applied>("readProjectCatalogs", { params: { projectId } }),
  );
  const current = once((taskId) =>
    api.read<Current>("readTask", {
      params: { taskId },
      query: { fields: "status,type,projects,hiddenProjects" },
    }),
  );
  async function workspaceOf(ref: string | undefined, project: string) {
    const all = await (own ??= api
      .readAll<Named>("listWorkspaces")
      .then(({ data }) => data));
    // With one workspace there is nothing to look up.
    if (all.length === 1) return all[0]!.id;
    if (ref === undefined) return ofProject(project);
    return ofProject((await current(ref)).projects[0]!.id);
  }

  /** The list of the type of a task that has none: its projects tell it only when all are seen and agree. */
  async function typeListOf({ projects, hiddenProjects }: Current) {
    if (hiddenProjects > 0) return undefined;
    const applied = await Promise.all(projects.map(({ id }) => appliedIn(id)));
    const [first, ...others] = applied.map(({ taskTypes }) => taskTypes.listId);
    return others.every((other) => other === first) ? first : undefined;
  }

  return async ({ task, status, type, labels }: Item, project: string) => {
    const names = [status, type, ...(labels ?? [])];
    if (names.every((one) => !one || z.uuid().safeParse(one).success)) {
      return { status, type, labels };
    }
    const workspaceId = await workspaceOf(task, project);
    let found = catalogs.get(workspaceId);
    if (!found) {
      found = catalogsOf(api, async () => workspaceId, { activeOnly: true });
      catalogs.set(workspaceId, found);
    }
    const { ids, listOf } = found;
    // The list of an existing task can be that of a hidden project, so what it holds tells it.
    const statusList = async () =>
      task === undefined
        ? (await appliedIn(project)).statuses.listId
        : listOf("statuses", (await current(task)).status);
    const typeList = async () => {
      if (task === undefined) {
        return (await appliedIn(project)).taskTypes.listId;
      }
      const now = await current(task);
      return now.type ? listOf("task-types", now.type) : typeListOf(now);
    };
    return {
      status: (await ids("statuses", "status", status ? [status] : [], {
        listOf: statusList,
      }))![0],
      type:
        type == null
          ? type
          : (await ids("task-types", "type", [type], { listOf: typeList }))![0],
      labels: await ids("labels", "labels", labels),
    };
  };
}

async function operationOf(
  resolve: ReturnType<typeof resolver>,
  entry: Item,
  project: string | undefined,
) {
  const { task: ref, version, description, ...values } = entry;
  if (ref === undefined) {
    if (project === undefined) throw refuse("A new task needs project.");
    if (values.title === undefined) throw refuse("A new task needs title.");
    if (version !== undefined) throw refuse("A new task has no version.");
    if (typeof description === "object") {
      throw refuse("The description of a new task is a text.");
    }
  } else {
    if (version === undefined) throw refuse("A change needs version.");
    if (typeof description === "string") {
      throw refuse("Change a description as {text, revision}.");
    }
  }
  const body = { ...values, ...(await resolve(entry, project!)) };
  return ref === undefined
    ? {
        method: "POST",
        path: `/api/v1/projects/${encodeURIComponent(project!)}/tasks`,
        body: { ...body, description },
      }
    : {
        method: "PATCH",
        path: `/api/v1/tasks/${encodeURIComponent(ref)}`,
        body: {
          ...body,
          version,
          ...(typeof description === "object" && {
            description: description.text,
            descriptionRevision: description.revision,
          }),
        },
      };
}

type Result = {
  status: number;
  body: ({ shortId: string; version: number } & ApiErrorBody) | null;
};

export const refusedRow = (
  n: number,
  kind: "task" | "entry",
  /** What was to be changed, undefined for something new. */
  ref: string | undefined,
  { code, message, field, currentVersion, ...rest }: ApiErrorBody["error"],
) => ({
  n,
  ...(ref !== undefined && { [kind]: ref }),
  code,
  message,
  ...(field !== undefined && { field }),
  ...(currentVersion !== undefined && { currentVersion }),
  ...("possibleValues" in rest && { possibleValues: rest.possibleValues }),
});

export const saveTasks = defineTool({
  name: "save_tasks",
  title: "Create or change many tasks",
  effect: "destructive",
  needs: { projects: "edit" },
  description:
    "Creates and changes up to 50 tasks in one call. An entry without task creates a task in project, it needs title. An entry with task changes it, it needs the version you read. Values are those of create_task and update_task, but status, type and labels are names or ids, a name of a status or type from the list that applies to the task. A description is a text for a new task and {text, revision} for a change. Each entry counts for itself: one that is refused does not stop the others, and each counts as one change in the limit. The answer names short id and new version by n, the position in tasks, and why the others were refused. Entries that are still open are done by calling again with the same arguments and idempotencyKey. Correct refused ones in a new call with a new idempotencyKey.",
  input: z.strictObject({
    project: id("Id of the project for the entries without task.").optional(),
    tasks: z.array(item).min(1).max(50).meta({
      description: "The tasks, done in this order.",
    }),
  }),
  run: async (api, { project, tasks }) => {
    const resolve = resolver(api);
    const unsent: (ApiErrorBody["error"] | undefined)[] = [];
    const operations: object[] = [];
    for (const [index, entry] of tasks.entries()) {
      try {
        operations.push(await operationOf(resolve, entry, project));
      } catch (error) {
        // Anything else may pass, and must not become the stored answer of this task.
        if (!(error instanceof ApiRefusal)) throw error;
        if ([401, 429].includes(error.status) || error.status >= 500)
          throw error;
        unsent[index] = error.error;
        operations.push(UNSENT);
      }
    }

    let results: Result[] = [];
    if (unsent.filter(Boolean).length < tasks.length) {
      const sent = tasks.map((entry) =>
        JSON.stringify([entry.task === undefined ? project : null, entry]),
      );
      ({ results } = await api.read<{ results: Result[] }>("writeBatch", {
        body: { operations },
        sent: { request: JSON.stringify(sent), operations: sent },
      }));
    }

    const done: object[] = [];
    const refused: object[] = [];
    const open: number[] = [];
    let wait: string | undefined;
    for (const [index, { task: ref }] of tasks.entries()) {
      const n = index + 1;
      const result = results[index];
      if (result && result.status < 300) {
        const { shortId, version } = result.body!;
        done.push({ n, task: shortId, version });
      } else if (unsent[index]) {
        refused.push(refusedRow(n, "task", ref, unsent[index]));
      } else if (result!.status === 429 || result!.status >= 500) {
        open.push(n);
        wait ??= result!.body!.error.next;
      } else if (result!.body!.error.field === "path") {
        // The stored refusal of a task that could not be sent the first time.
        refused.push({
          n,
          ...(ref !== undefined && { task: ref }),
          code: "invalid_request",
          message:
            "Refused in the first call with this idempotencyKey. Send it again with a new one.",
        });
      } else {
        refused.push(refusedRow(n, "task", ref, result!.body!.error));
      }
    }
    return {
      text: encode({
        ...(done.length > 0 && { tasks: done }),
        ...(refused.length > 0 && { refused }),
        ...(open.length > 0 && { open }),
      }),
      hint:
        open.length > 0
          ? `The entries in open are not done yet. ${wait} Then call again with the same arguments and idempotencyKey: what is done is not done again.`
          : undefined,
    };
  },
});
